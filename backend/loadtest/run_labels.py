from __future__ import annotations


def endpoint_label(method: str, path: str, *, step_label: str = "") -> str:
    text = (step_label or "").strip()
    if text:
        return text
    return f"{method.upper()} {path}"


def scenario_run_label(scenario_label: str, run_mode: str, *, scheduled: bool = False) -> str:
    del run_mode, scheduled
    return (scenario_label or "سناریوی بدون نام").strip()


def batch_progress_label(base: str, current: int, total: int) -> str:
    return f"{(base or '').strip()} ({current}/{total})"


def swagger_probe_batch_label(count: int) -> str:
    return f"{count} endpoint"


def swagger_k6_batch_label(count: int) -> str:
    return f"{count} endpoint"


def k6_single_label(method: str, path: str) -> str:
    return f"{method.upper()} {path}"


def schemathesis_batch_label(count: int) -> str:
    return f"{count} API"


def schedule_parent_label(job_label: str) -> str:
    return (job_label or "وظیفه بدون نام").strip()
