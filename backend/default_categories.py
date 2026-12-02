"""The categories every new account starts with.

Each user gets their own copy of DEFAULT_CATEGORIES, so they can rename,
recolour or delete them freely. Only "Unassigned" stays shared (user_id=None)
and locked: it's where transactions go when their category is deleted.
"""

import uuid

from sqlalchemy.orm import Session

from models.category import Category, CategoryType
from models.fund_category import FundCategory

UNASSIGNED = "Unassigned"

DEFAULT_CATEGORIES = [
    # Expense
    {"name": "Food", "icon": "cart-outline", "color": "#0F6E56", "type": CategoryType.expense},
    {"name": "Restaurant", "icon": "cafe-outline", "color": "#993C1D", "type": CategoryType.expense},
    {"name": "Transport", "icon": "car-outline", "color": "#185FA5", "type": CategoryType.expense},
    {
        "name": "Entertainment",
        "icon": "game-controller-outline",
        "color": "#854F0B",
        "type": CategoryType.expense,
    },
    {"name": "Other", "icon": "ellipsis-horizontal-outline", "color": "#5F5E5A", "type": CategoryType.expense},
    # Income
    {"name": "Salary", "icon": "business-outline", "color": "#185FA5", "type": CategoryType.income},
    {"name": "Freelance", "icon": "briefcase-outline", "color": "#0F6E56", "type": CategoryType.income},
    {"name": "Investment", "icon": "trending-up-outline", "color": "#854F0B", "type": CategoryType.income},
    {"name": "Other", "icon": "ellipsis-horizontal-outline", "color": "#5F5E5A", "type": CategoryType.income},
]

# Shared and locked — one per type.
SHARED_CATEGORIES = [
    {"name": UNASSIGNED, "icon": "help-circle-outline", "color": "#5F5E5A", "type": t}
    for t in (CategoryType.expense, CategoryType.income)
]


def seed_book(db: Session, book_id: uuid.UUID, user_id: uuid.UUID, currency: str) -> None:
    """Fills a new book with the starting funds and its own editable copy of
    the default categories (no commit). Stored in English; the app shows
    untouched defaults in the user's language (mobile/constants/defaultNames.ts)."""
    db.add_all(
        [
            FundCategory(book_id=book_id, user_id=user_id, name="Cash", currency=currency,
                         icon="cash-outline", color="#1D9E75"),
            FundCategory(book_id=book_id, user_id=user_id, name=UNASSIGNED, currency=currency,
                         icon="help-circle-outline", color="#5F5E5A"),
        ]
    )
    db.add_all(Category(book_id=book_id, user_id=user_id, **entry) for entry in DEFAULT_CATEGORIES)
