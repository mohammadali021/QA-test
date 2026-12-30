from __future__ import annotations

import copy
import json
import re
import time
from datetime import datetime, timezone
from typing import Any

from ..schemas import EndpointApiConfig, IntegrationScenario, RunSummary, ScenarioStep
from ..service_factory import ServiceContext
from ..user_paths import UserPaths
from ..run_labels import scenario_run_label
from ..rules_storage import load_api_rules
from .k6_service import K6Service, _resolve_run_config
from .probe_batch_service import ProbeBatchService
from .scenario_vars import (
    TOKEN_VAR_NAME,
    apply_auth_token_header,
    apply_vars_to_api_config,
    extract_rule_ready,
    merge_token_header_map,
)
from .setup_service import load_setup_by_id, run_setup_and_collect_vars, touch_setup_last_run
from .token_service import load_token_by_id, run_token_and_collect_vars, touch_token_last_run

_ACTIVE_RUN_STATUSES = {"running", "pending"}
_K6_DURATION_RE = re.compile(r"^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?(?:(\d+)ms)?$", re.I)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _sorted_steps(steps: list[ScenarioStep]) -> list[ScenarioStep]:
    return sorted(steps, key=lambda s: (s.order, s.path, s.method))


def _parse_k6_duration(duration: str, default: int = 30) -> int:
    text = str(duration or "").strip().lower()
    if not text:
        return default
    if text.isdigit():
        return max(1, int(text))
    match = _K6_DURATION_RE.match(text)
    if match:
        hours, minutes, seconds, millis = (int(part or 0) for part in match.groups())
        total = hours * 3600 + minutes * 60 + seconds + millis / 1000
        return max(1, int(total) or default)
    if text.endswith("ms"):
        return max(1, int(text[:-2]) // 1000)
    if text.endswith("s"):
        return max(1, int(text[:-1]))
    if text.endswith("m"):
        return max(1, int(text[:-1]) * 60)
    if text.endswith("h"):
        return max(1, int(text[:-1]) * 3600)
    return default


def scenario_wait_timeout_sec(scenario: IntegrationScenario, config: dict[str, Any]) -> int:
    steps = _sorted_steps(scenario.steps)
    k6_cfg = config.get("k6", {})
    setup_extra = 120 if scenario.setup_id else 0
    token_extra = 120 if scenario.token_id else 0
    if scenario.run_mode == "k6":
        default_duration = scenario.k6_duration or k6_cfg.get("duration", "30s")
        total = 0
        for step in steps:
            duration = step.duration or default_duration
            total += _parse_k6_duration(str(duration))
        return max(180, total * 2 + 120 + setup_extra + token_extra)

    probe_timeout = int((config.get("api_probe") or {}).get("request_timeout", 20))
    retry_factor = max(1, int(scenario.retry_max_attempts or 1))
    return max(120, len(steps) * probe_timeout * 3 * retry_factor + 60 + setup_extra + token_extra)


def wait_for_run(
    paths: UserPaths,
    run_id: str,
    *,
    timeout_sec: int = 3600,
    poll_sec: float = 0.5,
) -> RunSummary | None:
    if not run_id:
        return None

    meta_path = paths.runs_dir / run_id / "meta.json"
    deadline = time.monotonic() + max(1, timeout_sec)

    while time.monotonic() < deadline:
        if meta_path.exists():
            try:
                with meta_path.open(encoding="utf-8") as handle:
                    data = json.load(handle)
                status = str(data.get("status") or "")
                if status and status not in _ACTIVE_RUN_STATUSES:
                    return RunSummary(**data)
            except (OSError, json.JSONDecodeError, TypeError, ValueError):
                pass
        time.sleep(poll_sec)

    if not meta_path.exists():
        return None
    try:
        with meta_path.open(encoding="utf-8") as handle:
            return RunSummary(**json.load(handle))
    except (OSError, json.JSONDecodeError, TypeError, ValueError):
        return None


def _link_setup_run_to_scenario(paths: UserPaths, setup_run_id: str, scenario_run_id: str) -> None:
    if not setup_run_id or not scenario_run_id:
        return
    meta_path = paths.runs_dir / setup_run_id / "meta.json"
    if not meta_path.exists():
        return
    try:
        with meta_path.open(encoding="utf-8") as handle:
            data = json.load(handle)
        metrics = data.setdefault("metrics", {})
        metrics["parent_scenario_run_id"] = scenario_run_id
        with meta_path.open("w", encoding="utf-8") as handle:
            json.dump(data, handle, ensure_ascii=False, indent=2)
    except (OSError, json.JSONDecodeError, TypeError):
        pass


def _resolve_setup_context(
    ctx: ServiceContext,
    scenario: IntegrationScenario,
    *,
    source: str,
    schedule_id: str,
) -> tuple[dict[str, str], RunSummary | None]:
    setup_id = str(scenario.setup_id or "").strip()
    if not setup_id:
        return {}, None

    setup = load_setup_by_id(ctx.paths, setup_id)
    if setup is None:
        raise ValueError(f"Setup پیدا نشد: {setup_id}")

    context_vars, setup_run = run_setup_and_collect_vars(
        ctx,
        setup,
        source=source,
        schedule_id=schedule_id,
    )
    touch_setup_last_run(ctx.paths, setup_id, setup_run.run_id)
    return context_vars, setup_run


def _resolve_token_context(
    ctx: ServiceContext,
    scenario: IntegrationScenario,
    *,
    source: str,
    schedule_id: str,
) -> tuple[str, RunSummary | None]:
    token_id = str(scenario.token_id or "").strip()
    if not token_id:
        return "", None

    token = load_token_by_id(ctx.paths, token_id)
    if token is None:
        raise ValueError(f"Token پیدا نشد: {token_id}")

    context_vars, token_run = run_token_and_collect_vars(
        ctx,
        token,
        source=source,
        schedule_id=schedule_id,
    )
    touch_token_last_run(ctx.paths, token_id, token_run.run_id)
    token_value = str(context_vars.get(TOKEN_VAR_NAME) or "").strip()
    if not token_value:
        raise ValueError('متغیر «token» از Token استخراج نشد')
    return token_value, token_run


def _apply_scenario_default_api_rule(
    step_rule: dict[str, Any] | None,
    scenario: IntegrationScenario,
) -> dict[str, Any] | None:
    default_max = getattr(scenario, "k6_max_elapsed_ms", None)
    if default_max is None:
        return step_rule

    if step_rule and step_rule.get("enabled"):
        if step_rule.get("max_elapsed_ms") is None:
            merged = dict(step_rule)
            merged["max_elapsed_ms"] = int(default_max)
            return merged
        return step_rule

    return {
        "enabled": True,
        "expect_status": [],
        "expect_body_contains": [],
        "expect_body_contains_consecutive": False,
        "expect_body_json": "",
        "max_elapsed_ms": int(default_max),
        "retry": {
            "enabled": False,
            "max_attempts": 3,
            "interval_ms": 1000,
            "when_body_contains": [],
            "when_body_missing": [],
            "when_status": [],
        },
    }


def run_scenario(
    ctx: ServiceContext,
    scenario: IntegrationScenario,
    *,
    source: str = "scenario",
    schedule_id: str = "",
    preset_context_vars: dict[str, str] | None = None,
    preset_setup_runs: list[RunSummary] | None = None,
) -> dict[str, Any]:
    steps = _sorted_steps(scenario.steps)
    if not steps:
        raise ValueError("سناریو بدون step است")

    swagger = ctx.swagger()
    k6_cfg = ctx.config.get("k6", {})
    default_vus = scenario.k6_vus if scenario.k6_vus is not None else k6_cfg.get("vus", 10)
    default_duration = scenario.k6_duration or k6_cfg.get("duration", "30s")

    label = scenario_run_label(
        scenario.label,
        scenario.run_mode,
        scheduled=(source == "schedule"),
    )

    if scenario.run_mode == "api_probe":
        merged_vars = dict(preset_context_vars or {})
        inline_setup_id = str(scenario.setup_id or "").strip()
        inline_token_id = str(scenario.token_id or "").strip()
        token_runs: list[RunSummary] = []
        auth_token = ""
        if inline_token_id:
            auth_token, token_run = _resolve_token_context(
                ctx,
                scenario,
                source=source,
                schedule_id=schedule_id,
            )
            if token_run is not None:
                token_runs.append(token_run)
        if inline_setup_id:
            parallel = False

        items: list[
            tuple[str, Any, EndpointApiConfig | None, dict[str, Any] | None, list[dict[str, Any]], str]
        ] = []
        for step in steps:
            endpoint = swagger.get_endpoint(step.service_id, step.path, step.method)
            if not endpoint:
                raise ValueError(
                    f"endpoint پیدا نشد: {step.service_id} {step.method} {step.path}"
                )
            step_rule = None
            if step.api_rule and step.api_rule.enabled:
                # Always take the latest rule from the library — in-scenario copy may be stale
                latest = next(
                    (
                        r
                        for r in load_api_rules(ctx.paths)
                        if str(r.get("id") or "") == str(step.api_rule.id or "")
                    ),
                    None,
                )
                if latest is not None:
                    step_rule = {**latest, "enabled": True}
                else:
                    step_rule = step.api_rule.model_dump()
            step_label = (step.label or "").strip() or f"{step.method.upper()} {step.path}"
            extract_rules = [
                item.model_dump()
                for item in (step.extract or [])
                if extract_rule_ready(item)
            ]
            items.append(
                (step.service_id, endpoint, step.api_config, step_rule, extract_rules, step_label)
            )

        has_extract = any(rules for *_, rules, _label in items)
        force_sequential = bool(inline_setup_id) or has_extract

        batch = ProbeBatchService(ctx.config, ctx.paths, username=ctx.user.username)
        summary = batch.start_batch(
            items=items,
            batch_label=label,
            refresh_session=not merged_vars and not auth_token,
            parallel=False if force_sequential else scenario.parallel,
            stop_on_failure=scenario.stop_on_failure,
            retry_max_attempts=scenario.retry_max_attempts,
            retry_interval_ms=scenario.retry_interval_ms,
            source=source,
            scenario_id=scenario.id,
            schedule_id=schedule_id,
            setup_id=inline_setup_id,
            token_id=inline_token_id,
            auth_token=auth_token,
            inline_setup_id=inline_setup_id,
            initial_context_vars=merged_vars or None,
            setup_runs=list(preset_setup_runs or []),
            token_runs=token_runs,
        )
        return {"run_id": summary.run_id, "run": summary.model_dump()}

    resolved = []
    journey_steps: list[dict[str, Any]] = []
    merged_vars = dict(preset_context_vars or {})
    setup_runs = list(preset_setup_runs or [])
    token_runs: list[RunSummary] = []
    auth_token = ""
    inline_setup_id = str(scenario.setup_id or "").strip()
    inline_token_id = str(scenario.token_id or "").strip()
    inline_setup_run = None
    if inline_setup_id:
        setup_vars, inline_setup_run = _resolve_setup_context(
            ctx,
            scenario,
            source=source,
            schedule_id=schedule_id,
        )
        merged_vars.update(setup_vars)
        if inline_setup_run is not None:
            setup_runs.append(inline_setup_run)
    if inline_token_id:
        auth_token, token_run = _resolve_token_context(
            ctx,
            scenario,
            source=source,
            schedule_id=schedule_id,
        )
        if token_run is not None:
            token_runs.append(token_run)

    needs_journey = False
    workload_model = str(getattr(scenario, "k6_workload_model", None) or "closed").strip().lower()
    if workload_model not in {"closed", "workflow"}:
        workload_model = "closed"
    for step in steps:
        endpoint = swagger.get_endpoint(step.service_id, step.path, step.method)
        if not endpoint:
            raise ValueError(f"endpoint پیدا نشد: {step.service_id} {step.method} {step.path}")
        vus = step.vus or default_vus
        duration = step.duration or default_duration
        k6_rule_dump = None
        if step.k6_rule and step.k6_rule.enabled:
            k6_rule_dump = step.k6_rule.model_dump()
            if step.k6_rule.vus is not None:
                vus = step.k6_rule.vus
            if step.k6_rule.duration:
                duration = step.k6_rule.duration
        step_rule = None
        if step.api_rule and step.api_rule.enabled:
            latest = next(
                (
                    r
                    for r in load_api_rules(ctx.paths)
                    if str(r.get("id") or "") == str(step.api_rule.id or "")
                ),
                None,
            )
            if latest is not None:
                step_rule = {**latest, "enabled": True}
            else:
                step_rule = step.api_rule.model_dump()
        step_rule = _apply_scenario_default_api_rule(step_rule, scenario)
        step_label = (step.label or "").strip() or f"{step.method.upper()} {step.path}"
        extract_rules = [
            item.model_dump()
            for item in (step.extract or [])
            if extract_rule_ready(item)
        ]
        if extract_rules or (
            isinstance((step_rule or {}).get("retry"), dict)
            and (step_rule or {}).get("retry", {}).get("enabled")
        ):
            needs_journey = True

        req_path, query, headers, body, send_body = _resolve_run_config(
            endpoint, step.path, step.method, step.api_config
        )
        if auth_token:
            headers = merge_token_header_map(auth_token, headers)
        journey_steps.append(
            {
                "service_id": step.service_id,
                "method": step.method,
                "path": req_path,
                "query": query,
                "headers": headers,
                "body": body,
                "send_body": send_body,
                "api_rule": step_rule,
                "extract": extract_rules,
                "label": step_label,
            }
        )
        # Legacy per-endpoint batch still needs applied setup vars when not journey
        step_config = (
            apply_auth_token_header(
                apply_vars_to_api_config(step.api_config, merged_vars)
                if merged_vars
                else step.api_config,
                auth_token,
            )
            if auth_token
            else (
                apply_vars_to_api_config(step.api_config, merged_vars)
                if merged_vars
                else step.api_config
            )
        )
        resolved.append(
            (
                step.service_id,
                endpoint,
                vus,
                duration,
                step_config,
                k6_rule_dump,
                step_label,
                step_rule,
            )
        )

    if workload_model == "workflow":
        # Workflow Load Test: همیشه مسیر کامل کاربر (چند API متوالی) در هر VU
        needs_journey = True

    k6_config = ctx.config
    if scenario.k6_run_mode is not None:
        k6_config = copy.deepcopy(ctx.config)
        k6_config.setdefault("k6", {})["run_mode"] = scenario.k6_run_mode
    k6 = K6Service(k6_config, ctx.paths, username=ctx.user.username)

    if needs_journey:
        journey_vus = default_vus
        journey_duration = str(default_duration)
        failed_rate = 0.15
        p95_ms = 3000
        for step in steps:
            if step.k6_rule and step.k6_rule.enabled:
                if step.k6_rule.vus is not None:
                    journey_vus = step.k6_rule.vus
                if step.k6_rule.duration:
                    journey_duration = step.k6_rule.duration
                if step.k6_rule.http_req_failed_rate is not None:
                    failed_rate = float(step.k6_rule.http_req_failed_rate)
                if step.k6_rule.http_req_duration_p95_ms is not None:
                    p95_ms = int(step.k6_rule.http_req_duration_p95_ms)
                break
        summary = k6.start_scenario_journey(
            steps=journey_steps,
            vus=int(journey_vus),
            duration=str(journey_duration),
            batch_label=label,
            refresh_session=not merged_vars and not auth_token,
            stop_on_failure=scenario.stop_on_failure,
            initial_vars=merged_vars or None,
            source=source,
            scenario_id=scenario.id,
            schedule_id=schedule_id,
            setup_id=inline_setup_id,
            setup_runs=setup_runs,
            http_req_failed_rate=failed_rate,
            http_req_duration_p95_ms=p95_ms,
            workload_model=workload_model,
        )
    else:
        summary = k6.start_batch(
            endpoints=resolved,
            refresh_session=not merged_vars and not auth_token,
            batch_label=label,
            stop_on_failure=scenario.stop_on_failure,
            retry_max_attempts=scenario.retry_max_attempts,
            retry_interval_ms=scenario.retry_interval_ms,
            source=source,
            scenario_id=scenario.id,
            schedule_id=schedule_id,
            setup_id=inline_setup_id,
            setup_runs=setup_runs,
            workload_model=workload_model,
        )
    if inline_setup_run is not None:
        _link_setup_run_to_scenario(ctx.paths, inline_setup_run.run_id, summary.run_id)
    return {"run_id": summary.run_id, "run": summary.model_dump()}


def touch_scenario_last_run(paths, scenario_id: str, run_id: str) -> None:
    from ..rules_storage import load_scenarios, save_scenarios

    scenarios = load_scenarios(paths)
    for item in scenarios:
        if item.get("id") == scenario_id:
            item["last_run_at"] = _now_iso()
            item["last_run_id"] = run_id
            break
    save_scenarios(paths, scenarios)
