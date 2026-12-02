import uuid

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from auth import get_current_user
from books import book_owner, current_book
from database import get_db
from default_categories import UNASSIGNED
from models.book import Book
from models.fund_category import FundCategory
from models.goal import GoalAllocation
from models.transaction import Transaction
from models.user import User
from plan import FREE_FUNDS, require_premium_for
from schemas.fund_category import FundCategoryCreate, FundCategoryOut, FundCategoryUpdate

router = APIRouter(prefix="/fund_categories", tags=["fund_categories"])


def _get_book_fund_category(db: Session, fund_category_id: uuid.UUID, book: Book) -> FundCategory:
    fund_category = (
        db.query(FundCategory)
        .filter(FundCategory.id == fund_category_id, FundCategory.book_id == book.id)
        .first()
    )
    if fund_category is None:
        raise HTTPException(status_code=404, detail="Fund category not found")
    return fund_category


def _refuse_unassigned(fund_category: FundCategory) -> None:
    # "Unassigned" is where transactions land when their fund is deleted, and
    # it's found again by name — so it can be neither renamed nor deleted.
    if fund_category.name == UNASSIGNED:
        raise HTTPException(status_code=400, detail="The Unassigned fund can't be changed")


def _get_or_create_unassigned_fund_category(db: Session, book: Book, current_user: User) -> FundCategory:
    fund_category = (
        db.query(FundCategory)
        .filter(FundCategory.book_id == book.id, FundCategory.name == UNASSIGNED)
        .first()
    )
    if fund_category is None:
        fund_category = FundCategory(
            book_id=book.id,
            user_id=current_user.id,
            name=UNASSIGNED,
            currency=book.currency,
            icon="help-circle-outline",
            color="#5F5E5A",
        )
        db.add(fund_category)
        db.flush()
    return fund_category


@router.post("", response_model=FundCategoryOut, status_code=201)
def create_fund_category(
    payload: FundCategoryCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    book: Book = Depends(current_book),
):
    if payload.id is not None:
        existing = db.get(FundCategory, payload.id)
        if existing is not None:
            if existing.book_id == book.id:
                return existing  # a repeat of a create that already landed
            raise HTTPException(status_code=409, detail="Id already in use")
    own = (
        db.query(FundCategory)
        .filter(FundCategory.book_id == book.id, FundCategory.name != UNASSIGNED)
        .count()
    )
    require_premium_for(book_owner(db, book), own, FREE_FUNDS, "funds")
    fund_category = FundCategory(
        **payload.model_dump(exclude_none=True), book_id=book.id, user_id=current_user.id
    )
    db.add(fund_category)
    db.commit()
    db.refresh(fund_category)
    return fund_category


@router.get("", response_model=list[FundCategoryOut])
def list_fund_categories(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    book: Book = Depends(current_book),
):
    return db.query(FundCategory).filter(FundCategory.book_id == book.id).all()


@router.get("/{fund_category_id}", response_model=FundCategoryOut)
def get_fund_category(
    fund_category_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    book: Book = Depends(current_book),
):
    return _get_book_fund_category(db, fund_category_id, book)


@router.patch("/{fund_category_id}", response_model=FundCategoryOut)
def update_fund_category(
    fund_category_id: uuid.UUID,
    payload: FundCategoryUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    book: Book = Depends(current_book),
):
    fund_category = _get_book_fund_category(db, fund_category_id, book)
    _refuse_unassigned(fund_category)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(fund_category, field, value)
    db.commit()
    db.refresh(fund_category)
    return fund_category


@router.delete("/{fund_category_id}", status_code=204)
def delete_fund_category(
    fund_category_id: uuid.UUID,
    confirm: bool = False,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    book: Book = Depends(current_book),
):
    fund_category = _get_book_fund_category(db, fund_category_id, book)
    _refuse_unassigned(fund_category)

    referencing_count = (
        db.query(Transaction).filter(Transaction.fund_category_id == fund_category.id).count()
    )
    has_allocations = (
        db.query(GoalAllocation.id).filter(GoalAllocation.fund_category_id == fund_category.id).first()
        is not None
    )

    if referencing_count > 0 and not confirm:
        raise HTTPException(
            status_code=409,
            detail={
                "message": (
                    f"{referencing_count} transaction"
                    f"{'' if referencing_count == 1 else 's'} "
                    f"{'uses' if referencing_count == 1 else 'use'} this fund category"
                ),
                "transaction_count": referencing_count,
            },
        )

    if referencing_count > 0 or has_allocations:
        # Money set aside for goals from this fund moves along with its
        # transactions, so the goals keep their progress.
        unassigned = _get_or_create_unassigned_fund_category(db, book, current_user)
        db.query(Transaction).filter(Transaction.fund_category_id == fund_category.id).update(
            {Transaction.fund_category_id: unassigned.id}
        )
        db.query(GoalAllocation).filter(GoalAllocation.fund_category_id == fund_category.id).update(
            {GoalAllocation.fund_category_id: unassigned.id}
        )

    db.delete(fund_category)
    db.commit()
