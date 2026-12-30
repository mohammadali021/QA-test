from __future__ import annotations

import json
import re
import subprocess
from datetime import datetime, timezone
from http.cookiejar import MozillaCookieJar
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx

from ..config import DATA_DIR, proxy_env

SESSION_FILE = DATA_DIR / "sessions" / "session.json"
COOKIE_JAR = DATA_DIR / "sessions" / "cookies.txt"
API_REQUEST_TIMEOUT_SEC = 20


def _host_from_url(url: str) -> str:
    return urlparse(url).hostname or ""


def _resolve_hosts_from_config(config: dict[str, Any]) -> list[tuple[str, int]]:
    entries: list[tuple[str, int]] = []
    seen: set[str] = set()

    def add(url: str) -> None:
        if not url:
            return
        parsed = urlparse(url)
        host = parsed.hostname
        if not host or host in seen:
            return
        seen.add(host)
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        entries.append((host, port))

    add(config.get("base_url", ""))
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
    def __init__(self, config: dict[str, Any]):
        self.config = config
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

    def _login_with_curl(self, username: str, password: str) -> None:
        SESSION_FILE.parent.mkdir(parents=True, exist_ok=True)
        COOKIE_JAR.unlink(missing_ok=True)
        login_html = SESSION_FILE.parent / "login.html"

        base = self._curl_base()

        self._run_curl(
            [*base, "-c", str(COOKIE_JAR), "-b", str(COOKIE_JAR), f"{self.base_url}/", "-o", str(login_html)],
            check=True,
        )
        html = login_html.read_text(encoding="utf-8", errors="replace")
        match = re.search(r'action="([^"]+)"', html)
        if not match:
            raise RuntimeError("فرم لاگین Keycloak پیدا نشد")
        action = match.group(1).replace("&amp;", "&")

        self._run_curl(
            [
                *base,
                "-c",
                str(COOKIE_JAR),
                "-b",
                str(COOKIE_JAR),
                "-X",
                "POST",
                action,
                "-H",
                "Content-Type: application/x-www-form-urlencoded",
                "-d",
                f"username={username}&password={password}&credentialId=",
                "-o",
                "/dev/null",
            ],
            check=True,
        )

        verify_path = SESSION_FILE.parent / "verify.json"
        self._run_curl(
            [
                *base,
                "-b",
                str(COOKIE_JAR),
                f"{self.base_url}/v3/api-docs",
                "-o",
                str(verify_path),
                "-w",
                "%{http_code}",
            ],
        )
        body = verify_path.read_text(encoding="utf-8", errors="replace") if verify_path.exists() else ""
        if not body.lstrip().startswith("{"):
            raise RuntimeError("لاگین Keycloak ناموفق بود — یوزر/پسورد را بررسی کنید")

    def session_exists(self) -> bool:
        return SESSION_FILE.exists()

    def load_session(self) -> dict[str, Any] | None:
        if not SESSION_FILE.exists():
            return None
        with SESSION_FILE.open(encoding="utf-8") as f:
            return json.load(f)

    def save_session_meta(self, meta: dict[str, Any] | None = None) -> dict[str, Any]:
        SESSION_FILE.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "cookie_header": _cookie_header_from_jar(COOKIE_JAR),
            "cookies": _cookies_dict_from_jar(COOKIE_JAR),
            "saved_at": datetime.now(timezone.utc).isoformat(),
            "base_url": self.base_url,
            **(meta or {}),
        }
        with SESSION_FILE.open("w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
        return payload

    def login(self, force: bool = False) -> dict[str, Any]:
        if not self.config.get("keycloak", {}).get("enabled", True):
            return {"status": "skipped", "message": "Keycloak غیرفعال است"}

        if not force and self.session_exists():
            session = self.load_session()
            if session and session.get("cookie_header"):
                return {"status": "cached", "message": "سشن ذخیره‌شده موجود است", "session": session}

        kc = self.config["keycloak"]
        username = kc.get("username", "admin")
        password = kc.get("password", "admin")

        self._login_with_curl(username, password)
        session = self.save_session_meta({"username": username, "status": "active"})
        return {"status": "ok", "message": "لاگین موفق — سشن ذخیره شد", "session": session}

    def get_cookie_header(self) -> str:
        session = self.load_session()
        if session:
            return session.get("cookie_header", "")
        return _cookie_header_from_jar(COOKIE_JAR)

    def fetch_authenticated(
        self,
        path: str,
        *,
        ensure_session: bool = True,
        timeout_sec: int = API_REQUEST_TIMEOUT_SEC,
    ) -> httpx.Response:
        if ensure_session and self.config.get("keycloak", {}).get("enabled", True):
            self.login(force=False)

        url = urljoin(self.base_url + "/", path.lstrip("/"))
        out_file = SESSION_FILE.parent / "last-fetch.bin"

        cmd = [
            *self._curl_base(timeout_sec),
            "-b",
            str(COOKIE_JAR),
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
