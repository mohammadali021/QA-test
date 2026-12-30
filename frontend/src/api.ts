import type { AppConfig, ProbeResult, RunSummary, ServiceInfo } from "./types";
import type { RunApiConfigPayload } from "./lib/apiConfig";
import type { ApiTestRule } from "./lib/testRules";
import type { ScheduleJob, ScheduleStatus } from "./lib/schedules";
import type { IntegrationScenario, ScenarioTemplateMeta } from "./lib/scenarios";
import type { IntegrationSetup } from "./lib/setups";
import type { IntegrationToken } from "./lib/tokens";

const API = import.meta.env.VITE_API_URL || "";
export const API_REQUEST_TIMEOUT_MS = 20_000;
export const SESSION_STORAGE_KEY = "platform_session_key";

let onUnauthorized: (() => void) | null = null;

/** Fired when the API returns 401 while using the app */

export function setUnauthorizedHandler(handler: (() => void) | null) {
  onUnauthorized = handler;
}

export function clearPlatformSession() {
  sessionStorage.removeItem(SESSION_STORAGE_KEY);
}

function sessionHeaders(): Record<string, string> {
  const key = sessionStorage.getItem(SESSION_STORAGE_KEY);
  return key ? { "X-Session-Key": key } : {};
}

export async function fetchPlaywrightVideoBlob(videoPath: string): Promise<Blob> {
  const path = videoPath.split("?")[0];
  const res = await fetch(`${API}${path}`, {
    credentials: "include",
    headers: sessionHeaders(),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error((data.detail as string) || `خطا در دریافت ویدیو: ${res.status}`);
  }
  return res.blob();
}

export function buildPlaywrightVideoSrc(videoPath: string | null): string | null {
  if (!videoPath) return null;
  const path = videoPath.split("?")[0];
  const bust = videoPath.includes("?") ? videoPath.split("?").slice(1).join("&") : `t=${Date.now()}`;
  const key = sessionStorage.getItem(SESSION_STORAGE_KEY);
  const sessionQuery = key ? `&session_key=${encodeURIComponent(key)}` : "";
  return `${API}${path}?${bust}${sessionQuery}`;
}

export class ApiError extends Error {
  playwright_log?: string;
  playwright_video_url?: string | null;

  constructor(message: string, extra?: { playwright_log?: string; playwright_video_url?: string | null }) {
    super(message);
    this.name = "ApiError";
    this.playwright_log = extra?.playwright_log;
    this.playwright_video_url = extra?.playwright_video_url;
  }
}

export interface PlatformUser {
  id: number;
  username: string;
  is_staff?: boolean;
  date_joined?: string;
}

type RequestOptions = RequestInit & { timeoutMs?: number; authOptional?: boolean };

async function request<T>(path: string, init?: RequestOptions): Promise<T> {
  const { timeoutMs = 0, authOptional = false, ...fetchInit } = init ?? {};
  const controller = timeoutMs > 0 ? new AbortController() : null;
  const timer =
    controller != null ? window.setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const res = await fetch(`${API}${path}`, {
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...sessionHeaders(),
        ...(fetchInit.headers || {}),
      },
      ...fetchInit,
      signal: controller?.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !authOptional) {
      const hadSession = Boolean(sessionStorage.getItem(SESSION_STORAGE_KEY));
      if (hadSession) {
        clearPlatformSession();
        onUnauthorized?.();
        throw new Error("نشست منقضی شده — لطفاً دوباره وارد سامانه شوید");
      }
      throw new Error((data.detail as string) || "ورود به سامانه الزامی است");
    }
    if (!res.ok) {
      throw new ApiError(data.detail || data.message || `خطا: ${res.status}`, {
        playwright_log: data.playwright_log as string | undefined,
        playwright_video_url: (data.playwright_video_url as string | null | undefined) ?? null,
      });
    }
    return data as T;
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw new Error(`تایم‌اوت درخواست (${timeoutMs / 1000} ثانیه)`);
    }
    const msg = err instanceof Error ? err.message : String(err);
    // Firefox: TypeError: NetworkError when attempting to fetch resource
    // Chrome: Failed to fetch / Load failed
    if (
      /Failed to fetch|NetworkError|Load failed|Network request failed/i.test(msg) ||
      (err instanceof TypeError && /fetch/i.test(msg))
    ) {
      const hadSession = Boolean(sessionStorage.getItem(SESSION_STORAGE_KEY));
      if (hadSession) {
        throw new Error(
          "ارتباط با backend قطع شد. اگر تازه deploy/restart انجام شده، معمولاً سشن قبلی دیگر معتبر نیست " +
            "و باید دوباره وارد سامانه شوید و لاگین را تکرار کنید. " +
            "اگر بعد از ورود دوباره مشکل باقی بود، سپس https / گواهی self-signed / پروکسی را بررسی کنید. " +
            `(جزئیات: ${msg})`,
        );
      }
      throw new Error(
        "اتصال به API برقرار نشد. آدرس را با https باز کنید (مثلاً https://127.0.0.1)، " +
          "گواهی self-signed را Accept کنید، و پروکسی سیستم/مرورگر را برای localhost قطع کنید. " +
          `(جزئیات: ${msg})`,
      );
    }
    throw err;
  } finally {
    if (timer != null) window.clearTimeout(timer);
  }
}

export const api = {
  platformLogin: async (username: string, password: string) => {
    const data = await request<{
      status: string;
      message: string;
      session_key?: string;
      user: PlatformUser;
    }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
      authOptional: true,
    });
    if (data.session_key) {
      sessionStorage.setItem(SESSION_STORAGE_KEY, data.session_key);
    }
    return data;
  },
  platformLogout: async () => {
    try {
      await request<{ status: string; message: string }>("/api/auth/logout", { method: "POST" });
    } finally {
      clearPlatformSession();
    }
  },
  platformMe: () =>
    request<PlatformUser & { is_staff: boolean }>("/api/auth/me", { authOptional: true }),
  listUsers: () => request<PlatformUser[]>("/api/auth/users"),
  createUser: (username: string, password: string) =>
    request<{ id: number; username: string; message: string }>("/api/auth/users", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),
  deleteUser: (userId: number) =>
    request<{ status: string; message: string; user_id: number }>(`/api/auth/users/${userId}`, {
      method: "DELETE",
    }),
  setUserPassword: (userId: number, password: string) =>
    request<{ status: string; message: string; user_id: number }>(`/api/auth/users/${userId}`, {
      method: "PATCH",
      body: JSON.stringify({ password }),
    }),
  getUserGuide: () => request<{ content: string }>("/api/docs/user-guide").then((data) => data.content),
  getDefaults: () => request<AppConfig>("/api/config/defaults"),
  getConfig: () => request<AppConfig>("/api/config"),
  saveConfig: (config: AppConfig) =>
    request<AppConfig & { cache_cleared?: boolean; session_cleared?: boolean; message?: string }>(
      "/api/config",
      {
        method: "PUT",
        body: JSON.stringify(config),
      },
    ),
  getSession: () =>
    request<{
      keycloak_enabled: boolean;
      auth_mode: "keycloak" | "sso";
      auto_login_k6: boolean;
      auto_login_schemathesis: boolean;
      has_session: boolean;
      session: Record<string, unknown> | null;
      playwright_video?: boolean;
      playwright_video_url?: string | null;
      playwright_log?: string | null;
    }>("/api/config/session"),
  loginKeycloak: async (force = false, config?: AppConfig) => {
    type LoginResult = {
      status: string;
      message: string;
      job_id?: string;
      playwright_video?: boolean;
      playwright_video_url?: string | null;
      playwright_log?: string | null;
    };
    // Playwright login can take minutes — start with a short request and poll status
    // so proxy/browser does not cut a long connection with NetworkError.

    const started = await request<LoginResult>("/api/config/login", {
      method: "POST",
      body: JSON.stringify({ force, config }),
      timeoutMs: 30_000,
    });
    if (started.status !== "running" || !started.job_id) {
      return started;
    }
    const jobId = started.job_id;
    const deadline = Date.now() + 250_000;
    while (Date.now() < deadline) {
      await new Promise((r) => window.setTimeout(r, 2000));
      const status = await request<LoginResult>(`/api/config/login/${jobId}`, {
        timeoutMs: 15_000,
      });
      if (status.status !== "running") {
        return status;
      }
    }
    throw new Error("تایم‌اوت لاگین Playwright (۲۵۰ ثانیه)");
  },
  clearSession: () => request<{ status: string }>("/api/config/session", { method: "DELETE" }),
  syncSwagger: (refresh_session = true, config?: AppConfig) =>
    request<{
      service_count: number;
      total_endpoints: number;
      services: ServiceInfo[];
      warnings?: string[];
      message?: string;
    }>(
      "/api/swagger/sync",
      {
        method: "POST",
        body: JSON.stringify({ refresh_session, config }),
        timeoutMs: 250_000,
      },
    ),
  testSwagger: (payload?: { refresh_session?: boolean; config?: AppConfig }) =>
    request<{
      status: string;
      message: string;
      url: string;
      http_status: number;
      service_count: number;
      service_names: string[];
      has_session: boolean;
    }>("/api/swagger/test", {
      method: "POST",
      body: JSON.stringify({
        refresh_session: payload?.refresh_session ?? true,
        config: payload?.config,
      }),
      timeoutMs: API_REQUEST_TIMEOUT_MS,
    }),
  listServices: () => request<ServiceInfo[]>("/api/swagger/services"),
  runSingle: (payload: {
    service_id: string;
    path: string;
    method: string;
    vus?: number;
    duration?: string;
    refresh_session?: boolean;
    api_config?: RunApiConfigPayload;
  }) => request<RunSummary>("/api/tests/single", { method: "POST", body: JSON.stringify(payload) }),
  probeEndpoint: (payload: {
    service_id: string;
    path: string;
    method: string;
    refresh_session?: boolean;
    api_config?: RunApiConfigPayload;
  }) =>
    request<ProbeResult>("/api/tests/probe", {
      method: "POST",
      body: JSON.stringify(payload),
      timeoutMs: API_REQUEST_TIMEOUT_MS,
    }),
  probeSelected: (payload: {
    endpoints: Array<{
      service_id: string;
      path: string;
      method: string;
      api_config?: RunApiConfigPayload;
    }>;
    refresh_session?: boolean;
  }) =>
    request<RunSummary>("/api/tests/probe/selected", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  runSelected: (payload: {
    endpoints: Array<{
      service_id: string;
      path: string;
      method: string;
      vus?: number;
      duration?: string;
      api_config?: RunApiConfigPayload;
    }>;
    refresh_session?: boolean;
  }) => request<RunSummary>("/api/tests/selected", { method: "POST", body: JSON.stringify(payload) }),
  runContract: (payload?: { service_ids?: string[]; refresh_session?: boolean }) =>
    request<RunSummary>("/api/tests/contract", {
      method: "POST",
      body: JSON.stringify({
        service_ids: payload?.service_ids,
        refresh_session: payload?.refresh_session ?? true,
      }),
    }),
  runContractEndpoint: (payload: {
    service_id: string;
    path: string;
    method: string;
    refresh_session?: boolean;
  }) =>
    request<RunSummary>("/api/tests/contract/endpoint", {
      method: "POST",
      body: JSON.stringify({
        refresh_session: payload.refresh_session ?? true,
        service_id: payload.service_id,
        path: payload.path,
        method: payload.method,
      }),
    }),
  runContractSelected: (payload: {
    endpoints: Array<{
      service_id: string;
      path: string;
      method: string;
    }>;
    refresh_session?: boolean;
  }) =>
    request<RunSummary>("/api/tests/contract/selected", {
      method: "POST",
      body: JSON.stringify({
        refresh_session: payload.refresh_session ?? true,
        endpoints: payload.endpoints,
      }),
    }),
  getRun: (runId: string) => request<RunSummary>(`/api/tests/runs/${runId}`),
  cancelRun: (runId: string) =>
    request<RunSummary>(`/api/tests/runs/${runId}/cancel`, { method: "POST" }),
  deleteRun: (runId: string) =>
    request<{ status: string; message: string; run_id: string }>(`/api/tests/runs/${runId}`, {
      method: "DELETE",
    }),
  listRuns: () => request<RunSummary[]>("/api/tests/runs"),
  stackStatus: () =>
    request<{ grafana_url: string; prometheus_url: string; k6_dashboard_url: string }>(
      "/api/tests/stack/status",
    ),
  getApiRules: () => request<ApiTestRule[]>("/api/rules/api"),
  saveApiRules: (rules: ApiTestRule[]) =>
    request<ApiTestRule[]>("/api/rules/api", {
      method: "PUT",
      body: JSON.stringify(rules),
    }),
  listSchedules: () => request<ScheduleJob[]>("/api/schedules"),
  scheduleStatus: () => request<ScheduleStatus>("/api/schedules/status"),
  createSchedule: (job: ScheduleJob) =>
    request<ScheduleJob>("/api/schedules", {
      method: "POST",
      body: JSON.stringify(job),
    }),
  updateSchedule: (id: string, job: Partial<ScheduleJob>) =>
    request<ScheduleJob>(`/api/schedules/${id}`, {
      method: "PUT",
      body: JSON.stringify(job),
    }),
  deleteSchedule: (id: string) =>
    request<{ status: string; id: string }>(`/api/schedules/${id}`, { method: "DELETE" }),
  runScheduleNow: (job: ScheduleJob) =>
    request<{
      status: string;
      result: Record<string, unknown>;
      run_id?: string;
      run?: RunSummary;
      job?: ScheduleJob;
    }>("/api/schedules/run-now", {
      method: "POST",
      body: JSON.stringify(job),
    }),
  runScheduleById: (scheduleId: string) =>
    request<{
      status: string;
      result: Record<string, unknown>;
      run_id?: string;
      run?: RunSummary;
      job?: ScheduleJob;
    }>(`/api/schedules/${encodeURIComponent(scheduleId)}/run-now`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  listApiKeys: () =>
    request<
      Array<{
        id: string;
        label: string;
        prefix: string;
        key?: string;
        created_at?: string | null;
        last_used_at?: string | null;
      }>
    >("/api/cicd/keys"),
  createApiKey: (label = "CI/CD") =>
    request<{
      key: string;
      record: {
        id: string;
        label: string;
        prefix: string;
        key?: string;
        created_at?: string | null;
        last_used_at?: string | null;
      };
    }>("/api/cicd/keys", {
      method: "POST",
      body: JSON.stringify({ label }),
    }),
  deleteApiKey: (keyId: string) =>
    request<{ status: string; id: string }>(`/api/cicd/keys/${encodeURIComponent(keyId)}`, {
      method: "DELETE",
    }),
  runScheduleCicd: (scheduleId: string, apiKey: string) =>
    request<{
      status: string;
      result?: Record<string, unknown>;
      run_id?: string;
      run?: RunSummary;
      job?: ScheduleJob;
    }>(`/api/schedules/${encodeURIComponent(scheduleId)}/run-now`, {
      method: "POST",
      body: JSON.stringify({}),
      headers: { Authorization: `Bearer ${apiKey.trim()}` },
      timeoutMs: 60_000,
    }),
  getRunStatusCicd: (runId: string, apiKey: string) =>
    request<{
      run_id: string;
      active: boolean;
      finished: boolean;
      status: string;
      outcome: "pass" | "fail" | "running" | "cancelled" | "unknown";
      label?: string;
      run_type?: string;
      started_at?: string;
      finished_at?: string | null;
      elapsed_seconds?: number | null;
    }>(`/api/cicd/runs/${encodeURIComponent(runId)}/status`, {
      headers: { Authorization: `Bearer ${apiKey.trim()}` },
      authOptional: true,
    }),
  getRunReportCicd: (
    runId: string,
    apiKey: string,
    opts?: { format?: "sms" | "full"; reportUrl?: string },
  ) =>
    request<{
      run_id: string;
      active: boolean;
      finished: boolean;
      status: string;
      outcome: "pass" | "fail" | "running" | "cancelled" | "unknown";
      report_format?: string;
      report_text?: string;
      report_text_sms?: string;
      report_text_full?: string;
      report_lines?: string[];
      report_url?: string;
      summary?: Record<string, unknown>;
    }>(`/api/cicd/runs/${encodeURIComponent(runId)}/report?${new URLSearchParams({
      format: opts?.format ?? "sms",
      ...(opts?.reportUrl ? { report_url: opts.reportUrl } : {}),
    }).toString()}`, {
      headers: { Authorization: `Bearer ${apiKey.trim()}` },
      authOptional: true,
    }),
  listScenarios: () => request<IntegrationScenario[]>("/api/scenarios"),
  createScenario: (scenario: IntegrationScenario) =>
    request<IntegrationScenario>("/api/scenarios", {
      method: "POST",
      body: JSON.stringify(scenario),
    }),
  listScenarioTemplates: () => request<ScenarioTemplateMeta[]>("/api/scenarios/templates"),
  createScenarioFromTemplate: (templateId: string) =>
    request<IntegrationScenario>("/api/scenarios/example", {
      method: "POST",
      body: JSON.stringify({ template_id: templateId }),
    }),
  createScenarioStarterPack: () =>
    request<IntegrationScenario[]>("/api/scenarios/example", {
      method: "POST",
      body: JSON.stringify({ starter: true }),
    }),
  updateScenario: (id: string, scenario: IntegrationScenario) =>
    request<IntegrationScenario>(`/api/scenarios/${id}`, {
      method: "PUT",
      body: JSON.stringify(scenario),
    }),
  deleteScenario: (id: string) =>
    request<{ status: string; id: string }>(`/api/scenarios/${id}`, { method: "DELETE" }),
  runScenario: (id: string) =>
    request<{
      status: string;
      run_id?: string;
      run?: RunSummary;
      scenario?: IntegrationScenario;
    }>(`/api/scenarios/${id}`, { method: "POST" }),
  listSetups: () => request<IntegrationSetup[]>("/api/setups"),
  createSetup: (setup: IntegrationSetup) =>
    request<IntegrationSetup>("/api/setups", {
      method: "POST",
      body: JSON.stringify(setup),
    }),
  updateSetup: (id: string, setup: IntegrationSetup) =>
    request<IntegrationSetup>(`/api/setups/${id}`, {
      method: "PUT",
      body: JSON.stringify(setup),
    }),
  deleteSetup: (id: string) =>
    request<{ status: string; id: string }>(`/api/setups/${id}`, { method: "DELETE" }),
  runSetup: (id: string) =>
    request<{
      status: string;
      run_id?: string;
      run?: RunSummary;
      setup?: IntegrationSetup;
    }>(`/api/setups/${id}`, { method: "POST" }),
  listTokens: () => request<IntegrationToken[]>("/api/tokens"),
  createToken: (token: IntegrationToken) =>
    request<IntegrationToken>("/api/tokens", {
      method: "POST",
      body: JSON.stringify(token),
    }),
  updateToken: (id: string, token: IntegrationToken) =>
    request<IntegrationToken>(`/api/tokens/${id}`, {
      method: "PUT",
      body: JSON.stringify(token),
    }),
  deleteToken: (id: string) =>
    request<{ status: string; id: string }>(`/api/tokens/${id}`, { method: "DELETE" }),
  runToken: (id: string) =>
    request<{
      status: string;
      run_id?: string;
      run?: RunSummary;
      token?: IntegrationToken;
    }>(`/api/tokens/${id}`, { method: "POST" }),
};

export function isRunActive(status: string): boolean {
  return status === "running";
}
