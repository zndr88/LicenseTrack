# backend/app/services/import_/import_update.py
from __future__ import annotations

from datetime import date

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.license import License, LicenseType, MaintenanceCoverage, MaintenancePricingBasis
from app.services.contract_identity_service import resolve_contract_id_for_number
from app.services.csv_importer import ParsedRow
from app.services.custom_fields_service import upsert_imported_values_for_license
from app.services.license_service import (
    is_non_expiring_license_type,
    normalise_type_opt_in_fields,
    validate_term_date_order,
)
from app.services.lifecycle_rules import validate_established_renewal_terms
from app.services.import_.invoice_values import parse_invoice_cell
from app.services.import_.skipped_values import notes_with_skipped
from app.services.license_write_service import sync_support_defaults_on_license
from app.services.maintenance_rules import assert_coverage_allowed_for_type, coverage_after_type_change
from app.services.maintenance_service import record_included_support_exit, sync_parent_mirror_fields
from app.services.notice_reminder_rules import clear_notice_handled_if_date_changed
from app.services.po_total_override_service import resolve_reassigned_po_total_override

# ParsedRow attr -> License attr for plain string fields patched only when non-empty.
_STRING_PATCH_FIELDS: list[tuple[str, str]] = [
    ("publisher_name", "publisher_name"),
    ("software_description", "software_description"),
    ("po_number", "po_number"),
    ("procurement_reference", "procurement_reference"),
    ("invoice_number", "invoice_number"),
    ("contact_email", "contact_email"),
    ("supplier", "supplier"),
    ("cost_centre", "cost_centre"),
    ("budget_owner_email", "budget_owner_email"),
    ("quantity", "quantity"),
    ("quantity_per_unit", "quantity_per_unit"),
    ("sku_code", "sku_code"),
    ("unit_price", "unit_price"),
]

_MAINTENANCE_UPDATE_FIELDS = (
    "maintenance_coverage",
    "db_maintenance_start_date",
    "db_maintenance_end_date",
    "maintenance_cost",
    "maintenance_pricing_basis",
    "maintenance_quantity",
    "maintenance_unit_price",
)


def has_maintenance_update_values(row: ParsedRow) -> bool:
    """Whether an import row asks to change any included-maintenance field."""
    return any(getattr(row, field) not in (None, "") for field in _MAINTENANCE_UPDATE_FIELDS)


def check_import_update(license_obj: License, row: ParsedRow) -> None:
    """Every check an update row would otherwise fail only when Import is pressed.

    Raises ValueError. A type the file named but LicenseTrack did not recognise
    is not a type change: the record keeps its own type.
    """
    if (
        row.license_type
        and not row.type_fell_back
        and row.license_type != license_obj.license_type.value
    ):
        raise ValueError(
            "license_type change is not supported via import "
            f"(record is {license_obj.license_type.value!r}, file says {row.license_type!r})"
        )
    if row.db_start_date is not None or row.db_end_date is not None:
        target_start_date = row.db_start_date if row.db_start_date is not None else license_obj.start_date
        target_end_date = (
            row.db_end_date
            if row.db_end_date is not None and not is_non_expiring_license_type(license_obj.license_type)
            else license_obj.end_date
        )
        validate_term_date_order(target_start_date, target_end_date)
    if (
        license_obj.active_maintenance_id is None
        and has_maintenance_update_values(row)
        and row.maintenance_coverage
    ):
        assert_coverage_allowed_for_type(license_obj.license_type, MaintenanceCoverage(row.maintenance_coverage))


async def apply_import_update(
    license_obj: License,
    row: ParsedRow,
    custom_data: dict[str, str],
    db: AsyncSession,
    number_format_locale: str | None,
    date_format: str | None,
) -> None:
    """Patch an existing License from a parsed row.

    Only non-empty importable fields are written (blank cells preserve the
    existing value). license_type is immutable: a differing type raises
    ValueError. license_ref, chain/lifecycle/computed and maintenance-mirror
    fields, and maintenance parent linkage are never touched.
    """
    # license_type is immutable on update; dates and coverage must be valid.
    check_import_update(license_obj, row)

    previous_dates = (license_obj.start_date, license_obj.end_date)
    reassigned_po_override = license_obj.po_total_override
    target_po_number = row.po_number or license_obj.po_number
    target_currency = license_obj.currency if row.currency_defaulted else (row.currency or license_obj.currency)
    if target_po_number != license_obj.po_number or target_currency != license_obj.currency:
        reassigned_po_override = await resolve_reassigned_po_total_override(
            db,
            license_obj,
            target_po_number,
            target_currency,
        )

    for row_attr, col_attr in _STRING_PATCH_FIELDS:
        value = getattr(row, row_attr)
        if value:
            previous_value = getattr(license_obj, col_attr)
            setattr(license_obj, col_attr, value)
            if col_attr == "invoice_number":
                invoices = parse_invoice_cell(value)
                license_obj.invoice_number = invoices[0]
                if len(invoices) > 1 or value != previous_value:
                    license_obj.invoice_numbers = invoices
    if row.currency and not row.currency_defaulted:
        license_obj.currency = row.currency
    if row.publisher_name:
        license_obj.publisher_id = row.resolved_publisher_id
    if row.supplier:
        license_obj.supplier_id = row.resolved_supplier_id
    if row.cost_centre:
        license_obj.cost_centre_id = row.resolved_cost_centre_id
    license_obj.po_total_override = reassigned_po_override

    # license_metric is a validated enum on the model. A metric the file named
    # but LicenseTrack did not recognise leaves the record's own value alone.
    if row.license_metric and not row.metric_fell_back:
        license_obj.license_metric = type(license_obj.license_metric)(row.license_metric)

    # Optional string fields that live as None when blank.
    if row.notes:
        license_obj.notes = row.notes
    license_obj.notes = notes_with_skipped(license_obj.notes, row.skipped_values, date.today())
    if row.portal_url:
        license_obj.portal_url = row.portal_url
    if row.is_renewable is not None:
        license_obj.is_renewable = row.is_renewable
    if row.type_description and not row.type_fell_back:
        license_obj.type_description = row.type_description
    if row.metric_description and not row.metric_fell_back:
        license_obj.metric_description = row.metric_description
    type_fields = {
        "license_type": license_obj.license_type,
        "is_renewable": license_obj.is_renewable,
        "type_description": license_obj.type_description,
        "license_metric": license_obj.license_metric,
        "metric_description": license_obj.metric_description,
    }
    normalise_type_opt_in_fields(type_fields)
    license_obj.is_renewable = type_fields["is_renewable"]
    license_obj.type_description = type_fields["type_description"]
    license_obj.metric_description = type_fields["metric_description"]
    if row.external_ref:
        license_obj.external_ref = row.external_ref

    # Contract number change -> re-resolve the linked contract_id.
    if row.contract_number:
        license_obj.contract_number = row.contract_number
        license_obj.contract_id = await resolve_contract_id_for_number(db, row.contract_number)

    # Dates (typed). Non-expiring types (perpetual/OEM/freeware) never carry an end_date.
    if row.db_start_date is not None:
        license_obj.start_date = row.db_start_date
    if row.db_end_date is not None and not is_non_expiring_license_type(license_obj.license_type):
        license_obj.end_date = row.db_end_date
    if row.db_notice_date is not None:
        clear_notice_handled_if_date_changed(license_obj, row.db_notice_date)
        license_obj.notice_date = row.db_notice_date
    if row.db_request_date is not None:
        license_obj.request_date = row.db_request_date
    if row.db_purchase_date is not None:
        license_obj.purchase_date = row.db_purchase_date
    if row.secondary_contacts:
        license_obj.secondary_contacts = row.secondary_contacts

    previous_coverage = license_obj.maintenance_coverage
    if license_obj.active_maintenance_id is None and has_maintenance_update_values(row):
        if row.maintenance_coverage:
            imported_coverage = MaintenanceCoverage(row.maintenance_coverage)
            license_obj.maintenance_coverage = coverage_after_type_change(
                license_obj.license_type,
                license_obj.license_type,
                imported_coverage,
                active_maintenance_id=None,
            )
        if row.db_maintenance_start_date is not None:
            license_obj.maintenance_start_date = row.db_maintenance_start_date
        if row.db_maintenance_end_date is not None:
            license_obj.maintenance_end_date = row.db_maintenance_end_date
        if row.maintenance_cost:
            license_obj.maintenance_cost = row.maintenance_cost
        if row.maintenance_pricing_basis:
            license_obj.maintenance_pricing_basis = MaintenancePricingBasis(
                row.maintenance_pricing_basis
            )
        if row.maintenance_quantity:
            license_obj.maintenance_quantity = row.maintenance_quantity
        if row.maintenance_unit_price:
            license_obj.maintenance_unit_price = row.maintenance_unit_price
        await record_included_support_exit(db, license_obj, previous_coverage)

    if previous_dates != (license_obj.start_date, license_obj.end_date):
        await validate_established_renewal_terms(db, license_obj)
    sync_support_defaults_on_license(license_obj)

    if custom_data:
        await upsert_imported_values_for_license(db, license_obj.id, custom_data, number_format_locale, date_format)

    if license_obj.license_type == LicenseType.maintenance:
        parents = await db.execute(
            select(License).where(License.active_maintenance_id == license_obj.id)
        )
        for parent in parents.scalars().all():
            await sync_parent_mirror_fields(db, parent)
