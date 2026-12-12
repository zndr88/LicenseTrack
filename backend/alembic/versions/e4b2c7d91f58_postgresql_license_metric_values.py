"""postgresql license metric values

Adds the license metrics of 1.2.3 (User CAL, Device CAL, Per Server, Per
Installation, Points / Credits) to the PostgreSQL enum type that a database
built before them has. SQLite stores the metric as text and needs nothing.

PostgreSQL cannot remove a value from an enum type, so the downgrade leaves
them; they are unused once the newer app is gone.

Revision ID: e4b2c7d91f58
Revises: d8e3f1a6c472
Create Date: 2026-12-12 15:00:00.000000

"""
from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'e4b2c7d91f58'
down_revision: Union[str, None] = 'd8e3f1a6c472'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# Frozen copy of the values added to LicenseMetric in 1.2.3.
_NEW_METRICS = ("user_cal", "device_cal", "per_server", "install", "points")


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    for value in _NEW_METRICS:
        op.execute(f"ALTER TYPE licensemetric ADD VALUE IF NOT EXISTS '{value}'")


def downgrade() -> None:
    pass
