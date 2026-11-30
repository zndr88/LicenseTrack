"""File-based backup features refuse databases that are not a SQLite file."""

import pytest

from app.config import settings
from app.services import backup_service, notification_scheduler

_POSTGRES = "postgresql+psycopg://u:p@db/licensetrack"


def test_database_file_path_is_refused_on_other_databases(monkeypatch):
    monkeypatch.setattr(settings, "DATABASE_URL", _POSTGRES)
    with pytest.raises(backup_service.FileBackupUnavailableError, match="PostgreSQL"):
        backup_service.get_db_path()


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("post", "/api/backup/trigger", None),
        ("post", "/api/backup/restore-server", {"filename": "license_lifecycle_backup_x.zip"}),
        ("post", "/api/operations/portfolio-reset", {"confirmation": "RESET PORTFOLIO"}),
    ],
)
async def test_file_backup_endpoints_answer_409_on_other_databases(
    test_app, auth_headers, monkeypatch, method, path, body
):
    if path.endswith("portfolio-reset"):
        from app.services.portfolio_reset_service import PORTFOLIO_RESET_CONFIRMATION

        body = {"confirmation": PORTFOLIO_RESET_CONFIRMATION}
    monkeypatch.setattr(settings, "DATABASE_URL", _POSTGRES)
    response = await test_app.request(method, path, headers=auth_headers, json=body)
    assert response.status_code == 409, response.text
    assert "PostgreSQL" in response.json()["detail"]


async def test_restore_upload_answers_409_on_other_databases(test_app, auth_headers, monkeypatch):
    monkeypatch.setattr(settings, "DATABASE_URL", _POSTGRES)
    response = await test_app.post(
        "/api/backup/restore", headers=auth_headers, files={"file": ("backup.zip", b"x", "application/zip")}
    )
    assert response.status_code == 409, response.text


async def test_scheduled_backup_is_skipped_on_other_databases(monkeypatch):
    class Settings:
        backup_enabled = True
        backup_location = "/nowhere"
        backup_keep = 3

    statuses: list[str] = []

    async def record(status):
        statuses.append(status)

    monkeypatch.setattr(settings, "DATABASE_URL", _POSTGRES)
    monkeypatch.setattr(notification_scheduler, "_write_backup_status", record)
    await notification_scheduler._run_backup(Settings())
    assert statuses == []  # neither "success" nor "failed": the backup did not run
