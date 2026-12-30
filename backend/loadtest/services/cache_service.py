from __future__ import annotations

import shutil
from typing import Any

from ..playwright_defaults import keycloak_login_url_for_config
from ..user_paths import UserPaths

SESSION_TEMP_FILES = (
    "login.html",
    "verify.json",
    "last-fetch.bin",
    "probe.bin",
)

PLAYWRIGHT_ARTIFACTS = (
    "playwright/last-video.webm",
    "playwright/last-run.log",
    "playwright/storage-state.json",
)


def swagger_source(config: dict[str, Any]) -> str:
    base = str(config.get("base_url", "")).rstrip("/")
    path = str(config.get("swagger_config_path", "")).strip()
    return f"{base}|{path}"


def session_source(config: dict[str, Any]) -> str:
    base = str(config.get("base_url", "")).rstrip("/")
    auth = config.get("auth") or {}
    mode = str(auth.get("mode") or "keycloak")
    pw = auth.get("playwright") or {}
    login_method = str(pw.get("login_method") or "playwright")
    env_sig = "|".join(
        f"{item.get('key')}={item.get('value')}"
        for item in (pw.get("env_vars") or [])
        if str(item.get("key", "")).strip()
    )
    if mode == "sso":
        sso = keycloak_login_url_for_config(config).rstrip("/")
        return f"{base}|sso|{sso}|{login_method}|{env_sig}"
    kc = config.get("keycloak", {})
    auth_url = str(kc.get("auth_url", "")).rstrip("/")
    return f"{base}|keycloak|{auth_url}|{login_method}|{env_sig}"


def read_swagger_source_marker(paths: UserPaths) -> str | None:
    marker = paths.specs_source_marker
    if not marker.exists():
        return None
    text = marker.read_text(encoding="utf-8").strip()
    return text or None


def write_swagger_source_marker(paths: UserPaths, config: dict[str, Any]) -> None:
    paths.specs_dir.mkdir(parents=True, exist_ok=True)
    paths.specs_source_marker.write_text(swagger_source(config), encoding="utf-8")


def clear_swagger_specs(paths: UserPaths) -> None:
    if paths.specs_dir.exists():
        shutil.rmtree(paths.specs_dir)
    paths.specs_dir.mkdir(parents=True, exist_ok=True)


def clear_session_artifacts(paths: UserPaths) -> None:
    paths.sessions_dir.mkdir(parents=True, exist_ok=True)
    paths.session_file.unlink(missing_ok=True)
    paths.cookie_jar.unlink(missing_ok=True)
    for name in SESSION_TEMP_FILES:
        (paths.sessions_dir / name).unlink(missing_ok=True)
    for name in PLAYWRIGHT_ARTIFACTS:
        (paths.sessions_dir / name).unlink(missing_ok=True)


def clear_swagger_cache(paths: UserPaths, config: dict[str, Any] | None = None) -> None:
    clear_swagger_specs(paths)
    clear_session_artifacts(paths)
    if config is not None:
        write_swagger_source_marker(paths, config)
