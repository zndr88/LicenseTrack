"""
Business logic for license computed fields and statistics.
"""

from __future__ import annotations

import logging
from collections import Counter
from datetime import date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import TYPE_CHECKING

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.license import LicenseMetric, LicenseType, MaintenanceCoverage
from app.models.license_ref_seq import LicenseRefSequence
from app.services.money import MoneyParseError, parse_money
from app.services.po_total_override_service import count_po_overrides_not_in_annual

if TYPE_CHECKING:
    from app.models.document import Document
    from app.models.license import License

log = logging.getLogger(__name__)
_SUCCESSOR_START_UNKNOWN = object()


def validate_term_date_order(start_date: date | None, end_date: date | None) -> None:
    """Reject a bounded term whose end precedes its start."""
    if start_date is not None and end_date is not None and end_date < start_date:
        raise ValueError("End date cannot be before start date.")


# ---------------------------------------------------------------------------
# License reference generation
# ---------------------------------------------------------------------------


async def generate_license_ref(db: AsyncSession) -> str:
    """
    Generate the next license_ref in format LT-YYYY-NNNNN.

    Uses SELECT FOR UPDATE to lock the sequence row for the duration of the
    caller's transaction, preventing concurrent requests from reading the same
    last_value and producing duplicate refs.
    """
    result = await db.execute(select(LicenseRefSequence).where(LicenseRefSequence.id == 1).with_for_update())
    seq = result.scalar_one_or_none()
    if seq is None:
        seq = LicenseRefSequence(id=1, last_value=0)
        db.add(seq)
        await db.flush()

    seq.last_value += 1

    year = datetime.now().year
    return f"LT-{year}-{seq.last_value:05d}"


# ---------------------------------------------------------------------------
# Computed field: completeness_pct
# ---------------------------------------------------------------------------

_DOCUMENT_CATEGORIES = {
    "invoice": "invoice",
    "eula": "eula",
    "entitlement": "entitlement",
    "purchaseOrder": "purchase_order",
    "quote": "quote",
}

_FREEWARE_ALWAYS_INAPPLICABLE_FIELDS = frozenset(
    {
        "contactEmail",
        "entitlement",
        "eula",
    }
)

_FREEWARE_PURCHASE_FIELDS = frozenset(
    {
        "invoice",
        "invoiceNumber",
        "contractNumber",
        "poNumber",
        "purchaseOrder",
        "quote",
    }
)

# License types that never carry a fixed end date. Every write path stores
# ``end_date = None`` for these (see ``is_non_expiring_license_type``).
NON_EXPIRING_LICENSE_TYPES = frozenset(
    {
        LicenseType.perpetual,
        LicenseType.oem,
        LicenseType.freeware,
    }
)

# Service and Other are one-off purchases unless the user opts in to renewal.
RENEWAL_OPT_IN_LICENSE_TYPES = frozenset({LicenseType.service, LicenseType.other})

def is_non_expiring_license_type(license_type) -> bool:
    """Return True when the license type never carries an end date."""
    return license_type in NON_EXPIRING_LICENSE_TYPES


_NON_ENTITLEMENT_LICENSE_TYPES = frozenset(
    {
        LicenseType.freeware,
        LicenseType.service,
        LicenseType.other,
    }
)

_RECURRING_LICENSE_TYPES = frozenset(
    {
        LicenseType.subscription,
        LicenseType.saas,
        LicenseType.maintenance,
    }
)

_ENTITLEMENT_DOCUMENT_FIELDS = frozenset({"entitlement", "eula"})


def is_renewable_license(license_obj) -> bool:
    """Whether a license or sourcing line takes part in renewal.

    Service/Other renew only when explicitly marked renewable (NULL counts as
    not renewable); every other type is renewable by type. Callers still apply
    their own date/lifecycle checks (a perpetual record has no end date, etc.).
    """
    if getattr(license_obj, "license_type", None) in RENEWAL_OPT_IN_LICENSE_TYPES:
        return getattr(license_obj, "is_renewable", None) is True
    return True


def normalise_type_opt_in_fields(data: dict) -> None:
    """Keep ``is_renewable`` only on Service/Other, ``type_description`` only on
    Other, and ``metric_description`` only on the Other metric."""
    license_type = data.get("license_type")
    if "is_renewable" in data and license_type not in RENEWAL_OPT_IN_LICENSE_TYPES:
        data["is_renewable"] = None
    if "type_description" in data:
        description = str(data["type_description"] or "").strip()
        data["type_description"] = description if license_type == LicenseType.other and description else None
    normalise_metric_description(data)
    # Sourcing lines only: a supported-license link belongs to maintenance lines.
    if "maintenance_parent_license_id" in data and license_type != LicenseType.maintenance:
        data["maintenance_parent_license_id"] = None


def normalise_metric_description(data: dict) -> None:
    """Keep ``metric_description`` only on the Other metric, trimmed; optional there."""
    if "metric_description" not in data:
        return
    description = str(data["metric_description"] or "").strip()
    data["metric_description"] = description if data.get("license_metric") == LicenseMetric.other and description else None


def type_description_missing(license_type, type_description: str | None) -> bool:
    """An "Other" purchase needs a short description of what it is."""
    return license_type == LicenseType.other and not str(type_description or "").strip()


TYPE_DESCRIPTION_REQUIRED_DETAIL = "Add a type description for an Other license"
# The single-field edit cannot set a type description, so it points to the full form.
TYPE_OTHER_NEEDS_EDIT_DETAIL = "To change a license into Other, use Edit and add a type description."


# Types whose support can be included with the purchase and expire on its own.
INCLUDED_SUPPORT_PARENT_TYPES = frozenset({LicenseType.perpetual, LicenseType.oem, LicenseType.freeware})


def compute_support_days_remaining(license_obj, today: date) -> int | None:
    """Days until included support ends, for records that carry an included support period."""
    if getattr(license_obj, "license_type", None) not in INCLUDED_SUPPORT_PARENT_TYPES:
        return None
    if getattr(license_obj, "maintenance_coverage", None) not in (
        MaintenanceCoverage.included,
        MaintenanceCoverage.included.value,
    ):
        return None
    end_date = getattr(license_obj, "maintenance_end_date", None)
    if not isinstance(end_date, date):
        return None
    if getattr(license_obj, "is_retired", False) or getattr(license_obj, "lifecycle_status", None) == "legacy":
        return None
    return (end_date - today).days


def compute_support_status(license_obj, today: date, notification_days: int) -> str | None:
    """Included-support status for perpetual/OEM/freeware: active, expiring, expired or None."""
    days = compute_support_days_remaining(license_obj, today)
    if days is None:
        return None
    if days < 0:
        return "expired"
    if days <= notification_days:
        return "expiring"
    return "active"


def is_recurring_license(license_obj) -> bool:
    """Whether the license line itself is a recurring (annual-cost) charge."""
    license_type = getattr(license_obj, "license_type", None)
    if license_type in _RECURRING_LICENSE_TYPES:
        return True
    return license_type in RENEWAL_OPT_IN_LICENSE_TYPES and is_renewable_license(license_obj)

_DIRECT_MANDATORY_FIELDS = {
    "startDate": "start_date",
    "noticeDate": "notice_date",
    "contractNumber": "contract_number",
    "poNumber": "po_number",
    "invoiceNumber": "invoice_number",
    "contactEmail": "contact_email",
    "costCentre": "cost_centre",
    "budgetOwnerEmail": "budget_owner_email",
}


def _has_paid_included_support(license: "License") -> bool:
    if getattr(license, "maintenance_coverage", None) != MaintenanceCoverage.included:
        return False
    try:
        return (parse_money(getattr(license, "maintenance_cost", None)) or Decimal("0")) > 0
    except MoneyParseError:
        return False


def _is_applicable_mandatory_field(key: str, license: "License") -> bool:
    """Return whether a configured completeness field applies to this record."""
    if license.license_type in _NON_ENTITLEMENT_LICENSE_TYPES and key in _ENTITLEMENT_DOCUMENT_FIELDS:
        return False
    if license.license_type != LicenseType.freeware:
        return True
    if key in _FREEWARE_ALWAYS_INAPPLICABLE_FIELDS:
        return False
    if key in _FREEWARE_PURCHASE_FIELDS:
        return _has_paid_included_support(license)
    return True


# Maps mandatory_fields JSON key → how to check it on a license/docs pair
def _check_mandatory_field(
    key: str,
    license: "License",
    doc_categories: set[str],
) -> bool:
    if key in _DOCUMENT_CATEGORIES:
        return _DOCUMENT_CATEGORIES[key] in doc_categories
    if key == "endDate":
        # Non-expiring types and one-off Service/Other intentionally allow no
        # end date; a renewable Service/Other needs one to be renewed.
        return (
            license.end_date is not None
            or license.license_type in NON_EXPIRING_LICENSE_TYPES
            or not is_renewable_license(license)
        )
    attribute = _DIRECT_MANDATORY_FIELDS.get(key)
    if attribute is not None:
        return bool(getattr(license, attribute))
    return False


def compute_completeness(
    license: "License",
    documents: list["Document"],
    mandatory_fields: dict[str, bool],
) -> int | None:
    """Return percentage (0-100) of enabled mandatory fields that are populated.

    Returns None if the license is exempt from completeness requirements.
    """
    if license.is_completeness_exempt:
        return None

    enabled_keys = [
        key
        for key, enabled in mandatory_fields.items()
        if enabled and _is_applicable_mandatory_field(key, license)
    ]
    if not enabled_keys:
        return 100

    doc_categories = {doc.category.value for doc in documents}
    met = sum(1 for key in enabled_keys if _check_mandatory_field(key, license, doc_categories))
    return round(met * 100 / len(enabled_keys))


# ---------------------------------------------------------------------------
# Computed field: days_until_expiry
# ---------------------------------------------------------------------------


def compute_days_until_expiry(license: "License", today: date) -> int | None:
    """Days until end_date; None if no end_date."""
    if license.end_date is None:
        return None
    return (license.end_date - today).days


# ---------------------------------------------------------------------------
# Computed field: expiration_status
# ---------------------------------------------------------------------------


def compute_expiration_status(
    license: "License",
    today: date,
    notification_days: int = 30,
    *,
    successor_start_date: date | None | object = _SUCCESSOR_START_UNKNOWN,
) -> str:
    """
    Priority order:
    1. retired   - is_retired flag
    2. legacy    - lifecycle_status == "legacy"
    3. upcoming  - start_date is in the future
    4. perpetual - a non-expiring license type with no end_date
    5. renewed   - own term ended and linked successor coverage has started
    6. expired   - end_date in the past
    7. expiring  - end_date within notification_days
    8. active    - everything else

    ``pending_renewal`` is intentionally not an expiration state. It is an
    overlapping workflow state exposed through ``lifecycle_status`` while the
    record continues to move from Expiring to Expired according to its dates.
    """
    if license.is_retired:
        return "retired"
    if license.lifecycle_status == "legacy":
        return "legacy"
    if license.start_date is not None and license.start_date > today:
        return "upcoming"
    if license.end_date is None:
        return "perpetual" if license.license_type in NON_EXPIRING_LICENSE_TYPES else "active"
    if license.end_date < today:
        if license.renewed_to_id is not None:
            if successor_start_date is _SUCCESSOR_START_UNKNOWN:
                # Preserve compatibility for isolated callers that do not have
                # the successor row. Portfolio/read-model callers pass the
                # authoritative start date so a coverage gap remains Expired.
                return "renewed"
            if successor_start_date is not None and successor_start_date <= today:
                return "renewed"
        elif license.lifecycle_status == "renewed":
            # Lifecycle repair may intentionally mark a historical row without
            # reconstructing a missing chain edge.
            return "renewed"
        return "expired"
    if license.end_date <= today + timedelta(days=notification_days):
        return "expiring"
    return "active"


# ---------------------------------------------------------------------------
# Computed field: per-line total (quantity × unit price)
# ---------------------------------------------------------------------------


def calc_line_total(quantity: str | None, unit_price: str | None) -> Decimal | None:
    """
    Per-line total (quantity × unit price) from canonical stored strings.

    This is the single-license "calculated total" - NOT the whole-PO value,
    which is the sum of line totals across licenses sharing a PO number.
    Returns None when either value is blank or non-canonical.
    """
    try:
        qty = parse_money(quantity or None)
        price = parse_money(unit_price or None)
    except MoneyParseError:
        return None
    if qty is None or price is None:
        return None
    return qty * price


_UNIT_PRICE_FROM_TOTAL_PLACES = Decimal("0.000001")


def unit_price_from_total(total: str | None, quantity: str | None) -> str | None:
    """Unit price that reproduces *total* for *quantity*, at most 6 decimals.

    Used where only a line total is known (the Add Maintenance dialog, CSV rows
    without a unit price). Returns None for blank, non-canonical or zero input.
    """
    try:
        parsed_total = parse_money(total or None)
        parsed_quantity = parse_money(quantity or None)
    except MoneyParseError:
        return None
    if parsed_total is None or parsed_quantity is None or parsed_quantity == 0:
        return None
    unit = (parsed_total / parsed_quantity).quantize(_UNIT_PRICE_FROM_TOTAL_PLACES, rounding=ROUND_HALF_UP)
    text = format(unit, "f")
    return text.rstrip("0").rstrip(".") if "." in text else text


def calc_effective_quantity(quantity: str | None, quantity_per_unit: str | None) -> Decimal | None:
    """Return purchase quantity multiplied by entitlement quantity per unit."""
    try:
        qty = parse_money(quantity or None)
        parsed_per_unit = parse_money(quantity_per_unit or None)
    except MoneyParseError:
        return None
    if qty is None:
        return None
    per_unit = parsed_per_unit if parsed_per_unit is not None else Decimal("1")
    return qty * per_unit


def _inclusive_term_days(start_date: date | None, end_date: date | None) -> int | None:
    if start_date is None or end_date is None or end_date < start_date:
        return None
    return (end_date - start_date).days + 1


# A one-year term counts 366 inclusive days when it spans 29 February or ends on
# the anniversary date (the app's own renewal default can produce both).
_MAX_ONE_YEAR_TERM_DAYS = 366


def annualize_term_cost(amount: Decimal, start_date: date | None, end_date: date | None) -> Decimal:
    """Return normalized yearly cost for a term total using actual calendar days.

    Terms of one year or less (up to 366 inclusive days) are returned unchanged;
    only genuinely longer terms are scaled to 365 days.
    """
    term_days = _inclusive_term_days(start_date, end_date)
    if term_days is None or term_days <= _MAX_ONE_YEAR_TERM_DAYS:
        return amount
    return amount * Decimal("365") / Decimal(term_days)


def calc_recurring_annual_cost(license_obj: "License") -> Decimal | None:
    """Return annualized recurring line cost, or None when stored money is invalid."""
    try:
        qty = parse_money(str(license_obj.quantity) if license_obj.quantity else None) or Decimal("0")
        price = parse_money(str(license_obj.unit_price) if license_obj.unit_price else None) or Decimal("0")
    except MoneyParseError:
        return None
    return annualize_term_cost(qty * price, license_obj.start_date, license_obj.end_date)


# ---------------------------------------------------------------------------
# Dashboard statistics
# ---------------------------------------------------------------------------


_BREAKDOWN_KEYS = ("renewal_in_progress", "retiring", "not_started")


def _workflow_bucket(lic: "License") -> str:
    """One bucket per license for the Expiring/Expired breakdown.

    An open renewal wins over a scheduled retirement, so every license is
    counted once and the parts add up to the stage count.
    """
    if lic.lifecycle_status == "pending_renewal":
        return "renewal_in_progress"
    if getattr(lic, "retirement_scheduled", False):
        return "retiring"
    return "not_started"


def _breakdown_dict(counts: Counter[str]) -> dict[str, int]:
    return {key: counts.get(key, 0) for key in _BREAKDOWN_KEYS}


def compute_stats(
    licenses: list["License"],
    documents_by_license_id: dict[int, list["Document"]],
    mandatory_fields: dict[str, bool],
    notification_days: int = 30,
) -> dict:
    today = date.today()

    total = len(licenses)
    total_incomplete = 0
    total_pending = 0
    total_retirement_scheduled = 0
    status_counts: Counter[str] = Counter()
    breakdowns: dict[str, Counter[str]] = {"expiring": Counter(), "expired": Counter()}
    annual_cost_by_currency: dict[str, Decimal] = {}
    annual_cost_licenses: list["License"] = []
    excluded_from_totals = 0
    licenses_by_id = {lic.id: lic for lic in licenses}

    for lic in licenses:
        docs = documents_by_license_id.get(lic.id, [])
        successor = licenses_by_id.get(lic.renewed_to_id) or lic.__dict__.get("renewed_to")
        status = compute_expiration_status(
            lic,
            today,
            notification_days,
            successor_start_date=successor.start_date if successor is not None else None,
        )
        completeness = compute_completeness(lic, docs, mandatory_fields)

        status_counts[status] += 1
        if status in breakdowns:
            breakdowns[status][_workflow_bucket(lic)] += 1
        if lic.lifecycle_status == "pending_renewal":
            total_pending += 1
        if getattr(lic, "retirement_scheduled", False):
            total_retirement_scheduled += 1

        # Workflow state does not hide record completeness. Pending renewals
        # remain current or expired license records until a successor exists.
        if (
            completeness is not None
            and completeness < 100
            and status not in ("retired", "renewed", "legacy")
        ):
            total_incomplete += 1

        # Annual cost: includes active recurring-revenue license types, grouped by currency.
        # Perpetual and OEM are one-time capex -- their unit_price x quantity
        # is excluded from the annual rollup. When they have attached
        # maintenance, that maintenance is a separate License record
        # (license_type="maintenance") which contributes on its own below.
        # Freeware contributes zero.
        if status in ("active", "perpetual", "expiring"):
            if is_recurring_license(lic):
                annual_cost = calc_recurring_annual_cost(lic)
                if annual_cost is not None:
                    annual_cost_licenses.append(lic)
                    cur = lic.currency or "USD"
                    annual_cost_by_currency[cur] = annual_cost_by_currency.get(cur, Decimal("0")) + annual_cost
                else:
                    log.warning(
                        "annual_cost: skipping license id=%s - non-canonical quantity=%r unit_price=%r",
                        lic.id,
                        lic.quantity,
                        lic.unit_price,
                    )
                    excluded_from_totals += 1
            elif (
                lic.license_type in (LicenseType.freeware, LicenseType.perpetual, LicenseType.oem)
                and _has_paid_included_support(lic)
                and (
                    getattr(lic, "maintenance_start_date", None) is None
                    or lic.maintenance_start_date <= today
                )
                and (
                    getattr(lic, "maintenance_end_date", None) is None
                    or lic.maintenance_end_date >= today
                )
            ):
                try:
                    support_cost = parse_money(getattr(lic, "maintenance_cost", None)) or Decimal("0")
                    support_cost = annualize_term_cost(
                        support_cost,
                        getattr(lic, "maintenance_start_date", None),
                        getattr(lic, "maintenance_end_date", None),
                    )
                    cur = lic.currency or "USD"
                    annual_cost_by_currency[cur] = annual_cost_by_currency.get(cur, Decimal("0")) + support_cost
                except MoneyParseError:
                    excluded_from_totals += 1
            # Perpetual and OEM base purchase cost contributes zero here.

    return {
        "total": total,
        "total_active": status_counts["active"] + status_counts["perpetual"] + status_counts["expiring"],
        "total_expiring": status_counts["expiring"],
        "total_expired": status_counts["expired"],
        "expiring_breakdown": _breakdown_dict(breakdowns["expiring"]),
        "expired_breakdown": _breakdown_dict(breakdowns["expired"]),
        "total_upcoming": status_counts["upcoming"],
        "total_pending": total_pending,
        "total_retirement_scheduled": total_retirement_scheduled,
        "total_incomplete": total_incomplete,
        "total_retired": status_counts["retired"],
        "total_renewed": status_counts["renewed"],
        "total_legacy": status_counts["legacy"],
        "annual_cost_by_currency": {k: float(v) for k, v in annual_cost_by_currency.items()},
        "excluded_from_totals": excluded_from_totals,
        "po_overrides_not_in_annual": count_po_overrides_not_in_annual(annual_cost_licenses, licenses),
    }
