"""PostgreSQL connections return timestamps the way SQLite does."""

from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.database import configure_connections, engine_options
from tests.postgres import POSTGRES_URL, requires_postgres


def test_sqlite_engines_get_no_server_options():
    assert engine_options("sqlite+aiosqlite:///:memory:") == {}


def test_server_engines_use_utc_and_test_pooled_connections():
    options = engine_options("postgresql+psycopg://u:p@db/licensetrack")
    assert options["pool_pre_ping"] is True
    assert options["connect_args"] == {"options": "-c timezone=UTC"}


@pytest.fixture
async def postgres_engine():
    engine = create_async_engine(POSTGRES_URL, **engine_options(POSTGRES_URL))
    configure_connections(engine.sync_engine)
    yield engine
    await engine.dispose()


@pytest.mark.postgres
@requires_postgres
async def test_stored_timestamps_come_back_as_utc_without_a_time_zone(postgres_engine):
    amsterdam_evening = datetime(2026, 2, 1, 1, 30, tzinfo=timezone(timedelta(hours=1)))
    async with postgres_engine.connect() as connection:
        value = await connection.scalar(text("SELECT CAST(:value AS timestamptz)"), {"value": amsterdam_evening})
        zone = await connection.scalar(text("SHOW timezone"))
    assert value == datetime(2026, 2, 1, 0, 30)
    assert value.tzinfo is None
    assert zone == "UTC"


@pytest.mark.postgres
@requires_postgres
async def test_a_timestamp_written_without_a_time_zone_is_stored_as_utc(postgres_engine):
    async with postgres_engine.connect() as connection:
        stored = await connection.scalar(
            text("SELECT to_char(CAST(:value AS timestamptz) AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI')"),
            {"value": datetime(2026, 2, 1, 9, 15)},
        )
    assert stored == "2026-02-01 09:15"
