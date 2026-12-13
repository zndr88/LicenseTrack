import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app import auth
from app.models.user import User
from app.seed import _hash_password


def test_seed_hash_password_uses_shared_auth_hashing() -> None:
    password = "x" * 100

    hashed = _hash_password(password)

    assert auth.verify_password(password, hashed)


@pytest.fixture
def seed_sessions(db_session, monkeypatch):
    import app.seed as seed_module

    factory = async_sessionmaker(bind=db_session.bind, class_=AsyncSession, expire_on_commit=False)
    monkeypatch.setattr(seed_module, "AsyncSessionLocal", factory)
    return seed_module


async def test_first_start_refuses_a_weak_admin_password(seed_sessions, db_session, monkeypatch):
    monkeypatch.setattr(seed_sessions.settings, "ADMIN_PASSWORD", "")

    with pytest.raises(seed_sessions.WeakAdminPasswordError):
        await seed_sessions.seed()

    assert await db_session.scalar(select(User).where(User.username == "admin")) is None


async def test_admin_password_may_be_removed_after_the_first_start(seed_sessions, db_session, monkeypatch):
    monkeypatch.setattr(seed_sessions.settings, "ADMIN_PASSWORD", "a-strong-first-password")
    await seed_sessions.seed()

    monkeypatch.setattr(seed_sessions.settings, "ADMIN_PASSWORD", "")
    await seed_sessions.seed()

    admin = await db_session.scalar(select(User).where(User.username == "admin"))
    assert admin is not None
    assert admin.must_change_password is True
