from __future__ import annotations

import re
from typing import Any, Literal

from .schemas import RunChildResult, RunSummary

Outcome = Literal["pass", "fail", "running", "cancelled", "unknown"]
ReportFormat = Literal["sms", "full"]

_SMS_MAX_LEN = 350
_SMS_MAX_SCENARIOS = 5
_SMS_MAX_STEPS = 3
_HTTP_RE = re.compile(r"HTTP\s+(\d{3})")


def cicd_outcome(run: RunSummary) -> Outcome:
    status = str(run.status or "")
    if status == "completed":
        return "pass"
    if status == "failed":
        return "fail"
    if status == "cancelled":
        return "cancelled"
    if status in {"running", "pending"}:
        return "running"
    return "unknown"


def cicd_status_payload(run: RunSummary) -> dict[str, Any]:
    status = str(run.status or "")
    active = status in {"running", "pending"}
    finished = status in {"completed", "failed", "cancelled"}
    return {
        "run_id": run.run_id,
        "active": active,
        "finished": finished,
        "status": status,
        "outcome": cicd_outcome(run),
        "label": run.label,
        "run_type": run.run_type,
        "started_at": run.started_at,
        "finished_at": run.finished_at,
        "elapsed_seconds": run.elapsed_seconds,
    }


def _short_label(text: str, *, max_len: int = 48) -> str:
    cleaned = re.sub(r"\s+", " ", str(text or "").strip())
    if len(cleaned) <= max_len:
        return cleaned
    return cleaned[: max_len - 1] + "…"


def _first_http_code(*parts: str) -> int | None:
    for part in parts:
        match = _HTTP_RE.search(str(part or ""))
        if match:
            return int(match.group(1))
    return None


def _retry_attempts(child: RunChildResult | dict[str, Any]) -> int | None:
    if isinstance(child, RunChildResult):
        metrics = child.metrics or {}
        log = child.log or ""
    else:
        metrics = child.get("metrics") or {}
        log = str(child.get("log") or "")
    attempts = metrics.get("retry_attempts")
    if isinstance(attempts, int) and attempts > 1:
        return attempts
    match = re.search(r"\[(\d+)\s*تلاش\]", log)
    if match:
        value = int(match.group(1))
        return value if value > 1 else None
    return None


def _configured_retry_max(run: RunSummary | dict[str, Any]) -> int | None:
    metrics = run.metrics if isinstance(run, RunSummary) else (run.get("metrics") or {})
    value = metrics.get("retry_max_attempts")
    if value is None:
        return None
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return None
    return parsed if parsed >= 1 else None


def _child_step_label(child: RunChildResult | dict[str, Any]) -> str:
    if isinstance(child, RunChildResult):
        label = (child.label or "").strip()
        if label:
            return label
        method = (child.method or "").strip().upper()
        path = (child.path or "").strip()
        if method or path:
            return f"{method} {path}".strip()
        return f"step {child.index}"
    label = str(child.get("label") or "").strip()
    if label:
        return label
    method = str(child.get("method") or "").strip().upper()
    path = str(child.get("path") or "").strip()
    if method or path:
        return f"{method} {path}".strip()
    return f"step {child.get('index', '?')}"


def _child_failure_reason(child: RunChildResult | dict[str, Any]) -> str:
    if isinstance(child, RunChildResult):
        metrics = child.metrics or {}
        log = child.log or ""
        status_code = metrics.get("status_code")
    else:
        metrics = child.get("metrics") or {}
        log = str(child.get("log") or "")
        status_code = metrics.get("status_code")
    if status_code:
        return f"HTTP {status_code}"
    first_line = str(log or "").splitlines()[0].strip() if log else ""
    if first_line:
        return _short_label(first_line, max_len=60)
    return "خطا"


def _iter_failed_steps(run: RunSummary | dict[str, Any]) -> list[dict[str, Any]]:
    if isinstance(run, RunSummary):
        children = run.children
        run_label = run.label
        run_type = run.run_type
        scenario_id = str(run.metrics.get("scenario_id") or "")
    else:
        children = run.get("children") or []
        run_label = str(run.get("label") or "")
        run_type = str(run.get("run_type") or "")
        scenario_id = str((run.get("metrics") or {}).get("scenario_id") or "")

    failures: list[dict[str, Any]] = []
    retry_max = _configured_retry_max(run)

    for child in children:
        if isinstance(child, RunChildResult):
            status = child.status
            child_dict = child.model_dump()
        else:
            status = str(child.get("status") or "")
            child_dict = child

        if status not in {"failed", "cancelled"}:
            continue

        failures.append(
            {
                "scenario": run_label,
                "scenario_id": scenario_id,
                "step": _child_step_label(child_dict),
                "status": status,
                "reason": _child_failure_reason(child_dict),
                "retry_attempts": _retry_attempts(child_dict),
                "retry_max_attempts": retry_max,
                "run_type": run_type,
            }
        )
    return failures


def _collect_schedule_failures(run: RunSummary) -> tuple[list[dict[str, Any]], dict[str, int]]:
    failed_scenarios: list[dict[str, Any]] = []
    failed_steps: list[dict[str, Any]] = []
    passed = 0
    failed = 0
    cancelled = 0

    for child in run.children:
        scenario_label = _short_label(child.label or child.service_id or f"سناریو {child.index}")
        scenario_id = str(child.service_id or "")
        nested = (child.metrics or {}).get("nested_run") or {}
        nested_status = str(nested.get("status") or child.status or "")
        retry_max = _configured_retry_max(nested) or _configured_retry_max(run)

        if child.status == "completed" and nested_status not in {"failed", "cancelled"}:
            passed += 1
            continue
        if child.status == "cancelled" or nested_status == "cancelled":
            cancelled += 1
        else:
            failed += 1

        step_failures = _iter_failed_steps(nested)
        if not step_failures:
            reason = _child_failure_reason(child)
            if nested_status == "cancelled":
                reason = "لغو شد"
            failed_scenarios.append(
                {
                    "scenario": scenario_label,
                    "scenario_id": scenario_id,
                    "reason": reason,
                    "retry_max_attempts": retry_max,
                    "failed_steps": [],
                }
            )
            failed_steps.append(
                {
                    "scenario": scenario_label,
                    "scenario_id": scenario_id,
                    "step": scenario_label,
                    "status": child.status,
                    "reason": reason,
                    "retry_attempts": None,
                    "retry_max_attempts": retry_max,
                    "run_type": str(nested.get("run_type") or child.method or ""),
                }
            )
            continue

        failed_scenarios.append(
            {
                "scenario": scenario_label,
                "scenario_id": scenario_id,
                "reason": step_failures[0]["reason"],
                "retry_max_attempts": retry_max,
                "failed_steps": [item["step"] for item in step_failures[:5]],
            }
        )
        for item in step_failures:
            failed_steps.append({**item, "scenario": scenario_label, "scenario_id": scenario_id})

    total = len(run.children)
    counts = {
        "total_scenarios": total,
        "passed_scenarios": passed,
        "failed_scenarios": failed,
        "cancelled_scenarios": cancelled,
        "total_steps": total,
        "failed_steps": len(failed_steps),
    }
    return failed_steps, counts


def _collect_batch_failures(run: RunSummary) -> tuple[list[dict[str, Any]], dict[str, int]]:
    failed_steps = _iter_failed_steps(run)
    for item in failed_steps:
        item["scenario"] = _short_label(run.label or run.run_id)
        item["scenario_id"] = str(run.metrics.get("scenario_id") or "")

    total = len(run.children) or 1
    failed = len(failed_steps)
    passed = max(0, total - failed)
    counts = {
        "total_scenarios": 1,
        "passed_scenarios": 1 if failed == 0 and cicd_outcome(run) == "pass" else 0,
        "failed_scenarios": 1 if failed else (1 if cicd_outcome(run) == "fail" else 0),
        "cancelled_scenarios": 1 if cicd_outcome(run) == "cancelled" else 0,
        "total_steps": total,
        "failed_steps": failed,
        "passed_steps": passed,
    }
    return failed_steps, counts


def _collect_single_failure(run: RunSummary) -> tuple[list[dict[str, Any]], dict[str, int]]:
    if cicd_outcome(run) == "pass":
        return [], {
            "total_scenarios": 1,
            "passed_scenarios": 1,
            "failed_scenarios": 0,
            "cancelled_scenarios": 0,
            "total_steps": 1,
            "failed_steps": 0,
            "passed_steps": 1,
        }

    reason = _first_http_code(run.log)
    reason_text = f"HTTP {reason}" if reason else _short_label(run.log or run.status, max_len=60)
    step = _short_label(run.label or f"{run.method} {run.path}".strip() or run.run_id)
    retry_max = _configured_retry_max(run)
    failed_steps = [
        {
            "scenario": _short_label(run.label or run.run_id),
            "scenario_id": str(run.metrics.get("scenario_id") or ""),
            "step": step,
            "status": run.status,
            "reason": reason_text,
            "retry_attempts": None,
            "retry_max_attempts": retry_max,
            "run_type": run.run_type,
        }
    ]
    counts = {
        "total_scenarios": 1,
        "passed_scenarios": 0,
        "failed_scenarios": 1,
        "cancelled_scenarios": 1 if run.status == "cancelled" else 0,
        "total_steps": 1,
        "failed_steps": 1,
        "passed_steps": 0,
    }
    return failed_steps, counts


def build_report_summary(run: RunSummary) -> dict[str, Any]:
    metrics = run.metrics or {}
    schedule_label = str(metrics.get("schedule_label") or "").strip()
    job_label = schedule_label or (run.label or "").strip() or run.run_id
    retry_max = _configured_retry_max(run)

    if run.run_type == "schedule":
        if metrics.get("login_failed"):
            login_reason = str(metrics.get("login_error") or "ورود و سشن ناموفق").strip()
            failed_steps = [
                {
                    "scenario": "ورود و سشن",
                    "scenario_id": "",
                    "step": "ورود و سشن",
                    "status": "failed",
                    "reason": login_reason,
                    "retry_attempts": None,
                    "retry_max_attempts": retry_max,
                    "run_type": "login",
                }
            ]
            counts = {
                "total_scenarios": len(run.children),
                "passed_scenarios": 0,
                "failed_scenarios": 0,
                "cancelled_scenarios": 0,
                "total_steps": 1,
                "failed_steps": 1,
            }
        else:
            failed_steps, counts = _collect_schedule_failures(run)
    elif run.children:
        failed_steps, counts = _collect_batch_failures(run)
    else:
        failed_steps, counts = _collect_single_failure(run)

    return {
        "job_label": job_label,
        "schedule_id": str(metrics.get("schedule_id") or ""),
        "schedule_label": schedule_label,
        "scenario_id": str(metrics.get("scenario_id") or ""),
        "retry_max_attempts": retry_max,
        **counts,
        "failures": failed_steps[:50],
    }


def _summary_failures(summary: dict[str, Any]) -> list[dict[str, Any]]:
    failures = summary.get("failures")
    if isinstance(failures, list):
        return failures
    legacy = summary.get("failed_steps")
    if isinstance(legacy, list):
        return legacy
    return []


def _scenario_failure_key(item: dict[str, Any]) -> str:
    scenario_id = str(item.get("scenario_id") or "").strip()
    if scenario_id:
        return scenario_id
    return str(item.get("scenario") or item.get("step") or "?")


def _group_scenario_failures(failures: list[dict[str, Any]]) -> list[dict[str, Any]]:
    grouped: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in failures:
        key = _scenario_failure_key(item)
        if key in seen:
            continue
        seen.add(key)
        grouped.append(item)
    return grouped


def _format_elapsed(run: RunSummary) -> str:
    seconds = run.elapsed_seconds
    if seconds is None:
        return "—"
    value = int(round(float(seconds)))
    if value < 60:
        return f"{value}s"
    minutes, secs = divmod(value, 60)
    if minutes < 60:
        return f"{minutes}m {secs}s"
    hours, minutes = divmod(minutes, 60)
    return f"{hours}h {minutes}m"


def _outcome_fa(outcome: Outcome) -> str:
    return {
        "pass": "موفق",
        "fail": "ناموفق",
        "running": "در حال اجرا",
        "cancelled": "لغو",
        "unknown": "نامشخص",
    }.get(outcome, outcome)


def _outcome_en(outcome: Outcome) -> str:
    return outcome.upper()


def _retry_suffix(item: dict[str, Any]) -> str:
    attempts = item.get("retry_attempts")
    retry_max = item.get("retry_max_attempts")
    if isinstance(attempts, int) and attempts > 1:
        return f" retry×{attempts}"
    if isinstance(retry_max, int) and retry_max > 1:
        return f" retry≤{retry_max}"
    return ""


def _build_sms_text(
    run: RunSummary,
    *,
    outcome: Outcome,
    summary: dict[str, Any],
    report_url: str = "",
) -> str:
    total = int(summary.get("total_scenarios") or 0) or int(summary.get("total_steps") or 0) or 0
    failed = int(summary.get("failed_scenarios") or 0) or int(summary.get("failed_steps") or 0) or 0

    lines: list[str] = []

    if outcome == "running":
        progress = ""
        if run.progress_total:
            progress = f"{run.progress_current}/{run.progress_total}"
        elif run.children:
            done = sum(1 for c in run.children if c.status in {"completed", "failed", "cancelled"})
            progress = f"{done}/{len(run.children)}"
        if progress:
            lines.append(f"در حال اجرا ({progress})")
        else:
            lines.append("در حال اجرا")
    elif outcome == "pass":
        lines.append(f"همه تست‌ها موفق ({total})" if total else "همه تست‌ها موفق")
    elif outcome == "cancelled":
        lines.append(f"لغو شد ({failed} از {total})" if total else "لغو شد")
    else:
        lines.append(f"خطا: {failed} از {total}" if total else "خطا")

    failed_steps = _summary_failures(summary)
    scenario_failures = _group_scenario_failures(failed_steps)
    if outcome not in {"pass", "running"} and scenario_failures:
        shown = scenario_failures[:_SMS_MAX_SCENARIOS]
        for item in shown:
            scenario = _short_label(str(item.get("scenario") or item.get("step") or "—"), max_len=40)
            lines.append(f"- {scenario}")
        extra = len(scenario_failures) - len(shown)
        if extra > 0:
            lines.append(f"+{extra} مورد دیگر")

    if report_url:
        lines.append(_short_label(report_url, max_len=80))

    text = "\n".join(lines)
    if len(text) <= _SMS_MAX_LEN:
        return text

    compact = "\n".join(lines[:3])
    if len(compact) <= _SMS_MAX_LEN:
        return compact
    return compact[: _SMS_MAX_LEN - 1] + "…"


def _build_full_lines(
    run: RunSummary,
    *,
    outcome: Outcome,
    summary: dict[str, Any],
    report_url: str = "",
) -> list[str]:
    job = summary.get("job_label") or run.label or run.run_id
    lines = [
        "━━━━━━━━━━━━━━━━━━━━━━━━",
        f"گزارش BLOOT — {_outcome_fa(outcome)} ({_outcome_en(outcome)})",
        "━━━━━━━━━━━━━━━━━━━━━━━━",
        f"عنوان: {job}",
        f"نوع: {run.run_type}",
        f"وضعیت: {run.status} | outcome: {outcome}",
    ]

    if run.started_at:
        lines.append(f"شروع: {run.started_at}")
    if run.finished_at:
        lines.append(f"پایان: {run.finished_at}")
    elapsed = _format_elapsed(run)
    if elapsed != "—":
        lines.append(f"مدت: {elapsed}")

    lines.append(f"run_id: {run.run_id}")

    retry_max = summary.get("retry_max_attempts")
    if isinstance(retry_max, int) and retry_max > 1:
        lines.append(f"retry سناریو: حداکثر {retry_max} تلاش")

    if run.run_type == "schedule":
        total = int(summary.get("total_scenarios") or 0)
        passed = int(summary.get("passed_scenarios") or 0)
        failed = int(summary.get("failed_scenarios") or 0)
        cancelled = int(summary.get("cancelled_scenarios") or 0)
        lines.append("")
        lines.append(f"خلاصه سناریوها: {passed} موفق، {failed} ناموفق، {cancelled} لغو — از {total}")

    failed_steps = _summary_failures(summary)
    if failed_steps:
        lines.append("")
        lines.append("موارد ناموفق:")
        current_scenario = ""
        for item in failed_steps:
            scenario = str(item.get("scenario") or "")
            step = str(item.get("step") or "")
            reason = str(item.get("reason") or "")
            retry = _retry_suffix(item).strip()
            if scenario and scenario != current_scenario:
                current_scenario = scenario
                lines.append(f"  • سناریو: {scenario}")
            detail = f"    - {step}: {reason}"
            if retry:
                detail += f" ({retry.strip()})"
            lines.append(detail)
    elif outcome == "pass":
        lines.append("")
        lines.append("همه مراحل با موفقیت انجام شد.")

    if outcome == "running":
        if run.current_label:
            lines.append("")
            lines.append(f"مرحله جاری: {run.current_label}")
        if run.progress_total:
            lines.append(f"پیشرفت: {run.progress_current}/{run.progress_total}")

    schedule_errors = run.metrics.get("errors") or []
    if schedule_errors:
        lines.append("")
        lines.append("خطاهای زمان‌بندی:")
        for err in schedule_errors[:5]:
            lines.append(f"  - {err}")

    if run.metrics.get("login_failed"):
        lines.append("")
        lines.append("خطا در ورود و سشن:")
        login_error = str(run.metrics.get("login_error") or "").strip()
        if login_error:
            lines.append(f"  - {login_error}")
        playwright_log = str(run.metrics.get("playwright_log") or "").strip()
        if playwright_log:
            lines.append("")
            lines.append("لاگ Playwright:")
            for line in playwright_log.splitlines()[-30:]:
                lines.append(f"  {line}")

    if report_url:
        lines.append("")
        lines.append(f"لینک گزارش: {report_url}")

    return lines


def build_cicd_report_payload(
    run: RunSummary,
    *,
    report_format: ReportFormat = "sms",
    report_url: str = "",
) -> dict[str, Any]:
    outcome = cicd_outcome(run)
    summary = build_report_summary(run)
    full_lines = _build_full_lines(run, outcome=outcome, summary=summary, report_url=report_url)
    sms_text = _build_sms_text(run, outcome=outcome, summary=summary, report_url=report_url)

    payload = cicd_status_payload(run)
    payload.update(
        {
            "report_format": report_format,
            "report_text": sms_text if report_format == "sms" else "\n".join(full_lines),
            "report_text_sms": sms_text,
            "report_text_full": "\n".join(full_lines),
            "report_lines": full_lines,
            "summary": summary,
        }
    )
    if report_url:
        payload["report_url"] = report_url
    return payload
