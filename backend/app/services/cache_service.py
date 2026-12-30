from __future__ import annotations

import shutil
from pathlib import Path
from typing import Any

from ..config import DATA_DIR
from .auth_service import COOKIE_JAR, SESSION_FILE

SPECS_DIR = DATA_DIR / "specs"
SESSIONS_DIR = DATA_DIR / "sessions"
SOURCE_MARKER = SPECS_DIR / ".source"

SESSION_TEMP_FILES = (
    "login.html",
    "verify.json",
    "last-fetch.bin",
    "probe.bin",
)


def swagger_source(config: dict[str, Any]) -> str:
    base = str(config.get("base_url", "")).rstrip("/")
    path = str(config.get("swagger_config_path", "")).strip()
    return f"{base}|{path}"


def read_swagger_source_marker() -> str | None:
    if not SOURCE_MARKER.exists():
        return None
    text = SOURCE_MARKER.read_text(encoding="utf-8").strip()
    return text or None


def write_swagger_source_marker(config: dict[str, Any]) -> None:
    SPECS_DIR.mkdir(parents=True, exist_ok=True)
    SOURCE_MARKER.write_text(swagger_source(config), encoding="utf-8")


def clear_swagger_specs() -> None:
    if SPECS_DIR.exists():
        shutil.rmtree(SPECS_DIR)
    SPECS_DIR.mkdir(parents=True, exist_ok=True)


def clear_session_artifacts() -> None:
    SESSIONS_DIR.mkdir(parents=True, exist_ok=True)
    SESSION_FILE.unlink(missing_ok=True)
    COOKIE_JAR.unlink(missing_ok=True)
    for name in SESSION_TEMP_FILES:
        (SESSIONS_DIR / name).unlink(missing_ok=True)


def clear_swagger_cache(config: dict[str, Any] | None = None) -> None:
    clear_swagger_specs()
    clear_session_artifacts()
    if config is not None:
        write_swagger_source_marker(config)
