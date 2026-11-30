"""Helpers for running tests against a real PostgreSQL database.

Set TEST_DATABASE_URL=postgresql+psycopg://user:password@host:port/database.
The database is wiped by the test run: never point it at real data.
"""

import os

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.pool import NullPool

POSTGRES_URL = os.environ.get("TEST_DATABASE_URL", "")
IS_POSTGRES = POSTGRES_URL.startswith("postgresql")

requires_postgres = pytest.mark.skipif(not IS_POSTGRES, reason="TEST_DATABASE_URL is not a PostgreSQL URL")

_schema_ready = False


def empty_postgres_database():
    """Drop everything in the test database and return a sync engine for it."""
    global _schema_ready
    _schema_ready = False
    engine = create_engine(POSTGRES_URL, poolclass=NullPool)
    with engine.begin() as connection:
        connection.execute(text("DROP SCHEMA public CASCADE"))
        connection.execute(text("CREATE SCHEMA public"))
    return engine


def ensure_schema(metadata) -> None:
    """Build the schema from the models once per run (or again after a test wiped it)."""
    global _schema_ready
    if _schema_ready:
        return
    engine = empty_postgres_database()
    try:
        with engine.begin() as connection:
            metadata.create_all(connection)
    finally:
        engine.dispose()
    _schema_ready = True


async def empty_tables(connection, metadata) -> None:
    """Empty every table and restart id numbering at 1.

    Only tables that hold rows are truncated: truncating all of them before
    every test is slow, because PostgreSQL syncs each truncated table to disk.
    """
    probes = " UNION ALL ".join(
        f"SELECT '{table.name}' WHERE EXISTS (SELECT 1 FROM \"{table.name}\")" for table in metadata.sorted_tables
    )
    used = (await connection.execute(text(probes))).scalars().all()
    if used:
        names = ", ".join(f'"{name}"' for name in used)
        await connection.execute(text(f"TRUNCATE {names} RESTART IDENTITY CASCADE"))
    # A rolled-back insert leaves its table empty but its id counter advanced.
    await connection.execute(
        text(
            "SELECT setval(c.oid, 1, false) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
            "WHERE c.relkind = 'S' AND n.nspname = 'public'"
        )
    )
