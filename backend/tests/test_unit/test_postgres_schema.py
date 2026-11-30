"""On PostgreSQL the models, the built schema and the later migrations agree."""

import pytest
from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext

import app.models  # noqa: F401
from app.config import settings
from app.database import Base
from app.services import schema_upgrade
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
