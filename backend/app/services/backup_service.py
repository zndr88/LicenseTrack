import asyncio
import glob
import json
import logging
import ntpath
import os
import shutil
import sqlite3
import stat
import tempfile
import time
import uuid
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path, PurePosixPath

from alembic import command as alembic_command
from alembic.config import Config as AlembicConfig
from alembic.script import ScriptDirectory

from app.config import settings as app_settings

logger = logging.getLogger("license_lifecycle.backup_service")

PORTFOLIO_STORAGE_DIRECTORIES = (
    "attachments",
    # Legacy roots remain supported so existing relative paths stay readable,
    # recoverable, and removable after adopting the unified attachments layout.
    "documents",
    "contracts",
    "sourcing_requests",
    "procurement_documents",
)
DATABASE_BACKUP_PREFIX = "license_lifecycle_backup_"
PORTFOLIO_RESET_ARCHIVE_PREFIX = "license_lifecycle_pre_portfolio_reset_"
RESTORE_SAFETY_ARCHIVE_PREFIX = "license_lifecycle_pre_document_restore_"
UNFINISHED_BACKUP_SUFFIX = ".partial"
UNFINISHED_BACKUP_MAX_AGE_SECONDS = 24 * 60 * 60
_routine_backup_lock = asyncio.Lock()

REQUIRED_RESTORE_TABLES = {
    "alembic_version",
    "users",
    "global_settings",
    "licenses",
    "audit_log",
}


class FileBackupUnavailableError(RuntimeError):
    """In-app backup and restore copy the SQLite database file; other databases have no such file."""


def require_file_backup_support() -> None:
    """Raise unless the configured database is a SQLite file this module can copy."""
    if not app_settings.DATABASE_URL.startswith("sqlite"):
        raise FileBackupUnavailableError(
            "This action copies the SQLite database file and is not available on PostgreSQL. "
            "Back up and restore the database with PostgreSQL's own tools."
        )


def get_db_path() -> Path:
    """Resolve the SQLite database file path from the DATABASE_URL env var."""
    require_file_backup_support()
    db_url = app_settings.DATABASE_URL
    raw = db_url.replace("sqlite+aiosqlite:///", "").replace("sqlite:///", "")
    return Path(raw).resolve()


def _remove_sqlite_sidecars(db_path: Path) -> None:
    """Delete the -wal and -shm companion files of *db_path* if present.

    Only call this when no connection to *db_path* is open: for the live
    database after the engine is disposed, or for a temporary copy that is
    being thrown away.
    """
    for suffix in ("-wal", "-shm"):
        Path(str(db_path) + suffix).unlink(missing_ok=True)


def _alembic_config(db_path: Path | None = None) -> AlembicConfig:
    backend_root = Path(__file__).resolve().parents[2]
    config = AlembicConfig(str(backend_root / "alembic.ini"))
    config.set_main_option("script_location", str(backend_root / "alembic"))
    if db_path is not None:
        config.attributes["database_url"] = f"sqlite:///{db_path.resolve().as_posix()}"
    return config


def current_schema_revision(db_path: Path | None = None) -> str | None:
    path = db_path or get_db_path()
    if not path.exists():
        return None
    connection = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        row = connection.execute("SELECT version_num FROM alembic_version LIMIT 2").fetchall()
        return row[0][0] if len(row) == 1 else None
    except sqlite3.DatabaseError:
        return None
    finally:
        connection.close()


def _known_schema_revisions() -> set[str]:
    return {revision.revision for revision in ScriptDirectory.from_config(_alembic_config()).walk_revisions()}


def validate_database_file(db_path: Path) -> str:
    """Validate SQLite integrity, required tables, and a known Alembic revision."""
    try:
        connection = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
        try:
            integrity_result = connection.execute("PRAGMA integrity_check").fetchone()
            if not integrity_result or integrity_result[0] != "ok":
                raise ValueError("Backup database failed SQLite integrity validation.")
            tables = {
                row[0]
                for row in connection.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table'"
                ).fetchall()
            }
            missing = REQUIRED_RESTORE_TABLES - tables
            if missing:
                raise ValueError(f"Backup database is missing required table(s): {', '.join(sorted(missing))}")
            revisions = connection.execute("SELECT version_num FROM alembic_version").fetchall()
            if len(revisions) != 1 or not revisions[0][0]:
                raise ValueError("Backup database has ambiguous or missing Alembic schema metadata.")
            revision = str(revisions[0][0])
        finally:
            connection.close()
    except ValueError:
        raise
    except (sqlite3.DatabaseError, OSError) as exc:
        raise ValueError("Backup database is not a valid SQLite database.") from exc

    if revision not in _known_schema_revisions():
        raise ValueError(f"Backup database uses an unknown or future Alembic revision: {revision}")
    return revision


def run_database_migrations(db_path: Path | None = None) -> None:
    """Bring a validated restored database to the current application head."""
    alembic_command.upgrade(_alembic_config(db_path), "head")


PRE_UPGRADE_DIRECTORY = "pre-upgrade"
PRE_RESTORE_DIRECTORY = "pre-restore"
PRE_RESTORE_KEEP = 3
# A snapshot is reused only by restarts shortly after it was taken (a crash loop).
PRE_UPGRADE_REUSE_WINDOW = timedelta(hours=24)
_SNAPSHOT_TIMESTAMP_FORMAT = "%Y%m%d_%H%M%S"
_SNAPSHOT_TIMESTAMP_GLOB = "[0-9]" * 8 + "_" + "[0-9]" * 6


def _copy_sqlite_database(source_path: Path, target_path: Path) -> None:
    """WAL-consistent copy via sqlite3's backup API. A failed copy leaves no partial file.

    The only place LicenseTrack copies a live SQLite database.
    """
    try:
        source = sqlite3.connect(str(source_path))
        try:
            destination = sqlite3.connect(str(target_path))
            try:
                source.backup(destination)
            finally:
                destination.close()
        finally:
            source.close()
    except BaseException:
        target_path.unlink(missing_ok=True)
        _remove_sqlite_sidecars(target_path)
        raise


def _take_safety_snapshot(db_path: Path, snapshot_dir: Path, name: str, *, keep: int, prune_glob: str) -> Path:
    """Copy *db_path* into *snapshot_dir*/*name* and keep the newest *keep*.

    Snapshots matching *prune_glob* beyond *keep* are removed, oldest first,
    but never the one just taken.
    """
    snapshot_dir.mkdir(exist_ok=True)
    target = snapshot_dir / name
    _copy_sqlite_database(db_path, target)
    snapshots = sorted(snapshot_dir.glob(prune_glob), key=lambda path: path.stat().st_mtime)
    for old in snapshots[: max(len(snapshots) - keep, 0)]:
        if old != target:
            old.unlink(missing_ok=True)
    return target


def _adopt_loose_pre_restore_copies(database_dir: Path, snapshot_dir: Path) -> None:
    """Move pre-restore copies that older versions left next to the database into the folder."""
    snapshot_dir.mkdir(exist_ok=True)
    for loose in database_dir.glob("*_pre_restore_*.db"):
        loose.replace(snapshot_dir / loose.name)


def _pre_upgrade_snapshots(snapshot_dir: Path, db_stem: str, revision: str = "*") -> list[Path]:
    """Snapshots named ``<stem>_pre_upgrade_<revision>_<YYYYmmdd_HHMMSS>.db``, oldest first."""
    revision_pattern = revision if revision == "*" else glob.escape(revision)
    pattern = f"{glob.escape(db_stem)}_pre_upgrade_{revision_pattern}_{_SNAPSHOT_TIMESTAMP_GLOB}.db"
    return sorted(snapshot_dir.glob(pattern), key=lambda path: path.stat().st_mtime)


def create_pre_migration_snapshot(keep: int = 3) -> Path | None:
    """Copy the SQLite database before startup migrations change its schema.

    Returns the path of the snapshot that protects the pending upgrade, or
    None when there is nothing to protect: a non-SQLite database, a new
    install, a schema already at head, or a schema revision this release does
    not know (for example after rolling back to an older image; Alembic then
    reports its own error).

    Restarts after a failed upgrade reuse the first snapshot: when snapshots
    for the current revision were taken within ``PRE_UPGRADE_REUSE_WINDOW``,
    no new copy is made and the oldest of those recent snapshots is returned,
    because it predates the crash loop and later copies could contain a
    half-run migration. An older snapshot for the same revision (for example
    from an upgrade that was rolled back weeks ago) is not reused; a fresh
    copy is taken so the rollback point includes recent work.
    Snapshots live in ``<database dir>/pre-upgrade``; the newest *keep* are
    kept, and the snapshot being returned is never pruned.
    """
    if not app_settings.DATABASE_URL.startswith("sqlite"):
        return None
    db_path = get_db_path()
    if not db_path.exists():
        return None
    current = current_schema_revision(db_path)
    head = ScriptDirectory.from_config(_alembic_config()).get_current_head()
    if current is None or current == head:
        return None
    if current not in _known_schema_revisions():
        logger.warning(
            "Database is at schema revision %s, which this release does not know; no pre-upgrade snapshot taken.",
            current,
        )
        return None

    snapshot_dir = db_path.parent / PRE_UPGRADE_DIRECTORY
    snapshot_dir.mkdir(exist_ok=True)
    now = time.time()
    window = PRE_UPGRADE_REUSE_WINDOW.total_seconds()
    recent = [
        path
        for path in _pre_upgrade_snapshots(snapshot_dir, db_path.stem, current)
        if now - path.stat().st_mtime <= window
    ]
    if recent:
        reused = recent[0]
        taken_at = reused.stat().st_mtime
        logger.warning(
            "Reusing pre-upgrade snapshot from %s (%d h old): %s",
            time.strftime("%Y-%m-%d %H:%M", time.localtime(taken_at)),
            int((now - taken_at) // 3600),
            reused,
        )
        return reused

    timestamp = datetime.now().strftime(_SNAPSHOT_TIMESTAMP_FORMAT)
    target = _take_safety_snapshot(
        db_path,
        snapshot_dir,
        f"{db_path.stem}_pre_upgrade_{current}_{timestamp}.db",
        keep=keep,
        prune_glob=f"{glob.escape(db_path.stem)}_pre_upgrade_*_{_SNAPSHOT_TIMESTAMP_GLOB}.db",
    )
    logger.info("Pre-upgrade database snapshot saved: %s", target)
    return target


def create_backup(backup_location: str) -> Path:
    """
    Create a WAL-safe consistent snapshot of the SQLite database in a timestamped
    .zip archive. Uses sqlite3.Connection.backup() so the snapshot is always
    internally consistent regardless of WAL state.

    Returns the path to the created zip file.
    Raises if the db file cannot be found, the backup dir cannot be created,
    or the resulting zip fails an integrity check.
    """
    db_path = get_db_path()
    if not db_path.exists():
        raise FileNotFoundError(f"Database file not found: {db_path}")

    backup_dir = Path(backup_location).resolve()
    backup_dir.mkdir(parents=True, exist_ok=True)

    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    zip_name = f"license_lifecycle_backup_{timestamp}.zip"
    zip_path = backup_dir / zip_name
    # The archive is written under a name that retention and the backup list
    # do not see, and only gets its real name after it has been verified.
    partial_path = backup_dir / f".{zip_name}{UNFINISHED_BACKUP_SUFFIX}"

    logger.info("Creating backup in %s", backup_location)

    # Capture a WAL-safe consistent snapshot via sqlite3.Connection.backup(),
    # then add the snapshot to the zip rather than the live .db file.
    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as tmp:
            tmp_path = Path(tmp.name)

        _copy_sqlite_database(db_path, tmp_path)

        with zipfile.ZipFile(partial_path, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.write(tmp_path, arcname=db_path.name)
            zf.writestr(
                "backup_manifest.json",
                json.dumps(
                    {
                        "archive_type": "database_backup",
                        "created_at": datetime.now(timezone.utc).isoformat(),
                        "application_version": __import__("app.version", fromlist=["APP_VERSION"]).APP_VERSION,
                        "schema_revision": current_schema_revision(db_path),
                        "database_file": db_path.name,
                    },
                    indent=2,
                    sort_keys=True,
                ),
            )

        # Verify the zip is not corrupted before giving it its real name.
        with zipfile.ZipFile(partial_path, "r") as verify_zf:
            bad_file = verify_zf.testzip()
        if bad_file is not None:
            raise RuntimeError(f"Backup integrity check failed: corrupt entry '{bad_file}'")
        os.replace(partial_path, zip_path)
    except BaseException:
        partial_path.unlink(missing_ok=True)
        raise
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)
            _remove_sqlite_sidecars(tmp_path)

    logger.info("Backup created: %s (%.1f KB)", zip_path.name, zip_path.stat().st_size / 1024)
    return zip_path


def _create_and_prune_backup(backup_location: str, keep: int) -> Path:
    zip_path = create_backup(backup_location)
    prune_backups(backup_location, keep)
    return zip_path


async def run_routine_backup(backup_location: str, keep: int) -> Path:
    """Create and prune a routine backup without blocking the async event loop."""
    async with _routine_backup_lock:
        return await asyncio.to_thread(
            _create_and_prune_backup,
            backup_location,
            keep,
        )


def _create_database_and_storage_archive(
    backup_location: str,
    storage_location: str,
    counts: dict[str, int],
    required_document_paths: list[str] | None = None,
    *,
    filename_prefix: str,
    archive_type: str,
) -> Path:
    db_path = get_db_path()
    if not db_path.exists():
        raise FileNotFoundError(f"Database file not found: {db_path}")

    backup_dir = Path(backup_location).resolve()
    backup_dir.mkdir(parents=True, exist_ok=True)
    storage_root = Path(storage_location).resolve()
    required_document_paths = required_document_paths or []

    for stored_path in required_document_paths:
        relative = Path(stored_path)
        unresolved_candidate = storage_root / relative
        candidate = unresolved_candidate.resolve()
        try:
            candidate.relative_to(storage_root)
        except ValueError:
            raise ValueError(f"Stored document path is outside the configured storage root: {stored_path}")
        if unresolved_candidate.is_symlink() or not candidate.is_file():
            raise FileNotFoundError(f"Stored document is unavailable for recovery archive: {stored_path}")

    timestamp = datetime.now(timezone.utc)
    filename_timestamp = timestamp.strftime("%Y%m%d_%H%M%S_%f")
    zip_path = backup_dir / f"{filename_prefix}{filename_timestamp}.zip"

    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as tmp:
            tmp_path = Path(tmp.name)

        _copy_sqlite_database(db_path, tmp_path)

        archived_files = 0
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.write(tmp_path, arcname=f"database/{db_path.name}")
            for directory_name in PORTFOLIO_STORAGE_DIRECTORIES:
                directory = (storage_root / directory_name).resolve()
                if directory.parent != storage_root or not directory.is_dir():
                    continue
                for stored_file in directory.rglob("*"):
                    if stored_file.is_symlink() or not stored_file.is_file():
                        continue
                    if stored_file.resolve() == zip_path:
                        continue
                    relative = stored_file.relative_to(storage_root)
                    zf.write(stored_file, arcname=f"storage/{relative.as_posix()}")
                    archived_files += 1

            manifest = {
                "archive_type": archive_type,
                "created_at": timestamp.isoformat(),
                "application_version": __import__("app.version", fromlist=["APP_VERSION"]).APP_VERSION,
                "schema_revision": current_schema_revision(db_path),
                "database_file": db_path.name,
                "portfolio_file_count": archived_files,
                "record_counts": counts,
                "required_document_count": len(set(required_document_paths)),
            }
            zf.writestr("portfolio_reset_manifest.json", json.dumps(manifest, indent=2, sort_keys=True))
    except Exception:
        zip_path.unlink(missing_ok=True)
        raise
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)
            _remove_sqlite_sidecars(tmp_path)

    with zipfile.ZipFile(zip_path, "r") as verify_zf:
        bad_file = verify_zf.testzip()
        if bad_file is not None:
            zip_path.unlink(missing_ok=True)
            raise RuntimeError(f"Reset archive integrity check failed: corrupt entry '{bad_file}'")

    logger.info(
        "Database-and-storage archive created: %s (%.1f KB)",
        zip_path.name,
        zip_path.stat().st_size / 1024,
    )
    return zip_path


def create_portfolio_reset_archive(
    backup_location: str,
    storage_location: str,
    counts: dict[str, int],
    required_document_paths: list[str] | None = None,
) -> Path:
    """
    Create a recovery archive before a portfolio reset.

    Unlike routine database backups, this archive contains both a WAL-safe
    SQLite snapshot and every file below LicenseTrack's managed portfolio
    storage directories. Configuration-only plugin storage is deliberately
    excluded because plugin configuration survives the reset.
    """
    return _create_database_and_storage_archive(
        backup_location,
        storage_location,
        counts,
        required_document_paths,
        filename_prefix=PORTFOLIO_RESET_ARCHIVE_PREFIX,
        archive_type="portfolio_reset_recovery",
    )


def create_document_restore_safety_archive(
    backup_location: str,
    storage_location: str,
    counts: dict[str, int],
    required_document_paths: list[str] | None = None,
) -> Path:
    """Capture the current database and managed documents before restoring both."""
    return _create_database_and_storage_archive(
        backup_location,
        storage_location,
        counts,
        required_document_paths,
        filename_prefix=RESTORE_SAFETY_ARCHIVE_PREFIX,
        archive_type="document_restore_safety",
    )


def inspect_backup_archive(zip_path: Path) -> dict:
    """Validate a backup zip and report its restore semantics."""
    try:
        with zipfile.ZipFile(zip_path, "r") as zf:
            bad_file = zf.testzip()
            if bad_file is not None:
                raise ValueError(f"Backup archive contains a corrupt entry: {bad_file}")
            db_files = [
                name
                for name in zf.namelist()
                if name.lower().endswith(".db")
                and PurePosixPath(name).parent in {PurePosixPath("."), PurePosixPath("database")}
            ]
            if len(db_files) != 1:
                if not db_files:
                    raise ValueError("No .db file found inside the backup zip.")
                raise ValueError("Backup archive contains multiple database candidates.")
            entry_name = db_files[0]
            entry_path = PurePosixPath(entry_name)
            if "\\" in entry_name or entry_path.is_absolute() or ".." in entry_path.parts:
                raise ValueError("Backup archive contains an unsafe database path.")
            if entry_path.name != entry_name and entry_path.parts[:-1] not in (("database",),):
                raise ValueError("Backup archive contains an unsupported database path.")

            with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as staged:
                staged_path = Path(staged.name)
                with zf.open(entry_name) as source:
                    shutil.copyfileobj(source, staged)
            try:
                schema_revision = validate_database_file(staged_path)
            finally:
                staged_path.unlink(missing_ok=True)
                _remove_sqlite_sidecars(staged_path)

            archive_type = "database_backup"
            manifest = {}
            manifest_name = (
                "portfolio_reset_manifest.json"
                if "portfolio_reset_manifest.json" in zf.namelist()
                else "backup_manifest.json"
            )
            if manifest_name in zf.namelist():
                try:
                    manifest = json.loads(zf.read(manifest_name))
                except (json.JSONDecodeError, UnicodeDecodeError) as exc:
                    raise ValueError("Backup archive manifest is invalid.") from exc
                if not isinstance(manifest, dict):
                    raise ValueError("Backup archive manifest is invalid.")
                archive_type = str(manifest.get("archive_type") or "")
                if archive_type not in {"database_backup", "portfolio_reset_recovery", "document_restore_safety"}:
                    raise ValueError("Backup archive type is not supported.")

            return {
                "archive_type": archive_type,
                "includes_documents": archive_type
                in {"portfolio_reset_recovery", "document_restore_safety"},
                "manifest": manifest,
                "schema_revision": schema_revision,
            }
    except zipfile.BadZipFile as exc:
        raise ValueError("File is not a valid zip archive.") from exc


def _enumerate_server_backup_archives(
    backup_location: str,
) -> list[tuple[Path, dict]]:
    """Return trusted archive paths and their inspected restore metadata."""
    backup_dir = Path(backup_location).resolve()
    if not backup_dir.is_dir():
        return []

    candidates = {
        *backup_dir.glob(f"{DATABASE_BACKUP_PREFIX}*.zip"),
        *backup_dir.glob(f"{PORTFOLIO_RESET_ARCHIVE_PREFIX}*.zip"),
        *backup_dir.glob(f"{RESTORE_SAFETY_ARCHIVE_PREFIX}*.zip"),
    }
    archives = []
    for path in candidates:
        if path.is_symlink() or not path.is_file() or path.parent.resolve() != backup_dir:
            continue
        try:
            info = inspect_backup_archive(path)
        except ValueError:
            logger.warning("Skipping invalid server backup archive: %s", path.name)
            continue
        archives.append(
            (
                path,
                {
                    "filename": path.name,
                    "size_bytes": path.stat().st_size,
                    "created_at": path.stat().st_mtime,
                    "archive_type": info["archive_type"],
                    "includes_documents": info["includes_documents"],
                },
            )
        )
    return sorted(archives, key=lambda item: item[1]["created_at"], reverse=True)


def list_server_backup_archives(backup_location: str) -> list[dict]:
    """List restorable archives from the configured server backup directory."""
    return [
        metadata
        for _path, metadata in _enumerate_server_backup_archives(backup_location)
    ]


def resolve_server_backup_archive(backup_location: str, filename: str) -> Path:
    """Resolve an exact allow-listed server archive filename without path access."""
    if (
        not filename
        or "\x00" in filename
        or ntpath.basename(filename) != filename
        or not filename.lower().endswith(".zip")
    ):
        raise ValueError("Invalid server backup filename.")
    for path, metadata in _enumerate_server_backup_archives(backup_location):
        if metadata["filename"] == filename:
            return path
    raise FileNotFoundError("Server backup archive was not found.")


def _is_readable_backup_archive(zip_path: Path) -> bool:
    """Return True when *zip_path* opens as a zip and holds a database file.

    A zip keeps its table of contents at the end of the file, so an archive
    that was cut off while being written fails here.
    """
    try:
        with zipfile.ZipFile(zip_path, "r") as zf:
            return any(name.lower().endswith(".db") for name in zf.namelist())
    except (OSError, zipfile.BadZipFile):
        return False


def _remove_stale_unfinished_backups(backup_dir: Path) -> None:
    """Delete unfinished backup files left behind by a process that was stopped."""
    cutoff = time.time() - UNFINISHED_BACKUP_MAX_AGE_SECONDS
    for leftover in backup_dir.glob(f".{DATABASE_BACKUP_PREFIX}*.zip{UNFINISHED_BACKUP_SUFFIX}"):
        try:
            if leftover.stat().st_mtime < cutoff:
                leftover.unlink(missing_ok=True)
        except OSError:
            logger.warning("Could not remove unfinished backup file %s", leftover.name)


def prune_backups(backup_location: str, keep: int) -> None:
    """Delete the oldest backups, keeping the most recent `keep` readable ones.

    A file that cannot be read as a backup does not count toward `keep`, so it
    can never push a good backup out. Such files are reported and left alone.
    """
    backup_dir = Path(backup_location).resolve()
    if not backup_dir.exists():
        return
    _remove_stale_unfinished_backups(backup_dir)
    backups = sorted(
        backup_dir.glob("license_lifecycle_backup_*.zip"),
        key=lambda p: p.stat().st_mtime,
    )
    readable = []
    for backup in backups:
        if _is_readable_backup_archive(backup):
            readable.append(backup)
        else:
            logger.warning(
                "Backup file %s in %s cannot be read and is not counted as a backup. Remove it by hand.",
                backup.name,
                backup_location,
            )
    to_delete = readable[:-keep] if keep > 0 else []
    for old in to_delete:
        old.unlink(missing_ok=True)
    if to_delete:
        logger.info("Pruned %d old backup(s) from %s", len(to_delete), backup_location)


def restore_backup(zip_path: Path) -> Path:
    """
    Replace the live database with the one inside the zip.
    Creates a safety snapshot of the current db first.
    """
    db_path = get_db_path()

    logger.warning("Restoring backup from %s - current DB will be overwritten", zip_path.name)

    staged_db = None
    with zipfile.ZipFile(zip_path, "r") as zf:
        db_files = [
            name
            for name in zf.namelist()
            if name.lower().endswith(".db")
            and PurePosixPath(name).parent in {PurePosixPath("."), PurePosixPath("database")}
        ]
        if not db_files:
            raise ValueError("No .db file found inside the backup zip.")
        entry_name = db_files[0]
        with tempfile.NamedTemporaryFile(
            suffix=".db",
            prefix=".restore-candidate-",
            dir=db_path.parent,
            delete=False,
        ) as staged_file:
            staged_db = Path(staged_file.name)
            with zf.open(entry_name) as source:
                shutil.copyfileobj(source, staged_file)

    try:
        validate_database_file(staged_db)
        run_database_migrations(staged_db)
        validate_database_file(staged_db)
    except ValueError:
        staged_db.unlink(missing_ok=True)
        _remove_sqlite_sidecars(staged_db)
        raise
    except Exception:
        logger.exception("Could not migrate the staged restore database")
        staged_db.unlink(missing_ok=True)
        _remove_sqlite_sidecars(staged_db)
        raise

    try:
        # Safety snapshot before overwrite: WAL-consistent, in its own folder,
        # newest PRE_RESTORE_KEEP kept.
        snapshot_dir = db_path.parent / PRE_RESTORE_DIRECTORY
        _adopt_loose_pre_restore_copies(db_path.parent, snapshot_dir)
        timestamp = datetime.now().strftime(_SNAPSHOT_TIMESTAMP_FORMAT)
        safety_copy = _take_safety_snapshot(
            db_path,
            snapshot_dir,
            f"{db_path.stem}_pre_restore_{timestamp}.db",
            keep=PRE_RESTORE_KEEP,
            prune_glob="*_pre_restore_*.db",
        )

        # Remove stale WAL and SHM files before replacing the database.
        # If these survive the file swap, SQLite replays them against the freshly
        # restored database on the next connection, silently corrupting it.
        _remove_sqlite_sidecars(db_path)
        staged_db.replace(db_path)
    finally:
        staged_db.unlink(missing_ok=True)
        _remove_sqlite_sidecars(staged_db)

    logger.info("Restore complete. Safety snapshot saved as %s", safety_copy)
    return safety_copy


def _safe_recovery_member(info: zipfile.ZipInfo) -> PurePosixPath:
    name = info.filename
    path = PurePosixPath(name)
    file_type = (info.external_attr >> 16) & 0o170000
    if (
        not name
        or "\\" in name
        or path.is_absolute()
        or ".." in path.parts
        or file_type == stat.S_IFLNK
    ):
        raise ValueError(f"Unsafe recovery archive entry: {name!r}")
    return path


def _stage_recovery_documents(zip_path: Path, storage_root: Path, token: str) -> Path:
    staging_root = storage_root / f".restore-staging-{token}"
    staging_root.mkdir(parents=False, exist_ok=False)
    try:
        with zipfile.ZipFile(zip_path, "r") as zf:
            for info in zf.infolist():
                path = _safe_recovery_member(info)
                if len(path.parts) < 2 or path.parts[0] != "storage":
                    continue
                if path.parts[1] not in PORTFOLIO_STORAGE_DIRECTORIES:
                    raise ValueError(f"Unsupported recovery storage directory: {path.parts[1]!r}")
                relative = Path(*path.parts[1:])
                target = (staging_root / relative).resolve()
                if os.path.commonpath([str(staging_root), str(target)]) != str(staging_root):
                    raise ValueError(f"Unsafe recovery archive entry: {info.filename!r}")
                if info.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info, "r") as source, target.open("wb") as destination:
                    shutil.copyfileobj(source, destination)
        return staging_root
    except Exception:
        shutil.rmtree(staging_root, ignore_errors=True)
        raise


def _restore_managed_documents(
    zip_path: Path,
    storage_location: str,
    safety_archive: Path,
) -> None:
    storage_root = Path(storage_location).resolve()
    storage_root.mkdir(parents=True, exist_ok=True)
    token = uuid.uuid4().hex
    staging_root = _stage_recovery_documents(zip_path, storage_root, token)
    moved_current: list[tuple[Path, Path]] = []
    installed_targets: list[Path] = []

    try:
        for directory_name in PORTFOLIO_STORAGE_DIRECTORIES:
            target = storage_root / directory_name
            current_backup = storage_root / f".restore-current-{token}-{directory_name}"
            staged = staging_root / directory_name
            if target.is_symlink():
                raise ValueError(f"Managed storage directory must not be a symlink: {directory_name}")
            if target.exists():
                target.rename(current_backup)
                moved_current.append((target, current_backup))
            if staged.exists():
                staged.rename(target)
                installed_targets.append(target)

        try:
            restore_backup(zip_path)
        except Exception:
            restore_backup(safety_archive)
            raise
    except Exception:
        for target in installed_targets:
            shutil.rmtree(target, ignore_errors=True)
        for target, current_backup in reversed(moved_current):
            if current_backup.exists():
                current_backup.rename(target)
        raise
    else:
        for _target, current_backup in moved_current:
            shutil.rmtree(current_backup, ignore_errors=True)
    finally:
        shutil.rmtree(staging_root, ignore_errors=True)


def restore_backup_archive(
    zip_path: Path,
    *,
    storage_location: str,
    safety_archive: Path | None = None,
) -> dict:
    """Restore a routine database backup or a database-and-document recovery archive."""
    info = inspect_backup_archive(zip_path)
    if not info["includes_documents"]:
        restore_backup(zip_path)
    else:
        if safety_archive is None:
            raise ValueError("A current database-and-document safety archive is required.")
        _restore_managed_documents(zip_path, storage_location, safety_archive)
    return {
        "archive_type": info["archive_type"],
        "restored_documents": info["includes_documents"],
        "schema_revision": info["schema_revision"],
    }


def document_storage_reconciliation(storage_location: str) -> dict[str, int]:
    """Report managed document metadata records against files currently on disk."""
    db_path = get_db_path()
    storage_root = Path(storage_location).resolve()
    counts = {
        "document_records": 0,
        "available_files": 0,
        "missing_files": 0,
        "unavailable_files": 0,
    }
    connection = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    try:
        for table in ("documents", "procurement_documents", "sourcing_quote_documents", "contract_documents"):
            try:
                rows = connection.execute(f"SELECT filename FROM {table}").fetchall()
            except sqlite3.DatabaseError:
                continue
            for (stored_path,) in rows:
                counts["document_records"] += 1
                try:
                    if not storage_root.is_dir():
                        counts["unavailable_files"] += 1
                        continue
                    candidate = (storage_root / str(stored_path)).resolve()
                    candidate.relative_to(storage_root)
                    if candidate.is_file():
                        counts["available_files"] += 1
                    else:
                        counts["missing_files"] += 1
                except (OSError, ValueError):
                    counts["unavailable_files"] += 1
    finally:
        connection.close()
    return counts
