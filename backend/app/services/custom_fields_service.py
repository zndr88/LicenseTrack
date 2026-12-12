"""
Service layer for custom field definitions and per-license values.
"""

from __future__ import annotations

import re
from app.services.import_.skipped_values import NOT_A_DATE, NOT_A_NUMBER, NOT_RECOGNISED, UNKNOWN_CUSTOM_FIELD, skipped_value
from dataclasses import dataclass
from datetime import date

from fastapi import HTTPException, status
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.custom_fields import (
    CustomFieldDefinition,
    CustomFieldRenewalBehavior,
    CustomFieldValue,
    SourcingItemCustomFieldValue,
)
from app.models.sourcing import SourcingItem
from app.models.license import License
from app.schemas.custom_fields import CustomFieldDefinitionCreate, CustomFieldDefinitionUpdate, CustomFieldValuesUpsert
from app.services.import_.date_parser import parse_import_date
from app.services.money import MoneyParseError, parse_localized_money, parse_money


@dataclass(frozen=True)
class CustomFieldValueChange:
    field_key: str
    field_name: str
    before_text: str | None
    before_currency: str | None
    after_text: str | None
    after_currency: str | None


def generate_field_key(name: str) -> str:
    """
    Convert display name to a URL/storage-safe slug.
    Lowercase, replace spaces and special chars with underscores,
    collapse multiple underscores, strip leading/trailing underscores.
    """
    key = name.lower()
    key = re.sub(r"[^a-z0-9]+", "_", key)
    key = re.sub(r"_+", "_", key)
    key = key.strip("_")
    return f"cf_{key}"


async def get_all_definitions(db: AsyncSession) -> list[CustomFieldDefinition]:
    """Return all definitions ordered by display_order ASC, then id ASC."""
    result = await db.execute(
        select(CustomFieldDefinition).order_by(
            CustomFieldDefinition.display_order.asc(),
            CustomFieldDefinition.id.asc(),
        )
    )
    return list(result.scalars().all())


async def get_definition_by_id(db: AsyncSession, def_id: int) -> CustomFieldDefinition | None:
    result = await db.execute(select(CustomFieldDefinition).where(CustomFieldDefinition.id == def_id))
    return result.scalar_one_or_none()


async def reorder_definitions(db: AsyncSession, definition_ids: list[int]) -> list[CustomFieldDefinition]:
    """Apply the complete custom-field order as one transaction-owned update."""
    if len(definition_ids) != len(set(definition_ids)):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="definition_ids must be unique")
    result = await db.execute(select(CustomFieldDefinition).order_by(CustomFieldDefinition.id))
    definitions = list(result.scalars().all())
    existing_ids = {definition.id for definition in definitions}
    requested_ids = set(definition_ids)
    if requested_ids != existing_ids:
        missing = sorted(existing_ids - requested_ids)
        unknown = sorted(requested_ids - existing_ids)
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"definition_ids must contain every definition exactly once; missing={missing}, unknown={unknown}",
        )
    definitions_by_id = {definition.id: definition for definition in definitions}
    for display_order, definition_id in enumerate(definition_ids):
        definitions_by_id[definition_id].display_order = display_order
    await db.flush()
    return [definitions_by_id[definition_id] for definition_id in definition_ids]


async def create_definition(db: AsyncSession, data: CustomFieldDefinitionCreate) -> CustomFieldDefinition:
    """
    Generate field_key from name. Check uniqueness of both name and field_key
    before inserting - raise HTTPException 409 on conflict.
    """
    field_key = generate_field_key(data.name)

    # Check name uniqueness
    existing_name = await db.scalar(
        select(CustomFieldDefinition).where(func.lower(CustomFieldDefinition.name) == func.lower(data.name))
    )
    if existing_name is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"A custom field with name '{data.name}' already exists.",
        )

    # Check field_key uniqueness
    existing_key = await db.scalar(select(CustomFieldDefinition).where(CustomFieldDefinition.field_key == field_key))
    if existing_key is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"A custom field with key '{field_key}' already exists.",
        )

    definition = CustomFieldDefinition(
        name=data.name,
        field_key=field_key,
        field_type=data.field_type,
        display_order=data.display_order,
        renewal_behavior=data.renewal_behavior.value,
        show_on_sourcing_forms=data.show_on_sourcing_forms,
    )
    db.add(definition)
    await db.flush()
    await db.refresh(definition)
    return definition


def _normalise_boolean_value(value: object) -> str | None:
    """Keep boolean custom fields tri-state: true, false, or unset."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if value is None or value == "":
        return None

    normalized = str(value).strip().lower()
    if normalized in {"true", "t", "yes", "y", "1"}:
        return "true"
    if normalized in {"false", "f", "no", "n", "0"}:
        return "false"

    raise HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        detail="Boolean custom field values must be true/false, yes/no, 1/0, or null.",
    )


def _normalise_date_value(value: object, date_format: str | None = None) -> str | None:
    if value is None or value == "":
        return None
    raw = str(value).strip()
    if date_format is not None:
        parsed, is_perpetual, error, _warning = parse_import_date(raw, date_format)
        if parsed is not None:
            return parsed.isoformat()
        if not is_perpetual and not error:
            return None
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=error or "Date custom field values must use a real calendar date.",
        )
    try:
        return date.fromisoformat(raw).isoformat()
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Date custom field values must use YYYY-MM-DD.",
        )


def _normalise_currency_value(
    value: object,
    number_format_locale: str | None = None,
) -> str | None:
    if value is None or value == "":
        return None
    raw = str(value).strip()
    if number_format_locale is not None:
        try:
            return parse_localized_money(raw, number_format_locale)
        except MoneyParseError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=str(exc),
            ) from exc
    try:
        parse_money(raw)
    except MoneyParseError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=str(exc),
        ) from exc
    return raw


def normalize_custom_field_value(
    definition: CustomFieldDefinition,
    value_text: str | bool | None = None,
    value_currency: str | None = None,
    number_format_locale: str | None = None,
    date_format: str | None = None,
) -> tuple[str | None, str | None]:
    """Normalize a custom field value according to its definition."""
    if definition.field_type == "boolean":
        return _normalise_boolean_value(value_text), None
    if definition.field_type == "date":
        return _normalise_date_value(value_text, date_format), None
    if definition.field_type == "currency":
        return None, _normalise_currency_value(value_currency, number_format_locale)
    return value_text, value_currency


def build_custom_field_value(
    license_id: int,
    definition: CustomFieldDefinition,
    raw_value: str | None,
    number_format_locale: str | None = None,
    date_format: str | None = None,
) -> CustomFieldValue:
    """Build a CustomFieldValue row using the shared normalization path."""
    value_text = None if definition.field_type == "currency" else raw_value
    value_currency = raw_value if definition.field_type == "currency" else None
    normalized_text, normalized_currency = normalize_custom_field_value(
        definition,
        value_text=value_text,
        value_currency=value_currency,
        number_format_locale=number_format_locale,
        date_format=date_format,
    )
    return CustomFieldValue(
        license_id=license_id,
        custom_field_def_id=definition.id,
        value_text=normalized_text,
        value_currency=normalized_currency,
    )


def _set_or_add_custom_field_value(
    db: AsyncSession,
    existing_by_definition_id: dict[int, CustomFieldValue],
    *,
    license_id: int,
    definition: CustomFieldDefinition,
    value_text: str | None,
    value_currency: str | None,
) -> tuple[str | None, str | None]:
    existing = existing_by_definition_id.get(definition.id)
    if existing is not None:
        before = (existing.value_text, existing.value_currency)
        existing.value_text = value_text
        existing.value_currency = value_currency
        return before
    db.add(
        CustomFieldValue(
            license_id=license_id,
            custom_field_def_id=definition.id,
            value_text=value_text,
            value_currency=value_currency,
        )
    )
    return None, None


async def upsert_imported_values_for_license(
    db: AsyncSession,
    license_id: int,
    values_by_field_key: dict[str, str],
    number_format_locale: str | None = None,
    date_format: str | None = None,
) -> list[str]:
    """
    Add/update imported custom field values without committing.

    Returns any unknown field keys so callers can preserve existing logging and
    import response behavior.
    """
    if not values_by_field_key:
        return []

    result = await db.execute(
        select(CustomFieldDefinition).where(CustomFieldDefinition.field_key.in_(values_by_field_key.keys()))
    )
    definitions_by_key = {definition.field_key: definition for definition in result.scalars().all()}
    definition_ids = [definition.id for definition in definitions_by_key.values()]
    existing_result = await db.execute(
        select(CustomFieldValue).where(
            CustomFieldValue.license_id == license_id,
            CustomFieldValue.custom_field_def_id.in_(definition_ids),
        )
    )
    existing_by_definition_id = {
        value.custom_field_def_id: value for value in existing_result.scalars().all()
    }

    missing_keys: list[str] = []
    for field_key, raw_value in values_by_field_key.items():
        definition = definitions_by_key.get(field_key)
        if definition is None:
            missing_keys.append(field_key)
            continue

        value_text, value_currency = normalize_custom_field_value(
            definition,
            value_text=None if definition.field_type == "currency" else raw_value,
            value_currency=raw_value if definition.field_type == "currency" else None,
            number_format_locale=number_format_locale,
            date_format=date_format,
        )
        _set_or_add_custom_field_value(
            db,
            existing_by_definition_id,
            license_id=license_id,
            definition=definition,
            value_text=value_text,
            value_currency=value_currency,
        )

    return missing_keys


_CUSTOM_FIELD_SKIP_REASONS = {"date": NOT_A_DATE, "number": NOT_A_NUMBER, "currency": NOT_A_NUMBER}


async def validate_imported_custom_rows(
    db: AsyncSession,
    rows: list[object],
    custom_rows: list[dict[str, str]],
    number_format_locale: str | None = None,
    date_format: str | None = None,
) -> None:
    """Leave out unknown or invalid mapped custom field values and record them on the row.

    A bad value no longer blocks its row: it is removed from custom_data, so the
    import writes nothing for it, and the row's notes will say what was skipped.
    """
    field_keys = {
        field_key
        for custom_data in custom_rows
        for field_key, raw_value in custom_data.items()
        if raw_value not in (None, "")
    }
    if not field_keys:
        return

    result = await db.execute(select(CustomFieldDefinition).where(CustomFieldDefinition.field_key.in_(field_keys)))
    definitions_by_key = {definition.field_key: definition for definition in result.scalars().all()}

    for row, custom_data in zip(rows, custom_rows):
        for field_key, raw_value in list(custom_data.items()):
            if raw_value in (None, ""):
                continue
            definition = definitions_by_key.get(field_key)
            if definition is None:
                row.skipped_values.append(skipped_value(field_key, raw_value, UNKNOWN_CUSTOM_FIELD))
                del custom_data[field_key]
                continue
            try:
                normalize_custom_field_value(
                    definition,
                    value_text=None if definition.field_type == "currency" else raw_value,
                    value_currency=raw_value if definition.field_type == "currency" else None,
                    number_format_locale=number_format_locale,
                    date_format=date_format,
                )
            except HTTPException:
                reason = _CUSTOM_FIELD_SKIP_REASONS.get(definition.field_type, NOT_RECOGNISED)
                row.skipped_values.append(skipped_value(definition.name, raw_value, reason))
                del custom_data[field_key]


async def update_definition(db: AsyncSession, def_id: int, data: CustomFieldDefinitionUpdate) -> CustomFieldDefinition:
    """
    Only name and display_order are mutable. If name changes, do NOT regenerate
    field_key - it is immutable after creation.
    Raise HTTPException 404 if not found, 409 if new name conflicts.
    """
    definition = await get_definition_by_id(db, def_id)
    if definition is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Custom field definition {def_id} not found.",
        )

    if data.name is not None and data.name != definition.name:
        existing = await db.scalar(
            select(CustomFieldDefinition).where(
                func.lower(CustomFieldDefinition.name) == func.lower(data.name),
                CustomFieldDefinition.id != def_id,
            )
        )
        if existing is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"A custom field with name '{data.name}' already exists.",
            )
        definition.name = data.name

    if data.display_order is not None:
        definition.display_order = data.display_order

    if "section" in data.model_fields_set:
        definition.section = data.section
    if data.renewal_behavior is not None:
        definition.renewal_behavior = data.renewal_behavior.value
    if data.show_on_sourcing_forms is not None:
        definition.show_on_sourcing_forms = data.show_on_sourcing_forms

    await db.flush()
    await db.refresh(definition)
    return definition


async def delete_definition(db: AsyncSession, def_id: int) -> dict:
    """
    Returns {"deleted_id": def_id, "affected_licenses": N} where N is the count
    of license_custom_values rows that will be cascade-deleted.
    Raise HTTPException 404 if not found.
    """
    definition = await get_definition_by_id(db, def_id)
    if definition is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Custom field definition {def_id} not found.",
        )

    count_result = await db.scalar(select(func.count()).where(CustomFieldValue.custom_field_def_id == def_id))
    affected = count_result or 0

    await db.delete(definition)
    await db.flush()

    return {"deleted_id": def_id, "affected_licenses": affected}


async def get_all_values(
    db: AsyncSession,
    departments: list[int] | None = None,
) -> list[CustomFieldValue]:
    """Return all CustomFieldValue rows with definitions eagerly loaded."""
    query = select(CustomFieldValue).options(selectinload(CustomFieldValue.definition))
    if departments is not None:
        query = query.join(License, License.id == CustomFieldValue.license_id)
        if not departments:
            query = query.where(False)
        else:
            query = query.where(License.cost_centre_id.in_(departments))
    result = await db.execute(query)
    return list(result.scalars().all())


async def get_values_for_license(db: AsyncSession, license_id: int) -> list[CustomFieldValue]:
    """
    Return all CustomFieldValue rows for the given license_id,
    with definition eagerly loaded (selectinload).
    """
    result = await db.execute(
        select(CustomFieldValue)
        .where(CustomFieldValue.license_id == license_id)
        .options(selectinload(CustomFieldValue.definition))
    )
    return list(result.scalars().all())


async def upsert_values_for_license(
    db: AsyncSession, license_id: int, data: CustomFieldValuesUpsert
) -> tuple[list[CustomFieldValue], list[CustomFieldValueChange]]:
    """
    For each item in data.values:
    - If a row exists for (license_id, custom_field_def_id): update it.
    - If no row exists: insert it.
    Items not present in the payload are left untouched (partial update).
    Validate that each custom_field_def_id exists - raise 422 if any are unknown.
    Return updated rows with definitions loaded.
    """
    if not data.values:
        return await get_values_for_license(db, license_id), []

    # Validate all def IDs exist
    def_ids = [item.custom_field_def_id for item in data.values]
    existing_defs_result = await db.execute(select(CustomFieldDefinition).where(CustomFieldDefinition.id.in_(def_ids)))
    definitions_by_id = {definition.id: definition for definition in existing_defs_result.scalars().all()}
    found_ids = set(definitions_by_id)
    missing = [d for d in def_ids if d not in found_ids]
    if missing:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Unknown custom_field_def_id(s): {missing}",
        )

    existing_result = await db.execute(
        select(CustomFieldValue).where(
            CustomFieldValue.license_id == license_id,
            CustomFieldValue.custom_field_def_id.in_(def_ids),
        )
    )
    existing_by_definition_id = {
        value.custom_field_def_id: value for value in existing_result.scalars().all()
    }

    changes: list[CustomFieldValueChange] = []
    for item in data.values:
        definition = definitions_by_id[item.custom_field_def_id]
        value_text, value_currency = normalize_custom_field_value(
            definition,
            value_text=item.value_text,
            value_currency=item.value_currency,
        )

        before_text, before_currency = _set_or_add_custom_field_value(
            db,
            existing_by_definition_id,
            license_id=license_id,
            definition=definition,
            value_text=value_text,
            value_currency=value_currency,
        )

        if (before_text, before_currency) != (value_text, value_currency):
            changes.append(
                CustomFieldValueChange(
                    field_key=definition.field_key,
                    field_name=definition.name,
                    before_text=before_text,
                    before_currency=before_currency,
                    after_text=value_text,
                    after_currency=value_currency,
                )
            )

    return await get_values_for_license(db, license_id), changes


async def _validated_value_rows(
    db: AsyncSession,
    values: list[object],
) -> list[tuple[CustomFieldDefinition, str | None, str | None]]:
    """Validate and normalize embedded write values without committing."""
    if not values:
        return []

    def value_attribute(item: object, name: str):
        if isinstance(item, dict):
            return item.get(name)
        return getattr(item, name)

    definition_ids = [value_attribute(item, "custom_field_def_id") for item in values]
    if len(definition_ids) != len(set(definition_ids)):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Each custom field can appear only once in an embedded write.",
        )
    definitions = await db.scalars(
        select(CustomFieldDefinition).where(CustomFieldDefinition.id.in_(definition_ids))
    )
    definitions_by_id = {definition.id: definition for definition in definitions}
    missing = sorted(set(definition_ids) - set(definitions_by_id))
    if missing:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Unknown custom_field_def_id(s): {missing}",
        )
    return [
        (
            definitions_by_id[value_attribute(item, "custom_field_def_id")],
            *normalize_custom_field_value(
                definitions_by_id[value_attribute(item, "custom_field_def_id")],
                value_text=value_attribute(item, "value_text"),
                value_currency=value_attribute(item, "value_currency"),
            ),
        )
        for item in values
    ]


async def replace_values_for_sourcing_item(
    db: AsyncSession,
    sourcing_item_id: int,
    values: list[object],
    *,
    respect_sourcing_visibility: bool = False,
) -> None:
    """Replace procurement values, optionally preserving sourcing-hidden snapshots."""
    normalized = await _validated_value_rows(db, values)
    if respect_sourcing_visibility:
        normalized = [row for row in normalized if row[0].show_on_sourcing_forms]
    renewal_for_license_id = await db.scalar(
        select(SourcingItem.renewal_for_license_id).where(SourcingItem.id == sourcing_item_id)
    )
    if renewal_for_license_id is not None:
        normalized = [
            row for row in normalized
            if row[0].renewal_behavior != CustomFieldRenewalBehavior.hide.value
        ]
    delete_query = delete(SourcingItemCustomFieldValue).where(
        SourcingItemCustomFieldValue.sourcing_item_id == sourcing_item_id
    )
    if respect_sourcing_visibility:
        sourcing_visible_definition_ids = select(CustomFieldDefinition.id).where(
            CustomFieldDefinition.show_on_sourcing_forms.is_(True)
        )
        delete_query = delete_query.where(
            SourcingItemCustomFieldValue.custom_field_def_id.in_(sourcing_visible_definition_ids)
        )
    await db.execute(delete_query)
    for definition, value_text, value_currency in normalized:
        db.add(
            SourcingItemCustomFieldValue(
                sourcing_item_id=sourcing_item_id,
                custom_field_def_id=definition.id,
                value_text=value_text,
                value_currency=value_currency,
            )
        )


async def replace_values_for_license(
    db: AsyncSession,
    license_id: int,
    values: list[object],
    *,
    exclude_renewal_hidden: bool = False,
) -> None:
    """Replace embedded license values inside a larger atomic write."""
    normalized = await _validated_value_rows(db, values)
    if exclude_renewal_hidden:
        normalized = [
            row for row in normalized
            if row[0].renewal_behavior != CustomFieldRenewalBehavior.hide.value
        ]
    await db.execute(delete(CustomFieldValue).where(CustomFieldValue.license_id == license_id))
    for definition, value_text, value_currency in normalized:
        db.add(
            CustomFieldValue(
                license_id=license_id,
                custom_field_def_id=definition.id,
                value_text=value_text,
                value_currency=value_currency,
            )
        )


async def snapshot_renewal_values(
    db: AsyncSession,
    predecessor_id: int,
    sourcing_item_id: int,
) -> None:
    """Copy only definition-approved predecessor values into a new renewal draft."""
    values = await db.scalars(
        select(CustomFieldValue)
        .join(CustomFieldDefinition, CustomFieldDefinition.id == CustomFieldValue.custom_field_def_id)
        .where(
            CustomFieldValue.license_id == predecessor_id,
            CustomFieldDefinition.renewal_behavior == CustomFieldRenewalBehavior.copy.value,
        )
    )
    for value in values:
        db.add(
            SourcingItemCustomFieldValue(
                sourcing_item_id=sourcing_item_id,
                custom_field_def_id=value.custom_field_def_id,
                value_text=value.value_text,
                value_currency=value.value_currency,
            )
        )


async def merge_sourcing_values(
    db: AsyncSession,
    source_item_ids: list[int],
    target_item_id: int,
) -> None:
    """Merge coterm snapshots, retaining only unambiguous nonblank values."""
    if not source_item_ids:
        return
    values = await db.scalars(
        select(SourcingItemCustomFieldValue)
        .join(CustomFieldDefinition, CustomFieldDefinition.id == SourcingItemCustomFieldValue.custom_field_def_id)
        .where(
            SourcingItemCustomFieldValue.sourcing_item_id.in_(source_item_ids),
            CustomFieldDefinition.renewal_behavior != CustomFieldRenewalBehavior.hide.value,
        )
    )
    values_by_definition: dict[int, set[tuple[str | None, str | None]]] = {}
    for value in values:
        normalized = (value.value_text or None, value.value_currency or None)
        if normalized == (None, None):
            continue
        values_by_definition.setdefault(value.custom_field_def_id, set()).add(normalized)

    for definition_id, distinct_values in values_by_definition.items():
        if len(distinct_values) != 1:
            continue
        value_text, value_currency = next(iter(distinct_values))
        db.add(
            SourcingItemCustomFieldValue(
                sourcing_item_id=target_item_id,
                custom_field_def_id=definition_id,
                value_text=value_text,
                value_currency=value_currency,
            )
        )


async def transfer_sourcing_values_to_license(
    db: AsyncSession,
    sourcing_item_id: int,
    license_id: int,
) -> None:
    """Copy the reviewed procurement snapshot to the resulting license."""
    renewal_for_license_id = await db.scalar(
        select(SourcingItem.renewal_for_license_id).where(SourcingItem.id == sourcing_item_id)
    )
    query = (
        select(SourcingItemCustomFieldValue)
        .join(CustomFieldDefinition, CustomFieldDefinition.id == SourcingItemCustomFieldValue.custom_field_def_id)
        .where(SourcingItemCustomFieldValue.sourcing_item_id == sourcing_item_id)
    )
    if renewal_for_license_id is not None:
        query = query.where(
            CustomFieldDefinition.renewal_behavior != CustomFieldRenewalBehavior.hide.value
        )
    values = await db.scalars(query)
    for value in values:
        db.add(
            CustomFieldValue(
                license_id=license_id,
                custom_field_def_id=value.custom_field_def_id,
                value_text=value.value_text,
                value_currency=value.value_currency,
            )
        )
