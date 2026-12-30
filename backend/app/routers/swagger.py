from __future__ import annotations

from fastapi import APIRouter, HTTPException

from ..config import load_config
from ..models import SyncSwaggerRequest, TestSwaggerRequest
from ..services.swagger_service import SwaggerService

router = APIRouter(prefix="/api/swagger", tags=["swagger"])


@router.post("/sync")
def sync_swagger(body: SyncSwaggerRequest) -> dict:
    config = load_config()
    service = SwaggerService(config)
    try:
        return service.sync(refresh_session=body.refresh_session)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/test")
def test_swagger(body: TestSwaggerRequest) -> dict:
    config = body.config.model_dump() if body.config else load_config()
    service = SwaggerService(config)
    try:
        result = service.test_connection(refresh_session=body.refresh_session)
        if result.get("status") == "error":
            raise HTTPException(status_code=400, detail=result.get("message", "اتصال ناموفق"))
        return result
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/services")
def list_services() -> list:
    config = load_config()
    service = SwaggerService(config)
    return [s.model_dump() for s in service.list_services()]


@router.get("/services/{service_id}")
def get_service(service_id: str) -> dict:
    config = load_config()
    service = SwaggerService(config)
    svc = service.get_service(service_id)
    if not svc:
        raise HTTPException(status_code=404, detail="سرویس پیدا نشد")
    return svc.model_dump()
