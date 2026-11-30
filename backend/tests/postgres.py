"""Helpers for tests that need a real PostgreSQL database.

Set TEST_DATABASE_URL=postgresql+psycopg://user:password@host:port/database
to run them. The database is wiped by these tests: never point it at real data.
"""

import os

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.pool import NullPool

POSTGRES_URL = os.environ.get("TEST_DATABASE_URL", "")
IS_POSTGRES = POSTGRES_URL.startswith("postgresql")

requires_postgres = pytest.mark.skipif(not IS_POSTGRES, reason="TEST_DATABASE_URL is not a PostgreSQL URL")


def empty_postgres_database():
    """Drop everything in the test database and return a sync engine for it."""
    engine = create_engine(POSTGRES_URL, poolclass=NullPool)
    with engine.begin() as connection:
        connection.execute(text("DROP SCHEMA public CASCADE"))
        connection.execute(text("CREATE SCHEMA public"))
    return engine
