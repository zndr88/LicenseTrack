"""On PostgreSQL the models, the built schema and the later migrations agree."""

import pytest
from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory

import app.models  # noqa: F401
from app.config import settings
from app.database import Base
from app.services import schema_upgrade
from sqlalchemy import text

from app.models.license import LicenseMetric
from tests.postgres import POSTGRES_URL, empty_postgres_database, requires_postgres

pytestmark = [pytest.mark.postgres, requires_postgres]


@pytest.fixture
def postgres(monkeypatch):
    monkeypatch.setattr(settings, "DATABASE_URL", POSTGRES_URL)
    engine = empty_postgres_database()
    yield engine
    engine.dispose()
    empty_postgres_database().dispose()  # leave nothing for the shared fixture to trip over


def _differences(engine):
    with engine.connect() as connection:
        context = MigrationContext.configure(connection, opts={"compare_type": True})
        return compare_metadata(context, Base.metadata)


def test_built_schema_matches_the_models(postgres):
    schema_upgrade.upgrade_schema()
    assert _differences(postgres) == []


def test_migrations_after_the_baseline_run_both_ways(postgres):
    # Does nothing until the first migration after the baseline exists; from
    # then on it proves that migration runs on PostgreSQL in both directions.
    schema_upgrade.upgrade_schema()
    config = schema_upgrade.alembic_config()
    command.downgrade(config, schema_upgrade.POSTGRESQL_BASELINE_REVISION)
    command.upgrade(config, "head")
    assert _differences(postgres) == []


def test_the_1_2_3_migration_runs_both_ways(postgres):
    # c5a1e7d20b94 sits before the baseline because it also ships on the 1.2
    # line, but a 1.3.0 database at the baseline still runs it on upgrade.
    schema_upgrade.upgrade_schema()
    script = ScriptDirectory.from_config(schema_upgrade.alembic_config())
    migration = script.get_revision("c5a1e7d20b94").module
    with postgres.begin() as connection, Operations.context(MigrationContext.configure(connection)):
        migration.downgrade()
        migration.upgrade()
    assert _differences(postgres) == []


def test_the_metric_type_has_every_license_metric_after_upgrade(postgres):
    schema_upgrade.upgrade_schema()
    config = schema_upgrade.alembic_config()
    command.downgrade(config, "d8e3f1a6c472")
    command.upgrade(config, "head")
    with postgres.connect() as connection:
        values = connection.execute(text("SELECT unnest(enum_range(NULL::licensemetric))::text")).scalars().all()
    assert set(values) == {metric.value for metric in LicenseMetric}
