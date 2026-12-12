"""License metrics: the new values and the description kept for Other."""

import pytest
from sqlalchemy import select

from app.models.license import License, LicenseMetric


def _payload(**values) -> dict:
    return {
        "publisherName": "Acme",
        "softwareDescription": "Widget",
        "licenseType": "subscription",
        "licenseMetric": "per_user",
        "currency": "EUR",
        **values,
    }


@pytest.mark.parametrize("metric", list(LicenseMetric))
async def test_a_license_can_use_every_metric(test_app, auth_headers, metric):
    created = await test_app.post("/api/licenses", json=_payload(licenseMetric=metric.value), headers=auth_headers)
    assert created.status_code == 201, created.text
    assert created.json()["licenseMetric"] == metric.value


async def test_other_keeps_its_description(test_app, auth_headers):
    created = await test_app.post(
        "/api/licenses",
        json=_payload(licenseMetric="other", metricDescription="  Per named mailbox "),
        headers=auth_headers,
    )
    assert created.status_code == 201, created.text
    assert created.json()["metricDescription"] == "Per named mailbox"


async def test_other_may_stay_without_a_description(test_app, auth_headers):
    created = await test_app.post("/api/licenses", json=_payload(licenseMetric="other"), headers=auth_headers)
    assert created.status_code == 201, created.text
    assert created.json()["metricDescription"] is None


async def test_description_is_dropped_for_other_metrics(test_app, auth_headers):
    created = await test_app.post(
        "/api/licenses", json=_payload(licenseMetric="per_user", metricDescription="ignored"), headers=auth_headers,
    )
    assert created.json()["metricDescription"] is None


async def test_full_edit_to_per_user_clears_the_description(test_app, auth_headers, db_session):
    created = await test_app.post(
        "/api/licenses", json=_payload(licenseMetric="other", metricDescription="Per mailbox"), headers=auth_headers,
    )
    license_id = created.json()["id"]

    edited = await test_app.put(f"/api/licenses/{license_id}", json={"licenseMetric": "per_user"}, headers=auth_headers)

    assert edited.status_code == 200, edited.text
    assert edited.json()["metricDescription"] is None
    stored = (await db_session.execute(select(License).where(License.id == license_id))).scalar_one()
    await db_session.refresh(stored)
    assert stored.metric_description is None


async def test_single_field_edit_to_per_user_clears_the_description(test_app, auth_headers):
    created = await test_app.post(
        "/api/licenses", json=_payload(licenseMetric="other", metricDescription="Per mailbox"), headers=auth_headers,
    )
    license_id = created.json()["id"]

    patched = await test_app.patch(
        f"/api/licenses/{license_id}/field", json={"field": "licenseMetric", "value": "per_user"}, headers=auth_headers,
    )

    assert patched.status_code == 200, patched.text
    assert patched.json()["metricDescription"] is None


async def test_description_can_be_edited_on_an_other_license(test_app, auth_headers):
    created = await test_app.post("/api/licenses", json=_payload(licenseMetric="other"), headers=auth_headers)
    license_id = created.json()["id"]

    edited = await test_app.put(
        f"/api/licenses/{license_id}", json={"metricDescription": "Per mailbox"}, headers=auth_headers,
    )

    assert edited.status_code == 200, edited.text
    assert edited.json()["metricDescription"] == "Per mailbox"


async def test_export_has_the_description(test_app, auth_headers):
    await test_app.post(
        "/api/licenses", json=_payload(licenseMetric="other", metricDescription="Per mailbox"), headers=auth_headers,
    )
    exported = await test_app.get("/api/licenses/export", headers=auth_headers)
    header, row = exported.text.splitlines()[:2]
    assert "Metric Description" in header.split(",")
    assert "Per mailbox" in row


def test_a_renewal_line_carries_the_previous_metric_description():
    from app.models.sourcing import SourcingItem
    from app.services.renewal_workflow import build_pending_order_item_license_data

    previous = License(license_metric=LicenseMetric.other, metric_description="Per mailbox")
    item = SourcingItem(license_metric=LicenseMetric.other)

    data = build_pending_order_item_license_data({}, set(), item, previous)

    assert data["metric_description"] == "Per mailbox"


def test_a_typed_description_on_the_renewal_wins():
    from app.models.sourcing import SourcingItem
    from app.services.renewal_workflow import build_pending_order_item_license_data

    previous = License(license_metric=LicenseMetric.other, metric_description="Per mailbox")
    data = build_pending_order_item_license_data(
        {"metric_description": "Per seat"}, {"metric_description"}, SourcingItem(), previous,
    )

    assert data["metric_description"] == "Per seat"
