import type { ServiceInfo } from "../types";
import { buildDefaultApiConfig, configsEqual, type EndpointApiConfig } from "./apiConfig";
import { endpointKey, type EndpointK6Params } from "./endpointKey";

const LEGACY_K6_KEY = "shahab-load-test:endpoint-k6";
const LEGACY_CONFIG_KEY = "shahab-load-test:endpoint-api-config";

function userPrefix(userId: number) {
  return `shahab-load-test:user:${userId}`;
}

function k6Key(userId: number) {
  return `${userPrefix(userId)}:endpoint-k6`;
}

function configKey(userId: number) {
  return `${userPrefix(userId)}:endpoint-api-config`;
}

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore quota errors */
  }
}

/** Legacy keys shared across users — deleted only */

export function clearLegacyEndpointStorage() {
  try {
    localStorage.removeItem(LEGACY_K6_KEY);
    localStorage.removeItem(LEGACY_CONFIG_KEY);
  } catch {
    /* ignore */
  }
}

export function loadK6ParamsMap(userId: number): Record<string, EndpointK6Params> {
  return readJson<Record<string, EndpointK6Params>>(k6Key(userId)) ?? {};
}

export function saveK6ParamsMap(userId: number, map: Record<string, EndpointK6Params>) {
  writeJson(k6Key(userId), map);
}

export function loadApiConfigMap(userId: number): Record<string, EndpointApiConfig> {
  return readJson<Record<string, EndpointApiConfig>>(configKey(userId)) ?? {};
}

export function saveApiConfigMap(userId: number, map: Record<string, EndpointApiConfig>) {
  writeJson(configKey(userId), map);
}

export function clearEndpointStorage(userId?: number) {
  if (userId != null) {
    try {
      localStorage.removeItem(k6Key(userId));
      localStorage.removeItem(configKey(userId));
    } catch {
      /* ignore */
    }
  }
  clearLegacyEndpointStorage();
}

function isStaleAutoPath(swaggerPath: string, savedPath: string): boolean {
  if (!/\{[^}]+\}/.test(swaggerPath)) return false;
  if (savedPath === swaggerPath) return false;
  if (/\{[^}]+\}/.test(savedPath)) return false;
  if (savedPath.includes("00000000-0000-0000-0000-000000000001")) return true;
  const pattern =
    "^" +
    swaggerPath
      .split("/")
      .map((part) => (part.startsWith("{") && part.endsWith("}") ? "[^/]+" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
      .join("/") +
    "$";
  return new RegExp(pattern).test(savedPath);
}

function isArrayRequestBody(ep: { request_body?: unknown }): boolean {
  const rb = ep.request_body as
    | { content?: Record<string, { schema?: { type?: string } }> }
    | null
    | undefined;
  if (!rb?.content) return false;
  const media = rb.content["application/json"] ?? Object.values(rb.content)[0];
  return media?.schema?.type === "array";
}

function hasInvalidArrayBody(saved: EndpointApiConfig, ep: { request_body?: unknown }): boolean {
  if (!isArrayRequestBody(ep)) return false;
  const trimmed = saved.body_json.trim();
  if (!trimmed) return false;
  try {
    const parsed = JSON.parse(trimmed);
    return !Array.isArray(parsed);
  } catch {
    return false;
  }
}

/** Remove old configs with fabricated UUIDs (prior-version bug) */

export function sanitizeApiConfigMap(
  map: Record<string, EndpointApiConfig>,
  services: ServiceInfo[],
): Record<string, EndpointApiConfig> {
  const next = { ...map };
  let changed = false;

  for (const svc of services) {
    for (const ep of svc.endpoints) {
      const key = endpointKey(svc.id, ep.method, ep.path);
      const saved = next[key];
      if (!saved) continue;

      const swaggerDefault = buildDefaultApiConfig(ep);
      if (isStaleAutoPath(ep.path, saved.path)) {
        delete next[key];
        changed = true;
        continue;
      }

      if (hasInvalidArrayBody(saved, ep)) {
        delete next[key];
        changed = true;
        continue;
      }

      if (configsEqual(saved, swaggerDefault)) {
        delete next[key];
        changed = true;
      }
    }
  }

  return changed ? next : map;
}
