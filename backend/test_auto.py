"""Automatic transactions (routes/auto.py). The payment reader always runs;
with TEST_DATABASE_URL (an EMPTY Postgres, wiped; see test_books.py) the whole
flow runs too:

    python test_auto.py
    TEST_DATABASE_URL=postgresql+psycopg2://postgres:test@localhost:55432/postgres python test_auto.py
"""
import os
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal as D

URL = os.environ.get("TEST_DATABASE_URL")
if URL:
    assert "supabase" not in URL and "render" not in URL, "never point this at a real database"
os.environ["DATABASE_URL"] = URL or "postgresql+psycopg2://x:x@localhost/x"
os.environ.setdefault("SUPABASE_URL", "https://test.supabase.co")
os.environ["DEV_ONLY"] = "false"

from routes.auto import PaymentIn, find_amount, read_payment

# ---- Reading payments ----
assert find_amount("€12.34") == (D("12.34"), "EUR")
assert find_amount("Paid 12,34 € at Lidl") == (D("12.34"), "EUR")
assert find_amount("12,50 лв.") == (D("12.50"), "BGN")
assert find_amount("EUR 1.234,56") == (D("1234.56"), "EUR")
assert find_amount("$1,250") == (D("1250"), "USD")
assert find_amount("1 234,5 zł") == (D("1234.5"), "PLN")
assert find_amount("12.3") == (D("12.3"), None), "a bare number (Shortcuts without a currency)"
assert find_amount("Card added to Wallet") == (None, None)
assert find_amount("€0.00")[0] is None, "zero is no amount (Shortcuts sometimes sends 0)"

wallet = read_payment(PaymentIn(title="Lidl", text="€12.34 with Visa •••• 1234"))
assert wallet == {"merchant": "Lidl", "amount": D("12.34"), "currency": "EUR", "card_key": "visa 1234", "card_label": "Visa ••1234"}, wallet
other = read_payment(PaymentIn(title="Kaufland", text="12,34 лв. Mastercard **5678"))
assert other["card_key"] == "mastercard 5678" and other["currency"] == "BGN", other
shortcut = read_payment(PaymentIn(merchant="Starbucks", amount="4,50 €", card="Revolut Visa"))
assert shortcut["amount"] == D("4.50") and shortcut["card_key"] == "revolut visa" and shortcut["card_label"] == "Revolut Visa", shortcut
assert read_payment(PaymentIn(merchant="Starbucks", amount=3.2, card="Revolut"))["amount"] == D("3.20")
no_amount = read_payment(PaymentIn(merchant="Starbucks", amount=0, card="Revolut"))
assert no_amount["merchant"] == "Starbucks" and no_amount["amount"] is None, "kept as a detection without an amount"
assert read_payment(PaymentIn(title="Google Wallet", text="Your card is ready to use")) is None, "not a payment"
assert read_payment(PaymentIn(title="€5.00", text="Visa ••1111"))["merchant"] == "Card payment", "title is the amount"
assert read_payment(PaymentIn(text="Card is ready")) is None, "not a payment"
print("payment reader: ok")

if not URL:
    raise SystemExit("(set TEST_DATABASE_URL for the database flow)")

from alembic import command
from alembic.config import Config
from fastapi import Depends, Request
from fastapi.testclient import TestClient
from sqlalchemy import text

from auth import get_current_user
from database import SessionLocal, engine, get_db
from default_categories import seed_book
from main import app
from models.book import Book, BookMember
from models.fund_category import FundCategory
from models.push_subscription import PushSubscription
from models.transaction import Transaction
from models.user import User
import routes.auto as auto_routes

with engine.begin() as conn:
    conn.execute(text("DROP SCHEMA public CASCADE; CREATE SCHEMA public"))
cfg = Config(os.path.join(os.path.dirname(__file__), "alembic.ini"))
cfg.set_main_option("script_location", os.path.join(os.path.dirname(__file__), "alembic"))
command.upgrade(cfg, "head")
with engine.begin() as conn:
    conn.execute(text("INSERT INTO categories (id, user_id, name, type) VALUES (gen_random_uuid(), NULL, 'Unassigned', 'expense'), (gen_random_uuid(), NULL, 'Unassigned', 'income')"))

db = SessionLocal()
now = datetime.now(timezone.utc)


def make_user(name: str, premium: bool = True) -> User:
    user = User(auth_provider_id=name, email=f"{name}@x.com", display_name=name,
                premium_until=now + timedelta(days=30) if premium else None)
    db.add(user)
    db.flush()
    book = Book(name="Personal", currency="EUR", owner_id=user.id, is_personal=True)
    db.add(book)
    db.flush()
    db.add(BookMember(book_id=book.id, user_id=user.id, role="owner"))
    seed_book(db, book.id, user.id, "EUR")
    db.commit()
    return user


def as_user(request: Request, s=Depends(get_db)):
    return s.get(User, uuid.UUID(request.headers["x-test-user"]))


app.dependency_overrides[get_current_user] = as_user
client = TestClient(app)
call = lambda method, path, user=None, **kw: client.request(
    method, path, headers={"X-Test-User": str(user.id)} if user else {}, **kw)


def ok(resp, status=200):
    assert resp.status_code == status, (resp.status_code, resp.text)
    return resp.json() if resp.content else None


# Notices sent, instead of web push.
sent: list[tuple[str, dict]] = []
auto_routes.notify = lambda db, subs, key, **values: sent.append((key, values)) or 0

ann, free = make_user("ann"), make_user("free", premium=False)
fund = db.query(FundCategory).join(Book, Book.id == FundCategory.book_id).filter(Book.owner_id == ann.id).first()

assert ok(call("GET", "/auto", ann)) == {"mode": None, "has_address": False, "cards": [], "detected": []}
token = ok(call("POST", "/auto/address", ann))["token"]
pay = lambda body, t=token: ok(call("POST", f"/auto/payments/{t}", json=body))["status"]
assert call("POST", "/auto/payments/wrong-token-wrong-token", json={}).status_code == 404
assert pay({"merchant": "Lidl", "amount": 5}) == "off", "nothing happens until a mode is on"

# Free accounts can't turn it on.
assert call("PUT", "/auto/mode", free, json={"mode": "detect"}).status_code == 403

# Detect: the payment waits, the card is new and not connected.
ok(call("PUT", "/auto/mode", ann, json={"mode": "detect"}))
assert pay({"title": "Lidl", "text": "€12.34 with Visa •••• 1234"}) == "detected"
assert pay({"title": "Lidl", "text": "€12.34 with Visa •••• 1234"}) == "duplicate", "the same payment twice"
assert pay({"title": "Google Wallet", "text": "Card is ready"}) == "ignored"
state = ok(call("GET", "/auto", ann))
assert [c["label"] for c in state["cards"]] == ["Visa ••1234"] and state["cards"][0]["fund_category_id"] is None
[d] = state["detected"]
assert d["merchant"] == "Lidl" and D(d["amount"]) == D("12.34") and d["currency"] == "EUR" and d["card_label"] == "Visa ••1234"
assert sent[-1] == ("detected", {"merchant": "Lidl", "amount": "12.34 EUR"}), sent

# Connecting the card in detect mode adds nothing; the detection now carries the fund.
card_id = state["cards"][0]["id"]
state = ok(call("PUT", f"/auto/cards/{card_id}", ann, json={"fund_category_id": str(fund.id)}))
assert state["detected"][0]["fund_category_id"] == str(fund.id) and state["detected"][0]["book_id"] == str(fund.book_id)
# Someone else's fund can't be connected.
other_fund = db.query(FundCategory).join(Book, Book.id == FundCategory.book_id).filter(Book.owner_id == free.id).first()
assert call("PUT", f"/auto/cards/{card_id}", ann, json={"fund_category_id": str(other_fund.id)}).status_code == 404

# Automatic: connected card → added at once, Unassigned, flagged.
ok(call("PUT", "/auto/mode", ann, json={"mode": "auto"}))
assert pay({"title": "Kaufland", "text": "€7.50 with Visa •••• 1234"}) == "added"
db.expire_all()
added = db.query(Transaction).filter(Transaction.title == "Kaufland").one()
assert added.needs_review and added.amount == D("7.50") and added.fund_category_id == fund.id and added.created_by == ann.id
assert db.execute(text("SELECT name FROM categories WHERE id = :c"), dict(c=added.category_id)).scalar() == "Unassigned"
assert sent[-1][0] == "added"
listed = ok(call("GET", "/transactions", ann))
assert next(t for t in listed if t["title"] == "Kaufland")["needs_review"] is True
# Any edit clears the flag.
ok(call("PATCH", f"/transactions/{added.id}", ann, json={"title": "Kaufland Mall"}))
db.expire_all()
assert not db.get(Transaction, added.id).needs_review

# A new card in automatic mode still waits, until connected; then its waiting payments are added.
assert pay({"merchant": "Starbucks", "amount": "4,50 €", "card": "Revolut Visa"}) == "detected"
assert pay({"merchant": "Shell", "amount": 0, "card": "Revolut Visa"}) == "detected", "no amount: waits"
state = ok(call("GET", "/auto", ann))
revolut = next(c for c in state["cards"] if c["label"] == "Revolut Visa")
state = ok(call("PUT", f"/auto/cards/{revolut['id']}", ann, json={"fund_category_id": str(fund.id)}))
assert sorted(d["merchant"] for d in state["detected"]) == ["Lidl", "Shell"], state["detected"]
db.expire_all()
assert db.query(Transaction).filter(Transaction.title == "Starbucks", Transaction.needs_review.is_(True)).count() == 1

# Dismissing a detection.
for d in state["detected"]:
    ok(call("DELETE", f"/auto/detected/{d['id']}", ann), 204)
assert ok(call("GET", "/auto", ann))["detected"] == []

# A new address turns the old one off.
new_token = ok(call("POST", "/auto/address", ann))["token"]
assert call("POST", f"/auto/payments/{token}", json={"merchant": "X", "amount": 1}).status_code == 404
assert pay({"merchant": "Aldi", "amount": 2, "card": "Revolut Visa"}, new_token) == "added"

# Premium ended: payments are dropped.
ann_row = db.get(User, ann.id)
ann_row.premium_until = now - timedelta(days=1)
db.commit()
assert pay({"merchant": "Aldi", "amount": 3}, new_token) == "premium_required"

# Push texts are saved with the subscription (routes/push.py).
import routes.push as push_routes
push_routes.settings.VAPID_PUBLIC_KEY = push_routes.settings.VAPID_PRIVATE_KEY = "x"
ok(call("PUT", "/push/subscription", ann, json={
    "endpoint": "https://push.example/1", "keys": {"p256dh": "a", "auth": "b"}, "times": [], "timezone": "UTC",
    "title": "", "body": "", "texts": {"update": {"title": "Fi-Track {version}", "body": "Ready", "extra": "dropped"}},
}), 204)
db.expire_all()
sub = db.query(PushSubscription).one()
assert sub.texts == {"update": {"title": "Fi-Track {version}", "body": "Ready"}}, sub.texts
delivered = []
push_routes.deliver = lambda db, s, title, body, ttl=3600: delivered.append((title, body)) or True
assert push_routes.notify(db, [sub], "update", version="1.2.0") == 1 and delivered == [("Fi-Track 1.2.0", "Ready")]
assert push_routes.notify(db, [sub], "detected") == 0, "no text for it: skipped"
print("automatic transactions: ok")
