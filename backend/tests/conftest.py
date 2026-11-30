import os

# Set test environment variables before any app imports so that pydantic-settings
# picks them up when constructing the Settings singleton in app.config.
os.environ.setdefault("JWT_SECRET", "test-secret-not-for-production")
os.environ.setdefault("STRICT_REQUEST_FIELDS", "true")

import pytest
import bcrypt
from httpx import AsyncClient, ASGITransport
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.database import Base, configure_connections, engine_options, get_db

# Import all models so SQLAlchemy's mapper registry is fully populated before
# Base.metadata.create_all is called.  MUST appear before `from app.main
# import app` because `import app.models` binds the name `app` in this module
# to the package; `from app.main import app` then rebinds it to the FastAPI
# instance as intended.
import app.models  # noqa: F401 — side-effect import registers every ORM model

from app.main import app

from app.models.user import User, UserRole
from app.routes import backup as backup_module
from app.models.license import License as _GuardLicense
from app.models.pending_order import PendingOrder as _GuardPendingOrder
from app.models.sourcing import SourcingItem as _GuardSourcingItem
from app.models.sourcing import SourcingStatus as _GuardSourcingStatus
from app.request_context import current_request
from app.services.procurement_identity import normalize_po_number
from sqlalchemy import event
from sqlalchemy import inspect as _sa_inspect
from sqlalchemy.orm import Session
from sqlalchemy.orm.base import NO_VALUE

from sqlalchemy.pool import NullPool

from tests import postgres as _postgres

_SQLITE_TEST_DB_URL = "sqlite+aiosqlite:///:memory:"


def _loaded(obj, attribute):
    """The attribute's value if it is already loaded, else NO_VALUE (never triggers a lazy load)."""
    return _sa_inspect(obj).attrs[attribute].loaded_value


def _line_problem(obj, po_key, *, is_new):
    """Why *obj*'s PO line does not match its PO number, or None when it does (or cannot be told)."""
    line_id = _loaded(obj, "po_line_id")
    line = _loaded(obj, "po_line")
    line = None if line is NO_VALUE else line
    if line_id is NO_VALUE and line is None and not is_new:
        return None  # expired or never loaded: cannot tell without a query
    has_line = line is not None or line_id not in (None, NO_VALUE)
    if po_key and not has_line:
        return "has a PO number but no PO line"
    if po_key and line is not None and line.po_key != po_key:
        return f"holds a PO line issued on another PO ({line.po_key!r})"
    if not po_key and has_line:
        return "has no PO number but still holds a PO line"
    return None


def _unnumbered_records(session):
    """Records written in this commit whose PO line does not match their PO number."""
    new = set(session.new)
    written = list(session.new) + list(session.dirty)
    items = [obj for obj in written if isinstance(obj, _GuardSourcingItem)]
    for obj in written:
        if isinstance(obj, _GuardPendingOrder):
            items.extend(item for item in (_loaded(obj, "items") or []) if item not in items)
    problems = []
    for obj in written:
        if isinstance(obj, _GuardLicense):
            po_number = _loaded(obj, "po_number")
            if po_number is NO_VALUE:
                continue
            problem = _line_problem(obj, normalize_po_number(po_number), is_new=obj in new)
            if problem:
                problems.append(f"License {obj.id} ({po_number!r}) {problem}")
    for item in items:
        order = _loaded(item, "pending_order")
        if order in (None, NO_VALUE) or _loaded(item, "status") == _GuardSourcingStatus.cancelled:
            continue
        order_po = _loaded(order, "po_number")
        if order_po is NO_VALUE:
            continue
        problem = _line_problem(item, normalize_po_number(order_po), is_new=item in new)
        if problem:
            problems.append(f"SourcingItem {item.id} on {order_po!r} {problem}")
    return problems


@event.listens_for(Session, "before_commit")
def _every_po_has_a_line(session):
    """Test-only invariant: inside an API request, every record written keeps a PO line that matches its PO number."""
    if current_request.get() == "(no request)":
        return  # fixtures and direct service tests may build rows by hand
    problems = _unnumbered_records(session)
    assert not problems, (
        f"{current_request.get()} committed records whose PO line does not match their PO number "
        f"(a writer skipped po_line_service): {'; '.join(problems)}"
    )


@pytest.fixture(autouse=True)
def _reset_login_rate_limiter():
    """Clear the in-memory login throttle counters around every test so failed-
    login state from one test cannot leak into another (the counters are
    module-level singletons on app.routes.auth)."""
    import app.routes.auth as _auth

    _auth._login_attempts_by_user.clear()
    _auth._login_attempts_by_ip.clear()
    yield
    _auth._login_attempts_by_user.clear()
    _auth._login_attempts_by_ip.clear()


# Fixtures that give a test the database chosen by TEST_DATABASE_URL.
_DATABASE_FIXTURES = {"db_session", "separate_connections"}


def pytest_collection_modifyitems(config, items):
    """On a PostgreSQL run, keep only the tests that can tell the difference.

    A test that never touches the shared database behaves the same whichever
    database is configured, and the SQLite run already covers it. Tests marked
    ``sqlite_only`` use the shared database but check something that exists
    only on SQLite.
    """
    if not _postgres.IS_POSTGRES:
        return
    kept, dropped = [], []
    for item in items:
        uses_database = bool(_DATABASE_FIXTURES.intersection(getattr(item, "fixturenames", ())))
        wanted = item.get_closest_marker("postgres") or (uses_database and not item.get_closest_marker("sqlite_only"))
        (kept if wanted else dropped).append(item)
    if dropped:
        config.hook.pytest_deselected(items=dropped)
        items[:] = kept


async def _postgres_engine(*, pooled: bool):
    """An engine on the PostgreSQL test database, with the schema built and every table empty."""
    _postgres.ensure_schema(Base.metadata)
    options = _postgres_engine_options()
    if not pooled:
        options["poolclass"] = NullPool
    engine = create_async_engine(_postgres.POSTGRES_URL, echo=False, **options)
    configure_connections(engine.sync_engine)
    async with engine.begin() as conn:
        await _postgres.empty_tables(conn, Base.metadata)
    return engine


@pytest.fixture
async def db_session():
    """Async SQLAlchemy session on a database that is empty for this test.

    Default: a fresh in-memory SQLite database. With TEST_DATABASE_URL set to a
    PostgreSQL URL: that database, with the schema built once per run and every
    table emptied (ids restarting at 1) before the test.
    """
    if _postgres.IS_POSTGRES:
        engine = await _postgres_engine(pooled=False)
    else:
        engine = create_async_engine(_SQLITE_TEST_DB_URL, echo=False)
        configure_connections(engine.sync_engine)
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)

    session_factory = async_sessionmaker(
        bind=engine,
        class_=AsyncSession,
        expire_on_commit=False,
    )
    async with session_factory() as session:
        yield session

    # On SQLite the database lives only in this per-test engine's connection
    # pool, so disposing the engine discards every table with it.
    await engine.dispose()


@pytest.fixture
async def separate_connections(tmp_path):
    """A session factory whose sessions each use their own connection.

    For tests about two requests or two app copies working at the same time.
    Default: a SQLite file. With TEST_DATABASE_URL set to PostgreSQL: that
    database, emptied first. Do not combine with ``db_session`` in one test.
    """
    if _postgres.IS_POSTGRES:
        engine = await _postgres_engine(pooled=True)
    else:
        engine = create_async_engine(f"sqlite+aiosqlite:///{(tmp_path / 'separate.db').as_posix()}")
        configure_connections(engine.sync_engine)
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
    yield async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    await engine.dispose()


def _postgres_engine_options() -> dict:
    # The application's own settings for a server database, minus the pool
    # check: the test engine opens a new connection every time.
    options = engine_options(_postgres.POSTGRES_URL)
    options.pop("pool_pre_ping", None)
    # Test data need not survive a server crash; not waiting for the disk on
    # every commit makes the run much faster. Applies to this session only.
    options["connect_args"] = {"options": options["connect_args"]["options"] + " -c synchronous_commit=off"}
    return options


@pytest.fixture
async def test_app(db_session, monkeypatch):
    """httpx.AsyncClient wired to the real FastAPI app via ASGITransport.

    The get_db dependency is overridden to use the in-memory test session.
    The production lifespan (Alembic migration, scheduler) is NOT triggered —
    httpx's ASGITransport only sends HTTP-scope requests to the ASGI app and
    never issues the lifespan-scope that would invoke startup/shutdown hooks.
    """
    async def override_get_db():
        yield db_session

    session_factory = async_sessionmaker(
        bind=db_session.bind,
        class_=AsyncSession,
        expire_on_commit=False,
    )
    monkeypatch.setattr(backup_module, "AsyncSessionLocal", session_factory)
    app.dependency_overrides[get_db] = override_get_db
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        headers={"X-LicenseTrack-Request": "1"},
    ) as client:
        yield client
    app.dependency_overrides.pop(get_db, None)


@pytest.fixture
async def auth_headers(db_session, test_app):
    """Authorization header dict for a freshly-created admin user.

    Creates the user directly in the test database, then obtains a real JWT
    by calling POST /api/auth/login. This validates authentication as a side
    effect of the fixture setup.
    """
    password = "testpassword123"
    hashed = bcrypt.hashpw(password.encode()[:72], bcrypt.gensalt()).decode()

    user = User(
        username="testadmin",
        email="testadmin@test.local",
        hashed_password=hashed,
        role=UserRole.admin,
        is_active=True,
        must_change_password=False,
    )
    db_session.add(user)
    await db_session.commit()

    response = await test_app.post(
        "/api/auth/login",
        json={"username": "testadmin", "password": password},
    )
    assert response.status_code == 200, f"auth_headers login failed: {response.text}"
    token = response.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}
