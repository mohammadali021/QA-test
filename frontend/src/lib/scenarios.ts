import { buildDefaultApiConfig, configsEqual, toRunApiConfig, type EndpointApiConfig } from "./apiConfig";
import { endpointKey } from "./endpointKey";
import { loadApiConfigMap } from "./endpointStorage";
import {
  buildEndpointSwaggerParamsView,
  inputValueForParam,
  isOpenApiPathPlaceholder,
} from "./swaggerParams";
import type { ScenarioK6Rule } from "./k6Rules";
import type { ApiTestRule } from "./testRules";
import { defaultRule, matchRulesForEndpoint } from "./testRules";
import type { EndpointInfo, ServiceInfo } from "../types";

export type ScenarioRunMode = "api_probe" | "k6";

export interface ScenarioExtractVar {
  name: string;
  source?: "body" | "header";
  json_path: string;
  header?: string;
}

export interface ScenarioStep {
  /** Unique id — required when the same API appears twice in a scenario */

  id: string;
  order: number;
  label?: string;
  service_id: string;
  path: string;
  method: string;
  vus?: number | null;
  duration?: string | null;
  api_config?: EndpointApiConfig | null;
  api_rule?: ApiTestRule | null;
  extract?: ScenarioExtractVar[];
  k6_rule?: ScenarioK6Rule | null;
}

export interface IntegrationScenario {
  id: string;
  label: string;
  description?: string;
  run_mode: ScenarioRunMode;
  setup_id?: string | null;
  token_id?: string | null;
  parallel?: boolean;
  stop_on_failure: boolean;
  retry_max_attempts?: number | null;
  retry_interval_ms?: number;
  k6_vus?: number | null;
  k6_duration?: string | null;
  k6_run_mode?: "docker" | "host" | null;
  /** closed = مدل بار بسته؛ workflow = تست بار گردش‌کار */
  k6_workload_model?: "closed" | "workflow" | null;
  k6_max_elapsed_ms?: number | null;
  steps: ScenarioStep[];
  last_run_at?: string | null;
  last_run_id?: string | null;
}

export interface ScenarioTemplateMeta {
  id: string;
  label: string;
  description: string;
  run_mode: ScenarioRunMode;
  stop_on_failure: boolean;
  available: boolean;
}

export function newScenarioId() {
  return `scenario-${Date.now().toString(36)}`;
}

export function newStepId() {
  return `step-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function defaultScenario(
  partial?: Partial<IntegrationScenario>,
  k6Defaults?: { vus: number; duration: string; run_mode: "docker" | "host" },
): IntegrationScenario {
  const runMode = partial?.run_mode ?? "api_probe";
  const base: IntegrationScenario = {
    id: partial?.id ?? newScenarioId(),
    label: partial?.label ?? "سناریوی جدید",
    description: partial?.description ?? "",
    run_mode: runMode,
    setup_id: partial?.setup_id ?? null,
    token_id: partial?.token_id ?? null,
    parallel: partial?.parallel ?? (runMode === "api_probe"),
    stop_on_failure: partial?.stop_on_failure ?? true,
    retry_max_attempts: partial?.retry_max_attempts ?? null,
    retry_interval_ms: partial?.retry_interval_ms ?? 1000,
    steps: partial?.steps ?? [],
    k6_vus: null,
    k6_duration: null,
    k6_run_mode: null,
    k6_workload_model: null,
    k6_max_elapsed_ms: null,
    last_run_at: partial?.last_run_at ?? null,
    last_run_id: partial?.last_run_id ?? null,
    ...partial,
  };

  if (runMode === "k6") {
    base.k6_vus = partial?.k6_vus ?? k6Defaults?.vus ?? 10;
    base.k6_duration = partial?.k6_duration ?? k6Defaults?.duration ?? "30s";
    base.k6_run_mode = partial?.k6_run_mode ?? k6Defaults?.run_mode ?? "docker";
    base.k6_workload_model = partial?.k6_workload_model ?? "closed";
    base.k6_max_elapsed_ms = partial?.k6_max_elapsed_ms ?? 3000;
  }

  return base;
}

export function resolveK6ScenarioFields(
  scenario: IntegrationScenario,
  k6Defaults?: { vus: number; duration: string; run_mode: "docker" | "host" },
): Pick<
  IntegrationScenario,
  "k6_vus" | "k6_duration" | "k6_run_mode" | "k6_workload_model" | "k6_max_elapsed_ms"
> {
  return {
    k6_vus: scenario.k6_vus ?? k6Defaults?.vus ?? 10,
    k6_duration: scenario.k6_duration ?? k6Defaults?.duration ?? "30s",
    k6_run_mode: scenario.k6_run_mode ?? k6Defaults?.run_mode ?? "docker",
    k6_workload_model: scenario.k6_workload_model === "workflow" ? "workflow" : "closed",
    k6_max_elapsed_ms: scenario.k6_max_elapsed_ms ?? 3000,
  };
}

export function k6ScenarioSummary(scenario: IntegrationScenario): string {
  const vus = scenario.k6_vus ?? "—";
  const duration = scenario.k6_duration ?? "—";
  const mode =
    scenario.k6_run_mode === "host" ? "host" : scenario.k6_run_mode === "docker" ? "docker" : "—";
  const workload = scenario.k6_workload_model === "workflow" ? "Workflow" : "Closed";
  const maxElapsed = scenario.k6_max_elapsed_ms ?? "—";
  return `${workload} · ${vus} VUS · ${duration} · ${mode} · ${maxElapsed}ms`;
}

export function normalizeStepOrders(steps: ScenarioStep[]): ScenarioStep[] {
  return steps.map((step, index) => ({ ...step, order: index + 1 }));
}

export function moveStep(steps: ScenarioStep[], index: number, direction: -1 | 1): ScenarioStep[] {
  const target = index + direction;
  if (target < 0 || target >= steps.length) return steps;
  const next = [...steps];
  [next[index], next[target]] = [next[target], next[index]];
  return normalizeStepOrders(next);
}

export function runModeLabel(mode: ScenarioRunMode): string {
  return mode === "k6" ? "k6" : "تست API";
}

export function stepDisplayLabel(step: ScenarioStep, ep?: EndpointInfo | null): string {
  if (step.label?.trim()) return step.label.trim();
  if (ep?.summary?.trim()) return ep.summary.trim();
  return `${step.method} ${step.path}`;
}

type StoredApiConfig = {
  path?: string | null;
  query_params?: Record<string, string>;
  headers?: Record<string, string>;
  body?: unknown;
  body_json?: string;
};

export function apiConfigFromStored(raw: StoredApiConfig | null | undefined): EndpointApiConfig | null {
  if (!raw) return null;
  if (typeof raw.body_json === "string") {
    return {
      path: raw.path ?? "",
      query_params: raw.query_params ?? {},
      headers: raw.headers ?? {},
      body_json: raw.body_json,
    };
  }
  return {
    path: raw.path ?? "",
    query_params: raw.query_params ?? {},
    headers: raw.headers ?? {},
    body_json:
      raw.body === undefined || raw.body === null
        ? "{}"
        : JSON.stringify(raw.body, null, 2),
  };
}

export function defaultStepConfig(ep: EndpointInfo): EndpointApiConfig {
  return buildDefaultApiConfig(ep);
}

export function effectiveStepConfig(
  ep: EndpointInfo,
  saved: EndpointApiConfig | null | undefined,
): EndpointApiConfig {
  const swaggerDefault = buildDefaultApiConfig(ep);
  if (saved && !configsEqual(saved, swaggerDefault)) return saved;
  return swaggerDefault;
}

export function defaultStepRule(
  serviceId: string,
  method: string,
  path: string,
  globalRules: ApiTestRule[] = [],
): ApiTestRule {
  const matched = matchRulesForEndpoint(globalRules, serviceId, method, path)[0];
  if (matched) {
    return { ...matched, id: matched.id || `step-rule-${Date.now()}` };
  }
  return defaultRule({
    label: `${method} ${path}`,
    service_id: serviceId,
    method,
    path,
    enabled: false,
  });
}

export function createStepFromEndpoint(
  svc: ServiceInfo,
  ep: EndpointInfo,
  order: number,
  userId: number,
): ScenarioStep {
  const key = endpointKey(svc.id, ep.method, ep.path);
  const savedMap = loadApiConfigMap(userId);
  const api_config = effectiveStepConfig(ep, savedMap[key]);
  return {
    id: newStepId(),
    order,
    label: ep.summary || `${ep.method} ${ep.path}`,
    service_id: svc.id,
    path: ep.path,
    method: ep.method,
    api_config,
    api_rule: null,
    k6_rule: null,
  };
}

export function validateStepConfig(ep: EndpointInfo, config: EndpointApiConfig): string[] {
  const view = buildEndpointSwaggerParamsView(ep, config);
  const errors: string[] = [];

  for (const param of view.requiredParameters) {
    const value = inputValueForParam(param).trim();
    if (!value || (param.in === "path" && isOpenApiPathPlaceholder(value, param.name))) {
      errors.push(`پارامتر اجباری «${param.name}» (${param.in}) خالی است`);
    }
  }

  if (view.body?.required && !config.body_json.trim()) {
    errors.push("Request body اجباری است");
  }

  return errors;
}

export function validateScenario(
  scenario: IntegrationScenario,
  services: ServiceInfo[],
): string[] {
  const errors: string[] = [];
  if (scenario.steps.length === 0) {
    errors.push("حداقل یک step لازم است");
    return errors;
  }

  const ordered = [...scenario.steps].sort((a, b) => a.order - b.order);
  for (const step of ordered) {
    const svc = services.find((s) => s.id === step.service_id);
    const ep = svc?.endpoints.find(
      (e) => e.path === step.path && e.method.toUpperCase() === step.method.toUpperCase(),
    );
    if (!ep) {
      errors.push(`endpoint پیدا نشد: ${step.service_id} ${step.method} ${step.path}`);
      continue;
    }
    const config = step.api_config ?? buildDefaultApiConfig(ep);
    const stepLabel = stepDisplayLabel(step, ep);
    for (const err of validateStepConfig(ep, config)) {
      errors.push(`${stepLabel}: ${err}`);
    }
    const extracts = (step.extract ?? []).filter(
      (item) =>
        item.name.trim() ||
        item.json_path.trim() ||
        (item.header ?? "").trim() ||
        item.source,
    );
    for (const item of extracts) {
      const source = item.source === "header" ? "header" : "body";
      if (!item.name.trim()) {
        errors.push(`${stepLabel}: نام متغیر استخراج ناقص است`);
        continue;
      }
      if (source === "header") {
        if (!(item.header ?? item.json_path).trim()) {
          errors.push(`${stepLabel}: نام هدر استخراج ناقص است`);
        }
      } else if (!item.json_path.trim()) {
        errors.push(`${stepLabel}: نام یا json_path استخراج ناقص است`);
      }
    }
  }
  return errors;
}

export function normalizeScenarioFromApi(raw: IntegrationScenario): IntegrationScenario {
  return {
    ...raw,
    description: raw.description ?? "",
    setup_id: raw.setup_id ?? null,
    token_id: raw.token_id ?? null,
    parallel: raw.parallel ?? raw.run_mode === "api_probe",
    retry_max_attempts: raw.retry_max_attempts ?? null,
    retry_interval_ms: raw.retry_interval_ms ?? 1000,
    k6_vus: raw.k6_vus ?? null,
    k6_duration: raw.k6_duration ?? null,
    k6_run_mode: raw.k6_run_mode ?? null,
    k6_workload_model: raw.k6_workload_model === "workflow" ? "workflow" : raw.run_mode === "k6" ? "closed" : null,
    k6_max_elapsed_ms: raw.k6_max_elapsed_ms ?? null,
    steps: raw.steps.map((step) => ({
      ...step,
      id: step.id?.trim() || newStepId(),
      label: step.label ?? "",
      api_config: apiConfigFromStored(step.api_config as StoredApiConfig | null | undefined),
      api_rule: step.api_rule ?? null,
      extract: (step.extract ?? []).map((item) => ({
        name: item.name ?? "",
        source: item.source === "header" ? "header" : "body",
        json_path: item.json_path ?? "",
        header: item.header ?? "",
      })),
      k6_rule: step.k6_rule ?? null,
    })),
  };
}

export function scenarioForSave(
  scenario: IntegrationScenario,
  k6Defaults?: { vus: number; duration: string; run_mode: "docker" | "host" },
): IntegrationScenario {
  const steps = scenario.steps.map((step) => ({
    ...step,
    api_config: (step.api_config ? toRunApiConfig(step.api_config) : null) as unknown as EndpointApiConfig | null,
    api_rule: step.api_rule ?? null,
    extract: (step.extract ?? [])
      .map((item) => ({
        name: item.name.trim(),
        source: item.source === "header" ? ("header" as const) : ("body" as const),
        json_path: item.source === "header" ? "" : item.json_path.trim(),
        header:
          item.source === "header"
            ? (item.header ?? item.json_path).trim()
            : "",
      }))
      .filter((item) =>
        item.source === "header"
          ? Boolean(item.name && item.header)
          : Boolean(item.name && item.json_path),
      ),
    k6_rule: step.k6_rule ?? null,
  }));

  const base: IntegrationScenario = { ...scenario, steps };

  if (base.retry_max_attempts != null && base.retry_max_attempts < 1) {
    base.retry_max_attempts = null;
  }

  if (base.run_mode === "k6") {
    return { ...base, ...resolveK6ScenarioFields(base, k6Defaults) };
  }

  // api_probe: never send null for literal enums the backend rejects
  return {
    ...base,
    k6_workload_model: base.k6_workload_model === "workflow" ? "workflow" : "closed",
  };
}

export function findEndpoint(
  services: ServiceInfo[],
  serviceId: string,
  path: string,
  method: string,
): EndpointInfo | null {
  const svc = services.find((s) => s.id === serviceId);
  return (
    svc?.endpoints.find(
      (ep) => ep.path === path && ep.method.toUpperCase() === method.toUpperCase(),
    ) ?? null
  );
}

export function hydrateScenario(
  scenario: IntegrationScenario,
  services: ServiceInfo[],
  userId: number,
): IntegrationScenario {
  return {
    ...scenario,
    steps: scenario.steps.map((step, index) => {
      const ep = findEndpoint(services, step.service_id, step.path, step.method);
      const svc = services.find((s) => s.id === step.service_id);
      if (!ep || !svc) return { ...step, id: step.id?.trim() || newStepId(), order: index + 1 };
      const savedMap = loadApiConfigMap(userId);
      const key = endpointKey(step.service_id, step.method, step.path);
      return {
        ...step,
        id: step.id?.trim() || newStepId(),
        order: index + 1,
        label: step.label || ep.summary || `${step.method} ${step.path}`,
        api_config: step.api_config ?? effectiveStepConfig(ep, savedMap[key]),
        api_rule: step.api_rule ?? null,
        k6_rule: step.k6_rule ?? null,
      };
    }),
  };
}
