"""join the 1.2.3 and 1.3.0 migrations

1.2.3 added c5a1e7d20b94 directly after ed0290d95ac3 on the 1.2 release line,
while 1.3.0 had already added 7c3e9a41b2d5 and b4d81f6a03c7 there. This
revision joins both, so a 1.2.3 database and a 1.3.0 development database both
upgrade to one head. It changes nothing in the schema.

Revision ID: d8e3f1a6c472
Revises: b4d81f6a03c7, c5a1e7d20b94
Create Date: 2026-12-12 12:05:00.000000

"""
from typing import Sequence, Union


# revision identifiers, used by Alembic.
revision: str = 'd8e3f1a6c472'
down_revision: Union[str, Sequence[str], None] = ('b4d81f6a03c7', 'c5a1e7d20b94')
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
