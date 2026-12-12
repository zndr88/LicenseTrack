"""An unusable value no longer blocks its row: it is left out and noted."""
from __future__ import annotations

import csv
import io

import pytest
from sqlalchemy import select

from app.models.custom_fields import CustomFieldValue
from app.models.license import License, LicenseMetric, LicenseType


def _csv(rows: list[dict[str, str]]) -> bytes:
    headers = list(dict.fromkeys(key for row in rows for key in row))
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=headers)
    writer.writeheader()
    writer.writerows(rows)
    return buffer.getvalue().encode()


async def _preview(client, headers, body: bytes, update: bool = False):
    response = await client.post(
        "/api/import/preview",
        headers=headers,
        data={"update_existing": "true"} if update else {},
        files={"file": ("rows.csv", body, "text/csv")},
    )
    assert response.status_code == 200, response.text
    return response.json()


async def _confirm(client, headers, body: bytes, *, update: bool = False, acknowledge: bool = True):
    data = {"acknowledge_warnings": "true"} if acknowledge else {}
    if update:
        data["update_existing"] = "true"
    return await client.post(
        "/api/import/confirm", headers=headers, data=data, files={"file": ("rows.csv", body, "text/csv")},
    )


async def _license(db_session, description: str) -> License:
    db_session.expire_all()
    return (await db_session.execute(select(License).where(License.software_description == description))).scalar_one()


async def test_unknown_metric_imports_as_other_with_the_text_kept(test_app, auth_headers, db_session):
    body = _csv([{"Publisher": "Acme", "Description": "Quantum", "License Metric": "quantum seat"}])

    preview = await _preview(test_app, auth_headers, body)
    row = preview["rows"][0]
    assert row["importStatus"] == "active"
    assert row["skippedValues"] == ['skipped License Metric "quantum seat" (not recognised)']
    assert preview["warningSummary"]["skippedValueCount"] == 1
    assert preview["warningSummary"]["hasWarnings"] is True

    confirm = await _confirm(test_app, auth_headers, body)
    assert confirm.status_code == 200, confirm.text
    assert confirm.json()["importedCount"] == 1

    license_obj = await _license(db_session, "Quantum")
    assert license_obj.license_metric == LicenseMetric.other
    assert license_obj.metric_description == "quantum seat"
    assert 'skipped License Metric "quantum seat" (not recognised)' in license_obj.notes


async def test_unknown_type_imports_as_other_with_the_text_as_type_description(test_app, auth_headers, db_session):
    body = _csv([{"Publisher": "Acme", "Description": "Voucher", "License Type": "training voucher"}])

    confirm = await _confirm(test_app, auth_headers, body)
    assert confirm.status_code == 200, confirm.text

    license_obj = await _license(db_session, "Voucher")
    assert license_obj.license_type == LicenseType.other
    assert license_obj.type_description == "training voucher"


async def test_skipped_values_need_the_warning_acknowledgement(test_app, auth_headers):
    body = _csv([{"Publisher": "Acme", "Description": "Quantum", "License Metric": "quantum seat"}])

    response = await _confirm(test_app, auth_headers, body, acknowledge=False)

    assert response.status_code == 409
    assert response.json()["detail"]["warningSummary"]["skippedValueCount"] == 1


async def test_unreadable_number_date_and_custom_field_import_blank_with_a_line_each(test_app, auth_headers, db_session):
    created = await test_app.post("/api/custom-fields/", json={"name": "Review Date", "fieldType": "date"}, headers=auth_headers)
    assert created.status_code == 201, created.text
    body = _csv([{
        "Publisher": "Acme", "Description": "Blanks", "Quantity": "ten",
        "Start Date": "next spring", "Review Date": "tomorrow",
    }])

    preview = await _preview(test_app, auth_headers, body)
    assert preview["rows"][0]["importStatus"] == "active"
    assert len(preview["rows"][0]["skippedValues"]) == 3

    confirm = await _confirm(test_app, auth_headers, body)
    assert confirm.status_code == 200, confirm.text
    license_obj = await _license(db_session, "Blanks")
    assert license_obj.quantity in ("", None)
    assert license_obj.start_date is None
    values = (await db_session.execute(select(CustomFieldValue).where(CustomFieldValue.license_id == license_obj.id))).scalars().all()
    assert values == []
    for line in ('skipped Quantity "ten" (not a number)', 'skipped Start Date "next spring" (not a date)',
                 'skipped Review Date "tomorrow"'):
        assert line in license_obj.notes


async def test_unreadable_end_date_is_flagged_prominently(test_app, auth_headers):
    body = _csv([{"Publisher": "Acme", "Description": "No end", "End Date": "whenever"}])

    row = (await _preview(test_app, auth_headers, body))["rows"][0]

    assert row["endDate"] is None
    assert any("will not expire" in warning for warning in row["warnings"])


async def test_an_email_with_a_line_break_is_left_out_without_repeating_it(test_app, auth_headers, db_session):
    payload = "owner@example.com\nRCPT TO:<x@evil.test>"
    body = _csv([{"Publisher": "Acme", "Description": "Mail", "Budget Owner": payload}])

    preview = await _preview(test_app, auth_headers, body)
    assert "evil.test" not in str(preview)
    confirm = await _confirm(test_app, auth_headers, body)
    assert confirm.status_code == 200, confirm.text
    assert "evil.test" not in confirm.text

    license_obj = await _license(db_session, "Mail")
    assert license_obj.budget_owner_email == ""
    assert "evil.test" not in (license_obj.notes or "")
    assert "skipped Budget Owner Email (contains line breaks)" in license_obj.notes


async def test_update_keeps_the_record_value_and_notes_once(test_app, auth_headers, db_session):
    created = await test_app.post("/api/licenses", json={
        "publisherName": "Acme", "softwareDescription": "Cores", "licenseType": "subscription",
        "licenseMetric": "per_core", "currency": "EUR", "notes": "Original note",
    }, headers=auth_headers)
    ref = created.json()["licenseRef"]
    body = _csv([{"LT Ref": ref, "Publisher": "Acme", "Description": "Cores", "License Metric": "quantum seat"}])

    for _ in range(2):
        response = await _confirm(test_app, auth_headers, body, update=True)
        assert response.status_code == 200, response.text
        assert response.json()["updatedCount"] == 1

    license_obj = await _license(db_session, "Cores")
    assert license_obj.license_metric == LicenseMetric.per_core
    assert license_obj.metric_description is None
    assert license_obj.notes.startswith("Original note\n")
    assert license_obj.notes.count('skipped License Metric "quantum seat"') == 1


async def test_an_unknown_type_on_update_is_not_a_type_change(test_app, auth_headers, db_session):
    created = await test_app.post("/api/licenses", json={
        "publisherName": "Acme", "softwareDescription": "Typed", "licenseType": "subscription",
        "licenseMetric": "per_user", "currency": "EUR",
    }, headers=auth_headers)
    ref = created.json()["licenseRef"]
    body = _csv([{"LT Ref": ref, "Publisher": "Acme", "Description": "Typed", "License Type": "mystery"}])

    preview = await _preview(test_app, auth_headers, body, update=True)
    assert preview["rows"][0]["importStatus"] != "error"
    response = await _confirm(test_app, auth_headers, body, update=True)
    assert response.status_code == 200, response.text
    assert response.json()["updatedCount"] == 1
    license_obj = await _license(db_session, "Typed")
    assert license_obj.license_type == LicenseType.subscription
    assert license_obj.type_description is None


async def test_rows_without_both_names_still_block(test_app, auth_headers):
    body = _csv([{"Publisher": "", "Description": "", "License Metric": "per_user", "Quantity": "3"}])

    row = (await _preview(test_app, auth_headers, body))["rows"][0]

    assert row["importStatus"] == "error"


async def test_a_missing_name_does_not_block_when_custom_fields_are_mapped(test_app, auth_headers):
    created = await test_app.post("/api/custom-fields/", json={"name": "Owner Team", "fieldType": "text"}, headers=auth_headers)
    assert created.status_code == 201, created.text
    body = _csv([{"Publisher": "", "Description": "Only a description", "Owner Team": "Finance"}])

    row = (await _preview(test_app, auth_headers, body))["rows"][0]

    assert row["importStatus"] == "active"


@pytest.mark.parametrize("cells,message", [
    ({"Start Date": "2026-06-01", "End Date": "2026-01-01"}, "End date cannot be before start date"),
    ({"License Type": "subscription", "Maintenance Coverage": "separately_tracked"}, "Separately tracked maintenance"),
])
async def test_checks_that_used_to_fail_only_on_import_now_show_in_the_preview(test_app, auth_headers, cells, message):
    body = _csv([{"Publisher": "Acme", "Description": "Checked", **cells}])

    row = (await _preview(test_app, auth_headers, body))["rows"][0]

    assert row["importStatus"] == "error"
    assert any(message in error for error in row["validationErrors"])


async def test_a_type_change_on_update_shows_in_the_preview(test_app, auth_headers):
    created = await test_app.post("/api/licenses", json={
        "publisherName": "Acme", "softwareDescription": "Retype", "licenseType": "subscription",
        "licenseMetric": "per_user", "currency": "EUR",
    }, headers=auth_headers)
    ref = created.json()["licenseRef"]
    body = _csv([{"LT Ref": ref, "Publisher": "Acme", "Description": "Retype", "License Type": "perpetual"}])

    row = (await _preview(test_app, auth_headers, body, update=True))["rows"][0]

    assert row["importStatus"] == "error"
    assert any("license_type change is not supported" in error for error in row["validationErrors"])


async def test_an_already_renewed_predecessor_shows_in_the_preview(test_app, auth_headers, db_session):
    old = await test_app.post("/api/licenses", json={
        "publisherName": "Acme", "softwareDescription": "Old term", "licenseType": "subscription",
        "licenseMetric": "per_user", "currency": "EUR", "startDate": "2025-01-01", "endDate": "2025-12-31",
    }, headers=auth_headers)
    new = await test_app.post("/api/licenses", json={
        "publisherName": "Acme", "softwareDescription": "New term", "licenseType": "subscription",
        "licenseMetric": "per_user", "currency": "EUR", "startDate": "2026-01-01", "endDate": "2026-12-31",
    }, headers=auth_headers)
    old_row = await db_session.get(License, old.json()["id"])
    old_row.renewed_to_id = new.json()["id"]
    await db_session.commit()
    body = _csv([{
        "Publisher": "Acme", "Description": "Third term", "Parent License Refs": old.json()["licenseRef"],
        "Start Date": "2027-01-01", "End Date": "2027-12-31",
    }])

    row = (await _preview(test_app, auth_headers, body))["rows"][0]

    assert row["importStatus"] == "error"
    assert any("has already been renewed" in error for error in row["validationErrors"])


async def test_a_maintenance_parent_that_does_not_exist_needs_action_in_the_preview(test_app, auth_headers):
    body = _csv([{
        "Publisher": "Acme", "Description": "Orphan support", "License Type": "maintenance",
        "Parent License Refs": "LT-99999",
    }])

    row = (await _preview(test_app, auth_headers, body))["rows"][0]

    assert row["importStatus"] == "error"
    assert any("parent_license_ref='LT-99999' does not resolve" in error for error in row["validationErrors"])


async def test_a_maintenance_parent_in_the_same_file_is_not_flagged(test_app, auth_headers):
    body = _csv([
        {"LT Ref": "LT-77001", "Publisher": "Acme", "Description": "Suite", "License Type": "perpetual"},
        {"Publisher": "Acme", "Description": "Suite support", "License Type": "maintenance",
         "Parent License Refs": "LT-77001", "Start Date": "2026-01-01", "End Date": "2026-12-31"},
    ])

    rows = (await _preview(test_app, auth_headers, body))["rows"]

    assert rows[1]["importStatus"] != "error", rows[1]["validationErrors"]
