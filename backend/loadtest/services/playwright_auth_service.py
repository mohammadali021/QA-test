from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path, PureWindowsPath
from typing import Any
from urllib.parse import urlparse

from ..config_loader import ROOT, subprocess_env
from ..playwright_defaults import (
    DEFAULT_LOGIN_CODE,
    DEFAULT_TEST_CODE,
    PLAYWRIGHT_TEST_VERSION,
    build_run_session_spec,
    entry_function,
    env_vars_to_dict,
    merge_env_vars,
    merge_functions,
)
from ..user_paths import UserPaths

PLAYWRIGHT_CONFIG = """import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  timeout: 180_000,
  outputDir: './test-results',
  reporter: 'line',
  use: {
    headless: true,
    ignoreHTTPSErrors: true,
    video: 'on',
  },
});
"""

LAST_VIDEO_NAME = "last-video.webm"
LAST_LOG_NAME = "last-run.log"
CONTAINER_PROJECT_ROOT = "/app"
_ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")


def _strip_ansi(text: str) -> str:
    return _ANSI_RE.sub("", text)


def _filter_npm_noise(text: str) -> str:
    if not text:
        return ""
    skip = (
        "npm notice",
        "npm warn",
        "npm error",
        "up to date",
        "audited ",
        "To address all issues",
        "Run `npm audit`",
        "high severity",
        "packages in ",
    )
    lines = [
        ln
        for ln in text.splitlines()
        if ln.strip() and not any(ln.strip().lower().startswith(s.lower()) for s in skip)
    ]
    return "\n".join(lines).strip()


def _hints_from_error_context(artifacts: str) -> list[str]:
    hints: list[str] = []
    if "Welcome to Keycloak" in artifacts and "master realm" in artifacts:
        hints.append(
            "بعد از لاگین به کنسول admin Keycloak رفته‌اید — SSO_URL باید آدرس ورود اپلیکیشن باشد (نه /admin)."
        )
    if "temporary admin user" in artifacts:
        hints.append(
            "کاربر admin موقت Keycloak است — SSO_URL یا BASE_URL را به آدرس اپ شهاب/SSO تنظیم کنید."
        )
    if "Sign in to your account" in artifacts:
        hints.append(
            "صفحه Keycloak باز مانده — فیلد «Username or email» و دکمه «Sign In» (نه Login)."
        )
    if 'button "Sign In"' in artifacts and 'button "Login"' not in artifacts:
        hints.append("دکمه ورود «Sign In» است — در login.ts از /sign in|login/i استفاده کنید.")
    if "Your connection is not private" in artifacts:
        hints.append("هشدار SSL — بخش SSL_PROCEED_LINK در متغیرها و کد login را بررسی کنید.")
    if "SSO_APP_BUTTON" not in artifacts and "Sign in to your account" not in artifacts:
        if "button" in artifacts.lower() and "timeout" in artifacts.lower():
            hints.append("احتمالاً سلکتور دکمه/فیلد در تابع login با صفحه واقعی مطابقت ندارد.")
    return hints


def _build_log_header(proc: subprocess.CompletedProcess[str], work: Path) -> str:
    artifacts = _collect_error_artifacts(work)
    stdout = _filter_npm_noise(_strip_ansi(proc.stdout or ""))
    lines = [ln.strip() for ln in stdout.splitlines() if ln.strip()]

    error_line = next((ln.split(" at https://")[0].split(" at http://")[0] for ln in lines if "Error:" in ln), "")
    for ln in lines:
        if error_line:
            break
        if "timeout" in ln.lower() or "Error:" in ln or "✘" in ln or "failed" in ln.lower():
            error_line = ln
            break

    if not error_line and proc.returncode:
        stderr = _filter_npm_noise(_strip_ansi(proc.stderr or ""))
        error_line = next((line.strip() for line in stderr.splitlines() if line.strip()), "")

    hints = _hints_from_error_context(artifacts)
    header = ["=== خلاصه اجرا ==="]
    header.append(f"وضعیت: {'موفق' if proc.returncode == 0 else 'ناموفق'} (کد {proc.returncode})")
    if error_line:
        header.append(f"خطا: {error_line}")
    for hint in hints:
        header.append(f"• {hint}")
    if not hints and not error_line and proc.returncode != 0:
        header.append("• جزئیات در بخش‌های پایین لاگ و ویدیو")
    return "\n".join(header)


def _collect_error_artifacts(work: Path) -> str:
    """Playwright error text from test-results (error-context, etc.)."""
    blocks: list[str] = []
    results = work / "test-results"
    if not results.is_dir():
        return ""

    for path in sorted(results.rglob("error-context.md")):
        try:
            body = path.read_text(encoding="utf-8", errors="replace").strip()
        except OSError:
            continue
        if body:
            rel = path.relative_to(work)
            blocks.append(f"=== {rel} ===\n{body}")

    for name in ("stderr.txt", "stdout.txt", "test-failed-1.png"):
        for path in sorted(results.rglob(name)):
            if path.suffix == ".png":
                blocks.append(f"=== {path.relative_to(work)} ===\n(فایل تصویر — در پوشه test-results)")
                continue
            try:
                body = path.read_text(encoding="utf-8", errors="replace").strip()
            except OSError:
                continue
            if body:
                rel = path.relative_to(work)
                blocks.append(f"=== {rel} ===\n{body}")

    return "\n\n".join(blocks)


def _compose_run_log(proc: subprocess.CompletedProcess[str], work: Path) -> str:
    header = _build_log_header(proc, work)
    stdout = _filter_npm_noise(_strip_ansi(proc.stdout or "")).strip()
    stderr = _filter_npm_noise(_strip_ansi(proc.stderr or "")).strip()
    parts = [header, ""]
    if stdout:
        parts.extend(["=== خروجی Playwright ===", stdout, ""])
    if stderr:
        parts.extend(["=== stderr ===", stderr, ""])
    artifacts = _collect_error_artifacts(work)
    if artifacts:
        parts.extend(["=== Playwright error context ===", artifacts, ""])
    return "\n".join(parts).strip() + "\n"


def _failure_summary(log_text: str) -> str:
    """Error summary for the banner at the top of the page."""
    if "=== خلاصه اجرا ===" in log_text:
        block = log_text.split("=== خروجی Playwright ===", 1)[0]
        summary_lines = [
            ln for ln in block.splitlines() if ln.startswith("خطا:") or ln.startswith("• ")
        ]
        if summary_lines:
            return "\n".join(
                ln[5:] if ln.startswith("خطا:") else ln for ln in summary_lines
            )

    useful = _filter_npm_noise(_strip_ansi(log_text))
    useful_lines = [ln.strip() for ln in useful.splitlines() if ln.strip()]

    for ln in useful_lines:
        if "timeout" in ln.lower() or "Error:" in ln or "✘" in ln or "failed" in ln.lower():
            return ln

    for marker in ("=== Playwright error context ===", "=== stderr ==="):
        if marker in log_text:
            tail = log_text.split(marker, 1)[-1].strip()
            if tail:
                return tail.splitlines()[0][:500]

    if useful_lines:
        return useful_lines[-1][:500]
    return "خطای Playwright — جزئیات در لاگ پایین صفحه"


def _playwright_cfg(config: dict[str, Any]) -> dict[str, Any]:
    auth = config.get("auth") or {}
    pw = auth.get("playwright") or {}
    return pw


def _normalize_url(url: str) -> str:
    url = url.strip()
    if not url:
        return url
    if not url.startswith(("http://", "https://")):
        return f"https://{url}"
    return url


def _resolve_hosts(config: dict[str, Any]) -> list[tuple[str, int]]:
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
        add(env.get("BASE_URL", ""))
        add(env.get("KEYCLOAK_AUTH_URL", ""))
    else:
        kc = config.get("keycloak", {})
        add(kc.get("auth_url", ""))

    return entries


def _docker_extra_hosts(config: dict[str, Any]) -> list[str]:
    resolve_ip = config.get("resolve_ip") or ""
    # Containers started via docker run do not inherit Compose extra_hosts.
    hosts = Path("/etc/hosts")
    mappings = {}
    if not resolve_ip and hosts.is_file():
        for line in hosts.read_text(errors="replace").splitlines():
            fields = line.partition("#")[0].split()
            for name in fields[1:]:
                mappings[name.lower()] = fields[0]
    args: list[str] = []
    for host, _port in _resolve_hosts(config):
        address = resolve_ip or mappings.get(host)
        if address:
            args.extend(["--add-host", f"{host}:{address}"])
    return args


def _host_bind_paths(work: Path) -> tuple[Path, Path]:
    """Real host path for docker run (when backend runs inside a container)."""
    root = ROOT.resolve()
    host_root_raw = os.environ.get("HOST_PROJECT_ROOT", "").strip()
    if not host_root_raw and str(root) == "/app":
        raise RuntimeError(
            "HOST_PROJECT_ROOT تنظیم نشده — یک‌بار `docker compose up -d --build` بزنید تا بک‌اند با مسیر صحیح پروژه بالا بیاید"
        )
    if host_root_raw:
        windows_root = PureWindowsPath(host_root_raw)
        if os.name == "posix" and windows_root.is_absolute() and re.fullmatch(r"[A-Za-z]:", windows_root.drive):
            # Docker Desktop exposes Windows drives to the Linux daemon here.
            host_root = Path("/run/desktop/mnt/host", windows_root.drive[0].lower(), *windows_root.parts[1:])
        else:
            host_root = Path(host_root_raw).resolve()
        rel = work.resolve().relative_to(root)
        return host_root, host_root / rel
    return root, work.resolve()


def _storage_state_to_mozilla_jar(state_path: Path, jar_path: Path) -> None:
    data = json.loads(state_path.read_text(encoding="utf-8"))
    cookies = data.get("cookies", [])
    lines = [
        "# Netscape HTTP Cookie File",
        "# Generated by boloot playwright login",
        "",
    ]
    for cookie in cookies:
        domain = cookie.get("domain", "")
        include_subdomains = "TRUE" if domain.startswith(".") else "FALSE"
        path = cookie.get("path", "/")
        secure = "TRUE" if cookie.get("secure") else "FALSE"
        expires = cookie.get("expires", -1)
        expires_int = int(expires) if expires and expires > 0 else 0
        name = cookie.get("name", "")
        value = cookie.get("value", "")
        lines.append(
            f"{domain}\t{include_subdomains}\t{path}\t{secure}\t{expires_int}\t{name}\t{value}"
        )
    jar_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _image_exists(image: str) -> bool:
    try:
        proc = subprocess.run(
            ["docker", "image", "inspect", image],
            capture_output=True,
            text=True,
            timeout=15,
        )
    except (OSError, subprocess.TimeoutExpired):
        return False
    return proc.returncode == 0


def _ensure_image(image: str) -> None:
    """If the image is not local, pull from registry (no login if anon pull is open)."""
    if _image_exists(image):
        return
    try:
        proc = subprocess.run(
            ["docker", "pull", image],
            capture_output=True,
            text=True,
            timeout=600,
        )
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"تایم‌اوت docker pull برای ایمیج Playwright: {image}") from exc
    except OSError as exc:
        raise RuntimeError(f"خطا در docker pull: {exc}") from exc
    if proc.returncode != 0 or not _image_exists(image):
        detail = (proc.stderr or proc.stdout or "").strip()[:400]
        raise RuntimeError(
            f"ایمیج Playwright روی سرور موجود نیست و pull هم ناموفق بود: {image}\n{detail}"
        )


def _docker_status() -> tuple[bool, str]:
    from shutil import which

    if which("docker") is None:
        return (
            False,
            "docker CLI در بک‌اند نصب نیست — یک‌بار `docker compose up -d --build` بزنید",
        )
    try:
        proc = subprocess.run(
            ["docker", "info"],
            capture_output=True,
            text=True,
            timeout=15,
        )
    except (FileNotFoundError, subprocess.TimeoutExpired):
        return False, "اتصال به Docker daemon برقرار نشد (تایم‌اوت)"

    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "docker info failed").strip()
        return False, f"Docker در دسترس نیست — {detail[:240]}"
    return True, ""


class PlaywrightAuthService:
    def __init__(self, config: dict[str, Any], paths: UserPaths):
        self.config = config
        self.paths = paths
        self.base_url = config["base_url"].rstrip("/")

    @property
    def playwright_dir(self) -> Path:
        p = self.paths.sessions_dir / "playwright"
        p.mkdir(parents=True, exist_ok=True)
        return p

    @property
    def video_path(self) -> Path:
        return self.playwright_dir / LAST_VIDEO_NAME

    @classmethod
    def video_path_for(cls, paths: UserPaths) -> Path:
        return paths.sessions_dir / "playwright" / LAST_VIDEO_NAME

    @classmethod
    def log_path_for(cls, paths: UserPaths) -> Path:
        return paths.sessions_dir / "playwright" / LAST_LOG_NAME

    @classmethod
    def read_log(cls, paths: UserPaths, *, tail_chars: int = 80_000) -> str:
        log_path = cls.log_path_for(paths)
        if not log_path.is_file():
            return ""
        text = _strip_ansi(log_path.read_text(encoding="utf-8", errors="replace"))
        if len(text) <= tail_chars:
            return text
        return f"... (نمایش {tail_chars:,} کاراکتر آخر)\n" + text[-tail_chars:]

    def _clear_run_artifacts(self) -> None:
        work = self.playwright_dir
        for name in ("videos", "test-results"):
            shutil.rmtree(work / name, ignore_errors=True)
        for name in ("storage-state.json", LAST_VIDEO_NAME, LAST_LOG_NAME):
            (work / name).unlink(missing_ok=True)

    def _write_scripts(self) -> None:
        pw = _playwright_cfg(self.config)
        mode = str((self.config.get("auth") or {}).get("mode") or "keycloak")
        test_code = str(pw.get("test_code") or default_test_code_for_mode(mode))
        functions = merge_functions(pw, mode=mode)
        entry = entry_function(pw, mode=mode)

        work = self.playwright_dir
        for fn in functions:
            filename = str(fn.get("filename") or "helper.ts")
            if not filename.endswith(".ts"):
                filename = f"{filename}.ts"
            (work / filename).write_text(str(fn.get("code") or "") + "\n", encoding="utf-8")

        (work / "login.spec.ts").write_text(test_code + "\n", encoding="utf-8")
        (work / "run-session.spec.ts").write_text(
            build_run_session_spec(entry),
            encoding="utf-8",
        )
        (work / "playwright.config.ts").write_text(PLAYWRIGHT_CONFIG, encoding="utf-8")

        package_json = {
            "name": "boloot-playwright-login",
            "private": True,
            "type": "module",
            "dependencies": {
                "@playwright/test": PLAYWRIGHT_TEST_VERSION,
            },
        }
        (work / "package.json").write_text(
            json.dumps(package_json, indent=2) + "\n",
            encoding="utf-8",
        )

        config_file = work / "playwright.config.ts"
        if not config_file.is_file():
            raise RuntimeError(f"فایل تنظیمات Playwright ساخته نشد: {config_file}")

    def _env_args(self) -> list[str]:
        rows = merge_env_vars(self.config)
        env_pairs = env_vars_to_dict(rows)
        args: list[str] = []
        for key, value in env_pairs.items():
            args.extend(["-e", f"{key}={value}"])
        return args

    def _run_shell(self) -> str:
        # Order: existing node_modules → image packages (/opt/pw-deps, airgap)
        # → short-timeout npm install (online only; offline fails fast)
        version = PLAYWRIGHT_TEST_VERSION
        return (
            "export NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false "
            "NPM_CONFIG_AUDIT=false NPM_CONFIG_LOGLEVEL=error && "
            "if [ ! -d node_modules/@playwright/test ]; then "
            "if [ -d /opt/pw-deps/node_modules/@playwright/test ]; then "
            "rm -rf node_modules && ln -s /opt/pw-deps/node_modules node_modules; "
            "else "
            "npm install --silent --no-save --fetch-retries=1 --fetch-timeout=30000 "
            f"@playwright/test@{version} typescript@5 || "
            "{ echo 'خطا: نصب @playwright/test از npm ممکن نشد (محیط آفلاین؟).'; "
            "echo 'از ایمیج Playwright آفلاین استفاده کنید: make images-deps-save و load روی سرور.'; "
            "exit 90; }; "
            "fi; "
            "fi && "
            "npx playwright test run-session.spec.ts --config=playwright.config.ts --reporter=list"
        )

    def _resolve_image(self) -> str:
        # Image always from deploy env (PLAYWRIGHT_IMAGE with pipeline tag) — not UI
        from ..playwright_defaults import get_playwright_image

        return get_playwright_image()

    def _docker_cmd(self) -> list[str]:
        work = self.playwright_dir.resolve()
        host_root, host_work = _host_bind_paths(work)
        image = self._resolve_image()
        run_shell = self._run_shell()
        container_work = f"{CONTAINER_PROJECT_ROOT}/{host_work.relative_to(host_root).as_posix()}"

        return [
            "docker",
            "run",
            "--rm",
            "-v",
            f"{host_root}:{CONTAINER_PROJECT_ROOT}",
            "-w",
            container_work,
            *_docker_extra_hosts(self.config),
            *self._env_args(),
            image,
            "sh",
            "-c",
            run_shell,
        ]

    def _collect_video(self) -> Path | None:
        work = self.playwright_dir
        dest = self.video_path
        fixed = work / "videos" / "last-capture.webm"
        if fixed.is_file():
            shutil.copy2(fixed, dest)
            return dest
        candidates: list[Path] = []
        for folder in (work / "videos", work / "test-results"):
            if folder.exists():
                candidates.extend(folder.rglob("*.webm"))
        if not candidates:
            return None
        latest = max(candidates, key=lambda p: p.stat().st_mtime)
        shutil.copy2(latest, dest)
        return dest

    def login(self) -> dict[str, Any]:
        ok, err = _docker_status()
        if not ok:
            raise RuntimeError(err)

        image = self._resolve_image()
        _ensure_image(image)

        self.paths.sessions_dir.mkdir(parents=True, exist_ok=True)
        self.paths.cookie_jar.unlink(missing_ok=True)
        state_file = self.playwright_dir / "storage-state.json"
        self._clear_run_artifacts()

        self._write_scripts()
        cmd = self._docker_cmd()
        env = subprocess_env(self.config)

        try:
            proc = subprocess.run(
                cmd,
                cwd=ROOT,
                env=env,
                capture_output=True,
                text=True,
                timeout=240,
            )
        except subprocess.TimeoutExpired as exc:
            (self.playwright_dir / LAST_LOG_NAME).write_text(
                "تایم‌اوت لاگین Playwright (۲۴۰ ثانیه)\n",
                encoding="utf-8",
            )
            raise RuntimeError("تایم‌اوت لاگین Playwright (۲۴۰ ثانیه)") from exc

        log_file = self.playwright_dir / LAST_LOG_NAME
        log_file.write_text(_compose_run_log(proc, self.playwright_dir), encoding="utf-8")
        log_text = self.read_log(self.paths)

        video_file = self._collect_video()

        if proc.returncode != 0:
            state_file.unlink(missing_ok=True)
            self.paths.cookie_jar.unlink(missing_ok=True)
            detail = _failure_summary(log_text)
            if video_file:
                detail += "\n(ویدیوی اجرا ذخیره شد — در پایین صفحه نمایش داده می‌شود)"
            detail += "\n(جزئیات کامل در بخش لاگ Playwright)"
            raise RuntimeError(detail)

        if not state_file.exists():
            self.paths.cookie_jar.unlink(missing_ok=True)
            raise RuntimeError("لاگین Playwright ناموفق — storage-state.json ساخته نشد")

        _storage_state_to_mozilla_jar(state_file, self.paths.cookie_jar)
        if not self.paths.cookie_jar.exists() or self.paths.cookie_jar.stat().st_size < 32:
            state_file.unlink(missing_ok=True)
            self.paths.cookie_jar.unlink(missing_ok=True)
            raise RuntimeError("لاگین Playwright ناموفق — کوکی سشن ذخیره نشد")

        return {
            "playwright_video": video_file is not None,
            "playwright_video_url": "/api/config/session/playwright-video" if video_file else None,
            "playwright_log": log_text,
        }
