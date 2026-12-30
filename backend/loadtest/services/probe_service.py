from __future__ import annotations

import json
import time
import uuid
from typing import Any
from urllib.parse import urlencode

from ..keycloak_flags import keycloak_auto_login_k6
from ..schemas import EndpointApiConfig, EndpointInfo, ProbeResult
from ..user_paths import UserPaths
from .auth_service import AuthService, API_REQUEST_TIMEOUT_SEC
from .k6_service import _resolve_run_config
from .schemathesis_service import _resolve_spec_url

BODY_PREVIEW_LIMIT = 512_000
BODY_RAW_PARSE_MAX = 2_000_000
HEADERS_PREVIEW_LIMIT = 200


def probe_settings(config: dict[str, Any]) -> tuple[int, int]:
    probe_cfg = config.get("api_probe") or {}
    workers = int(probe_cfg.get("parallel_workers", 5))
    workers = max(1, min(50, workers))
    timeout = int(probe_cfg.get("request_timeout", probe_cfg.get("timeout", API_REQUEST_TIMEOUT_SEC)))
    st_timeout = (config.get("schemathesis") or {}).get("request_timeout")
    if timeout <= 0 and st_timeout:
        timeout = int(st_timeout)
    timeout = max(1, min(120, timeout))
    return workers, timeout


def parse_response_headers(raw: str) -> dict[str, str]:
    """Parse curl -D dump into a case-preserving header map (duplicates joined)."""
    headers: dict[str, str] = {}
    lower_index: dict[str, str] = {}
    for line in raw.splitlines():
        text = line.rstrip("\r")
        if not text or text.upper().startswith("HTTP/"):
            continue
        if ":" not in text:
            continue
        key, value = text.split(":", 1)
        name = key.strip()
        if not name:
            continue
        val = value.strip()
        key_lower = name.lower()
        existing_key = lower_index.get(key_lower)
        if existing_key is None:
            headers[name] = val
            lower_index[key_lower] = name
            if len(headers) >= HEADERS_PREVIEW_LIMIT:
                break
        else:
            prev = headers.get(existing_key, "")
            headers[existing_key] = f"{prev}, {val}" if prev else val
    return headers


def _looks_like_json_text(text: str) -> bool:
    s = text.lstrip()
    return s.startswith("{") or s.startswith("[")


def _deep_parse_json_strings(value: Any, *, depth: int = 0) -> Any:
    """If a field like result is JSON-in-a-string, unwrap it for display."""
    if depth > 6:
        return value
    if isinstance(value, dict):
        return {k: _deep_parse_json_strings(v, depth=depth + 1) for k, v in value.items()}
    if isinstance(value, list):
        return [_deep_parse_json_strings(v, depth=depth + 1) for v in value]
    if isinstance(value, str):
        text = value.strip()
        if len(text) >= 2 and _looks_like_json_text(text):
            try:
                return _deep_parse_json_strings(json.loads(value), depth=depth + 1)
            except (json.JSONDecodeError, TypeError, ValueError):
                return value
    return value


def _pretty_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, indent=2)

class ProbeService:
    def __init__(self, config: dict[str, Any], paths: UserPaths):
        self.config = config
        self.paths = paths
        self.auth = AuthService(config, paths)

    def probe(
        self,
        *,
        service_id: str,
        swagger_path: str,
        method: str,
        endpoint: EndpointInfo,
        api_config: EndpointApiConfig | None = None,
        refresh_session: bool = True,
    ) -> ProbeResult:
        if refresh_session and keycloak_auto_login_k6(self.config):
            self.auth.login(force=False)

        spec_file = self.paths.specs_dir / f"{service_id}.json"
        base_url = _resolve_spec_url(spec_file, self.config["base_url"].rstrip("/"))

        req_path, query, headers, body, send_body = _resolve_run_config(
            endpoint, swagger_path, method, api_config
        )
        full_path = req_path
        if query:
            encoded = urlencode({k: v for k, v in query.items() if v != ""})
            if encoded:
                full_path = f"{req_path}?{encoded}"

        url = f"{base_url.rstrip('/')}{full_path}"
        method_upper = method.upper()
        _workers, timeout = probe_settings(self.config)

        sessions = self.paths.sessions_dir
        sessions.mkdir(parents=True, exist_ok=True)
        tag = uuid.uuid4().hex[:12]
        out_file = sessions / f"probe-{tag}.bin"
        headers_file = sessions / f"probe-{tag}-headers.txt"

        cmd = [
            *self.auth._curl_base(timeout),
            "-b",
            str(self.auth.paths.cookie_jar),
            "-X",
            method_upper,
            "-D",
            str(headers_file),
            "-o",
            str(out_file),
            "-w",
            "%{http_code}",
        ]
        for key, value in headers.items():
            cmd.extend(["-H", f"{key}: {value}"])

        if method_upper in {"POST", "PUT", "PATCH"} and send_body:
            payload = json.dumps(body if body is not None else {}, ensure_ascii=False)
            cmd.extend(["-H", "Content-Type: application/json", "-d", payload])

        cmd.append(url)

        started = time.monotonic()
        try:
            proc = self.auth._run_curl(cmd, timeout_sec=timeout)
        except RuntimeError as exc:
            elapsed_ms = int((time.monotonic() - started) * 1000)
            out_file.unlink(missing_ok=True)
            headers_file.unlink(missing_ok=True)
            return ProbeResult(
                url=url,
                method=method_upper,
                status_code=0,
                elapsed_ms=elapsed_ms,
                error=str(exc),
            )

        elapsed_ms = int((time.monotonic() - started) * 1000)
        status_code = int(proc.stdout.strip() or "0")
        if status_code == 0 and proc.returncode != 0:
            detail = (proc.stderr or "").strip()
            out_file.unlink(missing_ok=True)
            headers_file.unlink(missing_ok=True)
            return ProbeResult(
                url=url,
                method=method_upper,
                status_code=0,
                elapsed_ms=elapsed_ms,
                error=detail or f"خطای curl (کد {proc.returncode})",
            )

        try:
            raw_body = out_file.read_bytes() if out_file.exists() else b""
            response_headers: dict[str, str] = {}
            content_type = ""
            if headers_file.exists():
                response_headers = parse_response_headers(
                    headers_file.read_text(encoding="utf-8", errors="replace")
                )
                for key, value in response_headers.items():
                    if key.lower() == "content-type":
                        content_type = value
                        break
        finally:
            out_file.unlink(missing_ok=True)
            headers_file.unlink(missing_ok=True)

        body_preview, truncated = self._format_body_preview(raw_body, content_type)
        return ProbeResult(
            url=url,
            method=method_upper,
            status_code=status_code,
            elapsed_ms=elapsed_ms,
            content_type=content_type,
            body_preview=body_preview,
            body_truncated=truncated,
            headers=response_headers,
        )

    @staticmethod
    def _format_body_preview(raw: bytes, content_type: str) -> tuple[str, bool]:
        if not raw:
            return "", False

        parse_bytes = raw if len(raw) <= BODY_RAW_PARSE_MAX else raw[:BODY_RAW_PARSE_MAX]
        text = parse_bytes.decode("utf-8", errors="replace")
        is_json = "json" in (content_type or "").lower() or _looks_like_json_text(text)

        if is_json:
            try:
                parsed = json.loads(text)
                pretty = _pretty_json(_deep_parse_json_strings(parsed))
                if len(pretty.encode("utf-8")) > BODY_PREVIEW_LIMIT:
                    # Cut on a UTF-8 character boundary
                    cut = pretty.encode("utf-8")[:BODY_PREVIEW_LIMIT].decode("utf-8", errors="ignore")
                    return cut.rstrip() + "\n…", True
                # If original raw was larger than parse limit, still mark truncated
                return pretty, len(raw) > BODY_RAW_PARSE_MAX
            except (json.JSONDecodeError, TypeError, ValueError):
                pass

        truncated = len(raw) > BODY_PREVIEW_LIMIT
        snippet = raw[:BODY_PREVIEW_LIMIT].decode("utf-8", errors="replace")
        return snippet, truncated
