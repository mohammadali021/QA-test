from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from ..rules_storage import load_setups, save_setups
from ..schemas import EndpointApiConfig, IntegrationSetup, RunSummary
from ..service_factory import ServiceContext
from ..user_paths import UserPaths
from .probe_batch_service import ProbeBatchService
from .scenario_vars import extract_rule_ready


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _sorted_steps(setup: IntegrationSetup):
    return sorted(setup.steps, key=lambda s: (s.order, s.path, s.method))


def setup_wait_timeout_sec(setup: IntegrationSetup, config: dict[str, Any]) -> int:
    probe_timeout = int((config.get("api_probe") or {}).get("request_timeout", 20))
    return max(120, len(setup.steps) * probe_timeout * 3 + 60)


def context_vars_from_summary(summary: RunSummary) -> dict[str, str]:
    metrics = summary.metrics or {}
    stored = metrics.get("extracted_vars")
    if isinstance(stored, dict) and stored:
        return {str(k): str(v) for k, v in stored.items()}

    merged: dict[str, str] = {}
    for child in summary.children:
        child_metrics = child.metrics or {}
        extracted = child_metrics.get("extracted_vars")
        if isinstance(extracted, dict):
            merged.update({str(k): str(v) for k, v in extracted.items()})
    return merged


def _build_probe_items(
    ctx: ServiceContext,
    setup: IntegrationSetup,
) -> list[tuple[str, Any, EndpointApiConfig | None, dict[str, Any] | None, list[dict[str, Any]], str]]:
    swagger = ctx.swagger()
    items: list[
        tuple[str, Any, EndpointApiConfig | None, dict[str, Any] | None, list[dict[str, Any]], str]
    ] = []
    for step in _sorted_steps(setup):
        endpoint = swagger.get_endpoint(step.service_id, step.path, step.method)
        if not endpoint:
            raise ValueError(f"endpoint setup پیدا نشد: {step.service_id} {step.method} {step.path}")
        step_rule = (
            step.api_rule.model_dump()
            if step.api_rule and step.api_rule.enabled
            else None
        )
        extract_rules = [
            item.model_dump() for item in (step.extract or []) if extract_rule_ready(item)
        ]
        step_label = (step.label or "").strip() or f"{step.method.upper()} {step.path}"
        items.append(
            (step.service_id, endpoint, step.api_config, step_rule, extract_rules, step_label)
        )
    return items


def build_setup_probe_items(
    ctx: ServiceContext,
    setup: IntegrationSetup,
) -> list[tuple[str, Any, EndpointApiConfig | None, dict[str, Any] | None, list[dict[str, Any]], str]]:
    return _build_probe_items(ctx, setup)


def run_setup(
    ctx: ServiceContext,
    setup: IntegrationSetup,
    *,
    source: str = "setup",
    schedule_id: str = "",
) -> dict[str, Any]:
    steps = _sorted_steps(setup)
    if not steps:
        raise ValueError("Setup بدون step است")

    label = setup.label.strip() or "Setup"
    items = _build_probe_items(ctx, setup)
    batch = ProbeBatchService(ctx.config, ctx.paths, username=ctx.user.username)
    summary = batch.start_batch(
        items=items,
        batch_label=label,
        refresh_session=True,
        parallel=False,
        stop_on_failure=setup.stop_on_failure,
        source=source,
        scenario_id="",
        schedule_id=schedule_id,
        setup_id=setup.id,
    )
    return {"run_id": summary.run_id, "run": summary.model_dump()}


def run_setup_and_collect_vars(
    ctx: ServiceContext,
    setup: IntegrationSetup,
    *,
    source: str = "setup",
    schedule_id: str = "",
) -> tuple[dict[str, str], RunSummary]:
    from .scenario_service import wait_for_run

    result = run_setup(ctx, setup, source=source, schedule_id=schedule_id)
    run_id = str(result.get("run_id") or "")
    if not run_id:
        raise RuntimeError("اجرای Setup شروع نشد")

    finished = wait_for_run(
        ctx.paths,
        run_id,
        timeout_sec=setup_wait_timeout_sec(setup, ctx.config),
    )
    if finished is None:
        raise RuntimeError("Setup در زمان مجاز تمام نشد")
    if finished.status != "completed":
        raise RuntimeError(f"Setup ناموفق بود — وضعیت: {finished.status}")

    return context_vars_from_summary(finished), finished


def load_setup_by_id(paths: UserPaths, setup_id: str) -> IntegrationSetup | None:
    if not setup_id:
        return None
    for raw in load_setups(paths):
        if str(raw.get("id")) == setup_id:
            return IntegrationSetup(**raw)
    return None


def touch_setup_last_run(paths: UserPaths, setup_id: str, run_id: str) -> None:
    setups = load_setups(paths)
    for item in setups:
        if item.get("id") == setup_id:
            item["last_run_at"] = _now_iso()
            item["last_run_id"] = run_id
            break
    save_setups(paths, setups)
