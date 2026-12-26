"""Automatic transactions from payment notifications (routes/auto.py)

Revision ID: b7d4f1e8c2a6
Revises: a3e9c7b5d1f2
Create Date: 2026-12-26 12:00:00.000000

New tables, and new columns that are nullable or have defaults; backends
without this code never read them, so it's safe with them running.
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = 'b7d4f1e8c2a6'
down_revision: Union[str, Sequence[str], None] = 'a3e9c7b5d1f2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('users', sa.Column('auto_tx_mode', sa.String(), nullable=True))
    op.add_column('users', sa.Column('auto_tx_token_hash', sa.String(), nullable=True))
    op.create_unique_constraint('uq_users_auto_tx_token_hash', 'users', ['auto_tx_token_hash'])
    op.add_column('transactions', sa.Column('needs_review', sa.Boolean(), nullable=False, server_default='false'))
    op.add_column('push_subscriptions', sa.Column('texts', postgresql.JSONB(), nullable=True))
    op.create_table(
        'payment_cards',
        sa.Column('id', sa.UUID(), primary_key=True),
        sa.Column('user_id', sa.UUID(), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
        sa.Column('key', sa.String(), nullable=False),
        sa.Column('label', sa.String(), nullable=False),
        sa.Column('fund_category_id', sa.UUID(), sa.ForeignKey('fund_categories.id', ondelete='SET NULL'), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint('user_id', 'key'),
    )
    op.create_index('ix_payment_cards_user_id', 'payment_cards', ['user_id'])
    op.create_table(
        'detected_payments',
        sa.Column('id', sa.UUID(), primary_key=True),
        sa.Column('user_id', sa.UUID(), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
        sa.Column('card_id', sa.UUID(), sa.ForeignKey('payment_cards.id', ondelete='SET NULL'), nullable=True),
        sa.Column('merchant', sa.String(), nullable=False),
        sa.Column('amount', sa.Numeric(12, 2), nullable=True),
        sa.Column('currency', sa.String(), nullable=True),
        sa.Column('occurred_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('raw', postgresql.JSONB(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index('ix_detected_payments_user_id', 'detected_payments', ['user_id'])
    # Like every table: closed to Supabase's public API, only the backend reads them.
    op.execute("ALTER TABLE payment_cards ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE detected_payments ENABLE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.drop_table('detected_payments')
    op.drop_table('payment_cards')
    op.drop_column('push_subscriptions', 'texts')
    op.drop_column('transactions', 'needs_review')
    op.drop_constraint('uq_users_auto_tx_token_hash', 'users', type_='unique')
    op.drop_column('users', 'auto_tx_token_hash')
    op.drop_column('users', 'auto_tx_mode')
