"""The app's error log: POST /client-errors with the errors it has saved.

The app saves errors on the device first (the failure is often the network
itself) and sends them with its next successful sync. Identical errors are
merged, on the device and here, so an error repeating in a loop is one row
with a count — never a flood — while different errors still each get a row.
"""

import hashlib

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import func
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
    platform: str = Field(max_length=20)
    app_version: str = Field(max_length=20)
    count: int = Field(default=1, ge=1, le=1_000_000)


class ClientErrorsIn(BaseModel):
    errors: list[ClientErrorIn] = Field(max_length=50)


@router.post("", status_code=204)
def report_errors(
    payload: ClientErrorsIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    for e in payload.errors:
        message = e.message[:500]
        fingerprint = hashlib.sha256(
            "\n".join([e.context, message, e.platform, e.app_version]).encode()
        ).hexdigest()
        stmt = insert(ClientError).values(
            user_id=current_user.id,
            fingerprint=fingerprint,
            context=e.context,
            message=message,
            platform=e.platform,
            app_version=e.app_version,
            count=e.count,
        )
        db.execute(
            stmt.on_conflict_do_update(
                constraint="uq_client_errors_user_fingerprint",
                set_={
                    "count": ClientError.count + stmt.excluded.count,
                    "last_seen_at": func.now(),
                    "resolved_at": None,  # it's back: open again
                },
            )
        )
    db.commit()
