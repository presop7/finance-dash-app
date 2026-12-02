"""Book members the owner lets invite people

Revision ID: d8b2f4a6c1e3
Revises: c3a7e9b2d4f6
Create Date: 2026-12-02 00:00:00.000000

Adds a column with a default to a table the live backend doesn't use.
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = 'd8b2f4a6c1e3'
down_revision: Union[str, Sequence[str], None] = 'c3a7e9b2d4f6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('book_members', sa.Column('can_invite', sa.Boolean(), nullable=False, server_default='false'))


def downgrade() -> None:
    op.drop_column('book_members', 'can_invite')
