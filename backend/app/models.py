from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


class KeycloakConfig(BaseModel):
    enabled: bool = True
    auto_login_k6: bool = True
    auto_login_schemathesis: bool = True
    auth_url: str = "https://auth.shahab-dev.mahsan.internal"
    realm: str = "shahab"
    client_id: str = "shahab-gateway"
    username: str = "admin"
    password: str = "admin"


class K6Config(BaseModel):
    vus: int = Field(10, ge=1, le=10000)
    duration: str = "30s"
    run_mode: Literal["docker", "host"] = "docker"


class SchemathesisConfig(BaseModel):
    max_examples: int = Field(20, ge=1, le=500)
    request_timeout: int = Field(20, ge=1, le=120)


class AppConfig(BaseModel):
    base_url: str = "https://shahab-dev.mahsan.internal"
    swagger_config_path: str = "/v3/api-docs/swagger-config"
    resolve_ip: str = ""
    keycloak: KeycloakConfig = KeycloakConfig()
    ssl_verify: bool = False
    proxy_mode: Literal["system", "no_proxy", "custom"] = "no_proxy"
    proxy_url: str = ""
    k6: K6Config = K6Config()
    schemathesis: SchemathesisConfig = SchemathesisConfig()
    grafana_url: str = "http://qa.balout.co:3000/d/ccbb2351-2ae2-462f-ae0e-f2c893ad1028/k6-prometheus?orgId=1"
    prometheus_url: str = "http://127.0.0.1:9090"
    k6_dashboard_url: str = "http://127.0.0.1:5665"


class LoginRequest(BaseModel):
    force: bool = False


class SyncSwaggerRequest(BaseModel):
    refresh_session: bool = True


class TestSwaggerRequest(BaseModel):
    refresh_session: bool = True
    config: AppConfig | None = None


class EndpointApiConfig(BaseModel):
    path: str | None = None
    query_params: dict[str, str] = Field(default_factory=dict)
    headers: dict[str, str] = Field(default_factory=dict)
    body: Any | None = None


class RunSingleRequest(BaseModel):
    service_id: str
    path: str
    method: str
    vus: int | None = None
    duration: str | None = None
    refresh_session: bool = True
    api_config: EndpointApiConfig | None = None


class RunAllRequest(BaseModel):
    vus: int | None = None
    duration: str | None = None
    service_ids: list[str] | None = None
    refresh_session: bool = True


class SelectedEndpointItem(BaseModel):
    service_id: str
    path: str
    method: str
    vus: int | None = None
    duration: str | None = None
    api_config: EndpointApiConfig | None = None


class RunSelectedRequest(BaseModel):
    endpoints: list[SelectedEndpointItem]
    refresh_session: bool = True


class RunContractRequest(BaseModel):
    service_ids: list[str] | None = None
    refresh_session: bool = True


class ContractFinding(BaseModel):
    operation: str = ""
    message: str = ""
    status_code: int | None = None
    check_name: str = ""


class EndpointInfo(BaseModel):
    path: str
    method: str
    operation_id: str = ""
    summary: str = ""
    tags: list[str] = Field(default_factory=list)
    parameters: list[dict[str, Any]] = Field(default_factory=list)
    request_body: dict[str, Any] | None = None


class ServiceInfo(BaseModel):
    id: str
    name: str
    spec_url: str
    endpoint_count: int
    endpoints: list[EndpointInfo] = Field(default_factory=list)


class RunChildResult(BaseModel):
    index: int
    service_id: str
    path: str
    method: str
    label: str
    test_id: str = ""
    status: Literal["pending", "running", "completed", "failed", "cancelled"] = "pending"
    vus: int = 10
    duration: str = "30s"
    started_at: str | None = None
    finished_at: str | None = None
    elapsed_seconds: float | None = None
    metrics: dict[str, Any] = Field(default_factory=dict)
    log: str = ""
    grafana_url: str = ""
    findings: list[ContractFinding] = Field(default_factory=list)
    contract_passed: int = 0
    contract_failed: int = 0
    contract_total: int = 0


class RunSummary(BaseModel):
    run_id: str
    run_type: Literal["single", "batch", "contract"] = "single"
    status: Literal["running", "completed", "failed", "cancelled"] = "running"
    test_id: str = ""
    label: str = ""
    service_id: str = ""
    path: str = ""
    method: str = ""
    vus: int = 10
    duration: str = "30s"
    started_at: str = ""
    finished_at: str | None = None
    elapsed_seconds: float | None = None
    progress_current: int = 0
    progress_total: int = 0
    current_label: str = ""
    metrics: dict[str, Any] = Field(default_factory=dict)
    log: str = ""
    grafana_url: str = ""
    k6_dashboard_url: str = ""
    children: list[RunChildResult] = Field(default_factory=list)
