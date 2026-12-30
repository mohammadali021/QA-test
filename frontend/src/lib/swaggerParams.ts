import type { EndpointInfo } from "../types";
import type { EndpointApiConfig } from "./apiConfig";

export type SwaggerParamLocation = "path" | "query" | "header" | "cookie";

export interface SwaggerParamRow {
  name: string;
  in: SwaggerParamLocation;
  required: boolean;
  type: string;
  description: string;
  currentValue: string;
}

export interface SwaggerBodyInfo {
  required: boolean;
  contentType: string;
  requiredProperties: { name: string; type: string }[];
  isArray: boolean;
}

export interface EndpointSwaggerParamsView {
  parameters: SwaggerParamRow[];
  requiredParameters: SwaggerParamRow[];
  optionalParameters: SwaggerParamRow[];
  body: SwaggerBodyInfo | null;
}

type OpenAPIParam = {
  name?: string;
  in?: string;
  required?: boolean;
  description?: string;
  schema?: { type?: string; format?: string; $ref?: string; default?: unknown };
  example?: unknown;
};

function paramType(schema?: OpenAPIParam["schema"]): string {
  if (!schema) return "string";
  if (schema.$ref) return schema.$ref.split("/").pop() || "object";
  const base = schema.type || "string";
  return schema.format ? `${base} (${schema.format})` : base;
}

function pathParamNames(path: string): string[] {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
}

export function resolvePathParamValues(template: string, actual: string): Record<string, string> {
  const templateParts = template.split("/");
  const actualParts = actual.split("/");
  if (templateParts.length !== actualParts.length) return {};
  const out: Record<string, string> = {};
  for (let i = 0; i < templateParts.length; i++) {
    const part = templateParts[i];
    if (part.startsWith("{") && part.endsWith("}")) {
      out[part.slice(1, -1)] = actualParts[i] ?? "";
    }
  }
  return out;
}

export function buildPathFromParams(template: string, values: Record<string, string>): string {
  return template.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const value = values[name]?.trim();
    if (value) return value;
    return `{${name}}`;
  });
}

/** Empty OpenAPI placeholder like {id} — not a scenario var like {{jobGroup}} */

export function isOpenApiPathPlaceholder(value: string, paramName: string): boolean {
  return value.trim() === `{${paramName}}`;
}

export function inputValueForParam(row: SwaggerParamRow): string {
  if (row.in === "path" && isOpenApiPathPlaceholder(row.currentValue, row.name)) {
    return "";
  }
  return row.currentValue;
}

export function updateConfigParam(
  ep: EndpointInfo,
  config: EndpointApiConfig,
  row: SwaggerParamRow,
  value: string,
): EndpointApiConfig {
  if (row.in === "path") {
    const pathValues = resolvePathParamValues(ep.path, config.path);
    pathValues[row.name] = value;
    return { ...config, path: buildPathFromParams(ep.path, pathValues) };
  }
  if (row.in === "query") {
    return { ...config, query_params: { ...config.query_params, [row.name]: value } };
  }
  if (row.in === "header") {
    return { ...config, headers: { ...config.headers, [row.name]: value } };
  }
  return config;
}

function currentParamValue(
  param: SwaggerParamRow,
  config: EndpointApiConfig,
  pathValues: Record<string, string>,
): string {
  if (param.in === "path") {
    const value = pathValues[param.name];
    if (value) return value;
    return `{${param.name}}`;
  }
  if (param.in === "query") return config.query_params[param.name] ?? "";
  if (param.in === "header") return config.headers[param.name] ?? "";
  return "";
}

function parseParameters(ep: EndpointInfo, config: EndpointApiConfig): SwaggerParamRow[] {
  const pathValues = resolvePathParamValues(ep.path, config.path);
  const seen = new Set<string>();
  const rows: SwaggerParamRow[] = [];

  for (const raw of ep.parameters) {
    const p = raw as OpenAPIParam;
    if (!p.name || !p.in) continue;
    const loc = p.in as SwaggerParamLocation;
    if (!["path", "query", "header", "cookie"].includes(loc)) continue;
    const key = `${loc}:${p.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const required = loc === "path" || Boolean(p.required);
    const row: SwaggerParamRow = {
      name: p.name,
      in: loc,
      required,
      type: paramType(p.schema),
      description: p.description?.trim() || "",
      currentValue: "",
    };
    row.currentValue = currentParamValue(row, config, pathValues);
    rows.push(row);
  }

  for (const name of pathParamNames(ep.path)) {
    const key = `path:${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const row: SwaggerParamRow = {
      name,
      in: "path",
      required: true,
      type: "string",
      description: "",
      currentValue: pathValues[name] || `{${name}}`,
    };
    rows.push(row);
  }

  const order: SwaggerParamLocation[] = ["path", "query", "header", "cookie"];
  rows.sort((a, b) => {
    const ai = order.indexOf(a.in);
    const bi = order.indexOf(b.in);
    if (ai !== bi) return ai - bi;
    if (a.required !== b.required) return a.required ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return rows;
}

function parseRequestBody(ep: EndpointInfo): SwaggerBodyInfo | null {
  if (!ep.request_body) return null;
  const rb = ep.request_body as {
    required?: boolean;
    content?: Record<string, { schema?: Record<string, unknown> }>;
  };
  const content = rb.content || {};
  const contentType =
    content["application/json"]
      ? "application/json"
      : Object.keys(content)[0] || "application/json";
  const media = content[contentType] ?? Object.values(content)[0];
  const schema = media?.schema;
  const requiredProperties: { name: string; type: string }[] = [];

  if (schema && !schema.$ref && schema.properties && typeof schema.properties === "object") {
    const req = Array.isArray(schema.required) ? (schema.required as string[]) : [];
    const props = schema.properties as Record<string, { type?: string }>;
    for (const name of req) {
      requiredProperties.push({
        name,
        type: props[name]?.type || "object",
      });
    }
  }

  return {
    required: Boolean(rb.required),
    contentType,
    requiredProperties,
    isArray: schema?.type === "array",
  };
}

export function buildEndpointSwaggerParamsView(
  ep: EndpointInfo,
  config: EndpointApiConfig,
): EndpointSwaggerParamsView {
  const parameters = parseParameters(ep, config);
  return {
    parameters,
    requiredParameters: parameters.filter((p) => p.required),
    optionalParameters: parameters.filter((p) => !p.required),
    body: parseRequestBody(ep),
  };
}

export function locationLabel(inLoc: SwaggerParamLocation): string {
  switch (inLoc) {
    case "path":
      return "مسیر";
    case "query":
      return "Query";
    case "header":
      return "Header";
    case "cookie":
      return "Cookie";
  }
}
