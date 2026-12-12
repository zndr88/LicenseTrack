from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timezone

from fastapi import HTTPException
from sqlalchemy import delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.license import License, LicenseCoverageHistory, LicenseMaintenanceLink, LicenseType, MaintenanceCoverage
from app.models.reference_data import Organization
from app.models.sourcing import SourcingItem, SourcingRequest, SourcingStatus
from app.models.user import User
from app.services.audit_service import format_audit_detail, log_event
from app.services.db_portability import json_list_is_empty
from app.services.license_service import (
    compute_expiration_status,
    generate_license_ref,
    is_renewable_license,
    validate_term_date_order,
)
from app.services.lifecycle_rules import (
    assert_can_initiate_renewal,
    assert_successor_term,
    assert_can_cancel_renewal,
    assert_predecessor_has_no_successor,
    clear_pending_renewal,
    mark_predecessor_renewed,
    normalize_entitlement_identity,
)
from app.services.maintenance_service import (
    link_or_activate_maintenance,
    recompute_active_maintenance,
    validate_parent_license,
)
from app.services.maintenance_rules import (
    assert_coverage_allowed_for_type,
    default_maintenance_coverage,
)
from app.services.po_line_service import sync_license_line
from app.services.po_total_override_service import inherit_po_total_override
from app.services.contract_identity_service import resolve_contract_id_for_number
from app.services.reference_data_service import resolve_license_reference_fields, resolve_organization
from app.services.renewal_workflow import build_renewal_sourcing_item
from app.services.custom_fields_service import snapshot_renewal_values
from app.services.sourcing_service import (
    ensure_sourcing_request_for_item,
    sourcing_item_predecessor_ids,
    clear_pending_renewal_if_no_open_sourcing,
    refresh_sourcing_request_status,
)


@dataclass
class InitiateRenewalResult:
    license: License
    sourcing_item: SourcingItem


@dataclass
class InitiateRenewalBundleResult:
    licenses: list[License]
    sourcing_request: SourcingRequest
    sourcing_items: list[SourcingItem]


@dataclass
class CancelRenewalResult:
    license: License
    po_warning: bool


@dataclass
class RenewalConversionResult:
    successor: License
    primary_predecessor: License
    predecessor_ids: list[int]


@dataclass
class ExistingSuccessorLinkResult:
    predecessor: License
    successor: License
    former_successor_license_ref: str | None


async def _reserve_renewal_transition(db: AsyncSession, license_obj: License) -> None:
    """Atomically claim one eligible lifecycle transition for this transaction."""
    current_lifecycle_status = license_obj.lifecycle_status
    lifecycle_match = (
        License.lifecycle_status.is_(None)
        if current_lifecycle_status is None
        else License.lifecycle_status == current_lifecycle_status
    )
    reservation = await db.execute(
        update(License)
        .where(
            License.id == license_obj.id,
            lifecycle_match,
            License.renewed_to_id.is_(None),
            License.is_retired.is_(False),
            License.retirement_scheduled.is_(False),
        )
        .values(lifecycle_status="pending_renewal")
        .execution_options(synchronize_session=False)
    )
    if reservation.rowcount != 1:
        raise HTTPException(status_code=409, detail="Renewal already initiated for this license")
    await db.refresh(license_obj)


async def _reserve_existing_successor_link(
    db: AsyncSession,
    predecessor: License,
    successor: License,
) -> None:
    """Atomically reserve both ends of an existing-successor renewal link."""
    successor_reservation = await db.execute(
        update(License)
        .where(
            License.id == successor.id,
            License.lifecycle_status.is_(None),
            License.renewed_from_id.is_(None),
            License.predecessor_id.is_(None),
            json_list_is_empty(License.coterm_from_ids),
            License.renewed_to_id.is_(None),
            License.is_retired.is_(False),
            License.retirement_scheduled.is_(False),
        )
        .values(
            renewed_from_id=predecessor.id,
            predecessor_id=predecessor.id,
        )
        .execution_options(synchronize_session=False)
    )
    if successor_reservation.rowcount != 1:
        raise HTTPException(status_code=409, detail="The selected license already has a predecessor")

    predecessor_reservation = await db.execute(
        update(License)
        .where(
            License.id == predecessor.id,
            License.lifecycle_status.is_(None),
            License.renewed_to_id.is_(None),
            License.is_retired.is_(False),
            License.retirement_scheduled.is_(False),
        )
        .values(lifecycle_status="pending_renewal")
        .execution_options(synchronize_session=False)
    )
    if predecessor_reservation.rowcount != 1:
        await db.execute(
            update(License)
            .where(
                License.id == successor.id,
                License.renewed_from_id == predecessor.id,
                License.predecessor_id == predecessor.id,
            )
            .values(renewed_from_id=None, predecessor_id=None)
            .execution_options(synchronize_session=False)
        )
        raise HTTPException(status_code=409, detail="License has already been renewed")

    await db.refresh(predecessor)
    await db.refresh(successor)


_MAINTENANCE_MIRROR_FIELDS = (
    "active_maintenance_id", "has_maintenance", "maintenance_coverage",
    "maintenance_start_date", "maintenance_end_date", "maintenance_pricing_basis",
    "maintenance_quantity", "maintenance_unit_price", "maintenance_cost",
)


async def _snapshot_existing_maintenance_link(db: AsyncSession, predecessor: License, successor: License) -> None:
    if predecessor.license_type != LicenseType.maintenance:
        return
    parent_ids = set((await db.scalars(select(LicenseMaintenanceLink.parent_license_id).where(
        LicenseMaintenanceLink.maintenance_license_id == predecessor.id,
    ))).all())
    if predecessor.parent_license_id is not None:
        parent_ids.add(predecessor.parent_license_id)
    existing_ids = set((await db.scalars(select(LicenseMaintenanceLink.parent_license_id).where(
        LicenseMaintenanceLink.maintenance_license_id == successor.id,
    ))).all())
    parents = (await db.scalars(select(License).where(License.id.in_(parent_ids)))).all()
    snapshots = []
    for parent in parents:
        values = {}
        for field in _MAINTENANCE_MIRROR_FIELDS:
            value = getattr(parent, field)
            values[field] = value.isoformat() if isinstance(value, date) else getattr(value, "value", value)
        snapshots.append({"id": parent.id, "added": parent.id not in existing_ids, "values": values})
    predecessor.existing_successor_maintenance_state = {
        "history_before": list((await db.scalars(select(LicenseCoverageHistory.id).where(
            LicenseCoverageHistory.parent_license_id.in_(parent_ids),
        ))).all()),
        "parents": snapshots, "primary": successor.parent_license_id,
        "legacy": successor.is_legacy_unlinked_maintenance,
    }


async def _finish_existing_maintenance_snapshot(db: AsyncSession, predecessor: License) -> None:
    snapshot = predecessor.existing_successor_maintenance_state
    if not snapshot:
        return
    await db.flush()
    parent_ids = [entry["id"] for entry in snapshot["parents"]]
    history_ids = set((await db.scalars(select(LicenseCoverageHistory.id).where(
        LicenseCoverageHistory.parent_license_id.in_(parent_ids),
    ))).all())
    snapshot = dict(snapshot)
    snapshot["added_history_ids"] = sorted(history_ids - set(snapshot.pop("history_before")))
    predecessor.existing_successor_maintenance_state = snapshot


async def _restore_existing_maintenance_link(db: AsyncSession, predecessor: License, successor: License) -> None:
    snapshot = predecessor.existing_successor_maintenance_state
    if not snapshot:
        return
    for entry in snapshot["parents"]:
        parent = await db.get(License, entry["id"])
        previous_active_id = entry["values"]["active_maintenance_id"]
        if parent is None or parent.active_maintenance_id not in {successor.id, previous_active_id}:
            raise HTTPException(status_code=409, detail="Maintenance coverage changed after linking; review parent relationships before unlinking")
        successor_was_active = parent.active_maintenance_id == successor.id
        if successor_was_active and previous_active_id is not None:
            previous_active = await db.get(License, previous_active_id)
            if previous_active is None or previous_active.is_retired:
                raise HTTPException(status_code=409, detail="Previous maintenance is no longer available for restoring coverage")
        if entry["added"]:
            await db.execute(delete(LicenseMaintenanceLink).where(
                LicenseMaintenanceLink.maintenance_license_id == successor.id,
                LicenseMaintenanceLink.parent_license_id == parent.id,
            ))
        if successor_was_active:
            for field, value in entry["values"].items():
                if field in {"maintenance_start_date", "maintenance_end_date"} and value is not None:
                    value = date.fromisoformat(value)
                setattr(parent, field, value)
        else:
            await recompute_active_maintenance(db, parent)
    await db.execute(delete(LicenseCoverageHistory).where(
        LicenseCoverageHistory.id.in_(snapshot.get("added_history_ids", [])),
    ))
    successor.parent_license_id = snapshot["primary"]
    successor.is_legacy_unlinked_maintenance = snapshot["legacy"]
    predecessor.existing_successor_maintenance_state = None


async def _activate_maintenance_successor_for_all_parents(
    db: AsyncSession,
    predecessor: License,
    successor: License,
) -> None:
    if predecessor.license_type != LicenseType.maintenance:
        return
    link_result = await db.execute(
        select(LicenseMaintenanceLink.parent_license_id).where(
            LicenseMaintenanceLink.maintenance_license_id == predecessor.id
        )
    )
    linked_parent_ids = set(link_result.scalars().all())
    parent_ids = []
    if predecessor.parent_license_id is not None:
        parent_ids.append(predecessor.parent_license_id)
    parent_ids.extend(sorted(linked_parent_ids - set(parent_ids)))
    if not parent_ids:
        return
    parent_result = await db.execute(select(License).where(License.id.in_(parent_ids)))
    parents_by_id = {parent.id: parent for parent in parent_result.scalars().all()}
    for parent_id in parent_ids:
        parent = parents_by_id.get(parent_id)
        if parent is not None:
            # A future-dated successor is linked now and handed over on its start date.
            await link_or_activate_maintenance(db, successor, parent)


def _assert_existing_successor_candidate(
    predecessor: License,
    successor: License,
    *,
    action_days: int,
    notification_days: int,
) -> None:
    assert_can_initiate_renewal(
        predecessor,
        action_days=action_days,
        require_budget_owner=False,
    )
    if (
        predecessor.is_retired
        or getattr(predecessor, "retirement_scheduled", False)
        or predecessor.lifecycle_status in {"renewed", "legacy", "pending_renewal"}
    ):
        raise HTTPException(status_code=409, detail="This license is not eligible to link an existing successor")
    if predecessor.end_date is None or not is_renewable_license(predecessor):
        raise HTTPException(status_code=400, detail="This license type is not eligible for renewal")
    assert_predecessor_has_no_successor(predecessor)

    if successor.id == predecessor.id:
        raise HTTPException(status_code=400, detail="A license cannot be its own successor")
    if (
        successor.is_retired
        or getattr(successor, "retirement_scheduled", False)
        or successor.lifecycle_status is not None
    ):
        raise HTTPException(status_code=409, detail="The selected successor is not an active or upcoming license")
    if successor.renewed_from_id is not None or successor.predecessor_id is not None or successor.coterm_from_ids:
        raise HTTPException(status_code=409, detail="The selected license already has a predecessor")
    if successor.renewed_to_id is not None:
        raise HTTPException(status_code=409, detail="The selected license is already part of another renewal chain")
    successor_status = compute_expiration_status(successor, date.today(), notification_days)
    if successor_status not in {"active", "upcoming"}:
        raise HTTPException(status_code=400, detail="The selected successor must be active or upcoming")

    if predecessor.license_type == LicenseType.maintenance and successor.license_type != LicenseType.maintenance:
        raise HTTPException(status_code=400, detail="A maintenance successor must also be a maintenance license")
    publisher = normalize_entitlement_identity(predecessor.publisher_name)
    if not publisher or publisher != normalize_entitlement_identity(successor.publisher_name):
        raise HTTPException(status_code=400, detail="The successor must have the same publisher")
    if not is_renewable_license(successor):
        raise HTTPException(status_code=400, detail="The selected successor type is not eligible for renewal")
    if predecessor.end_date is None or successor.end_date is None or successor.end_date <= predecessor.end_date:
        raise HTTPException(status_code=400, detail="The successor must extend coverage beyond the predecessor end date")
    if predecessor.start_date is not None and (
        successor.start_date is None or successor.start_date <= predecessor.start_date
    ):
        raise HTTPException(status_code=400, detail="The successor must start after the predecessor start date")


async def link_existing_successor(
    *,
    db: AsyncSession,
    predecessor_id: int,
    successor_id: int,
    actor: User,
    ip_address: str | None,
    action_days: int,
    notification_days: int,
) -> ExistingSuccessorLinkResult:
    """Adopt an existing purchased License row as a standard renewal successor."""
    result = await db.execute(
        select(License)
        .where(License.id.in_([predecessor_id, successor_id]))
        .order_by(License.id)
        .with_for_update(of=License)
    )
    licenses = {license_obj.id: license_obj for license_obj in result.scalars().all()}
    predecessor = licenses.get(predecessor_id)
    successor = licenses.get(successor_id)
    if predecessor is None:
        raise HTTPException(status_code=404, detail="Predecessor license not found")
    if successor is None:
        raise HTTPException(status_code=404, detail="Successor license not found")

    _assert_existing_successor_candidate(
        predecessor,
        successor,
        action_days=action_days,
        notification_days=notification_days,
    )
    await _reserve_existing_successor_link(db, predecessor, successor)

    former_ref = successor.license_ref
    chain_ref = predecessor.license_ref or await generate_license_ref(db)
    aliases = list(successor.license_ref_aliases or [])
    if former_ref and former_ref != chain_ref and former_ref not in aliases:
        aliases.append(former_ref)

    mark_predecessor_renewed(predecessor, successor.id)
    predecessor.existing_successor_linked_at = datetime.now(timezone.utc)
    predecessor.existing_successor_linked_by_email = actor.email
    predecessor.existing_successor_original_ref = former_ref
    successor.renewed_from_id = predecessor.id
    successor.predecessor_id = predecessor.id
    successor.license_ref = chain_ref
    successor.license_ref_aliases = aliases
    await _snapshot_existing_maintenance_link(db, predecessor, successor)
    await _activate_maintenance_successor_for_all_parents(db, predecessor, successor)
    await _finish_existing_maintenance_snapshot(db, predecessor)

    detail = format_audit_detail(
        "existing_successor_link",
        {
            "predecessorLicenseId": str(predecessor.id),
            "successorLicenseId": str(successor.id),
            "poNumber": predecessor.po_number,
            "chainLicenseRef": chain_ref,
            "formerSuccessorLicenseRef": former_ref,
            "successorStartDate": successor.start_date.isoformat() if successor.start_date else None,
            "successorEndDate": successor.end_date.isoformat() if successor.end_date else None,
            "actorEmail": actor.email,
        },
    )
    await log_event(
        db,
        "license.existing_successor_linked",
        actor=actor,
        ip_address=ip_address,
        target_type="license",
        target_id=str(predecessor.id),
        target_label=predecessor.software_description,
        detail=detail,
    )
    return ExistingSuccessorLinkResult(predecessor, successor, former_ref)


async def unlink_existing_successor(
    *,
    db: AsyncSession,
    predecessor_id: int,
    actor: User,
    ip_address: str | None,
) -> ExistingSuccessorLinkResult:
    """Undo an existing-purchase link without touching ordinary renewal chains."""
    predecessor_result = await db.execute(
        select(License).where(License.id == predecessor_id).with_for_update(of=License)
    )
    predecessor = predecessor_result.scalar_one_or_none()
    if predecessor is None:
        raise HTTPException(status_code=404, detail="Predecessor license not found")
    if predecessor.existing_successor_linked_at is None or predecessor.renewed_to_id is None:
        raise HTTPException(status_code=409, detail="This license has no linked existing successor")

    successor_result = await db.execute(
        select(License).where(License.id == predecessor.renewed_to_id).with_for_update(of=License)
    )
    successor = successor_result.scalar_one_or_none()
    if successor is None:
        raise HTTPException(status_code=409, detail="The linked successor no longer exists")
    if successor.renewed_to_id is not None:
        raise HTTPException(status_code=409, detail="Unlink the successor's later renewal before removing this link")
    if (
        predecessor.license_type == LicenseType.maintenance
        and not predecessor.existing_successor_maintenance_state
    ):
        raise HTTPException(
            status_code=409,
            detail=(
                "This historical maintenance link cannot be unlinked automatically because its "
                "previous coverage state was not recorded. Review and repair the parent "
                "relationships before unlinking."
            ),
        )

    await _restore_existing_maintenance_link(db, predecessor, successor)
    former_ref = predecessor.existing_successor_original_ref
    aliases = list(successor.license_ref_aliases or [])
    if former_ref:
        successor.license_ref = former_ref
        aliases = [alias for alias in aliases if alias != former_ref]
    successor.license_ref_aliases = aliases
    successor.renewed_from_id = None
    successor.predecessor_id = None

    predecessor.lifecycle_status = None
    predecessor.renewed_to_id = None
    predecessor.existing_successor_linked_at = None
    predecessor.existing_successor_linked_by_email = None
    predecessor.existing_successor_original_ref = None

    detail = format_audit_detail(
        "existing_successor_unlink",
        {
            "predecessorLicenseId": str(predecessor.id),
            "successorLicenseId": str(successor.id),
            "restoredSuccessorLicenseRef": former_ref,
            "actorEmail": actor.email,
        },
    )
    await log_event(
        db,
        "license.existing_successor_unlinked",
        actor=actor,
        ip_address=ip_address,
        target_type="license",
        target_id=str(predecessor.id),
        target_label=predecessor.software_description,
        detail=detail,
    )
    return ExistingSuccessorLinkResult(predecessor, successor, former_ref)


async def initiate_renewal(
    *,
    db: AsyncSession,
    license_id: int,
    actor: User,
    ip_address: str | None,
    action_days: int,
) -> InitiateRenewalResult:
    """
    Begin the renewal procurement workflow for a license.

    Mutates the loaded license and creates a sourcing item. Caller commits.
    """
    result = await db.execute(select(License).where(License.id == license_id))
    license_obj = result.scalar_one_or_none()
    if license_obj is None:
        raise HTTPException(status_code=404, detail="License not found")
    assert_can_initiate_renewal(license_obj, action_days=action_days)

    await _reserve_renewal_transition(db, license_obj)

    sourcing_item = build_renewal_sourcing_item(license_obj, created_by=actor.id)
    sourcing_item.publisher_id = license_obj.publisher_id
    sourcing_item.supplier_id = license_obj.supplier_id
    db.add(sourcing_item)
    await db.flush()
    await snapshot_renewal_values(db, license_obj.id, sourcing_item.id)
    await ensure_sourcing_request_for_item(db, sourcing_item, created_by=actor.id)

    await log_event(
        db,
        "license.renewal_initiated",
        actor=actor,
        ip_address=ip_address,
        target_type="license",
        target_id=str(license_id),
        target_label=license_obj.software_description,
        detail=f"sourcing item {sourcing_item.id} created",
    )

    return InitiateRenewalResult(license=license_obj, sourcing_item=sourcing_item)


def _common_or_none(values: list[str | None]) -> str | None:
    cleaned = [(value or "").strip() for value in values]
    if not cleaned or any(not value for value in cleaned):
        return None
    first = cleaned[0]
    return first if all(value.casefold() == first.casefold() for value in cleaned[1:]) else None


async def initiate_renewal_bundle(
    *,
    db: AsyncSession,
    license_ids: list[int],
    actor: User,
    ip_address: str | None,
    action_days: int,
) -> InitiateRenewalBundleResult:
    """
    Begin one procurement renewal request containing multiple license lines.

    Bundle renewal is intentionally narrower than coterm merge: licenses must
    share the same PO number and end date, but each product stays a distinct
    sourcing line inside one request.
    """
    ordered_ids = list(dict.fromkeys(license_ids))
    if len(ordered_ids) < 2:
        raise HTTPException(status_code=400, detail="At least two license IDs are required for a renewal bundle")

    result = await db.execute(select(License).where(License.id.in_(ordered_ids)).with_for_update(of=License))
    by_id = {license_obj.id: license_obj for license_obj in result.scalars().all()}
    missing = [license_id for license_id in ordered_ids if license_id not in by_id]
    if missing:
        raise HTTPException(status_code=404, detail=f"License(s) not found: {missing}")

    licenses = [by_id[license_id] for license_id in ordered_ids]
    po_numbers = {(license_obj.po_number or "").strip() for license_obj in licenses}
    if len(po_numbers) != 1 or not next(iter(po_numbers)):
        raise HTTPException(status_code=400, detail="Renewal bundle licenses must share the same PO number")
    end_dates = {license_obj.end_date for license_obj in licenses}
    if len(end_dates) != 1:
        raise HTTPException(status_code=400, detail="Renewal bundle licenses must share the same end date")

    for license_obj in licenses:
        assert_can_initiate_renewal(license_obj, action_days=action_days)
    # Reserve in stable order before creating procurement records. If any row
    # loses a concurrent race, the caller rolls back every earlier reservation.
    for license_obj in sorted(licenses, key=lambda item: item.id):
        await _reserve_renewal_transition(db, license_obj)

    supplier_ids = [license_obj.supplier_id for license_obj in licenses]
    target_supplier_id = None
    target_supplier = None
    target_contact = None
    if supplier_ids and all(supplier_id is not None for supplier_id in supplier_ids) and len(set(supplier_ids)) == 1:
        supplier_record = await db.get(Organization, supplier_ids[0])
        if supplier_record is not None:
            supplier_record = await resolve_organization(
                db,
                supplier_record.name,
                role="supplier",
                create_if_missing=False,
            )
            target_supplier = supplier_record.name
            target_supplier_id = supplier_record.id
            target_contact = _common_or_none([license_obj.contact_email for license_obj in licenses])
    request = SourcingRequest(
        supplier=target_supplier,
        supplier_id=target_supplier_id,
        contact_email=target_contact,
        status=SourcingStatus.sourcing,
        created_by=actor.id,
    )
    db.add(request)
    await db.flush()

    sourcing_items: list[SourcingItem] = []
    for license_obj in licenses:
        sourcing_item = build_renewal_sourcing_item(license_obj, created_by=actor.id)
        sourcing_item.sourcing_request_id = request.id
        sourcing_item.supplier = target_supplier
        publisher_record = await db.get(Organization, license_obj.publisher_id) if license_obj.publisher_id else None
        publisher_record = await resolve_organization(
            db,
            publisher_record.name if publisher_record is not None else license_obj.publisher_name,
            role="publisher",
            create_if_missing=publisher_record is None,
        )
        sourcing_item.publisher_name = publisher_record.name
        sourcing_item.publisher_id = publisher_record.id
        sourcing_item.supplier_id = request.supplier_id
        sourcing_item.contact_email = target_contact
        db.add(sourcing_item)
        sourcing_items.append(sourcing_item)
    await db.flush()

    for license_obj, sourcing_item in zip(licenses, sourcing_items):
        await snapshot_renewal_values(db, license_obj.id, sourcing_item.id)

    for license_obj, sourcing_item in zip(licenses, sourcing_items):
        await log_event(
            db,
            "license.renewal_initiated",
            actor=actor,
            ip_address=ip_address,
            target_type="license",
            target_id=str(license_obj.id),
            target_label=license_obj.software_description,
            detail=f"sourcing request {request.id}, item {sourcing_item.id} created",
        )

    return InitiateRenewalBundleResult(licenses=licenses, sourcing_request=request, sourcing_items=sourcing_items)


async def cancel_renewal(
    *,
    db: AsyncSession,
    license_id: int,
    actor: User,
) -> CancelRenewalResult:
    """
    Cancel a pending renewal and clean up a sourcing-only renewal item.

    If the sourcing item is already linked to a pending order, the pending
    order is not removed; the caller can surface po_warning to the UI.
    Caller commits.
    """
    result = await db.execute(select(License).where(License.id == license_id))
    license_obj = result.scalar_one_or_none()
    if license_obj is None:
        raise HTTPException(status_code=404, detail="License not found")
    assert_can_cancel_renewal(license_obj)

    # Narrow in SQL, then match the predecessor list in Python: searching
    # inside a JSON list is written differently on every database.
    may_reference_license = or_(
        SourcingItem.renewal_for_license_id == license_id,
        SourcingItem.coterm_predecessor_ids.is_not(None),
    )
    sourcing_result = await db.execute(
        select(SourcingItem)
        .where(SourcingItem.status == SourcingStatus.sourcing, may_reference_license)
        .options(selectinload(SourcingItem.sourcing_request))
    )
    sourcing_only_items = [
        item for item in sourcing_result.scalars().all() if license_id in sourcing_item_predecessor_ids(item)
    ]
    for item in sourcing_only_items:
        predecessor_ids = sourcing_item_predecessor_ids(item)
        if len(predecessor_ids) > 1:
            raise HTTPException(
                status_code=409,
                detail=(
                    "This renewal is represented by a coterm sourcing line covering "
                    f"predecessors {predecessor_ids}; cancel the grouped renewal instead."
                ),
            )
        if item.sourcing_request_id is None:
            await ensure_sourcing_request_for_item(db, item, created_by=actor.id)
        item.status = SourcingStatus.cancelled
    affected_request_ids = sorted(
        {
            item.sourcing_request_id
            for item in sourcing_only_items
            if item.sourcing_request_id is not None
        }
    )

    for request_id in affected_request_ids:
        request_result = await db.execute(select(SourcingRequest).where(SourcingRequest.id == request_id))
        request = request_result.scalar_one_or_none()
        if request is not None:
            await refresh_sourcing_request_status(db, request)
        await clear_pending_renewal_if_no_open_sourcing(db, license_id)

    po_result = await db.execute(
        select(SourcingItem).where(SourcingItem.status == SourcingStatus.converted, may_reference_license)
    )
    po_warning = any(license_id in sourcing_item_predecessor_ids(item) for item in po_result.scalars().all())

    if license_obj.lifecycle_status == "pending_renewal":
        clear_pending_renewal(license_obj)

    return CancelRenewalResult(license=license_obj, po_warning=po_warning)


async def create_renewal_successor_from_sourcing_item(
    *,
    db: AsyncSession,
    sourcing_item: SourcingItem,
    license_data: dict,
    created_by: int | None,
    missing_license_detail: str,
    validate_maintenance_parent: bool = False,
    validation_detail_prefix: str = "",
) -> RenewalConversionResult:
    """
    Create a successor license and mark predecessor license rows as renewed.

    Handles standard and coterm renewal sourcing items. Caller commits.
    """
    if sourcing_item.renewal_for_license_id is None:
        raise ValueError("sourcing_item must reference a renewal predecessor")

    # The sourcing form is only a snapshot.  Re-read the predecessor at the
    # conversion boundary so a legacy maintenance record linked after
    # sourcing began inherits its current parent state.
    old_result = await db.execute(
        select(License)
        .where(License.id == sourcing_item.renewal_for_license_id)
        .with_for_update(of=License)
    )
    old_lic = old_result.scalar_one_or_none()
    if old_lic is None:
        raise HTTPException(status_code=404, detail=missing_license_detail)

    # This is an internal derived field, never a sourcing or conversion input.
    license_data.pop("is_legacy_unlinked_maintenance", None)
    if old_lic.license_type == LicenseType.maintenance:
        license_data = {
            **license_data,
            "license_type": old_lic.license_type,
            "license_metric": old_lic.license_metric,
            "metric_description": old_lic.metric_description,
            "parent_license_id": old_lic.parent_license_id,
            "is_legacy_unlinked_maintenance": (
                old_lic.is_legacy_unlinked_maintenance and old_lic.parent_license_id is None
            ),
        }
    successor_type = license_data.get("license_type", old_lic.license_type)
    try:
        successor_type = LicenseType(successor_type)
    except (TypeError, ValueError) as exc:
        raise HTTPException(
            status_code=400,
            detail=f"{validation_detail_prefix}Invalid license type for renewal: {exc}",
        ) from exc
    successor_coverage = license_data.get("maintenance_coverage") or default_maintenance_coverage(
        successor_type
    )
    try:
        successor_coverage = MaintenanceCoverage(successor_coverage)
        assert_coverage_allowed_for_type(successor_type, successor_coverage)
    except (TypeError, ValueError) as exc:
        raise HTTPException(
            status_code=400,
            detail=f"{validation_detail_prefix}{exc}",
        ) from exc
    license_data = {
        **license_data,
        "license_type": successor_type,
        "maintenance_coverage": successor_coverage,
    }
    try:
        validate_term_date_order(license_data.get("start_date"), license_data.get("end_date"))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"{validation_detail_prefix}{exc}") from exc
    await resolve_license_reference_fields(db, license_data)
    license_data["contract_id"] = await resolve_contract_id_for_number(db, license_data.get("contract_number"))

    if (
        validate_maintenance_parent
        and old_lic.license_type == LicenseType.maintenance
        and not (
            old_lic.is_legacy_unlinked_maintenance
            and old_lic.parent_license_id is None
        )
    ):
        try:
            await validate_parent_license(db, old_lic.parent_license_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=f"{validation_detail_prefix}{exc}")

    if sourcing_item.coterm_predecessor_ids:
        return await _create_coterm_renewal_successor(
            db=db,
            sourcing_item=sourcing_item,
            license_data=license_data,
            created_by=created_by,
            primary_predecessor=old_lic,
        )

    return await _create_single_renewal_successor(
        db=db,
        old_license=old_lic,
        license_data=license_data,
        created_by=created_by,
    )


async def _create_coterm_renewal_successor(
    *,
    db: AsyncSession,
    sourcing_item: SourcingItem,
    license_data: dict,
    created_by: int | None,
    primary_predecessor: License,
) -> RenewalConversionResult:
    if "invoice_numbers" not in license_data:
        invoice_number = license_data.get("invoice_number") or ""
        license_data["invoice_numbers"] = [invoice_number] if invoice_number else []
    await inherit_po_total_override(db, license_data)

    predecessor_ids = list(sourcing_item.coterm_predecessor_ids or [])
    all_pred_result = await db.execute(select(License).where(License.id.in_(predecessor_ids)))
    all_preds = {lic.id: lic for lic in all_pred_result.scalars().all()}
    missing_predecessors = [pred_id for pred_id in predecessor_ids if pred_id not in all_preds]
    if missing_predecessors:
        raise HTTPException(status_code=404, detail=f"Renewal predecessor(s) not found: {missing_predecessors}")
    for pred in all_preds.values():
        assert_predecessor_has_no_successor(pred)
    assert_successor_term(
        list(all_preds.values()),
        license_data.get("start_date"),
        license_data.get("end_date"),
    )

    new_lic = License(
        **license_data,
        created_by=created_by,
        renewed_from_id=predecessor_ids[0],
        predecessor_id=predecessor_ids[0],
        coterm_from_ids=predecessor_ids,
    )
    db.add(new_lic)
    await db.flush()
    await sync_license_line(db, new_lic)

    primary_pred = all_preds.get(predecessor_ids[0])
    new_lic.license_ref = (
        primary_pred.license_ref if primary_pred and primary_pred.license_ref else await generate_license_ref(db)
    )

    marked_predecessor_ids: list[int] = []
    for pred_id in predecessor_ids:
        pred = all_preds.get(pred_id)
        if pred is not None:
            mark_predecessor_renewed(pred, new_lic.id)
            marked_predecessor_ids.append(pred.id)

    for pred_id in predecessor_ids:
        pred = all_preds.get(pred_id)
        if pred is not None:
            await _activate_maintenance_successor_for_all_parents(db, pred, new_lic)

    return RenewalConversionResult(
        successor=new_lic,
        primary_predecessor=primary_predecessor,
        predecessor_ids=marked_predecessor_ids,
    )


async def _create_single_renewal_successor(
    *,
    db: AsyncSession,
    old_license: License,
    license_data: dict,
    created_by: int | None,
) -> RenewalConversionResult:
    assert_predecessor_has_no_successor(old_license)
    assert_successor_term(
        [old_license],
        license_data.get("start_date"),
        license_data.get("end_date"),
    )
    if "invoice_numbers" not in license_data:
        invoice_number = license_data.get("invoice_number") or ""
        license_data["invoice_numbers"] = [invoice_number] if invoice_number else []
    await inherit_po_total_override(db, license_data)

    new_lic = License(
        **license_data,
        created_by=created_by,
        renewed_from_id=old_license.id,
        predecessor_id=old_license.id,
    )
    db.add(new_lic)
    await db.flush()
    await sync_license_line(db, new_lic)
    new_lic.license_ref = old_license.license_ref or await generate_license_ref(db)

    mark_predecessor_renewed(old_license, new_lic.id)

    await _activate_maintenance_successor_for_all_parents(db, old_license, new_lic)

    return RenewalConversionResult(
        successor=new_lic,
        primary_predecessor=old_license,
        predecessor_ids=[old_license.id],
    )
