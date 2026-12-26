"""Automatic transactions (Premium, opt in): card payments made with Google
Wallet or Apple Pay, sent here by the user's phone, become transactions or
wait for the user to add them.

Every source posts to POST /auto/payments/<personal token>: an iPhone Shortcuts
automation (Wallet "Transaction" trigger), an Android automation app
(MacroDroid / Tasker, reading Google Wallet's notification), or the Android
app's own notification reader. Fields: merchant, amount, currency, card when
the source knows them, or the notification's title and text to read them from.

Mode "detect": the payment waits in detected_payments until the user adds it
(the app opens Add transaction filled in) or dismisses it. Mode "auto": it's
added at once as an expense in the card's fund, category Unassigned, flagged
needs_review. A card not connected to a fund always waits as a detection.
"""

import hashlib
import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from auth import get_current_user
from books import writable_book_ids
from database import get_db
from default_categories import UNASSIGNED
from models.auto_tx import DetectedPayment, PaymentCard
from models.book import BookMember
from models.category import Category, CategoryType
from models.fund_category import FundCategory
from models.push_subscription import PushSubscription
from models.transaction import Transaction, TransactionType
from models.user import User
from plan import is_premium
from routes.push import notify

router = APIRouter(prefix="/auto", tags=["auto"])

# The same payment from two sources (say MacroDroid and the app) within this
# long is saved once.
DUPLICATE_WINDOW = timedelta(minutes=3)
# Detections kept waiting per account; more are dropped (a runaway automation).
MAX_WAITING = 200


# ---- Reading a payment ----

_SYMBOLS = {"€": "EUR", "$": "USD", "£": "GBP", "лв": "BGN", "zł": "PLN", "lei": "RON", "¥": "JPY", "₩": "KRW", "R$": "BRL"}
_CODES = "EUR|USD|GBP|BGN|PLN|RON|CHF|CZK|HUF|SEK|NOK|DKK|JPY|KRW|CNY|BRL|CAD|AUD"
_CUR = rf"(?:{_CODES}|R\$|€|\$|£|лв\.?|zł|lei|¥|₩)"
_NUM = r"\d{1,3}(?:[ \u00a0\u202f.,]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?"
_AMOUNT = re.compile(rf"(?P<c1>{_CUR})\s?(?P<n1>{_NUM})|(?P<n2>{_NUM})\s?(?P<c2>{_CUR})", re.IGNORECASE)
_BARE = re.compile(rf"^\s*-?(?P<n>{_NUM})\s*$")
_LAST4 = re.compile(r"(?:[•·*●]+|\.{2,}|[xX]{2,})\s?(\d{4})\b")
_NETWORK = re.compile(r"\b(visa|mastercard|maestro|amex|american express|discover)\b", re.IGNORECASE)


def _number(text: str) -> Decimal | None:
    s = re.sub(r"[ \u00a0\u202f]", "", text)
    if "," in s and "." in s:  # the later one is the decimal point
        s = s.replace(",", "") if s.rfind(".") > s.rfind(",") else s.replace(".", "").replace(",", ".")
    elif "," in s or "." in s:
        sep = "," if "," in s else "."
        head, _, tail = s.rpartition(sep)
        # 12,50 / 12.5 are decimals; 1,250 / 1.250 are thousands
        s = f"{head.replace(sep, '')}.{tail}" if len(tail) in (1, 2) else s.replace(sep, "")
    try:
        value = Decimal(s)
    except InvalidOperation:
        return None
    return value if value > 0 else None


def find_amount(text: str) -> tuple[Decimal | None, str | None]:
    """The first amount with a currency in the text ("€12.34", "12,34 лв."),
    or a bare number when that's all there is ("12.34")."""
    m = _AMOUNT.search(text or "")
    if m:
        cur = (m["c1"] or m["c2"]).rstrip(".")
        code = _SYMBOLS.get(cur) or _SYMBOLS.get(cur.lower()) or cur.upper()
        return _number(m["n1"] or m["n2"]), code
    m = _BARE.match(text or "")
    return (_number(m["n"]), None) if m else (None, None)


def find_card(text: str, name: str | None) -> tuple[str, str]:
    """(key, label): network and last 4 digits when shown, else the card's name."""
    last4 = _LAST4.search(text or "")
    if last4:
        network = _NETWORK.search(text or "")
        brand = network[1].title() if network else "Card"
        return f"{brand.lower()} {last4[1]}", f"{brand} ••{last4[1]}"
    if name and name.strip():
        return name.strip().lower()[:100], name.strip()[:100]
    return "card", "Card"


class PaymentIn(BaseModel):
    merchant: str | None = Field(default=None, max_length=200)
    # A number, or text as Shortcuts formats it ("12,34 €").
    amount: float | str | None = None
    currency: str | None = Field(default=None, max_length=10)
    card: str | None = Field(default=None, max_length=200)
    title: str | None = Field(default=None, max_length=500)
    text: str | None = Field(default=None, max_length=2000)
    source: str | None = Field(default=None, max_length=40)


def read_payment(p: PaymentIn) -> dict | None:
    """What the payment was, or None when it isn't one (another notification
    from the wallet app)."""
    title, text = (p.title or "").strip(), (p.text or "").strip()
    amount = currency = None
    if isinstance(p.amount, (int, float)):
        amount = Decimal(str(p.amount)).quantize(Decimal("0.01")) if p.amount > 0 else None
    elif isinstance(p.amount, str):
        amount, currency = find_amount(p.amount)
    if amount is None and (title or text):
        amount, currency = find_amount(f"{title}\n{text}")
    merchant = (p.merchant or "").strip()
    # A notification without an amount isn't a payment ("Card is ready");
    # a Shortcut names the merchant, and may still send Amount as 0.
    if not merchant and amount is None:
        return None
    if not merchant and title and find_amount(title)[0] is None:
        merchant = title
    key, label = find_card(f"{p.card or ''} {title} {text}", p.card)
    return {
        "merchant": (merchant or "Card payment")[:200],
        "amount": amount,
        "currency": (p.currency or currency or "").upper()[:10] or None,
        "card_key": key,
        "card_label": label,
    }


# ---- Receiving payments ----

def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _unassigned_expense(db: Session) -> Category:
    return db.scalar(
        select(Category).where(
            Category.book_id.is_(None), Category.name == UNASSIGNED, Category.type == CategoryType.expense
        )
    )


def _usable_fund(db: Session, user: User, fund_id: uuid.UUID | None) -> FundCategory | None:
    """The card's fund, if the user can still add to its book."""
    fund = db.get(FundCategory, fund_id) if fund_id else None
    return fund if fund and fund.book_id in writable_book_ids(db, user) else None


def _add_transaction(db: Session, user: User, fund: FundCategory, merchant: str, amount: Decimal, when: datetime) -> Transaction:
    tx = Transaction(
        title=merchant,
        fund_category_id=fund.id,
        category_id=_unassigned_expense(db).id,
        amount=amount,
        currency=fund.currency,
        type=TransactionType.expense,
        occurred_at=when,
        client_generated_id=uuid.uuid4(),
        created_by=user.id,
        needs_review=True,
    )
    db.add(tx)
    return tx


def _is_duplicate(db: Session, user: User, merchant: str, amount: Decimal | None, now: datetime) -> bool:
    since = now - DUPLICATE_WINDOW
    if db.scalar(
        select(DetectedPayment.id).where(
            DetectedPayment.user_id == user.id,
            DetectedPayment.created_at > since,
            DetectedPayment.merchant == merchant,
            DetectedPayment.amount.is_(None) if amount is None else DetectedPayment.amount == amount,
        )
    ):
        return True
    return amount is not None and db.scalar(
        select(Transaction.id).where(
            Transaction.created_by == user.id,
            Transaction.needs_review.is_(True),
            Transaction.created_at > since,
            Transaction.title == merchant,
            Transaction.amount == amount,
        )
    ) is not None


def _money(amount: Decimal | None, currency: str | None) -> str:
    return f"{amount:.2f} {currency or ''}".strip() if amount is not None else ""


@router.post("/payments/{token}")
def receive_payment(token: str, payload: PaymentIn, db: Session = Depends(get_db)) -> dict:
    user = db.scalar(select(User).where(User.auto_tx_token_hash == _hash(token))) if len(token) >= 20 else None
    if user is None:
        raise HTTPException(status_code=404, detail="Unknown address")
    if not user.auto_tx_mode:
        return {"status": "off"}
    if not is_premium(user):
        return {"status": "premium_required"}
    payment = read_payment(payload)
    if payment is None:
        return {"status": "ignored"}

    now = datetime.now(timezone.utc)
    merchant, amount = payment["merchant"], payment["amount"]
    if _is_duplicate(db, user, merchant, amount, now):
        return {"status": "duplicate"}

    card = db.scalar(select(PaymentCard).where(PaymentCard.user_id == user.id, PaymentCard.key == payment["card_key"]))
    if card is None:
        card = PaymentCard(user_id=user.id, key=payment["card_key"], label=payment["card_label"])
        db.add(card)
        db.flush()
    fund = _usable_fund(db, user, card.fund_category_id)
    subs = db.scalars(select(PushSubscription).where(PushSubscription.user_id == user.id)).all()

    if user.auto_tx_mode == "auto" and fund is not None and amount is not None:
        _add_transaction(db, user, fund, merchant, amount, now)
        db.commit()
        notify(db, subs, "added", merchant=merchant, amount=_money(amount, fund.currency))
        return {"status": "added"}

    waiting = db.query(DetectedPayment).filter(DetectedPayment.user_id == user.id).count()
    if waiting >= MAX_WAITING:
        return {"status": "too_many_waiting"}
    db.add(
        DetectedPayment(
            user_id=user.id,
            card_id=card.id,
            merchant=merchant,
            amount=amount,
            currency=payment["currency"],
            occurred_at=now,
            raw=payload.model_dump(exclude_none=True),
        )
    )
    db.commit()
    notify(db, subs, "detected", merchant=merchant, amount=_money(amount, payment["currency"]))
    return {"status": "detected"}


# ---- The app's settings ----

class CardOut(BaseModel):
    id: uuid.UUID
    label: str
    fund_category_id: uuid.UUID | None
    book_id: uuid.UUID | None


class DetectedOut(BaseModel):
    id: uuid.UUID
    merchant: str
    amount: Decimal | None
    currency: str | None
    occurred_at: datetime
    card_id: uuid.UUID | None
    card_label: str | None
    fund_category_id: uuid.UUID | None
    book_id: uuid.UUID | None


class AutoOut(BaseModel):
    mode: Literal["detect", "auto"] | None
    has_address: bool
    cards: list[CardOut]
    detected: list[DetectedOut]


def _state(db: Session, user: User) -> AutoOut:
    cards = db.scalars(select(PaymentCard).where(PaymentCard.user_id == user.id).order_by(PaymentCard.created_at)).all()
    fund_book = {
        f.id: f.book_id
        for f in db.scalars(select(FundCategory).where(FundCategory.id.in_([c.fund_category_id for c in cards if c.fund_category_id])))
    }
    by_id = {c.id: c for c in cards}
    card_out = lambda c: CardOut(id=c.id, label=c.label, fund_category_id=c.fund_category_id, book_id=fund_book.get(c.fund_category_id))
    detected = db.scalars(
        select(DetectedPayment).where(DetectedPayment.user_id == user.id).order_by(DetectedPayment.occurred_at.desc())
    ).all()
    return AutoOut(
        mode=user.auto_tx_mode,
        has_address=user.auto_tx_token_hash is not None,
        cards=[card_out(c) for c in cards],
        detected=[
            DetectedOut(
                id=d.id,
                merchant=d.merchant,
                amount=d.amount,
                currency=d.currency,
                occurred_at=d.occurred_at,
                card_id=d.card_id,
                card_label=by_id[d.card_id].label if d.card_id in by_id else None,
                fund_category_id=by_id[d.card_id].fund_category_id if d.card_id in by_id else None,
                book_id=fund_book.get(by_id[d.card_id].fund_category_id) if d.card_id in by_id else None,
            )
            for d in detected
        ],
    )


@router.get("", response_model=AutoOut)
def get_auto(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    return _state(db, user)


class ModeIn(BaseModel):
    mode: Literal["detect", "auto"] | None


@router.put("/mode", response_model=AutoOut)
def set_mode(payload: ModeIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    if payload.mode and not is_premium(user):
        raise HTTPException(status_code=403, detail={"code": "premium_required", "message": "Automatic transactions are a Premium feature."})
    user.auto_tx_mode = payload.mode
    db.commit()
    return _state(db, user)


@router.post("/address")
def new_address(db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> dict:
    """A new personal token for the payments address; the old one stops working.
    Only its hash is kept, so the app shows the address right after making it."""
    token = secrets.token_urlsafe(24)
    user.auto_tx_token_hash = _hash(token)
    db.commit()
    return {"token": token}


class CardIn(BaseModel):
    fund_category_id: uuid.UUID | None


@router.put("/cards/{card_id}", response_model=AutoOut)
def connect_card(card_id: uuid.UUID, payload: CardIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    card = db.scalar(select(PaymentCard).where(PaymentCard.id == card_id, PaymentCard.user_id == user.id))
    if card is None:
        raise HTTPException(status_code=404, detail="Card not found")
    if payload.fund_category_id is not None:
        member = db.scalar(
            select(FundCategory.id)
            .join(BookMember, BookMember.book_id == FundCategory.book_id)
            .where(FundCategory.id == payload.fund_category_id, BookMember.user_id == user.id)
        )
        if member is None:
            raise HTTPException(status_code=404, detail="Fund category not found")
    card.fund_category_id = payload.fund_category_id
    # In automatic mode, what this card already has waiting is added now.
    fund = _usable_fund(db, user, card.fund_category_id)
    if user.auto_tx_mode == "auto" and fund is not None and is_premium(user):
        for d in db.scalars(select(DetectedPayment).where(DetectedPayment.card_id == card.id, DetectedPayment.amount.is_not(None))):
            _add_transaction(db, user, fund, d.merchant, d.amount, d.occurred_at)
            db.delete(d)
    db.commit()
    return _state(db, user)


@router.delete("/cards/{card_id}", response_model=AutoOut)
def forget_card(card_id: uuid.UUID, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    card = db.scalar(select(PaymentCard).where(PaymentCard.id == card_id, PaymentCard.user_id == user.id))
    if card is not None:
        db.delete(card)
        db.commit()
    return _state(db, user)


@router.delete("/detected/{detected_id}", status_code=204)
def dismiss_detected(detected_id: uuid.UUID, db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    d = db.scalar(select(DetectedPayment).where(DetectedPayment.id == detected_id, DetectedPayment.user_id == user.id))
    if d is not None:
        db.delete(d)
        db.commit()
