from __future__ import annotations

import json
import re
from typing import Any
from urllib.parse import urljoin, urlsplit

import yaml
import httpx

from ..api_defaults import (
    build_default_api_config,
    default_body,
    default_query_params,
)
from ..keycloak_flags import keycloak_auto_login_k6
from ..schemas import EndpointInfo, ServiceInfo
from ..user_paths import UserPaths
from .auth_service import AuthService
from .cache_service import clear_swagger_specs, write_swagger_source_marker


def _safe_id(name: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_-]+", "-", name.strip().lower()).strip("-") or "service"


def _empty_spec(*, title: str = "empty") -> dict[str, Any]:
    return {
        "openapi": "3.0.0",
        "info": {"title": title, "version": "0"},
        "paths": {},
    }


def _load_spec(raw: bytes) -> dict[str, Any]:
    text = raw.decode("utf-8", errors="replace").strip()
    if not text:
        return _empty_spec()
    if text.startswith("<"):
        raise RuntimeError("به‌جای OpenAPI صفحه HTML برگشت (احتمالاً لاگین یا خطای گیت‌وی)")
    try:
        if text.startswith("{"):
            data = json.loads(text)
        else:
            data = yaml.safe_load(text)
    except (json.JSONDecodeError, yaml.YAMLError) as exc:
        raise RuntimeError(f"OpenAPI نامعتبر است: {exc}") from exc
    if not isinstance(data, dict):
        return _empty_spec()
    return data


def _parse_json_response(response: httpx.Response, *, label: str = "swagger-config") -> dict[str, Any]:
    text = response.content.decode("utf-8", errors="replace").strip()
    if not text:
        raise RuntimeError(
            f"پاسخ {label} خالی است — سشن Keycloak نامعتبر است؛ دوباره «لاگین و ذخیره سشن» را بزنید"
        )
    if text.startswith("<"):
        raise RuntimeError(
            "به‌جای JSON صفحه لاگین Keycloak برگشت — سشن را پاک کنید و دوباره لاگین کنید"
        )
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"پاسخ {label} JSON معتبر نیست: {exc}") from exc
    if not isinstance(data, dict):
        raise RuntimeError(f"پاسخ {label} شیء JSON نیست")
    return data


def _extract_endpoints(spec: dict[str, Any] | None) -> list[EndpointInfo]:
    if not isinstance(spec, dict):
        return []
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
            param_list = params if isinstance(params, list) else []
            req_body = request_body if isinstance(request_body, dict) else None
            endpoints.append(
                EndpointInfo(
                    path=path,
                    method=method.upper(),
                    operation_id=detail.get("operationId") or "",
                    summary=detail.get("summary") or detail.get("description") or "",
                    tags=detail.get("tags") or [],
                    parameters=param_list,
                    request_body=req_body,
                    default_query_params=default_query_params(param_list),
                    default_body=default_body(spec, req_body),
                    default_path=path,
                )
            )
    return endpoints


class SwaggerService:
    def __init__(self, config: dict[str, Any], paths: UserPaths):
        self.config = config
        self.paths = paths
        self.auth = AuthService(config, paths)
        self.base_url = config["base_url"].rstrip("/")

    def _public_get(self, url: str) -> httpx.Response:
        target = urlsplit(url)
        base = urlsplit(self.base_url)
        if (target.scheme, target.netloc) != (base.scheme, base.netloc) or target.username is not None:
            raise RuntimeError("آدرس سند Swagger باید روی همان دامنه و پورت API باشد")
        return httpx.get(url, timeout=30, verify=True, follow_redirects=False).raise_for_status()

    def _read_config(self, refresh_session: bool) -> tuple[httpx.Response, dict[str, Any], bool]:
        path = self.config.get("swagger_config_path", "/v3/api-docs/swagger-config")
        if urlsplit(path).path.lower().endswith("/swagger/index.html"):
            response = self._public_get(self.full_url(path))
            # Swashbuckle embeds the document list as JSON in the UI.
            match = re.search(r"""configObject\s*=\s*JSON\.parse\(\s*['"]""", response.text)
            if not match:
                raise RuntimeError("فهرست اسناد در صفحه Swagger UI پیدا نشد")
            data, _ = json.JSONDecoder().raw_decode(response.text[match.end():].lstrip())
            if not isinstance(data, dict):
                raise RuntimeError("تنظیمات Swagger UI معتبر نیست")
            return response, data, True

        if refresh_session and keycloak_auto_login_k6(self.config):
            self.auth.login(force=False)
        response = self.auth.fetch_authenticated(path, ensure_session=False)
        response.raise_for_status()
        return response, _parse_json_response(response), False

    def sync(self, refresh_session: bool = True) -> dict[str, Any]:
        response, swagger_config, public = self._read_config(refresh_session)
        clear_swagger_specs(self.paths)

        urls = swagger_config.get("urls")
        if not urls and swagger_config.get("url"):
            urls = [{"url": swagger_config["url"], "name": "default"}]
        if not urls:
            raise RuntimeError("هیچ سرویسی در swagger-config پیدا نشد")

        specs_dir = self.paths.specs_dir
        services: list[dict[str, Any]] = []
        warnings: list[str] = []

        for item in urls:
            if not isinstance(item, dict):
                warnings.append("یک آیتم نامعتبر در swagger-config نادیده گرفته شد")
                continue
            name = item.get("name") or "service"
            spec_path = item.get("url") or ""
            service_id = _safe_id(str(name))
            try:
                if not spec_path:
                    raise RuntimeError("مسیر OpenAPI خالی است")
                if public:
                    spec_path = urljoin(str(response.url), spec_path)
                    spec_response = self._public_get(spec_path)
                    spec_path = spec_response.url.raw_path.decode("ascii")
                else:
                    spec_response = self.auth.fetch_authenticated(spec_path, ensure_session=False)
                spec_response.raise_for_status()
                spec = _load_spec(spec_response.content)
                if public and not isinstance(spec.get("paths"), dict):
                    raise RuntimeError("سند OpenAPI معتبر نیست")
            except Exception as exc:
                warnings.append(f"{name}: {exc}")
                if public:
                    continue
                spec = _empty_spec(title=str(name))

            endpoints = _extract_endpoints(spec)

            out_file = specs_dir / f"{service_id}.json"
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

        if public and not services:
            raise RuntimeError("\n".join(warnings) or "سند Swagger دریافت نشد")
        index = {
            "base_url": self.base_url,
            "services": services,
            "swagger_config": swagger_config,
            "warnings": warnings,
        }
        with self.paths.specs_index.open("w", encoding="utf-8") as f:
            json.dump(index, f, ensure_ascii=False, indent=2)

        write_swagger_source_marker(self.paths, self.config)

        result: dict[str, Any] = {
            "status": "ok",
            "service_count": len(services),
            "total_endpoints": sum(s["endpoint_count"] for s in services),
            "services": services,
        }
        if warnings:
            result["warnings"] = warnings
            result["message"] = (
                f"دریافت شد با {len(warnings)} هشدار — "
                "بعضی سرویس‌ها OpenAPI خالی/نامعتبر داشتند"
            )
        return result

    def test_connection(self, refresh_session: bool = True) -> dict[str, Any]:
        config_path = self.config.get("swagger_config_path", "/v3/api-docs/swagger-config")
        full_url = self.full_url(config_path)

        try:
            response, swagger_config, public = self._read_config(refresh_session)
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

        url_items = [item for item in urls if isinstance(item, dict)]
        service_names = [item.get("name") or "service" for item in url_items]
        return {
            "status": "ok",
            "message": f"اتصال موفق — {len(url_items)} سرویس در swagger-config",
            "url": full_url,
            "http_status": response.status_code,
            "service_count": len(url_items),
            "service_names": service_names[:20],
            "has_session": not public and bool(self.auth.get_cookie_header()),
        }

    def list_services(self) -> list[ServiceInfo]:
        index_file = self.paths.specs_index
        if not index_file.exists():
            return []
        with index_file.open(encoding="utf-8") as f:
            index = json.load(f)

        result: list[ServiceInfo] = []
        for svc in index.get("services", []):
            spec_file = self.paths.specs_dir / svc["file"]
            endpoints: list[EndpointInfo] = []
            if spec_file.exists():
                with spec_file.open(encoding="utf-8") as f:
                    spec = json.load(f)
                endpoints = _extract_endpoints(spec if isinstance(spec, dict) else None)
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
