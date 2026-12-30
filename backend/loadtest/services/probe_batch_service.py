from __future__ import annotations

import threading
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from typing import Any

from django.contrib.auth.models import User

from ..service_factory import ServiceContext
from ..api_rules_validate import run_probe_with_retries, validate_probe
from ..keycloak_flags import keycloak_auto_login_k6
from ..rules_storage import load_api_rules
from ..run_labels import endpoint_label, swagger_probe_batch_label
from ..schemas import EndpointApiConfig, EndpointInfo, RunChildResult, RunSummary
from ..user_paths import UserPaths

from .auth_service import AuthService
from .k6_service import K6Service
from .probe_service import ProbeService, probe_settings
from .scenario_vars import (
    apply_auth_token_header,
    apply_vars_to_api_config,
    merge_extracted_vars,
    parse_probe_body_json,
    parse_probe_headers,
)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _parse_iso(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _elapsed_seconds(started_at: str, finished_at: str | None = None) -> float:
    start = _parse_iso(started_at)
    end = _parse_iso(finished_at) if finished_at else datetime.now(timezone.utc)
    return max(0.0, (end - start).total_seconds())


def _child_from_probe(
    *,
    index: int,
    service_id: str,
    path: str,
    method: str,
    probe_dict: dict[str, Any],
    check_failures: list[str],
    started_at: str,
) -> RunChildResult:
    passed = len(check_failures) == 0 and not probe_dict.get("error")
    finished_at = _now_iso()
    log_lines: list[str] = []
    if probe_dict.get("error"):
        log_lines.append(f"خطا: {probe_dict['error']}")
    if check_failures:
        log_lines.extend(check_failures)
    if not log_lines:
        log_lines.append(f"HTTP {probe_dict.get('status_code')} — {probe_dict.get('elapsed_ms')}ms")
    body = str(probe_dict.get("body_preview") or "")
    truncated = bool(probe_dict.get("body_truncated"))
    headers = parse_probe_headers(probe_dict)
    log = "\n".join(log_lines)
    if headers:
        header_lines = "\n".join(f"{key}: {value}" for key, value in headers.items())
        log += f"\n\n--- response headers ---\n{header_lines}"
    if body:
        log += f"\n\n--- body preview ---\n{body}"
        if truncated:
            log += "\n\n… (پاسخ خیلی بزرگ بود — بخشی نمایش داده شد)"
    return RunChildResult(
        index=index,
        service_id=service_id,
        path=path,
        method=method.upper(),
        label=f"{method.upper()} {path}",
        status="completed" if passed else "failed",
        started_at=started_at,
        finished_at=finished_at,
        elapsed_seconds=_elapsed_seconds(started_at, finished_at),
        metrics={
            "tool": "api_probe",
            "status_code": probe_dict.get("status_code"),
            "elapsed_ms": probe_dict.get("elapsed_ms"),
            "passed": passed,
            "content_type": probe_dict.get("content_type", ""),
            "body_preview": body,
            "body_truncated": truncated,
            "headers": headers,
            "check_failures": list(check_failures),
        },
        log=log,
    )


def _failed_child(
    *,
    index: int,
    service_id: str,
    endpoint: EndpointInfo,
    started_at: str,
    message: str,
) -> RunChildResult:
    finished_at = _now_iso()
    return RunChildResult(
        index=index + 1,
        service_id=service_id,
        path=endpoint.path,
        method=endpoint.method.upper(),
        label=f"{endpoint.method.upper()} {endpoint.path}",
        status="failed",
        started_at=started_at,
        finished_at=finished_at,
        elapsed_seconds=_elapsed_seconds(started_at, finished_at),
        metrics={"tool": "api_probe", "passed": False},
        log=message,
    )


ProbeBatchItem = tuple[
    str,
    EndpointInfo,
    EndpointApiConfig | None,
    dict[str, Any] | None,
    list[dict[str, Any]],
    str,
]


def _normalize_probe_items(
    items: list[
        tuple[str, EndpointInfo, EndpointApiConfig | None, dict[str, Any] | None, list[dict[str, Any]]]
        | tuple[str, EndpointInfo, EndpointApiConfig | None, dict[str, Any] | None]
        | tuple[str, EndpointInfo, EndpointApiConfig | None]
    ],
) -> list[ProbeBatchItem]:
    normalized: list[ProbeBatchItem] = []
    for item in items:
        if len(item) == 3:
            normalized.append((item[0], item[1], item[2], None, [], ""))
        elif len(item) == 4:
            normalized.append((item[0], item[1], item[2], item[3], [], ""))
        elif len(item) == 5:
            normalized.append((*item, ""))
        else:
            normalized.append(item)
    return normalized


def _rules_for_step(
    global_rules: list[dict[str, Any]],
    step_rule: dict[str, Any] | None,
    *,
    service_id: str,
    endpoint: EndpointInfo,
) -> list[dict[str, Any]]:
    """Only explicit step rule (scenario). API browse does not apply a global rule."""
    del global_rules, service_id, endpoint
    if step_rule is not None and step_rule.get("enabled", True):
        return [step_rule]
    return []


def _resolve_cfg_for_vars(
    api_cfg: EndpointApiConfig | None,
    context_vars: dict[str, str],
) -> tuple[EndpointApiConfig | None, list[str]]:
    if not context_vars or api_cfg is None:
        return api_cfg, []
    try:
        return apply_vars_to_api_config(api_cfg, context_vars), []
    except KeyError as exc:
        return api_cfg, [f"متغیر {{{{ {exc.args[0]} }}}} پیدا نشد"]
    except Exception as exc:
        return api_cfg, [f"جایگذاری متغیر: {exc}"]


def _apply_auth_for_step(
    api_cfg: EndpointApiConfig | None,
    auth_token: str,
    step_index: int,
    setup_prefix_count: int,
) -> EndpointApiConfig | None:
    if not str(auth_token or "").strip() or step_index < setup_prefix_count:
        return api_cfg
    return apply_auth_token_header(api_cfg, auth_token)


class ProbeBatchService:
    def __init__(self, config: dict[str, Any], paths: UserPaths, username: str = ""):
        self.config = config
        self.paths = paths
        self.username = username
        self.k6 = K6Service(config, paths, username=username)
        self.auth = AuthService(config, paths)
        self.workers, self.timeout_sec = probe_settings(config)

    def start_batch(
        self,
        *,
        items: list[
            tuple[str, EndpointInfo, EndpointApiConfig | None, dict[str, Any] | None, list[dict[str, Any]]]
            | tuple[str, EndpointInfo, EndpointApiConfig | None, dict[str, Any] | None]
            | tuple[str, EndpointInfo, EndpointApiConfig | None]
        ],
        batch_label: str | None = None,
        refresh_session: bool = True,
        parallel: bool = True,
        stop_on_failure: bool = False,
        retry_max_attempts: int | None = None,
        retry_interval_ms: int = 1000,
        source: str = "manual",
        scenario_id: str = "",
        schedule_id: str = "",
        setup_id: str = "",
        token_id: str = "",
        auth_token: str = "",
        initial_context_vars: dict[str, str] | None = None,
        setup_runs: list[RunSummary] | None = None,
        inline_setup_id: str = "",
        token_runs: list[RunSummary] | None = None,
    ) -> RunSummary:
        fallback_retry: dict[str, Any] | None = None
        if retry_max_attempts is not None and retry_max_attempts >= 1:
            fallback_retry = {
                "enabled": True,
                "max_attempts": int(retry_max_attempts),
                "interval_ms": int(retry_interval_ms),
            }

        normalized_items = _normalize_probe_items(items)
        inline_id = str(inline_setup_id or "").strip()
        if inline_id:
            parallel = False

        prefix_items: list[
            tuple[str, EndpointInfo, EndpointApiConfig | None, dict[str, Any] | None, list[dict[str, Any]], str]
        ] = []
        setup_count = 0
        inline_setup_label = ""
        if inline_id:
            from .setup_service import build_setup_probe_items, load_setup_by_id, touch_setup_last_run

            parallel = False
            user = User.objects.filter(username=self.username).first()
            if user is None:
                raise ValueError("کاربر یافت نشد")
            ctx = ServiceContext.for_user(user)
            setup = load_setup_by_id(self.paths, inline_id)
            if setup is None:
                raise ValueError(f"Setup پیدا نشد: {inline_id}")
            inline_setup_label = (setup.label or inline_id).strip()
            prefix_items = build_setup_probe_items(ctx, setup)
            setup_count = len(prefix_items)
            if setup_count == 0:
                raise ValueError("Setup بدون step است")

        combined_items = prefix_items + normalized_items
        total = len(combined_items)
        run_id = uuid.uuid4().hex[:12]
        label = batch_label or swagger_probe_batch_label(total)
        setup_run_list = list(setup_runs or [])
        setup_run_payloads = [item.model_dump() for item in setup_run_list]
        primary_setup = setup_run_list[-1] if setup_run_list else None
        token_run_list = list(token_runs or [])
        token_run_payloads = [item.model_dump() for item in token_run_list]
        primary_token = token_run_list[-1] if token_run_list else None

        summary = RunSummary(
            run_id=run_id,
            run_type="probe",
            status="running",
            username=self.username,
            label=label,
            started_at=_now_iso(),
            progress_total=total,
            progress_current=0,
            metrics={
                "tool": "api_probe",
                "source": source,
                "scenario_id": scenario_id,
                "setup_id": setup_id,
                "setup_run_id": primary_setup.run_id if primary_setup is not None else "",
                "setup_runs": setup_run_payloads or None,
                "token_id": token_id or None,
                "token_run_id": primary_token.run_id if primary_token is not None else "",
                "token_runs": token_run_payloads or None,
                "auth_token_applied": bool(str(auth_token or "").strip()),
                "setup_run": primary_setup.model_dump() if primary_setup is not None else None,
                "setup_runs": setup_run_payloads,
                "schedule_id": schedule_id,
                "stop_on_failure": stop_on_failure,
                "parallel": parallel,
                "retry_max_attempts": retry_max_attempts,
                "retry_interval_ms": retry_interval_ms if fallback_retry else None,
                "parallel_workers": self.workers if parallel else 1,
                "inline_setup": inline_id or None,
                **(
                    {"extracted_vars": dict(initial_context_vars)}
                    if initial_context_vars
                    else {}
                ),
            },
            children=[
                RunChildResult(
                    index=i + 1,
                    service_id=svc_id,
                    path=ep.path,
                    method=ep.method.upper(),
                    label=(
                        f"Setup · {endpoint_label(ep.method, ep.path, step_label=step_label)}"
                        if i < setup_count
                        else endpoint_label(ep.method, ep.path, step_label=step_label)
                    ),
                    status="pending",
                    metrics={"phase": "setup" if i < setup_count else "scenario"},
                )
                for i, (svc_id, ep, _cfg, _rule, _extract, step_label) in enumerate(combined_items)
            ],
        )
        if inline_id:
            summary.current_label = f"Setup · {inline_setup_label or inline_id}"
        self.k6._save_run(summary)
        rules = [r for r in load_api_rules(self.paths) if r.get("enabled", True)]
        lock = threading.Lock()
        per_future_timeout = self.timeout_sec + 15

        def run_one(
            index: int,
            service_id: str,
            endpoint: EndpointInfo,
            api_cfg: EndpointApiConfig | None,
            step_rule: dict[str, Any] | None,
        ) -> tuple[int, RunChildResult, dict[str, Any] | None]:
            started = _now_iso()
            probe_svc = ProbeService(self.config, self.paths)
            try:
                matched = _rules_for_step(
                    rules,
                    step_rule,
                    service_id=service_id,
                    endpoint=endpoint,
                )

                def _do_probe() -> dict[str, Any]:
                    return probe_svc.probe(
                        service_id=service_id,
                        swagger_path=endpoint.path,
                        method=endpoint.method,
                        endpoint=endpoint,
                        api_config=api_cfg,
                        refresh_session=False,
                    ).model_dump()

                probe_dict, failures, attempts = run_probe_with_retries(
                    _do_probe,
                    matched,
                    fallback_retry=fallback_retry,
                )
                child = _child_from_probe(
                    index=index + 1,
                    service_id=service_id,
                    path=endpoint.path,
                    method=endpoint.method,
                    probe_dict=probe_dict,
                    check_failures=failures,
                    started_at=started,
                )
                metrics = {**child.metrics, "retry_attempts": attempts}
                log = child.log
                if attempts > 1:
                    log = f"[{attempts} تلاش]\n{log}"
                child = child.model_copy(update={"log": log, "metrics": metrics})
                return index, child, probe_dict
            except Exception as exc:
                return index, _failed_child(
                    index=index,
                    service_id=service_id,
                    endpoint=endpoint,
                    started_at=started,
                    message=str(exc),
                ), None

        def mark_running(idx: int) -> None:
            with lock:
                child = summary.children[idx]
                summary.children[idx] = child.model_copy(
                    update={
                        "status": "running",
                        "started_at": child.started_at or _now_iso(),
                    }
                )
                summary.current_label = summary.children[idx].label
                self.k6._save_run(summary)

        def apply_child(idx: int, child: RunChildResult) -> None:
            with lock:
                prior = summary.children[idx].metrics or {}
                summary.children[idx] = child.model_copy(
                    update={"metrics": {**prior, **(child.metrics or {})}}
                )
                summary.progress_current = sum(
                    1
                    for c in summary.children
                    if c.status in {"completed", "failed", "cancelled"}
                )
                running = next(
                    (c for c in summary.children if c.status == "running"),
                    None,
                )
                summary.current_label = (
                    running.label
                    if running is not None
                    else summary.children[idx].label
                )
                self.k6._save_run(summary)

        def worker() -> None:
            failed = 0
            context_vars: dict[str, str] = dict(initial_context_vars or {})
            try:
                if refresh_session and keycloak_auto_login_k6(self.config):
                    self.auth.login(force=False)

                if parallel and total > 1:
                    pool_workers = min(self.workers, total)
                    with ThreadPoolExecutor(max_workers=pool_workers) as pool:
                        futures: dict[Any, int] = {}
                        for i, (svc_id, ep, api_cfg, step_rule, _extract, _step_label) in enumerate(
                            combined_items
                        ):
                            resolved_cfg, inject_errors = _resolve_cfg_for_vars(api_cfg, context_vars)
                            resolved_cfg = _apply_auth_for_step(
                                resolved_cfg, auth_token, i, setup_count
                            )
                            if inject_errors:
                                started = _now_iso()
                                child = _failed_child(
                                    index=i,
                                    service_id=svc_id,
                                    endpoint=ep,
                                    started_at=started,
                                    message=" · ".join(inject_errors),
                                )
                                apply_child(i, child)
                                failed += 1
                                continue
                            futures[pool.submit(run_one, i, svc_id, ep, resolved_cfg, step_rule)] = i
                        for future in as_completed(futures):
                            idx = futures[future]
                            try:
                                result_idx, child, _probe_dict = future.result(timeout=per_future_timeout)
                            except Exception as exc:
                                svc_id, ep, _, _, _, _ = combined_items[idx]
                                child = _failed_child(
                                    index=idx,
                                    service_id=svc_id,
                                    endpoint=ep,
                                    started_at=_now_iso(),
                                    message=f"تایم‌اوت یا خطا: {exc}",
                                )
                                result_idx = idx
                            apply_child(result_idx, child)
                            if child.status == "failed":
                                failed += 1
                else:
                    for i, (svc_id, ep, api_cfg, step_rule, extract_rules, _step_label) in enumerate(
                        combined_items
                    ):
                        mark_running(i)
                        resolved_cfg, inject_errors = _resolve_cfg_for_vars(api_cfg, context_vars)
                        resolved_cfg = _apply_auth_for_step(
                            resolved_cfg, auth_token, i, setup_count
                        )
                        if inject_errors:
                            started = _now_iso()
                            child = _failed_child(
                                index=i,
                                service_id=svc_id,
                                endpoint=ep,
                                started_at=started,
                                message=" · ".join(inject_errors),
                            )
                            idx = i
                            probe_dict = None
                        else:
                            idx, child, probe_dict = run_one(i, svc_id, ep, resolved_cfg, step_rule)

                        apply_child(idx, child)

                        if (
                            child.status == "completed"
                            and extract_rules
                            and probe_dict is not None
                        ):
                            needs_body = any(
                                str(rule.get("source") or "body").strip().lower() != "header"
                                for rule in extract_rules
                            )
                            body_json = parse_probe_body_json(probe_dict) if needs_body else None
                            if needs_body and body_json is None:
                                child = child.model_copy(
                                    update={
                                        "status": "failed",
                                        "log": (child.log or "")
                                        + "\n\nاستخراج متغیر: body JSON کامل در دسترس نیست",
                                        "metrics": {**child.metrics, "passed": False},
                                    }
                                )
                                apply_child(idx, child)
                            else:
                                context_vars, extract_errors = merge_extracted_vars(
                                    context_vars,
                                    body_json,
                                    extract_rules,
                                    parse_probe_headers(probe_dict),
                                )
                                if extract_errors:
                                    child = child.model_copy(
                                        update={
                                            "status": "failed",
                                            "log": (child.log or "")
                                            + "\n\n"
                                            + " · ".join(extract_errors),
                                            "metrics": {
                                                **child.metrics,
                                                "passed": False,
                                                "extracted_vars": context_vars,
                                            },
                                        }
                                    )
                                    apply_child(idx, child)
                                elif context_vars:
                                    child = child.model_copy(
                                        update={
                                            "metrics": {
                                                **child.metrics,
                                                "extracted_vars": context_vars,
                                            }
                                        }
                                    )
                                    apply_child(idx, child)

                        if child.status == "failed":
                            failed += 1
                            if stop_on_failure:
                                for j in range(i + 1, total):
                                    if summary.children[j].status == "pending":
                                        summary.children[j].status = "cancelled"
                                break

                if inline_id and setup_count > 0 and failed == 0:
                    touch_setup_last_run(self.paths, inline_id, summary.run_id)

                ok = total - failed
                summary.status = "failed" if failed else "completed"
                summary.label = label
                summary.metrics = {
                    **summary.metrics,
                    "total": total,
                    "failed": failed,
                    "passed": ok,
                    "extracted_vars": context_vars,
                }
            except Exception as exc:
                summary.status = "failed"
                summary.log = str(exc)
            finally:
                for child in summary.children:
                    if child.status in {"pending", "running"}:
                        child.status = "failed"
                        child.finished_at = _now_iso()
                        if child.started_at:
                            child.elapsed_seconds = _elapsed_seconds(
                                child.started_at, child.finished_at
                            )
                        child.log = child.log or "تست تکمیل نشد — احتمال تایم‌اوت"
                failed = sum(1 for c in summary.children if c.status == "failed")
                ok = total - failed
                summary.finished_at = _now_iso()
                summary.elapsed_seconds = _elapsed_seconds(summary.started_at, summary.finished_at)
                summary.progress_current = sum(
                    1
                    for c in summary.children
                    if c.status in {"completed", "failed", "cancelled"}
                )
                summary.metrics = {
                    **summary.metrics,
                    "total": total,
                    "failed": failed,
                    "passed": ok,
                }
                if summary.status == "running":
                    summary.status = "failed" if failed else "completed"
                self.k6._save_run(summary)

        threading.Thread(target=worker, daemon=True, name=f"probe-batch-{run_id}").start()
        return summary
