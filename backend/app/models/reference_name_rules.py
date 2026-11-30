"""A reference name cannot exist both as a canonical name and as an alias.

Enforced in the database. On SQLite databases built by migrations the triggers
come from migration 9a0b1c2d3e4f; this module creates the same rule whenever
tables are created from the models (tests, and new PostgreSQL databases).
"""

from sqlalchemy import DDL, event

from app.database import Base

# (table, the table whose names it must not clash with, label used in the error, trigger-name part)
_PAIRS = (
    ("organizations", "organization_aliases", "organization", "name"),
    ("organization_aliases", "organizations", "organization", "alias"),
    ("cost_centres", "cost_centre_aliases", "cost-centre", "name"),
    ("cost_centre_aliases", "cost_centres", "cost-centre", "alias"),
)

_POSTGRES_FUNCTION = """
CREATE OR REPLACE FUNCTION licensetrack_reject_reference_name_clash() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    clash boolean;
BEGIN
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE normalized_name = $1)', TG_ARGV[0])
        INTO clash USING NEW.normalized_name;
    IF clash THEN
        RAISE EXCEPTION '% reference name already exists', TG_ARGV[1] USING ERRCODE = 'unique_violation';
    END IF;
    RETURN NEW;
END
$$
"""


def reference_name_rule_statements(dialect: str) -> list[str]:
    """The statements that create the rule on *dialect* ("sqlite" or "postgresql")."""
    statements = [_POSTGRES_FUNCTION] if dialect == "postgresql" else []
    for table, other, label, kind in _PAIRS:
        base = f"reference_{label.replace('-', '_')}_{kind}_namespace"
        if dialect == "postgresql":
            statements.append(
                f"CREATE OR REPLACE TRIGGER {base} BEFORE INSERT OR UPDATE OF normalized_name ON {table} "
                f"FOR EACH ROW EXECUTE FUNCTION licensetrack_reject_reference_name_clash('{other}', '{label}')"
            )
        else:
            for suffix, timing in (("insert", "BEFORE INSERT"), ("update", "BEFORE UPDATE OF normalized_name")):
                statements.append(
                    f"CREATE TRIGGER IF NOT EXISTS {base}_{suffix} {timing} ON {table} "
                    f"WHEN EXISTS (SELECT 1 FROM {other} WHERE normalized_name = NEW.normalized_name) "
                    f"BEGIN SELECT RAISE(ABORT, '{label} reference name already exists'); END"
                )
    return statements


for _dialect in ("sqlite", "postgresql"):
    for _statement in reference_name_rule_statements(_dialect):
        # DDL treats "%" as a format marker, hence the doubling.
        event.listen(Base.metadata, "after_create", DDL(_statement.replace("%", "%%")).execute_if(dialect=_dialect))
