from __future__ import annotations

import json
import os
import re
import subprocess
import threading
import time
import uuid
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from ..config import ROOT, proxy_env
from ..models import ContractFinding, RunChildResult, RunSummary
from .auth_service import AuthService
from . import job_registry
from .swagger_service import SPECS_DIR

RUNS_DIR = ROOT / "data" / "runs"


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


class SchemathesisService:
    def __init__(self, config: dict[str, Any]):
        self.config = config
        self.auth = AuthService(config)
        self.base_url = config["base_url"].rstrip("/")
        st_cfg = config.get("schemathesis", {})
        self.max_examples = int(st_cfg.get("max_examples", 20))
        self.request_timeout = int(st_cfg.get("request_timeout", 20))

    def _save_run(self, summary: RunSummary) -> None:
        RUNS_DIR.mkdir(parents=True, exist_ok=True)
        path = RUNS_DIR / summary.run_id / "meta.json"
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
    ) -> RunChildResult:
        spec_file = SPECS_DIR / f"{service_id}.json"
        label = f"{service_name} ({service_id})"
        started_at = _now_iso()

        child = RunChildResult(
            index=0,
            service_id=service_id,
            path="*",
            method="SCHEMA",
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

        cmd = [
            "schemathesis",
            "run",
            str(spec_file),
            "--url",
            self.base_url,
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
        if not self.config.get("ssl_verify", False):
            cmd.extend(["--tls-verify", "false"])

        env = {**os.environ, **proxy_env(self.config)}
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
        (artifact_dir / "schemathesis.log").write_text(log, encoding="utf-8")

        junit_path = artifact_dir / "junit.xml"
        findings, passed, failed = _parse_junit(junit_path)
        if passed == 0 and failed == 0:
            log_passed, log_failed = _parse_summary_from_log(log)
            passed, failed = log_passed, log_failed

        child.finished_at = _now_iso()
        child.elapsed_seconds = _elapsed_seconds(started_at, child.finished_at)
        child.log = log
        child.findings = findings[:100]
        child.contract_passed = passed
        child.contract_failed = failed
        child.contract_total = passed + failed

        if cancelled:
            child.status = "cancelled"
        elif proc.returncode == 0 and failed == 0:
            child.status = "completed"
        elif failed > 0 or (proc.returncode or 0) != 0:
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
        label = f"Schemathesis — {total} سرویس"

        summary = RunSummary(
            run_id=run_id,
            run_type="contract",
            status="running",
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
                if refresh_session and self.config.get("keycloak", {}).get("enabled", True):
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
                    summary.label = f"Schemathesis ({i + 1}/{total}) — {svc_name}"
                    summary.children[i].status = "running"
                    summary.children[i].started_at = _now_iso()
                    self._save_run(summary)

                    artifact_dir = RUNS_DIR / run_id / svc_id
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
                    if child.status == "failed":
                        failed_services += 1
                    self._save_run(summary)

                if summary.status != "cancelled":
                    summary.status = "failed" if failed_services else "completed"
                    summary.label = (
                        f"Schemathesis — {total - failed_services}/{total} سرویس OK"
                        if failed_services
                        else f"Schemathesis — {total} سرویس"
                    )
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
