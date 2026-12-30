from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import yaml
from django.contrib.auth.models import User

ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = ROOT / "data"
DEFAULTS_FILE = ROOT / "config" / "defaults.yaml"


def _deep_merge(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
    out = dict(base)
    for key, value in override.items():
        if key in out and isinstance(out[key], dict) and isinstance(value, dict):
            out[key] = _deep_merge(out[key], value)
        else:
            out[key] = value
    return out


def load_defaults() -> dict[str, Any]:
    with DEFAULTS_FILE.open(encoding="utf-8") as f:
        return yaml.safe_load(f)


def _migrate_config(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Normalize legacy values in stored configs. Returns (config, changed)."""
    from .playwright_defaults import ensure_playwright_config

    migrated, changed = ensure_playwright_config(config)
    default_grafana = str(load_defaults().get("grafana_url") or "").strip()
    current_grafana = str(migrated.get("grafana_url") or "").strip()
    legacy_grafana_values = {
        "http://127.0.0.1:3000",
        "http://qa.balout.co:3000",
    }
    if current_grafana in legacy_grafana_values and default_grafana:
        migrated["grafana_url"] = default_grafana
        changed = True
    return migrated, changed


def load_config(user: User) -> dict[str, Any]:
    from .user_paths import UserPaths

    defaults = load_defaults()
    config_file = UserPaths.for_user(user).config_file
    if config_file.exists():
        with config_file.open(encoding="utf-8") as f:
            saved = json.load(f)
        merged = _deep_merge(defaults, saved)
    else:
        merged = dict(defaults)

    migrated, changed = _migrate_config(merged)
    # Persist seeded Playwright defaults so new users don't keep an empty shell config
    if changed or not config_file.exists():
        paths = UserPaths.for_user(user)
        paths.root.mkdir(parents=True, exist_ok=True)
        with paths.config_file.open("w", encoding="utf-8") as f:
            json.dump(migrated, f, ensure_ascii=False, indent=2)
    return migrated


def save_config(user: User, config: dict[str, Any]) -> dict[str, Any]:
    from .user_paths import UserPaths

    paths = UserPaths.for_user(user)
    paths.root.mkdir(parents=True, exist_ok=True)
    migrated, _ = _migrate_config(dict(config))
    with paths.config_file.open("w", encoding="utf-8") as f:
        json.dump(migrated, f, ensure_ascii=False, indent=2)
    return _deep_merge(load_defaults(), migrated)


def init_user_config(user: User) -> dict[str, Any]:
    """Create a full per-user config (with Playwright login defaults) for a new account."""
    return load_config(user)


_PROXY_KEYS = (
    "http_proxy",
    "https_proxy",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "all_proxy",
    "ALL_PROXY",
    "ftp_proxy",
    "FTP_PROXY",
    "no_proxy",
    "NO_PROXY",
)


def proxy_env(config: dict[str, Any]) -> dict[str, str]:
    mode = config.get("proxy_mode", "no_proxy")
    if mode == "system":
        return {}
    if mode == "custom" and config.get("proxy_url"):
        url = config["proxy_url"]
        return {
            "http_proxy": url,
            "https_proxy": url,
            "HTTP_PROXY": url,
            "HTTPS_PROXY": url,
        }
    return {
        "http_proxy": "",
        "https_proxy": "",
        "HTTP_PROXY": "",
        "HTTPS_PROXY": "",
        "no_proxy": "*",
        "NO_PROXY": "*",
    }


def subprocess_env(config: dict[str, Any]) -> dict[str, str]:
    """Subprocess env — no_proxy actually strips proxy variables."""
    import os

    env = {**os.environ}
    mode = config.get("proxy_mode", "no_proxy")
    if mode == "system":
        return env
    if mode == "custom" and config.get("proxy_url"):
        env.update(proxy_env(config))
        return env
    for key in _PROXY_KEYS:
        env.pop(key, None)
    env["no_proxy"] = "*"
    env["NO_PROXY"] = "*"
    return env
