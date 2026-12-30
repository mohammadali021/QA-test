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

from ..config import ROOT, proxy_env
from ..models import EndpointApiConfig, EndpointInfo, RunChildResult, RunSummary
from .auth_service import AuthService
from . import job_registry

RUNS_DIR = ROOT / "data" / "runs"
SCRIPTS_DIR = ROOT / "data" / "scripts"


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


def _build_script(
    *,
    path: str,
    method: str,
    ssl_verify: bool,
    query_params: dict[str, str] | None = None,
    extra_headers: dict[str, str] | None = None,
    body: Any | None = None,
    send_body: bool = False,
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

    return f'''import http from "k6/http";
import {{ check, sleep }} from "k6";

export const options = {{
  vus: Number(__ENV.K6_VUS || 10),
  duration: __ENV.K6_DURATION || "30s",
  insecureSkipTLSVerify: {"false" if ssl_verify else "true"},
  thresholds: {{
    http_req_failed: ["rate<0.15"],
    http_req_duration: ["p(95)<3000"],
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
  check(res, {{
    "وضعیت 2xx/3xx": (r) => r.status >= 200 && r.status < 400,
    "زمان پاسخ < 3s": (r) => r.timings.duration < 3000,
  }});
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


class K6Service:
    def __init__(self, config: dict[str, Any]):
        self.config = config
        self.auth = AuthService(config)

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

    def _k6_cmd(self, *, script_path: Path, test_id: str, summary_path: Path, vus: int, duration: str) -> list[str]:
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
            "-e", f"API_BASE_URL={self.config['base_url'].rstrip('/')}",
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
    ) -> tuple[int, str, dict[str, Any], bool]:
        if job_registry.is_cancelled(job_run_id):
            return 130, "", {}, True

        self._ensure_stack()
        summary_path = RUNS_DIR / artifact_run_id / "summary.json"
        summary_path.parent.mkdir(parents=True, exist_ok=True)

        env = {**os.environ, **proxy_env(self.config)}
        env.update({
            "K6_VUS": str(vus),
            "K6_DURATION": duration,
            "API_BASE_URL": self.config["base_url"].rstrip("/"),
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
        RUNS_DIR.mkdir(parents=True, exist_ok=True)
        path = RUNS_DIR / summary.run_id / "meta.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("w", encoding="utf-8") as f:
            json.dump(summary.model_dump(), f, ensure_ascii=False, indent=2)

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
    ) -> RunChildResult:
        req_path, query, headers, body, send_body = _resolve_run_config(
            endpoint, path, method, api_config
        )
        artifact = artifact_run_id or uuid.uuid4().hex[:12]
        test_id = f"shahab-{_slug(service_id)}-{_slug(method)}-{_slug(req_path)}-{artifact[:6]}"
        label = f"{service_id} {method} {req_path}"
        started_at = _now_iso()

        SCRIPTS_DIR.mkdir(parents=True, exist_ok=True)
        script_path = SCRIPTS_DIR / f"{artifact}.js"
        script_path.write_text(
            _build_script(
                path=req_path,
                method=method,
                ssl_verify=bool(self.config.get("ssl_verify", False)),
                query_params=query,
                extra_headers=headers,
                body=body,
                send_body=send_body,
            ),
            encoding="utf-8",
        )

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

        (RUNS_DIR / artifact / "k6.log").write_text(log, encoding="utf-8")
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
            label=f"{service_id} {method} {path}",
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
                if refresh_session and self.config.get("keycloak", {}).get("enabled", True):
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

    def start_batch(
        self,
        *,
        endpoints: list[tuple[str, EndpointInfo, int, str, EndpointApiConfig | None]],
        refresh_session: bool = True,
        batch_label: str | None = None,
    ) -> RunSummary:
        run_id = uuid.uuid4().hex[:12]
        job_registry.register(run_id)
        total = len(endpoints)
        first_vus = endpoints[0][2] if endpoints else 10
        first_duration = endpoints[0][3] if endpoints else "30s"
        label = batch_label or f"اجرای APIهای انتخاب‌شده ({total} مورد)"

        summary = RunSummary(
            run_id=run_id,
            run_type="batch",
            status="running",
            label=label,
            vus=first_vus,
            duration=first_duration,
            started_at=_now_iso(),
            progress_total=total,
            progress_current=0,
            test_id=f"shahab-batch-{run_id[:8]}",
            grafana_url=_grafana_run_url(self.config.get("grafana_url", ""), f"shahab-batch-{run_id[:8]}"),
            k6_dashboard_url=self.config.get("k6_dashboard_url", ""),
            children=[
                RunChildResult(
                    index=i + 1,
                    service_id=svc_id,
                    path=ep.path,
                    method=ep.method.upper(),
                    label=f"{svc_id} {ep.method} {ep.path}",
                    status="pending",
                    vus=ep_vus,
                    duration=ep_duration,
                )
                for i, (svc_id, ep, ep_vus, ep_duration, _cfg) in enumerate(endpoints)
            ],
        )
        self._save_run(summary)

        def worker() -> None:
            try:
                if refresh_session and self.config.get("keycloak", {}).get("enabled", True):
                    self.auth.login(force=False)

                failed = 0
                for i, (svc_id, ep, ep_vus, ep_duration, ep_api_config) in enumerate(endpoints):
                    if job_registry.is_cancelled(run_id):
                        summary.status = "cancelled"
                        for j in range(i, total):
                            if summary.children[j].status == "pending":
                                summary.children[j].status = "cancelled"
                        break

                    summary.progress_current = i + 1
                    summary.current_label = f"{svc_id} {ep.method} {ep.path}"
                    summary.label = f"اجرای انتخاب‌شده ({i + 1}/{total})"
                    summary.children[i].status = "running"
                    summary.children[i].started_at = _now_iso()
                    self._save_run(summary)

                    child = self._execute_one(
                        job_run_id=run_id,
                        service_id=svc_id,
                        path=ep.path,
                        method=ep.method,
                        endpoint=ep,
                        vus=ep_vus,
                        duration=ep_duration,
                        api_config=ep_api_config,
                    )
                    child.index = i + 1
                    child.vus = ep_vus
                    child.duration = ep_duration
                    summary.children[i] = child
                    if child.status == "failed":
                        failed += 1
                    self._save_run(summary)

                if summary.status != "cancelled":
                    summary.status = "failed" if failed else "completed"
                    if failed and failed < total:
                        summary.label = f"اجرای انتخاب‌شده — {total - failed}/{total} موفق"
                    else:
                        summary.label = f"اجرای APIهای انتخاب‌شده ({total} مورد)"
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

        run_dir = RUNS_DIR / run_id
        if run_dir.exists():
            shutil.rmtree(run_dir)

        script = SCRIPTS_DIR / f"{run_id}.js"
        script.unlink(missing_ok=True)
        job_registry.cleanup(run_id)
        return True

    def list_runs(self) -> list[RunSummary]:
        if not RUNS_DIR.exists():
            return []
        runs: list[RunSummary] = []
        for meta in RUNS_DIR.glob("*/meta.json"):
            with meta.open(encoding="utf-8") as f:
                run = RunSummary(**json.load(f))
            if run.started_at:
                runs.append(run)
        runs.sort(key=lambda r: r.started_at, reverse=True)
        return runs

    def get_run(self, run_id: str) -> RunSummary | None:
        meta = RUNS_DIR / run_id / "meta.json"
        if not meta.exists():
            return None
        with meta.open(encoding="utf-8") as f:
            run = RunSummary(**json.load(f))
        if run.status == "running" and run.started_at:
            run.elapsed_seconds = _elapsed_seconds(run.started_at, run.finished_at)
        return run
