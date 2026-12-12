"""archive mode and metric description

Adds the archive-mode switch to the global settings and a free-text
description of the license metric. Both are plain added columns, so SQLite
does not rebuild either table.

Revision ID: c5a1e7d20b94
Revises: ed0290d95ac3
Create Date: 2026-12-12 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'c5a1e7d20b94'
down_revision: Union[str, None] = 'ed0290d95ac3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "global_settings",
        sa.Column("archive_mode", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column("licenses", sa.Column("metric_description", sa.String(length=255), nullable=True))


def downgrade() -> None:
    op.drop_column("licenses", "metric_description")
    op.drop_column("global_settings", "archive_mode")
