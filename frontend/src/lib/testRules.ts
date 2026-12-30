import type { ProbeResult } from "../types";

export interface ApiTestRuleRetry {
  enabled: boolean;
  max_attempts: number;
  interval_ms: number;
  /** If body contains any of these → retry */

  when_body_contains: string[];
  /** If body is missing any of these → retry */

  when_body_missing: string[];
  /** If status is in this list → retry */

  when_status: number[];
}

export interface ApiTestRule {
  id: string;
  label: string;
  service_id: string;
  method: string;
  path: string;
  enabled: boolean;
  expect_status: number[];
  /** Each phrase must appear in the response body */

  expect_body_contains: string[];
  /** true = all lines consecutive and in the same order in the body */

  expect_body_contains_consecutive: boolean;
  expect_body_json: string;
  max_elapsed_ms: number | null;
  retry: ApiTestRuleRetry;
}

export interface RuleCheckResult {
  rule_id: string;
  label: string;
  passed: boolean;
  message: string;
  attempts?: number;
}

function rulesKey(userId: number) {
  return `shahab-load-test:user:${userId}:test-rules`;
}

export function loadTestRules(userId: number): ApiTestRule[] {
  try {
    const raw = localStorage.getItem(rulesKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown[];
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeRule).filter((r): r is ApiTestRule => r !== null);
  } catch {
    return [];
  }
}

function normalizeRetry(raw: unknown): ApiTestRuleRetry {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const parseLines = (value: unknown) => {
    if (Array.isArray(value)) return value.map(String).map((s) => s.trim()).filter(Boolean);
    if (typeof value === "string") return parseContainsText(value);
    return [];
  };
  return {
    enabled: r.enabled === true,
    max_attempts: Math.max(1, Math.min(50, Number(r.max_attempts) || 3)),
    interval_ms: Math.max(0, Math.min(300_000, Number(r.interval_ms) || 1000)),
    when_body_contains: parseLines(r.when_body_contains),
    when_body_missing: parseLines(r.when_body_missing),
    when_status: Array.isArray(r.when_status)
      ? r.when_status.map(Number).filter(Number.isFinite)
      : [],
  };
}

export function normalizeApiRules(raw: unknown[]): ApiTestRule[] {
  return raw.map(normalizeRule).filter((r): r is ApiTestRule => r !== null);
}

function normalizeRule(raw: unknown): ApiTestRule | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string") return null;

  let contains: string[] = [];
  if (Array.isArray(r.expect_body_contains)) {
    contains = r.expect_body_contains.map(String).map((s) => s.trim()).filter(Boolean);
  } else if (typeof r.expect_body_contains === "string") {
    contains = parseContainsText(r.expect_body_contains);
  }

  return {
    id: r.id,
    label: typeof r.label === "string" ? r.label : "قانون",
    service_id: typeof r.service_id === "string" ? r.service_id : "",
    method: typeof r.method === "string" ? r.method : "GET",
    path: typeof r.path === "string" ? r.path : "",
    enabled: r.enabled !== false,
    expect_status: Array.isArray(r.expect_status)
      ? r.expect_status.map(Number).filter(Number.isFinite)
      : [200],
    expect_body_contains: contains,
    expect_body_contains_consecutive: r.expect_body_contains_consecutive === true,
    expect_body_json: typeof r.expect_body_json === "string" ? r.expect_body_json : "",
    max_elapsed_ms:
      r.max_elapsed_ms === null || r.max_elapsed_ms === undefined
        ? null
        : Number(r.max_elapsed_ms),
    retry: normalizeRetry(r.retry),
  };
}

/** Each line = one required phrase */

export function parseContainsText(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

export function formatContainsText(items: string[]): string {
  return items.join("\n");
}

/** Check required phrases in body — separately or consecutively */

export function bodyContainsFailures(
  body: string,
  phrases: string[],
  consecutive: boolean,
): string[] {
  const normalized = body.replace(/\r\n/g, "\n");
  const required = phrases.map((p) => p.trim()).filter(Boolean);
  if (required.length === 0) return [];

  if (consecutive) {
    const block = required.join("\n");
    if (!normalized.includes(block)) {
      return [`بلوک ${required.length} خط پشت‌سرهم در بدنه یافت نشد`];
    }
    return [];
  }

  return required.filter((phrase) => !normalized.includes(phrase));
}

export function saveTestRules(userId: number, rules: ApiTestRule[]) {
  try {
    localStorage.setItem(rulesKey(userId), JSON.stringify(rules));
  } catch {
    /* ignore */
  }
}

export function newRuleId() {
  return `rule-${Date.now().toString(36)}`;
}

export function defaultRetry(partial?: Partial<ApiTestRuleRetry>): ApiTestRuleRetry {
  return {
    enabled: false,
    max_attempts: 3,
    interval_ms: 1000,
    when_body_contains: [],
    when_body_missing: [],
    when_status: [],
    ...partial,
  };
}

export function defaultRule(partial?: Partial<ApiTestRule>): ApiTestRule {
  const base: ApiTestRule = {
    id: newRuleId(),
    label: "قانون جدید",
    service_id: "",
    method: "GET",
    path: "",
    enabled: true,
    expect_status: [200],
    expect_body_contains: [],
    expect_body_contains_consecutive: false,
    expect_body_json: "",
    max_elapsed_ms: null,
    retry: defaultRetry(),
  };
  return {
    ...base,
    ...partial,
    retry: defaultRetry({ ...base.retry, ...partial?.retry }),
  };
}

function parseJsonSafe(text: string): unknown | null {
  const t = text.trim();
  if (!t) return null;
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
}

function jsonContainsSubset(actual: unknown, expected: unknown): boolean {
  if (expected === null || expected === undefined) return true;
  if (typeof expected !== typeof actual) return false;
  if (typeof expected !== "object" || expected === null || actual === null) {
    return expected === actual;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return false;
    return expected.every((item, i) => jsonContainsSubset(actual[i], item));
  }
  const exp = expected as Record<string, unknown>;
  const act = actual as Record<string, unknown>;
  return Object.entries(exp).every(([k, v]) => jsonContainsSubset(act[k], v));
}

export function matchRulesForEndpoint(
  rules: ApiTestRule[],
  serviceId: string,
  method: string,
  path: string,
): ApiTestRule[] {
  const m = method.toUpperCase();
  return rules.filter(
    (r) =>
      r.enabled &&
      r.service_id === serviceId &&
      r.method.toUpperCase() === m &&
      r.path === path,
  );
}

export function pickRetryRule(rules: ApiTestRule[]): ApiTestRule | null {
  return rules.find((r) => r.retry.enabled) ?? null;
}

export function shouldRetryProbe(
  rule: ApiTestRule,
  probe: ProbeResult,
  failures: string[],
): boolean {
  if (!rule.retry.enabled) return false;

  const body = probe.body_preview ?? "";
  const status = probe.status_code;
  const { when_body_contains, when_body_missing, when_status } = rule.retry;
  const hasWhen =
    when_body_contains.length > 0 ||
    when_body_missing.length > 0 ||
    when_status.length > 0;

  // polling: when_* conditions even if validation passed

  if (when_body_contains.some((p) => body.includes(p))) return true;
  if (when_body_missing.some((p) => !body.includes(p))) return true;
  if (when_status.includes(status)) return true;

  // without when_*: only on validation failure

  if (failures.length > 0 && !hasWhen) return true;
  return false;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runProbeWithRuleRetries(
  probeFn: () => Promise<ProbeResult>,
  rules: ApiTestRule[],
  serviceId: string,
  method: string,
  path: string,
): Promise<{ result: ProbeResult; checks: RuleCheckResult[]; attempts: number }> {
  const matched = matchRulesForEndpoint(rules, serviceId, method, path);
  const retryRule = pickRetryRule(matched);
  const maxAttempts = retryRule?.retry.max_attempts ?? 1;
  const intervalMs = retryRule?.retry.interval_ms ?? 0;

  let result!: ProbeResult;
  let checks: RuleCheckResult[] = [];
  let attempt = 0;

  while (attempt < maxAttempts) {
    attempt += 1;
    result = await probeFn();
    checks = validateProbeAgainstRules(result, rules, serviceId, method, path, attempt);
    if (!retryRule || attempt >= maxAttempts) break;

    const failures = checks.filter((c) => !c.passed).map((c) => c.message);
    if (!shouldRetryProbe(retryRule, result, failures)) break;
    if (intervalMs > 0 && attempt < maxAttempts) await sleep(intervalMs);
  }

  return { result, checks, attempts: attempt };
}

export function validateProbeAgainstRules(
  probe: ProbeResult,
  rules: ApiTestRule[],
  serviceId: string,
  method: string,
  path: string,
  attempts = 1,
): RuleCheckResult[] {
  const matched = matchRulesForEndpoint(rules, serviceId, method, path);
  if (matched.length === 0) return [];

  const attemptNote =
    attempts > 1 ? ` (${attempts} تلاش)` : "";

  return matched.map((rule) => {
    const failures: string[] = [];

    if (rule.expect_status.length > 0 && !rule.expect_status.includes(probe.status_code)) {
      failures.push(`وضعیت ${probe.status_code} — انتظار: ${rule.expect_status.join(" یا ")}`);
    }

    if (rule.max_elapsed_ms != null && probe.elapsed_ms > rule.max_elapsed_ms) {
      failures.push(`زمان ${probe.elapsed_ms}ms بیشتر از ${rule.max_elapsed_ms}ms`);
    }

    const requiredPhrases = rule.expect_body_contains.filter(Boolean);
    if (requiredPhrases.length > 0) {
      const missing = bodyContainsFailures(
        probe.body_preview,
        requiredPhrases,
        rule.expect_body_contains_consecutive,
      );
      if (missing.length > 0) {
        failures.push(
          rule.expect_body_contains_consecutive
            ? missing[0]
            : missing.length === 1
              ? `بدنه شامل «${missing[0]}» نیست`
              : `بدنه فاقد ${missing.length} عبارت: ${missing.map((m) => `«${m}»`).join("، ")}`,
        );
      }
    }

    if (rule.expect_body_json.trim()) {
      const expected = parseJsonSafe(rule.expect_body_json);
      const actual = parseJsonSafe(probe.body_preview);
      if (expected === null) {
        failures.push("JSON مورد انتظار معتبر نیست");
      } else if (actual === null) {
        failures.push("پاسخ JSON معتبر نیست");
      } else if (!jsonContainsSubset(actual, expected)) {
        failures.push("ساختار پاسخ با JSON مورد انتظار مطابقت ندارد");
      }
    }

    return {
      rule_id: rule.id,
      label: rule.label,
      passed: failures.length === 0,
      message:
        failures.length === 0
          ? `همه بررسی‌ها موفق${attemptNote}`
          : failures.join(" · ") + attemptNote,
      attempts: attempts > 1 ? attempts : undefined,
    };
  });
}
