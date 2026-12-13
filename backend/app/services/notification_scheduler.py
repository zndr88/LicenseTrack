import asyncio
import logging
from datetime import datetime, timedelta, timezone
from sqlalchemy import delete, select
from app.database import AsyncSessionLocal
from app.models.audit_log import AuditLog
from app.models.settings import GlobalSettings
from app.services.job_lock import DEFAULT_STALE_AFTER, run_locked_job
from app.services.notification_sender import run_daily_notifications
from app.services.license_retirement_service import retire_due_licenses
from app.services.maintenance_service import hand_over_due_maintenance
from app.services.pending_order_conversion_service import sweep_stale_evidence_transfers
from app.services.restore_maintenance import restore_maintenance
from app.services.webhook_service import dispatch_pending_webhooks

log = logging.getLogger(__name__)


# Per-job stale times for whole-job locks; jobs not listed use DEFAULT_STALE_AFTER.
JOB_LOCK_STALE_AFTER = {"scheduled_backup": timedelta(hours=3)}


async def _run_database_job(job, *, skipped=None, lock: str | None = None):
    """Run one scheduler workload unless database replacement is in progress.

    With *lock*, the workload also runs in only one app copy at a time
    (see app.services.job_lock); another copy holding it returns *skipped*.
    """
    if not await restore_maintenance.enter_background_job():
        return skipped
    try:
        if lock is None:
            return await job()
        return await run_locked_job(
            lock,
            job,
            skipped=skipped,
            stale_after=JOB_LOCK_STALE_AFTER.get(lock, DEFAULT_STALE_AFTER),
            # Looked up at call time so tests that patch the scheduler's
            # session factory also cover the lock.
            session_factory=AsyncSessionLocal,
        )
    finally:
        await restore_maintenance.leave_background_job()


def _seconds_until_hour(now: datetime, hour: int) -> float:
    """Return seconds from now until the next occurrence of the given hour (0-23)."""
    target = now.replace(hour=hour, minute=0, second=0, microsecond=0)
    if now >= target:
        target = target + timedelta(days=1)
    return (target - now).total_seconds()


async def _prune_audit_log(retention_days: int) -> None:
    """Delete AuditLog rows older than retention_days. Logs but never raises."""
    try:
        # Timezone-aware UTC: SQLite drops the offset when it stores and
        # compares, PostgreSQL compares in UTC. Same instant on both.
        cutoff = datetime.now(timezone.utc) - timedelta(days=retention_days)
        async with AsyncSessionLocal() as db:
            # Nothing here reads audit rows afterwards, so the session does not
            # need to re-check its loaded objects against the cutoff.
            await db.execute(
                delete(AuditLog).where(AuditLog.timestamp < cutoff).execution_options(synchronize_session=False)
            )
            await db.commit()
        log.info(f"Audit log pruned: entries older than {retention_days} days removed")
    except Exception as exc:
        log.error(f"Audit log pruning failed: {exc}", exc_info=True)


async def _write_backup_status(status: str) -> None:
    """Persist last_backup_status and last_backup_at to GlobalSettings."""
    try:
        async with AsyncSessionLocal() as db:
            result = await db.execute(select(GlobalSettings).where(GlobalSettings.id == 1))
            gs = result.scalar_one_or_none()
            if gs:
                gs.last_backup_status = status
                gs.last_backup_at = datetime.now(timezone.utc)
                await db.commit()
    except Exception as exc:
        log.error(f"Failed to persist backup status: {exc}", exc_info=True)


async def _run_backup(gs: GlobalSettings) -> None:
    """Run create_backup + prune_backups if backup is enabled. Logs but never raises."""
    if not gs.backup_enabled:
        return
    from app.services.backup_service import FileBackupUnavailableError, require_file_backup_support, run_routine_backup

    try:
        require_file_backup_support()
    except FileBackupUnavailableError:
        log.info("Scheduled backup skipped: in-app backups copy the SQLite file and this database is PostgreSQL.")
        return

    try:
        backup_location = str(gs.backup_location)
        backup_keep = int(gs.backup_keep)
        zip_path = await run_routine_backup(backup_location, backup_keep)
        log.info(f"Scheduled backup created: {zip_path}")
        await _write_backup_status("success")
        try:
            async with AsyncSessionLocal() as db:
                from app.services.audit_service import log_event

                await log_event(db, "system.scheduled_backup_succeeded", target_type="backup", target_label=zip_path.name, detail="outcome=success")
                await db.commit()
        except Exception:
            log.error("Scheduled backup success audit failed", exc_info=True)
    except Exception as exc:
        log.error(f"Scheduled backup failed: {exc}", exc_info=True)
        await _write_backup_status("failed")
        try:
            async with AsyncSessionLocal() as db:
                from app.services.audit_service import log_event

                await log_event(db, "system.scheduled_backup_failed", target_type="backup", detail="outcome=failure")
                await db.commit()
        except Exception:
            log.error("Scheduled backup failure audit failed", exc_info=True)


async def _run_initial_audit_prune() -> None:
    """Load retention settings and perform the startup prune without escaping errors."""
    try:
        async with AsyncSessionLocal() as db:
            result = await db.execute(select(GlobalSettings).where(GlobalSettings.id == 1))
            gs = result.scalar_one_or_none()
            retention_days = gs.audit_log_retention_days if gs else 90
        await _prune_audit_log(retention_days)
    except Exception as exc:
        log.error(f"Initial audit log prune failed: {exc}", exc_info=True)


async def _load_scheduler_settings() -> tuple[int, int, bool, int]:
    """Load scheduler settings, returning safe defaults when the database is unavailable."""
    try:
        async with AsyncSessionLocal() as db:
            result = await db.execute(select(GlobalSettings).where(GlobalSettings.id == 1))
            gs = result.scalar_one_or_none()
            return (
                gs.notification_send_hour if gs else 7,
                gs.backup_hour if gs else 2,
                gs.backup_enabled if gs else False,
                gs.audit_log_retention_days if gs else 90,
            )
    except Exception as exc:
        log.warning(f"Could not load scheduler settings from DB: {exc}. Using defaults.")
        return 7, 2, False, 90


async def _load_backup_settings() -> GlobalSettings | None:
    """Reload backup settings immediately before a scheduled backup."""
    try:
        async with AsyncSessionLocal() as db:
            result = await db.execute(select(GlobalSettings).where(GlobalSettings.id == 1))
            return result.scalar_one_or_none()
    except Exception as exc:
        log.error(f"Backup job failed to load settings: {exc}", exc_info=True)
        return None


# How long the supervisor waits before starting the scheduler loop again.
SCHEDULER_RESTART_DELAY_SECONDS = 60


async def supervise_scheduler(run=None) -> None:
    """Run the scheduler loop and start it again whenever it stops.

    Each job in the loop handles its own errors, but an error outside those
    handlers would otherwise end all scheduled work (alerts, retirements,
    webhook delivery, backups) until the application is restarted. Only
    cancellation, at shutdown, ends this function.
    """
    run = run or start_scheduler
    while True:
        try:
            await run()
            log.error(
                f"Scheduler loop ended unexpectedly; starting it again in {SCHEDULER_RESTART_DELAY_SECONDS} seconds"
            )
        except Exception as exc:
            log.error(
                f"Scheduler loop stopped on an unexpected error: {exc}. "
                f"Starting it again in {SCHEDULER_RESTART_DELAY_SECONDS} seconds",
                exc_info=True,
            )
        await asyncio.sleep(SCHEDULER_RESTART_DELAY_SECONDS)


async def start_scheduler():
    """Background loop that runs notifications, backups, and audit log pruning once per day."""
    log.info("Notification scheduler started")

    # Run initial audit log prune shortly after startup
    await asyncio.sleep(5)
    await _run_database_job(_run_initial_audit_prune)

    last_prune_day: int | None = None  # track calendar day of last prune

    while True:
        # Keep this cycle's due targets anchored before opportunistic work.
        # A slow webhook or evidence-transfer run must not skip a job whose
        # configured hour it crosses.
        now = datetime.now(timezone.utc)
        try:
            delivered_count = await _run_database_job(
                dispatch_pending_webhooks,
                skipped=0,
            )
            if delivered_count:
                log.info(f"Webhook dispatch attempted for {delivered_count} pending delivery record(s)")
        except Exception as exc:
            log.error(f"Webhook dispatch failed: {exc}", exc_info=True)

        try:
            swept_count = await _run_database_job(
                sweep_stale_evidence_transfers,
                skipped=0,
                lock="evidence_transfer_sweep",
            )
            if swept_count:
                log.info(f"Evidence transfer sweep attempted for {swept_count} order(s)")
        except Exception as exc:
            log.error(f"Evidence transfer sweep failed: {exc}", exc_info=True)

        try:
            async def run_retirements():
                async with AsyncSessionLocal() as db:
                    return await retire_due_licenses(db)

            retired_count = await _run_database_job(run_retirements, skipped=0, lock="license_retirement")
            if retired_count:
                log.info(f"Completed {retired_count} scheduled license retirement(s)")
        except Exception as exc:
            log.error(f"Scheduled license retirement failed: {exc}", exc_info=True)

        try:
            async def run_maintenance_hand_over():
                async with AsyncSessionLocal() as db:
                    return await hand_over_due_maintenance(db)

            handed_over = await _run_database_job(
                run_maintenance_hand_over,
                skipped=0,
                lock="maintenance_hand_over",
            )
            if handed_over:
                log.info(f"Handed over {handed_over} parent(s) to their next support record")
        except Exception as exc:
            log.error(f"Maintenance hand-over failed: {exc}", exc_info=True)

        scheduler_settings = await _run_database_job(_load_scheduler_settings)
        if scheduler_settings is None:
            await asyncio.sleep(1)
            continue
        send_hour, backup_hour, backup_enabled, retention_days = scheduler_settings

        # Sleep until whichever of the two jobs fires next
        notif_wait = _seconds_until_hour(now, send_hour)
        backup_wait = _seconds_until_hour(now, backup_hour) if backup_enabled else float("inf")
        wait_seconds = min(notif_wait, backup_wait)

        log.info(
            f"Next notification run in {notif_wait / 3600:.1f}h"
            + (f", next backup run in {backup_wait / 3600:.1f}h" if backup_enabled else "")
        )
        await asyncio.sleep(min(wait_seconds, 60))

        now_after = datetime.now(timezone.utc)

        # Run notifications if we're at or past the notification hour.
        # A startup after the configured hour catches up once today. The
        # persisted notification markers below prevent repeated attempts.
        notif_target = now.replace(hour=send_hour, minute=0, second=0, microsecond=0)
        if now_after >= notif_target:
            try:
                async def run_notifications():
                    async with AsyncSessionLocal() as db:
                        gs_notif = (
                            await db.execute(select(GlobalSettings).where(GlobalSettings.id == 1))
                        ).scalar_one_or_none()
                        today = now_after.date()
                        if gs_notif and gs_notif.last_notification_sent_date == today:
                            log.info("Notification run skipped - already sent successfully today")
                        elif gs_notif and gs_notif.last_notification_attempt_date == today:
                            # We already tried automatically today and it did not fully
                            # succeed. Do not auto-retry every loop iteration; leave the
                            # day open so an admin can retry via the manual trigger.
                            log.info(
                                "Notification run skipped - already attempted today without "
                                "success; use the manual trigger to retry"
                            )
                        else:
                            summary = await run_daily_notifications(db)
                            if summary.get("status") == "conflict":
                                log.info("Scheduled notification run skipped because another run is active")
                            elif summary.get("status") in {"success", "no_work", "skipped"}:
                                log.info(f"Notification run complete: {summary}")
                            else:
                                log.warning(
                                    f"Notification run had delivery failures, day left open for manual retry: {summary}"
                                )

                await _run_database_job(run_notifications)
            except Exception as exc:
                log.error(f"Notification run failed: {exc}", exc_info=True)

        # Run backup if enabled and we're at or past the backup hour
        if backup_enabled:
            backup_target = now.replace(hour=backup_hour, minute=0, second=0, microsecond=0)
            if now_after >= backup_target:
                async def run_backup():
                    gs_fresh = await _load_backup_settings()
                    if gs_fresh and (
                        gs_fresh.last_backup_at is None
                        or gs_fresh.last_backup_at.date() != now_after.date()
                    ):
                        await _run_backup(gs_fresh)

                try:
                    await _run_database_job(run_backup, lock="scheduled_backup")
                except Exception as exc:
                    # Claiming the job lock can fail (for example on a busy
                    # database) before the backup's own error handling starts.
                    log.error(f"Scheduled backup could not start: {exc}", exc_info=True)

        # Run audit log prune once per calendar day (at notification time or backup time)
        today_day = now_after.date().day
        if last_prune_day != today_day:
            pruned = await _run_database_job(
                lambda: _prune_audit_log(retention_days),
                skipped=False,
            )
            if pruned is not False:
                last_prune_day = today_day
