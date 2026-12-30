from __future__ import annotations

import json
import threading
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from ..config_loader import DATA_DIR

_JOBS_DIR = DATA_DIR / "login-jobs"
_TTL_SEC = 30 * 60
_file_lock = threading.Lock()


@dataclass
class LoginJob:
    job_id: str
    user_id: int
    status: str = "running"  # running | ok | error
    result: dict[str, Any] | None = None
    error: dict[str, Any] | None = None
    created_at: float = 0.0


def _job_path(job_id: str) -> Path:
    return _JOBS_DIR / f"{job_id}.json"


def _write_job(job: LoginJob) -> None:
    _JOBS_DIR.mkdir(parents=True, exist_ok=True)
    payload = {
        "job_id": job.job_id,
        "user_id": job.user_id,
        "status": job.status,
        "result": job.result,
        "error": job.error,
        "created_at": job.created_at,
    }
    path = _job_path(job.job_id)
    tmp = path.with_suffix(".tmp")
    with _file_lock:
        tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        tmp.replace(path)


def _read_job(job_id: str) -> LoginJob | None:
    path = _job_path(job_id)
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    return LoginJob(
        job_id=str(data.get("job_id") or job_id),
        user_id=int(data.get("user_id") or 0),
        status=str(data.get("status") or "running"),
        result=data.get("result"),
        error=data.get("error"),
        created_at=float(data.get("created_at") or 0),
    )


def _purge_expired() -> None:
    if not _JOBS_DIR.exists():
        return
    now = time.time()
    for path in _JOBS_DIR.glob("*.json"):
        try:
            age = now - path.stat().st_mtime
            if age > _TTL_SEC:
                path.unlink(missing_ok=True)
        except OSError:
            pass


def start_login_job(
    user_id: int,
    worker: Callable[[], dict[str, Any]],
    on_error: Callable[[BaseException], dict[str, Any]] | None = None,
) -> str:
    """Start login in the background — status is stored on disk so all gunicorn workers see it."""
    job_id = uuid.uuid4().hex
    job = LoginJob(job_id=job_id, user_id=user_id, created_at=time.time())
    _purge_expired()
    _write_job(job)

    def run() -> None:
        from django.db import close_old_connections

        close_old_connections()
        try:
            result = worker()
            done = LoginJob(
                job_id=job_id,
                user_id=user_id,
                status="ok",
                result=result,
                created_at=job.created_at,
            )
            _write_job(done)
        except BaseException as exc:  # noqa: BLE001
            payload = on_error(exc) if on_error else {"detail": str(exc)}
            failed = LoginJob(
                job_id=job_id,
                user_id=user_id,
                status="error",
                error=payload,
                created_at=job.created_at,
            )
            _write_job(failed)
        finally:
            close_old_connections()

    threading.Thread(target=run, daemon=True, name=f"login-job-{job_id[:8]}").start()
    return job_id


def get_login_job(job_id: str, user_id: int) -> LoginJob | None:
    _purge_expired()
    job = _read_job(job_id)
    if job is None or job.user_id != user_id:
        return None
    return job
