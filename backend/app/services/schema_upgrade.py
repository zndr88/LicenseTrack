"""Schema upgrades: the one place that snapshots and runs Alembic to head.

Used by application startup (when RUN_MIGRATIONS_ON_STARTUP is on) and by the
separate upgrade command, ``python -m app.upgrade``.
"""

import logging
import os
import sys
from pathlib import Path

from alembic import command as alembic_command
from alembic.config import Config as AlembicConfig
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.ext.asyncio import AsyncEngine
from sqlalchemy.pool import NullPool

from app.config import settings
from app.services.backup_service import create_pre_migration_snapshot

logger = logging.getLogger(__name__)

MINIMUM_POSTGRESQL = 160000  # server_version_num of PostgreSQL 16.0
# Any fixed number works; every LicenseTrack copy must use the same one.
UPGRADE_LOCK_KEY = 5494_1300
# The newest migration that existed when PostgreSQL support was added. A new
# PostgreSQL database is built from the models, so this migration and older
# ones never run on PostgreSQL. Every migration after it must run on SQLite
# and PostgreSQL (tests/test_unit/test_postgres_schema.py). Never change this.
POSTGRESQL_BASELINE_REVISION = "b4d81f6a03c7"


class UnsupportedDatabaseError(RuntimeError):
    """The database server is older than this release supports."""


class UnknownDatabaseStateError(RuntimeError):
    """The database has tables but no LicenseTrack schema version."""


def require_supported_postgresql(server_version_num: int) -> None:
    if server_version_num < MINIMUM_POSTGRESQL:
        raise UnsupportedDatabaseError(
            f"LicenseTrack needs PostgreSQL 16 or newer; this server reports version number {server_version_num}."
        )


def _is_postgresql() -> bool:
    return settings.DATABASE_URL.startswith("postgresql")


def _upgrade_postgresql() -> None:
    """Build an empty PostgreSQL database from the models, or upgrade an existing one.

    Holds a database-wide lock for the duration, so when several copies start
    together one upgrades and the others wait and then find nothing to do.
    """
    import app.models  # noqa: F401  (registers every table and the name-clash rule)
    from app.database import Base

    engine = create_engine(settings.DATABASE_URL, poolclass=NullPool)
    try:
        with engine.connect() as lock_connection:
            require_supported_postgresql(int(lock_connection.execute(text("SHOW server_version_num")).scalar_one()))
            lock_connection.execute(text("SELECT pg_advisory_lock(:key)"), {"key": UPGRADE_LOCK_KEY})
            try:
                tables = set(inspect(lock_connection).get_table_names())
                lock_connection.rollback()  # end the read transaction; the session lock stays
                if not tables:
                    logger.warning("Empty PostgreSQL database: creating the LicenseTrack schema.")
                    # One transaction: a failure leaves the database empty, never
                    # with tables but no schema version.
                    with engine.begin() as connection:
                        Base.metadata.create_all(connection)
                        script = ScriptDirectory.from_config(alembic_config())
                        MigrationContext.configure(connection).stamp(script, "head")
                elif "alembic_version" not in tables:
                    raise UnknownDatabaseStateError(
                        "The PostgreSQL database has tables but no LicenseTrack schema version. "
                        "Point DATABASE_URL at an empty database or at an existing LicenseTrack database."
                    )
                else:
                    alembic_command.upgrade(alembic_config(), "head")
            finally:
                lock_connection.rollback()
                lock_connection.execute(text("SELECT pg_advisory_unlock(:key)"), {"key": UPGRADE_LOCK_KEY})
                lock_connection.commit()
    finally:
        engine.dispose()


def alembic_config() -> AlembicConfig:
    # In a frozen PyInstaller bundle the alembic files live next to the
    # executable; otherwise alembic.ini is resolved from the working directory
    # (backend/), matching how the server is started.
    if getattr(sys, "frozen", False):
        return AlembicConfig(os.path.join(os.path.dirname(sys.executable), "alembic.ini"))
    return AlembicConfig("alembic.ini")


def upgrade_schema() -> Path | None:
    """Snapshot the database if an upgrade is pending, then upgrade to head.

    Returns the snapshot path, or None when no snapshot was needed. Raises if
    the snapshot or the upgrade fails; nothing is upgraded without a snapshot.

    On PostgreSQL there is no snapshot (back up with the database's own tools);
    an empty database is built from the models, and concurrent runs wait for
    each other.
    """
    if _is_postgresql():
        try:
            _upgrade_postgresql()
        except Exception as exc:
            logger.critical("PostgreSQL schema upgrade failed: %s", exc)
            logger.critical("The application cannot start. Take a database backup (pg_dump) before retrying.")
            raise
        return None
    try:
        snapshot = create_pre_migration_snapshot()
    except Exception as exc:
        logger.critical("Could not snapshot the database before upgrading: %s", exc)
        logger.critical(
            "The application will not migrate without a rollback point. Common causes are low disk space "
            "or missing write permission on the database folder."
        )
        raise
    if snapshot is not None:
        logger.warning("Database schema upgrade pending; pre-upgrade snapshot: %s", snapshot)
    try:
        alembic_command.upgrade(alembic_config(), "head")
    except Exception as exc:
        logger.critical("Alembic migration failed: %s", exc)
        logger.critical("The application cannot start. Check your database and migration files.")
        raise
    return snapshot


async def schema_is_current(engine: AsyncEngine) -> bool:
    """True when the database is at this release's newest schema revision."""
    head = ScriptDirectory.from_config(alembic_config()).get_current_head()
    async with engine.connect() as conn:
        if conn.dialect.name == "postgresql":
            require_supported_postgresql(int(await conn.scalar(text("SHOW server_version_num"))))
        current = await conn.run_sync(lambda sync_conn: MigrationContext.configure(sync_conn).get_current_heads())
    return current == (head,)
