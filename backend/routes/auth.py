import json
import logging
import urllib.error
import urllib.request
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from auth import get_current_user
from books import delete_book_data, memberships, personal_book
from config import settings
from database import get_db
from models.book import BookMember
from models.push_subscription import PushSubscription
from models.user import User
from routes.books import convert_book_currency
from schemas.user import CurrencyConversion, UserOut, UserSettingsUpdate

router = APIRouter(prefix="/auth", tags=["auth"])
logger = logging.getLogger(__name__)


@router.get("/me", response_model=UserOut)
def read_current_user(current_user: User = Depends(get_current_user)):
    return current_user


@router.patch("/me", response_model=UserOut)
def update_current_user_settings(
    payload: UserSettingsUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    data = payload.model_dump(exclude_unset=True)
    for field, value in data.items():
        setattr(current_user, field, value)
    if "currency" in data:
        # The account's currency is its Personal book's (set without
        # converting, as the first-run currency prompt does).
        personal_book(db, current_user).currency = data["currency"]
    db.commit()
    db.refresh(current_user)
    return current_user


@router.post("/me/convert-currency", response_model=UserOut)
def convert_currency(
    payload: CurrencyConversion,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """The Personal book's currency, which is also the account's (app
    versions from before books read it there). Other books: POST
    /books/{id}/convert-currency."""
    book = personal_book(db, current_user)
    convert_book_currency(db, book, payload)
    current_user.currency = book.currency
    db.commit()
    db.refresh(current_user)
    return current_user


@router.post("/me/request-dev-access", response_model=UserOut)
def request_dev_access(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Asks for the Play test version. Shows up in the users table as
    dev_access_requested_at; ticking dev_access there lets them in."""
    if current_user.dev_access_requested_at is None:
        current_user.dev_access_requested_at = datetime.now(timezone.utc)
        db.commit()
        db.refresh(current_user)
    return current_user


@router.delete("/me", status_code=204)
def delete_account(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Deletes the account and everything in it, then the sign-in itself.
    (A store subscription is separate: it's cancelled in Google Play.)

    Books: a book the user owns passes to its longest-standing other member,
    or is deleted with everything in it if there is none (always so for
    Personal). In other people's books, what the user added stays; only
    their name comes off it (the database sets created_by etc. to null)."""
    if not settings.SUPABASE_SERVICE_ROLE_KEY:
        raise HTTPException(status_code=503, detail="Account deletion isn't set up on the server yet.")
    for book, member in memberships(db, current_user):
        if member.role != "owner":
            continue  # the membership goes with the user (cascade)
        heir = (
            db.query(BookMember)
            .filter(BookMember.book_id == book.id, BookMember.user_id != current_user.id)
            .order_by(BookMember.joined_at)
            .first()
        )
        if heir is None or book.is_personal:
            delete_book_data(db, book.id)
        else:
            heir.role = "owner"
            book.owner_id = heir.user_id
    db.query(PushSubscription).filter(PushSubscription.user_id == current_user.id).delete(synchronize_session=False)
    auth_id = current_user.auth_provider_id
    db.delete(current_user)
    db.commit()
    _delete_sign_in(auth_id)


def _admin_headers(key: str) -> dict:
    # Either kind of Supabase admin key works: the legacy service_role key (a
    # JWT, also sent as the bearer token) or a new secret key (sb_secret_...,
    # which goes in the apikey header only — it isn't a JWT).
    headers = {"apikey": key, "User-Agent": "finance-dash-api/1.0"}
    if key.startswith("eyJ"):
        headers["Authorization"] = f"Bearer {key}"
    return headers


def _delete_sign_in(auth_provider_id: str) -> None:
    """Removes the Supabase Auth user (email, Google link). The data is
    already gone; if this fails, signing in again just starts a new, empty
    account, so it's logged rather than reported to the user."""
    key = settings.SUPABASE_SERVICE_ROLE_KEY
    request = urllib.request.Request(
        f"{settings.SUPABASE_URL}/auth/v1/admin/users/{auth_provider_id}",
        method="DELETE",
        headers=_admin_headers(key),
    )
    try:
        with urllib.request.urlopen(request, timeout=20):
            return
    except urllib.error.HTTPError as exc:
        logger.error("Supabase refused deleting auth user %s: %s %s", auth_provider_id, exc.code, exc.read()[:300])
    except (urllib.error.URLError, TimeoutError) as exc:
        logger.error("Couldn't reach Supabase to delete auth user %s: %s", auth_provider_id, exc)
