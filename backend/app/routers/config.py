from __future__ import annotations

from fastapi import APIRouter, HTTPException

from ..config import load_config, load_defaults, save_config as persist_config
from ..models import AppConfig, LoginRequest
from ..services.auth_service import AuthService
from ..services.cache_service import (
    clear_session_artifacts,
    clear_swagger_cache,
    read_swagger_source_marker,
    swagger_source,
    write_swagger_source_marker,
)

router = APIRouter(prefix="/api/config", tags=["config"])


@router.get("/defaults")
def get_defaults() -> dict:
    return load_defaults()


@router.get("")
def get_config() -> dict:
    return load_config()


@router.put("")
def update_config(config: AppConfig) -> dict:
    old = load_config()
    merged = persist_config(config.model_dump())
    cleared = swagger_source(old) != swagger_source(merged)
    if cleared:
        clear_swagger_cache(merged)
    elif read_swagger_source_marker() is None:
        write_swagger_source_marker(merged)
    return {
        **merged,
        "cache_cleared": cleared,
        "message": "کش Swagger پاک شد — دوباره sync کنید" if cleared else "تنظیمات ذخیره شد",
    }


@router.get("/session")
def get_session_status() -> dict:
    config = load_config()
    auth = AuthService(config)
    session = auth.load_session()
    return {
        "keycloak_enabled": config.get("keycloak", {}).get("enabled", True),
        "has_session": bool(session and session.get("cookie_header")),
        "session": session,
    }


@router.post("/login")
def login(body: LoginRequest) -> dict:
    config = load_config()
    auth = AuthService(config)
    try:
        return auth.login(force=body.force)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/session")
def clear_session() -> dict:
    clear_session_artifacts()
    return {"status": "ok", "message": "سشن و فایل‌های موقت پاک شد"}
