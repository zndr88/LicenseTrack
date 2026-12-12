"""Values an import leaves out because LicenseTrack cannot use them.

A skipped value no longer blocks its row: the row imports without it and the
license's notes record what was left out, so nothing is lost silently.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date

_MAX_RAW = 120

NOT_RECOGNISED = "not recognised"
NOT_A_DATE = "not a date"
NOT_A_NUMBER = "not a number"
HAS_LINE_BREAKS = "contains line breaks"
UNKNOWN_CUSTOM_FIELD = "no such custom field"
END_DATE_SKIPPED_WARNING = (
    "End date could not be read: this license is imported without one and will not expire."
)


@dataclass(frozen=True)
class SkippedValue:
    label: str
    raw: str | None  # None when the value itself must not be repeated
    reason: str

    def describe(self) -> str:
        shown = f' "{self.raw}"' if self.raw else ""
        return f"skipped {self.label}{shown} ({self.reason})"


_LABEL_WORDS = {"po": "PO", "sku": "SKU", "url": "URL"}


def field_label(field_name: str) -> str:
    """The readable name of an import field: license_metric -> License Metric."""
    return " ".join(_LABEL_WORDS.get(word, word.capitalize()) for word in field_name.split("_"))


def skipped_value(label: str, raw: str, reason: str, *, repeat_raw: bool = True) -> SkippedValue:
    """Collapse whitespace, drop control characters and cap the copied text."""
    return SkippedValue(label, clean_raw(raw) if repeat_raw else None, reason)


def clean_raw(raw: str) -> str:
    """One line of printable text, at most _MAX_RAW characters."""
    clean = " ".join("".join(ch if ch.isprintable() else " " for ch in raw).split())
    if len(clean) > _MAX_RAW:
        clean = clean[: _MAX_RAW - 1] + "…"
    return clean


def notes_with_skipped(notes: str | None, skipped: list[SkippedValue], today: date) -> str | None:
    """Append one line per skipped value; a line already noted on any date is not repeated."""
    text = notes or ""
    for item in skipped:
        if f": {item.describe()}" in text:
            continue
        line = f"Import {today.isoformat()}: {item.describe()}"
        text = f"{text}\n{line}" if text else line
    return text or None
