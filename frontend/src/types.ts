export interface PlaywrightEnvVar {
  key: string;
  value: string;
}

export interface PlaywrightFunction {
  id: string;
  name: string;
  filename: string;
  export_name: string;
  code: string;
  is_entry: boolean;
}

export interface PlaywrightAuthConfig {
  login_method: "playwright";
  docker_image: string;
  env_vars?: PlaywrightEnvVar[];
  functions?: PlaywrightFunction[];
  test_code: string;
  /** @deprecated migrated to functions */
  login_code?: string;
  /** @deprecated migrated to functions */
  extra_functions?: string;
}

export type AuthMode = "keycloak" | "sso";

/** Per-mode Playwright login profiles — switching SSO/Keycloak must not wipe the other. */
export type PlaywrightProfiles = Partial<Record<AuthMode, PlaywrightAuthConfig>>;

export interface AuthConfig {
  mode: AuthMode;
  sso_url: string;
  username: string;
  password: string;
  playwright?: PlaywrightAuthConfig;
  playwright_profiles?: PlaywrightProfiles;
}

export interface KeycloakConfig {
  enabled: boolean;
  auto_login_k6: boolean;
  auto_login_schemathesis: boolean;
  auth_url: string;
  realm: string;
  client_id: string;
  username: string;
  password: string;
}

export interface K6Config {
  vus: number;
  duration: string;
  run_mode: "docker" | "host";
}

export interface SchemathesisConfig {
  max_examples: number;
  request_timeout: number;
}

export interface ApiProbeConfig {
  parallel_workers: number;
  request_timeout: number;
}

export interface AppConfig {
  base_url: string;
  swagger_config_path: string;
  resolve_ip: string;
  auth: AuthConfig;
  keycloak: KeycloakConfig;
  ssl_verify: boolean;
  proxy_mode: "system" | "no_proxy" | "custom";
  proxy_url: string;
  k6: K6Config;
  schemathesis: SchemathesisConfig;
  api_probe: ApiProbeConfig;
  results_retention_days: number;
  grafana_url: string;
  prometheus_url: string;
  k6_dashboard_url: string;
}

export interface EndpointInfo {
  path: string;
  method: string;
  operation_id: string;
  summary: string;
  tags: string[];
  parameters: Record<string, unknown>[];
  request_body: Record<string, unknown> | null;
  default_query_params?: Record<string, string>;
  default_body?: unknown;
  default_path?: string;
}

export interface ServiceInfo {
  id: string;
  name: string;
  spec_url: string;
  endpoint_count: number;
  endpoints: EndpointInfo[];
}

export type RunStatus = "running" | "completed" | "failed" | "cancelled";
export type ChildStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

export interface ContractFinding {
  operation: string;
  message: string;
  status_code: number | null;
  check_name: string;
}

export interface ProbeResult {
  url: string;
  method: string;
  status_code: number;
  elapsed_ms: number;
  content_type: string;
  body_preview: string;
  body_truncated: boolean;
  headers?: Record<string, string>;
  error: string;
}

export interface RunChildResult {
  index: number;
  service_id: string;
  path: string;
  method: string;
  label: string;
  test_id: string;
  status: ChildStatus;
  vus: number;
  duration: string;
  started_at: string | null;
  finished_at: string | null;
  elapsed_seconds: number | null;
  metrics: Record<string, unknown>;
  log: string;
  grafana_url: string;
  findings: ContractFinding[];
  contract_passed: number;
  contract_failed: number;
  contract_total: number;
}

export interface RunSummary {
  run_id: string;
  run_type: "single" | "batch" | "contract" | "probe" | "schedule";
  username: string;
  status: RunStatus;
  test_id: string;
  label: string;
  service_id: string;
  path: string;
  method: string;
  vus: number;
  duration: string;
  started_at: string;
  finished_at: string | null;
  elapsed_seconds: number | null;
  progress_current: number;
  progress_total: number;
  current_label: string;
  metrics: Record<string, unknown>;
  log: string;
  grafana_url: string;
  k6_dashboard_url: string;
  children: RunChildResult[];
}
