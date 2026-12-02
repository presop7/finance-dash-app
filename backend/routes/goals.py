import uuid

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from auth import get_current_user
from books import book_owner, current_book
from database import get_db
from models.book import Book
from models.fund_category import FundCategory
from models.goal import Goal, GoalAllocation
from models.user import User
from plan import FREE_GOALS, require_premium_for
from schemas.goal import GoalAllocationCreate, GoalAllocationOut, GoalCreate, GoalOut, GoalUpdate

router = APIRouter(prefix="/goals", tags=["goals"])


def _get_book_goal(db: Session, goal_id: uuid.UUID, book: Book) -> Goal:
    goal = db.query(Goal).filter(Goal.id == goal_id, Goal.book_id == book.id).first()
    if goal is None:
        raise HTTPException(status_code=404, detail="Goal not found")
    return goal


@router.get("", response_model=list[GoalOut])
def list_goals(db: Session = Depends(get_db), book: Book = Depends(current_book)):
    return db.query(Goal).filter(Goal.book_id == book.id).order_by(Goal.created_at).all()


@router.post("", response_model=GoalOut, status_code=201)
def create_goal(
    payload: GoalCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    book: Book = Depends(current_book),
):
    if payload.id is not None:
        existing = db.get(Goal, payload.id)
        if existing is not None:
            if existing.book_id == book.id:
                return existing  # a repeat of a create that already landed
            raise HTTPException(status_code=409, detail="Id already in use")
    own = db.query(Goal).filter(Goal.book_id == book.id).count()
    require_premium_for(book_owner(db, book), own, FREE_GOALS, "goals")
    goal = Goal(**payload.model_dump(exclude_none=True), book_id=book.id, user_id=current_user.id)
    db.add(goal)
    db.commit()
    db.refresh(goal)
    return goal


@router.patch("/{goal_id}", response_model=GoalOut)
def update_goal(
    goal_id: uuid.UUID,
    payload: GoalUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    book: Book = Depends(current_book),
):
    goal = _get_book_goal(db, goal_id, book)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(goal, field, value)
    db.commit()
    db.refresh(goal)
    return goal


@router.delete("/{goal_id}", status_code=204)
def delete_goal(
    goal_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    book: Book = Depends(current_book),
):
    # Its allocations go with it; expenses linked to it just lose the link.
    db.delete(_get_book_goal(db, goal_id, book))
    db.commit()


@router.post("/{goal_id}/allocations", response_model=GoalAllocationOut, status_code=201)
def add_allocation(
    goal_id: uuid.UUID,
    payload: GoalAllocationCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    book: Book = Depends(current_book),
):
    goal = _get_book_goal(db, goal_id, book)
    if payload.amount == 0:
        raise HTTPException(status_code=422, detail="Amount can't be zero")
    if payload.id is not None:
        existing = db.get(GoalAllocation, payload.id)
        if existing is not None:
            if existing.goal_id == goal.id:
                return existing  # a repeat of a create that already landed
            raise HTTPException(status_code=409, detail="Id already in use")
    fund = (
        db.query(FundCategory)
        .filter(FundCategory.id == payload.fund_category_id, FundCategory.book_id == book.id)
        .first()
    )
    if fund is None:
        raise HTTPException(status_code=404, detail="Fund category not found")
    allocation = GoalAllocation(goal_id=goal.id, **payload.model_dump(exclude_none=True))
    db.add(allocation)
    db.commit()
    db.refresh(allocation)
    return allocation


@router.delete("/{goal_id}/allocations/{allocation_id}", status_code=204)
def delete_allocation(
    goal_id: uuid.UUID,
    allocation_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    book: Book = Depends(current_book),
):
    goal = _get_book_goal(db, goal_id, book)
    allocation = (
        db.query(GoalAllocation)
        .filter(GoalAllocation.id == allocation_id, GoalAllocation.goal_id == goal.id)
        .first()
    )
    if allocation is None:
        raise HTTPException(status_code=404, detail="Allocation not found")
    db.delete(allocation)
    db.commit()
