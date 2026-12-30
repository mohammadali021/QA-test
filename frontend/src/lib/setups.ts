import {
  buildDefaultApiConfig,
  configsEqual,
  toRunApiConfig,
  type EndpointApiConfig,
} from "./apiConfig";
import { endpointKey } from "./endpointKey";
import { loadApiConfigMap } from "./endpointStorage";
import {
  apiConfigFromStored,
  createStepFromEndpoint,
  findEndpoint,
  newStepId,
  stepDisplayLabel,
  validateStepConfig,
  type ScenarioExtractVar,
  type ScenarioStep,
} from "./scenarios";
import type { EndpointInfo, ServiceInfo } from "../types";

export interface IntegrationSetup {
  id: string;
  label: string;
  description?: string;
  stop_on_failure: boolean;
  steps: ScenarioStep[];
  last_run_at?: string | null;
  last_run_id?: string | null;
}

type StoredApiConfig = {
  path?: string | null;
  query_params?: Record<string, string>;
  headers?: Record<string, string>;
  body?: unknown;
  body_json?: string;
};

export function newSetupId() {
  return `setup-${Date.now().toString(36)}`;
}

export function defaultSetup(partial?: Partial<IntegrationSetup>): IntegrationSetup {
  return {
    id: partial?.id ?? newSetupId(),
    label: partial?.label ?? "Setup جدید",
    description: partial?.description ?? "",
    stop_on_failure: partial?.stop_on_failure ?? true,
    steps: partial?.steps ?? [],
    last_run_at: partial?.last_run_at ?? null,
    last_run_id: partial?.last_run_id ?? null,
    ...partial,
  };
}

export function normalizeSetupFromApi(raw: IntegrationSetup): IntegrationSetup {
  return {
    ...raw,
    description: raw.description ?? "",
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
      k6_rule: null,
    })),
  };
}

export function setupForSave(setup: IntegrationSetup): IntegrationSetup {
  return {
    ...setup,
    steps: setup.steps.map((step) => ({
      ...step,
      api_config: (step.api_config
        ? toRunApiConfig(step.api_config)
        : null) as unknown as EndpointApiConfig | null,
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
      k6_rule: null,
    })),
  };
}

export function hydrateSetup(
  setup: IntegrationSetup,
  services: ServiceInfo[],
  userId: number,
): IntegrationSetup {
  const savedMap = loadApiConfigMap(userId);
  return {
    ...setup,
    steps: setup.steps.map((step, index) => {
      const ep = findEndpoint(services, step.service_id, step.path, step.method);
      if (!ep) return { ...step, id: step.id?.trim() || newStepId(), order: index + 1 };
      const key = endpointKey(step.service_id, step.method, step.path);
      const swaggerDefault = buildDefaultApiConfig(ep);
      const saved = step.api_config ?? savedMap[key];
      const api_config =
        saved && !configsEqual(saved, swaggerDefault) ? saved : swaggerDefault;
      return {
        ...step,
        id: step.id?.trim() || newStepId(),
        order: index + 1,
        label: step.label || ep.summary || `${step.method} ${ep.path}`,
        api_config,
        extract: step.extract ?? [],
      };
    }),
  };
}

export function validateSetup(setup: IntegrationSetup, services: ServiceInfo[]): string[] {
  const errors: string[] = [];
  if (setup.steps.length === 0) {
    errors.push("حداقل یک step در Setup لازم است");
    return errors;
  }

  for (const step of [...setup.steps].sort((a, b) => a.order - b.order)) {
    const ep = findEndpoint(services, step.service_id, step.path, step.method);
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

export function createSetupStepFromEndpoint(
  svc: ServiceInfo,
  ep: EndpointInfo,
  order: number,
  userId: number,
): ScenarioStep {
  const step = createStepFromEndpoint(svc, ep, order, userId);
  return { ...step, extract: [] as ScenarioExtractVar[] };
}
