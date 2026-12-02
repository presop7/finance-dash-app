"""Which book a request works in, and who may write to it.

The app sends the open book as the X-Book-Id header. Without it the request
works in the user's Personal book, which keeps app versions from before books
working unchanged.
"""
import uuid

from fastapi import Depends, HTTPException, Request
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from auth import get_current_user
from database import get_db
from models.book import Book, BookMember
from models.category import Category
from models.fund_category import FundCategory
from models.goal import Goal
from models.transaction import DeletedTransaction, Transaction
from models.user import User

MAX_MEMBERS = 5
# Live testers (main): no Premium, so one flat limit; dev has plan.book_limit
# (free 2, Premium 3, more bought one by one).
BOOK_LIMIT = 5


def book_limit(user: User) -> int:
    return BOOK_LIMIT


def _not_found() -> HTTPException:
    return HTTPException(status_code=404, detail={"code": "book_not_found", "message": "Book not found"})


def personal_book(db: Session, user: User) -> Book:
    book = db.query(Book).filter(Book.owner_id == user.id, Book.is_personal.is_(True)).first()
    if book is None:  # every account gets one at sign-up (auth.py)
        raise _not_found()
    return book


def memberships(db: Session, user: User) -> list[tuple[Book, BookMember]]:
    """The user's books: Personal first, then in the order they got them."""
    rows = (
        db.query(Book, BookMember)
        .join(BookMember, BookMember.book_id == Book.id)
        .filter(BookMember.user_id == user.id)
        .order_by(Book.is_personal.desc(), BookMember.joined_at, Book.id)
        .all()
    )
    return [(book, member) for book, member in rows]


def writable_book_ids(db: Session, user: User) -> set[uuid.UUID]:
    """Books past the account's limit (Premium ended) are read-only: the
    newest ones go first. Nothing is deleted; renewing or buying a book slot
    makes them writable again."""
    return {book.id for book, _ in memberships(db, user)[: book_limit(user)]}


def get_member_book(db: Session, user: User, book_id: uuid.UUID) -> tuple[Book, BookMember]:
    row = (
        db.query(Book, BookMember)
        .join(BookMember, BookMember.book_id == Book.id)
        .filter(Book.id == book_id, BookMember.user_id == user.id)
        .first()
    )
    if row is None:
        raise _not_found()
    return row[0], row[1]


def current_book(
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Book:
    raw = request.headers.get("x-book-id")
    if not raw:
        book = personal_book(db, current_user)
    else:
        try:
            book_id = uuid.UUID(raw)
        except ValueError:
            raise _not_found()
        book, _ = get_member_book(db, current_user, book_id)
    if request.method != "GET" and book.id not in writable_book_ids(db, current_user):
        raise HTTPException(
            status_code=403,
            detail={"code": "book_read_only", "message": "This book is read-only on your current plan."},
        )
    return book


def book_owner(db: Session, book: Book) -> User:
    """Free-plan limits inside a book (funds, goals) follow its owner's plan."""
    return db.get(User, book.owner_id)


def delete_book_data(db: Session, book_id: uuid.UUID) -> None:
    """Removes a book and everything in it (no commit)."""
    funds = select(FundCategory.id).where(FundCategory.book_id == book_id)
    db.execute(delete(Transaction).where(Transaction.fund_category_id.in_(funds)))
    db.execute(delete(Goal).where(Goal.book_id == book_id))  # allocations cascade
    db.execute(delete(FundCategory).where(FundCategory.book_id == book_id))
    db.execute(delete(Category).where(Category.book_id == book_id))
    db.execute(delete(DeletedTransaction).where(DeletedTransaction.book_id == book_id))
    db.execute(delete(Book).where(Book.id == book_id))  # members, invites cascade
