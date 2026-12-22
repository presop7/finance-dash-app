"""The app's error log: POST /client-errors with the errors it has saved.

The app saves errors on the device first (the failure is often the network
itself) and sends them with its next successful sync. Identical errors are
merged, on the device and here, so an error repeating in a loop is one row
with a count — never a flood — while different errors still each get a row.
"""

import hashlib
from datetime import datetime, timezone

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import case, func
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from auth import get_current_user
from database import get_db
from models.client_error import ClientError
from models.user import User

router = APIRouter(prefix="/client-errors", tags=["client-errors"])


class ClientErrorIn(BaseModel):
    context: str = Field(max_length=100)
    # Longer messages are cut, not refused: the start says what went wrong.
    message: str
    # The server's answer ("422", "503"), or "no answer" when none came.
    status: str = Field(default="", max_length=20)
    # Whether the device thought it was online.
    online: bool | None = None
    platform: str = Field(max_length=20)
    app_version: str = Field(max_length=20)
    count: int = Field(default=1, ge=1, le=1_000_000)
    # When it first and last happened on the device (not when it arrived
    # here: it's often sent hours later). Older app versions don't send them.
    first_at: datetime | None = None
    last_at: datetime | None = None


class ClientErrorsIn(BaseModel):
    errors: list[ClientErrorIn] = Field(max_length=50)


@router.post("", status_code=204)
def report_errors(
    payload: ClientErrorsIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    now = datetime.now(timezone.utc)
    # A device clock set ahead can't put an error in the future.
    when = lambda t: min(t, now) if t and t.tzinfo else now
    for e in payload.errors:
        message = e.message[:500]
        fingerprint = hashlib.sha256(
            "\n".join([e.context, message, e.status, str(e.online), e.platform, e.app_version]).encode()
        ).hexdigest()
        stmt = insert(ClientError).values(
            user_id=current_user.id,
            fingerprint=fingerprint,
            context=e.context,
            message=message,
            status=e.status,
            online=e.online,
            platform=e.platform,
            app_version=e.app_version,
            count=e.count,
            first_seen_at=when(e.first_at),
            last_seen_at=when(e.last_at),
        )
        db.execute(
            stmt.on_conflict_do_update(
                constraint="uq_client_errors_user_fingerprint",
                set_={
                    "count": ClientError.count + stmt.excluded.count,
                    # Earliest and latest time it happened, whichever report told us.
                    "first_seen_at": func.least(ClientError.first_seen_at, stmt.excluded.first_seen_at),
                    "last_seen_at": func.greatest(ClientError.last_seen_at, stmt.excluded.last_seen_at),
                    # Happened again after it was marked resolved: open again. An
                    # older occurrence that only arrives now leaves it resolved.
                    "resolved_at": case(
                        (stmt.excluded.last_seen_at > ClientError.resolved_at, None),
                        else_=ClientError.resolved_at,
                    ),
                },
            )
        )
    db.commit()
