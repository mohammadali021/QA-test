from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator


class KeycloakConfig(BaseModel):
    enabled: bool = True  # compat with older settings
    auto_login_k6: bool = True
    auto_login_schemathesis: bool = True
    auth_url: str = "https://auth.shahab-dev.mahsan.internal"
    realm: str = "shahab"
    client_id: str = "shahab-gateway"
    username: str = "admin"
    password: str = "admin"


from .playwright_defaults import (
    DEFAULT_EXTRA_FUNCTIONS,
    DEFAULT_LOGIN_CODE,
    DEFAULT_TEST_CODE,
    get_playwright_image,
)


class PlaywrightEnvVar(BaseModel):
    key: str = ""
    value: str = ""


class PlaywrightFunction(BaseModel):
    id: str = "fn-login"
    name: str = "login"
    filename: str = "login.ts"
    export_name: str = "login"
    code: str = DEFAULT_LOGIN_CODE
    is_entry: bool = True


class PlaywrightAuthConfig(BaseModel):
    login_method: Literal["playwright"] = "playwright"
    docker_image: str = Field(default_factory=get_playwright_image)
    env_vars: list[PlaywrightEnvVar] = Field(default_factory=list)

    @field_validator("docker_image")
    @classmethod
    def _force_deploy_image(cls, v: str) -> str:
        # Always the deploy image — UI field is no longer the source of truth
        return get_playwright_image()

    functions: list[PlaywrightFunction] = Field(default_factory=list)
    test_code: str = DEFAULT_TEST_CODE
    login_code: str = DEFAULT_LOGIN_CODE
    extra_functions: str = DEFAULT_EXTRA_FUNCTIONS


class AuthConfig(BaseModel):
    mode: Literal["keycloak", "sso"] = "sso"
    sso_url: str = "https://sso.com"
    username: str = "admin"
    password: str = "admin"
    playwright: PlaywrightAuthConfig = PlaywrightAuthConfig()
    # Per-mode saved login scripts/env — switching mode must not wipe the other
    playwright_profiles: dict[str, PlaywrightAuthConfig] = Field(default_factory=dict)


class K6Config(BaseModel):
    vus: int = Field(10, ge=1, le=10000)
    duration: str = "30s"
    run_mode: Literal["docker", "host"] = "docker"


class SchemathesisConfig(BaseModel):
    max_examples: int = Field(20, ge=1, le=500)
    request_timeout: int = Field(20, ge=1, le=120)


class ApiProbeConfig(BaseModel):
    parallel_workers: int = Field(5, ge=1, le=50)
    request_timeout: int = Field(20, ge=1, le=120)


class AppConfig(BaseModel):
    base_url: str = "https://shahab-dev.mahsan.internal"
    swagger_config_path: str = "/v3/api-docs/swagger-config"
    resolve_ip: str = ""
    auth: AuthConfig = AuthConfig()
    keycloak: KeycloakConfig = KeycloakConfig()
    ssl_verify: bool = False
    proxy_mode: Literal["system", "no_proxy", "custom"] = "no_proxy"
    proxy_url: str = ""
    k6: K6Config = K6Config()
    schemathesis: SchemathesisConfig = SchemathesisConfig()
    api_probe: ApiProbeConfig = ApiProbeConfig()
    results_retention_days: int = Field(7, ge=0, le=365)
    grafana_url: str = "http://qa.balout.co:3000/d/ccbb2351-2ae2-462f-ae0e-f2c893ad1028/k6-prometheus?orgId=1"
    prometheus_url: str = "http://127.0.0.1:9090"
    k6_dashboard_url: str = "http://127.0.0.1:5665"


class LoginRequest(BaseModel):
    force: bool = False
    config: AppConfig | None = None


class SyncSwaggerRequest(BaseModel):
    refresh_session: bool = True
    config: AppConfig | None = None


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


class RunEndpointContractRequest(BaseModel):
    service_id: str
    path: str
    method: str
    refresh_session: bool = True


class ProbeResult(BaseModel):
    url: str
    method: str
    status_code: int
    elapsed_ms: int
    content_type: str = ""
    body_preview: str = ""
    body_truncated: bool = False
    headers: dict[str, str] = Field(default_factory=dict)
    error: str = ""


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
    default_query_params: dict[str, str] = Field(default_factory=dict)
    default_body: Any | None = None
    default_path: str = ""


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
    run_type: Literal["single", "batch", "contract", "probe", "schedule"] = "single"
    status: Literal["running", "completed", "failed", "cancelled"] = "running"
    username: str = ""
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


class ApiTestRuleRetrySchema(BaseModel):
    enabled: bool = False
    max_attempts: int = Field(3, ge=1, le=50)
    interval_ms: int = Field(1000, ge=0, le=300_000)
    when_body_contains: list[str] = Field(default_factory=list)
    when_body_missing: list[str] = Field(default_factory=list)
    when_status: list[int] = Field(default_factory=list)


class ApiTestRuleSchema(BaseModel):
    id: str
    label: str = ""
    service_id: str = ""
    method: str = "GET"
    path: str = ""
    enabled: bool = True
    expect_status: list[int] = Field(default_factory=lambda: [200])
    expect_body_contains: list[str] = Field(default_factory=list)
    expect_body_contains_consecutive: bool = False
    expect_body_json: str = ""
    max_elapsed_ms: int | None = None
    retry: ApiTestRuleRetrySchema = Field(default_factory=ApiTestRuleRetrySchema)


class K6GlobalRules(BaseModel):
    http_req_failed_rate: float = Field(0.15, ge=0, le=1)
    http_req_duration_p95_ms: int = Field(3000, ge=1)
    vus: int = Field(10, ge=1)
    duration: str = "30s"


class K6EndpointRules(BaseModel):
    http_req_failed_rate: float | None = None
    http_req_duration_p95_ms: int | None = None
    vus: int | None = None
    duration: str | None = None


class K6RulesConfig(BaseModel):
    global_: K6GlobalRules = Field(default_factory=K6GlobalRules, alias="global")
    endpoints: dict[str, K6EndpointRules] = Field(default_factory=dict)

    model_config = {"populate_by_name": True}


class ScheduleJob(BaseModel):
    id: str
    label: str = ""
    enabled: bool = True
    cron: str = "0 8 * * *"
    login_before_run: bool = True
    scenario_ids: list[str] = Field(default_factory=list)
    setup_ids: list[str] = Field(default_factory=list)
    last_run_at: str | None = None
    last_auto_slot_at: str | None = None
    last_status: str | None = None
    last_result: dict[str, Any] | None = None


class ScenarioExtractVar(BaseModel):
    name: str = ""
    source: Literal["body", "header"] = "body"
    json_path: str = ""
    header: str = ""


class ScenarioStepK6Rule(BaseModel):
    enabled: bool = False
    http_req_failed_rate: float | None = None
    http_req_duration_p95_ms: int | None = None
    vus: int | None = None
    duration: str | None = None


class ScenarioStep(BaseModel):
    id: str = ""
    order: int = 0
    label: str = ""
    service_id: str
    path: str
    method: str
    vus: int | None = None
    duration: str | None = None
    api_config: EndpointApiConfig | None = None
    api_rule: ApiTestRuleSchema | None = None
    extract: list[ScenarioExtractVar] = Field(default_factory=list)
    k6_rule: ScenarioStepK6Rule | None = None


class IntegrationScenario(BaseModel):
    id: str
    label: str = ""
    description: str = ""
    run_mode: Literal["api_probe", "k6"] = "api_probe"
    setup_id: str | None = None
    token_id: str | None = None
    parallel: bool = True
    stop_on_failure: bool = True
    retry_max_attempts: int | None = Field(default=None, ge=1, le=50)
    retry_interval_ms: int = Field(1000, ge=0, le=300_000)
    k6_vus: int | None = Field(default=None, ge=1, le=10000)
    k6_duration: str | None = None
    k6_run_mode: Literal["docker", "host"] | None = None
    k6_workload_model: Literal["closed", "workflow"] = "closed"
    k6_max_elapsed_ms: int | None = Field(default=None, ge=1)
    steps: list[ScenarioStep] = Field(default_factory=list)
    last_run_at: str | None = None
    last_run_id: str | None = None

    @field_validator("k6_workload_model", mode="before")
    @classmethod
    def _coerce_k6_workload_model(cls, value: Any) -> str:
        # Frontend sends null for api_probe scenarios; treat as closed default.
        if value is None or (isinstance(value, str) and not value.strip()):
            return "closed"
        return value


class IntegrationSetup(BaseModel):
    id: str
    label: str = ""
    description: str = ""
    stop_on_failure: bool = True
    steps: list[ScenarioStep] = Field(default_factory=list)
    last_run_at: str | None = None
    last_run_id: str | None = None


class IntegrationToken(BaseModel):
    id: str
    label: str = ""
    description: str = ""
    stop_on_failure: bool = True
    steps: list[ScenarioStep] = Field(default_factory=list)
    last_run_at: str | None = None
    last_run_id: str | None = None
