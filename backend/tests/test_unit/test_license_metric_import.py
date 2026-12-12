"""The importer reads the license metrics: names, common wordings and CALs."""

import csv
import io
import re
from pathlib import Path

import pytest

from app.models.license import LicenseMetric
from app.services import csv_importer
from app.services.csv_importer import parse_csv

FRONTEND_METRICS = Path(__file__).resolve().parents[3] / "frontend" / "src" / "constants" / "licenseData.js"


def _metric(raw: str) -> str:
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=["publisher_name", "software_description", "license_metric"])
    writer.writeheader()
    writer.writerow({"publisher_name": "Acme", "software_description": "Widget", "license_metric": raw})
    return parse_csv(buffer.getvalue().encode()).rows[0].license_metric


def test_importer_accepts_exactly_the_model_metrics():
    assert csv_importer._VALID_LICENSE_METRICS == {metric.value for metric in LicenseMetric}


def test_frontend_metric_list_matches_the_model():
    source = FRONTEND_METRICS.read_text(encoding="utf-8")
    block = re.search(r"export const LICENSE_METRICS = \[(.*?)\];", source, re.S).group(1)
    values = re.findall(r'value:\s*"([a-z_]+)"', block)
    assert values == [metric.value for metric in LicenseMetric]


def test_every_metric_fits_the_column():
    assert max(len(metric.value) for metric in LicenseMetric) <= 10


@pytest.mark.parametrize("metric", list(LicenseMetric))
def test_each_value_and_label_is_read(metric):
    assert _metric(metric.value) == metric.value


@pytest.mark.parametrize("raw,expected", [
    ("User CAL", "user_cal"),
    ("Device CAL", "device_cal"),
    ("Per Server", "per_server"),
    ("Server", "per_server"),
    ("Per Installation", "install"),
    ("Installation", "install"),
    ("Node locked", "install"),
    ("Node-lock", "install"),
    ("Named installation", "install"),
    ("Points / Credits", "points"),
    ("Credits", "points"),
    ("Core points", "points"),
    ("Processor points", "points"),
])
def test_new_metric_wordings(raw, expected):
    assert _metric(raw) == expected


_CAL_WORDINGS = [
    "{} CAL", "CAL: {}", "CAL ({})", "{}-CAL", "MS {} CAL", "Microsoft {} CAL",
    "Per {} CAL", "{} CALs", "RDS {} CAL", "{} Client Access License(s)",
]


@pytest.mark.parametrize("wording", _CAL_WORDINGS)
@pytest.mark.parametrize("kind,expected", [("User", "user_cal"), ("Device", "device_cal")])
def test_cal_wordings(wording, kind, expected):
    assert _metric(wording.format(kind.upper() if wording.startswith("{} CAL") else kind)) == expected


@pytest.mark.parametrize("raw", ["CAL", "MS CAL", "User/Device CAL"])
def test_a_cal_without_one_clear_kind_is_not_guessed(raw):
    # Not guessed: an unclear CAL falls back to Other / Unknown with the text kept.
    assert _metric(raw) == "other"


@pytest.mark.parametrize("raw,expected", [("Per User", "per_user"), ("Per Device", "per_device")])
def test_plain_user_and_device_stay_per_user_and_per_device(raw, expected):
    assert _metric(raw) == expected


def test_user_calendar_is_not_a_cal():
    assert _metric("User calendar") == "other"

