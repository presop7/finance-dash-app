import uuid
from datetime import datetime

from pydantic import BaseModel, Field


class BookCreate(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    color: str | None = None
    currency: str = Field(pattern=r"^[A-Z]{3}$")


class BookUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=40)
    color: str | None = None
    # Only the label: amounts stay as typed (converting is convert-currency).
    currency: str | None = Field(default=None, pattern=r"^[A-Z]{3}$")


class BookOut(BaseModel):
    id: uuid.UUID
    name: str
    color: str | None
    currency: str
    is_personal: bool
    role: str  # "owner" | "editor": the signed-in user's role
    owner_name: str
    member_count: int
    max_members: int  # people a book can hold (pending invites count too)
    can_invite: bool  # the signed-in user may invite (owner, or allowed by the owner)
    # Past the account's book limit (Premium ended): can be read, not changed.
    read_only: bool
    joined_at: datetime


class BookList(BaseModel):
    books: list[BookOut]
    # How many books the account may be in (own and joined, Personal included).
    limit: int


class BookMemberOut(BaseModel):
    user_id: uuid.UUID
    display_name: str
    email: str
    role: str
    can_invite: bool
    joined_at: datetime


class MemberUpdate(BaseModel):
    can_invite: bool


class InviteCreate(BaseModel):
    # None: an open link, for whoever opens it first (still single-use).
    email: str | None = Field(None, min_length=3, max_length=320, pattern=r"^[^@\s]+@[^@\s]+$")


class InviteOut(BaseModel):
    id: uuid.UUID
    email: str | None
    expires_at: datetime


class InviteCreated(InviteOut):
    # Only ever sent once, to the owner; the server keeps just its hash.
    token: str


class JoinRequest(BaseModel):
    token: str = Field(min_length=10, max_length=200)
