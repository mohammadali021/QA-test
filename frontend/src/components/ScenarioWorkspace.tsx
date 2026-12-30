import { useEffect, useMemo, useRef, useState } from "react";
import { api, isRunActive } from "../api";
import { buildDefaultApiConfig, configsEqual } from "../lib/apiConfig";
import { endpointKey } from "../lib/endpointKey";
import { methodClass } from "../lib/format";
import {
  createStepFromEndpoint,
  findEndpoint,
  moveStep,
  normalizeStepOrders,
  stepDisplayLabel,
  validateScenario,
  type IntegrationScenario,
  type ScenarioRunMode,
  type ScenarioStep,
} from "../lib/scenarios";
import type { IntegrationSetup } from "../lib/setups";
import {
  extractTokenValueFromRun,
  TOKEN_VAR_NAME,
  type IntegrationToken,
} from "../lib/tokens";
import type { ApiTestRule } from "../lib/testRules";
import type { EndpointInfo, K6Config, RunSummary, ServiceInfo } from "../types";
import IconActionButton from "./IconActionButton";
import { IconHelp, IconPlus, IconTrash, IconX } from "./NavIcons";
import ScenarioStepInlineEditor from "./ScenarioStepInlineEditor";

interface Props {
  mode: ScenarioRunMode;
  scenario: IntegrationScenario;
  services: ServiceInfo[];
  userId: number;
  k6Defaults?: K6Config;
  setups?: IntegrationSetup[];
  tokens?: IntegrationToken[];
  globalRules?: ApiTestRule[];
  contextVarsForStep?: (stepIndex: number, steps: ScenarioStep[]) => Record<string, string>;
  onExtractPreview?: (stepId: string, vars: Record<string, string>) => void;
  saving: boolean;
  pickerServiceId: string;
  onPickerServiceId: (id: string) => void;
  onChange: (patch: Partial<IntegrationScenario>) => void;
  onSave: () => void;
}

async function waitForRunComplete(runId: string, timeoutMs = 180_000): Promise<RunSummary> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const run = await api.getRun(runId);
    if (!isRunActive(run.status)) return run;
    await new Promise((resolve) => setTimeout(resolve, 800));
  }
  throw new Error("زمان اجرای Token به پایان رسید");
}

function producedExtractNames(step: ScenarioStep): string[] {
  return (step.extract ?? []).map((e) => e.name.trim()).filter(Boolean);
}

function referencedVars(step: ScenarioStep, ep: EndpointInfo | null | undefined): string[] {
  const config = step.api_config ?? (ep ? buildDefaultApiConfig(ep) : null);
  if (!config) return [];
  const blob = [
    config.path,
    config.body_json,
    ...Object.values(config.query_params ?? {}),
    ...Object.values(config.headers ?? {}),
  ].join("\n");
  const found = new Set<string>();
  for (const match of blob.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) {
    found.add(match[1]);
  }
  return [...found];
}

export default function ScenarioWorkspace({
  mode,
  scenario,
  services,
  userId,
  setups = [],
  tokens = [],
  globalRules = [],
  contextVarsForStep,
  onExtractPreview,
  saving,
  pickerServiceId,
  onPickerServiceId,
  onChange,
  onSave,
}: Props) {
  const [activeStepId, setActiveStepId] = useState<string | null>(null);
  const [workloadHelpOpen, setWorkloadHelpOpen] = useState(false);
  const workloadHelpRef = useRef<HTMLDivElement | null>(null);
  const [authTokenValue, setAuthTokenValue] = useState("");
  const [tokenLoading, setTokenLoading] = useState(false);
  const [tokenMessage, setTokenMessage] = useState("");
  const tokenRequestRef = useRef(0);

  const resolveScenarioToken = async (tokenId: string) => {
    const requestId = ++tokenRequestRef.current;
    if (!tokenId) {
      setAuthTokenValue("");
      setTokenMessage("");
      setTokenLoading(false);
      return;
    }
    setAuthTokenValue("");
    setTokenMessage("");
    setTokenLoading(true);
    try {
      const res = await api.runToken(tokenId);
      const runId = res.run_id || res.run?.run_id;
      if (!runId) throw new Error("اجرای Token شناسه run برنگرداند");
      const finished =
        res.run && !isRunActive(res.run.status)
          ? res.run
          : await waitForRunComplete(runId);
      if (requestId !== tokenRequestRef.current) return;
      if (finished.status === "failed" || finished.status === "cancelled") {
        throw new Error(`اجرای Token ناموفق بود: ${finished.status}`);
      }
      const value = extractTokenValueFromRun(finished);
      if (!value) {
        throw new Error(`متغیر «${TOKEN_VAR_NAME}» از Token استخراج نشد`);
      }
      setAuthTokenValue(value);
      setTokenMessage("Token آماده است و در تست stepها ارسال می‌شود");
    } catch (e) {
      if (requestId !== tokenRequestRef.current) return;
      setAuthTokenValue("");
      setTokenMessage(String(e));
    } finally {
      if (requestId === tokenRequestRef.current) setTokenLoading(false);
    }
  };

  useEffect(() => {
    if (mode !== "api_probe") {
      setAuthTokenValue("");
      setTokenMessage("");
      setTokenLoading(false);
      return;
    }
    void resolveScenarioToken(String(scenario.token_id || "").trim());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only re-run when selected token changes
  }, [mode, scenario.token_id]);

  useEffect(() => {
    if (!workloadHelpOpen) return;
    const onPointer = (e: MouseEvent) => {
      if (workloadHelpRef.current && !workloadHelpRef.current.contains(e.target as Node)) {
        setWorkloadHelpOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setWorkloadHelpOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [workloadHelpOpen]);

  const orderedSteps = useMemo(
    () => [...scenario.steps].sort((a, b) => a.order - b.order),
    [scenario.steps],
  );
  const pickerService = services.find((s) => s.id === pickerServiceId) ?? services[0] ?? null;
  const isK6 = mode === "k6";

  const availableBefore = (index: number) => {
    const names = new Set<string>();
    for (let i = 0; i < index; i++) {
      for (const name of producedExtractNames(orderedSteps[i])) names.add(name);
    }
    return names;
  };

  const updateStep = (stepId: string, patch: Partial<ScenarioStep>) => {
    onChange({
      steps: scenario.steps.map((s) => (s.id === stepId ? { ...s, ...patch } : s)),
    });
  };

  const addStep = (svc: ServiceInfo, ep: EndpointInfo) => {
    const step = createStepFromEndpoint(svc, ep, orderedSteps.length + 1, userId);
    onChange({ steps: normalizeStepOrders([...orderedSteps, step]) });
    setActiveStepId(step.id);
  };

  const removeStep = (stepId: string) => {
    onChange({
      steps: normalizeStepOrders(orderedSteps.filter((s) => s.id !== stepId)),
    });
    if (activeStepId === stepId) setActiveStepId(null);
  };

  const toggleStep = (stepId: string) => {
    setActiveStepId((prev) => (prev === stepId ? null : stepId));
  };

  return (
    <div className="mt-4 space-y-4 border-t border-[color:var(--surface-border)] pt-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <label className="label">عنوان سناریو</label>
          <input
            className="input"
            value={scenario.label}
            onChange={(e) => onChange({ label: e.target.value })}
          />
        </div>
        {isK6 ? (
          <div>
            <div className="mb-2 flex items-center gap-2">
              <label className="label mb-0">مدل بار k6</label>
              <div className="relative" ref={workloadHelpRef}>
                <button
                  type="button"
                  className={`inline-flex h-6 w-6 items-center justify-center rounded-full border transition ${
                    workloadHelpOpen
                      ? "border-violet-500/60 bg-violet-500/15 text-violet-700 dark:text-violet-200"
                      : "border-slate-300 text-slate-600 hover:bg-slate-100 dark:border-white/20 dark:text-slate-300 dark:hover:bg-white/10"
                  }`}
                  title="راهنمای مدل بار"
                  aria-label="راهنمای مدل بار"
                  aria-expanded={workloadHelpOpen}
                  aria-haspopup="dialog"
                  onClick={() => setWorkloadHelpOpen((open) => !open)}
                >
                  <IconHelp className="h-3.5 w-3.5" />
                </button>
                {workloadHelpOpen ? (
                  <div
                    role="dialog"
                    aria-label="راهنمای مدل بار k6"
                    className="absolute left-0 top-[calc(100%+0.5rem)] z-30 w-[min(22rem,calc(100vw-2rem))] rounded-xl border border-[color:var(--surface-border)] bg-[color:var(--surface)] p-3 shadow-xl shadow-slate-900/15 dark:shadow-black/40 sm:left-auto sm:right-0"
                  >
                    <div className="mb-2 flex items-start justify-between gap-2">
                      <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                        تفاوت مدل‌های بار
                      </p>
                      <button
                        type="button"
                        className="rounded-md p-0.5 text-slate-400 transition hover:bg-black/5 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
                        aria-label="بستن"
                        onClick={() => setWorkloadHelpOpen(false)}
                      >
                        <IconX className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="space-y-2.5 text-[12px] leading-6 text-slate-600 dark:text-slate-300">
                      <div className="rounded-lg border border-violet-500/20 bg-violet-500/5 px-3 py-2">
                        <p className="font-medium text-slate-800 dark:text-violet-100">
                          مدل بار بسته
                          <span className="mr-1.5 text-[10px] font-normal text-[color:var(--muted)]" dir="ltr">
                            Closed
                          </span>
                        </p>
                        <p className="mt-1">
                          تعداد ثابتی کاربر مجازی همزمان نگه می‌دارد؛ بعد از پایان هر دور، دور بعدی
                          شروع می‌شود. مناسب سنجش ظرفیت پایدار APIها.
                        </p>
                      </div>
                      <div className="rounded-lg border border-cyan-500/20 bg-cyan-500/5 px-3 py-2">
                        <p className="font-medium text-slate-800 dark:text-cyan-100">
                          تست بار گردش‌کار
                          <span className="mr-1.5 text-[10px] font-normal text-[color:var(--muted)]" dir="ltr">
                            Workflow
                          </span>
                        </p>
                        <p className="mt-1">
                          هر کاربر مجازی چند API را پشت‌سرهم طی می‌کند و متغیرها بین مرحله‌ها منتقل
                          می‌شوند؛ شبیه‌سازی مسیر واقعی کاربر.
                        </p>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              <label
                className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2.5 text-sm transition ${
                  (scenario.k6_workload_model ?? "closed") === "closed"
                    ? "border-violet-500/50 bg-violet-500/10 text-slate-900 dark:text-violet-100"
                    : "border-[color:var(--surface-border)] bg-[color:var(--surface)] text-slate-700 dark:text-slate-300"
                }`}
              >
                <input
                  type="radio"
                  name={`k6-workload-${scenario.id}`}
                  className="h-4 w-4"
                  checked={(scenario.k6_workload_model ?? "closed") === "closed"}
                  onChange={() => onChange({ k6_workload_model: "closed" })}
                />
                <span>
                  <span className="font-medium">مدل بار بسته</span>
                  <span className="mt-0.5 block text-[11px] text-[color:var(--muted)]" dir="ltr">
                    Closed Workload Model
                  </span>
                </span>
              </label>
              <label
                className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2.5 text-sm transition ${
                  scenario.k6_workload_model === "workflow"
                    ? "border-cyan-500/50 bg-cyan-500/10 text-slate-900 dark:text-cyan-100"
                    : "border-[color:var(--surface-border)] bg-[color:var(--surface)] text-slate-700 dark:text-slate-300"
                }`}
              >
                <input
                  type="radio"
                  name={`k6-workload-${scenario.id}`}
                  className="h-4 w-4"
                  checked={scenario.k6_workload_model === "workflow"}
                  onChange={() => onChange({ k6_workload_model: "workflow" })}
                />
                <span>
                  <span className="font-medium">تست بار گردش‌کار</span>
                  <span className="mt-0.5 block text-[11px] text-[color:var(--muted)]" dir="ltr">
                    Workflow Load Test
                  </span>
                </span>
              </label>
            </div>
          </div>
        ) : (
          <div />
        )}
      </div>

      <div>
        <label className="label">توضیحات</label>
        <textarea
          className="input min-h-[64px] text-sm"
          value={scenario.description ?? ""}
          placeholder={isK6 ? "هدف این سناریوی فشار چیست؟" : "هدف این سناریو چیست؟"}
          onChange={(e) => onChange({ description: e.target.value })}
        />
      </div>

      <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 p-4">
        <h3 className="text-sm font-semibold text-[color:var(--app-fg)]">Setup (قبل از اجرا)</h3>
        <p className="mt-1 text-[11px] text-[color:var(--muted)]">
          مشترک برای سناریو API و k6 — متغیرهای استخراج‌شده مثل{" "}
          <code dir="ltr">{`{{var}}`}</code> در stepها قابل استفاده‌اند.
        </p>
        <div className="mt-3 max-w-md">
          <select
            className="input text-sm"
            value={scenario.setup_id ?? ""}
            onChange={(e) => onChange({ setup_id: e.target.value || null })}
          >
            <option value="">— بدون Setup —</option>
            {(setups ?? []).map((setup) => (
              <option key={setup.id} value={setup.id}>
                {setup.label || setup.id}
              </option>
            ))}
          </select>
          {(setups ?? []).length === 0 && (
            <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">
              هنوز Setupی ساخته نشده — از منوی Setup و Token بسازید.
            </p>
          )}
        </div>
      </div>

      <div className="rounded-xl border border-violet-500/25 bg-violet-500/5 p-4">
        <h3 className="text-sm font-semibold text-[color:var(--app-fg)]">Token (هدر Authorization)</h3>
        <p className="mt-1 text-[11px] text-[color:var(--muted)]">
          قبل از اجرای سناریو، Token اجرا می‌شود و مقدار{" "}
          <code dir="ltr">token</code> در هدر همه درخواست‌های API قرار می‌گیرد.
        </p>
        <div className="mt-3 max-w-md">
          <select
            className="input text-sm"
            value={scenario.token_id ?? ""}
            disabled={tokenLoading}
            onChange={(e) => onChange({ token_id: e.target.value || null })}
          >
            <option value="">— بدون Token —</option>
            {(tokens ?? []).map((token) => (
              <option key={token.id} value={token.id}>
                {token.label || token.id}
              </option>
            ))}
          </select>
          {scenario.token_id ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn-secondary text-xs"
                disabled={tokenLoading}
                onClick={() => void resolveScenarioToken(String(scenario.token_id || "").trim())}
              >
                {tokenLoading ? "در حال اجرای Token..." : "اجرای مجدد Token"}
              </button>
              {authTokenValue ? (
                <span className="text-[11px] text-emerald-700 dark:text-emerald-300">
                  آماده برای تست stepها
                </span>
              ) : null}
            </div>
          ) : null}
          {tokenLoading ? (
            <p className="mt-1 text-[11px] text-violet-700 dark:text-violet-300">
              در حال اجرای Token و استخراج مقدار...
            </p>
          ) : null}
          {tokenMessage ? (
            <p
              className={`mt-1 text-[11px] ${
                authTokenValue
                  ? "text-emerald-700 dark:text-emerald-300"
                  : "text-rose-700 dark:text-rose-300"
              }`}
            >
              {tokenMessage}
            </p>
          ) : null}
        </div>
      </div>

      {isK6 ? (
        <div className="rounded-xl border border-violet-500/25 bg-violet-500/5 p-4">
          <h3 className="text-sm font-semibold text-[color:var(--app-fg)]">تنظیمات بار</h3>
          <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <div>
              <label className="label">نحوه اجرای k6</label>
              <select
                className="input"
                value={scenario.k6_run_mode ?? "docker"}
                onChange={(e) =>
                  onChange({ k6_run_mode: e.target.value as "docker" | "host" })
                }
              >
                <option value="docker">Docker</option>
                <option value="host">مستقیم روی Host</option>
              </select>
            </div>
            <div>
              <label className="label">K6_DURATION</label>
              <input
                className="input"
                dir="ltr"
                value={scenario.k6_duration ?? "30s"}
                onChange={(e) => onChange({ k6_duration: e.target.value })}
              />
            </div>
            <div>
              <label className="label">VUs</label>
              <input
                type="number"
                min={1}
                className="input"
                dir="ltr"
                value={scenario.k6_vus ?? 10}
                onChange={(e) => onChange({ k6_vus: Number(e.target.value) || 10 })}
              />
            </div>
            <div>
              <label className="label">حداکثر زمان پاسخ پیش‌فرض (ms)</label>
              <input
                type="number"
                min={1}
                className="input"
                dir="ltr"
                value={scenario.k6_max_elapsed_ms ?? 3000}
                onChange={(e) =>
                  onChange({ k6_max_elapsed_ms: Math.max(1, Number(e.target.value) || 3000) })
                }
              />
            </div>
            <div className="flex items-end pb-1">
              <label className="flex cursor-pointer items-center gap-2 text-sm text-[color:var(--app-fg)]">
                <input
                  type="checkbox"
                  className="h-4 w-4 rounded"
                  checked={scenario.stop_on_failure}
                  onChange={(e) => onChange({ stop_on_failure: e.target.checked })}
                />
                توقف در اولین خطا
              </label>
            </div>
          </div>
          <p className="mt-2 text-[11px] text-[color:var(--muted)]">
            اگر برای یک API در قانون خودش مقدار <code dir="ltr">max_elapsed_ms</code> تعریف شده باشد،
            همان اولویت دارد؛ در غیر این صورت از این مقدار پیش‌فرض سناریو استفاده می‌شود.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-sm text-[color:var(--app-fg)]">
              <span>Retry</span>
              <input
                type="number"
                min={0}
                max={50}
                className="input w-20 text-center text-sm"
                placeholder="—"
                value={scenario.retry_max_attempts ?? ""}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  onChange({
                    retry_max_attempts:
                      raw === "" ? null : Math.min(50, Math.max(1, Number(raw) || 0)) || null,
                  });
                }}
              />
            </label>
            {scenario.retry_max_attempts != null && scenario.retry_max_attempts > 0 && (
              <label className="flex items-center gap-2 text-sm text-[color:var(--app-fg)]">
                <span>فاصله (ms)</span>
                <input
                  type="number"
                  min={0}
                  max={300000}
                  className="input w-24 text-center text-sm"
                  value={scenario.retry_interval_ms ?? 1000}
                  onChange={(e) =>
                    onChange({
                      retry_interval_ms: Math.max(
                        0,
                        Math.min(300_000, Number(e.target.value) || 0),
                      ),
                    })
                  }
                />
              </label>
            )}
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-cyan-500/20 bg-cyan-500/5 p-4">
          <h3 className="text-sm font-semibold text-[color:var(--app-fg)]">اجرا</h3>
          <div className="mt-3 flex flex-wrap items-end gap-4">
            {!isK6 && (
              <label className="flex cursor-pointer items-center gap-2 pb-2 text-sm text-[color:var(--app-fg)]">
                <input
                  type="checkbox"
                  className="h-4 w-4 rounded"
                  checked={scenario.parallel !== false}
                  onChange={(e) => onChange({ parallel: e.target.checked })}
                />
                اجرای موازی APIها (بعد از Setup)
              </label>
            )}
            <label className="flex cursor-pointer items-center gap-2 pb-2 text-sm text-[color:var(--app-fg)]">
              <input
                type="checkbox"
                className="h-4 w-4 rounded"
                checked={scenario.stop_on_failure}
                onChange={(e) => onChange({ stop_on_failure: e.target.checked })}
              />
              توقف در اولین خطا
            </label>
            <label className="flex items-center gap-2 pb-2 text-sm text-[color:var(--app-fg)]">
              <span>Retry</span>
              <input
                type="number"
                min={0}
                max={50}
                className="input w-20 text-center text-sm"
                placeholder="—"
                value={scenario.retry_max_attempts ?? ""}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  onChange({
                    retry_max_attempts:
                      raw === "" ? null : Math.min(50, Math.max(1, Number(raw) || 0)) || null,
                  });
                }}
              />
            </label>
            {scenario.retry_max_attempts != null && scenario.retry_max_attempts > 0 && (
              <label className="flex items-center gap-2 pb-2 text-sm text-[color:var(--app-fg)]">
                <span>فاصله (ms)</span>
                <input
                  type="number"
                  min={0}
                  max={300000}
                  className="input w-24 text-center text-sm"
                  value={scenario.retry_interval_ms ?? 1000}
                  onChange={(e) =>
                    onChange({
                      retry_interval_ms: Math.max(
                        0,
                        Math.min(300_000, Number(e.target.value) || 0),
                      ),
                    })
                  }
                />
              </label>
            )}
          </div>
        </div>
      )}

      <div className="grid gap-4 xl:grid-cols-[minmax(240px,0.9fr)_minmax(320px,1.1fr)]">
        <div className="rounded-xl border border-[color:var(--surface-border)] bg-[color:var(--surface)] p-3 shadow-sm">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[color:var(--app-fg)]">APIها</h3>
            <span className="text-[11px] text-[color:var(--muted)]">افزودن به سناریو</span>
          </div>
          {services.length > 0 ? (
            <select
              className="input mb-3 text-sm"
              value={pickerService?.id ?? ""}
              onChange={(e) => onPickerServiceId(e.target.value)}
            >
              {services.map((svc) => (
                <option key={svc.id} value={svc.id}>
                  {svc.name}
                </option>
              ))}
            </select>
          ) : null}
          <div className="max-h-[28rem] overflow-y-auto rounded-lg border border-[color:var(--surface-border)]">
            {!pickerService || pickerService.endpoints.length === 0 ? (
              <p className="p-4 text-sm text-[color:var(--muted)]">ابتدا Swagger را sync کنید</p>
            ) : (
              pickerService.endpoints.map((ep) => {
                const key = endpointKey(pickerService.id, ep.method, ep.path);
                const addedCount = orderedSteps.filter(
                  (s) =>
                    s.service_id === pickerService.id &&
                    s.path === ep.path &&
                    s.method === ep.method,
                ).length;
                return (
                  <div
                    key={key}
                    className="flex items-center gap-2 border-b border-[color:var(--surface-border)] px-2 py-2 text-xs last:border-0 hover:bg-[color:var(--surface-hover)]"
                  >
                    <span className={`badge ${methodClass(ep.method)}`}>{ep.method}</span>
                    <code className="min-w-0 flex-1 break-all text-cyan-700 dark:text-cyan-200">
                      {ep.path}
                    </code>
                    {addedCount > 0 && (
                      <span className="badge bg-shahab-500/15 text-shahab-800 dark:text-shahab-100">
                        ×{addedCount}
                      </span>
                    )}
                    <button
                      type="button"
                      className="btn-secondary shrink-0 px-2 py-1 text-[11px]"
                      onClick={() => addStep(pickerService, ep)}
                    >
                      <span className="inline-flex items-center gap-1">
                        <IconPlus className="h-3.5 w-3.5" />
                        افزودن
                      </span>
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="rounded-xl border border-[color:var(--surface-border)] bg-[color:var(--surface)] p-3 shadow-sm">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[color:var(--app-fg)]">APIهای سناریو</h3>
            <span className="text-[11px] text-[color:var(--muted)]">{orderedSteps.length} step</span>
          </div>
          {orderedSteps.length === 0 ? (
            <p className="rounded-lg border border-dashed border-[color:var(--surface-border)] p-6 text-center text-sm text-[color:var(--muted)]">
              از ستون مقابل API اضافه کنید
            </p>
          ) : (
            <ol className="space-y-2">
              {orderedSteps.map((step, index) => {
                const ep = findEndpoint(services, step.service_id, step.path, step.method);
                const displayConfig =
                  step.api_config ?? (ep ? buildDefaultApiConfig(ep) : null);
                const swaggerDefault = ep ? buildDefaultApiConfig(ep) : null;
                const isCustom =
                  displayConfig &&
                  swaggerDefault &&
                  !configsEqual(displayConfig, swaggerDefault);
                const produced = producedExtractNames(step);
                const needed = referencedVars(step, ep);
                const available = availableBefore(index);
                const missing = needed.filter((n) => !available.has(n));
                const stepErrors =
                  ep && displayConfig
                    ? validateScenario({ ...scenario, steps: [step] }, services)
                    : [];
                const selected = activeStepId === step.id;
                const hasRule = Boolean(step.api_rule?.enabled);
                const hasK6Extra =
                  Boolean(step.k6_rule?.enabled) ||
                  step.vus != null ||
                  Boolean(step.duration?.trim());

                return (
                  <li key={step.id}>
                    <button
                      type="button"
                      className={`w-full rounded-xl border px-3 py-2.5 text-start transition ${
                        selected
                          ? "border-cyan-500/40 bg-cyan-500/10"
                          : "border-[color:var(--surface-border)] bg-[color:var(--input-bg)]/40 hover:bg-[color:var(--surface-hover)]"
                      }`}
                      onClick={() => toggleStep(step.id)}
                    >
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="badge bg-shahab-500/15 text-shahab-800 dark:text-shahab-100">
                          {index + 1}
                        </span>
                        <span className={`badge ${methodClass(step.method)}`}>{step.method}</span>
                        <code className="break-all text-cyan-700 dark:text-cyan-200" dir="ltr">
                          {displayConfig?.path ?? step.path}
                        </code>
                        {isCustom && (
                          <span className="badge bg-amber-500/15 text-amber-800 dark:text-amber-200">
                            سفارشی
                          </span>
                        )}
                        {hasRule && step.api_rule?.label && (
                          <span className="badge bg-violet-500/15 text-violet-800 dark:text-violet-200">
                            {step.api_rule.label}
                          </span>
                        )}
                        {isK6 && hasK6Extra && (
                          <span className="badge bg-fuchsia-500/15 text-fuchsia-800 dark:text-fuchsia-200">
                            تنظیمات k6
                          </span>
                        )}
                        {stepErrors.length > 0 && (
                          <span className="badge bg-rose-500/15 text-rose-700 dark:text-rose-200">
                            ناقص
                          </span>
                        )}
                        {selected && (
                          <span className="badge bg-sky-500/15 text-sky-800 dark:text-sky-100">
                            باز
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-[11px] text-[color:var(--muted)]">
                        {step.label?.trim() || stepDisplayLabel(step, ep)}
                      </p>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {produced.map((name) => (
                          <span
                            key={`p-${name}`}
                            className="badge bg-emerald-500/15 text-emerald-800 dark:text-emerald-100"
                            dir="ltr"
                          >
                            متغیر: {name}
                          </span>
                        ))}
                        {needed.map((name) => (
                          <span
                            key={`n-${name}`}
                            className={`badge ${
                              missing.includes(name)
                                ? "bg-amber-500/15 text-amber-800 dark:text-amber-100"
                                : "bg-sky-500/15 text-sky-800 dark:text-sky-100"
                            }`}
                            dir="ltr"
                          >
                            نیازمند: {name}
                          </span>
                        ))}
                      </div>
                    </button>
                    <div className="mt-1 flex justify-end gap-1">
                      <button
                        type="button"
                        className="btn-secondary px-2 py-1 text-[11px]"
                        disabled={index === 0}
                        onClick={() => onChange({ steps: moveStep(orderedSteps, index, -1) })}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="btn-secondary px-2 py-1 text-[11px]"
                        disabled={index === orderedSteps.length - 1}
                        onClick={() => onChange({ steps: moveStep(orderedSteps, index, 1) })}
                      >
                        ↓
                      </button>
                      <IconActionButton
                        title="حذف step"
                        variant="danger"
                        onClick={() => removeStep(step.id)}
                      >
                        <IconTrash className="h-3.5 w-3.5" />
                      </IconActionButton>
                    </div>

                    {selected ? (
                      <ScenarioStepInlineEditor
                        mode={mode}
                        step={step}
                        services={services}
                        globalRules={globalRules}
                        contextVars={contextVarsForStep?.(index, orderedSteps) ?? {}}
                        authToken={authTokenValue}
                        authTokenPending={Boolean(scenario.token_id) && tokenLoading}
                        showAdvanced={isK6}
                        onClose={() => setActiveStepId(null)}
                        onChange={(patch) => updateStep(step.id, patch)}
                        onExtractPreview={(vars) => onExtractPreview?.(step.id, vars)}
                      />
                    ) : null}
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </div>

      <div className="sticky bottom-0 -mx-1 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[color:var(--surface-border)] bg-[color:var(--surface)] px-4 py-3 shadow-sm backdrop-blur-md">
        <p className="text-xs text-[color:var(--muted)]">
          برای پیکربندی هر API روی کارت step کلیک کنید — جزئیات زیر همان کارت باز می‌شود.
        </p>
        <button
          type="button"
          className="inline-flex min-w-[8rem] items-center justify-center rounded-xl bg-slate-800 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-700 disabled:opacity-50 dark:bg-gradient-to-l dark:from-slate-100 dark:to-cyan-100 dark:text-slate-900 dark:hover:brightness-105"
          disabled={saving}
          onClick={(e) => {
            e.preventDefault();
            onSave();
          }}
        >
          {saving ? "در حال ذخیره..." : "ذخیره سناریو"}
        </button>
      </div>
    </div>
  );
}
