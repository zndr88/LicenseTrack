"""
Write-side business rules for license mutations.

These helpers centralize validation and side effects so the route layer can
focus on HTTP concerns, auth, and response wiring.
"""

from __future__ import annotations

import logging
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date, datetime, timezone
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import delete, or_, select, update as sa_update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.document import Document, ProcurementDocument
from app.models.license import License, LicenseMaintenanceLink, LicenseType, MaintenanceCoverage, MaintenancePricingBasis
from app.models.sourcing import SourcingItem, SourcingStatus
from app.schemas.license import IncludedSupportUpdate, LicenseBatchCreateItem, LicenseCreate, LicenseUpdate
from app.services import storage
from app.services.contract_identity_service import resolve_contract_id_for_number
from app.services.custom_fields_service import replace_values_for_license
from app.services.lifecycle_rules import (
    REPAIR_ONLY_UPDATE_FIELDS,
    validate_established_renewal_terms,
    validate_general_license_update_fields,
    validate_lifecycle_repair_update,
)
from app.services.maintenance_rules import (
    MAINTENANCE_PARENT_TYPES,
    assert_active_maintenance_allows_retirement,
    assert_active_maintenance_allows_coverage_change,
    assert_active_maintenance_allows_type_change,
    assert_coverage_allowed_for_type,
    coverage_after_type_change,
    default_maintenance_coverage,
    assert_maintenance_requires_parent,
    assert_non_maintenance_has_no_parent,
)
from app.services.maintenance_service import (
    activate_maintenance_for_parent,
    create_maintenance_for_parent,
    detach_maintenance_from_parent,
    record_included_support_exit,
    retire_maintenance_license,
    snapshot_included_support,
    sync_parent_mirror_fields,
    validate_parent_license,
)
from app.services.money import is_canonical_money
from app.services.notice_reminder_rules import clear_notice_handled_if_date_changed
from app.services.license_service import (
    INCLUDED_SUPPORT_PARENT_TYPES,
    TYPE_DESCRIPTION_REQUIRED_DETAIL,
    TYPE_OTHER_NEEDS_EDIT_DETAIL,
    is_non_expiring_license_type,
    normalise_metric_description,
    normalise_type_opt_in_fields,
    type_description_missing,
    validate_term_date_order,
)
from app.services.license_retirement_service import normalize_retirement_update
from app.services.po_line_service import sync_license_line
from app.services.po_total_override_service import (
    inherit_po_total_override,
    resolve_reassigned_po_total_override,
)
from app.services.reference_data_service import (
    resolve_license_reference_fields,
    resolve_license_reference_updates,
)
from app.services.procurement_totals import apply_included_support_defaults
from app.services.support_coverage_defaults import is_bundled_included_support
from app.services.sourcing_service import sourcing_item_predecessor_ids

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class DeletedLicenseRecord:
    label: str
    document_paths: tuple[str, ...]


@dataclass(frozen=True)
class DeletedLicenseBatch:
    ids: tuple[int, ...]
    document_paths: tuple[str, ...]


ALLOWED_PATCH_FIELDS: dict[str, str] = {
    "publisherName": "publisher_name",
    "softwareDescription": "software_description",
    "licenseType": "license_type",
    "licenseMetric": "license_metric",
    "portalUrl": "portal_url",
    "quantity": "quantity",
    "quantityPerUnit": "quantity_per_unit",
    "skuCode": "sku_code",
    "unitPrice": "unit_price",
    "totalPoPrice": "total_po_price",
    "currency": "currency",
    "startDate": "start_date",
    "endDate": "end_date",
    "noticeDate": "notice_date",
    "requestDate": "request_date",
    "purchaseDate": "purchase_date",
    "contractNumber": "contract_number",
    "poNumber": "po_number",
    "procurementReference": "procurement_reference",
    "invoiceNumber": "invoice_number",
    "contactEmail": "contact_email",
    "supplier": "supplier",
    "costCentre": "cost_centre",
    "budgetOwnerEmail": "budget_owner_email",
    "notes": "notes",
    "maintenanceCoverage": "maintenance_coverage",
}
DATE_PATCH_FIELDS = {"startDate", "endDate", "noticeDate"}
DATETIME_PATCH_FIELDS = {"requestDate", "purchaseDate"}
EMAIL_PATCH_FIELDS = {"contactEmail", "budgetOwnerEmail"}
NUMERIC_PATCH_FIELDS = {"quantity", "quantityPerUnit", "unitPrice", "totalPoPrice"}
REQUIRED_PATCH_FIELDS = {"publisherName", "softwareDescription", "licenseType", "licenseMetric", "currency"}
BLANKABLE_STRING_PATCH_FIELDS = {
    "quantity",
    "quantityPerUnit",
    "skuCode",
    "unitPrice",
    "totalPoPrice",
    "contractNumber",
    "poNumber",
    "procurementReference",
    "invoiceNumber",
    "contactEmail",
    "supplier",
    "costCentre",
    "budgetOwnerEmail",
}
BLANKABLE_STRING_UPDATE_FIELDS = {
    ALLOWED_PATCH_FIELDS[field]
    for field in BLANKABLE_STRING_PATCH_FIELDS
}

_SERVER_OWNED_CREATE_FIELDS = frozenset({
    "active_maintenance_id",
    "has_maintenance",
    "maintenance_start_date",
    "maintenance_end_date",
    "maintenance_pricing_basis",
    "maintenance_quantity",
    "maintenance_unit_price",
    "maintenance_cost",
    "license_ref",
    "last_synced_at",
    "sync_status",
    "pending_order_id",
    "is_retired",
    "retirement_scheduled",
    "is_completeness_exempt",
    "lifecycle_status",
    *REPAIR_ONLY_UPDATE_FIELDS,
})


# Bundled ("included") maintenance derives its detail fields from the license
# term (see apply_bundled_included_support_defaults), so a caller may send them
# without it being a meaningful override — they are normalised, not rejected.
# Everywhere else they are server-managed mirrors synced from a linked record.
_INCLUDED_MAINTENANCE_DETAIL_FIELDS = frozenset({
    "maintenance_start_date",
    "maintenance_end_date",
    "maintenance_pricing_basis",
    "maintenance_quantity",
    "maintenance_unit_price",
    "maintenance_cost",
})


def _rejectable_create_fields(coverage) -> frozenset[str]:
    """Server-owned fields whose presence is an error, given the coverage mode."""
    if coverage in (MaintenanceCoverage.included, MaintenanceCoverage.included.value):
        return _SERVER_OWNED_CREATE_FIELDS - _INCLUDED_MAINTENANCE_DETAIL_FIELDS
    return _SERVER_OWNED_CREATE_FIELDS


def _is_meaningful_create_override(field: str, value) -> bool:
    """Whether a server-owned create field carries a real value, not a form default."""
    if field in {"has_maintenance", "is_retired", "retirement_scheduled", "is_completeness_exempt"}:
        return bool(value)
    if value is None or (isinstance(value, str) and value.strip() == ""):
        return False
    # Forms preselect the flat pricing basis; on its own it sets nothing.
    if field == "maintenance_pricing_basis" and value in (MaintenancePricingBasis.flat, MaintenancePricingBasis.flat.value):
        return False
    return True


def _reject_server_owned_create_overrides(payload: LicenseCreate) -> None:
    """Reject meaningful attempts to set state that creation workflows own."""
    values = payload.model_dump(by_alias=False)
    blocked = [
        field
        for field in _rejectable_create_fields(values.get("maintenance_coverage"))
        if _is_meaningful_create_override(field, values.get(field))
    ]
    if blocked:
        raise HTTPException(
            status_code=400,
            detail=f"Server-owned fields cannot be set on license create: {', '.join(sorted(blocked))}",
        )


def _strip_server_owned_create_fields(create_data: dict) -> None:
    # Strip every server-owned field, including included-maintenance detail
    # fields: apply_bundled_included_support_defaults re-derives those from the
    # license term afterwards, so caller-sent values are normalised away.
    for field in _SERVER_OWNED_CREATE_FIELDS:
        create_data.pop(field, None)


def _caller_included_support_details(create_data: dict) -> dict:
    """Included support dates/cost the caller entered for a perpetual/OEM/freeware record.

    Subscription/SaaS support is bundled and re-derived from the license term,
    but for other types the included support period is real user input.
    """
    coverage = create_data.get("maintenance_coverage")
    if coverage not in (MaintenanceCoverage.included, MaintenanceCoverage.included.value):
        return {}
    if is_bundled_included_support(create_data.get("license_type"), coverage):
        return {}
    return {
        field: create_data[field]
        for field in _INCLUDED_MAINTENANCE_DETAIL_FIELDS
        if create_data.get(field) is not None
    }


MAINTENANCE_COVERAGE_VALUES = {coverage.value for coverage in MaintenanceCoverage}
SUPPORT_DEFAULT_FIELDS = (
    "maintenance_start_date",
    "maintenance_end_date",
    "maintenance_pricing_basis",
    "maintenance_quantity",
    "maintenance_unit_price",
    "maintenance_cost",
)


def _is_valid_email(value: str) -> bool:
    if any(ch.isspace() for ch in value):
        return False

    local_part, separator, domain = value.rpartition("@")
    if not separator or not local_part or not domain or "@" in local_part or "@" in domain:
        return False

    labels = domain.split(".")
    if len(labels) < 2:
        return False

    return all(label and not label.startswith("-") and not label.endswith("-") for label in labels)


def _sync_invoice_numbers(update_data: dict) -> None:
    """Keep the legacy primary invoice_number mirrored from invoice_numbers."""
    if "invoice_numbers" in update_data:
        invoice_numbers = update_data.get("invoice_numbers") or []
        if invoice_numbers:
            update_data["invoice_number"] = invoice_numbers[0]
            return
        primary = update_data.get("invoice_number") or ""
        if primary:
            update_data["invoice_numbers"] = [primary]
        else:
            update_data["invoice_number"] = ""
        return

    if "invoice_number" in update_data:
        primary = update_data.get("invoice_number") or ""
        update_data["invoice_number"] = primary
        update_data["invoice_numbers"] = [primary] if primary else []


def _parse_procurement_milestone_datetime(value: str) -> datetime:
    parsed = datetime.fromisoformat(value)
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=timezone.utc)


def normalise_license_type_fields(data: dict) -> None:
    """Apply persisted field invariants determined by license type and metric."""
    license_type = data.get("license_type")
    if license_type == LicenseType.freeware:
        data["unit_price"] = ""
        data["total_po_price"] = ""
    if is_non_expiring_license_type(license_type):
        data["end_date"] = None
    normalise_type_opt_in_fields(data)


def validate_type_description(license_type, type_description: str | None) -> None:
    if type_description_missing(license_type, type_description):
        raise HTTPException(status_code=422, detail=TYPE_DESCRIPTION_REQUIRED_DETAIL)


def validate_term_dates(start_date: date | None, end_date: date | None) -> None:
    try:
        validate_term_date_order(start_date, end_date)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def sync_support_defaults_on_license(license_obj: License) -> None:
    data = {
        "license_type": license_obj.license_type,
        "maintenance_coverage": license_obj.maintenance_coverage,
        "start_date": license_obj.start_date,
        "end_date": license_obj.end_date,
        "quantity": license_obj.quantity,
        "unit_price": license_obj.unit_price,
        "total_po_price": license_obj.total_po_price,
        "maintenance_start_date": license_obj.maintenance_start_date,
        "maintenance_end_date": license_obj.maintenance_end_date,
        "maintenance_pricing_basis": license_obj.maintenance_pricing_basis,
        "maintenance_quantity": license_obj.maintenance_quantity,
        "maintenance_unit_price": license_obj.maintenance_unit_price,
        "maintenance_cost": license_obj.maintenance_cost,
    }
    apply_included_support_defaults(data)
    for field in SUPPORT_DEFAULT_FIELDS:
        setattr(license_obj, field, data.get(field))


async def _snapshot_included_support_before_type_change(
    db: AsyncSession,
    license_obj: License,
    new_type: LicenseType | str,
) -> None:
    """Preserve a parent type's included period before non-parent defaults replace it."""
    try:
        resolved_new_type = LicenseType(new_type)
    except ValueError:
        return
    if (
        license_obj.license_type in MAINTENANCE_PARENT_TYPES
        and resolved_new_type not in MAINTENANCE_PARENT_TYPES
        and license_obj.maintenance_coverage == MaintenanceCoverage.included
    ):
        await snapshot_included_support(db, license_obj)


def _normalise_maintenance_parent_ids(parent_license_id: int | None, maintenance_parent_ids: list[int]) -> list[int]:
    parent_ids: list[int] = []
    for parent_id in (parent_license_id, *maintenance_parent_ids):
        if parent_id is None or parent_id in parent_ids:
            continue
        parent_ids.append(parent_id)
    return parent_ids


async def create_license_record(
    db: AsyncSession,
    payload: LicenseCreate,
    *,
    created_by: int,
    generate_license_ref,
    procurement_bundle_id: str | None = None,
) -> License:
    """Create a license ORM record, including maintenance-parent invariants."""
    _reject_server_owned_create_overrides(payload)
    parent_licenses: list[License] = []
    maintenance_parent_ids = _normalise_maintenance_parent_ids(
        payload.parent_license_id,
        payload.maintenance_parent_ids,
    )
    if payload.license_type == LicenseType.maintenance:
        if not maintenance_parent_ids:
            raise HTTPException(status_code=400, detail="Maintenance licenses require parent_license_id")
        try:
            for parent_id in maintenance_parent_ids:
                parent_licenses.append(await validate_parent_license(db, parent_id))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
    else:
        try:
            assert_non_maintenance_has_no_parent(payload.license_type, payload.parent_license_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        if maintenance_parent_ids:
            raise HTTPException(status_code=400, detail="maintenanceParentIds is only valid for maintenance licenses")

    if payload.license_type == LicenseType.maintenance:
        create_data = payload.model_dump(by_alias=False)
        custom_field_values = create_data.pop("custom_field_values", [])
        _strip_server_owned_create_fields(create_data)
        apply_included_support_defaults(create_data)
        normalize_retirement_update(None, create_data)
        _sync_invoice_numbers(create_data)
        await resolve_license_reference_fields(db, create_data)
        create_data["procurement_bundle_id"] = procurement_bundle_id
        create_data["contract_id"] = await resolve_contract_id_for_number(db, create_data.get("contract_number"))
        await inherit_po_total_override(db, create_data)
        maintenance_license = await create_maintenance_for_parent(
            db,
            parent_licenses[0],
            create_data,
            created_by=created_by,
        )
        for extra_parent in parent_licenses[1:]:
            await activate_maintenance_for_parent(db, maintenance_license, extra_parent)
        await replace_values_for_license(db, maintenance_license.id, custom_field_values)
        return maintenance_license

    create_data = payload.model_dump(by_alias=False)
    custom_field_values = create_data.pop("custom_field_values", [])
    create_data.pop("maintenance_parent_ids", None)
    kept_included_support = _caller_included_support_details(create_data)
    _strip_server_owned_create_fields(create_data)
    create_data.update(kept_included_support)
    _sync_invoice_numbers(create_data)
    await resolve_license_reference_fields(db, create_data)
    create_data["procurement_bundle_id"] = procurement_bundle_id
    create_data["maintenance_coverage"] = create_data.get("maintenance_coverage") or default_maintenance_coverage(
        payload.license_type
    )
    try:
        assert_coverage_allowed_for_type(payload.license_type, create_data["maintenance_coverage"])
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    normalise_license_type_fields(create_data)
    validate_type_description(create_data.get("license_type"), create_data.get("type_description"))
    apply_included_support_defaults(create_data)
    normalize_retirement_update(None, create_data)

    validate_term_dates(create_data.get("start_date"), create_data.get("end_date"))
    create_data["contract_id"] = await resolve_contract_id_for_number(db, create_data.get("contract_number"))
    await inherit_po_total_override(db, create_data)
    license_obj = License(**create_data, created_by=created_by)
    db.add(license_obj)
    await db.flush()
    await sync_license_line(db, license_obj)
    license_obj.license_ref = await generate_license_ref(db)
    await replace_values_for_license(db, license_obj.id, custom_field_values)
    return license_obj


async def create_license_batch_records(
    db: AsyncSession,
    items: list[LicenseBatchCreateItem],
    *,
    created_by: int,
    generate_license_ref,
) -> list[License]:
    """Create an ordered license batch inside the caller's transaction."""
    created: list[License] = []
    procurement_bundle_id = str(uuid4()) if len(items) > 1 else None
    for item in items:
        payload = item.license
        if item.parent_line_index is not None:
            payload = payload.model_copy(
                update={"parent_license_id": created[item.parent_line_index].id},
            )
        created.append(
            await create_license_record(
                db,
                payload,
                created_by=created_by,
                generate_license_ref=generate_license_ref,
                procurement_bundle_id=procurement_bundle_id,
            )
        )
    return created


async def apply_license_update(
    db: AsyncSession,
    license_id: int,
    payload: LicenseUpdate,
) -> tuple[License, dict, dict]:
    """Apply a full license update and return (license, before, after)."""
    result = await db.execute(select(License).where(License.id == license_id))
    license_obj = result.scalar_one_or_none()
    if license_obj is None:
        raise HTTPException(status_code=404, detail="License not found")

    update_data = payload.model_dump(by_alias=False, exclude_unset=True)
    custom_field_values = update_data.pop("custom_field_values", None)
    for field in BLANKABLE_STRING_UPDATE_FIELDS.intersection(update_data):
        if update_data[field] is None:
            update_data[field] = ""
    parent_update_requested = "parent_license_id" in update_data
    requested_parent_id = update_data.pop("parent_license_id", None)
    _sync_invoice_numbers(update_data)
    await resolve_license_reference_updates(db, update_data)
    if "license_type" in update_data and "maintenance_coverage" not in update_data:
        update_data["maintenance_coverage"] = coverage_after_type_change(
            license_obj.license_type,
            LicenseType(update_data["license_type"]),
            license_obj.maintenance_coverage,
            active_maintenance_id=license_obj.active_maintenance_id,
        )
    type_normalization_data = {
        "license_type": update_data.get("license_type", license_obj.license_type),
        "unit_price": update_data.get("unit_price", license_obj.unit_price),
        "total_po_price": update_data.get("total_po_price", license_obj.total_po_price),
        "end_date": update_data.get("end_date", license_obj.end_date),
        "is_renewable": update_data.get("is_renewable", license_obj.is_renewable),
        "type_description": update_data.get("type_description", license_obj.type_description),
        "license_metric": update_data.get("license_metric", license_obj.license_metric),
        "metric_description": update_data.get("metric_description", license_obj.metric_description),
    }
    normalise_license_type_fields(type_normalization_data)
    for field in ("unit_price", "total_po_price", "end_date", "is_renewable", "type_description", "metric_description"):
        if type_normalization_data[field] != getattr(license_obj, field) or field in update_data:
            update_data[field] = type_normalization_data[field]
    # Existing Other rows without a description stay valid until the type or
    # description is edited.
    if (
        update_data.get("license_type", license_obj.license_type) != license_obj.license_type
        or "type_description" in payload.model_fields_set
    ):
        validate_type_description(
            type_normalization_data["license_type"],
            type_normalization_data["type_description"],
        )
    if "start_date" in update_data or "end_date" in update_data:
        validate_term_dates(
            update_data.get("start_date", license_obj.start_date),
            update_data.get("end_date", license_obj.end_date),
        )
    if update_data.get("is_retired") and not license_obj.is_retired:
        from app.services.support_renewal_service import open_support_renewal_license_ids, renewal_in_progress

        open_ids = await open_support_renewal_license_ids(db, [license_obj.id])
        if renewal_in_progress(license_obj, open_ids):
            raise HTTPException(status_code=409, detail="Cancel the renewal first, then retire this license")
    normalize_retirement_update(license_obj, update_data)
    validate_general_license_update_fields(update_data, license_obj)
    if "po_number" in update_data or "currency" in update_data:
        update_data["po_total_override"] = await resolve_reassigned_po_total_override(
            db,
            license_obj,
            update_data.get("po_number", license_obj.po_number),
            update_data.get("currency", license_obj.currency),
        )

    new_type = update_data.get("license_type", license_obj.license_type)
    new_parent_id = requested_parent_id if parent_update_requested else license_obj.parent_license_id
    try:
        assert_coverage_allowed_for_type(
            new_type,
            update_data.get("maintenance_coverage", license_obj.maintenance_coverage),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    await _validate_maintenance_parent_transition(
        db, license_obj, new_type, new_parent_id,
        target_retired=update_data.get("is_retired", license_obj.is_retired),
    )
    linking_legacy_parent = (
        new_type == LicenseType.maintenance
        and parent_update_requested
        and requested_parent_id is not None
        and license_obj.is_legacy_unlinked_maintenance
        and license_obj.parent_license_id is None
    )
    if parent_update_requested and not linking_legacy_parent:
        update_data["parent_license_id"] = requested_parent_id
    if (new_type != LicenseType.maintenance or new_parent_id is not None) and not linking_legacy_parent:
        update_data["is_legacy_unlinked_maintenance"] = False

    if "license_type" in update_data:
        await _snapshot_included_support_before_type_change(db, license_obj, new_type)
    before = {column.name: getattr(license_obj, column.name) for column in license_obj.__table__.columns}
    if "notice_date" in update_data:
        clear_notice_handled_if_date_changed(license_obj, update_data["notice_date"])
    for field, value in update_data.items():
        setattr(license_obj, field, value)
    if "po_number" in update_data:
        await sync_license_line(db, license_obj)
    sync_support_defaults_on_license(license_obj)
    await record_included_support_exit(db, license_obj, before.get("maintenance_coverage"))
    if any(before[field] != getattr(license_obj, field) for field in ("start_date", "end_date")):
        await validate_established_renewal_terms(db, license_obj)

    if "contract_number" in update_data:
        license_obj.contract_id = await resolve_contract_id_for_number(db, update_data.get("contract_number"))

    _validate_active_maintenance_parent_update(license_obj, before)
    await _reconcile_maintenance_relationships_after_update(
        db,
        license_obj,
        previous_parent_id=before.get("parent_license_id"),
        requested_parent_id=requested_parent_id,
        parent_update_requested=parent_update_requested,
    )
    await _sync_active_maintenance_parent_if_needed(db, license_obj)
    if custom_field_values is not None:
        await replace_values_for_license(db, license_obj.id, custom_field_values)

    # Build `after` from `before` + applied changes rather than re-reading from
    # the ORM object. Contract resolution triggers autoflush
    # (the session has pending changes), which causes SQLAlchemy to expire
    # server-generated columns like `updated_at` (onupdate=func.now()). Accessing
    # them afterwards in an async context raises MissingGreenlet.
    # `updated_at` and `created_at` are in _DEFAULT_EXCLUDE so they don't affect
    # the audit diff regardless.
    after = dict(before)
    for field, value in update_data.items():
        if field in after:
            after[field] = value
    if "notice_date" in update_data and update_data.get("notice_date") != before.get("notice_date"):
        after["notice_handled_at"] = None
        after["notice_handled_by_user_id"] = None
    if "contract_number" in update_data:
        # contract_id is derived from contract_number but set separately above;
        # read from instance __dict__ to avoid any instrumentation lazy-load path
        after["contract_id"] = license_obj.__dict__.get("contract_id", before.get("contract_id"))
    for field in SUPPORT_DEFAULT_FIELDS:
        if field in after:
            after[field] = getattr(license_obj, field)
    if parent_update_requested or before.get("parent_license_id") != license_obj.parent_license_id:
        after["parent_license_id"] = license_obj.parent_license_id
    if before.get("is_legacy_unlinked_maintenance") != license_obj.is_legacy_unlinked_maintenance:
        after["is_legacy_unlinked_maintenance"] = license_obj.is_legacy_unlinked_maintenance

    return license_obj, before, after


async def apply_license_lifecycle_repair(
    db: AsyncSession,
    license_id: int,
    update_data: dict,
) -> tuple[License, dict, dict]:
    """Apply admin-only lifecycle/relationship repair fields."""
    result = await db.execute(select(License).where(License.id == license_id))
    license_obj = result.scalar_one_or_none()
    if license_obj is None:
        raise HTTPException(status_code=404, detail="License not found")
    if not update_data:
        raise HTTPException(status_code=422, detail="At least one repair field is required")

    await validate_lifecycle_repair_update(db, license_obj, update_data)

    before = {column.name: getattr(license_obj, column.name) for column in license_obj.__table__.columns}
    for field, value in update_data.items():
        setattr(license_obj, field, value)

    after = dict(before)
    for field, value in update_data.items():
        if field in after:
            after[field] = value
    return license_obj, before, after


def validate_patch_field_input(field: str, value: str | None) -> None:
    """Raise HTTP 400 when a patch field name or value is invalid."""
    if field not in ALLOWED_PATCH_FIELDS:
        raise HTTPException(
            status_code=400,
            detail=f"Field '{field}' is not allowed. Allowed: {', '.join(ALLOWED_PATCH_FIELDS)}",
        )

    if field in REQUIRED_PATCH_FIELDS and (value is None or not str(value).strip()):
        raise HTTPException(status_code=400, detail=f"Field '{field}' cannot be empty.")

    if field in DATE_PATCH_FIELDS and value:
        try:
            date.fromisoformat(value)
        except ValueError:
            raise HTTPException(status_code=400, detail=f"Invalid date for '{field}'. Expected YYYY-MM-DD.")

    if field in DATETIME_PATCH_FIELDS and value:
        try:
            _parse_procurement_milestone_datetime(value)
        except ValueError:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid date for '{field}'. Expected YYYY-MM-DD or an ISO datetime.",
            )

    if field in EMAIL_PATCH_FIELDS and value:
        if not _is_valid_email(value):
            raise HTTPException(status_code=400, detail=f"Invalid email format for '{field}'.")

    if field in NUMERIC_PATCH_FIELDS and value and not is_canonical_money(value):
        raise HTTPException(
            status_code=400,
            detail=f"Invalid numeric value for '{field}'. Expected a plain decimal string such as '1234.50'.",
        )
    if field == "maintenanceCoverage" and value not in MAINTENANCE_COVERAGE_VALUES:
        raise HTTPException(status_code=400, detail=f"Invalid maintenance coverage: {value}")


async def apply_license_field_patch(
    db: AsyncSession,
    license_id: int,
    *,
    field: str,
    value: str | None,
) -> License:
    """Apply a single-field patch to a license and return the ORM object."""
    validate_patch_field_input(field, value)

    result = await db.execute(select(License).where(License.id == license_id))
    license_obj = result.scalar_one_or_none()
    if license_obj is None:
        raise HTTPException(status_code=404, detail="License not found")

    previous_dates = (license_obj.start_date, license_obj.end_date)
    was_retired = license_obj.is_retired
    snake_field = ALLOWED_PATCH_FIELDS[field]
    if field in BLANKABLE_STRING_PATCH_FIELDS and value is None:
        value = ""
    if field in DATE_PATCH_FIELDS:
        parsed_value = date.fromisoformat(value) if value else None
        validate_term_dates(
            parsed_value if field == "startDate" else license_obj.start_date,
            parsed_value if field == "endDate" else license_obj.end_date,
        )
        if field == "noticeDate":
            clear_notice_handled_if_date_changed(license_obj, parsed_value)
        if field == "endDate" and is_non_expiring_license_type(license_obj.license_type):
            parsed_value = None
        setattr(license_obj, snake_field, parsed_value)
    elif field in DATETIME_PATCH_FIELDS:
        setattr(license_obj, snake_field, _parse_procurement_milestone_datetime(value) if value else None)
    elif field == "licenseMetric":
        metric_data = {"license_metric": value, "metric_description": license_obj.metric_description}
        normalise_metric_description(metric_data)
        license_obj.license_metric = value
        license_obj.metric_description = metric_data["metric_description"]
    elif field == "licenseType":
        await _snapshot_included_support_before_type_change(db, license_obj, value)
        apply_license_type_patch(license_obj, value)
    elif field == "maintenanceCoverage":
        try:
            new_coverage = MaintenanceCoverage(value)
            assert_active_maintenance_allows_coverage_change(license_obj.active_maintenance_id, new_coverage)
            assert_coverage_allowed_for_type(license_obj.license_type, new_coverage)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        previous_coverage = license_obj.maintenance_coverage
        license_obj.maintenance_coverage = new_coverage
        await record_included_support_exit(db, license_obj, previous_coverage)
    elif field == "contractNumber":
        license_obj.contract_number = value or ""
        license_obj.contract_id = await resolve_contract_id_for_number(db, value)
    elif field == "invoiceNumber":
        primary = value or ""
        license_obj.invoice_number = primary
        license_obj.invoice_numbers = [primary] if primary else []
    elif field == "poNumber":
        license_obj.po_total_override = await resolve_reassigned_po_total_override(
            db,
            license_obj,
            value or "",
            license_obj.currency,
        )
        license_obj.po_number = value or ""
        await sync_license_line(db, license_obj)
    elif field == "currency":
        license_obj.po_total_override = await resolve_reassigned_po_total_override(
            db,
            license_obj,
            license_obj.po_number,
            value or "",
        )
        license_obj.currency = value
    elif field in {"publisherName", "supplier", "costCentre"}:
        reference_updates = {
            {
                "publisherName": "publisher_name",
                "supplier": "supplier",
                "costCentre": "cost_centre",
            }[field]: value
        }
        await resolve_license_reference_updates(db, reference_updates)
        for update_field, update_value in reference_updates.items():
            setattr(license_obj, update_field, update_value)
            if update_field == "publisher_name":
                license_obj.publisher_id = reference_updates.get("publisher_id")
            elif update_field == "supplier":
                license_obj.supplier_id = reference_updates.get("supplier_id")
            elif update_field == "cost_centre":
                license_obj.cost_centre_id = reference_updates.get("cost_centre_id")
    else:
        setattr(license_obj, snake_field, value)

    if previous_dates[1] != license_obj.end_date:
        retirement_update = {"end_date": license_obj.end_date}
        normalize_retirement_update(license_obj, retirement_update)
        license_obj.is_retired = retirement_update.get("is_retired", license_obj.is_retired)
        license_obj.retirement_scheduled = retirement_update.get(
            "retirement_scheduled", license_obj.retirement_scheduled,
        )
    sync_support_defaults_on_license(license_obj)
    if previous_dates != (license_obj.start_date, license_obj.end_date):
        await validate_established_renewal_terms(db, license_obj)
    if license_obj.is_retired and not was_retired and license_obj.license_type == LicenseType.maintenance:
        await retire_maintenance_license(db, license_obj)
    await _sync_active_maintenance_parent_if_needed(db, license_obj)
    return license_obj


async def mark_license_notice_handled(
    db: AsyncSession,
    license_id: int,
    *,
    handled_by_user_id: int,
) -> tuple[License, dict, dict]:
    """Mark the current notice date as handled for reminder suppression."""
    result = await db.execute(select(License).where(License.id == license_id))
    license_obj = result.scalar_one_or_none()
    if license_obj is None:
        raise HTTPException(status_code=404, detail="License not found")
    if license_obj.notice_date is None:
        raise HTTPException(status_code=400, detail="License has no notice date to mark handled")

    before = {column.name: getattr(license_obj, column.name) for column in license_obj.__table__.columns}
    handled_at = datetime.now(timezone.utc)
    license_obj.notice_handled_at = handled_at
    license_obj.notice_handled_by_user_id = handled_by_user_id

    after = dict(before)
    after["notice_handled_at"] = handled_at
    after["notice_handled_by_user_id"] = handled_by_user_id
    return license_obj, before, after


async def _prepare_maintenance_relationships_for_delete(
    db: AsyncSession,
    licenses: list[License],
) -> None:
    """Detach deleted parents without orphaning shared maintenance records."""
    deleted_ids = {license_obj.id for license_obj in licenses}
    if not deleted_ids:
        return

    active_ids = {license_obj.active_maintenance_id for license_obj in licenses if license_obj.active_maintenance_id}
    linked_result = await db.execute(
        select(LicenseMaintenanceLink.maintenance_license_id).where(
            LicenseMaintenanceLink.parent_license_id.in_(deleted_ids)
        )
    )
    maintenance_ids = set(linked_result.scalars().all()) | active_ids
    primary_result = await db.execute(
        select(License.id).where(
            License.id.not_in(deleted_ids),
            License.license_type == LicenseType.maintenance,
            License.parent_license_id.in_(deleted_ids),
        )
    )
    maintenance_ids.update(primary_result.scalars().all())
    if not maintenance_ids:
        return

    children_result = await db.execute(
        select(License).where(License.id.in_(maintenance_ids), License.id.not_in(deleted_ids))
    )
    children = list(children_result.scalars().all())

    # Clear parent mirrors before deleting parent rows so the consistency
    # check is not evaluated with has_maintenance still true.
    for parent in licenses:
        if parent.active_maintenance_id in maintenance_ids:
            parent.active_maintenance_id = None
            await sync_parent_mirror_fields(db, parent)

    for child in children:
        remaining_result = await db.execute(
            select(LicenseMaintenanceLink.parent_license_id)
            .where(
                LicenseMaintenanceLink.maintenance_license_id == child.id,
                LicenseMaintenanceLink.parent_license_id.not_in(deleted_ids),
            )
            .order_by(LicenseMaintenanceLink.parent_license_id)
        )
        remaining_parent_ids = list(remaining_result.scalars().all())
        if remaining_parent_ids:
            if child.parent_license_id not in remaining_parent_ids:
                child.parent_license_id = remaining_parent_ids[0]
        else:
            child.parent_license_id = None
            child.is_legacy_unlinked_maintenance = False
            child.is_retired = True

    await db.execute(
        delete(LicenseMaintenanceLink).where(LicenseMaintenanceLink.parent_license_id.in_(deleted_ids))
    )


async def bulk_delete_license_records(db: AsyncSession, license_ids: list[int]) -> DeletedLicenseBatch:
    """Delete multiple licenses and return their IDs and managed document paths."""
    if not license_ids:
        return DeletedLicenseBatch(ids=(), document_paths=())

    result = await db.execute(select(License).where(License.id.in_(license_ids)))
    found = list(result.scalars().all())
    if not found:
        return DeletedLicenseBatch(ids=(), document_paths=())
    return await _delete_loaded_license_records(db, found)


async def _delete_loaded_license_records(
    db: AsyncSession,
    licenses: list[License],
) -> DeletedLicenseBatch:
    await _assert_license_delete_allowed(db, licenses)

    found_ids = [license_obj.id for license_obj in licenses]

    await _prepare_maintenance_relationships_for_delete(db, licenses)
    for license_obj in licenses:
        if license_obj.license_type == LicenseType.maintenance:
            license_obj.is_retired = True

    document_paths = await _cleanup_license_delete_references(db, found_ids)
    for license_obj in licenses:
        await db.delete(license_obj)

    return DeletedLicenseBatch(ids=tuple(found_ids), document_paths=document_paths)


async def delete_license_record(db: AsyncSession, license_id: int) -> DeletedLicenseRecord:
    """Delete a single license and return its audit label and managed document paths."""
    result = await db.execute(select(License).where(License.id == license_id))
    license_obj = result.scalar_one_or_none()
    if license_obj is None:
        raise HTTPException(status_code=404, detail="License not found")

    label = license_obj.software_description
    deleted = await _delete_loaded_license_records(db, [license_obj])
    return DeletedLicenseRecord(label=label, document_paths=deleted.document_paths)


async def _cleanup_license_delete_references(db: AsyncSession, license_ids: list[int]) -> tuple[str, ...]:
    """Detach rows that may legitimately outlive deleted license records."""
    if not license_ids:
        return ()

    await _detach_cancelled_renewal_history(db, license_ids)

    document_result = await db.execute(select(Document.filename).where(Document.license_id.in_(license_ids)))
    document_paths = list(document_result.scalars().all())
    await db.execute(delete(Document).where(Document.license_id.in_(license_ids)))

    bundle_result = await db.execute(
        select(License.procurement_bundle_id).where(
            License.id.in_(license_ids),
            License.procurement_bundle_id.is_not(None),
        )
    )
    bundle_ids = set(bundle_result.scalars().all())
    if bundle_ids:
        remaining_result = await db.execute(
            select(License.procurement_bundle_id).where(
                License.procurement_bundle_id.in_(bundle_ids),
                License.id.not_in(license_ids),
            )
        )
        orphaned_bundle_ids = bundle_ids - set(remaining_result.scalars().all())
        if orphaned_bundle_ids:
            procurement_document_result = await db.execute(
                select(ProcurementDocument.filename).where(
                    ProcurementDocument.procurement_bundle_id.in_(orphaned_bundle_ids),
                    ProcurementDocument.shared_po_number.is_(None),
                )
            )
            document_paths.extend(procurement_document_result.scalars().all())
            await db.execute(
                delete(ProcurementDocument).where(
                    ProcurementDocument.procurement_bundle_id.in_(orphaned_bundle_ids),
                    ProcurementDocument.shared_po_number.is_(None),
                )
            )

    await db.execute(
        sa_update(ProcurementDocument).where(ProcurementDocument.license_id.in_(license_ids)).values(license_id=None)
    )
    await db.execute(sa_update(License).where(License.renewed_from_id.in_(license_ids)).values(renewed_from_id=None))
    await db.execute(sa_update(License).where(License.renewed_to_id.in_(license_ids)).values(renewed_to_id=None))
    await db.execute(sa_update(License).where(License.predecessor_id.in_(license_ids)).values(predecessor_id=None))
    await db.execute(
        sa_update(License)
        .where(License.active_maintenance_id.in_(license_ids))
        .values(
            active_maintenance_id=None,
            has_maintenance=False,
            maintenance_start_date=None,
            maintenance_end_date=None,
            maintenance_pricing_basis=None,
            maintenance_quantity=None,
            maintenance_unit_price=None,
            maintenance_cost=None,
        )
    )
    return tuple(document_paths)


async def _linked_renewal_sourcing_items(db: AsyncSession, license_ids: list[int]) -> list[SourcingItem]:
    deleted_ids = set(license_ids)
    result = await db.execute(
        select(SourcingItem).where(
            or_(
                SourcingItem.renewal_for_license_id.in_(license_ids),
                SourcingItem.coterm_predecessor_ids.is_not(None),
            )
        )
    )
    return [
        item
        for item in result.scalars().all()
        if deleted_ids.intersection(sourcing_item_predecessor_ids(item))
    ]


async def _detach_cancelled_renewal_history(db: AsyncSession, license_ids: list[int]) -> None:
    """Remove deleted predecessor references while preserving cancelled procurement history."""
    deleted_ids = set(license_ids)
    for item in await _linked_renewal_sourcing_items(db, license_ids):
        if item.status != SourcingStatus.cancelled:
            continue
        remaining_ids = [
            predecessor_id
            for predecessor_id in sourcing_item_predecessor_ids(item)
            if predecessor_id not in deleted_ids
        ]
        item.renewal_for_license_id = remaining_ids[0] if remaining_ids else None
        if item.coterm_predecessor_ids is not None:
            item.coterm_predecessor_ids = remaining_ids or None


def delete_license_document_files(
    stored_paths: Iterable[str],
    storage_base: str | None,
) -> int:
    """Delete committed license-owned document files without failing the HTTP deletion."""
    deleted = 0
    for stored_path in dict.fromkeys(stored_paths):
        try:
            storage.delete_file(stored_path, storage_base)
            deleted += 1
        except Exception:
            logger.warning(
                "Could not delete stored license document file %s after license deletion",
                stored_path,
                exc_info=True,
            )
    return deleted


async def _assert_license_delete_allowed(db: AsyncSession, licenses: list[License]) -> None:
    license_ids = [license_obj.id for license_obj in licenses]
    if not license_ids:
        return

    for license_obj in licenses:
        if (
            license_obj.lifecycle_status in {"pending_renewal", "renewed"}
            or license_obj.renewed_from_id is not None
            or license_obj.renewed_to_id is not None
            or license_obj.predecessor_id is not None
        ):
            raise HTTPException(
                status_code=409,
                detail=(
                    "Cannot delete a license that is part of a renewal workflow or renewal history. "
                    "Cancel the renewal or repair the lifecycle links first."
                ),
            )

    renewal_items = await _linked_renewal_sourcing_items(db, license_ids)
    if any(item.status != SourcingStatus.cancelled for item in renewal_items):
        raise HTTPException(
            status_code=409,
            detail=(
                "Cannot delete a license that is linked to a renewal sourcing or pending-order item. "
                "Cancel or complete the renewal workflow first."
            ),
        )


def apply_license_type_patch(license_obj: License, value: str | None) -> None:
    """Apply licenseType patch semantics, including perpetual end-date normalization."""
    try:
        new_type = LicenseType(value)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"Invalid license type: {value}")

    try:
        if not (
            new_type == LicenseType.maintenance
            and license_obj.license_type == LicenseType.maintenance
            and license_obj.is_legacy_unlinked_maintenance
            and license_obj.parent_license_id is None
        ):
            assert_maintenance_requires_parent(new_type, license_obj.parent_license_id)
        assert_non_maintenance_has_no_parent(new_type, license_obj.parent_license_id)
        assert_active_maintenance_allows_type_change(license_obj.active_maintenance_id, new_type)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    # Same rule as the full edit form. An existing Other license without a
    # description stays valid until its type is changed.
    if new_type != license_obj.license_type and type_description_missing(new_type, license_obj.type_description):
        raise HTTPException(status_code=422, detail=TYPE_OTHER_NEEDS_EDIT_DETAIL)

    previous_type = license_obj.license_type
    license_obj.license_type = new_type
    if new_type != LicenseType.maintenance:
        license_obj.is_legacy_unlinked_maintenance = False
    license_obj.maintenance_coverage = coverage_after_type_change(
        previous_type,
        new_type,
        license_obj.maintenance_coverage,
        active_maintenance_id=license_obj.active_maintenance_id,
    )
    type_data = {
        "license_type": new_type,
        "unit_price": license_obj.unit_price,
        "total_po_price": license_obj.total_po_price,
        "end_date": license_obj.end_date,
        "is_renewable": license_obj.is_renewable,
        "type_description": license_obj.type_description,
    }
    normalise_license_type_fields(type_data)
    license_obj.unit_price = type_data["unit_price"]
    license_obj.total_po_price = type_data["total_po_price"]
    license_obj.end_date = type_data["end_date"]
    license_obj.is_renewable = type_data["is_renewable"]
    license_obj.type_description = type_data["type_description"]
    sync_support_defaults_on_license(license_obj)


async def _validate_maintenance_parent_transition(
    db: AsyncSession,
    license_obj: License,
    new_type: LicenseType,
    new_parent_id: int | None,
    *,
    target_retired: bool,
) -> None:
    try:
        grandfathered_legacy_unlinked = (
            new_type == LicenseType.maintenance
            and license_obj.license_type == LicenseType.maintenance
            and license_obj.is_legacy_unlinked_maintenance
            and license_obj.parent_license_id is None
            and new_parent_id is None
        )
        retired_unlinked_maintenance = (
            new_type == LicenseType.maintenance
            and target_retired
            and license_obj.parent_license_id is None
            and new_parent_id is None
        )
        if not grandfathered_legacy_unlinked and not retired_unlinked_maintenance:
            assert_maintenance_requires_parent(new_type, new_parent_id)
        assert_non_maintenance_has_no_parent(new_type, new_parent_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    if new_type == LicenseType.maintenance and new_parent_id is not None:
        try:
            await validate_parent_license(db, new_parent_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))


def _validate_active_maintenance_parent_update(license_obj: License, before: dict) -> None:
    if license_obj.active_maintenance_id is None:
        return
    try:
        assert_active_maintenance_allows_type_change(license_obj.active_maintenance_id, license_obj.license_type)
        assert_active_maintenance_allows_retirement(
            license_obj.active_maintenance_id,
            was_retired=bool(before.get("is_retired", False) or before.get("retirement_scheduled", False)),
            now_retired=license_obj.is_retired or license_obj.retirement_scheduled,
        )
        assert_active_maintenance_allows_coverage_change(
            license_obj.active_maintenance_id,
            license_obj.maintenance_coverage,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


async def _detach_all_maintenance_relationships(db: AsyncSession, license_obj: License) -> None:
    """Remove all association rows and clear each affected parent mirror."""
    parent_result = await db.execute(
        select(License)
        .join(
            LicenseMaintenanceLink,
            LicenseMaintenanceLink.parent_license_id == License.id,
        )
        .where(LicenseMaintenanceLink.maintenance_license_id == license_obj.id)
    )
    parents = list(parent_result.scalars().unique().all())
    if license_obj.parent_license_id is not None and all(
        parent.id != license_obj.parent_license_id for parent in parents
    ):
        primary = await db.get(License, license_obj.parent_license_id)
        if primary is not None:
            parents.append(primary)
    for parent in parents:
        await detach_maintenance_from_parent(db, license_obj, parent)
    license_obj.parent_license_id = None


async def _reconcile_maintenance_relationships_after_update(
    db: AsyncSession,
    license_obj: License,
    *,
    previous_parent_id: int | None,
    requested_parent_id: int | None,
    parent_update_requested: bool,
) -> None:
    """Apply ordinary PUT changes through maintenance link/mirror workflows."""
    if license_obj.license_type != LicenseType.maintenance:
        if previous_parent_id is not None or license_obj.parent_license_id is not None:
            await _detach_all_maintenance_relationships(db, license_obj)
        license_obj.is_legacy_unlinked_maintenance = False
        return
    if license_obj.is_retired:
        await retire_maintenance_license(db, license_obj)
        return
    if not parent_update_requested:
        return
    if previous_parent_id is not None and previous_parent_id != requested_parent_id:
        previous_parent = await db.get(License, previous_parent_id)
        if previous_parent is not None:
            await detach_maintenance_from_parent(db, license_obj, previous_parent, update_primary=False)
    if requested_parent_id is not None and previous_parent_id != requested_parent_id:
        parent = await validate_parent_license(db, requested_parent_id)
        await activate_maintenance_for_parent(db, license_obj, parent)
        # An additional association may already exist, so activation preserves
        # the old primary. A PUT explicitly selects the requested parent as the
        # compatibility primary while retaining any other valid links.
        license_obj.parent_license_id = requested_parent_id


async def _sync_active_maintenance_parent_if_needed(db: AsyncSession, license_obj: License) -> None:
    if license_obj.license_type != LicenseType.maintenance:
        return
    parent_result = await db.execute(
        select(License)
        .join(
            LicenseMaintenanceLink,
            LicenseMaintenanceLink.parent_license_id == License.id,
        )
        .where(LicenseMaintenanceLink.maintenance_license_id == license_obj.id)
    )
    parents = list(parent_result.scalars().unique().all())
    if license_obj.parent_license_id is not None and all(
        parent.id != license_obj.parent_license_id for parent in parents
    ):
        primary = await db.get(License, license_obj.parent_license_id)
        if primary is not None:
            parents.append(primary)
    for parent_license in parents:
        if parent_license.active_maintenance_id == license_obj.id:
            await sync_parent_mirror_fields(db, parent_license)


async def apply_included_support_update(
    db: AsyncSession,
    license_obj: License,
    payload: IncludedSupportUpdate,
) -> None:
    """Edit the included support period of a perpetual/OEM/freeware license.

    Subscription/SaaS support is derived from the term, and a license with a
    linked maintenance record mirrors that record, so neither is editable here.
    This is a correction of the stored period; it adds no coverage history.
    """
    if license_obj.license_type not in INCLUDED_SUPPORT_PARENT_TYPES:
        raise HTTPException(status_code=400, detail="Included maintenance can only be edited on perpetual, OEM or freeware licenses")
    if license_obj.maintenance_coverage != MaintenanceCoverage.included:
        raise HTTPException(status_code=400, detail="Set coverage to Included before editing the maintenance period")
    if license_obj.active_maintenance_id is not None:
        raise HTTPException(status_code=409, detail="Maintenance is tracked on a linked maintenance record; edit that record instead")

    per_unit = payload.maintenance_pricing_basis == MaintenancePricingBasis.per_unit
    license_obj.maintenance_start_date = payload.maintenance_start_date
    license_obj.maintenance_end_date = payload.maintenance_end_date
    license_obj.maintenance_pricing_basis = payload.maintenance_pricing_basis
    license_obj.maintenance_quantity = payload.maintenance_quantity if per_unit else None
    license_obj.maintenance_unit_price = payload.maintenance_unit_price if per_unit else None
    license_obj.maintenance_cost = payload.maintenance_cost
    # Derives the per-unit total the same way creation does.
    sync_support_defaults_on_license(license_obj)
