from __future__ import annotations

import json
import logging
import threading
import time
import uuid
from datetime import datetime, timezone
from typing import Any

from django.contrib.auth.models import User
from django.utils import timezone as dj_timezone

from ..config_loader import DATA_DIR
from ..run_labels import schedule_parent_label
from ..rules_storage import load_schedules, load_scenarios, save_schedules
from ..schemas import IntegrationScenario, RunChildResult, RunSummary
from ..service_factory import ServiceContext
from ..user_paths import UserPaths
from .scenario_service import run_scenario, touch_scenario_last_run, wait_for_run, scenario_wait_timeout_sec
from .setup_service import load_setup_by_id, run_setup, setup_wait_timeout_sec, context_vars_from_summary, touch_setup_last_run
from .playwright_auth_service import PlaywrightAuthService

logger = logging.getLogger(__name__)

_scheduler_lock = threading.Lock()
_scheduler_started = False
_SCHEDULE_TICK_SECONDS = 5
_SCHEDULE_GRACE_SECONDS = 90


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _slot_to_iso(slot: datetime) -> str:
    return slot.astimezone(timezone.utc).isoformat()


def schedule_timezone_name() -> str:
    return dj_timezone.get_current_timezone_name()


def _schedule_now() -> datetime:
    """Current time in server local timezone (Asia/Tehran) — same zone as UI hour picker."""
    return dj_timezone.localtime(dj_timezone.now())


def _parse_last_run(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def _normalize_cron_dt(dt: datetime, now: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=now.tzinfo)
    return dt.astimezone(now.tzinfo)


def _active_cron_slot(cron_expr: str, now: datetime) -> datetime | None:
    cron = cron_expr.strip()
    if not cron:
        return None
    try:
        from croniter import croniter
    except Exception:
        return None

    try:
        if croniter.match(cron, now):
            return now.replace(second=0, microsecond=0)

        prev = _normalize_cron_dt(croniter(cron, now).get_prev(datetime), now)
        delta = (now - prev).total_seconds()
        if 0 < delta <= _SCHEDULE_GRACE_SECONDS:
            return prev.replace(second=0, microsecond=0)
    except Exception:
        logger.exception("cron slot lookup failed cron=%s", cron)
    return None


def cron_next_run(cron_expr: str, now: datetime | None = None) -> datetime | None:
    cron = cron_expr.strip()
    if not cron:
        return None
    now = now or _schedule_now()
    try:
        from croniter import croniter

        nxt = _normalize_cron_dt(croniter(cron, now).get_next(datetime), now)
        return nxt.replace(second=0, microsecond=0)
    except Exception:
        logger.exception("cron next lookup failed cron=%s", cron)
        return None


def _cron_is_due(cron_expr: str, now: datetime, last_auto_slot_at: str | None) -> tuple[bool, datetime | None]:
    """Has the current slot not run yet? Manual run updates last_run_at, not last_auto_slot_at."""
    slot = _active_cron_slot(cron_expr, now)
    if slot is None:
        return False, None

    last = _parse_last_run(last_auto_slot_at)
    if last is not None:
        last = dj_timezone.localtime(last, timezone=now.tzinfo).replace(second=0, microsecond=0)
        if last >= slot:
            return False, None
    return True, slot


def job_timing(job: dict[str, Any], now: datetime | None = None) -> dict[str, Any]:
    now = now or _schedule_now()
    cron = str(job.get("cron") or "").strip()
    enabled = job.get("enabled", True)
    due, active_slot = _cron_is_due(cron, now, job.get("last_auto_slot_at")) if enabled and cron else (False, None)
    nxt = cron_next_run(cron, now) if enabled and cron else None
    ms_until = None
    if due:
        ms_until = 0
    elif nxt is not None:
        ms_until = max(0, int((nxt - now).total_seconds() * 1000))

    return {
        "id": job.get("id"),
        "enabled": enabled,
        "cron": cron,
        "next_run_at": nxt.isoformat() if nxt else None,
        "ms_until": ms_until,
        "is_due": due,
        "active_slot_at": active_slot.isoformat() if active_slot else None,
        "last_auto_slot_at": job.get("last_auto_slot_at"),
    }


def build_schedule_status(jobs: list[dict[str, Any]], now: datetime | None = None) -> dict[str, Any]:
    now = now or _schedule_now()
    return {
        "now": now.isoformat(),
        "timezone": schedule_timezone_name(),
        "tick_seconds": _SCHEDULE_TICK_SECONDS,
        "grace_seconds": _SCHEDULE_GRACE_SECONDS,
        "jobs": [job_timing(job, now) for job in jobs],
    }


def _run_result(*, status: str, run_id: str, summary: RunSummary, **extra: Any) -> dict[str, Any]:
    payload = {"status": status, "run_id": run_id, "run": summary.model_dump(), **extra}
    return payload


def _aggregate_schedule_status(runs: list[dict[str, Any]]) -> str:
    if not runs:
        return "skipped"
    statuses = {
        str((item.get("run") or {}).get("status") or item.get("status") or "")
        for item in runs
    }
    if statuses <= {"completed"}:
        return "completed"
    if "completed" in statuses:
        return "partial"
    if statuses & {"failed", "cancelled"}:
        return "failed"
    return "started"


def _child_status(value: str) -> str:
    if value in {"pending", "running", "completed", "failed", "cancelled"}:
        return value
    return "failed"


def _link_child_run_to_schedule(paths: UserPaths, child_run_id: str, parent_run_id: str) -> None:
    if not child_run_id:
        return
    meta_path = paths.runs_dir / child_run_id / "meta.json"
    if not meta_path.exists():
        return
    try:
        with meta_path.open(encoding="utf-8") as handle:
            data = json.load(handle)
        metrics = data.setdefault("metrics", {})
        metrics["parent_schedule_run_id"] = parent_run_id
        with meta_path.open("w", encoding="utf-8") as handle:
            json.dump(data, handle, ensure_ascii=False, indent=2)
    except (OSError, json.JSONDecodeError, TypeError):
        logger.exception("link child run %s to schedule %s failed", child_run_id, parent_run_id)


def _schedule_login_enabled(job: dict[str, Any]) -> bool:
    return job.get("login_before_run", True) is not False


def _login_failure_metrics(ctx: ServiceContext, exc: Exception, result: dict[str, Any] | None = None) -> dict[str, Any]:
    playwright_log = ""
    if result:
        playwright_log = str(result.get("playwright_log") or "")
    if not playwright_log:
        playwright_log = PlaywrightAuthService.read_log(ctx.paths)
    return {
        "login_failed": True,
        "login_error": str(exc),
        "playwright_log": playwright_log or None,
        "phase": "login",
    }


def _finalize_login_failure(
    user: User,
    job: dict[str, Any],
    *,
    parent_run_id: str,
    job_started_at: str,
    errors: list[str],
    login_metrics: dict[str, Any],
    ctx: ServiceContext,
) -> dict[str, Any]:
    if parent_run_id:
        parent = _load_schedule_parent(ctx, parent_run_id)
        if parent is not None:
            parent.status = "failed"
            parent.finished_at = _now_iso()
            parent.current_label = "خطا در ورود و سشن"
            parent.metrics = {**parent.metrics, **login_metrics, "errors": errors}
            _save_schedule_parent(ctx, parent)
            return _run_result(
                status="failed",
                run_id=parent.run_id,
                summary=parent,
                runs=[],
                errors=errors,
                scenario_count=0,
                run_ids=[],
            )

    parent = _build_schedule_parent_run(
        user,
        job,
        [],
        started_at=job_started_at,
        errors=errors,
        setup_runs=[],
    )
    parent.status = "failed"
    parent.metrics = {**parent.metrics, **login_metrics}
    _save_schedule_parent_run(ctx, parent)
    return _run_result(
        status="failed",
        run_id=parent.run_id,
        summary=parent,
        runs=[],
        errors=errors,
        scenario_count=0,
        run_ids=[],
    )


def _run_schedule_login(ctx: ServiceContext, *, parent_run_id: str = "") -> dict[str, Any]:
    _update_schedule_parent(
        ctx,
        parent_run_id,
        current_label="ورود و سشن",
        progress_current=0,
        phase="login",
    )
    result = ctx.auth().login(force=True)
    status = str(result.get("status") or "")
    if status not in {"ok", "cached"}:
        msg = str(result.get("message") or "ورود ناموفق")
        raise RuntimeError(msg)

    login_meta = {
        "login_status": status,
        "login_message": result.get("message"),
        "playwright_log": result.get("playwright_log"),
    }
    if parent_run_id:
        _update_schedule_parent(
            ctx,
            parent_run_id,
            progress_current=1,
            phase="setup",
            metrics_patch={"login": login_meta},
        )
    return result


def _create_schedule_parent_running(user: User, job: dict[str, Any]) -> RunSummary:
    scenario_ids = [str(sid) for sid in (job.get("scenario_ids") or []) if sid]
    setup_ids = [str(sid) for sid in (job.get("setup_ids") or []) if sid]
    login_before = _schedule_login_enabled(job)
    job_label = (job.get("label") or "وظیفه بدون نام").strip()
    parent_run_id = uuid.uuid4().hex[:12]
    paths = UserPaths.for_user(user)
    by_id = {str(s.get("id")): s for s in load_scenarios(paths) if s.get("id")}

    children: list[RunChildResult] = []
    for index, scenario_id in enumerate(scenario_ids, start=1):
        raw = by_id.get(scenario_id) or {}
        scenario_label = str(raw.get("label") or scenario_id or f"سناریo {index}")
        children.append(
            RunChildResult(
                index=index,
                service_id=scenario_id,
                path="",
                method="",
                label=scenario_label,
                status="pending",
            )
        )

    total_phases = (1 if login_before else 0) + len(setup_ids) + len(scenario_ids)
    if login_before:
        initial_phase = "login"
        initial_label = "ورود و سشن"
    elif setup_ids:
        initial_phase = "setup"
        initial_label = "شروع…"
    else:
        initial_phase = "scenarios"
        initial_label = "شروع…"

    return RunSummary(
        run_id=parent_run_id,
        run_type="schedule",
        status="running",
        username=user.username,
        test_id=f"schedule-{parent_run_id[:8]}",
        label=schedule_parent_label(job_label),
        started_at=_now_iso(),
        progress_total=max(1, total_phases),
        progress_current=0,
        current_label=initial_label,
        metrics={
            "source": "schedule",
            "tool": "schedule",
            "schedule_id": str(job.get("id") or ""),
            "schedule_label": job_label,
            "setup_ids": setup_ids,
            "login_before_run": login_before,
            "phase": initial_phase,
        },
        children=children,
    )


def _load_schedule_parent(ctx: ServiceContext, parent_run_id: str) -> RunSummary | None:
    if not parent_run_id:
        return None
    return ctx.k6().get_run(parent_run_id)


def _save_schedule_parent(ctx: ServiceContext, summary: RunSummary) -> None:
    ctx.k6()._save_run(summary)


def _update_schedule_parent(
    ctx: ServiceContext,
    parent_run_id: str,
    *,
    current_label: str | None = None,
    progress_current: int | None = None,
    phase: str | None = None,
    metrics_patch: dict[str, Any] | None = None,
    child_index: int | None = None,
    child_status: str | None = None,
    child_metrics_patch: dict[str, Any] | None = None,
) -> None:
    parent = _load_schedule_parent(ctx, parent_run_id)
    if parent is None:
        return
    if current_label is not None:
        parent.current_label = current_label
    if progress_current is not None:
        parent.progress_current = progress_current
    if phase is not None:
        parent.metrics = {**parent.metrics, "phase": phase}
    if metrics_patch:
        parent.metrics = {**parent.metrics, **metrics_patch}
    if child_index is not None and 0 <= child_index < len(parent.children):
        child = parent.children[child_index]
        updates: dict[str, Any] = {}
        if child_status is not None:
            updates["status"] = child_status
        child_metrics = dict(child.metrics or {})
        if child_metrics_patch:
            child_metrics.update(child_metrics_patch)
            updates["metrics"] = child_metrics
        parent.children[child_index] = child.model_copy(update=updates)
    _save_schedule_parent(ctx, parent)


def _poll_scenario_run_for_parent(
    ctx: ServiceContext,
    paths: UserPaths,
    parent_run_id: str,
    scenario_run_id: str,
    child_index: int,
    *,
    timeout_sec: int,
) -> RunSummary | None:
    import time

    deadline = time.monotonic() + max(1, timeout_sec)
    last_label = ""
    while time.monotonic() < deadline:
        nested = ctx.k6().get_run(scenario_run_id)
        if nested is not None:
            label = nested.current_label or last_label
            if label and label != last_label:
                last_label = label
            _update_schedule_parent(
                ctx,
                parent_run_id,
                current_label=label or None,
                metrics_patch={"live_run": nested.model_dump()},
                child_index=child_index,
                child_status="running",
            )
            if nested.status not in {"running", "pending"}:
                _update_schedule_parent(
                    ctx,
                    parent_run_id,
                    metrics_patch={"live_run": None},
                    child_index=child_index,
                    child_status=nested.status,
                    child_metrics_patch={"nested_run": nested.model_dump(), "scenario_run_id": scenario_run_id},
                )
                return nested
        time.sleep(0.5)
    return ctx.k6().get_run(scenario_run_id)


def _run_schedule_setups(
    ctx: ServiceContext,
    job: dict[str, Any],
    *,
    parent_run_id: str = "",
    progress_offset: int = 0,
) -> tuple[dict[str, str], list[RunSummary]]:
    setup_ids = [str(sid) for sid in (job.get("setup_ids") or []) if sid]
    if not setup_ids:
        return {}, []

    schedule_id = str(job.get("id") or "")
    merged_vars: dict[str, str] = {}
    setup_runs: list[RunSummary] = []

    for index, setup_id in enumerate(setup_ids):
        setup = load_setup_by_id(ctx.paths, setup_id)
        if setup is None:
            raise ValueError(f"Setup پیدا نشد: {setup_id}")
        setup_label = (setup.label or setup_id).strip()
        _update_schedule_parent(
            ctx,
            parent_run_id,
            current_label=f"Setup · {setup_label}",
            progress_current=progress_offset + index,
            phase="setup",
        )
        vars_part, setup_run = _run_schedule_setup_with_live_parent(
            ctx,
            setup,
            parent_run_id=parent_run_id,
            schedule_id=schedule_id,
            completed_runs=setup_runs,
        )
        merged_vars.update(vars_part)
        setup_runs.append(setup_run)
        touch_setup_last_run(ctx.paths, setup_id, setup_run.run_id)
        _update_schedule_parent(
            ctx,
            parent_run_id,
            progress_current=progress_offset + index + 1,
            metrics_patch={
                "setup_runs": [item.model_dump() for item in setup_runs],
                "extracted_vars": merged_vars,
            },
        )

    return merged_vars, setup_runs


def _run_schedule_setup_with_live_parent(
    ctx: ServiceContext,
    setup: IntegrationSetup,
    *,
    parent_run_id: str,
    schedule_id: str,
    completed_runs: list[RunSummary],
) -> tuple[dict[str, str], RunSummary]:
    result = run_setup(ctx, setup, source="schedule", schedule_id=schedule_id)
    run_id = str(result.get("run_id") or "")
    if not run_id:
        raise RuntimeError("اجرای Setup شروع نشد")

    deadline = time.monotonic() + setup_wait_timeout_sec(setup, ctx.config)
    finished: RunSummary | None = None
    while time.monotonic() < deadline:
        nested = ctx.k6().get_run(run_id)
        if nested is not None:
            snapshots = [item.model_dump() for item in completed_runs] + [nested.model_dump()]
            _update_schedule_parent(
                ctx,
                parent_run_id,
                metrics_patch={"setup_runs": snapshots},
            )
            if nested.status not in {"running", "pending"}:
                finished = nested
                break
        time.sleep(0.5)

    if finished is None:
        finished = ctx.k6().get_run(run_id)
    if finished is None:
        raise RuntimeError("Setup در زمان مجاز تمام نشد")
    if finished.status != "completed":
        raise RuntimeError(f"Setup ناموفق بود — وضعیت: {finished.status}")
    return context_vars_from_summary(finished), finished


def _build_schedule_parent_run(
    user: User,
    job: dict[str, Any],
    runs: list[dict[str, Any]],
    *,
    started_at: str,
    errors: list[str],
    setup_runs: list[RunSummary] | None = None,
) -> RunSummary:
    job_label = (job.get("label") or "وظیفه بدون نام").strip()
    parent_run_id = uuid.uuid4().hex[:12]
    children: list[RunChildResult] = []

    for index, item in enumerate(runs, start=1):
        run_data = item.get("run") if isinstance(item.get("run"), dict) else {}
        scenario_id = str(item.get("scenario_id") or "")
        scenario_label = str(item.get("scenario_label") or scenario_id or f"سناریو {index}")
        child_run_id = str(item.get("run_id") or "")
        status = _child_status(str(item.get("status") or run_data.get("status") or "failed"))

        children.append(
            RunChildResult(
                index=index,
                service_id=scenario_id,
                path=child_run_id,
                method=str(run_data.get("run_type") or ""),
                label=scenario_label,
                status=status,  # type: ignore[arg-type]
                started_at=run_data.get("started_at"),
                finished_at=run_data.get("finished_at"),
                elapsed_seconds=run_data.get("elapsed_seconds"),
                metrics={
                    "nested_run": run_data,
                    "scenario_id": scenario_id,
                    "scenario_run_id": child_run_id,
                },
                log=str(run_data.get("label") or scenario_label),
            )
        )

    completed = sum(1 for child in children if child.status == "completed")
    failed = sum(1 for child in children if child.status in {"failed", "cancelled"})
    total = len(children)
    overall_status = "completed" if failed == 0 else "failed"

    finished_at = _now_iso()
    try:
        elapsed = max(
            0.0,
            (
                datetime.fromisoformat(finished_at.replace("Z", "+00:00"))
                - datetime.fromisoformat(started_at.replace("Z", "+00:00"))
            ).total_seconds(),
        )
    except ValueError:
        elapsed = sum(float(child.elapsed_seconds or 0) for child in children)

    return RunSummary(
        run_id=parent_run_id,
        run_type="schedule",
        status=overall_status,  # type: ignore[arg-type]
        username=user.username,
        test_id=f"schedule-{parent_run_id[:8]}",
        label=schedule_parent_label(job_label),
        started_at=started_at,
        finished_at=finished_at,
        elapsed_seconds=elapsed,
        progress_current=total,
        progress_total=total,
        metrics={
            "source": "schedule",
            "tool": "schedule",
            "schedule_id": str(job.get("id") or ""),
            "schedule_label": job_label,
            "setup_ids": [str(sid) for sid in (job.get("setup_ids") or []) if sid],
            "setup_runs": [item.model_dump() for item in (setup_runs or [])],
            "child_run_ids": [str(item.get("run_id") or "") for item in runs if item.get("run_id")],
            "passed": completed,
            "failed": failed,
            "total": total,
            "errors": errors,
        },
        children=children,
    )


def _save_schedule_parent_run(ctx: ServiceContext, summary: RunSummary) -> None:
    ctx.k6()._save_run(summary)


def _run_scenario_job(user: User, job: dict[str, Any], *, parent_run_id: str = "") -> dict[str, Any]:
    scenario_ids = [str(sid) for sid in (job.get("scenario_ids") or []) if sid]
    if not scenario_ids:
        return {"status": "skipped", "message": "حداقل یک سناریو انتخاب کنید", "run_id": "", "run": None}

    ctx = ServiceContext.for_user(user)
    paths = UserPaths.for_user(user)
    by_id = {str(s.get("id")): s for s in load_scenarios(paths) if s.get("id")}
    job_started_at = _now_iso()

    runs: list[dict[str, Any]] = []
    errors: list[str] = []
    schedule_setup_runs: list[RunSummary] = []
    preset_vars: dict[str, str] = {}
    login_before = _schedule_login_enabled(job)
    progress_offset = 0

    if login_before:
        try:
            _run_schedule_login(ctx, parent_run_id=parent_run_id)
            progress_offset = 1
        except Exception as exc:
            errors.append(f"ورود و سشن: {exc}")
            logger.exception("schedule login failed for job %s", job.get("id"))
            login_metrics = _login_failure_metrics(ctx, exc)
            return _finalize_login_failure(
                user,
                job,
                parent_run_id=parent_run_id,
                job_started_at=job_started_at,
                errors=errors,
                login_metrics=login_metrics,
                ctx=ctx,
            )

    try:
        preset_vars, schedule_setup_runs = _run_schedule_setups(
            ctx,
            job,
            parent_run_id=parent_run_id,
            progress_offset=progress_offset,
        )
    except Exception as exc:
        errors.append(f"Setup: {exc}")
        logger.exception("schedule setup failed for job %s", job.get("id"))
        if parent_run_id:
            parent = _load_schedule_parent(ctx, parent_run_id)
            if parent is not None:
                parent.status = "failed"
                parent.finished_at = _now_iso()
                parent.metrics = {
                    **parent.metrics,
                    "errors": errors,
                    "setup_runs": [item.model_dump() for item in schedule_setup_runs],
                }
                _save_schedule_parent(ctx, parent)
                for setup_run in schedule_setup_runs:
                    _link_child_run_to_schedule(paths, setup_run.run_id, parent.run_id)
                return _run_result(
                    status="failed",
                    run_id=parent.run_id,
                    summary=parent,
                    runs=runs,
                    errors=errors,
                    scenario_count=0,
                    run_ids=[],
                )
        parent = _build_schedule_parent_run(
            user,
            job,
            runs,
            started_at=job_started_at,
            errors=errors,
            setup_runs=schedule_setup_runs,
        )
        _save_schedule_parent_run(ctx, parent)
        for setup_run in schedule_setup_runs:
            _link_child_run_to_schedule(paths, setup_run.run_id, parent.run_id)
        return _run_result(
            status="failed",
            run_id=parent.run_id,
            summary=parent,
            runs=runs,
            errors=errors,
            scenario_count=0,
            run_ids=[],
        )

    setup_phase_count = len(job.get("setup_ids") or [])

    for child_index, scenario_id in enumerate(scenario_ids):
        raw = by_id.get(scenario_id)
        if not raw:
            errors.append(f"سناریو {scenario_id} پیدا نشد")
            continue
        try:
            scenario = IntegrationScenario(**raw)
            _update_schedule_parent(
                ctx,
                parent_run_id,
                current_label=f"سناریو · {scenario.label or scenario_id}",
                progress_current=progress_offset + setup_phase_count + child_index,
                phase="scenarios",
                child_index=child_index,
                child_status="running",
            )
            result = run_scenario(
                ctx,
                scenario,
                source="schedule",
                schedule_id=str(job.get("id") or ""),
                preset_context_vars=preset_vars or None,
                preset_setup_runs=schedule_setup_runs or None,
            )
            run_id = str(result.get("run_id") or "")
            if parent_run_id and run_id:
                finished = _poll_scenario_run_for_parent(
                    ctx,
                    paths,
                    parent_run_id,
                    run_id,
                    child_index,
                    timeout_sec=scenario_wait_timeout_sec(scenario, ctx.config),
                )
            else:
                finished = wait_for_run(
                    paths,
                    run_id,
                    timeout_sec=scenario_wait_timeout_sec(scenario, ctx.config),
                )
            if finished is not None:
                touch_scenario_last_run(paths, scenario_id, finished.run_id)
                run_payload = finished.model_dump()
                run_status = finished.status
            else:
                errors.append(f"{scenario.label or scenario_id}: تایم‌اوت انتظار پایان اجرا")
                run_payload = result.get("run")
                run_status = str((run_payload or {}).get("status") or "failed")

            runs.append(
                {
                    "scenario_id": scenario_id,
                    "scenario_label": scenario.label,
                    "run_id": run_id,
                    "status": run_status,
                    "run": run_payload,
                }
            )

            if run_status in {"failed", "cancelled"} and scenario.stop_on_failure:
                errors.append(f"{scenario.label or scenario_id}: متوقف شد — stop_on_failure")
                break
        except Exception as exc:
            errors.append(f"{scenario_id}: {exc}")
            logger.exception("schedule scenario failed %s", scenario_id)
            if raw and raw.get("stop_on_failure", True):
                break

    if not runs:
        if parent_run_id:
            parent = _load_schedule_parent(ctx, parent_run_id)
            if parent is not None:
                parent.status = "failed"
                parent.finished_at = _now_iso()
                parent.metrics = {**parent.metrics, "errors": errors}
                _save_schedule_parent(ctx, parent)
                return _run_result(
                    status="skipped",
                    run_id=parent.run_id,
                    summary=parent,
                    runs=runs,
                    errors=errors,
                    scenario_count=0,
                    run_ids=[],
                )
        return {
            "status": "skipped",
            "message": " · ".join(errors) if errors else "سناریوی معتبر نیست",
            "run_id": "",
            "run": None,
            "errors": errors,
        }

    if parent_run_id:
        parent = _load_schedule_parent(ctx, parent_run_id)
        if parent is not None:
            completed = sum(1 for child in parent.children if child.status == "completed")
            failed_count = sum(1 for child in parent.children if child.status in {"failed", "cancelled"})
            parent.status = "completed" if failed_count == 0 else "failed"
            parent.finished_at = _now_iso()
            parent.progress_current = parent.progress_total
            parent.current_label = ""
            parent.metrics = {
                **parent.metrics,
                "child_run_ids": [str(item.get("run_id") or "") for item in runs if item.get("run_id")],
                "setup_runs": [item.model_dump() for item in schedule_setup_runs],
                "passed": completed,
                "failed": failed_count,
                "total": len(parent.children),
                "errors": errors,
                "live_run": None,
            }
            try:
                parent.elapsed_seconds = max(
                    0.0,
                    (
                        datetime.fromisoformat(parent.finished_at.replace("Z", "+00:00"))
                        - datetime.fromisoformat(parent.started_at.replace("Z", "+00:00"))
                    ).total_seconds(),
                )
            except ValueError:
                pass
            _save_schedule_parent(ctx, parent)
            for child_run_id in parent.metrics.get("child_run_ids") or []:
                _link_child_run_to_schedule(paths, str(child_run_id), parent.run_id)
            for setup_run in schedule_setup_runs:
                _link_child_run_to_schedule(paths, setup_run.run_id, parent.run_id)
            return _run_result(
                status=_aggregate_schedule_status(runs),
                run_id=parent.run_id,
                summary=parent,
                runs=runs,
                errors=errors,
                scenario_count=len(runs),
                run_ids=[str(item.get("run_id") or "") for item in runs if item.get("run_id")],
            )

    parent = _build_schedule_parent_run(
        user,
        job,
        runs,
        started_at=job_started_at,
        errors=errors,
        setup_runs=schedule_setup_runs,
    )
    for child_run_id in parent.metrics.get("child_run_ids") or []:
        _link_child_run_to_schedule(paths, str(child_run_id), parent.run_id)
    for setup_run in schedule_setup_runs:
        _link_child_run_to_schedule(paths, setup_run.run_id, parent.run_id)
    _save_schedule_parent_run(ctx, parent)

    return _run_result(
        status=_aggregate_schedule_status(runs),
        run_id=parent.run_id,
        summary=parent,
        runs=runs,
        errors=errors,
        scenario_count=len(runs),
        run_ids=[str(item.get("run_id") or "") for item in runs if item.get("run_id")],
    )


def _run_scenario_job_thread(user: User, job: dict[str, Any], parent_run_id: str) -> None:
    paths = UserPaths.for_user(user)
    try:
        result = _run_scenario_job(user, job, parent_run_id=parent_run_id)
    except Exception as exc:
        logger.exception("schedule job thread failed %s", job.get("id"))
        ctx = ServiceContext.for_user(user)
        parent = _load_schedule_parent(ctx, parent_run_id)
        if parent is not None:
            parent.status = "failed"
            parent.finished_at = _now_iso()
            parent.metrics = {**parent.metrics, "errors": [str(exc)]}
            _save_schedule_parent(ctx, parent)
        result = {
            "status": "failed",
            "run_id": parent_run_id,
            "errors": [str(exc)],
        }
    _touch_schedule_last_run(paths, str(job.get("id") or ""), result)


def execute_schedule_job(user: User, job: dict[str, Any]) -> dict[str, Any]:
    parent = _create_schedule_parent_running(user, job)
    ctx = ServiceContext.for_user(user)
    _save_schedule_parent(ctx, parent)
    threading.Thread(
        target=_run_scenario_job_thread,
        args=(user, job, parent.run_id),
        daemon=True,
        name=f"schedule-job-{parent.run_id[:8]}",
    ).start()
    return _run_result(
        status="running",
        run_id=parent.run_id,
        summary=parent,
        runs=[],
        errors=[],
        scenario_count=0,
        run_ids=[],
    )


def execute_schedule_job_sync(user: User, job: dict[str, Any]) -> dict[str, Any]:
    """Synchronous run — for the internal scheduler."""
    return _run_scenario_job(user, job)


def _touch_schedule_last_run(paths: UserPaths, job_id: str, result: dict[str, Any]) -> None:
    if not job_id:
        return
    schedules = load_schedules(paths)
    changed = False
    for job in schedules:
        if job.get("id") == job_id:
            job["last_run_at"] = _now_iso()
            job["last_result"] = {k: v for k, v in result.items() if k != "run"}
            job["last_status"] = result.get("status", "unknown")
            changed = True
            break
    if changed:
        save_schedules(paths, schedules)


def run_schedule_job(user: User, job: dict[str, Any], *, async_start: bool = True) -> dict[str, Any]:
    if async_start:
        result = execute_schedule_job(user, job)
    else:
        result = execute_schedule_job_sync(user, job)
        paths = UserPaths.for_user(user)
        _touch_schedule_last_run(paths, str(job.get("id") or ""), result)
    return result


def _process_user_schedules(user_id: int) -> None:
    try:
        user = User.objects.get(pk=user_id)
    except User.DoesNotExist:
        return
    paths = UserPaths.for_user(user)
    schedules = load_schedules(paths)
    if not schedules:
        return
    now = _schedule_now()
    changed = False
    for job in schedules:
        if not job.get("enabled", True):
            continue
        cron = job.get("cron", "").strip()
        if not cron:
            continue
        due, slot = _cron_is_due(cron, now, job.get("last_auto_slot_at"))
        if not due or slot is None:
            continue
        try:
            result = execute_schedule_job_sync(user, job)
            job["last_run_at"] = _now_iso()
            job["last_auto_slot_at"] = _slot_to_iso(slot)
            job["last_result"] = {k: v for k, v in result.items() if k != "run"}
            job["last_status"] = result.get("status", "unknown")
            changed = True
            logger.info(
                "schedule %s user=%s slot=%s result=%s",
                job.get("id"),
                user_id,
                slot.isoformat(),
                result.get("status"),
            )
        except Exception as exc:
            job["last_run_at"] = _now_iso()
            job["last_auto_slot_at"] = _slot_to_iso(slot)
            job["last_result"] = {"status": "error", "message": str(exc)}
            job["last_status"] = "error"
            changed = True
            logger.exception("schedule failed %s", job.get("id"))
    if changed:
        save_schedules(paths, schedules)


def tick_all_schedules() -> None:
    from .runs_cleanup_service import maybe_purge_expired_runs

    maybe_purge_expired_runs()
    users_dir = DATA_DIR / "users"
    if not users_dir.exists():
        return
    for entry in users_dir.iterdir():
        if entry.is_dir() and entry.name.isdigit():
            _process_user_schedules(int(entry.name))


def _scheduler_loop() -> None:
    import time

    while True:
        try:
            tick_all_schedules()
        except Exception:
            logger.exception("scheduler tick error")
        time.sleep(_SCHEDULE_TICK_SECONDS)


def start_scheduler() -> None:
    global _scheduler_started
    with _scheduler_lock:
        if _scheduler_started:
            return
        _scheduler_started = True
    thread = threading.Thread(target=_scheduler_loop, daemon=True, name="boloot-scheduler")
    thread.start()
    logger.info(
        "schedule runner started (every %ss, tz=%s)",
        _SCHEDULE_TICK_SECONDS,
        schedule_timezone_name(),
    )
