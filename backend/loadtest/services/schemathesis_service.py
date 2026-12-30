from __future__ import annotations

import json
import re
import subprocess
import threading
import time
import uuid
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from ..config_loader import ROOT, subprocess_env
from ..keycloak_flags import keycloak_auto_login_schemathesis
from ..run_labels import batch_progress_label
from ..schemas import ContractFinding, RunChildResult, RunSummary
from ..user_paths import UserPaths
from .auth_service import AuthService
from . import job_registry


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _parse_iso(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _elapsed_seconds(started_at: str, finished_at: str | None = None) -> float:
    start = _parse_iso(started_at)
    end = _parse_iso(finished_at) if finished_at else datetime.now(timezone.utc)
    return max(0.0, (end - start).total_seconds())


def _parse_junit(path: Path) -> tuple[list[ContractFinding], int, int]:
    if not path.exists():
        return [], 0, 0
    try:
        root = ET.parse(path).getroot()
    except ET.ParseError:
        return [], 0, 0

    findings: list[ContractFinding] = []
    passed = 0
    failed = 0

    for case in root.iter("testcase"):
        name = case.get("name") or ""
        classname = case.get("classname") or ""
        operation = name or classname
        failure = case.find("failure")
        error = case.find("error")
        if failure is not None or error is not None:
            failed += 1
            node = failure if failure is not None else error
            message = (node.get("message") or node.text or "خطا").strip()
            status_match = re.search(r"\b(\d{3})\b", message)
            findings.append(
                ContractFinding(
                    operation=operation,
                    message=message[:500],
                    status_code=int(status_match.group(1)) if status_match else None,
                    check_name=classname,
                )
            )
        else:
            passed += 1

    return findings, passed, failed


def _parse_summary_from_log(log: str) -> tuple[int, int]:
    passed = failed = 0
    for line in log.splitlines():
        m = re.search(r"(\d+)\s+passed", line, re.I)
        if m:
            passed = int(m.group(1))
        m = re.search(r"(\d+)\s+failed", line, re.I)
        if m:
            failed = int(m.group(1))
    return passed, failed


def _resolve_spec_url(spec_file: Path, fallback: str) -> str:
    """Base URL from OpenAPI servers — hostname aligned with settings base_url."""
    from urllib.parse import urlparse, urlunparse

    fallback = fallback.rstrip("/")
    fallback_parsed = urlparse(fallback)
    try:
        with spec_file.open(encoding="utf-8") as f:
            spec = json.load(f)
        for entry in spec.get("servers") or []:
            url = (entry.get("url") or "").strip().rstrip("/")
            if not url:
                continue
            spec_parsed = urlparse(url)
            if (
                fallback_parsed.netloc
                and spec_parsed.netloc
                and spec_parsed.netloc != fallback_parsed.netloc
            ):
                url = urlunparse(
                    (
                        fallback_parsed.scheme or spec_parsed.scheme,
                        fallback_parsed.netloc,
                        spec_parsed.path,
                        spec_parsed.params,
                        spec_parsed.query,
                        spec_parsed.fragment,
                    )
                ).rstrip("/")
            return url
    except (OSError, json.JSONDecodeError, TypeError, AttributeError):
        pass
    return fallback


def _find_junit_report(artifact_dir: Path) -> Path | None:
    candidates = sorted(
        artifact_dir.glob("junit*.xml"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    return candidates[0] if candidates else None


def _parse_failures_from_log(log: str) -> list[ContractFinding]:
    findings: list[ContractFinding] = []
    if "FAILURES" not in log:
        return findings
    pattern = re.compile(
        r"_{10,}\s*((?:GET|POST|PUT|PATCH|DELETE|TRACE|HEAD|OPTIONS)\s+\S+)\s*_{10,}",
        re.MULTILINE,
    )
    matches = list(pattern.finditer(log))
    for i, match in enumerate(matches):
        operation = match.group(1).strip()
        start = match.end()
        end = matches[i + 1].start() if i + 1 < len(matches) else log.find("======= SUMMARY")
        if end < 0:
            end = len(log)
        body = log[start:end]
        reason = ""
        for line in body.splitlines():
            stripped = line.strip()
            if stripped.startswith("- "):
                reason = stripped[2:].strip()
                break
        status_match = re.search(r"\[(\d{3})\]", body)
        findings.append(
            ContractFinding(
                operation=operation,
                message=(reason or body.strip())[:500],
                status_code=int(status_match.group(1)) if status_match else None,
                check_name="schemathesis",
            )
        )
    return findings


class SchemathesisService:
    def __init__(self, config: dict[str, Any], paths: UserPaths, username: str = ""):
        self.config = config
        self.paths = paths
        self.username = username
        self.auth = AuthService(config, paths)
        self.runs_dir = paths.runs_dir
        self.base_url = config["base_url"].rstrip("/")
        st_cfg = config.get("schemathesis", {})
        self.max_examples = int(st_cfg.get("max_examples", 20))
        self.request_timeout = int(st_cfg.get("request_timeout", 20))

    def _save_run(self, summary: RunSummary) -> None:
        self.runs_dir.mkdir(parents=True, exist_ok=True)
        path = self.runs_dir / summary.run_id / "meta.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("w", encoding="utf-8") as f:
            json.dump(summary.model_dump(), f, ensure_ascii=False, indent=2)

    def _run_one(
        self,
        *,
        job_run_id: str,
        service_id: str,
        service_name: str,
        artifact_dir: Path,
        filter_path: str | None = None,
        filter_method: str | None = None,
        filter_operation_id: str | None = None,
        child_path: str = "*",
        child_method: str = "SCHEMA",
    ) -> RunChildResult:
        spec_file = self.paths.specs_dir / f"{service_id}.json"
        label = f"{service_name} ({service_id})"
        if filter_path and filter_method:
            label = f"{filter_method.upper()} {filter_path} — {service_name}"
        started_at = _now_iso()

        child = RunChildResult(
            index=0,
            service_id=service_id,
            path=child_path,
            method=child_method,
            label=label,
            status="running",
            started_at=started_at,
        )

        if not spec_file.exists():
            child.status = "failed"
            child.finished_at = _now_iso()
            child.elapsed_seconds = _elapsed_seconds(started_at, child.finished_at)
            child.log = f"فایل spec پیدا نشد: {spec_file.name} — ابتدا Swagger را sync کنید"
            child.contract_failed = 1
            child.contract_total = 1
            return child

        artifact_dir.mkdir(parents=True, exist_ok=True)
        cookie = self.auth.get_cookie_header()
        target_url = _resolve_spec_url(spec_file, self.base_url)

        cmd = [
            "schemathesis",
            "run",
            str(spec_file),
            "--url",
            target_url,
            "--checks",
            "all",
            "--max-examples",
            str(self.max_examples),
            "--request-timeout",
            str(self.request_timeout),
            "--report",
            "junit",
            "--report-dir",
            str(artifact_dir),
        ]
        if cookie:
            cmd.extend(["--header", f"Cookie: {cookie}"])
        if filter_operation_id:
            cmd.extend(["--include-operation-id", filter_operation_id])
        elif filter_path and filter_method:
            # Schemathesis v4: path-regex + method filters don't AND reliably; use operation name.
            cmd.extend(["--include-name", f"{filter_method.upper()} {filter_path}"])
        elif filter_path:
            cmd.extend(["--include-path", filter_path])
        if not self.config.get("ssl_verify", False):
            cmd.extend(["--tls-verify", "false"])

        env = subprocess_env(self.config)
        proc = subprocess.Popen(
            cmd,
            cwd=ROOT,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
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

        stdout, _ = proc.communicate() if proc.stdout else ("", "")
        job_registry.set_process(job_run_id, None)
        log = stdout or ""
        proxy_mode = self.config.get("proxy_mode", "no_proxy")
        header = (
            f"[proxy_mode={proxy_mode}] [target_url={target_url}] "
            f"درخواست‌ها به API سرویس (از servers داخل spec)\n\n"
        )
        (artifact_dir / "schemathesis.log").write_text(header + log, encoding="utf-8")

        junit_path = _find_junit_report(artifact_dir)
        findings, passed, failed = _parse_junit(junit_path) if junit_path else ([], 0, 0)
        if passed == 0 and failed == 0:
            log_passed, log_failed = _parse_summary_from_log(log)
            passed, failed = log_passed, log_failed
        if not findings:
            findings = _parse_failures_from_log(log)

        child.finished_at = _now_iso()
        child.elapsed_seconds = _elapsed_seconds(started_at, child.finished_at)
        child.log = header + log
        child.findings = findings[:100]
        child.contract_passed = passed
        child.contract_failed = failed
        child.contract_total = passed + failed

        ran_tests = passed + failed > 0
        if cancelled:
            child.status = "cancelled"
        elif not ran_tests and (proc.returncode or 0) != 0:
            child.status = "failed"
        else:
            child.status = "completed"

        child.metrics = {
            "tool": "schemathesis",
            "passed": passed,
            "failed": failed,
            "total": passed + failed,
            "findings_count": len(findings),
        }
        return child

    def start_contract(
        self,
        *,
        services: list[tuple[str, str]],
        refresh_session: bool = True,
    ) -> RunSummary:
        run_id = uuid.uuid4().hex[:12]
        job_registry.register(run_id)
        total = len(services)
        label = f"{total} سرویس"

        summary = RunSummary(
            run_id=run_id,
            run_type="contract",
            status="running",
            username=self.username,
            label=label,
            started_at=_now_iso(),
            progress_total=total,
            progress_current=0,
            children=[
                RunChildResult(
                    index=i + 1,
                    service_id=svc_id,
                    path="*",
                    method="SCHEMA",
                    label=f"{svc_name} ({svc_id})",
                    status="pending",
                )
                for i, (svc_id, svc_name) in enumerate(services)
            ],
        )
        self._save_run(summary)

        def worker() -> None:
            try:
                if refresh_session and keycloak_auto_login_schemathesis(self.config):
                    self.auth.login(force=False)

                failed_services = 0
                total_passed = 0
                total_failed = 0

                for i, (svc_id, svc_name) in enumerate(services):
                    if job_registry.is_cancelled(run_id):
                        summary.status = "cancelled"
                        for j in range(i, total):
                            if summary.children[j].status == "pending":
                                summary.children[j].status = "cancelled"
                        break

                    summary.progress_current = i + 1
                    summary.current_label = f"{svc_name} ({svc_id})"
                    summary.label = batch_progress_label(label, i + 1, total)
                    summary.children[i].status = "running"
                    summary.children[i].started_at = _now_iso()
                    self._save_run(summary)

                    artifact_dir = self.runs_dir / run_id / svc_id
                    child = self._run_one(
                        job_run_id=run_id,
                        service_id=svc_id,
                        service_name=svc_name,
                        artifact_dir=artifact_dir,
                    )
                    child.index = i + 1
                    summary.children[i] = child
                    total_passed += child.contract_passed
                    total_failed += child.contract_failed
                    if child.status == "failed" or (
                        child.status == "completed" and child.contract_failed > 0
                    ):
                        failed_services += 1
                    self._save_run(summary)

                if summary.status != "cancelled":
                    summary.status = "failed" if failed_services else "completed"
                    summary.label = label
                    summary.metrics = {
                        "tool": "schemathesis",
                        "services_total": total,
                        "services_failed": failed_services,
                        "cases_passed": total_passed,
                        "cases_failed": total_failed,
                    }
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

    def start_endpoint_contract(
        self,
        *,
        service_id: str,
        service_name: str,
        path: str,
        method: str,
        operation_id: str = "",
        refresh_session: bool = True,
    ) -> RunSummary:
        run_id = uuid.uuid4().hex[:12]
        job_registry.register(run_id)
        method_upper = method.upper()
        label = f"{method_upper} {path}"

        summary = RunSummary(
            run_id=run_id,
            run_type="contract",
            status="running",
            username=self.username,
            label=label,
            service_id=service_id,
            path=path,
            method=method_upper,
            started_at=_now_iso(),
            progress_total=1,
            progress_current=0,
            children=[
                RunChildResult(
                    index=1,
                    service_id=service_id,
                    path=path,
                    method=method_upper,
                    label=f"{method_upper} {path}",
                    status="pending",
                )
            ],
        )
        self._save_run(summary)

        def worker() -> None:
            try:
                if refresh_session and keycloak_auto_login_schemathesis(self.config):
                    self.auth.login(force=False)

                if job_registry.is_cancelled(run_id):
                    summary.status = "cancelled"
                    summary.children[0].status = "cancelled"
                    return

                summary.progress_current = 1
                summary.current_label = f"{method_upper} {path}"
                summary.children[0].status = "running"
                summary.children[0].started_at = _now_iso()
                self._save_run(summary)

                artifact_dir = self.runs_dir / run_id / service_id
                child = self._run_one(
                    job_run_id=run_id,
                    service_id=service_id,
                    service_name=service_name,
                    artifact_dir=artifact_dir,
                    filter_path=path,
                    filter_method=method_upper,
                    filter_operation_id=operation_id or None,
                    child_path=path,
                    child_method=method_upper,
                )
                child.index = 1
                summary.children[0] = child
                summary.metrics = child.metrics

                if summary.status != "cancelled":
                    if child.status == "failed":
                        summary.status = "failed"
                    elif child.contract_failed > 0:
                        summary.status = "failed"
                    else:
                        summary.status = "completed"
            except Exception as exc:
                summary.status = "failed"
                summary.log = str(exc)
            finally:
                summary.finished_at = _now_iso()
                summary.elapsed_seconds = _elapsed_seconds(summary.started_at, summary.finished_at)
                summary.progress_current = 1
                self._save_run(summary)
                job_registry.cleanup(run_id)

        thread = threading.Thread(target=worker, daemon=True)
        thread.start()
        job_registry.get(run_id).thread = thread  # type: ignore[union-attr]
        return summary

    def start_scheduled_endpoints_contract(
        self,
        *,
        endpoints: list[tuple[str, str, str, str, str]],
        batch_label: str,
        schedule_id: str = "",
        refresh_session: bool = True,
    ) -> RunSummary:
        """Run Schemathesis on an endpoint list — for scheduling."""
        run_id = uuid.uuid4().hex[:12]
        job_registry.register(run_id)
        total = len(endpoints)

        summary = RunSummary(
            run_id=run_id,
            run_type="contract",
            status="running",
            username=self.username,
            label=batch_label,
            started_at=_now_iso(),
            progress_total=total,
            progress_current=0,
            metrics={"schedule_id": schedule_id, "tool": "schemathesis", "source": "schedule"},
            children=[
                RunChildResult(
                    index=i + 1,
                    service_id=svc_id,
                    path=path,
                    method=method,
                    label=f"{method} {path}",
                    status="pending",
                )
                for i, (svc_id, _svc_name, path, method, _op) in enumerate(endpoints)
            ],
        )
        self._save_run(summary)

        def worker() -> None:
            try:
                if refresh_session and keycloak_auto_login_schemathesis(self.config):
                    self.auth.login(force=False)

                failed = 0
                total_passed = 0
                total_failed = 0

                for i, (svc_id, svc_name, path, method, operation_id) in enumerate(endpoints):
                    if job_registry.is_cancelled(run_id):
                        summary.status = "cancelled"
                        for j in range(i, total):
                            if summary.children[j].status == "pending":
                                summary.children[j].status = "cancelled"
                        break

                    summary.progress_current = i + 1
                    summary.current_label = f"{method} {path}"
                    summary.children[i].status = "running"
                    summary.children[i].started_at = _now_iso()
                    self._save_run(summary)

                    artifact_dir = self.runs_dir / run_id / f"{i + 1:03d}-{svc_id}"
                    child = self._run_one(
                        job_run_id=run_id,
                        service_id=svc_id,
                        service_name=svc_name,
                        artifact_dir=artifact_dir,
                        filter_path=path,
                        filter_method=method,
                        filter_operation_id=operation_id or None,
                        child_path=path,
                        child_method=method,
                    )
                    child.index = i + 1
                    summary.children[i] = child
                    total_passed += child.contract_passed
                    total_failed += child.contract_failed
                    if child.status == "failed" or child.contract_failed > 0:
                        failed += 1
                    self._save_run(summary)

                if summary.status != "cancelled":
                    summary.status = "failed" if failed else "completed"
                    summary.label = label
                    summary.metrics = {
                        **summary.metrics,
                        "endpoints_total": total,
                        "endpoints_failed": failed,
                        "cases_passed": total_passed,
                        "cases_failed": total_failed,
                    }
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
