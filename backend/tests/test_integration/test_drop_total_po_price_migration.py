"""Dropping the retired stored Line Total column keeps every license row."""

from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, text

from app.config import settings

_PREVIOUS = "e4b2c7d91f58"
_REVISION = "a9c3e5f70b12"


def _insert(connection, table: str, **values) -> int:
    """Insert one row, filling every other NOT NULL column without a default."""
    row = dict(values)
    for column in connection.execute(text(f"PRAGMA table_info({table})")).mappings():
        name = column["name"]
        if name in row or column["pk"] or not column["notnull"] or column["dflt_value"] is not None:
            continue
        kind = (column["type"] or "").upper()
        row[name] = 0 if ("INT" in kind or "BOOL" in kind) else ""
    names = ", ".join(row)
    params = ", ".join(f":{name}" for name in row)
    result = connection.execute(text(f"INSERT INTO {table} ({names}) VALUES ({params})"), row)
    return result.lastrowid


def _license_columns(connection) -> set[str]:
    return {row["name"] for row in connection.execute(text("PRAGMA table_info(licenses)")).mappings()}


def test_column_is_dropped_and_rows_survive(tmp_path, monkeypatch):
    database = tmp_path / "drop-total.sqlite"
    monkeypatch.setattr(settings, "DATABASE_URL", f"sqlite+aiosqlite:///{database.as_posix()}")
    config = Config()
    config.set_main_option("script_location", str(Path(__file__).resolve().parents[2] / "alembic"))
    command.upgrade(config, _PREVIOUS)

    engine = create_engine(f"sqlite:///{database.as_posix()}")
    with engine.begin() as connection:
        with_value = _insert(
            connection,
            "licenses",
            publisher_name="P",
            software_description="a",
            quantity="5",
            unit_price="12.50",
            total_po_price="999.99",
        )
        without_value = _insert(connection, "licenses", publisher_name="P", software_description="b")

    command.upgrade(config, _REVISION)

    with engine.begin() as connection:
        assert "total_po_price" not in _license_columns(connection)
        rows = connection.execute(text("SELECT id, quantity, unit_price FROM licenses ORDER BY id")).all()
        assert [tuple(row) for row in rows] == [(with_value, "5", "12.50"), (without_value, "", "")]

    command.downgrade(config, _PREVIOUS)

    with engine.begin() as connection:
        assert "total_po_price" in _license_columns(connection)
        # The column comes back empty: the old stored values are not restored.
        values = connection.execute(text("SELECT total_po_price FROM licenses ORDER BY id")).scalars().all()
        assert values == ["", ""]
    engine.dispose()
