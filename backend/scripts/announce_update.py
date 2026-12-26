"""Tells every browser with Fi-Track notifications on that a new version is out,
each in its own language (texts the app saved with its push subscription).
Run from backend/ once the release is live:

    python scripts/announce_update.py 1.1.4
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sqlalchemy import select

import models  # noqa: F401  (all tables, for the relationships)
from database import SessionLocal
from models.push_subscription import PushSubscription
from routes.push import notify

if len(sys.argv) != 2:
    sys.exit(__doc__)
version = sys.argv[1]
with SessionLocal() as db:
    subs = db.scalars(select(PushSubscription)).all()
    # Kept for a day: a phone that's off still gets it when it's back.
    sent = notify(db, subs, "update", ttl=24 * 60 * 60, version=version)
    print(f"Sent to {sent} of {len(subs)} browsers.")
