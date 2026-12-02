"""Book invites without an email: a link for whoever opens it first

Revision ID: c3a7e9b2d4f6
Revises: b9e4c2a7d1f5
Create Date: 2026-12-02 00:00:00.000000

Only relaxes NOT NULL on a table the live backend doesn't use.
"""
from typing import Sequence, Union

from alembic import op

revision: str = 'c3a7e9b2d4f6'
down_revision: Union[str, Sequence[str], None] = 'b9e4c2a7d1f5'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.alter_column('book_invites', 'email', nullable=True)


def downgrade() -> None:
    op.execute('DELETE FROM book_invites WHERE email IS NULL')
    op.alter_column('book_invites', 'email', nullable=False)
