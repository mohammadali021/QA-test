from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from ..rules_storage import load_tokens, save_tokens
from ..schemas import EndpointApiConfig, IntegrationToken, RunSummary, ScenarioStep
from ..service_factory import ServiceContext
from ..user_paths import UserPaths
from .probe_batch_service import ProbeBatchService
from .scenario_vars import TOKEN_VAR_NAME, extract_rule_ready


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _sorted_steps(token: IntegrationToken):
    return sorted(token.steps, key=lambda s: (s.order, s.path, s.method))


def token_has_required_extract(steps: list[ScenarioStep]) -> bool:
    for step in steps:
        for rule in step.extract or []:
            if not extract_rule_ready(rule):
                continue
            name = str(getattr(rule, "name", None) or (rule.get("name") if isinstance(rule, dict) else "") or "").strip()
            if name == TOKEN_VAR_NAME:
                return True
    return False


def validate_token_definition(token: IntegrationToken) -> None:
    if not token.steps:
        raise ValueError("حداقل یک step در Token لازم است")
    if not token_has_required_extract(token.steps):
        raise ValueError('متغیر استخراج با نام دقیق «token» الزامی است')


def token_wait_timeout_sec(token: IntegrationToken, config: dict[str, Any]) -> int:
    probe_timeout = int((config.get("api_probe") or {}).get("request_timeout", 20))
    return max(120, len(token.steps) * probe_timeout * 3 + 60)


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
    token: IntegrationToken,
) -> list[tuple[str, Any, EndpointApiConfig | None, dict[str, Any] | None, list[dict[str, Any]], str]]:
    swagger = ctx.swagger()
    items: list[
        tuple[str, Any, EndpointApiConfig | None, dict[str, Any] | None, list[dict[str, Any]], str]
    ] = []
    for step in _sorted_steps(token):
        endpoint = swagger.get_endpoint(step.service_id, step.path, step.method)
        if not endpoint:
            raise ValueError(f"endpoint token پیدا نشد: {step.service_id} {step.method} {step.path}")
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


def build_token_probe_items(
    ctx: ServiceContext,
    token: IntegrationToken,
) -> list[tuple[str, Any, EndpointApiConfig | None, dict[str, Any] | None, list[dict[str, Any]], str]]:
    return _build_probe_items(ctx, token)


def run_token(
    ctx: ServiceContext,
    token: IntegrationToken,
    *,
    source: str = "token",
    schedule_id: str = "",
) -> dict[str, Any]:
    validate_token_definition(token)
    label = token.label.strip() or "Token"
    items = _build_probe_items(ctx, token)
    batch = ProbeBatchService(ctx.config, ctx.paths, username=ctx.user.username)
    summary = batch.start_batch(
        items=items,
        batch_label=label,
        refresh_session=True,
        parallel=False,
        stop_on_failure=token.stop_on_failure,
        source=source,
        scenario_id="",
        schedule_id=schedule_id,
        token_id=token.id,
    )
    return {"run_id": summary.run_id, "run": summary.model_dump()}


def run_token_and_collect_vars(
    ctx: ServiceContext,
    token: IntegrationToken,
    *,
    source: str = "token",
    schedule_id: str = "",
) -> tuple[dict[str, str], RunSummary]:
    from .scenario_service import wait_for_run

    result = run_token(ctx, token, source=source, schedule_id=schedule_id)
    run_id = str(result.get("run_id") or "")
    if not run_id:
        raise RuntimeError("اجرای Token شروع نشد")

    finished = wait_for_run(
        ctx.paths,
        run_id,
        timeout_sec=token_wait_timeout_sec(token, ctx.config),
    )
    if finished is None:
        raise RuntimeError("Token در زمان مجاز تمام نشد")
    if finished.status != "completed":
        raise RuntimeError(f"Token ناموفق بود — وضعیت: {finished.status}")

    context_vars = context_vars_from_summary(finished)
    token_value = str(context_vars.get(TOKEN_VAR_NAME) or "").strip()
    if not token_value:
        raise RuntimeError('متغیر «token» از Token استخراج نشد')
    return context_vars, finished


def load_token_by_id(paths: UserPaths, token_id: str) -> IntegrationToken | None:
    if not token_id:
        return None
    for raw in load_tokens(paths):
        if str(raw.get("id")) == token_id:
            return IntegrationToken(**raw)
    return None


def touch_token_last_run(paths: UserPaths, token_id: str, run_id: str) -> None:
    tokens = load_tokens(paths)
    for item in tokens:
        if item.get("id") == token_id:
            item["last_run_at"] = _now_iso()
            item["last_run_id"] = run_id
            break
    save_tokens(paths, tokens)
