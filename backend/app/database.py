from datetime import datetime, timezone

from sqlalchemy import event
from sqlalchemy.engine import URL
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from app.config import settings

# How long a connection waits for another connection's write before SQLite
# reports "database is locked" (answered with HTTP 503 by app.main). The
# driver default of 5 seconds was too short under concurrent writes.
SQLITE_BUSY_TIMEOUT_MS = 15_000


def _is_memory_database(url: URL) -> bool:
    database = url.database or ""
    return database in ("", ":memory:") or database.startswith("file::memory:") or "mode=memory" in database


def configure_sqlite_connections(sync_engine) -> None:
    """Apply LicenseTrack's settings to every SQLite connection of *sync_engine*.

    Foreign-key enforcement and the busy timeout apply to every connection.
    File databases also use WAL, so reads do not block writes. WAL keeps two
    companion files next to the database
    (``-wal`` and ``-shm``) and needs a local disk, not a network share.
    """
    if sync_engine.dialect.name != "sqlite":
        return
    use_wal = not _is_memory_database(sync_engine.url)

    @event.listens_for(sync_engine, "connect")
    def _configure(dbapi_connection, connection_record):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        # Read at connect time so tests can shorten it.
        cursor.execute(f"PRAGMA busy_timeout={SQLITE_BUSY_TIMEOUT_MS}")
        if use_wal:
            cursor.execute("PRAGMA journal_mode=WAL")
        cursor.close()


def configure_postgresql_connections(sync_engine) -> None:
    """Make PostgreSQL hand timestamps to Python the way SQLite does.

    SQLite returns every stored timestamp without a time zone, and the
    application reads them as UTC. PostgreSQL would return them with a time
    zone, which changes comparisons in Python and adds an offset to timestamps
    in API responses. Every PostgreSQL connection therefore returns
    ``timestamptz`` values as UTC without a time zone. Together with
    ``timezone=UTC`` on the session (see ``engine_options``), a value written
    without a time zone is also stored as UTC.
    """
    if sync_engine.dialect.name != "postgresql":
        return
    from psycopg.types.datetime import TimestamptzBinaryLoader, TimestamptzLoader

    def _without_zone(value):
        # Dates outside Python's range arrive as text; leave anything unexpected alone.
        return value.astimezone(timezone.utc).replace(tzinfo=None) if isinstance(value, datetime) else value

    class _UtcTimestampLoader(TimestamptzLoader):
        def load(self, data):
            return _without_zone(super().load(data))

    class _UtcTimestampBinaryLoader(TimestamptzBinaryLoader):
        def load(self, data):
            return _without_zone(super().load(data))

    @event.listens_for(sync_engine, "connect")
    def _configure(dbapi_connection, connection_record):
        adapters = dbapi_connection.driver_connection.adapters
        adapters.register_loader("timestamptz", _UtcTimestampLoader)
        adapters.register_loader("timestamptz", _UtcTimestampBinaryLoader)


def engine_options(database_url: str) -> dict:
    """Engine settings that depend on the kind of database."""
    if database_url.startswith("sqlite"):
        return {}
    return {
        # A database server can drop idle connections (restarts, firewalls); test
        # each pooled connection before use. A SQLite file has no such failure.
        "pool_pre_ping": True,
        "connect_args": {"options": "-c timezone=UTC"},
    }


def configure_connections(sync_engine) -> None:
    """Apply LicenseTrack's per-connection settings for whichever database *sync_engine* uses."""
    configure_sqlite_connections(sync_engine)
    configure_postgresql_connections(sync_engine)


engine = create_async_engine(settings.DATABASE_URL, echo=False, **engine_options(settings.DATABASE_URL))
configure_connections(engine.sync_engine)

AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
)


class Base(DeclarativeBase):
    pass


async def get_db() -> AsyncSession:
    async with AsyncSessionLocal() as session:
        yield session
