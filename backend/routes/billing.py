import base64
import hmac
import json
import logging

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel
from sqlalchemy.orm import Session

import billing
from auth import get_current_user
from config import settings
from database import get_db
from models.subscription import Subscription
from models.user import User
from schemas.user import UserOut

router = APIRouter(prefix="/billing", tags=["billing"])
logger = logging.getLogger(__name__)


def _not_configured():
    return HTTPException(status_code=503, detail={"code": "billing_not_configured"})


def _owned_elsewhere():
    return HTTPException(status_code=409, detail={"code": "purchase_owned_by_another_account"})


def _owner(db: Session, existing: Subscription | None, account: str | None):
    """Whose subscription a store/Paddle notice is about: the account it's
    already linked to, or the one the purchase was made for."""
    if existing:
        return existing.user_id
    user = billing.user_by_id(db, account)
    return user.id if user else None


def _row(db: Session, source: str, external_id: str) -> Subscription | None:
    return db.query(Subscription).filter_by(source=source, external_id=external_id).first()


# ---- Google Play ----


class GooglePurchase(BaseModel):
    purchase_token: str
    product_id: str


@router.post("/google/verify", response_model=UserOut)
def google_verify(body: GooglePurchase, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """The app just bought (or restored) a subscription: read it from Google."""
    if not billing.google_configured():
        raise _not_configured()
    if body.product_id == billing.BOOK_SLOT:
        return _google_book_slot(body, db, user)
    try:
        data = billing.google_subscription(body.purchase_token)
    except billing.BillingError as exc:
        logger.warning("google verify failed: %s", exc)
        raise HTTPException(status_code=400, detail={"code": "purchase_not_found"})
    state = billing.from_google(data)
    existing = _row(db, "google", body.purchase_token)
    if billing.owner_conflict(db, user, state["account"]) or (existing and existing.user_id != user.id):
        raise _owned_elsewhere()
    if not state["acknowledged"] and state["status"] in billing.LIVE:
        try:
            billing.google_acknowledge(state["product_id"] or body.product_id, body.purchase_token)
        except billing.BillingError as exc:  # the app acknowledges too (finishTransaction)
            logger.warning("google acknowledge failed: %s", exc)
    if state["linked_token"]:  # an upgrade/re-subscribe replaces the old purchase
        old = _row(db, "google", state["linked_token"])
        if old and old.user_id == user.id:
            old.status = "replaced"
    billing.save(db, user.id, "google", body.purchase_token, state, data)
    db.commit()
    db.refresh(user)
    return user


def _google_book_slot(body: GooglePurchase, db: Session, user: User):
    """One more book, bought once (consumable): recorded, then consumed."""
    try:
        data = billing.google_product(body.product_id, body.purchase_token)
    except billing.BillingError as exc:
        logger.warning("google book slot verify failed: %s", exc)
        raise HTTPException(status_code=400, detail={"code": "purchase_not_found"})
    state = billing.from_google_product(data, body.product_id)
    existing = _row(db, "google", body.purchase_token)
    if billing.owner_conflict(db, user, state["account"]) or (existing and existing.user_id != user.id):
        raise _owned_elsewhere()
    billing.save(db, user.id, "google", body.purchase_token, state, data)
    db.commit()
    if state["status"] == "owned" and not state["consumed"]:
        try:
            billing.google_consume(body.product_id, body.purchase_token)
        except billing.BillingError as exc:  # the app consumes too (finishTransaction)
            logger.warning("google consume failed: %s", exc)
    db.refresh(user)
    return user


@router.post("/google/rtdn", status_code=204)
def google_rtdn(request_body: dict, token: str = "", db: Session = Depends(get_db)):
    """Real-time developer notifications (Pub/Sub push). The push URL carries
    ?token=GOOGLE_RTDN_TOKEN. Whatever the notification says, the subscription
    is read again from Google."""
    if not settings.GOOGLE_RTDN_TOKEN or not hmac.compare_digest(token, settings.GOOGLE_RTDN_TOKEN):
        raise HTTPException(status_code=403)
    try:
        message = json.loads(base64.b64decode(request_body["message"]["data"]))
    except Exception:
        return Response(status_code=204)  # not a notification: drop it (no retries)
    if message.get("packageName") != settings.GOOGLE_PLAY_PACKAGE:
        return Response(status_code=204)
    voided = message.get("voidedPurchaseNotification") or {}
    if voided.get("productType") == 2:  # a one-time product (book slot) was refunded
        row = _row(db, "google", voided.get("purchaseToken", ""))
        if row is not None:
            row.status = "refunded"
            db.flush()
            billing.recompute(db, db.get(User, row.user_id))
            db.commit()
        return Response(status_code=204)
    note = message.get("subscriptionNotification") or voided
    purchase_token = note.get("purchaseToken")
    if not purchase_token:
        return Response(status_code=204)  # test notification, one-time products
    try:
        data = billing.google_subscription(purchase_token)
    except billing.BillingError as exc:
        logger.warning("rtdn read failed: %s", exc)
        raise HTTPException(status_code=502)  # Pub/Sub retries later
    state = billing.from_google(data)
    user_id = _owner(db, _row(db, "google", purchase_token), state["account"])
    if user_id is None:
        return Response(status_code=204)  # the app's verify call will link it
    billing.save(db, user_id, "google", purchase_token, state, data)
    db.commit()
    return Response(status_code=204)


# ---- App Store ----


class ApplePurchase(BaseModel):
    signed_transaction: str


@router.post("/apple/verify", response_model=UserOut)
def apple_verify(body: ApplePurchase, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    try:
        tx = billing.apple_decode(body.signed_transaction)
    except billing.BillingError as exc:
        logger.warning("apple verify failed: %s", exc)
        raise HTTPException(status_code=400, detail={"code": "invalid_purchase"})
    state = billing.from_apple(tx)
    if state["bundle_id"] != settings.APPLE_BUNDLE_ID:
        raise HTTPException(status_code=400, detail={"code": "invalid_purchase"})
    existing = _row(db, "apple", state["external_id"])
    if billing.owner_conflict(db, user, state["account"]) or (existing and existing.user_id != user.id):
        raise _owned_elsewhere()
    billing.save(db, user.id, "apple", state["external_id"], state, tx, billing.parse_time(tx.get("signedDate")))
    db.commit()
    db.refresh(user)
    return user


class AppleNotification(BaseModel):
    signedPayload: str


@router.post("/apple/notifications", status_code=204)
def apple_notifications(body: AppleNotification, db: Session = Depends(get_db)):
    """App Store Server Notifications V2."""
    try:
        payload = billing.apple_decode(body.signedPayload)
        data = payload.get("data") or {}
        if data.get("bundleId") != settings.APPLE_BUNDLE_ID or not data.get("signedTransactionInfo"):
            return Response(status_code=204)  # another app, or a TEST notification
        tx = billing.apple_decode(data["signedTransactionInfo"])
        renewal = billing.apple_decode(data["signedRenewalInfo"]) if data.get("signedRenewalInfo") else None
    except billing.BillingError as exc:
        logger.warning("apple notification rejected: %s", exc)
        raise HTTPException(status_code=400)
    state = billing.from_apple(tx, renewal, payload.get("notificationType"), payload.get("subtype"))
    user_id = _owner(db, _row(db, "apple", state["external_id"]), state["account"])
    if user_id is not None:
        billing.save(db, user_id, "apple", state["external_id"], state, tx, billing.parse_time(payload.get("signedDate")))
        db.commit()
    return Response(status_code=204)


# ---- Paddle (web) ----


@router.post("/paddle/webhook", status_code=204)
async def paddle_webhook(request: Request, db: Session = Depends(get_db)):
    body = await request.body()
    signature = request.headers.get("Paddle-Signature", "")
    # Which Paddle account sent it (live or sandbox) decides whether it's a test.
    account = next((a for a in billing.paddle_accounts() if billing.paddle_signature_ok(signature, body, a.webhook_secret)), None)
    if account is None:
        raise HTTPException(status_code=401)
    event = json.loads(body)
    event_type = str(event.get("event_type", ""))
    if event_type == "transaction.completed":
        _paddle_book_slot(db, event.get("data") or {}, account)
        return Response(status_code=204)
    if event_type in ("adjustment.created", "adjustment.updated"):
        _paddle_refund(db, event.get("data") or {})
        return Response(status_code=204)
    if not event_type.startswith("subscription."):
        return Response(status_code=204)
    sub = event.get("data") or {}
    state = {**billing.from_paddle(sub), "sandbox": account.sandbox}
    user_id = _owner(db, _row(db, "paddle", state["external_id"]), state["account"])
    if user_id is None:
        logger.warning("paddle subscription %s without a known user", state["external_id"])
        return Response(status_code=204)
    raw = {"customer_id": sub.get("customer_id"), "status": sub.get("status"), "event_type": event.get("event_type")}
    billing.save(db, user_id, "paddle", state["external_id"], state, raw, billing.parse_time(event.get("occurred_at")))
    db.commit()
    return Response(status_code=204)


def _paddle_book_slot(db: Session, tx: dict, account: billing.PaddleAccount) -> None:
    """A one-time book slot bought on the web (subscription payments also
    send transaction.completed; those are skipped here)."""
    prices = [(i.get("price") or {}).get("id") for i in tx.get("items") or []]
    if not account.price_book_slot or account.price_book_slot not in prices or tx.get("subscription_id"):
        return
    user = billing.user_by_id(db, (tx.get("custom_data") or {}).get("user_id"))
    if user is None:
        logger.warning("paddle book slot %s without a known user", tx.get("id"))
        return
    state = {"status": "owned", "expires_at": None, "product_id": billing.BOOK_SLOT, "sandbox": account.sandbox}
    billing.save(db, user.id, "paddle", tx["id"], state, {"customer_id": tx.get("customer_id")})
    db.commit()


def _paddle_refund(db: Session, adjustment: dict) -> None:
    if adjustment.get("action") != "refund" or adjustment.get("status") != "approved":
        return
    row = _row(db, "paddle", adjustment.get("transaction_id") or "")
    if row is not None and row.product_id == billing.BOOK_SLOT:
        row.status = "refunded"
        db.flush()
        billing.recompute(db, db.get(User, row.user_id))
        db.commit()


def _switchable(db: Session, user: User) -> tuple[Subscription, billing.PaddleAccount]:
    """The user's current Paddle subscription, if it isn't yearly already,
    and the Paddle account it was bought in."""
    sub = (
        db.query(Subscription)
        .filter_by(user_id=user.id, source="paddle")
        .filter(Subscription.product_id.is_distinct_from(billing.BOOK_SLOT))
        .filter(Subscription.status.in_(("active", "canceled", "grace")))
        .order_by(Subscription.updated_at.desc())
        .first()
    )
    if sub is None:
        raise HTTPException(status_code=404, detail={"code": "no_subscription"})
    account = billing.paddle_account(sub.sandbox)
    if account is None or not (account.api_key and account.price_yearly):
        raise _not_configured()
    if sub.product_id == account.price_yearly:
        raise HTTPException(status_code=409, detail={"code": "already_yearly"})
    return sub, account


@router.get("/paddle/switch")
def paddle_switch_preview(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """What switching to yearly costs now (Paddle's own numbers)."""
    sub, account = _switchable(db, user)
    try:
        data = billing.paddle_switch(account, sub.external_id, sub.status == "canceled", preview=True)
    except billing.BillingError as exc:
        logger.warning("paddle switch preview failed: %s", exc)
        raise HTTPException(status_code=502)
    totals = ((data.get("immediate_transaction") or {}).get("details") or {}).get("totals") or {}
    return {
        "amount": totals.get("grand_total"),  # lowest unit, e.g. cents
        "currency": totals.get("currency_code") or data.get("currency_code"),
        "ends_at": (data.get("current_billing_period") or {}).get("ends_at"),
    }


@router.post("/paddle/switch", response_model=UserOut)
def paddle_switch(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """Switch to yearly now; Paddle charges the saved payment method."""
    sub, account = _switchable(db, user)
    try:
        data = billing.paddle_switch(account, sub.external_id, sub.status == "canceled", preview=False)
    except billing.BillingError as exc:
        logger.warning("paddle switch failed: %s", exc)
        raise HTTPException(status_code=402, detail={"code": "switch_failed"})
    # Saved now (the webhook says the same a moment later).
    state = {**billing.from_paddle(data), "sandbox": sub.sandbox}
    raw = {"customer_id": data.get("customer_id"), "status": data.get("status"), "event_type": "switch"}
    billing.save(db, user.id, "paddle", sub.external_id, state, raw)
    db.commit()
    db.refresh(user)
    return user


@router.post("/paddle/portal")
def paddle_portal(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """A link to Paddle's page for managing the subscription (card, cancel)."""
    sub = (
        db.query(Subscription)
        .filter_by(user_id=user.id, source="paddle")
        .filter(Subscription.product_id.is_distinct_from(billing.BOOK_SLOT))
        .order_by(Subscription.updated_at.desc())
        .first()
    )
    if sub is None or not (sub.raw or {}).get("customer_id"):
        raise HTTPException(status_code=404, detail={"code": "no_subscription"})
    account = billing.paddle_account(sub.sandbox)
    if account is None or not account.api_key:
        raise _not_configured()
    try:
        return {"url": billing.paddle_portal_url(account, sub.raw["customer_id"], sub.external_id)}
    except billing.BillingError as exc:
        logger.warning("paddle portal failed: %s", exc)
        raise HTTPException(status_code=502)
