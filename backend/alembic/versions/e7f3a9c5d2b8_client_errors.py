"""Client error log: sync failures and other errors the app reports

Revision ID: e7f3a9c5d2b8
Revises: d8b2f4a6c1e3
Create Date: 2026-12-22 00:00:00.000000

A new table only, so it's safe with the live backend running. The parent
revision lives on dev (the shared database is already there); main gets it
when dev is merged — main's backend never runs alembic itself.
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = 'e7f3a9c5d2b8'
down_revision: Union[str, Sequence[str], None] = 'd8b2f4a6c1e3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'client_errors',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('user_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
        sa.Column('fingerprint', sa.String(64), nullable=False),
        sa.Column('context', sa.String(100), nullable=False),
        sa.Column('message', sa.String(500), nullable=False),
        sa.Column('platform', sa.String(20), nullable=False),
        sa.Column('app_version', sa.String(20), nullable=False),
        sa.Column('count', sa.Integer(), nullable=False, server_default='1'),
        sa.Column('first_seen_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column('last_seen_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column('resolved_at', sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint('user_id', 'fingerprint', name='uq_client_errors_user_fingerprint'),
    )
    # Like every public table: the anon key in the app must not reach it.
    op.execute('ALTER TABLE client_errors ENABLE ROW LEVEL SECURITY')


def downgrade() -> None:
    op.drop_table('client_errors')
