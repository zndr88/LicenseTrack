"""The archive-mode migration joins the 1.2 release line and the 1.3 work.

The 1.2 line upgrades straight from ed0290d95ac3 to c5a1e7d20b94; main reached
b4d81f6a03c7 first. Both must end at the single head with both new columns.
"""

from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, text

from app.config import settings

_RELEASE_LINE = "c5a1e7d20b94"
_MAIN_BEFORE = "b4d81f6a03c7"
_SHARED_ANCESTOR = "ed0290d95ac3"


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


def test_there_is_one_head():
    assert len(ScriptDirectory.from_config(_config()).get_heads()) == 1


@pytest.mark.parametrize("start", [_RELEASE_LINE, _MAIN_BEFORE])
def test_upgrade_reaches_the_single_head_with_both_columns(tmp_path, monkeypatch, start):
    database = tmp_path / "archive.sqlite"
    monkeypatch.setattr(settings, "DATABASE_URL", f"sqlite+aiosqlite:///{database.as_posix()}")
    config = _config()
    command.upgrade(config, start)
    engine = create_engine(f"sqlite:///{database.as_posix()}")
    with engine.begin() as connection:
        _insert(connection, "global_settings", id=1)

    command.upgrade(config, "head")

    head = ScriptDirectory.from_config(config).get_current_head()
    assert _versions(engine) == [head]
    settings_columns = _columns(engine, "global_settings")
    assert settings_columns["archive_mode"]["notnull"] == 1
    assert "metric_description" in _columns(engine, "licenses")
    with engine.connect() as connection:
        assert connection.execute(text("SELECT archive_mode FROM global_settings WHERE id = 1")).scalar_one() == 0
    engine.dispose()


def test_downgrade_to_the_shared_ancestor_removes_both_columns(tmp_path, monkeypatch):
    database = tmp_path / "archive-down.sqlite"
    monkeypatch.setattr(settings, "DATABASE_URL", f"sqlite+aiosqlite:///{database.as_posix()}")
    config = _config()
    command.upgrade(config, "head")

    command.downgrade(config, _SHARED_ANCESTOR)

    engine = create_engine(f"sqlite:///{database.as_posix()}")
    assert "archive_mode" not in _columns(engine, "global_settings")
    assert "metric_description" not in _columns(engine, "licenses")
    assert _versions(engine) == [_SHARED_ANCESTOR]
    engine.dispose()
