"""Books: separate sets of money, shareable with other accounts

Revision ID: b9e4c2a7d1f5
Revises: a8d2e6f4c1b9
Create Date: 2026-12-02 00:00:00.000000

Every user gets a "Personal" book holding everything they have now. Funds,
categories and goals then belong to a book; their user_id only says who
created it (set null when that account is deleted, so a shared book keeps
what its former member added). Deletions are recorded per book, so every
member's app removes them on sync.
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = 'b9e4c2a7d1f5'
down_revision: Union[str, Sequence[str], None] = 'a8d2e6f4c1b9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

UUID = postgresql.UUID(as_uuid=True)


def _drop_user_fk(table: str) -> None:
    # Constraint names differ (fund_categories started life as "accounts"),
    # so find the one on <table>.user_id by its column.
    op.execute(f"""
        DO $$
        DECLARE c text;
        BEGIN
          SELECT tc.constraint_name INTO c
          FROM information_schema.table_constraints tc
          JOIN information_schema.key_column_usage k
            ON k.constraint_name = tc.constraint_name AND k.table_name = tc.table_name
          WHERE tc.table_name = '{table}' AND tc.constraint_type = 'FOREIGN KEY'
            AND k.column_name = 'user_id';
          IF c IS NOT NULL THEN
            EXECUTE format('ALTER TABLE {table} DROP CONSTRAINT %I', c);
          END IF;
        END $$
    """)


def upgrade() -> None:
    op.create_table(
        'books',
        sa.Column('id', UUID, primary_key=True),
        sa.Column('name', sa.String(), nullable=False),
        sa.Column('color', sa.String(), nullable=True),
        sa.Column('currency', sa.String(), nullable=False, server_default='EUR'),
        # CASCADE: the live app (no books code) deletes an account's rows and
        # then the user; its Personal book must go with it, not block that.
        sa.Column('owner_id', UUID, sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
        sa.Column('is_personal', sa.Boolean(), nullable=False, server_default='false'),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index('ix_books_owner_id', 'books', ['owner_id'])
    # One Personal book per account.
    op.execute('CREATE UNIQUE INDEX uq_books_personal ON books (owner_id) WHERE is_personal')
    op.create_table(
        'book_members',
        sa.Column('book_id', UUID, sa.ForeignKey('books.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('user_id', UUID, sa.ForeignKey('users.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('role', sa.String(), nullable=False),
        sa.Column('joined_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index('ix_book_members_user_id', 'book_members', ['user_id'])
    op.create_table(
        'book_invites',
        sa.Column('id', UUID, primary_key=True),
        sa.Column('book_id', UUID, sa.ForeignKey('books.id', ondelete='CASCADE'), nullable=False),
        sa.Column('token_hash', sa.String(64), nullable=False, unique=True),
        sa.Column('email', sa.String(), nullable=False),
        sa.Column('created_by', UUID, sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('accepted_by', UUID, sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True),
        sa.Column('accepted_at', sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index('ix_book_invites_book_id', 'book_invites', ['book_id'])
    for table in ('books', 'book_members', 'book_invites'):
        op.execute(f'ALTER TABLE {table} ENABLE ROW LEVEL SECURITY')

    op.add_column('users', sa.Column('book_slots', sa.Integer(), nullable=False, server_default='0'))
    for table in ('fund_categories', 'categories', 'goals'):
        op.add_column(table, sa.Column('book_id', UUID, sa.ForeignKey('books.id'), nullable=True))
        op.create_index(f'ix_{table}_book_id', table, ['book_id'])
    op.add_column('transactions', sa.Column('created_by', UUID, sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True))
    op.add_column('transactions', sa.Column('updated_by', UUID, sa.ForeignKey('users.id', ondelete='SET NULL'), nullable=True))
    op.add_column('deleted_transactions', sa.Column('book_id', UUID, nullable=True))
    op.alter_column('deleted_transactions', 'user_id', nullable=True)

    # Everyone's current data becomes their Personal book.
    op.execute("""
        INSERT INTO books (id, name, currency, owner_id, is_personal, created_at)
        SELECT gen_random_uuid(), 'Personal', currency, id, true, created_at FROM users
    """)
    op.execute("""
        INSERT INTO book_members (book_id, user_id, role, joined_at)
        SELECT id, owner_id, 'owner', created_at FROM books
    """)
    for table in ('fund_categories', 'categories', 'goals', 'deleted_transactions'):
        op.execute(f"""
            UPDATE {table} t SET book_id = b.id
            FROM books b WHERE b.owner_id = t.user_id AND b.is_personal
        """)
    # Who added each existing transaction: the owner of its fund.
    op.execute("""
        UPDATE transactions t SET created_by = f.user_id
        FROM fund_categories f WHERE f.id = t.fund_category_id
    """)
    op.alter_column('fund_categories', 'book_id', nullable=False)
    op.alter_column('goals', 'book_id', nullable=False)
    # categories.book_id stays nullable: the shared "Unassigned" ones have none.

    # The creator's account going away no longer takes the rows with it.
    for table in ('fund_categories', 'categories', 'goals'):
        _drop_user_fk(table)
        op.alter_column(table, 'user_id', nullable=True)
        op.create_foreign_key(f'{table}_user_id_fkey', table, 'users', ['user_id'], ['id'], ondelete='SET NULL')

    op.drop_index('ix_deleted_transactions_user_deleted', 'deleted_transactions')
    op.create_index('ix_deleted_transactions_book_deleted', 'deleted_transactions', ['book_id', 'deleted_at'])
    op.execute("""
        CREATE OR REPLACE FUNCTION public.record_deleted_transaction() RETURNS trigger
        LANGUAGE plpgsql SET search_path = public AS $$
        BEGIN
          INSERT INTO deleted_transactions (id, user_id, book_id)
          SELECT OLD.id, fc.user_id, fc.book_id FROM fund_categories fc WHERE fc.id = OLD.fund_category_id
          ON CONFLICT (id) DO UPDATE SET deleted_at = now(), book_id = EXCLUDED.book_id;
          RETURN OLD;
        END;
        $$
    """)

    # The live backend shares this database but has no books code: it inserts
    # funds, categories and goals (and a new account's defaults) without a
    # book_id. Those go to the creator's Personal book, made if missing.
    # ponytail: compatibility shim; drop it once every backend sets book_id.
    op.execute("""
        CREATE OR REPLACE FUNCTION public.fill_personal_book() RETURNS trigger
        LANGUAGE plpgsql SET search_path = public AS $$
        DECLARE b uuid;
        BEGIN
          IF NEW.book_id IS NULL AND NEW.user_id IS NOT NULL THEN
            SELECT id INTO b FROM books WHERE owner_id = NEW.user_id AND is_personal;
            IF b IS NULL THEN
              INSERT INTO books (id, name, currency, owner_id, is_personal)
              SELECT gen_random_uuid(), 'Personal', currency, id, true FROM users WHERE id = NEW.user_id
              ON CONFLICT DO NOTHING;
              SELECT id INTO b FROM books WHERE owner_id = NEW.user_id AND is_personal;
              INSERT INTO book_members (book_id, user_id, role) VALUES (b, NEW.user_id, 'owner')
              ON CONFLICT DO NOTHING;
            END IF;
            NEW.book_id := b;
          END IF;
          RETURN NEW;
        END;
        $$
    """)
    for table in ('fund_categories', 'categories', 'goals'):
        op.execute(f'CREATE TRIGGER {table}_fill_personal_book BEFORE INSERT ON {table} '
                   'FOR EACH ROW EXECUTE FUNCTION public.fill_personal_book()')


def downgrade() -> None:
    for table in ('fund_categories', 'categories', 'goals'):
        op.execute(f'DROP TRIGGER IF EXISTS {table}_fill_personal_book ON {table}')
    op.execute('DROP FUNCTION IF EXISTS public.fill_personal_book()')
    op.execute("""
        CREATE OR REPLACE FUNCTION public.record_deleted_transaction() RETURNS trigger
        LANGUAGE plpgsql SET search_path = public AS $$
        BEGIN
          INSERT INTO deleted_transactions (id, user_id)
          SELECT OLD.id, fc.user_id FROM fund_categories fc WHERE fc.id = OLD.fund_category_id
          ON CONFLICT (id) DO UPDATE SET deleted_at = now();
          RETURN OLD;
        END;
        $$
    """)
    op.drop_index('ix_deleted_transactions_book_deleted', 'deleted_transactions')
    op.create_index('ix_deleted_transactions_user_deleted', 'deleted_transactions', ['user_id', 'deleted_at'])
    # Only safe while nothing was added to non-Personal books or by deleted accounts.
    op.execute('DELETE FROM deleted_transactions WHERE user_id IS NULL')
    op.alter_column('deleted_transactions', 'user_id', nullable=False)
    op.drop_column('deleted_transactions', 'book_id')
    for table in ('fund_categories', 'categories', 'goals'):
        op.drop_constraint(f'{table}_user_id_fkey', table, type_='foreignkey')
        ondelete = 'CASCADE' if table == 'goals' else None
        op.create_foreign_key(f'{table}_user_id_fkey', table, 'users', ['user_id'], ['id'], ondelete=ondelete)
        if table != 'categories':
            op.alter_column(table, 'user_id', nullable=False)
        op.drop_index(f'ix_{table}_book_id', table)
        op.drop_column(table, 'book_id')
    op.drop_column('transactions', 'updated_by')
    op.drop_column('transactions', 'created_by')
    op.drop_column('users', 'book_slots')
    op.drop_table('book_invites')
    op.drop_table('book_members')
    op.drop_table('books')
