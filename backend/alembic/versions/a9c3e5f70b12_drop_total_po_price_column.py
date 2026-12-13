"""drop the retired licenses.total_po_price column

The stored Line Total was retired in 1.2.0 (Line Total is always quantity x
unit price) and left the API in 1.3.0. Nothing reads or writes the column any
more. Runs on SQLite and PostgreSQL.

The downgrade brings the column back empty: the old values are not restored.

Revision ID: a9c3e5f70b12
Revises: e4b2c7d91f58
Create Date: 2026-12-13 21:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'a9c3e5f70b12'
down_revision: Union[str, None] = 'e4b2c7d91f58'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.drop_column("licenses", "total_po_price")


def downgrade() -> None:
    op.add_column(
        "licenses",
        sa.Column("total_po_price", sa.String(length=50), nullable=False, server_default=""),
    )
