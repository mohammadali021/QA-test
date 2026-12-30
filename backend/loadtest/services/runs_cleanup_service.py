from __future__ import annotations

import logging
import threading
import time
from datetime import datetime, timedelta, timezone

from django.contrib.auth.models import User

from ..config_loader import DATA_DIR, load_config
from ..service_factory import ServiceContext

logger = logging.getLogger(__name__)

_cleanup_lock = threading.Lock()
_last_cleanup_at = 0.0
_CLEANUP_INTERVAL_SECONDS = 3600


def _parse_started_at(value: str) -> datetime | None:
    text = (value or "").strip()
    if not text:
        return None
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None


def purge_expired_runs_for_user(user: User) -> int:
    config = load_config(user)
    days = int(config.get("results_retention_days", 7))
    if days <= 0:
        return 0

    cutoff = datetime.now(timezone.utc) - timedelta(days=days)
    k6 = ServiceContext.for_user(user).k6()
    deleted = 0

    for run in k6.list_runs():
        if run.status == "running":
            continue
        started = _parse_started_at(run.started_at)
        if started is None:
            continue
        if started.tzinfo is None:
            started = started.replace(tzinfo=timezone.utc)
        if started >= cutoff:
            continue
        try:
            if k6.delete_run(run.run_id):
                deleted += 1
        except Exception:
            logger.exception("purge run %s user=%s failed", run.run_id, user.id)

    if deleted:
        logger.info("purged %s expired runs for user=%s (retention=%sd)", deleted, user.id, days)
    return deleted


def purge_expired_runs_all_users() -> int:
    users_dir = DATA_DIR / "users"
    if not users_dir.exists():
        return 0

    total = 0
    for entry in users_dir.iterdir():
        if not entry.is_dir() or not entry.name.isdigit():
            continue
        try:
            user = User.objects.get(pk=int(entry.name))
        except User.DoesNotExist:
            continue
        total += purge_expired_runs_for_user(user)
    return total


def maybe_purge_expired_runs() -> None:
    global _last_cleanup_at
    now = time.monotonic()
    if _last_cleanup_at > 0 and now - _last_cleanup_at < _CLEANUP_INTERVAL_SECONDS:
        return

    with _cleanup_lock:
        if _last_cleanup_at > 0 and now - _last_cleanup_at < _CLEANUP_INTERVAL_SECONDS:
            return
        try:
            purge_expired_runs_all_users()
        except Exception:
            logger.exception("runs retention purge failed")
        finally:
            _last_cleanup_at = time.monotonic()
