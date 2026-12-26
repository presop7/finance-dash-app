import uuid
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from auth import get_current_user
from books import current_book
from database import get_db
from models.book import Book
from models.category import Category
from models.fund_category import FundCategory
from models.goal import Goal
from models.transaction import DeletedTransaction, Transaction
from models.user import User
from schemas.transaction import (
    TransactionBulkCreate,
    TransactionBulkFailure,
    TransactionBulkResult,
    TransactionChanges,
    TransactionCreate,
    TransactionOut,
    TransactionUpdate,
)

router = APIRouter(prefix="/transactions", tags=["transactions"])


def _assert_fund_in_book(db: Session, fund_category_id: uuid.UUID, book: Book) -> None:
    if (
        db.query(FundCategory.id)
        .filter(FundCategory.id == fund_category_id, FundCategory.book_id == book.id)
        .first()
        is None
    ):
        raise HTTPException(status_code=404, detail="Fund category not found")


def _category_in_book(book: Book):
    # The book's own categories, plus the shared "Unassigned" ones.
    return or_(Category.book_id == book.id, Category.book_id.is_(None))


def _assert_category_in_book(db: Session, category_id: uuid.UUID, book: Book) -> None:
    if db.query(Category.id).filter(Category.id == category_id, _category_in_book(book)).first() is None:
        raise HTTPException(status_code=404, detail="Category not found")


def _assert_goal_in_book(db: Session, goal_id: uuid.UUID | None, book: Book) -> None:
    if goal_id is None:
        return
    if db.query(Goal.id).filter(Goal.id == goal_id, Goal.book_id == book.id).first() is None:
        raise HTTPException(status_code=404, detail="Goal not found")


def _in_book(db: Session, book: Book):
    return (
        db.query(Transaction)
        .join(FundCategory, Transaction.fund_category_id == FundCategory.id)
        .filter(FundCategory.book_id == book.id)
    )


def _get_book_transaction(db: Session, transaction_id: uuid.UUID, book: Book) -> Transaction:
    transaction = _in_book(db, book).filter(Transaction.id == transaction_id).first()
    if transaction is None:
        raise HTTPException(status_code=404, detail="Transaction not found")
    return transaction


@router.post("", response_model=TransactionOut, status_code=201)
def create_transaction(
    payload: TransactionCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    book: Book = Depends(current_book),
):
    _assert_fund_in_book(db, payload.fund_category_id, book)
    _assert_category_in_book(db, payload.category_id, book)
    _assert_goal_in_book(db, payload.goal_id, book)

    transaction = Transaction(**payload.model_dump(), created_by=current_user.id)
    db.add(transaction)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="A transaction with this client_generated_id already exists",
        )
    db.refresh(transaction)
    return transaction


@router.post("/bulk", response_model=TransactionBulkResult, status_code=201)
def bulk_create_transactions(
    payload: TransactionBulkCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    book: Book = Depends(current_book),
):
    rows = payload.transactions

    # Ownership checks batched into one query per referenced set, instead of
    # the two queries per row _assert_fund_category_owned/_assert_category_accessible
    # do — that's what keeps this fast regardless of batch size.
    fund_category_ids = {row.fund_category_id for row in rows}
    owned_fund_category_ids = {
        fc.id
        for fc in db.query(FundCategory.id).filter(
            FundCategory.id.in_(fund_category_ids),
            FundCategory.book_id == book.id,
        )
    }

    category_ids = {row.category_id for row in rows}
    accessible_category_ids = {
        c.id
        for c in db.query(Category.id).filter(
            Category.id.in_(category_ids),
            _category_in_book(book),
        )
    }

    submitted_ids = {row.client_generated_id for row in rows}
    existing_ids = {
        t.client_generated_id
        for t in db.query(Transaction.client_generated_id).filter(
            Transaction.client_generated_id.in_(submitted_ids)
        )
    }

    skipped_duplicates = 0
    failed: list[TransactionBulkFailure] = []
    to_insert: list[Transaction] = []
    # Tracks ids already accepted in this batch, so a duplicate *within* the
    # request (shouldn't happen given client-generated UUIDs, but would
    # otherwise blow up the single commit at the end with an IntegrityError
    # and roll back every row) is skipped the same way a pre-existing one is.
    seen_ids: set[uuid.UUID] = set()

    for index, row in enumerate(rows):
        if row.client_generated_id in existing_ids or row.client_generated_id in seen_ids:
            skipped_duplicates += 1
            continue
        if row.fund_category_id not in owned_fund_category_ids:
            failed.append(TransactionBulkFailure(index=index, detail="Fund category not found"))
            continue
        if row.category_id not in accessible_category_ids:
            failed.append(TransactionBulkFailure(index=index, detail="Category not found"))
            continue
        seen_ids.add(row.client_generated_id)
        # Imports never link goals.
        to_insert.append(Transaction(**row.model_dump(exclude={"goal_id"}), created_by=current_user.id))

    db.add_all(to_insert)
    db.commit()
    for transaction in to_insert:
        db.refresh(transaction)

    return TransactionBulkResult(
        created=to_insert, skipped_duplicates=skipped_duplicates, failed=failed
    )


@router.get("/changes", response_model=TransactionChanges)
def list_transaction_changes(
    since: datetime,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    book: Book = Depends(current_book),
):
    """Transactions added or edited after `since`, and ids deleted after it.
    The app passes back `server_time` minus a safety margin next time: a
    change committed while this read ran is then picked up on the next sync
    (repeats are harmless)."""
    server_time = db.execute(select(func.now())).scalar_one()
    changed = _in_book(db, book).filter(Transaction.updated_at > since).all()
    deleted = [
        row.id
        for row in db.query(DeletedTransaction.id).filter(
            DeletedTransaction.book_id == book.id, DeletedTransaction.deleted_at > since
        )
    ]
    return TransactionChanges(transactions=changed, deleted_ids=deleted, server_time=server_time)


@router.get("", response_model=list[TransactionOut])
def list_transactions(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    book: Book = Depends(current_book),
):
    return _in_book(db, book).all()


@router.get("/{transaction_id}", response_model=TransactionOut)
def get_transaction(
    transaction_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    book: Book = Depends(current_book),
):
    return _get_book_transaction(db, transaction_id, book)


@router.patch("/{transaction_id}", response_model=TransactionOut)
def update_transaction(
    transaction_id: uuid.UUID,
    payload: TransactionUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    book: Book = Depends(current_book),
):
    transaction = _get_book_transaction(db, transaction_id, book)
    data = payload.model_dump(exclude_unset=True)
    if "fund_category_id" in data:
        _assert_fund_in_book(db, data["fund_category_id"], book)
    if "category_id" in data:
        _assert_category_in_book(db, data["category_id"], book)
    if "goal_id" in data:
        _assert_goal_in_book(db, data["goal_id"], book)
    for field, value in data.items():
        setattr(transaction, field, value)
    transaction.updated_by = current_user.id
    transaction.needs_review = False  # an automatic one has been looked at
    db.commit()
    db.refresh(transaction)
    return transaction


@router.delete("/{transaction_id}", status_code=204)
def delete_transaction(
    transaction_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    book: Book = Depends(current_book),
):
    db.delete(_get_book_transaction(db, transaction_id, book))
    db.commit()
