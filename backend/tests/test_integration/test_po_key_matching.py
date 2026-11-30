"""The same PO numbers match each other on every database."""

import pytest
from sqlalchemy import select

from app.models.license import License, LicenseMetric, LicenseType
from app.services.procurement_identity import normalize_po_number

# Each inner list is one PO written in different ways; the lists must not match each other.
SAME_PO = [
    ["PO-1001", "po-1001", "  PO-1001  "],
    ["Straße 7", "STRASSE 7", "strasse   7"],
    ["ΣΊΣΥΦΟΣ 1", "σίσυφος 1"],
    ["PO 77 X", "po\t77 x"],
]


def _license(po_number):
    return License(
        publisher_name="P",
        software_description="S",
        license_type=LicenseType.subscription,
        license_metric=LicenseMetric.per_user,
        quantity=1,
        po_number=po_number,
    )


async def test_every_spelling_of_a_po_is_found_by_its_key(db_session):
    for group in SAME_PO:
        for spelling in group:
            db_session.add(_license(spelling))
    await db_session.flush()

    for group in SAME_PO:
        key = normalize_po_number(group[0])
        found = (await db_session.scalars(select(License.po_number).where(License.po_key == key))).all()
        assert sorted(found) == sorted(group)


@pytest.mark.parametrize("group", SAME_PO)
def test_spellings_share_one_key(group):
    assert len({normalize_po_number(spelling) for spelling in group}) == 1
