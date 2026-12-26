"""Test purchases (subscriptions.sandbox) count only for sandbox testers
(users.sandbox_tester)

Revision ID: a3e9c7b5d1f2
Revises: f2b8d4e6a1c9
Create Date: 2026-12-26 00:00:00.000000

Two columns with defaults; backends without this code never read them, so
it's safe with them running. Every Paddle purchase so far was a sandbox one
(no live Paddle account yet, checked 2026-12-26), so they're marked sandbox,
and the accounts that made them become testers: they keep what they have.
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = 'a3e9c7b5d1f2'
down_revision: Union[str, Sequence[str], None] = 'f2b8d4e6a1c9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('subscriptions', sa.Column('sandbox', sa.Boolean(), nullable=False, server_default='false'))
    op.add_column('users', sa.Column('sandbox_tester', sa.Boolean(), nullable=False, server_default='false'))
    op.execute("UPDATE subscriptions SET sandbox = true WHERE source = 'paddle'")
    op.execute("UPDATE users SET sandbox_tester = true WHERE id IN (SELECT user_id FROM subscriptions WHERE source = 'paddle')")


def downgrade() -> None:
    op.drop_column('users', 'sandbox_tester')
    op.drop_column('subscriptions', 'sandbox')
