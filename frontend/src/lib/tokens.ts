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

export interface IntegrationToken {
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

export const TOKEN_VAR_NAME = "token";

export function formatBearerToken(value: string): string {
  const text = String(value || "").trim();
  if (!text) return "";
  if (text.toLowerCase().startsWith("bearer ")) return text;
  return `Bearer ${text}`;
}

/** Merge Authorization header into endpoint api_config (does not mutate input). */
export function withAuthTokenHeader(
  apiConfig: EndpointApiConfig | null | undefined,
  tokenValue: string,
): EndpointApiConfig | null | undefined {
  const bearer = formatBearerToken(tokenValue);
  if (!bearer || !apiConfig) return apiConfig;
  return {
    ...apiConfig,
    headers: { ...apiConfig.headers, Authorization: bearer },
  };
}

export function extractTokenValueFromRun(run: {
  metrics?: Record<string, unknown> | null;
  children?: Array<{ metrics?: Record<string, unknown> | null }>;
}): string {
  const top = run.metrics?.extracted_vars;
  if (top && typeof top === "object" && !Array.isArray(top)) {
    const value = String((top as Record<string, unknown>)[TOKEN_VAR_NAME] ?? "").trim();
    if (value) return value;
  }
  const merged: Record<string, string> = {};
  for (const child of run.children ?? []) {
    const extracted = child.metrics?.extracted_vars;
    if (extracted && typeof extracted === "object" && !Array.isArray(extracted)) {
      for (const [k, v] of Object.entries(extracted as Record<string, unknown>)) {
        merged[k] = String(v ?? "");
      }
    }
  }
  return String(merged[TOKEN_VAR_NAME] ?? "").trim();
}

export function newTokenId() {
  return `token-${Date.now().toString(36)}`;
}

export function defaultToken(partial?: Partial<IntegrationToken>): IntegrationToken {
  return {
    id: partial?.id ?? newTokenId(),
    label: partial?.label ?? "Token جدید",
    description: partial?.description ?? "",
    stop_on_failure: partial?.stop_on_failure ?? true,
    steps: partial?.steps ?? [],
    last_run_at: partial?.last_run_at ?? null,
    last_run_id: partial?.last_run_id ?? null,
    ...partial,
  };
}

export function tokenHasRequiredExtract(steps: ScenarioStep[]): boolean {
  return steps.some((step) =>
    (step.extract ?? []).some((item) => {
      if (item.name.trim() !== TOKEN_VAR_NAME) return false;
      if (item.source === "header") {
        return Boolean((item.header ?? item.json_path).trim());
      }
      return Boolean(item.json_path.trim());
    }),
  );
}

export function normalizeTokenFromApi(raw: IntegrationToken): IntegrationToken {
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

export function tokenForSave(token: IntegrationToken): IntegrationToken {
  return {
    ...token,
    steps: token.steps.map((step) => ({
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

export function hydrateToken(
  token: IntegrationToken,
  services: ServiceInfo[],
  userId: number,
): IntegrationToken {
  const savedMap = loadApiConfigMap(userId);
  return {
    ...token,
    steps: token.steps.map((step, index) => {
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

export function validateToken(token: IntegrationToken, services: ServiceInfo[]): string[] {
  const errors: string[] = [];
  if (token.steps.length === 0) {
    errors.push("حداقل یک step در Token لازم است");
    return errors;
  }

  for (const step of [...token.steps].sort((a, b) => a.order - b.order)) {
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
        errors.push(`${stepLabel}: json_path استخراج ناقص است`);
      }
    }
  }

  if (!tokenHasRequiredExtract(token.steps)) {
    errors.push('حداقل یک قانون استخراج با نام دقیق «token» لازم است');
  }
  return errors;
}

export function createTokenStepFromEndpoint(
  svc: ServiceInfo,
  ep: EndpointInfo,
  order: number,
  userId: number,
): ScenarioStep {
  const step = createStepFromEndpoint(svc, ep, order, userId);
  return { ...step, extract: [] as ScenarioExtractVar[] };
}
