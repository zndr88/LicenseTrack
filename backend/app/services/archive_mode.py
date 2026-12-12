"""Archive mode: LicenseTrack as a record of finished purchases.

The one owner of what archive mode turns off. With it on:

- sourcing, pending-order and renewal-starting writes are refused
  (``require_procurement_enabled``, attached to those routers);
- the daily alert run and the alert list are empty;
- no license is Expiring: it is Active through its end date and Expired after
  it (``alert_window_days``).

Switching it on is refused while sourcing, orders or renewals are still open,
so nothing is left stuck behind pages that are hidden.
"""

from fastapi import Depends, HTTPException, Request
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models.license import License, LifecycleStatus
from app.models.pending_order import PendingOrder
from app.models.settings import GlobalSettings
from app.models.sourcing import SourcingItem, SourcingRequest, SourcingStatus
from app.services.pending_order_state import OPEN_PENDING_ORDER_STATUSES

ARCHIVE_MODE_DETAIL = "Archive mode is on. Sourcing, orders and renewals are turned off."
DEFAULT_ALERT_WINDOW_DAYS = 30
# A negative window means no end date falls inside it: Expiring never applies.
NO_ALERT_WINDOW = -1
_READ_METHODS = {"GET", "HEAD", "OPTIONS"}


async def is_archive_mode(db: AsyncSession) -> bool:
    value = await db.scalar(select(GlobalSettings.archive_mode).where(GlobalSettings.id == 1))
    return bool(value)


def alert_window_days(global_settings: GlobalSettings | None) -> int:
    """Days before the end date in which a license counts as Expiring."""
    if global_settings is None:
        return DEFAULT_ALERT_WINDOW_DAYS
    if global_settings.archive_mode:
        return NO_ALERT_WINDOW
    return int(global_settings.notification_days or DEFAULT_ALERT_WINDOW_DAYS)


async def require_procurement_enabled(request: Request, db: AsyncSession = Depends(get_db)) -> None:
    """Refuse sourcing, order and renewal writes in archive mode; reads stay open."""
    if request.method in _READ_METHODS:
        return
    if await is_archive_mode(db):
        raise HTTPException(status_code=409, detail=ARCHIVE_MODE_DETAIL)


async def open_workflow_counts(db: AsyncSession) -> dict[str, int]:
    open_orders = PendingOrder.status.in_(OPEN_PENDING_ORDER_STATUSES)
    counts = {
        "sourcing requests": await db.scalar(
            select(func.count()).select_from(SourcingRequest).where(SourcingRequest.status == SourcingStatus.sourcing)
        ),
        "sourcing items": await db.scalar(
            select(func.count())
            .select_from(SourcingItem)
            .where(SourcingItem.status == SourcingStatus.sourcing, SourcingItem.sourcing_request_id.is_(None))
        ),
        "pending orders": await db.scalar(select(func.count()).select_from(PendingOrder).where(open_orders)),
        "renewals in progress": await db.scalar(
            select(func.count())
            .select_from(License)
            .where(License.lifecycle_status == LifecycleStatus.pending_renewal, License.is_retired.is_(False))
        ),
    }
    return {name: count for name, count in counts.items() if count}


async def ensure_archive_mode_allowed(db: AsyncSession) -> None:
    counts = await open_workflow_counts(db)
    if counts:
        listed = ", ".join(f"{name}: {count}" for name, count in counts.items())
        raise HTTPException(
            status_code=409,
            detail=f"Finish or cancel open work before turning on archive mode ({listed}).",
        )
