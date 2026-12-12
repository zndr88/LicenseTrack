"""Archive mode: alerts, sourcing, orders and renewals off; records unchanged."""

import re
from datetime import date, timedelta
from unittest.mock import AsyncMock

from fastapi.routing import APIRoute
from sqlalchemy import select

from app.main import app
from app.models.license import License, LicenseMetric, LicenseType, LifecycleStatus
from app.models.pending_order import PendingOrder, PendingOrderStatus
from app.models.settings import GlobalSettings
from app.models.sourcing import SourcingRequest, SourcingStatus
from app.services import notification_sender
from app.services.archive_mode import ARCHIVE_MODE_DETAIL

# Routes in the procurement modules that stay open: they reverse or record a
# link between two existing terms and start no workflow.
ALLOWED = {
    "/api/licenses/{license_id}/cancel-renewal",
    "/api/licenses/{license_id}/link-existing-successor",
    "/api/licenses/{license_id}/unlink-existing-successor",
}
MODULES = ("app.routes.sourcing", "app.routes.pending_order", "app.routes.license_renewals")
WRITE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


async def _settings(db_session, **values) -> GlobalSettings:
    gs = (await db_session.execute(select(GlobalSettings).where(GlobalSettings.id == 1))).scalar_one_or_none()
    if gs is None:
        gs = GlobalSettings(id=1)
        db_session.add(gs)
    for key, value in values.items():
        setattr(gs, key, value)
    await db_session.commit()
    return gs


def _license(**values) -> License:
    defaults = dict(
        publisher_name="Acme",
        software_description="Widget",
        license_type=LicenseType.subscription,
        license_metric=LicenseMetric.per_user,
        currency="EUR",
    )
    return License(**{**defaults, **values})


def _api_routes(routes):
    """Every APIRoute, including those inside included routers."""
    for route in routes:
        if isinstance(route, APIRoute):
            yield route
        elif hasattr(route, "original_router"):
            yield from _api_routes(route.original_router.routes)


def _procurement_writes():
    for route in _api_routes(app.routes):
        if not route.endpoint.__module__.startswith(MODULES) or route.path in ALLOWED:
            continue
        for method in sorted(route.methods & WRITE_METHODS):
            yield method, route.path


async def test_every_procurement_write_is_refused_in_archive_mode(db_session, test_app, auth_headers):
    # Calls each route, so a route added later without the guard fails here.
    await _settings(db_session, archive_mode=True)
    writes = sorted(set(_procurement_writes()))
    assert len(writes) >= 25

    not_refused = []
    for method, path in writes:
        url = re.sub(r"\{[^}]+\}", "1", path)
        response = await test_app.request(method, url, json={}, headers=auth_headers)
        if response.status_code != 409 or response.json().get("detail") != ARCHIVE_MODE_DETAIL:
            not_refused.append(f"{method} {path} -> {response.status_code}")
    assert not_refused == []


async def test_procurement_writes_are_refused_but_reads_still_work(db_session, test_app, auth_headers):
    await _settings(db_session, archive_mode=True)

    refused = await test_app.post("/api/sourcing/requests", json={"supplier": "Acme"}, headers=auth_headers)
    order = await test_app.post("/api/pending-orders", json={"po_number": "PO-1"}, headers=auth_headers)
    renewal = await test_app.post("/api/licenses/1/initiate-renewal", json={}, headers=auth_headers)

    for response in (refused, order, renewal):
        assert response.status_code == 409
        assert response.json()["detail"] == ARCHIVE_MODE_DETAIL
    assert (await test_app.get("/api/sourcing/requests", headers=auth_headers)).status_code == 200
    assert (await test_app.get("/api/pending-orders", headers=auth_headers)).status_code == 200


async def test_linking_terms_is_not_refused(db_session, test_app, auth_headers):
    await _settings(db_session, archive_mode=True)

    response = await test_app.post(
        "/api/licenses/999/link-existing-successor", json={"successor_id": 998}, headers=auth_headers
    )

    assert response.status_code != 409 or response.json().get("detail") != ARCHIVE_MODE_DETAIL


async def test_writes_work_again_when_archive_mode_is_off(db_session, test_app, auth_headers):
    await _settings(db_session, archive_mode=False)

    response = await test_app.post("/api/pending-orders", json={"po_number": "PO-2"}, headers=auth_headers)

    assert response.status_code == 201, response.text


async def test_license_create_and_edit_still_work(db_session, test_app, auth_headers):
    await _settings(db_session, archive_mode=True)

    created = await test_app.post(
        "/api/licenses",
        json={
            "publisherName": "Acme",
            "softwareDescription": "Archive record",
            "licenseType": "subscription",
            "licenseMetric": "per_user",
            "currency": "EUR",
        },
        headers=auth_headers,
    )
    assert created.status_code == 201, created.text
    license_id = created.json()["id"]
    edited = await test_app.put(f"/api/licenses/{license_id}", json={"notes": "kept"}, headers=auth_headers)
    assert edited.status_code == 200, edited.text


async def test_switching_on_is_refused_while_work_is_open(db_session, test_app, auth_headers):
    await _settings(db_session, archive_mode=False)
    db_session.add_all([
        SourcingRequest(supplier="Acme", status=SourcingStatus.sourcing),
        PendingOrder(po_number="PO-OPEN", status=PendingOrderStatus.pending),
        PendingOrder(po_number="PO-INV", status=PendingOrderStatus.invoice_received),
        PendingOrder(po_number="PO-DONE", status=PendingOrderStatus.converted),
        _license(lifecycle_status=LifecycleStatus.pending_renewal),
    ])
    await db_session.commit()

    response = await test_app.put("/api/settings/global", json={"archive_mode": True}, headers=auth_headers)

    assert response.status_code == 409
    detail = response.json()["detail"]
    assert "sourcing requests: 1" in detail
    assert "pending orders: 2" in detail
    assert "renewals in progress: 1" in detail
    db_session.expire_all()
    assert (await _settings(db_session)).archive_mode is False


async def test_switching_on_and_off_without_open_work(db_session, test_app, auth_headers):
    await _settings(db_session, archive_mode=False)

    on = await test_app.put("/api/settings/global", json={"archive_mode": True}, headers=auth_headers)
    assert on.status_code == 200, on.text
    assert on.json()["archive_mode"] is True
    public = await test_app.get("/api/settings/global/public", headers=auth_headers)
    assert public.json()["archive_mode"] is True

    off = await test_app.put("/api/settings/global", json={"archive_mode": False}, headers=auth_headers)
    assert off.status_code == 200
    assert off.json()["archive_mode"] is False


async def test_no_alerts_in_archive_mode(db_session, test_app, auth_headers):
    db_session.add(_license(end_date=date.today() - timedelta(days=3)))
    await _settings(db_session, archive_mode=False)
    assert (await test_app.get("/api/notifications", headers=auth_headers)).json() != []

    await _settings(db_session, archive_mode=True)

    response = await test_app.get("/api/notifications", headers=auth_headers)
    assert response.status_code == 200
    assert response.json() == []


async def test_daily_run_sends_nothing_and_keeps_the_email_setting(db_session, monkeypatch):
    gs = await _settings(db_session, archive_mode=True, email_enabled=True, smtp_host="smtp.test.local")
    deliver = AsyncMock(return_value={"status": "ok"})
    monkeypatch.setattr(notification_sender, "_deliver_notifications", deliver)

    summary = await notification_sender.run_daily_notifications(db_session)

    assert summary["reason"] == "archive_mode"
    deliver.assert_not_awaited()
    await db_session.refresh(gs)
    assert gs.email_enabled is True


async def test_daily_run_sends_again_after_switching_off(db_session, monkeypatch):
    await _settings(db_session, archive_mode=False, email_enabled=True, smtp_host="smtp.test.local")
    deliver = AsyncMock(return_value={"status": "ok"})
    monkeypatch.setattr(notification_sender, "_deliver_notifications", deliver)

    await notification_sender.run_daily_notifications(db_session)

    deliver.assert_awaited_once()


async def test_no_license_is_expiring_in_archive_mode(db_session, test_app, auth_headers):
    today = date.today()
    ids = {}
    for name, end in {"yesterday": -1, "today": 0, "tomorrow": 1}.items():
        lic = _license(software_description=name, end_date=today + timedelta(days=end))
        db_session.add(lic)
        await db_session.flush()
        ids[name] = lic.id
    await _settings(db_session, archive_mode=False, notification_days=30)

    async def statuses():
        return {
            name: (await test_app.get(f"/api/licenses/{license_id}", headers=auth_headers)).json()["expirationStatus"]
            for name, license_id in ids.items()
        }

    assert await statuses() == {"yesterday": "expired", "today": "expiring", "tomorrow": "expiring"}
    await _settings(db_session, archive_mode=True)
    assert await statuses() == {"yesterday": "expired", "today": "active", "tomorrow": "active"}
