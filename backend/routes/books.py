"""Books: create, rename, delete, share (invite links), members, leave.

Limits: an account may be in plan.book_limit(user) books, counting the ones
it owns and the ones it joined, so a second account can't be used to get
around it. Personal is never shared or deleted.
"""
import hashlib
import secrets
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from auth import get_current_user
from books import MAX_MEMBERS, delete_book_data, get_member_book, memberships, writable_book_ids
from database import get_db
from default_categories import seed_book
from models.book import Book, BookInvite, BookMember
from models.fund_category import FundCategory
from models.goal import Goal, GoalAllocation
from models.transaction import Transaction
from models.user import User
from plan import book_limit, is_premium
from schemas.book import (
    BookCreate,
    BookList,
    BookMemberOut,
    BookOut,
    BookUpdate,
    InviteCreate,
    InviteCreated,
    InviteOut,
    JoinRequest,
    MemberUpdate,
)
from schemas.user import CurrencyConversion

router = APIRouter(prefix="/books", tags=["books"])

INVITE_DAYS = 7


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _error(status: int, code: str, message: str, **extra) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message, **extra})


def _out(db: Session, user: User, book: Book, member: BookMember, writable: set[uuid.UUID] | None = None) -> BookOut:
    if writable is None:
        writable = writable_book_ids(db, user)
    owner = db.get(User, book.owner_id)
    count = db.query(func.count()).select_from(BookMember).filter(BookMember.book_id == book.id).scalar()
    return BookOut(
        id=book.id,
        name=book.name,
        color=book.color,
        currency=book.currency,
        is_personal=book.is_personal,
        role=member.role,
        owner_name=owner.display_name if owner else "",
        member_count=count,
        max_members=MAX_MEMBERS,
        can_invite=_can_invite(member),
        read_only=book.id not in writable,
        joined_at=member.joined_at,
    )


def _can_invite(member: BookMember) -> bool:
    return member.role == "owner" or member.can_invite


def _require_inviter(member: BookMember) -> None:
    if not _can_invite(member):
        raise _error(403, "book_no_invite", "The owner hasn't let you invite people to this book.")


def _require_owner(member: BookMember) -> None:
    if member.role != "owner":
        raise _error(403, "book_owner_only", "Only the book's owner can do this.")


def _require_room(db: Session, user: User) -> None:
    """Refuses one more book (created or joined) past the account's limit."""
    limit = book_limit(user)
    if len(memberships(db, user)) >= limit:
        raise _error(403, "book_limit", f"Your plan includes {limit} books.", limit=limit, premium=is_premium(user))


def _require_writable(db: Session, user: User, book: Book) -> None:
    if book.id not in writable_book_ids(db, user):
        raise _error(403, "book_read_only", "This book is read-only on your current plan.")


@router.get("", response_model=BookList)
def list_books(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    rows = memberships(db, current_user)
    limit = book_limit(current_user)
    writable = {book.id for book, _ in rows[:limit]}
    return BookList(books=[_out(db, current_user, b, m, writable) for b, m in rows], limit=limit)


@router.post("", response_model=BookOut, status_code=201)
def create_book(payload: BookCreate, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    _require_room(db, current_user)
    book = Book(name=payload.name.strip(), color=payload.color, currency=payload.currency, owner_id=current_user.id)
    db.add(book)
    db.flush()
    member = BookMember(book_id=book.id, user_id=current_user.id, role="owner")
    db.add(member)
    seed_book(db, book.id, current_user.id, payload.currency)
    db.commit()
    db.refresh(member)
    return _out(db, current_user, book, member)


@router.patch("/{book_id}", response_model=BookOut)
def update_book(
    book_id: uuid.UUID,
    payload: BookUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    book, member = get_member_book(db, current_user, book_id)
    _require_owner(member)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(book, field, value.strip() if field == "name" else value)
    if payload.currency and book.is_personal:
        current_user.currency = payload.currency  # the account's currency is Personal's
    db.commit()
    return _out(db, current_user, book, member)


@router.delete("/{book_id}", status_code=204)
def delete_book(book_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    book, member = get_member_book(db, current_user, book_id)
    _require_owner(member)
    if book.is_personal:
        raise _error(400, "book_personal", "The Personal book can't be deleted.")
    delete_book_data(db, book.id)
    db.commit()


@router.post("/{book_id}/convert-currency", response_model=BookOut)
def convert_currency(
    book_id: uuid.UUID,
    payload: CurrencyConversion,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    book, member = get_member_book(db, current_user, book_id)
    _require_owner(member)
    _require_writable(db, current_user, book)
    convert_book_currency(db, book, payload)
    if book.is_personal:
        current_user.currency = book.currency  # app versions from before books read it here
    db.commit()
    return _out(db, current_user, book, member)


def convert_book_currency(db: Session, book: Book, payload: CurrencyConversion) -> None:
    """Switches the book to another currency and converts every saved amount
    with the given rate (no commit: the caller commits it all at once)."""
    if payload.from_currency != book.currency:
        raise HTTPException(status_code=409, detail="Your currency was already changed. Refresh and try again.")
    if payload.to_currency == payload.from_currency:
        return
    funds = select(FundCategory.id).where(FundCategory.book_id == book.id)
    goals = select(Goal.id).where(Goal.book_id == book.id)
    db.execute(
        update(Transaction)
        .where(Transaction.fund_category_id.in_(funds))
        .values(amount=func.round(Transaction.amount * payload.rate, 2), currency=payload.to_currency)
        .execution_options(synchronize_session=False)
    )
    db.execute(
        update(Goal)
        .where(Goal.book_id == book.id)
        .values(target=func.round(Goal.target * payload.rate, 2))
        .execution_options(synchronize_session=False)
    )
    db.execute(
        update(GoalAllocation)
        .where(GoalAllocation.goal_id.in_(goals))
        .values(amount=func.round(GoalAllocation.amount * payload.rate, 2))
        .execution_options(synchronize_session=False)
    )
    db.execute(
        update(FundCategory)
        .where(FundCategory.book_id == book.id)
        .values(currency=payload.to_currency)
        .execution_options(synchronize_session=False)
    )
    book.currency = payload.to_currency


# ---- Members ----

@router.get("/{book_id}/members", response_model=list[BookMemberOut])
def list_members(book_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    get_member_book(db, current_user, book_id)
    rows = (
        db.query(BookMember, User)
        .join(User, User.id == BookMember.user_id)
        .filter(BookMember.book_id == book_id)
        .order_by(BookMember.joined_at)
        .all()
    )
    return [
        BookMemberOut(
            user_id=u.id, display_name=u.display_name, email=u.email, role=m.role,
            can_invite=_can_invite(m), joined_at=m.joined_at,
        )
        for m, u in rows
    ]


@router.patch("/{book_id}/members/{user_id}", response_model=BookMemberOut)
def update_member(
    book_id: uuid.UUID,
    user_id: uuid.UUID,
    payload: MemberUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """The owner lets a member invite people, or stops them."""
    _, me = get_member_book(db, current_user, book_id)
    _require_owner(me)
    target = db.query(BookMember).filter(BookMember.book_id == book_id, BookMember.user_id == user_id).first()
    if target is None:
        raise _error(404, "member_not_found", "This person isn't in the book.")
    if target.role != "owner":
        target.can_invite = payload.can_invite
    db.commit()
    user = db.get(User, user_id)
    return BookMemberOut(
        user_id=user.id, display_name=user.display_name, email=user.email, role=target.role,
        can_invite=_can_invite(target), joined_at=target.joined_at,
    )


@router.delete("/{book_id}/members/{user_id}", status_code=204)
def remove_member(
    book_id: uuid.UUID,
    user_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _, member = get_member_book(db, current_user, book_id)
    _require_owner(member)
    if user_id == current_user.id:
        raise _error(400, "book_owner_stays", "The owner can't remove themselves; delete the book instead.")
    db.query(BookMember).filter(BookMember.book_id == book_id, BookMember.user_id == user_id).delete()
    db.commit()


@router.post("/{book_id}/leave", status_code=204)
def leave_book(book_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    _, member = get_member_book(db, current_user, book_id)
    if member.role == "owner":
        raise _error(400, "book_owner_stays", "The owner can't leave; delete the book instead.")
    db.delete(member)
    db.commit()


# ---- Invites ----

def _pending(db: Session, book_id: uuid.UUID):
    return db.query(BookInvite).filter(
        BookInvite.book_id == book_id, BookInvite.accepted_by.is_(None), BookInvite.expires_at > _now()
    )


@router.post("/{book_id}/invites", response_model=InviteCreated, status_code=201)
def create_invite(
    book_id: uuid.UUID,
    payload: InviteCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    book, member = get_member_book(db, current_user, book_id)
    if book.is_personal:
        raise _error(400, "book_personal", "The Personal book can't be shared.")
    _require_inviter(member)
    _require_writable(db, current_user, book)
    email = payload.email.strip().lower() if payload.email else None
    if email == current_user.email.lower():
        raise _error(400, "invite_self", "You're already in this book.")
    members = db.query(func.count()).select_from(BookMember).filter(BookMember.book_id == book.id).scalar()
    if email:
        # A new invite for the same email replaces the old one.
        _pending(db, book.id).filter(BookInvite.email == email).delete(synchronize_session=False)
    if members + _pending(db, book.id).count() >= MAX_MEMBERS:
        raise _error(409, "book_full", f"A book can have up to {MAX_MEMBERS} people.", max=MAX_MEMBERS)
    token = secrets.token_urlsafe(24)
    invite = BookInvite(
        book_id=book.id,
        token_hash=_hash(token),
        email=email,
        created_by=current_user.id,
        expires_at=_now() + timedelta(days=INVITE_DAYS),
    )
    db.add(invite)
    db.commit()
    return InviteCreated(id=invite.id, email=invite.email, expires_at=invite.expires_at, token=token)


@router.get("/{book_id}/invites", response_model=list[InviteOut])
def list_invites(book_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    _, member = get_member_book(db, current_user, book_id)
    _require_inviter(member)
    return [
        InviteOut(id=i.id, email=i.email, expires_at=i.expires_at)
        for i in _pending(db, book_id).order_by(BookInvite.created_at)
    ]


@router.delete("/{book_id}/invites/{invite_id}", status_code=204)
def cancel_invite(
    book_id: uuid.UUID,
    invite_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _, member = get_member_book(db, current_user, book_id)
    _require_inviter(member)
    db.query(BookInvite).filter(BookInvite.id == invite_id, BookInvite.book_id == book_id).delete()
    db.commit()


@router.post("/join", response_model=BookOut)
def join_book(payload: JoinRequest, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    invite = db.query(BookInvite).filter(BookInvite.token_hash == _hash(payload.token)).with_for_update().first()
    if invite is None:
        raise _error(404, "invite_not_found", "This invite link isn't valid.")
    book = db.get(Book, invite.book_id)
    existing = (
        db.query(BookMember).filter(BookMember.book_id == book.id, BookMember.user_id == current_user.id).first()
    )
    if existing is not None:  # opened the link twice: just open the book
        return _out(db, current_user, book, existing)
    if invite.accepted_by is not None:
        raise _error(410, "invite_used", "This invite link was already used.")
    if invite.expires_at <= _now():
        raise _error(410, "invite_expired", "This invite link has expired. Ask for a new one.")
    if invite.email and invite.email != current_user.email.lower():
        raise _error(403, "invite_wrong_email", "This invite is for another email address.")
    members = db.query(func.count()).select_from(BookMember).filter(BookMember.book_id == book.id).scalar()
    if members >= MAX_MEMBERS:
        raise _error(409, "book_full", f"A book can have up to {MAX_MEMBERS} people.", max=MAX_MEMBERS)
    _require_room(db, current_user)
    member = BookMember(book_id=book.id, user_id=current_user.id, role="editor")
    db.add(member)
    invite.accepted_by = current_user.id
    invite.accepted_at = _now()
    db.commit()
    db.refresh(member)
    return _out(db, current_user, book, member)
