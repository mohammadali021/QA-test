import type { EndpointInfo } from "../types";

export interface EndpointApiConfig {
  path: string;
  query_params: Record<string, string>;
  headers: Record<string, string>;
  body_json: string;
}

function sampleFromSchema(schema: Record<string, unknown> | undefined): unknown {
  if (!schema) return null;
  if (schema.example !== undefined) return schema.example;
  if (schema.default !== undefined) return schema.default;
  const type = schema.type as string | undefined;
  if (type === "object" && schema.properties && typeof schema.properties === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(schema.properties as Record<string, Record<string, unknown>>)) {
      out[k] = sampleFromSchema(v);
    }
    return out;
  }
  if (type === "array") return [];
  if (type === "string") return "";
  if (type === "integer" || type === "number") return 0;
  if (type === "boolean") return false;
  return null;
}

export function defaultBodyJson(ep: EndpointInfo): string {
  if (ep.default_body !== undefined && ep.default_body !== null) {
    return JSON.stringify(ep.default_body, null, 2);
  }
  if (!ep.request_body) return "{}";
  const content = ep.request_body.content as Record<
    string,
    { schema?: Record<string, unknown>; example?: unknown }
  >;
  const media =
    content?.["application/json"] ??
    content?.["*/*"] ??
    Object.values(content || {})[0];
  if (!media) return "{}";
  if (media.example !== undefined) return JSON.stringify(media.example, null, 2);
  if (media.schema) {
    const sampled = sampleFromSchema(media.schema);
    if (sampled !== null) return JSON.stringify(sampled, null, 2);
  }
  return "{}";
}

export function defaultQueryParams(ep: EndpointInfo): Record<string, string> {
  if (ep.default_query_params && Object.keys(ep.default_query_params).length > 0) {
    return { ...ep.default_query_params };
  }
  const q: Record<string, string> = {};
  for (const raw of ep.parameters) {
    const p = raw as { in?: string; name?: string; example?: unknown; schema?: { default?: unknown } };
    if (p.in === "query" && p.name) {
      const val = p.example ?? p.schema?.default ?? "";
      q[p.name] = val === undefined || val === null ? "" : String(val);
    }
  }
  return q;
}

export function buildDefaultApiConfig(ep: EndpointInfo): EndpointApiConfig {
  return {
    path: ep.path,
    query_params: defaultQueryParams(ep),
    headers: {},
    body_json: defaultBodyJson(ep),
  };
}

export function parseBodyJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  return JSON.parse(trimmed);
}

/** For probe/k6 — do not send {} for empty body so backend can use default_body */

export function toRunApiConfig(config: EndpointApiConfig) {
  const body = parseBodyJson(config.body_json);
  return {
    path: config.path,
    query_params: config.query_params,
    headers: config.headers,
    ...(body !== undefined ? { body } : {}),
  };
}

export type RunApiConfigPayload = ReturnType<typeof toRunApiConfig>;

export function configsEqual(a: EndpointApiConfig, b: EndpointApiConfig): boolean {
  return (
    a.path === b.path &&
    JSON.stringify(a.query_params) === JSON.stringify(b.query_params) &&
    JSON.stringify(a.headers) === JSON.stringify(b.headers) &&
    a.body_json.trim() === b.body_json.trim()
  );
}

export function queryParamsToJson(params: Record<string, string>): string {
  return JSON.stringify(params, null, 2);
}

export function headersToJson(headers: Record<string, string>): string {
  return JSON.stringify(headers, null, 2);
}

export function parseStringMapJson(text: string): Record<string, string> {
  const trimmed = text.trim();
  if (!trimmed || trimmed === "{}") return {};
  const parsed = JSON.parse(trimmed) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed)) {
    out[k] = v === undefined || v === null ? "" : String(v);
  }
  return out;
}

