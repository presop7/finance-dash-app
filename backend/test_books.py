"""Books (live testers: no Premium, a flat limit of 5) against a real,
throwaway Postgres, as several accounts. The schema comes from dev's
migrations (the database is shared; main never migrates it), so build it
there first, then run this:

    docker run -d --rm --name fitrack-books-test -e POSTGRES_PASSWORD=test -p 55432:5432 postgres:16-alpine
    (dev worktree) DATABASE_URL=... python -m alembic upgrade head
    TEST_DATABASE_URL=postgresql+psycopg2://postgres:test@localhost:55432/postgres python test_books.py
"""
import os
import uuid
from datetime import datetime, timedelta, timezone

URL = os.environ.get("TEST_DATABASE_URL")
if not URL:
    raise SystemExit("Set TEST_DATABASE_URL to an empty Postgres database (see the docstring).")
assert "supabase" not in URL and "render" not in URL, "never point this at a real database"
os.environ["DATABASE_URL"] = URL
os.environ.setdefault("SUPABASE_URL", "https://test.supabase.co")
os.environ["SUPABASE_SERVICE_ROLE_KEY"] = "test"
os.environ["DEV_ONLY"] = "false"

from fastapi import Depends, Request
from fastapi.testclient import TestClient
from sqlalchemy import text

import routes.auth as auth_routes
from auth import get_current_user
from database import SessionLocal, engine, get_db
from default_categories import seed_book
from main import app
from models.book import Book, BookMember
from models.user import User

# ---- Empty the (dev-migrated) database ----
with engine.begin() as conn:
    assert conn.execute(text("SELECT to_regclass('public.books')")).scalar(), "migrate with dev's alembic first"
    conn.execute(text("TRUNCATE users CASCADE"))

# ---- The API, as several accounts ----
db = SessionLocal()
now = datetime.now(timezone.utc)


def make_user(name: str) -> User:
    """What sign-up does (auth._resolve_user), without a Supabase token."""
    user = User(auth_provider_id=name, email=f"{name}@x.com", display_name=name.title())
    db.add(user)
    db.flush()
    personal = Book(name="Personal", currency="EUR", owner_id=user.id, is_personal=True)
    db.add(personal)
    db.flush()
    db.add(BookMember(book_id=personal.id, user_id=user.id, role="owner"))
    seed_book(db, personal.id, user.id, "EUR")
    db.commit()
    return user


ann, ben, cat = make_user("ann"), make_user("ben"), make_user("cat")


def as_user(request: Request, s=Depends(get_db)):
    # Same session as the route, like the real get_current_user.
    return s.get(User, uuid.UUID(request.headers["x-test-user"]))


app.dependency_overrides[get_current_user] = as_user
client = TestClient(app)


def call(method: str, path: str, user, book=None, **kw):
    headers = {"X-Test-User": str(user.id if hasattr(user, "id") else user)}
    if book:
        headers["X-Book-Id"] = str(book)
    return client.request(method, path, headers=headers, **kw)


def ok(resp, status=200):
    assert resp.status_code == status, (resp.status_code, resp.text)
    return resp.json() if resp.content else None


def code(resp):
    return resp.json()["detail"]["code"]


def tx(fund, cat_id, title="Milk"):
    return {"title": title, "fund_category_id": fund, "category_id": cat_id, "amount": 3, "currency": "EUR",
            "type": "expense", "occurred_at": now.isoformat(), "client_generated_id": str(uuid.uuid4())}


# No header: the Personal book (app versions from before books).
assert ok(call("GET", "/transactions", ann)) == []

# Create books up to the limit: 5 for everyone (Personal included).
home = ok(call("POST", "/books", ann, json={"name": "Home", "currency": "EUR", "color": "#1D9E75"}), 201)
assert home["role"] == "owner" and not home["is_personal"] and home["member_count"] == 1
work = ok(call("POST", "/books", ann, json={"name": "Work", "currency": "USD"}), 201)
extra = [ok(call("POST", "/books", ann, json={"name": n, "currency": "EUR"}), 201) for n in ("A", "B")]
r = call("POST", "/books", ann, json={"name": "Sixth", "currency": "EUR"})
assert r.status_code == 403 and code(r) == "book_limit" and r.json()["detail"]["limit"] == 5
for b in extra:
    ok(call("DELETE", f"/books/{b['id']}", ann), 204)
listing = ok(call("GET", "/books", ann))
assert [b["name"] for b in listing["books"]] == ["Personal", "Home", "Work"] and listing["limit"] == 5

# A new book has its own funds and categories.
home_funds = ok(call("GET", "/fund_categories", ann, home["id"]))
assert {f["name"] for f in home_funds} == {"Cash", "Unassigned"}
assert {f["currency"] for f in ok(call("GET", "/fund_categories", ann, work["id"]))} == {"USD"}
home_cash = next(f["id"] for f in home_funds if f["name"] == "Cash")
home_food = next(c["id"] for c in ok(call("GET", "/categories", ann, home["id"])) if c["name"] == "Food")
personal_cash = next(f["id"] for f in ok(call("GET", "/fund_categories", ann)) if f["name"] == "Cash")

# Nothing mixes: a Personal fund can't be used in Home.
r = call("POST", "/transactions", ann, home["id"], json=tx(personal_cash, home_food))
assert r.status_code == 404
ok(call("POST", "/transactions", ann, home["id"], json=tx(home_cash, home_food, "Rent")), 201)
assert ok(call("GET", "/transactions", ann)) == [], "Personal stays empty"

# Personal is never shared or deleted.
personal_id = listing["books"][0]["id"]
assert code(call("POST", f"/books/{personal_id}/invites", ann, json={"email": "ben@x.com"})) == "book_personal"
assert code(call("DELETE", f"/books/{personal_id}", ann)) == "book_personal"

# Invite Ben. Cat can't use his link; Ben can, once.
invite = ok(call("POST", f"/books/{home['id']}/invites", ann, json={"email": "Ben@X.com"}), 201)
assert invite["email"] == "ben@x.com"
assert code(call("POST", "/books/join", cat, json={"token": invite["token"]})) == "invite_wrong_email"
joined = ok(call("POST", "/books/join", ben, json={"token": invite["token"]}))
assert joined["role"] == "editor" and joined["member_count"] == 2 and joined["owner_name"] == "Ann"
assert ok(call("POST", "/books/join", ben, json={"token": invite["token"]}))["id"] == home["id"], "twice: no error"
assert ok(call("GET", f"/books/{home['id']}/invites", ann)) == []
assert code(call("POST", "/books/join", ben, json={"token": "not-a-real-token"})) == "invite_not_found"

# Ben and Ann see and change the same book.
assert [t["title"] for t in ok(call("GET", "/transactions", ben, home["id"]))] == ["Rent"]
since = ok(call("GET", "/transactions/changes?since=2000-01-01T00:00:00Z", ann, home["id"]))["server_time"]
milk = ok(call("POST", "/transactions", ben, home["id"], json=tx(home_cash, home_food)), 201)
assert milk["created_by"] == str(ben.id)
changes = ok(call("GET", "/transactions/changes", ann, home["id"], params={"since": since}))
assert [t["title"] for t in changes["transactions"]] == ["Milk"]
edited = ok(call("PATCH", f"/transactions/{milk['id']}", ann, home["id"], json={"title": "Oat milk"}))
assert edited["created_by"] == str(ben.id) and edited["updated_by"] == str(ann.id)
ok(call("DELETE", f"/transactions/{milk['id']}", ben, home["id"]), 204)
changes = ok(call("GET", "/transactions/changes", ann, home["id"], params={"since": since}))
assert changes["deleted_ids"] == [milk["id"]], "a partner's deletion reaches the other member"
members = ok(call("GET", f"/books/{home['id']}/members", ben))
assert [(m["display_name"], m["role"]) for m in members] == [("Ann", "owner"), ("Ben", "editor")]

# Strangers get nothing; editors can't manage the book.
assert call("GET", "/transactions", cat, home["id"]).status_code == 404
assert call("GET", "/transactions", cat, "not-a-uuid").status_code == 404
assert code(call("PATCH", f"/books/{home['id']}", ben, json={"name": "Mine"})) == "book_owner_only"
assert code(call("POST", f"/books/{home['id']}/invites", ben, json={"email": "cat@x.com"})) == "book_no_invite"

# The owner can let an editor invite (and take it back); only the owner can.
home_for_ben = next(b for b in ok(call("GET", "/books", ben))["books"] if b["id"] == home["id"])
assert home_for_ben["can_invite"] is False and home_for_ben["max_members"] == 5
assert code(call("PATCH", f"/books/{home['id']}/members/{ann.id}", ben, json={"can_invite": True})) == "book_owner_only"
assert ok(call("PATCH", f"/books/{home['id']}/members/{ben.id}", ann, json={"can_invite": True}))["can_invite"] is True
assert next(b for b in ok(call("GET", "/books", ben))["books"] if b["id"] == home["id"])["can_invite"] is True
by_ben = ok(call("POST", f"/books/{home['id']}/invites", ben, json={}), 201)
assert len(ok(call("GET", f"/books/{home['id']}/invites", ben))) == 1
ok(call("DELETE", f"/books/{home['id']}/invites/{by_ben['id']}", ben), 204)
ok(call("PATCH", f"/books/{home['id']}/members/{ben.id}", ann, json={"can_invite": False}))
assert code(call("POST", f"/books/{home['id']}/invites", ben, json={})) == "book_no_invite"
members = {m["display_name"]: m["can_invite"] for m in ok(call("GET", f"/books/{home['id']}/members", ann))}
assert members == {"Ann": True, "Ben": False}, members

# Joined books count toward the 5 too: Ben is in Personal + Home.
assert ok(call("GET", "/books", ben))["limit"] == 5
bens = ok(call("POST", "/books", ben, json={"name": "Ben's", "currency": "EUR"}), 201)
ok(call("DELETE", f"/books/{bens['id']}", ben), 204)

# Currency per book: converting Work leaves Personal alone.
ok(call("POST", f"/books/{work['id']}/convert-currency", ann, json={"from_currency": "USD", "to_currency": "EUR", "rate": "0.9"}))
assert ok(call("GET", "/auth/me", ann))["currency"] == "EUR"
assert {f["currency"] for f in ok(call("GET", "/fund_categories", ann, work["id"]))} == {"EUR"}
# The old route always means Personal, whatever book header comes with it.
ok(call("POST", "/auth/me/convert-currency", ann, work["id"], json={"from_currency": "EUR", "to_currency": "BGN", "rate": "2"}))
assert ok(call("GET", "/auth/me", ann))["currency"] == "BGN"
assert {b["name"]: b["currency"] for b in ok(call("GET", "/books", ann))["books"]} == {"Personal": "BGN", "Home": "EUR", "Work": "EUR"}
# Changing only the label of a book.
assert ok(call("PATCH", f"/books/{work['id']}", ann, json={"currency": "GBP"}))["currency"] == "GBP"
assert ok(call("GET", "/auth/me", ann))["currency"] == "BGN", "the account's currency is Personal's"

# Remove a member: access ends at once. Leave works for editors only.
ok(call("DELETE", f"/books/{home['id']}/members/{ben.id}", ann), 204)
assert call("GET", "/transactions", ben, home["id"]).status_code == 404
assert code(call("POST", f"/books/{home['id']}/leave", ann)) == "book_owner_stays"
again = ok(call("POST", f"/books/{home['id']}/invites", ann, json={"email": "ben@x.com"}), 201)
ok(call("POST", "/books/join", ben, json={"token": again["token"]}))
ok(call("POST", f"/books/{home['id']}/leave", ben), 204)
assert call("GET", "/transactions", ben, home["id"]).status_code == 404

# At most 5 people per book (pending invites count).
for name in ("p1", "p2", "p3", "p4"):
    ok(call("POST", f"/books/{home['id']}/invites", ann, json={"email": f"{name}@x.com"}), 201)
assert code(call("POST", f"/books/{home['id']}/invites", ann, json={"email": "p5@x.com"})) == "book_full"

# Ann deletes her account: Home passes to Ben (longest-standing other member),
# with what Ann added still in it; her other books go.
third = ok(call("POST", f"/books/{work['id']}/invites", ann, json={"email": "ben@x.com"}), 201)
ok(call("POST", "/books/join", ben, json={"token": third["token"]}))
cat_inv = ok(call("POST", f"/books/{work['id']}/invites", ann, json={"email": "cat@x.com"}), 201)
ok(call("POST", "/books/join", cat, json={"token": cat_inv["token"]}))
auth_routes._delete_sign_in = lambda _id: None  # no Supabase here
ok(call("DELETE", "/auth/me", ann), 204)
with SessionLocal() as s:
    assert s.get(User, ann.id) is None
    work_book = s.get(Book, uuid.UUID(work["id"]))
    assert work_book.owner_id == ben.id, "longest-standing member (Ben, before Cat) inherits"
    assert s.query(Book).filter(Book.id == uuid.UUID(personal_id)).first() is None, "Ann's Personal is gone"
    assert s.query(Book).filter(Book.id == uuid.UUID(home["id"])).first() is None, "Home had no one left"
rent_owner = ok(call("GET", "/books", ben))
assert {b["name"]: b["role"] for b in rent_owner["books"]} == {"Personal": "owner", "Work": "owner"}
assert ok(call("GET", "/fund_categories", ben, work["id"])), "Work keeps its data"

# ---- An open invite link (no email): whoever opens it first, once ----
eve, fay, gus = make_user("eve"), make_user("fay"), make_user("gus")
club = ok(call("POST", "/books", eve, json={"name": "Club", "currency": "EUR"}), 201)
open_link = ok(call("POST", f"/books/{club['id']}/invites", eve, json={}), 201)
assert open_link["email"] is None
assert [i["email"] for i in ok(call("GET", f"/books/{club['id']}/invites", eve))] == [None]
assert ok(call("POST", "/books/join", fay, json={"token": open_link["token"]}))["member_count"] == 2
assert code(call("POST", "/books/join", gus, json={"token": open_link["token"]})) == "invite_used"
print("open invite links passed")


db.close()
print("books: all checks passed")
