from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from urllib.parse import urlencode

from ..config_loader import ROOT, proxy_env
from ..keycloak_flags import keycloak_auto_login_k6
from ..run_labels import batch_progress_label, endpoint_label, k6_single_label, swagger_k6_batch_label
from ..schemas import EndpointApiConfig, EndpointInfo, RunChildResult, RunSummary
from ..user_paths import UserPaths
from .auth_service import AuthService
from . import job_registry
from .schemathesis_service import _resolve_spec_url


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _parse_iso(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _elapsed_seconds(started_at: str, finished_at: str | None = None) -> float:
    start = _parse_iso(started_at)
    end = _parse_iso(finished_at) if finished_at else datetime.now(timezone.utc)
    return max(0.0, (end - start).total_seconds())


def _slug(text: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_-]+", "-", text).strip("-")[:80]


def _grafana_run_url(grafana_url: str, test_id: str) -> str:
    base = str(grafana_url or "").strip()
    if not base:
        return ""
    sep = "&" if "?" in base else "?"
    return f"{base}{sep}var-testid={test_id}"


def _build_check_block(api_rule: dict[str, Any] | None = None) -> str:
    checks: list[str] = []
    rule = api_rule if api_rule and api_rule.get("enabled") else None

    expect_status = list(rule.get("expect_status") or []) if rule else []
    if expect_status:
        statuses = json.dumps([int(s) for s in expect_status])
        checks.append(f'"وضعیت مورد انتظار": (r) => {statuses}.includes(r.status)')
    else:
        checks.append('"وضعیت 2xx/3xx": (r) => r.status >= 200 && r.status < 400')

    max_ms = rule.get("max_elapsed_ms") if rule else None
    if max_ms is not None:
        limit = int(max_ms)
        checks.append(f'"زمان پاسخ < {limit}ms": (r) => r.timings.duration < {limit}')
    else:
        checks.append('"زمان پاسخ < 3s": (r) => r.timings.duration < 3000')

    if rule:
        phrases = rule.get("expect_body_contains") or []
        if isinstance(phrases, str):
            phrases = [phrases] if phrases.strip() else []
        for phrase in phrases:
            text = str(phrase).strip()
            if not text:
                continue
            label = text if len(text) <= 40 else f"{text[:37]}..."
            checks.append(
                f"{json.dumps(f'بدنه شامل: {label}', ensure_ascii=False)}: "
                f"(r) => String(r.body || \"\").includes({json.dumps(text, ensure_ascii=False)})"
            )

    joined = ",\n    ".join(checks)
    return f"""  check(res, {{
    {joined}
  }});"""


def _build_script(
    *,
    path: str,
    method: str,
    ssl_verify: bool,
    query_params: dict[str, str] | None = None,
    extra_headers: dict[str, str] | None = None,
    body: Any | None = None,
    send_body: bool = False,
    http_req_failed_rate: float = 0.15,
    http_req_duration_p95_ms: int = 3000,
    api_rule: dict[str, Any] | None = None,
) -> str:
    method_upper = method.upper()
    query_params = query_params or {}
    extra_headers = extra_headers or {}

    full_path = path
    if query_params:
        encoded = urlencode({k: v for k, v in query_params.items() if v != ""})
        if encoded:
            full_path = f"{path}?{encoded}"

    headers_js = json.dumps(
        {"Content-Type": "application/json", **extra_headers},
        ensure_ascii=False,
    )

    if method_upper in {"POST", "PUT", "PATCH"} and send_body:
        body_js = json.dumps(body if body is not None else {}, ensure_ascii=False)
        call = f"""    const body = {body_js};
    const res = http.{method.lower()}(url, JSON.stringify(body), params);"""
    elif method_upper == "GET":
        call = "    const res = http.get(url, params);"
    elif method_upper == "DELETE":
        call = "    const res = http.del(url, null, params);"
    else:
        call = f'    const res = http.{method.lower()}(url, null, params);'

    check_block = _build_check_block(api_rule)

    return f'''import http from "k6/http";
import {{ check, sleep }} from "k6";

export const options = {{
  vus: Number(__ENV.K6_VUS || 10),
  duration: __ENV.K6_DURATION || "30s",
  insecureSkipTLSVerify: {"false" if ssl_verify else "true"},
  thresholds: {{
    http_req_failed: ["rate<{http_req_failed_rate}"],
    http_req_duration: ["p(95)<{http_req_duration_p95_ms}"],
  }},
}};

const BASE_URL = __ENV.API_BASE_URL;
const COOKIE = __ENV.K6_COOKIE || "";
const path = `{full_path}`;
const extraHeaders = {headers_js};

export default function () {{
  const url = `${{BASE_URL}}${{path}}`;
  const params = {{
    headers: {{
      ...extraHeaders,
      ...(COOKIE ? {{ Cookie: COOKIE }} : {{}}),
    }},
  }};
{call}
{check_block}
  sleep(0.1);
}}
'''


def _rule_has_retry(api_rule: dict[str, Any] | None) -> bool:
    if not api_rule or not api_rule.get("enabled"):
        return False
    retry = api_rule.get("retry")
    return isinstance(retry, dict) and bool(retry.get("enabled"))


def _build_journey_script(
    *,
    steps: list[dict[str, Any]],
    base_urls: dict[str, str] | None = None,
    ssl_verify: bool,
    http_req_failed_rate: float = 0.15,
    http_req_duration_p95_ms: int = 3000,
    initial_vars: dict[str, str] | None = None,
    stop_on_failure: bool = True,
) -> str:
    """One VU journey: sequential steps with {{vars}}, extract, and api_rule retry/poll."""
    base_urls_literal = json.dumps(
        {str(k): str(v).rstrip("/") for k, v in (base_urls or {}).items()},
        ensure_ascii=False,
    )

    initial_vars_js = json.dumps(initial_vars or {}, ensure_ascii=False)
    stop_js = "true" if stop_on_failure else "false"

    step_blocks: list[str] = []
    for index, step in enumerate(steps):
        method = str(step.get("method") or "GET").upper()
        service_id = str(step.get("service_id") or "")
        path = str(step.get("path") or "/")
        query = step.get("query") or {}
        headers = step.get("headers") or {}
        body = step.get("body")
        send_body = bool(step.get("send_body"))
        api_rule = step.get("api_rule") if step.get("api_rule") else None
        extract = []
        for e in step.get("extract") or []:
            name = str(e.get("name") or "").strip()
            if not name:
                continue
            source = str(e.get("source") or "body").strip().lower()
            if source == "header":
                header_name = str(e.get("header") or e.get("json_path") or "").strip()
                if not header_name:
                    continue
                extract.append({"name": name, "source": "header", "header": header_name, "json_path": ""})
            else:
                json_path = str(e.get("json_path") or "").strip()
                if not json_path:
                    continue
                extract.append({"name": name, "source": "body", "header": "", "json_path": json_path})
        label = str(step.get("label") or f"step {index + 1}")
        step_json = json.dumps(
            {
                "service_id": service_id,
                "method": method,
                "path": path,
                "query": query,
                "headers": headers,
                "body": body,
                "send_body": send_body,
                "api_rule": api_rule,
                "extract": extract,
                "label": label,
            },
            ensure_ascii=False,
        )
        step_blocks.append(
            f"""
  // --- step {index + 1}: {label.replace("*/", "* /")} ---
  {{
    const step = {step_json};
    const retryCfg = (step.api_rule && step.api_rule.retry) || {{}};
    const maxAttempts = retryCfg.enabled
      ? Math.max(1, Number(retryCfg.max_attempts) || 1)
      : 1;
    const intervalSec = Math.max(0, Number(retryCfg.interval_ms) || 0) / 1000;
    let failures = [];
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {{
      res = doRequest(step, vars);
      failures = ruleFailures(step.api_rule, res);
      if (!retryCfg.enabled || attempt >= maxAttempts) break;
      if (!shouldRetry(step.api_rule, res, failures)) break;
      if (intervalSec > 0) sleep(intervalSec);
    }}
    const checks = buildChecks(step.api_rule);
    const ok = check(res, checks);
    applyExtract(step.extract, res, vars);
    if (STOP_ON_FAILURE && !ok) return;
  }}"""
        )

    steps_js = "\n".join(step_blocks)

    return f'''import http from "k6/http";
import {{ check, sleep }} from "k6";

export const options = {{
  vus: Number(__ENV.K6_VUS || 10),
  duration: __ENV.K6_DURATION || "30s",
  insecureSkipTLSVerify: {"false" if ssl_verify else "true"},
  thresholds: {{
    http_req_failed: ["rate<{http_req_failed_rate}"],
    http_req_duration: ["p(95)<{http_req_duration_p95_ms}"],
  }},
}};

const DEFAULT_BASE = (__ENV.API_BASE_URL || "").replace(/\\/$/, "");
const BASE_URLS = {base_urls_literal};
const COOKIE = __ENV.K6_COOKIE || "";
const INITIAL_VARS = {initial_vars_js};
const STOP_ON_FAILURE = {stop_js};

function applyVars(value, vars) {{
  if (typeof value === "string") {{
    return value.replace(/\\{{\\{{\\s*([a-zA-Z_][a-zA-Z0-9_]*)\\s*\\}}\\}}/g, (m, key) =>
      Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : m
    );
  }}
  if (Array.isArray(value)) return value.map((v) => applyVars(v, vars));
  if (value && typeof value === "object") {{
    const out = {{}};
    for (const k of Object.keys(value)) out[k] = applyVars(value[k], vars);
    return out;
  }}
  return value;
}}

function getByPath(data, path) {{
  let text = String(path || "").trim();
  if (text.startsWith("$.")) text = text.slice(2);
  let cur = data;
  for (const part of text.split(".")) {{
    if (!part) continue;
    if (Array.isArray(cur)) {{
      const idx = Number(part);
      if (!Number.isFinite(idx)) return undefined;
      cur = cur[idx];
    }} else if (cur && typeof cur === "object") {{
      cur = cur[part];
    }} else {{
      return undefined;
    }}
  }}
  return cur;
}}

function withQuery(path, query, vars) {{
  const q = applyVars(query || {{}}, vars) || {{}};
  const parts = [];
  for (const key of Object.keys(q)) {{
    const val = q[key];
    if (val === "" || val == null) continue;
    parts.push(encodeURIComponent(key) + "=" + encodeURIComponent(String(val)));
  }}
  if (!parts.length) return path;
  return path + (path.includes("?") ? "&" : "?") + parts.join("&");
}}

function baseFor(serviceId) {{
  const mapped = BASE_URLS[serviceId];
  if (mapped) return String(mapped).replace(/\\/$/, "");
  return DEFAULT_BASE;
}}

function doRequest(step, vars) {{
  const method = String(step.method || "GET").toUpperCase();
  const path = withQuery(applyVars(step.path || "/", vars), step.query || {{}}, vars);
  const url = baseFor(step.service_id) + path;
  const headers = {{
    "Content-Type": "application/json",
    ...applyVars(step.headers || {{}}, vars),
    ...(COOKIE ? {{ Cookie: COOKIE }} : {{}}),
  }};
  const params = {{ headers }};
  if ((method === "POST" || method === "PUT" || method === "PATCH") && step.send_body) {{
    const body = applyVars(step.body == null ? {{}} : step.body, vars);
    return http.request(method, url, JSON.stringify(body), params);
  }}
  if (method === "GET") return http.get(url, params);
  if (method === "DELETE") return http.del(url, null, params);
  return http.request(method, url, null, params);
}}

function ruleFailures(rule, res) {{
  const failures = [];
  if (!rule || !rule.enabled) return failures;
  const body = String(res.body || "");
  const status = res.status;
  const expectStatus = rule.expect_status || [];
  if (expectStatus.length && expectStatus.indexOf(status) < 0) failures.push("status");
  if (rule.max_elapsed_ms != null && res.timings.duration > Number(rule.max_elapsed_ms)) {{
    failures.push("latency");
  }}
  let phrases = rule.expect_body_contains || [];
  if (typeof phrases === "string") phrases = phrases ? [phrases] : [];
  for (const p of phrases) {{
    if (p && body.indexOf(p) < 0) failures.push("body");
  }}
  return failures;
}}

function shouldRetry(rule, res, failures) {{
  const retry = (rule && rule.retry) || {{}};
  if (!retry.enabled) return false;
  const body = String(res.body || "");
  const status = res.status;
  const whenContains = retry.when_body_contains || [];
  const whenMissing = retry.when_body_missing || [];
  const whenStatus = retry.when_status || [];
  const hasWhen = whenContains.length || whenMissing.length || whenStatus.length;
  if (whenContains.some((p) => p && body.indexOf(p) >= 0)) return true;
  if (whenMissing.some((p) => p && body.indexOf(p) < 0)) return true;
  if (whenStatus.indexOf(status) >= 0) return true;
  if (failures.length && !hasWhen) return true;
  return false;
}}

function buildChecks(rule) {{
  const checks = {{}};
  const enabled = rule && rule.enabled;
  const expectStatus = enabled ? (rule.expect_status || []) : [];
  if (expectStatus.length) {{
    checks["وضعیت مورد انتظار"] = (r) => expectStatus.indexOf(r.status) >= 0;
  }} else {{
    checks["وضعیت 2xx/3xx"] = (r) => r.status >= 200 && r.status < 400;
  }}
  if (enabled && rule.max_elapsed_ms != null) {{
    const limit = Number(rule.max_elapsed_ms);
    checks["زمان پاسخ"] = (r) => r.timings.duration < limit;
  }} else {{
    checks["زمان پاسخ < 3s"] = (r) => r.timings.duration < 3000;
  }}
  if (enabled) {{
    let phrases = rule.expect_body_contains || [];
    if (typeof phrases === "string") phrases = phrases ? [phrases] : [];
    for (const p of phrases) {{
      if (!p) continue;
      const label = p.length > 40 ? p.slice(0, 37) + "..." : p;
      checks["بدنه شامل: " + label] = (r) => String(r.body || "").indexOf(p) >= 0;
    }}
  }}
  return checks;
}}

function applyExtract(extractRules, res, vars) {{
  if (!extractRules || !extractRules.length) return;
  let data = null;
  let bodyParsed = false;
  for (const rule of extractRules) {{
    const name = String(rule.name || "").trim();
    if (!name) continue;
    const source = String(rule.source || "body").toLowerCase();
    if (source === "header") {{
      const headerName = String(rule.header || rule.json_path || "").trim();
      if (!headerName) continue;
      const headers = res.headers || {{}};
      let value = headers[headerName];
      if (value == null) value = headers[headerName.toLowerCase()];
      if (value == null) {{
        const lower = headerName.toLowerCase();
        for (const key of Object.keys(headers)) {{
          if (String(key).toLowerCase() === lower) {{
            value = headers[key];
            break;
          }}
        }}
      }}
      vars[name] = value == null ? "" : String(value);
      continue;
    }}
    if (!bodyParsed) {{
      bodyParsed = true;
      try {{
        data = res.json();
      }} catch (e) {{
        data = null;
      }}
    }}
    if (data == null) continue;
    const path = String(rule.json_path || "").trim();
    if (!path) continue;
    const value = getByPath(data, path);
    if (value == null) vars[name] = "";
    else if (typeof value === "object") vars[name] = JSON.stringify(value);
    else vars[name] = String(value);
  }}
}}

export default function () {{
  const vars = Object.assign({{}}, INITIAL_VARS);
  let res = null;
{steps_js}
  sleep(0.1);
}}
'''


def _resolve_run_config(
    endpoint: EndpointInfo | None,
    swagger_path: str,
    method: str,
    api_config: EndpointApiConfig | None,
) -> tuple[str, dict[str, str], dict[str, str], Any | None, bool]:
    req_path = swagger_path
    query: dict[str, str] = {}
    headers: dict[str, str] = {}
    body: Any | None = None

    if api_config:
        if api_config.path:
            req_path = api_config.path
        query = dict(api_config.query_params or {})
        headers = dict(api_config.headers or {})
        body = api_config.body
        if body is None and endpoint is not None and endpoint.default_body is not None:
            body = endpoint.default_body
    elif endpoint is not None:
        query = dict(endpoint.default_query_params or {})
        if endpoint.default_body is not None:
            body = endpoint.default_body

    method_upper = method.upper()
    send_body = method_upper in {"POST", "PUT", "PATCH"} and (
        body is not None or (endpoint is not None and endpoint.request_body)
    )
    return req_path, query, headers, body, send_body


K6BatchItem = tuple[
    str,
    EndpointInfo,
    int,
    str,
    EndpointApiConfig | None,
    dict[str, Any] | None,
    str,
    dict[str, Any] | None,
]


def _normalize_k6_batch_endpoints(
    endpoints: list[Any],
) -> list[K6BatchItem]:
    normalized: list[K6BatchItem] = []
    for item in endpoints:
        length = len(item)
        if length == 5:
            normalized.append((item[0], item[1], item[2], item[3], item[4], None, "", None))
        elif length == 6:
            normalized.append((item[0], item[1], item[2], item[3], item[4], item[5], "", None))
        elif length == 7:
            normalized.append((item[0], item[1], item[2], item[3], item[4], item[5], item[6], None))
        else:
            normalized.append(item)
    return normalized


class K6Service:
    def __init__(self, config: dict[str, Any], paths: UserPaths, username: str = ""):
        self.config = config
        self.paths = paths
        self.username = username
        self.auth = AuthService(config, paths)
        self.runs_dir = paths.runs_dir
        self.scripts_dir = paths.scripts_dir

    def _k6_thresholds(
        self,
        service_id: str,
        method: str,
        path: str,
        step_k6_rule: dict[str, Any] | None = None,
    ) -> tuple[float, int]:
        override = step_k6_rule if step_k6_rule and step_k6_rule.get("enabled") else {}
        failed = float(override.get("http_req_failed_rate", 0.15))
        p95 = int(override.get("http_req_duration_p95_ms", 3000))
        return failed, p95

    def _has_docker(self) -> bool:
        from shutil import which
        return which("docker") is not None

    def _has_k6(self) -> bool:
        from shutil import which
        return which("k6") is not None

    def _ensure_stack(self) -> None:
        if not self._has_docker():
            return
        subprocess.run(
            ["docker", "compose", "up", "-d", "prometheus", "grafana"],
            cwd=ROOT,
            check=False,
            capture_output=True,
            env={**os.environ, **proxy_env(self.config)},
        )

    def _service_base_url(self, service_id: str) -> str:
        spec_file = self.paths.specs_dir / f"{service_id}.json"
        return _resolve_spec_url(spec_file, self.config["base_url"].rstrip("/"))

    def _k6_cmd(
        self,
        *,
        script_path: Path,
        test_id: str,
        summary_path: Path,
        vus: int,
        duration: str,
        api_base_url: str,
    ) -> list[str]:
        run_mode = self.config.get("k6", {}).get("run_mode", "host")
        if run_mode == "docker" and not self._has_docker():
            run_mode = "host"

        if run_mode == "host" or self._has_k6():
            return [
                "k6", "run", "-o", "experimental-prometheus-rw",
                "--tag", f"testid={test_id}",
                "--summary-export", str(summary_path),
                str(script_path),
            ]

        rel_script = script_path.relative_to(ROOT)
        run_id = summary_path.parent.name
        return [
            "docker", "compose", "--profile", "tools", "run", "--rm",
            "-e", f"K6_VUS={vus}",
            "-e", f"K6_DURATION={duration}",
            "-e", f"API_BASE_URL={api_base_url.rstrip('/')}",
            "-e", f"K6_COOKIE={self.auth.get_cookie_header()}",
            "k6", "run", "-o", "experimental-prometheus-rw",
            "--tag", f"testid={test_id}",
            "--summary-export", f"/work/data/runs/{run_id}/summary.json",
            f"/work/{rel_script.as_posix()}",
        ]

    def _run_k6(
        self,
        *,
        job_run_id: str,
        script_path: Path,
        test_id: str,
        vus: int,
        duration: str,
        artifact_run_id: str,
        api_base_url: str,
    ) -> tuple[int, str, dict[str, Any], bool]:
        if job_registry.is_cancelled(job_run_id):
            return 130, "", {}, True

        self._ensure_stack()
        summary_path = self.runs_dir / artifact_run_id / "summary.json"
        summary_path.parent.mkdir(parents=True, exist_ok=True)

        env = {**os.environ, **proxy_env(self.config)}
        env.update({
            "K6_VUS": str(vus),
            "K6_DURATION": duration,
            "API_BASE_URL": api_base_url.rstrip("/"),
            "K6_COOKIE": self.auth.get_cookie_header(),
            "K6_PROMETHEUS_RW_SERVER_URL": "http://prometheus:9090/api/v1/write",
            "K6_PROMETHEUS_RW_TREND_STATS": "p(95),p(99),min,max",
        })

        cmd = self._k6_cmd(
            script_path=script_path,
            test_id=test_id,
            summary_path=summary_path,
            vus=vus,
            duration=duration,
            api_base_url=api_base_url,
        )
        proc = subprocess.Popen(
            cmd,
            cwd=ROOT,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=env,
        )
        job_registry.set_process(job_run_id, proc)

        cancelled = False
        while proc.poll() is None:
            if job_registry.is_cancelled(job_run_id):
                cancelled = True
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill()
                break
            time.sleep(0.25)

        stdout, stderr = proc.communicate() if proc.stdout else ("", "")
        job_registry.set_process(job_run_id, None)

        if cancelled:
            log = (stdout or "") + ("\n" + stderr if stderr else "") + "\n[cancelled]"
            return 130, log, {}, True

        log = (stdout or "") + ("\n" + stderr if stderr else "")
        metrics: dict[str, Any] = {}
        if summary_path.exists():
            with summary_path.open(encoding="utf-8") as f:
                metrics = json.load(f)
        return proc.returncode or 0, log, metrics, False

    def _save_run(self, summary: RunSummary) -> None:
        self.runs_dir.mkdir(parents=True, exist_ok=True)
        path = self.runs_dir / summary.run_id / "meta.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".json.tmp")
        with tmp.open("w", encoding="utf-8") as f:
            json.dump(summary.model_dump(), f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)

    def _execute_one(
        self,
        *,
        job_run_id: str,
        service_id: str,
        path: str,
        method: str,
        endpoint: EndpointInfo | None,
        vus: int,
        duration: str,
        artifact_run_id: str | None = None,
        api_config: EndpointApiConfig | None = None,
        step_k6_rule: dict[str, Any] | None = None,
        step_label: str = "",
        step_api_rule: dict[str, Any] | None = None,
    ) -> RunChildResult:
        req_path, query, headers, body, send_body = _resolve_run_config(
            endpoint, path, method, api_config
        )
        artifact = artifact_run_id or uuid.uuid4().hex[:12]
        test_id = f"shahab-{_slug(service_id)}-{_slug(method)}-{_slug(req_path)}-{artifact[:6]}"
        label = endpoint_label(method, req_path, step_label=step_label)
        started_at = _now_iso()

        self.scripts_dir.mkdir(parents=True, exist_ok=True)
        script_path = self.scripts_dir / f"{artifact}.js"
        failed_rate, p95_ms = self._k6_thresholds(service_id, method, path, step_k6_rule)
        script_path.write_text(
            _build_script(
                path=req_path,
                method=method,
                ssl_verify=bool(self.config.get("ssl_verify", False)),
                query_params=query,
                extra_headers=headers,
                body=body,
                send_body=send_body,
                http_req_failed_rate=failed_rate,
                http_req_duration_p95_ms=p95_ms,
                api_rule=step_api_rule,
            ),
            encoding="utf-8",
        )

        api_base_url = self._service_base_url(service_id)

        child = RunChildResult(
            index=0,
            service_id=service_id,
            path=req_path,
            method=method.upper(),
            label=label,
            test_id=test_id,
            status="running",
            vus=vus,
            duration=duration,
            started_at=started_at,
            grafana_url=_grafana_run_url(self.config.get("grafana_url", ""), test_id),
        )

        code, log, metrics, cancelled = self._run_k6(
            job_run_id=job_run_id,
            script_path=script_path,
            test_id=test_id,
            vus=vus,
            duration=duration,
            artifact_run_id=artifact,
            api_base_url=api_base_url,
        )
        finished_at = _now_iso()
        child.finished_at = finished_at
        child.elapsed_seconds = _elapsed_seconds(started_at, finished_at)
        child.log = log
        child.metrics = metrics

        if cancelled:
            child.status = "cancelled"
        elif code == 0:
            child.status = "completed"
        else:
            child.status = "failed"

        (self.runs_dir / artifact / "k6.log").write_text(log, encoding="utf-8")
        return child

    def start_single(
        self,
        *,
        service_id: str,
        path: str,
        method: str,
        endpoint: EndpointInfo | None,
        vus: int,
        duration: str,
        refresh_session: bool = True,
        api_config: EndpointApiConfig | None = None,
    ) -> RunSummary:
        run_id = uuid.uuid4().hex[:12]
        job_registry.register(run_id)

        summary = RunSummary(
            run_id=run_id,
            run_type="single",
            status="running",
            username=self.username,
            label=k6_single_label(method, path),
            service_id=service_id,
            path=path,
            method=method.upper(),
            vus=vus,
            duration=duration,
            started_at=_now_iso(),
            progress_total=1,
            k6_dashboard_url=self.config.get("k6_dashboard_url", ""),
        )
        self._save_run(summary)

        def worker() -> None:
            try:
                if refresh_session and keycloak_auto_login_k6(self.config):
                    self.auth.login(force=False)
                if job_registry.is_cancelled(run_id):
                    summary.status = "cancelled"
                    summary.finished_at = _now_iso()
                    summary.elapsed_seconds = _elapsed_seconds(summary.started_at, summary.finished_at)
                    self._save_run(summary)
                    return

                summary.progress_current = 1
                summary.current_label = summary.label
                self._save_run(summary)

                child = self._execute_one(
                    job_run_id=run_id,
                    service_id=service_id,
                    path=path,
                    method=method,
                    endpoint=endpoint,
                    vus=vus,
                    duration=duration,
                    artifact_run_id=run_id,
                    api_config=api_config,
                )
                child.index = 1
                summary.children = [child]
                summary.test_id = child.test_id
                summary.metrics = child.metrics
                summary.log = child.log
                summary.grafana_url = child.grafana_url
                summary.status = child.status if child.status != "pending" else "failed"
                if child.status == "cancelled":
                    summary.status = "cancelled"
                elif child.status == "failed":
                    summary.status = "failed"
                else:
                    summary.status = "completed"
            except Exception as exc:
                summary.status = "failed"
                summary.log = str(exc)
            finally:
                summary.finished_at = _now_iso()
                summary.elapsed_seconds = _elapsed_seconds(summary.started_at, summary.finished_at)
                self._save_run(summary)
                job_registry.cleanup(run_id)

        thread = threading.Thread(target=worker, daemon=True)
        thread.start()
        job_registry.get(run_id).thread = thread  # type: ignore[union-attr]
        return summary

    def start_scenario_journey(
        self,
        *,
        steps: list[dict[str, Any]],
        vus: int,
        duration: str,
        batch_label: str,
        refresh_session: bool = True,
        stop_on_failure: bool = True,
        initial_vars: dict[str, str] | None = None,
        source: str = "scenario",
        scenario_id: str = "",
        schedule_id: str = "",
        setup_id: str = "",
        setup_runs: list[RunSummary] | None = None,
        http_req_failed_rate: float = 0.15,
        http_req_duration_p95_ms: int = 3000,
        workload_model: str = "closed",
    ) -> RunSummary:
        """Run all scenario steps as one k6 script per VU (extract + rule poll)."""
        run_id = uuid.uuid4().hex[:12]
        job_registry.register(run_id)
        setup_run_ids = [r.run_id for r in (setup_runs or []) if getattr(r, "run_id", None)]
        first_service = str(steps[0].get("service_id") or "") if steps else ""
        base_urls = {
            str(step.get("service_id") or ""): self._service_base_url(str(step.get("service_id") or ""))
            for step in steps
            if step.get("service_id")
        }
        api_base_url = base_urls.get(first_service) or self.config.get("base_url", "")
        test_id = f"shahab-journey-{run_id[:8]}"
        label = batch_label or "سناریو k6"

        summary = RunSummary(
            run_id=run_id,
            run_type="batch",
            status="running",
            username=self.username,
            label=label,
            vus=vus,
            duration=duration,
            started_at=_now_iso(),
            progress_total=1,
            progress_current=0,
            test_id=test_id,
            grafana_url=_grafana_run_url(self.config.get("grafana_url", ""), test_id),
            k6_dashboard_url=self.config.get("k6_dashboard_url", ""),
            metrics={
                "tool": "k6",
                "source": source,
                "scenario_id": scenario_id,
                "schedule_id": schedule_id,
                "setup_id": setup_id or None,
                "setup_run_ids": setup_run_ids or None,
                "journey": True,
                "k6_workload_model": workload_model or "workflow",
                "step_count": len(steps),
                "stop_on_failure": stop_on_failure,
            },
            children=[
                RunChildResult(
                    index=1,
                    service_id=first_service,
                    path=str(steps[0].get("path") or "/") if steps else "/",
                    method=str(steps[0].get("method") or "GET").upper() if steps else "GET",
                    label=label,
                    status="pending",
                    vus=vus,
                    duration=duration,
                )
            ],
        )
        self._save_run(summary)

        def worker() -> None:
            try:
                if refresh_session and keycloak_auto_login_k6(self.config):
                    self.auth.login(force=False)

                if job_registry.is_cancelled(run_id):
                    summary.status = "cancelled"
                    summary.children[0].status = "cancelled"
                    return

                self.scripts_dir.mkdir(parents=True, exist_ok=True)
                script_path = self.scripts_dir / f"{run_id}.js"
                script_path.write_text(
                    _build_journey_script(
                        steps=steps,
                        base_urls=base_urls,
                        ssl_verify=bool(self.config.get("ssl_verify", False)),
                        http_req_failed_rate=http_req_failed_rate,
                        http_req_duration_p95_ms=http_req_duration_p95_ms,
                        initial_vars=initial_vars,
                        stop_on_failure=stop_on_failure,
                    ),
                    encoding="utf-8",
                )

                summary.progress_current = 1
                summary.current_label = label
                summary.children[0].status = "running"
                summary.children[0].started_at = _now_iso()
                self._save_run(summary)

                code, log, metrics, cancelled = self._run_k6(
                    job_run_id=run_id,
                    script_path=script_path,
                    test_id=test_id,
                    vus=vus,
                    duration=duration,
                    artifact_run_id=run_id,
                    api_base_url=str(api_base_url),
                )
                finished_at = _now_iso()
                child = summary.children[0]
                child.finished_at = finished_at
                child.elapsed_seconds = _elapsed_seconds(child.started_at or summary.started_at, finished_at)
                child.log = log
                child.metrics = metrics
                child.test_id = test_id
                child.grafana_url = summary.grafana_url
                if cancelled:
                    child.status = "cancelled"
                    summary.status = "cancelled"
                elif code == 0:
                    child.status = "completed"
                    summary.status = "completed"
                else:
                    child.status = "failed"
                    summary.status = "failed"
                summary.metrics = {
                    **(summary.metrics or {}),
                    **(metrics or {}),
                    "journey": True,
                }
                summary.log = log
                (self.runs_dir / run_id / "k6.log").write_text(log, encoding="utf-8")
            except Exception as exc:
                summary.status = "failed"
                summary.log = str(exc)
                if summary.children:
                    summary.children[0].status = "failed"
                    summary.children[0].log = str(exc)
            finally:
                summary.finished_at = _now_iso()
                summary.elapsed_seconds = _elapsed_seconds(summary.started_at, summary.finished_at)
                self._save_run(summary)
                job_registry.cleanup(run_id)

        thread = threading.Thread(target=worker, daemon=True)
        thread.start()
        job_registry.get(run_id).thread = thread  # type: ignore[union-attr]
        return summary

    def start_batch(
        self,
        *,
        endpoints: list[Any],
        refresh_session: bool = True,
        batch_label: str | None = None,
        stop_on_failure: bool = False,
        retry_max_attempts: int | None = None,
        retry_interval_ms: int = 1000,
        source: str = "manual",
        scenario_id: str = "",
        schedule_id: str = "",
        setup_id: str = "",
        setup_runs: list[RunSummary] | None = None,
        workload_model: str = "closed",
    ) -> RunSummary:
        normalized_endpoints = _normalize_k6_batch_endpoints(endpoints)
        max_attempts = max(1, int(retry_max_attempts)) if retry_max_attempts else 1
        retry_pause_sec = max(0, int(retry_interval_ms)) / 1000.0
        run_id = uuid.uuid4().hex[:12]
        job_registry.register(run_id)
        total = len(normalized_endpoints)
        first_vus = normalized_endpoints[0][2] if normalized_endpoints else 10
        first_duration = normalized_endpoints[0][3] if normalized_endpoints else "30s"
        label = batch_label or swagger_k6_batch_label(total)
        setup_run_ids = [r.run_id for r in (setup_runs or []) if getattr(r, "run_id", None)]

        summary = RunSummary(
            run_id=run_id,
            run_type="batch",
            status="running",
            username=self.username,
            label=label,
            vus=first_vus,
            duration=first_duration,
            started_at=_now_iso(),
            progress_total=total,
            progress_current=0,
            test_id=f"shahab-batch-{run_id[:8]}",
            grafana_url=_grafana_run_url(self.config.get("grafana_url", ""), f"shahab-batch-{run_id[:8]}"),
            k6_dashboard_url=self.config.get("k6_dashboard_url", ""),
            metrics={
                "tool": "k6",
                "source": source,
                "scenario_id": scenario_id,
                "schedule_id": schedule_id,
                "setup_id": setup_id or None,
                "setup_run_ids": setup_run_ids or None,
                "k6_workload_model": workload_model or "closed",
                "stop_on_failure": stop_on_failure,
                "retry_max_attempts": retry_max_attempts,
                "retry_interval_ms": retry_interval_ms if max_attempts > 1 else None,
            },
            children=[
                RunChildResult(
                    index=i + 1,
                    service_id=svc_id,
                    path=ep.path,
                    method=ep.method.upper(),
                    label=endpoint_label(ep.method, ep.path, step_label=step_label),
                    status="pending",
                    vus=ep_vus,
                    duration=ep_duration,
                )
                for i, (svc_id, ep, ep_vus, ep_duration, _cfg, _k6, step_label, _api_rule) in enumerate(
                    normalized_endpoints
                )
            ],
        )
        self._save_run(summary)

        def worker() -> None:
            try:
                if refresh_session and keycloak_auto_login_k6(self.config):
                    self.auth.login(force=False)

                failed = 0
                for i, (
                    svc_id,
                    ep,
                    ep_vus,
                    ep_duration,
                    ep_api_config,
                    step_k6_rule,
                    step_label,
                    step_api_rule,
                ) in enumerate(normalized_endpoints):
                    if job_registry.is_cancelled(run_id):
                        summary.status = "cancelled"
                        for j in range(i, total):
                            if summary.children[j].status == "pending":
                                summary.children[j].status = "cancelled"
                        break

                    child_label = endpoint_label(ep.method, ep.path, step_label=step_label)
                    summary.progress_current = i + 1
                    summary.current_label = child_label
                    summary.label = batch_progress_label(label, i + 1, total)
                    summary.children[i].status = "running"
                    summary.children[i].started_at = _now_iso()
                    self._save_run(summary)

                    child = None
                    for attempt in range(1, max_attempts + 1):
                        child = self._execute_one(
                            job_run_id=run_id,
                            service_id=svc_id,
                            path=ep.path,
                            method=ep.method,
                            endpoint=ep,
                            vus=ep_vus,
                            duration=ep_duration,
                            api_config=ep_api_config,
                            step_k6_rule=step_k6_rule,
                            step_label=step_label,
                            step_api_rule=step_api_rule,
                        )
                        if child.status != "failed" or attempt >= max_attempts:
                            if attempt > 1:
                                prior_log = child.log or ""
                                child = child.model_copy(
                                    update={
                                        "log": f"[{attempt} تلاش]\n{prior_log}".strip(),
                                        "metrics": {
                                            **(child.metrics or {}),
                                            "retry_attempts": attempt,
                                        },
                                    }
                                )
                            break
                        if retry_pause_sec > 0:
                            time.sleep(retry_pause_sec)
                    assert child is not None
                    child.index = i + 1
                    child.vus = ep_vus
                    child.duration = ep_duration
                    summary.children[i] = child
                    if child.status == "failed":
                        failed += 1
                        if stop_on_failure:
                            for j in range(i + 1, total):
                                if summary.children[j].status == "pending":
                                    summary.children[j].status = "cancelled"
                            break
                    self._save_run(summary)

                if summary.status != "cancelled":
                    summary.status = "failed" if failed else "completed"
                    summary.label = label
            except Exception as exc:
                summary.status = "failed"
                summary.log = str(exc)
            finally:
                summary.finished_at = _now_iso()
                summary.elapsed_seconds = _elapsed_seconds(summary.started_at, summary.finished_at)
                summary.progress_current = sum(
                    1 for c in summary.children if c.status in {"completed", "failed", "cancelled"}
                )
                self._save_run(summary)
                job_registry.cleanup(run_id)

        thread = threading.Thread(target=worker, daemon=True)
        thread.start()
        job_registry.get(run_id).thread = thread  # type: ignore[union-attr]
        return summary

    def cancel(self, run_id: str) -> RunSummary | None:
        summary = self.get_run(run_id)
        if not summary:
            return None
        if summary.status != "running":
            return summary
        job_registry.request_cancel(run_id)
        summary.status = "cancelled"
        summary.finished_at = _now_iso()
        summary.elapsed_seconds = _elapsed_seconds(summary.started_at, summary.finished_at)
        for child in summary.children:
            if child.status in {"pending", "running"}:
                child.status = "cancelled"
        self._save_run(summary)
        return summary

    def delete_run(self, run_id: str) -> bool:
        summary = self.get_run(run_id)
        if not summary:
            return False
        if summary.status == "running":
            self.cancel(run_id)

        child_run_ids: list[str] = []
        if summary.run_type == "schedule":
            metrics_ids = summary.metrics.get("child_run_ids")
            if isinstance(metrics_ids, list):
                child_run_ids = [str(item) for item in metrics_ids if item]
            else:
                child_run_ids = [
                    str(child.path)
                    for child in summary.children
                    if child.path and child.metrics.get("scenario_run_id")
                ]

        run_dir = self.runs_dir / run_id
        if run_dir.exists():
            shutil.rmtree(run_dir)

        script = self.scripts_dir / f"{run_id}.js"
        script.unlink(missing_ok=True)
        job_registry.cleanup(run_id)

        for child_run_id in child_run_ids:
            if child_run_id and child_run_id != run_id:
                self.delete_run(child_run_id)

        return True

    def list_runs(self) -> list[RunSummary]:
        if not self.runs_dir.exists():
            return []
        runs: list[RunSummary] = []
        for meta in self.runs_dir.glob("*/meta.json"):
            try:
                with meta.open(encoding="utf-8") as f:
                    run = RunSummary(**json.load(f))
            except (OSError, json.JSONDecodeError, TypeError, ValueError):
                continue
            if run.started_at:
                runs.append(run)
        runs.sort(key=lambda r: r.started_at, reverse=True)
        return runs

    def get_run(self, run_id: str) -> RunSummary | None:
        meta = self.runs_dir / run_id / "meta.json"
        if not meta.exists():
            return None
        try:
            with meta.open(encoding="utf-8") as f:
                run = RunSummary(**json.load(f))
        except (OSError, json.JSONDecodeError, TypeError, ValueError):
            return None
        if run.status == "running" and run.started_at:
            run.elapsed_seconds = _elapsed_seconds(run.started_at, run.finished_at)
        return run
