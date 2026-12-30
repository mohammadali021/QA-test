from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import yaml

ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = ROOT / "data"
CONFIG_FILE = DATA_DIR / "config.json"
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


def load_config() -> dict[str, Any]:
    defaults = load_defaults()
    if CONFIG_FILE.exists():
        with CONFIG_FILE.open(encoding="utf-8") as f:
            saved = json.load(f)
        merged = _deep_merge(defaults, saved)
        default_grafana = str(defaults.get("grafana_url") or "").strip()
        current_grafana = str(merged.get("grafana_url") or "").strip()
        if current_grafana in {"http://127.0.0.1:3000", "http://qa.balout.co:3000"} and default_grafana:
            merged["grafana_url"] = default_grafana
        return merged
    return defaults


def save_config(config: dict[str, Any]) -> dict[str, Any]:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    merged = _deep_merge(load_defaults(), config)
    with CONFIG_FILE.open("w", encoding="utf-8") as f:
        json.dump(config, f, ensure_ascii=False, indent=2)
    return merged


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
