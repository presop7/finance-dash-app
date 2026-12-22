import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from database import Base


class ClientError(Base):
    """An error the app ran into (a sync that failed for good, a load that
    failed), for us to read in Supabase's Table Editor.

    Identical errors from one user are one row: `count` goes up and
    `last_seen_at` moves on (times are when it happened on the device). Set
    `resolved_at` once it's fixed; if the same error happens again after
    that, the row opens again (resolved_at cleared).
    """

    __tablename__ = "client_errors"
    __table_args__ = (UniqueConstraint("user_id", "fingerprint", name="uq_client_errors_user_fingerprint"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    # sha256 of context, message, status, online, platform and app version:
    # what makes two errors identical.
    fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    context: Mapped[str] = mapped_column(String(100), nullable=False)
    message: Mapped[str] = mapped_column(String(500), nullable=False)
    # The server's answer: an HTTP status ("422", "503"), or "no answer" when
    # none came (network drop, request cut off). Empty on rows from before.
    status: Mapped[str] = mapped_column(String(20), nullable=False, server_default="")
    # Whether the device thought it was online. None on rows from before.
    online: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    platform: Mapped[str] = mapped_column(String(20), nullable=False)
    app_version: Mapped[str] = mapped_column(String(20), nullable=False)
    count: Mapped[int] = mapped_column(Integer, nullable=False, server_default="1")
    first_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
