from datetime import date

from app.services.import_.skipped_values import notes_with_skipped, skipped_value

TODAY = date(2026, 12, 11)


def test_describe_names_the_field_the_value_and_the_reason():
    item = skipped_value("License Metric", "node locked", "not recognised")
    assert item.describe() == 'skipped License Metric "node locked" (not recognised)'


def test_the_raw_value_can_be_withheld():
    item = skipped_value("Budget Owner Email", "a@b.com\nRCPT TO:<x>", "contains line breaks", repeat_raw=False)
    assert item.describe() == "skipped Budget Owner Email (contains line breaks)"


def test_control_characters_and_runs_of_whitespace_are_collapsed():
    item = skipped_value("Quantity", " 12\t\x00 seats \r\n", "not a number")
    assert item.raw == "12 seats"


def test_long_values_are_capped():
    item = skipped_value("Notes", "x" * 500, "not recognised")
    assert len(item.raw) == 120
    assert item.raw.endswith("…")


def test_a_line_per_value_is_added_after_existing_notes():
    items = [skipped_value("Quantity", "ten", "not a number"), skipped_value("Start Date", "soon", "not a date")]
    assert notes_with_skipped("Bought via reseller", items, TODAY) == (
        "Bought via reseller\n"
        'Import 2026-12-11: skipped Quantity "ten" (not a number)\n'
        'Import 2026-12-11: skipped Start Date "soon" (not a date)'
    )


def test_empty_notes_start_with_the_first_line():
    items = [skipped_value("Quantity", "ten", "not a number")]
    assert notes_with_skipped(None, items, TODAY) == 'Import 2026-12-11: skipped Quantity "ten" (not a number)'


def test_a_value_noted_on_an_earlier_import_is_not_added_again():
    items = [skipped_value("Quantity", "ten", "not a number")]
    earlier = notes_with_skipped("x", items, date(2026, 1, 2))
    assert notes_with_skipped(earlier, items, TODAY) == earlier


def test_no_skipped_values_leaves_notes_unchanged():
    assert notes_with_skipped(None, [], TODAY) is None
    assert notes_with_skipped("kept", [], TODAY) == "kept"
