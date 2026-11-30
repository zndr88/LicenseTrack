import pytest
from sqlalchemy.exc import IntegrityError

from app.models.reference_data import CostCentre, CostCentreAlias, Organization, OrganizationAlias
from app.models.reference_name_rules import reference_name_rule_statements


async def test_organization_name_cannot_also_be_an_alias(db_session):
    first = Organization(name="Acme", normalized_name="acme")
    db_session.add(first)
    await db_session.flush()
    db_session.add(OrganizationAlias(organization_id=first.id, name="ACME Corp", normalized_name="acme corp"))
    await db_session.flush()
    db_session.add(Organization(name="Acme Corp", normalized_name="acme corp"))
    with pytest.raises(IntegrityError):
        await db_session.flush()


async def test_cost_centre_alias_cannot_reuse_a_cost_centre_name(db_session):
    first = CostCentre(name="IT", normalized_name="it")
    second = CostCentre(name="Finance", normalized_name="finance")
    db_session.add_all([first, second])
    await db_session.flush()
    db_session.add(CostCentreAlias(cost_centre_id=second.id, name="it", normalized_name="it"))
    with pytest.raises(IntegrityError):
        await db_session.flush()


async def test_renaming_onto_an_alias_is_refused(db_session):
    first = Organization(name="Acme", normalized_name="acme")
    second = Organization(name="Other", normalized_name="other")
    db_session.add_all([first, second])
    await db_session.flush()
    db_session.add(OrganizationAlias(organization_id=first.id, name="Acme Corp", normalized_name="acme corp"))
    await db_session.flush()
    second.normalized_name = "acme corp"
    with pytest.raises(IntegrityError):
        await db_session.flush()


def test_sqlite_trigger_names_match_the_migration():
    # Databases built by migrations already have these triggers (migration
    # 9a0b1c2d3e4f); equal names keep the two from existing side by side.
    names = {statement.split()[5] for statement in reference_name_rule_statements("sqlite")}
    assert names == {
        f"reference_{label}_{kind}_namespace_{action}"
        for label in ("organization", "cost_centre")
        for kind in ("name", "alias")
        for action in ("insert", "update")
    }
