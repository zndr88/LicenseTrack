"""The archive-mode migration adds both new columns and can be undone."""

from pathlib import Path

from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, text

from app.config import settings

_ARCHIVE_MODE = "c5a1e7d20b94"
_PREVIOUS = "ed0290d95ac3"


def _config() -> Config:
    config = Config()
    config.set_main_option("script_location", str(Path(__file__).resolve().parents[2] / "alembic"))
    return config


def _columns(engine, table: str) -> dict[str, dict]:
    with engine.connect() as connection:
        return {row["name"]: dict(row) for row in connection.execute(text(f"PRAGMA table_info({table})")).mappings()}


def _insert(connection, table: str, **values) -> None:
    """Insert one row, filling every other NOT NULL column without a default."""
    row = dict(values)
    for column in connection.execute(text(f"PRAGMA table_info({table})")).mappings():
        name = column["name"]
        if name in row or column["pk"] or not column["notnull"] or column["dflt_value"] is not None:
            continue
        kind = (column["type"] or "").upper()
        row[name] = 0 if ("INT" in kind or "BOOL" in kind) else ("{}" if "JSON" in kind else "")
    connection.execute(text(f"INSERT INTO {table} ({', '.join(row)}) VALUES ({', '.join(':' + n for n in row)})"), row)


def _versions(engine) -> list[str]:
    with engine.connect() as connection:
        return [row[0] for row in connection.execute(text("SELECT version_num FROM alembic_version"))]


def test_archive_mode_migration_is_the_single_head():
    assert ScriptDirectory.from_config(_config()).get_heads() == [_ARCHIVE_MODE]


def test_upgrade_adds_both_columns_to_an_existing_database(tmp_path, monkeypatch):
    database = tmp_path / "archive.sqlite"
    monkeypatch.setattr(settings, "DATABASE_URL", f"sqlite+aiosqlite:///{database.as_posix()}")
    config = _config()
    command.upgrade(config, _PREVIOUS)
    engine = create_engine(f"sqlite:///{database.as_posix()}")
    with engine.begin() as connection:
        _insert(connection, "global_settings", id=1)

    command.upgrade(config, "head")

    assert _versions(engine) == [_ARCHIVE_MODE]
    settings_columns = _columns(engine, "global_settings")
    assert settings_columns["archive_mode"]["notnull"] == 1
    assert "metric_description" in _columns(engine, "licenses")
    with engine.connect() as connection:
        assert connection.execute(text("SELECT archive_mode FROM global_settings WHERE id = 1")).scalar_one() == 0
    engine.dispose()


def test_downgrade_removes_both_columns(tmp_path, monkeypatch):
    database = tmp_path / "archive-down.sqlite"
    monkeypatch.setattr(settings, "DATABASE_URL", f"sqlite+aiosqlite:///{database.as_posix()}")
    config = _config()
    command.upgrade(config, "head")

    command.downgrade(config, _PREVIOUS)

    engine = create_engine(f"sqlite:///{database.as_posix()}")
    assert "archive_mode" not in _columns(engine, "global_settings")
    assert "metric_description" not in _columns(engine, "licenses")
    assert _versions(engine) == [_PREVIOUS]
    engine.dispose()
