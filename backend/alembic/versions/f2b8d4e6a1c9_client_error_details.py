"""Client error log: the server's answer (HTTP status or "no answer") and
whether the device was online

Revision ID: f2b8d4e6a1c9
Revises: e7f3a9c5d2b8
Create Date: 2026-12-22 00:00:00.000000

Two columns with defaults on a table only the error log uses, so it's safe
with the live backend running. Rows from before stay as they are (empty
status, online unknown).
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = 'f2b8d4e6a1c9'
down_revision: Union[str, Sequence[str], None] = 'e7f3a9c5d2b8'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('client_errors', sa.Column('status', sa.String(20), nullable=False, server_default=''))
    op.add_column('client_errors', sa.Column('online', sa.Boolean(), nullable=True))


def downgrade() -> None:
    op.drop_column('client_errors', 'online')
    op.drop_column('client_errors', 'status')
