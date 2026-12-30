from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any
from urllib.parse import urljoin

import yaml

from ..models import EndpointInfo, ServiceInfo
from .auth_service import AuthService
from .cache_service import clear_swagger_specs, write_swagger_source_marker

SPECS_DIR = Path(__file__).resolve().parents[3] / "data" / "specs"
INDEX_FILE = SPECS_DIR / "index.json"


def _safe_id(name: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_-]+", "-", name.strip().lower()).strip("-") or "service"


def _load_spec(raw: bytes) -> dict[str, Any]:
    text = raw.decode("utf-8", errors="replace").strip()
    if text.startswith("{"):
        return json.loads(text)
    return yaml.safe_load(text)


def _extract_endpoints(spec: dict[str, Any]) -> list[EndpointInfo]:
    endpoints: list[EndpointInfo] = []
    for path, ops in (spec.get("paths") or {}).items():
        if not isinstance(ops, dict):
            continue
        for method, detail in ops.items():
            if method.lower() not in {"get", "post", "put", "patch", "delete", "head", "options"}:
                continue
            if not isinstance(detail, dict):
                continue
            params = detail.get("parameters") or []
            request_body = detail.get("requestBody")
            endpoints.append(
                EndpointInfo(
                    path=path,
                    method=method.upper(),
                    operation_id=detail.get("operationId") or "",
                    summary=detail.get("summary") or detail.get("description") or "",
                    tags=detail.get("tags") or [],
                    parameters=params if isinstance(params, list) else [],
                    request_body=request_body if isinstance(request_body, dict) else None,
                )
            )
    return endpoints


class SwaggerService:
    def __init__(self, config: dict[str, Any]):
        self.config = config
        self.auth = AuthService(config)
        self.base_url = config["base_url"].rstrip("/")

    def sync(self, refresh_session: bool = True) -> dict[str, Any]:
        if refresh_session and self.config.get("keycloak", {}).get("enabled", True):
            self.auth.login(force=False)

        clear_swagger_specs()

        config_path = self.config.get("swagger_config_path", "/v3/api-docs/swagger-config")
        response = self.auth.fetch_authenticated(config_path, ensure_session=False)
        response.raise_for_status()
        swagger_config = response.json()

        urls = swagger_config.get("urls")
        if not urls and swagger_config.get("url"):
            urls = [{"url": swagger_config["url"], "name": "default"}]
        if not urls:
            raise RuntimeError("هیچ سرویسی در swagger-config پیدا نشد")

        SPECS_DIR.mkdir(parents=True, exist_ok=True)
        services: list[dict[str, Any]] = []

        for item in urls:
            name = item.get("name") or "service"
            spec_path = item.get("url") or ""
            service_id = _safe_id(name)
            spec_response = self.auth.fetch_authenticated(spec_path, ensure_session=False)
            spec_response.raise_for_status()
            raw = spec_response.content
            spec = _load_spec(raw)
            endpoints = _extract_endpoints(spec)

            out_file = SPECS_DIR / f"{service_id}.json"
            with out_file.open("w", encoding="utf-8") as f:
                json.dump(spec, f, ensure_ascii=False, indent=2)

            services.append(
                {
                    "id": service_id,
                    "name": name,
                    "spec_url": spec_path,
                    "endpoint_count": len(endpoints),
                    "file": str(out_file.name),
                }
            )

        index = {
            "base_url": self.base_url,
            "services": services,
            "swagger_config": swagger_config,
        }
        with INDEX_FILE.open("w", encoding="utf-8") as f:
            json.dump(index, f, ensure_ascii=False, indent=2)

        write_swagger_source_marker(self.config)

        return {
            "status": "ok",
            "service_count": len(services),
            "total_endpoints": sum(s["endpoint_count"] for s in services),
            "services": services,
        }

    def test_connection(self, refresh_session: bool = True) -> dict[str, Any]:
        """Read swagger-config only — without downloading specs."""
        config_path = self.config.get("swagger_config_path", "/v3/api-docs/swagger-config")
        full_url = self.full_url(config_path)

        if refresh_session and self.config.get("keycloak", {}).get("enabled", True):
            self.auth.login(force=False)

        try:
            response = self.auth.fetch_authenticated(config_path, ensure_session=False)
            response.raise_for_status()
            swagger_config = response.json()
        except Exception as exc:
            return {
                "status": "error",
                "message": str(exc),
                "url": full_url,
                "http_status": getattr(getattr(exc, "response", None), "status_code", None),
            }

        urls = swagger_config.get("urls")
        if not urls and swagger_config.get("url"):
            urls = [{"url": swagger_config["url"], "name": "default"}]
        if not urls:
            return {
                "status": "error",
                "message": "هیچ سرویسی در swagger-config پیدا نشد",
                "url": full_url,
                "http_status": response.status_code,
            }

        service_names = [item.get("name") or "service" for item in urls]
        return {
            "status": "ok",
            "message": f"اتصال موفق — {len(urls)} سرویس در swagger-config",
            "url": full_url,
            "http_status": response.status_code,
            "service_count": len(urls),
            "service_names": service_names[:20],
            "has_session": bool(self.auth.get_cookie_header()),
        }

    def list_services(self) -> list[ServiceInfo]:
        if not INDEX_FILE.exists():
            return []
        with INDEX_FILE.open(encoding="utf-8") as f:
            index = json.load(f)

        result: list[ServiceInfo] = []
        for svc in index.get("services", []):
            spec_file = SPECS_DIR / svc["file"]
            endpoints: list[EndpointInfo] = []
            if spec_file.exists():
                with spec_file.open(encoding="utf-8") as f:
                    spec = json.load(f)
                endpoints = _extract_endpoints(spec)
            result.append(
                ServiceInfo(
                    id=svc["id"],
                    name=svc["name"],
                    spec_url=svc["spec_url"],
                    endpoint_count=len(endpoints),
                    endpoints=endpoints,
                )
            )
        return result

    def get_service(self, service_id: str) -> ServiceInfo | None:
        for svc in self.list_services():
            if svc.id == service_id:
                return svc
        return None

    def get_endpoint(self, service_id: str, path: str, method: str) -> EndpointInfo | None:
        svc = self.get_service(service_id)
        if not svc:
            return None
        method = method.upper()
        for ep in svc.endpoints:
            if ep.path == path and ep.method == method:
                return ep
        return None

    def full_url(self, path: str) -> str:
        return urljoin(self.base_url + "/", path.lstrip("/"))
