import type { EndpointApiConfig } from "./apiConfig";
import { parseBodyJson } from "./apiConfig";

export interface ExtractRule {
  name: string;
  source?: "body" | "header";
  json_path: string;
  header?: string;
}

export function extractSource(rule: ExtractRule): "body" | "header" {
  return rule.source === "header" ? "header" : "body";
}

export function extractRuleReady(rule: ExtractRule): boolean {
  const name = rule.name.trim();
  if (!name) return false;
  if (extractSource(rule) === "header") {
    return Boolean((rule.header ?? rule.json_path).trim());
  }
  return Boolean(rule.json_path.trim());
}

export function normalizeExtractRule(rule: ExtractRule): ExtractRule {
  const source = extractSource(rule);
  if (source === "header") {
    return {
      name: rule.name.trim(),
      source: "header",
      header: (rule.header ?? rule.json_path).trim(),
      json_path: "",
    };
  }
  return {
    name: rule.name.trim(),
    source: "body",
    json_path: rule.json_path.trim(),
    header: "",
  };
}

const VAR_PATTERN = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g;
const ARRAY_FILTER = /^@([^=]+)=(.*)$/;

export class JsonPathError extends Error {
  constructor(
    message: string,
    readonly failedSegment: string,
  ) {
    super(message);
    this.name = "JsonPathError";
  }
}

function describeValue(value: unknown): string {
  if (Array.isArray(value)) return `آرایه (${value.length} آیتم)`;
  if (value === null) return "null";
  if (typeof value === "object") return "آبجکت";
  return typeof value;
}

function hintObjectKeys(value: Record<string, unknown>, missing: string): string {
  const keys = Object.keys(value);
  if (keys.length === 0) return "";
  const lower = missing.toLowerCase();
  const close = keys.filter((k) => k.toLowerCase().includes(lower) || lower.includes(k.toLowerCase()));
  const sample = (close.length > 0 ? close : keys).slice(0, 6);
  return ` — کلیدهای موجود: ${sample.join(", ")}${keys.length > sample.length ? ", …" : ""}`;
}

function findArrayItemByField(
  items: unknown[],
  field: string,
  expected: string,
): unknown {
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    if (!(field in record)) continue;
    if (String(record[field]) === expected) return item;
  }
  throw new JsonPathError(
    `در آرایه آیتمی با ${field}=${JSON.stringify(expected)} پیدا نشد (${items.length} آیتم)`,
    `@${field}=${expected}`,
  );
}

export function resolveJsonPath(data: unknown, path: string): unknown {
  let text = path.trim();
  if (!text) throw new JsonPathError("json_path خالی است", "");
  if (text.startsWith("$.")) text = text.slice(2);

  let current: unknown = data;
  for (const part of text.split(".")) {
    if (!part) continue;

    const filterMatch = part.match(ARRAY_FILTER);
    if (filterMatch) {
      if (!Array.isArray(current)) {
        throw new JsonPathError(
          `فیلتر آرایه «${part}» روی ${describeValue(current)} قابل استفاده نیست`,
          part,
        );
      }
      current = findArrayItemByField(current, filterMatch[1], filterMatch[2]);
      continue;
    }

    if (Array.isArray(current)) {
      if (!/^\d+$/.test(part)) {
        throw new JsonPathError(
          `برای آرایه باید اندیس عددی (مثل 0) یا فیلتر @field=value باشد، نه «${part}»`,
          part,
        );
      }
      const index = Number(part);
      if (index >= current.length) {
        throw new JsonPathError(
          `اندیس ${index} خارج از آرایه است (طول: ${current.length})`,
          part,
        );
      }
      current = current[index];
      continue;
    }

    if (typeof current !== "object" || current === null) {
      throw new JsonPathError(
        `بخش «${part}» روی ${describeValue(current)} قابل دسترسی نیست`,
        part,
      );
    }

    const record = current as Record<string, unknown>;
    if (!(part in record)) {
      throw new JsonPathError(
        `کلید «${part}» پیدا نشد${hintObjectKeys(record, part)}`,
        part,
      );
    }
    current = record[part];
  }
  return current;
}

export function looksLikeJsonPath(text: string): boolean {
  const value = text.trim();
  if (!value) return false;
  if (value.startsWith("@")) return true;
  if (/^\d/.test(value)) return true;
  return value.includes(".");
}

export function extractVarsFromBody(
  body: unknown,
  rules: ExtractRule[],
): { vars: Record<string, string>; errors: string[] } {
  const vars: Record<string, string> = {};
  const errors: string[] = [];

  for (const rule of rules) {
    if (extractSource(rule) === "header") continue;
    const name = rule.name.trim();
    const jsonPath = rule.json_path.trim();
    if (!name || !jsonPath) continue;

    if (looksLikeJsonPath(name) && !looksLikeJsonPath(jsonPath)) {
      errors.push(
        `«${name}»: احتمالاً نام متغیر و مسیر JSON جابه‌جا شده — مسیر را در ستون دوم بگذارید (مثلاً 0.data_source_name)`,
      );
      continue;
    }

    try {
      const value = resolveJsonPath(body, jsonPath);
      if (value === null || value === undefined) {
        vars[name] = "";
      } else if (typeof value === "object") {
        vars[name] = JSON.stringify(value);
      } else {
        vars[name] = String(value);
      }
    } catch (err) {
      const segment = err instanceof JsonPathError ? err.failedSegment : "";
      const detail = err instanceof Error ? err.message : String(err);
      errors.push(
        segment
          ? `«${name}» (مسیر: ${jsonPath}، بخش: ${segment}): ${detail}`
          : `«${name}» (مسیر: ${jsonPath}): ${detail}`,
      );
    }
  }

  return { vars, errors };
}

function headerLookup(
  headers: Record<string, string>,
  name: string,
): string | undefined {
  const target = name.trim();
  if (!target) return undefined;
  if (target in headers) return headers[target];
  const lower = target.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

export function extractVarsFromHeaders(
  headers: Record<string, string>,
  rules: ExtractRule[],
): { vars: Record<string, string>; errors: string[] } {
  const vars: Record<string, string> = {};
  const errors: string[] = [];
  const available = Object.keys(headers).slice(0, 8).join(", ");

  for (const rule of rules) {
    if (extractSource(rule) !== "header") continue;
    const name = rule.name.trim();
    const headerName = (rule.header ?? rule.json_path).trim();
    if (!name || !headerName) continue;
    const value = headerLookup(headers, headerName);
    if (value === undefined) {
      errors.push(
        available
          ? `«${name}»: هدر «${headerName}» پیدا نشد — موجود: ${available}`
          : `«${name}»: هدر «${headerName}» پیدا نشد`,
      );
      continue;
    }
    vars[name] = value;
  }

  return { vars, errors };
}

/** Extract from body JSON and/or response headers according to each rule's source. */
export function extractVarsFromProbe(
  body: unknown | null,
  headers: Record<string, string> | undefined,
  rules: ExtractRule[],
): { vars: Record<string, string>; errors: string[] } {
  const ready = rules.filter(extractRuleReady);
  const bodyRules = ready.filter((r) => extractSource(r) === "body");
  const headerRules = ready.filter((r) => extractSource(r) === "header");
  const vars: Record<string, string> = {};
  const errors: string[] = [];

  if (bodyRules.length > 0) {
    if (body === null) {
      errors.push("بدنه JSON برای استخراج در دسترس نیست");
    } else {
      const fromBody = extractVarsFromBody(body, bodyRules);
      Object.assign(vars, fromBody.vars);
      errors.push(...fromBody.errors);
    }
  }

  if (headerRules.length > 0) {
    const fromHeaders = extractVarsFromHeaders(headers ?? {}, headerRules);
    Object.assign(vars, fromHeaders.vars);
    errors.push(...fromHeaders.errors);
  }

  return { vars, errors };
}

function applyVarsToString(text: string, variables: Record<string, string>): string {
  return text.replace(VAR_PATTERN, (_, key: string) => {
    if (!(key in variables)) throw new Error(key);
    return variables[key];
  });
}

function applyVarsToValue(value: unknown, variables: Record<string, string>): unknown {
  if (typeof value === "string") {
    if (value.includes("{{")) return applyVarsToString(value, variables);
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => applyVarsToValue(item, variables));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        applyVarsToValue(v, variables),
      ]),
    );
  }
  return value;
}

/** Substitute {{var}} in config before sending probe */

export function applyVarsToApiConfig(
  config: EndpointApiConfig,
  variables: Record<string, string>,
): EndpointApiConfig {
  if (!variables || Object.keys(variables).length === 0) return config;
  const raw = {
    path: config.path,
    query_params: { ...config.query_params },
    headers: { ...config.headers },
    body_json: config.body_json,
  };
  const merged = applyVarsToValue(raw, variables) as typeof raw;
  return {
    path: merged.path,
    query_params: merged.query_params,
    headers: merged.headers,
    body_json: merged.body_json,
  };
}

export function parseProbeBodyPreview(preview: string, truncated: boolean): unknown | null {
  if (truncated) return null;
  const text = preview.trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function tryApplyVarsToApiConfig(
  config: EndpointApiConfig,
  variables: Record<string, string>,
): { config: EndpointApiConfig; error?: string } {
  try {
    return { config: applyVarsToApiConfig(config, variables) };
  } catch (err) {
    return { config, error: `متغیر {{ ${String(err)} }} پیدا نشد` };
  }
}

export function configForProbe(config: EndpointApiConfig) {
  try {
    const body = parseBodyJson(config.body_json);
    return {
      path: config.path,
      query_params: config.query_params,
      headers: config.headers,
      ...(body !== undefined ? { body } : {}),
    };
  } catch (err) {
    throw new Error(`بدنه JSON معتبر نیست: ${err}`);
  }
}
