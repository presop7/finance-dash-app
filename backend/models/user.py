import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, Integer, String, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from database import Base


class User(Base):
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    auth_provider_id: Mapped[str] = mapped_column(String, unique=True, nullable=False)
    email: Mapped[str] = mapped_column(String, nullable=False)
    display_name: Mapped[str] = mapped_column(String, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    currency: Mapped[str] = mapped_column(String, nullable=False, server_default="EUR")
    hide_balance: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="false")
    time_format: Mapped[str] = mapped_column(String, nullable=False, server_default="24h")
    date_format: Mapped[str] = mapped_column(
        String, nullable=False, server_default="DD/MM/YYYY"
    )

    # Plan (see plan.py): Premium while either is in the future.
    trial_ends_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    premium_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # The Play test version (dev link) only lets these in.
    dev_access: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="false")
    dev_access_requested_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # The app's Premium offers memory (milestones offered, running offers...),
    # so every device of the account sees the same offers.
    offer_state: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    # Paid plan (billing.py): where it comes from (google / apple / paddle),
    # and the source whose payment is failing now, if any.
    # Extra books bought one at a time (plan.book_limit).
    book_slots: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    premium_source: Mapped[str | None] = mapped_column(String, nullable=True)
    billing_issue: Mapped[str | None] = mapped_column(String, nullable=True)
    # Test purchases count for this account (set with scripts/sandbox_tester.py);
    # the web app then opens Paddle's sandbox checkout for it.
    sandbox_tester: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="false")
    # Automatic transactions (routes/auto.py): None (off), "detect" or "auto",
    # and the hash of the personal token in the payments address.
    auto_tx_mode: Mapped[str | None] = mapped_column(String, nullable=True)
    auto_tx_token_hash: Mapped[str | None] = mapped_column(String, nullable=True, unique=True)

    fund_categories: Mapped[list["FundCategory"]] = relationship(back_populates="user")
    categories: Mapped[list["Category"]] = relationship(back_populates="user")


class TrialClaim(Base):
    # Emails (hashed, see trial.py) that already got the Premium trial; kept
    # when the account is deleted.
    __tablename__ = "trial_claims"

    email_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
