from __future__ import annotations

from fastapi import APIRouter, HTTPException

from ..config import load_config
from ..models import EndpointApiConfig, RunContractRequest, RunSelectedRequest, RunSingleRequest, SelectedEndpointItem
from ..services.k6_service import K6Service
from ..services.schemathesis_service import SchemathesisService
from ..services.swagger_service import SwaggerService

router = APIRouter(prefix="/api/tests", tags=["tests"])


def _resolve_selected(
    body: RunSelectedRequest, config: dict
) -> list[tuple[str, object, int, str, EndpointApiConfig | None]]:
    k6_cfg = config.get("k6", {})
    default_vus = k6_cfg.get("vus", 10)
    default_duration = k6_cfg.get("duration", "30s")
    swagger = SwaggerService(config)
    resolved: list[tuple[str, object, int, str, EndpointApiConfig | None]] = []

    for item in body.endpoints:
        endpoint = swagger.get_endpoint(item.service_id, item.path, item.method)
        if not endpoint:
            raise HTTPException(
                status_code=404,
                detail=f"endpoint پیدا نشد: {item.service_id} {item.method} {item.path}",
            )
        vus = item.vus or default_vus
        duration = item.duration or default_duration
        resolved.append((item.service_id, endpoint, vus, duration, item.api_config))

    return resolved


@router.post("/single")
def run_single(body: RunSingleRequest) -> dict:
    config = load_config()
    k6_cfg = config.get("k6", {})
    vus = body.vus or k6_cfg.get("vus", 10)
    duration = body.duration or k6_cfg.get("duration", "30s")

    swagger = SwaggerService(config)
    endpoint = swagger.get_endpoint(body.service_id, body.path, body.method)
    if not endpoint:
        raise HTTPException(status_code=404, detail="endpoint پیدا نشد")

    runner = K6Service(config)
    try:
        result = runner.start_single(
            service_id=body.service_id,
            path=body.path,
            method=body.method,
            endpoint=endpoint,
            vus=vus,
            duration=duration,
            refresh_session=body.refresh_session,
            api_config=body.api_config,
        )
        return result.model_dump()
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/selected")
def run_selected(body: RunSelectedRequest) -> dict:
    if not body.endpoints:
        raise HTTPException(status_code=400, detail="حداقل یک API انتخاب کنید")

    config = load_config()
    runner = K6Service(config)
    try:
        resolved = _resolve_selected(body, config)
        result = runner.start_batch(
            endpoints=resolved,
            refresh_session=body.refresh_session,
        )
        return result.model_dump()
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/contract")
def run_contract(body: RunContractRequest) -> dict:
    config = load_config()
    swagger = SwaggerService(config)
    all_services = swagger.list_services()
    if not all_services:
        raise HTTPException(status_code=400, detail="ابتدا Swagger را sync کنید")

    if body.service_ids:
        wanted = set(body.service_ids)
        services = [(s.id, s.name) for s in all_services if s.id in wanted]
        missing = wanted - {s[0] for s in services}
        if missing:
            raise HTTPException(
                status_code=404,
                detail=f"سرویس پیدا نشد: {', '.join(sorted(missing))}",
            )
    else:
        services = [(s.id, s.name) for s in all_services]

    runner = SchemathesisService(config)
    try:
        result = runner.start_contract(
            services=services,
            refresh_session=body.refresh_session,
        )
        return result.model_dump()
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/all")
def run_all_legacy(body: RunSelectedRequest) -> dict:
    """Compat with previous version — prefer /selected."""
    config = load_config()
    if not body.endpoints:
        swagger = SwaggerService(config)
        endpoints: list[SelectedEndpointItem] = []
        k6_cfg = config.get("k6", {})
        for svc in swagger.list_services():
            for ep in svc.endpoints:
                endpoints.append(
                    SelectedEndpointItem(
                        service_id=svc.id,
                        path=ep.path,
                        method=ep.method,
                        vus=k6_cfg.get("vus", 10),
                        duration=k6_cfg.get("duration", "30s"),
                    )
                )
        body = RunSelectedRequest(endpoints=endpoints, refresh_session=body.refresh_session)
    return run_selected(body)


@router.post("/runs/{run_id}/cancel")
def cancel_run(run_id: str) -> dict:
    config = load_config()
    runner = K6Service(config)
    run = runner.cancel(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="run پیدا نشد")
    return run.model_dump()


@router.delete("/runs/{run_id}")
def delete_run(run_id: str) -> dict:
    config = load_config()
    runner = K6Service(config)
    if not runner.delete_run(run_id):
        raise HTTPException(status_code=404, detail="گزارش پیدا نشد")
    return {"status": "ok", "message": "گزارش حذف شد", "run_id": run_id}


@router.get("/runs")
def list_runs() -> list:
    config = load_config()
    runner = K6Service(config)
    return [r.model_dump() for r in runner.list_runs()]


@router.get("/runs/{run_id}")
def get_run(run_id: str) -> dict:
    config = load_config()
    runner = K6Service(config)
    run = runner.get_run(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="run پیدا نشد")
    return run.model_dump()


@router.get("/stack/status")
def stack_status() -> dict:
    config = load_config()
    return {
        "grafana_url": config.get("grafana_url"),
        "prometheus_url": config.get("prometheus_url"),
        "k6_dashboard_url": config.get("k6_dashboard_url"),
    }
