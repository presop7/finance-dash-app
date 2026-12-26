"""Let an account's test purchases count (Paddle sandbox, Play license
tester, App Store sandbox), or stop them counting, and recompute its plan.
Uses DATABASE_URL from backend/.env (the shared database: dev, main and
production all see the change at once). With no on/off it only shows the account.

Run from backend/: python scripts/sandbox_tester.py someone@example.com [on|off]
"""
import sys

sys.path.insert(0, ".")
import billing  # noqa: E402
import models  # noqa: E402,F401  (all tables, for the relationships)
from database import SessionLocal  # noqa: E402
from models.subscription import Subscription  # noqa: E402
from models.user import User  # noqa: E402

if len(sys.argv) not in (2, 3) or sys.argv[2:] not in ([], ["on"], ["off"]):
    sys.exit("usage: python scripts/sandbox_tester.py someone@example.com [on|off]")

with SessionLocal() as db:
    users = db.query(User).filter(User.email.ilike(sys.argv[1])).all()
    if len(users) != 1:
        sys.exit(f"{len(users)} accounts with that email")
    user = users[0]
    if sys.argv[2:]:
        user.sandbox_tester = sys.argv[2] == "on"
        billing.recompute(db, user)
        db.commit()
    tests = db.query(Subscription).filter_by(user_id=user.id, sandbox=True).count()
    print(f"{user.email}: sandbox_tester={user.sandbox_tester}, test purchases={tests}, "
          f"premium_until={user.premium_until}, book_slots={user.book_slots}")
