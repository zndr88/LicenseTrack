"""Schema creation and upgrade on a real PostgreSQL database."""

import threading

import pytest
from alembic.script import ScriptDirectory
from sqlalchemy import inspect, text
from sqlalchemy.ext.asyncio import create_async_engine

from app.config import settings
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


def _revision(engine):
    with engine.connect() as connection:
        return connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one()


def test_empty_database_is_built_and_marked_current(postgres):
    assert schema_upgrade.upgrade_schema() is None  # no snapshot on PostgreSQL
    head = ScriptDirectory.from_config(schema_upgrade.alembic_config()).get_current_head()
    assert _revision(postgres) == head
    assert "licenses" in inspect(postgres).get_table_names()
    with postgres.connect() as connection:
        triggers = connection.execute(text("SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal")).scalar_one()
    assert triggers == 4


def test_second_run_changes_nothing(postgres):
    schema_upgrade.upgrade_schema()
    before = _revision(postgres)
    schema_upgrade.upgrade_schema()
    assert _revision(postgres) == before


def test_database_with_unknown_tables_is_refused(postgres):
    with postgres.begin() as connection:
        connection.execute(text("CREATE TABLE something_else (id integer)"))
    with pytest.raises(schema_upgrade.UnknownDatabaseStateError):
        schema_upgrade.upgrade_schema()


def test_upgrade_waits_for_another_copy(postgres):
    done = threading.Event()

    def upgrade():
        schema_upgrade.upgrade_schema()
        done.set()

    with postgres.connect() as holder:
        holder.execute(text("SELECT pg_advisory_lock(:key)"), {"key": schema_upgrade.UPGRADE_LOCK_KEY})
        worker = threading.Thread(target=upgrade)
        worker.start()
        assert not done.wait(1.5)  # still waiting for the lock
        assert "licenses" not in inspect(postgres).get_table_names()
        holder.execute(text("SELECT pg_advisory_unlock(:key)"), {"key": schema_upgrade.UPGRADE_LOCK_KEY})
        holder.commit()
    worker.join(60)
    assert done.is_set()
    assert "licenses" in inspect(postgres).get_table_names()


async def test_schema_is_current_on_a_new_database(postgres):
    schema_upgrade.upgrade_schema()
    engine = create_async_engine(POSTGRES_URL)
    try:
        assert await schema_upgrade.schema_is_current(engine) is True
    finally:
        await engine.dispose()


def test_a_failed_build_leaves_the_database_empty(postgres, monkeypatch):
    def failing_stamp(self, script, revision):
        raise RuntimeError("stamp failed")

    monkeypatch.setattr("alembic.runtime.migration.MigrationContext.stamp", failing_stamp)
    with pytest.raises(RuntimeError, match="stamp failed"):
        schema_upgrade.upgrade_schema()
    assert inspect(postgres).get_table_names() == []
