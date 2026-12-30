from __future__ import annotations

import json
import subprocess
from datetime import datetime, timezone
from http.cookiejar import MozillaCookieJar
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx

from ..config_loader import proxy_env
from ..keycloak_flags import keycloak_auto_login_k6, keycloak_auto_login_schemathesis
from ..user_paths import UserPaths
from ..playwright_defaults import env_vars_to_dict, keycloak_login_url_for_config, merge_env_vars
from .cache_service import session_source
from .playwright_auth_service import PlaywrightAuthService

API_REQUEST_TIMEOUT_SEC = 20


def _host_from_url(url: str) -> str:
    return urlparse(url).hostname or ""


def _normalize_url(url: str) -> str:
    url = url.strip()
    if not url:
        return url
    if not url.startswith(("http://", "https://")):
        return f"https://{url}"
    return url


def _resolve_hosts_from_config(config: dict[str, Any]) -> list[tuple[str, int]]:
    entries: list[tuple[str, int]] = []
    seen: set[str] = set()

    def add(url: str) -> None:
        if not url:
            return
        parsed = urlparse(_normalize_url(url))
        host = parsed.hostname
        if not host or host in seen:
            return
        seen.add(host)
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        entries.append((host, port))

    add(config.get("base_url", ""))
    auth = config.get("auth") or {}
    if str(auth.get("mode") or "keycloak") == "sso":
        from ..playwright_defaults import env_vars_to_dict, merge_env_vars

        env = env_vars_to_dict(merge_env_vars(config))
        add(env.get("KEYCLOAK_AUTH_URL", ""))
    else:
        kc = config.get("keycloak", {})
        add(kc.get("auth_url", ""))
    return entries


def _cookie_header_from_jar(jar_path: Path) -> str:
    if not jar_path.exists():
        return ""
    jar = MozillaCookieJar(str(jar_path))
    try:
        jar.load(ignore_discard=True, ignore_expires=True)
    except Exception:
        return ""
    return "; ".join(f"{c.name}={c.value}" for c in jar)


def _cookies_dict_from_jar(jar_path: Path) -> dict[str, str]:
    if not jar_path.exists():
        return {}
    jar = MozillaCookieJar(str(jar_path))
    try:
        jar.load(ignore_discard=True, ignore_expires=True)
    except Exception:
        return {}
    return {c.name: c.value for c in jar}


class AuthService:
    def __init__(self, config: dict[str, Any], paths: UserPaths):
        self.config = config
        self.paths = paths
        self.base_url = config["base_url"].rstrip("/")
        self.auth_host = _host_from_url(self.base_url)
        self.resolve_ip = config.get("resolve_ip") or ""

    def _curl_base(self, timeout_sec: int = API_REQUEST_TIMEOUT_SEC) -> list[str]:
        cmd = ["curl", "-sS", "-L", "-k" if not self.config.get("ssl_verify", False) else ""]
        cmd = [c for c in cmd if c]
        if timeout_sec > 0:
            cmd.extend(["--connect-timeout", str(min(timeout_sec, 10)), "--max-time", str(timeout_sec)])
        if self.resolve_ip:
            for host, port in _resolve_hosts_from_config(self.config):
                cmd.extend(["--resolve", f"{host}:{port}:{self.resolve_ip}"])
        return cmd

    def _curl_env(self) -> dict[str, str]:
        import os

        env = os.environ.copy()
        env.update(proxy_env(self.config))
        return env

    def _run_curl(
        self,
        cmd: list[str],
        *,
        timeout_sec: int = API_REQUEST_TIMEOUT_SEC,
        check: bool = False,
    ) -> subprocess.CompletedProcess[str]:
        try:
            proc = subprocess.run(
                cmd,
                env=self._curl_env(),
                capture_output=True,
                text=True,
                timeout=timeout_sec + 2 if timeout_sec > 0 else None,
            )
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError(f"تایم‌اوت اتصال ({timeout_sec} ثانیه)") from exc
        if check and proc.returncode != 0:
            detail = (proc.stderr or proc.stdout or "").strip()
            raise RuntimeError(detail or f"خطای curl (کد {proc.returncode})")
        return proc

    def _auth_mode(self) -> str:
        return str((self.config.get("auth") or {}).get("mode") or "keycloak")

    def _auth_url(self) -> str:
        if self._auth_mode() == "sso":
            env = env_vars_to_dict(merge_env_vars(self.config))
            auth = str(env.get("KEYCLOAK_AUTH_URL", "")).strip()
            if auth:
                return _normalize_url(auth)
            return keycloak_login_url_for_config(self.config)
        return str(self.config.get("keycloak", {}).get("auth_url", "")).rstrip("/")

    def _verify_api_session(self) -> None:
        if not _cookie_header_from_jar(self.paths.cookie_jar):
            raise RuntimeError("لاگین ناموفق — کوکی سشن ذخیره نشد")

        env = env_vars_to_dict(merge_env_vars(self.config))
        verify_path = str(env.get("SESSION_VERIFY_PATH", "none")).strip()
        strict = str(env.get("SESSION_VERIFY_STRICT", "0")).strip() == "1"
        if not verify_path or verify_path.lower() in {"none", "off", "0"}:
            return

        if not verify_path.startswith("/"):
            verify_path = f"/{verify_path}"

        verify_file = self.paths.sessions_dir / "verify.json"
        proc = self._run_curl(
            [
                *self._curl_base(),
                "-b",
                str(self.paths.cookie_jar),
                f"{self.base_url}{verify_path}",
                "-o",
                str(verify_file),
                "-w",
                "%{http_code}",
            ],
        )
        status = int(proc.stdout.strip() or "0")
        body = verify_file.read_text(encoding="utf-8", errors="replace") if verify_file.exists() else ""
        if body.lstrip().startswith("{"):
            return
        if not strict and 500 <= status < 600:
            return
        if status in (401, 403):
            raise RuntimeError("لاگین ناموفق بود — سشن توسط سرور رد شد")
        raise RuntimeError(
            f"تأیید سشن ناموفق — {verify_path} → {status or 'بدون پاسخ'}"
        )

    def _login_with_playwright(self) -> dict[str, Any]:
        meta = PlaywrightAuthService(self.config, self.paths).login()
        self._verify_api_session()
        return meta

    def _session_source(self) -> str:
        return session_source(self.config)

    def _session_matches(self, session: dict[str, Any]) -> bool:
        stored = session.get("session_source")
        if stored:
            return stored == self._session_source()
        stored_base = str(session.get("base_url", "")).rstrip("/")
        return stored_base == self.base_url

    def _probe_session(self) -> bool:
        try:
            resp = self.fetch_authenticated("/v3/api-docs", ensure_session=False, timeout_sec=10)
            return resp.status_code == 200 and resp.content.lstrip().startswith(b"{")
        except Exception:
            return False

    def session_exists(self) -> bool:
        return self.paths.session_file.exists()

    def load_session(self) -> dict[str, Any] | None:
        if not self.paths.session_file.exists():
            return None
        with self.paths.session_file.open(encoding="utf-8") as f:
            return json.load(f)

    def save_session_meta(self, meta: dict[str, Any] | None = None) -> dict[str, Any]:
        self.paths.sessions_dir.mkdir(parents=True, exist_ok=True)
        payload = {
            "cookie_header": _cookie_header_from_jar(self.paths.cookie_jar),
            "cookies": _cookies_dict_from_jar(self.paths.cookie_jar),
            "saved_at": datetime.now(timezone.utc).isoformat(),
            "base_url": self.base_url,
            "auth_mode": self._auth_mode(),
            "auth_url": self._auth_url(),
            "session_source": self._session_source(),
            **(meta or {}),
        }
        with self.paths.session_file.open("w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
        return payload

    def login(self, force: bool = False) -> dict[str, Any]:
        if not force and not keycloak_auto_login_k6(self.config) and not keycloak_auto_login_schemathesis(
            self.config
        ):
            return {"status": "skipped", "message": "لاگین خودکار غیرفعال است"}

        if not force and self.session_exists():
            session = self.load_session()
            if session and session.get("cookie_header") and self._session_matches(session):
                if self._probe_session():
                    return {"status": "cached", "message": "سشن ذخیره‌شده موجود است", "session": session}

        env = env_vars_to_dict(merge_env_vars(self.config))
        username = env.get("AUTH_USERNAME", "admin")
        playwright_meta = self._login_with_playwright()

        session = self.save_session_meta({"username": username, "status": "active"})
        return {
            "status": "ok",
            "message": "لاگین موفق — سشن ذخیره شد",
            "session": session,
            **playwright_meta,
        }

    def get_cookie_header(self) -> str:
        session = self.load_session()
        if session:
            return session.get("cookie_header", "")
        return _cookie_header_from_jar(self.paths.cookie_jar)

    def fetch_authenticated(
        self,
        path: str,
        *,
        ensure_session: bool = True,
        timeout_sec: int = API_REQUEST_TIMEOUT_SEC,
        for_schemathesis: bool = False,
    ) -> httpx.Response:
        if ensure_session:
            if for_schemathesis and keycloak_auto_login_schemathesis(self.config):
                self.login(force=False)
            elif not for_schemathesis and keycloak_auto_login_k6(self.config):
                self.login(force=False)

        url = urljoin(self.base_url + "/", path.lstrip("/"))
        out_file = self.paths.sessions_dir / "last-fetch.bin"

        cmd = [
            *self._curl_base(timeout_sec),
            "-b",
            str(self.paths.cookie_jar),
            url,
            "-o",
            str(out_file),
            "-w",
            "%{http_code}",
        ]
        proc = self._run_curl(cmd, timeout_sec=timeout_sec)
        status = int(proc.stdout.strip() or "0")
        if status == 0 and proc.returncode != 0:
            raise RuntimeError(f"تایم‌اوت اتصال ({timeout_sec} ثانیه)")
        content = out_file.read_bytes() if out_file.exists() else b""
        req = httpx.Request("GET", url)
        return httpx.Response(status_code=status, content=content, request=req)
