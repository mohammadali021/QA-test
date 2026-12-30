import { useEffect, useRef, useState } from "react";
import type { EndpointInfo, ProbeResult, RunChildResult, RunSummary, ServiceInfo } from "../types";
import type { EndpointApiConfig, EndpointK6Params, SelectedEndpointRun } from "../lib/endpointKey";
import { endpointKey } from "../lib/endpointKey";
import { buildDefaultApiConfig, configsEqual, toRunApiConfig } from "../lib/apiConfig";
import {
  loadApiConfigMap,
  sanitizeApiConfigMap,
  saveApiConfigMap,
} from "../lib/endpointStorage";
import { methodClass } from "../lib/format";
import {
  contractStatusColor,
  contractStatusLabel,
  extractSchemathesisFailureExcerpt,
  formatDuration,
  formatSchemathesisLog,
} from "../lib/format";
import { api, isRunActive } from "../api";
import {
  extractTokenValueFromRun,
  normalizeTokenFromApi,
  TOKEN_VAR_NAME,
  withAuthTokenHeader,
  type IntegrationToken,
} from "../lib/tokens";
import { AppDialog } from "./AppDialog";
import ApiConfigEditor from "./ApiConfigEditor";
import EndpointSwaggerParams from "./EndpointSwaggerParams";
import { formatProbeBodyPreview } from "../lib/formatProbeBody";
import { ProbeHeadersBlock } from "./ProbeHeadersBlock";
import { IconKey } from "./NavIcons";

interface Props {
  userId: number;
  services: ServiceInfo[];
  loading: boolean;
  syncing: boolean;
  defaultK6: EndpointK6Params;
  onSync: () => void;
  onGoSettings?: () => void;
  onRunSingle: (item: SelectedEndpointRun) => void;
  onRunSelected: (items: SelectedEndpointRun[]) => void;
  onRunSelectedProbe: (items: SelectedEndpointRun[]) => void;
  onRunSelectedContract: (items: SelectedEndpointRun[]) => void;
  onRunEndpointContract: (item: SelectedEndpointRun) => void;
  onCancel: () => void;
  runningKey: string | null;
  runningBatch: boolean;
  runningProbe: boolean;
  runningContract: boolean;
  runningContractKey: string | null;
  activeRunId: string | null;
  endpointContractResults: Record<string, RunChildResult>;
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="currentColor"
      className={`h-4 w-4 shrink-0 transition-transform duration-200 ${open ? "rotate-90" : ""}`}
      aria-hidden
    >
      <path
        fillRule="evenodd"
        d="M7.21 14.77a.75.75 0 01.02-1.06L10.17 10 7.23 6.29a.75.75 0 111.04-1.08l3.5 3.25a.75.75 0 010 1.08l-3.5 3.25a.75.75 0 01-1.06-.02z"
        clipRule="evenodd"
      />
    </svg>
  );
}

function ProbeResultPanel({ result }: { result: ProbeResult }) {
  if (result.error) {
    return (
      <div className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/5 p-3 text-xs text-rose-200">
        خطا: {result.error}
      </div>
    );
  }
  const ok = result.status_code >= 200 && result.status_code < 400;
  return (
    <div className="mt-3 rounded-xl border border-cyan-500/30 bg-cyan-500/5 p-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`badge ${ok ? "bg-emerald-500/20 text-emerald-200" : "bg-rose-500/20 text-rose-200"}`}>
          {result.status_code || "—"}
        </span>
        <span className="text-slate-400">{result.elapsed_ms}ms</span>
        {result.content_type && <span className="text-slate-500">{result.content_type}</span>}
      </div>
      <p className="mt-2 break-all font-mono text-[11px] text-slate-400">{result.url}</p>
      <ProbeHeadersBlock headers={result.headers} className="mt-3" />
      {result.body_preview ? (
        <div className="mt-3">
          <p className="mb-2 text-xs font-medium text-slate-700 dark:text-slate-300">بدنه پاسخ</p>
          <pre className="max-h-[28rem] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-slate-200 bg-black/30 p-3 text-[11px] leading-5 text-slate-300 dark:border-white/10" dir="ltr">
            {formatProbeBodyPreview(result.body_preview)}
            {result.body_truncated ? "\n\n… (پاسخ خیلی بزرگ بود — بخشی نمایش داده شد)" : ""}
          </pre>
        </div>
      ) : null}
    </div>
  );
}

function EndpointContractPanel({ child }: { child: RunChildResult }) {
  const label = contractStatusLabel(child);
  const hasFindings = child.findings.length > 0;
  const failureExcerpt = !hasFindings ? extractSchemathesisFailureExcerpt(child.log) : "";
  const showLog = Boolean(child.log);

  return (
    <div className="mt-3 rounded-xl border border-violet-500/30 bg-violet-500/5 p-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`badge ${contractStatusColor(child)}`}>{label}</span>
        <span className="badge bg-emerald-500/20 text-emerald-200">{child.contract_passed} pass</span>
        <span className={`badge ${hasFindings ? "bg-amber-500/20 text-amber-200" : "bg-slate-500/20 text-slate-300"}`}>
          {child.contract_failed} fail
        </span>
        {child.elapsed_seconds != null && (
          <span className="text-slate-400">{formatDuration(child.elapsed_seconds)}</span>
        )}
      </div>

      {hasFindings && (
        <ul className="mt-3 space-y-2 text-slate-300">
          {child.findings.slice(0, 8).map((f, i) => (
            <li key={i} className="rounded-lg border border-rose-500/20 bg-rose-500/5 p-3">
              <div className="font-medium text-rose-200">{f.operation || f.check_name}</div>
              {f.status_code != null && (
                <div className="mt-1 text-slate-400">HTTP {f.status_code}</div>
              )}
              <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap text-[11px] text-slate-300">
                {f.message}
              </pre>
            </li>
          ))}
          {child.findings.length > 8 && (
            <li className="text-slate-500">+ {child.findings.length - 8} مورد دیگر — جزئیات در تب نتایج</li>
          )}
        </ul>
      )}

      {!hasFindings && failureExcerpt && (
        <pre className="mt-3 max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-black/30 p-3 text-[11px] leading-5 text-rose-200">
          {failureExcerpt}
        </pre>
      )}

      {!hasFindings && !failureExcerpt && child.status === "failed" && (
        <p className="mt-3 text-rose-300">
          اجرای Schemathesis ناموفق بود — لاگ کامل را در بخش زیر ببینید.
        </p>
      )}

      {showLog && (
        <details className="mt-3 text-slate-500">
          <summary className="cursor-pointer text-violet-300">لاگ کامل Schemathesis</summary>
          <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-black/30 p-3 text-[11px] leading-5 text-slate-300">
            {formatSchemathesisLog(child.log)}
          </pre>
        </details>
      )}
    </div>
  );
}

type K6DialogState =
  | { kind: "single"; service: ServiceInfo; ep: EndpointInfo; key: string }
  | { kind: "batch"; count: number };

function K6RunDialog({
  open,
  title,
  subtitle,
  params,
  onChange,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  params: EndpointK6Params;
  onChange: (p: EndpointK6Params) => void;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <AppDialog
      open={open}
      title={title}
      description={subtitle}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            انصراف
          </button>
          <button
            type="button"
            className="btn-primary min-w-[6.5rem]"
            disabled={!params.duration.trim()}
            onClick={onConfirm}
          >
            اجرای k6
          </button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label">تعداد کاربر هم‌زمان (K6_VUS)</label>
          <input
            type="number"
            min={1}
            className="input"
            value={params.vus}
            autoFocus
            onChange={(e) => {
              const n = Number(e.target.value);
              if (e.target.value === "" || !Number.isFinite(n)) return;
              onChange({ ...params, vus: Math.max(1, n) });
            }}
          />
        </div>
        <div>
          <label className="label">مدت تست (K6_DURATION)</label>
          <input
            className="input"
            value={params.duration}
            placeholder="30s"
            onChange={(e) => onChange({ ...params, duration: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter" && params.duration.trim()) onConfirm();
            }}
          />
        </div>
      </div>
    </AppDialog>
  );
}

function effectiveApiConfig(
  ep: EndpointInfo,
  savedConfigMap: Record<string, EndpointApiConfig>,
  key: string,
): EndpointApiConfig {
  const swaggerDefault = buildDefaultApiConfig(ep);
  const saved = savedConfigMap[key];
  if (saved && !configsEqual(saved, swaggerDefault)) {
    return saved;
  }
  return swaggerDefault;
}

function buildRunItem(
  svc: ServiceInfo,
  ep: EndpointInfo,
  key: string,
  params: EndpointK6Params,
  savedConfigMap: Record<string, EndpointApiConfig>,
): SelectedEndpointRun {
  return {
    service_id: svc.id,
    path: ep.path,
    method: ep.method,
    vus: params.vus,
    duration: params.duration,
    api_config: effectiveApiConfig(ep, savedConfigMap, key),
  };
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

export default function SwaggerExplorer({
  userId,
  services,
  loading,
  syncing,
  defaultK6,
  onSync,
  onGoSettings,
  onRunSingle,
  onRunSelected,
  onRunSelectedProbe,
  onRunSelectedContract,
  onRunEndpointContract,
  onCancel,
  runningKey,
  runningBatch,
  runningProbe,
  runningContract,
  runningContractKey,
  activeRunId,
  endpointContractResults,
}: Props) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [savedConfigMap, setSavedConfigMap] = useState<Record<string, EndpointApiConfig>>(() =>
    loadApiConfigMap(userId),
  );
  const savedConfigMapRef = useRef(savedConfigMap);
  savedConfigMapRef.current = savedConfigMap;
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [probingKey, setProbingKey] = useState<string | null>(null);
  const [probeResults, setProbeResults] = useState<Record<string, ProbeResult>>({});
  const [activeServiceId, setActiveServiceId] = useState("");
  const [k6Dialog, setK6Dialog] = useState<K6DialogState | null>(null);
  const [k6Draft, setK6Draft] = useState<EndpointK6Params>(() => ({
    vus: defaultK6.vus,
    duration: defaultK6.duration,
  }));
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());
  const [tokens, setTokens] = useState<IntegrationToken[]>([]);
  const [selectedTokenId, setSelectedTokenId] = useState("");
  const [authTokenValue, setAuthTokenValue] = useState("");
  const [tokenLoading, setTokenLoading] = useState(false);
  const [tokenMessage, setTokenMessage] = useState("");
  const tokenRequestRef = useRef(0);
  const authTokenValueRef = useRef(authTokenValue);
  authTokenValueRef.current = authTokenValue;

  const toggleExpanded = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const expandServiceEndpoints = (keys: string[]) => {
    setExpandedKeys((prev) => new Set([...prev, ...keys]));
  };

  const collapseAllEndpoints = () => setExpandedKeys(new Set());

  useEffect(() => {
    setSavedConfigMap(loadApiConfigMap(userId));
    setProbeResults({});
    setEditingKey(null);
    setSelected(new Set());
    setK6Dialog(null);
    setExpandedKeys(new Set());
    setSelectedTokenId("");
    setAuthTokenValue("");
    setTokenMessage("");
  }, [userId]);

  useEffect(() => {
    let cancelled = false;
    api
      .listTokens()
      .then((data) => {
        if (!cancelled) setTokens(data.map(normalizeTokenFromApi));
      })
      .catch(() => {
        if (!cancelled) setTokens([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    setK6Draft({ vus: defaultK6.vus, duration: defaultK6.duration });
  }, [defaultK6.vus, defaultK6.duration]);

  useEffect(() => {
    if (services.length === 0) {
      setActiveServiceId("");
      return;
    }
    setActiveServiceId((prev) =>
      services.some((s) => s.id === prev) ? prev : services[0].id,
    );
  }, [services]);

  useEffect(() => {
    if (services.length === 0) return;
    setSavedConfigMap((prev) => {
      const next = sanitizeApiConfigMap(prev, services);
      if (next !== prev) saveApiConfigMap(userId, next);
      return next;
    });
  }, [services, userId]);

  const total = services.reduce((n, s) => n + s.endpoint_count, 0);
  const allKeys: string[] = [];
  for (const svc of services) {
    for (const ep of svc.endpoints) {
      allKeys.push(endpointKey(svc.id, ep.method, ep.path));
    }
  }

  const defaultParams: EndpointK6Params = {
    vus: defaultK6.vus,
    duration: defaultK6.duration,
  };

  const openK6Dialog = (state: K6DialogState) => {
    setK6Draft((prev) => ({
      vus: prev.vus || defaultK6.vus,
      duration: prev.duration || defaultK6.duration,
    }));
    setK6Dialog(state);
  };

  const toggle = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectAll = () => setSelected(new Set(allKeys));
  const clearSelection = () => setSelected(new Set());

  const persistConfig = (key: string, ep: EndpointInfo, config: EndpointApiConfig) => {
    const swaggerDefault = buildDefaultApiConfig(ep);
    const next = { ...savedConfigMapRef.current };
    if (configsEqual(config, swaggerDefault)) {
      delete next[key];
    } else {
      next[key] = config;
    }
    savedConfigMapRef.current = next;
    setSavedConfigMap(next);
    saveApiConfigMap(userId, next);
  };

  const handleConfigChange = (key: string, ep: EndpointInfo, config: EndpointApiConfig) => {
    persistConfig(key, ep, config);
  };

  const handleSaveConfig = (key: string, ep: EndpointInfo, config: EndpointApiConfig) => {
    persistConfig(key, ep, config);
    setEditingKey(null);
  };

  const toggleService = (service: ServiceInfo) => {
    const keys = service.endpoints.map((ep) => endpointKey(service.id, ep.method, ep.path));
    const allOn = keys.length > 0 && keys.every((k) => selected.has(k));
    setSelected((prev) => {
      const next = new Set(prev);
      if (allOn) {
        keys.forEach((k) => next.delete(k));
      } else {
        keys.forEach((k) => next.add(k));
      }
      return next;
    });
  };

  const buildSelectedRuns = (params: EndpointK6Params = defaultParams): SelectedEndpointRun[] => {
    const items: SelectedEndpointRun[] = [];
    for (const svc of services) {
      for (const ep of svc.endpoints) {
        const key = endpointKey(svc.id, ep.method, ep.path);
        if (!selected.has(key)) continue;
        items.push(buildRunItem(svc, ep, key, params, savedConfigMap));
      }
    }
    return items;
  };

  const handleK6Confirm = () => {
    if (!k6Dialog) return;
    if (k6Dialog.kind === "single") {
      onRunSingle(
        buildRunItem(k6Dialog.service, k6Dialog.ep, k6Dialog.key, k6Draft, savedConfigMap),
      );
    } else {
      onRunSelected(buildSelectedRuns(k6Draft));
    }
    setK6Dialog(null);
  };

  const isBusy =
    !!runningKey ||
    runningBatch ||
    runningProbe ||
    runningContract ||
    !!runningContractKey ||
    !!probingKey ||
    tokenLoading;

  const resolveBrowseToken = async (tokenId: string) => {
    const requestId = ++tokenRequestRef.current;
    if (!tokenId) {
      setSelectedTokenId("");
      setAuthTokenValue("");
      setTokenMessage("");
      setTokenLoading(false);
      return;
    }
    setSelectedTokenId(tokenId);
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
      setTokenMessage("Token آماده است و در درخواست‌های API ارسال می‌شود");
    } catch (e) {
      if (requestId !== tokenRequestRef.current) return;
      setAuthTokenValue("");
      setTokenMessage(String(e));
    } finally {
      if (requestId === tokenRequestRef.current) setTokenLoading(false);
    }
  };

  const activeService = services.find((s) => s.id === activeServiceId) ?? services[0] ?? null;
  const activeServiceKeys =
    activeService?.endpoints.map((ep) => endpointKey(activeService.id, ep.method, ep.path)) ?? [];
  const activeServiceSelectedCount = activeServiceKeys.filter((k) => selected.has(k)).length;
  const allActiveServiceSelected =
    activeServiceKeys.length > 0 && activeServiceSelectedCount === activeServiceKeys.length;
  const someActiveServiceSelected =
    activeServiceSelectedCount > 0 && activeServiceSelectedCount < activeServiceKeys.length;

  const handleProbe = async (svc: ServiceInfo, ep: EndpointInfo, key: string) => {
    const config = effectiveApiConfig(ep, savedConfigMapRef.current, key);
    const configWithAuth = withAuthTokenHeader(config, authTokenValueRef.current) ?? config;
    setProbingKey(key);
    try {
      let apiConfigPayload;
      try {
        apiConfigPayload = toRunApiConfig(configWithAuth);
      } catch (e) {
        setProbeResults((prev) => ({
          ...prev,
          [key]: {
            url: "",
            method: ep.method,
            status_code: 0,
            elapsed_ms: 0,
            content_type: "",
            body_preview: "",
            body_truncated: false,
            headers: {},
            error: `بدنه JSON معتبر نیست: ${e}`,
          },
        }));
        return;
      }
      const result = await api.probeEndpoint({
        service_id: svc.id,
        path: ep.path,
        method: ep.method,
        refresh_session: true,
        api_config: apiConfigPayload,
      });
      setProbeResults((prev) => ({ ...prev, [key]: result }));
      setExpandedKeys((prev) => new Set(prev).add(key));
    } catch (e) {
      setProbeResults((prev) => ({
        ...prev,
        [key]: {
          url: "",
          method: ep.method,
          status_code: 0,
          elapsed_ms: 0,
          content_type: "",
          body_preview: "",
          body_truncated: false,
          headers: {},
          error: String(e),
        },
      }));
    } finally {
      setProbingKey(null);
    }
  };

  const applyAuthToRuns = (items: SelectedEndpointRun[]): SelectedEndpointRun[] => {
    const token = authTokenValueRef.current;
    if (!token.trim()) return items;
    return items.map((item) => ({
      ...item,
      api_config: withAuthTokenHeader(item.api_config, token) ?? item.api_config,
    }));
  };

  return (
    <div className="space-y-6">
      <div className="card flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-sm text-slate-400">
            {services.length > 0
              ? `${services.length} سرویس · ${total} endpoint`
              : "مشخصات OpenAPI را دریافت و endpointها را اجرا کنید"}
          </p>
        </div>
        <button className="btn-primary" onClick={onSync} disabled={syncing || isBusy}>
          {syncing ? "در حال دریافت..." : "دریافت مشخصات Swagger"}
        </button>
      </div>

      {services.length > 0 && (
        <div className="card flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <button className="btn-secondary text-sm" onClick={selectAll} disabled={isBusy}>
              انتخاب همه
            </button>
            <button className="btn-secondary text-sm" onClick={clearSelection} disabled={isBusy}>
              پاک کردن انتخاب
            </button>
            <span className="text-sm text-slate-400">
              {selected.size} مورد از {total} انتخاب شده
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {(runningBatch || runningProbe || runningContract) && activeRunId ? (
              <button className="btn-accent-rose" onClick={onCancel}>
                لغو اجرا
              </button>
            ) : (
              <>
                <button
                  className="btn-accent-cyan"
                  disabled={isBusy || selected.size === 0 || (Boolean(selectedTokenId) && !authTokenValue)}
                  onClick={() => onRunSelectedProbe(applyAuthToRuns(buildSelectedRuns()))}
                >
                  {runningProbe
                    ? "تست API در حال اجرا..."
                    : `اجرای APIهای انتخاب‌شده (${selected.size})`}
                </button>
                <button
                  className="btn-primary"
                  disabled={isBusy || selected.size === 0}
                  onClick={() => openK6Dialog({ kind: "batch", count: selected.size })}
                >
                  {runningBatch
                    ? "k6 در حال اجرا..."
                    : `اجرای k6 APIهای انتخاب‌شده (${selected.size})`}
                </button>
                <button
                  className="btn-accent-violet"
                  disabled={isBusy || selected.size === 0}
                  onClick={() => onRunSelectedContract(buildSelectedRuns())}
                >
                  {runningContract
                    ? "Schemathesis در حال اجرا..."
                    : `Schemathesis — انتخاب‌شده (${selected.size})`}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {services.length > 0 && (
        <div className="card space-y-3 border border-violet-500/25 bg-violet-500/5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-2 text-sm font-semibold text-[color:var(--app-fg)]">
                <IconKey className="h-4 w-4 text-violet-400" />
                Token برای مرور API
              </h3>
              <p className="mt-1 text-[11px] text-[color:var(--muted)]">
                با انتخاب Token یک‌بار اجرا می‌شود و مقدار{" "}
                <code dir="ltr">{TOKEN_VAR_NAME}</code> در هدر{" "}
                <code dir="ltr">Authorization</code> درخواست‌های API این صفحه قرار می‌گیرد.
              </p>
            </div>
            {selectedTokenId ? (
              <button
                type="button"
                className="btn-secondary text-xs"
                disabled={isBusy}
                onClick={() => void resolveBrowseToken(selectedTokenId)}
              >
                {tokenLoading ? "در حال اجرا..." : "اجرای مجدد Token"}
              </button>
            ) : null}
          </div>
          <div className="max-w-md">
            <select
              className="input text-sm"
              value={selectedTokenId}
              disabled={tokenLoading || !!probingKey || runningProbe}
              onChange={(e) => void resolveBrowseToken(e.target.value)}
            >
              <option value="">— بدون Token —</option>
              {tokens.map((token) => (
                <option key={token.id} value={token.id}>
                  {token.label || token.id}
                </option>
              ))}
            </select>
          </div>
          {tokenLoading ? (
            <p className="text-xs text-violet-300">در حال اجرای Token و استخراج مقدار...</p>
          ) : null}
          {authTokenValue ? (
            <div className="rounded-lg border border-violet-500/30 bg-black/20 p-3">
              <p className="mb-1 text-[11px] text-slate-400">
                مقدار استخراج‌شده <code dir="ltr">{TOKEN_VAR_NAME}</code>
              </p>
              <pre
                className="max-h-24 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-slate-900 dark:text-violet-100"
                dir="ltr"
              >
                {authTokenValue}
              </pre>
            </div>
          ) : null}
          {tokenMessage ? (
            <p
              className={`text-xs ${
                authTokenValue
                  ? "text-emerald-600 dark:text-emerald-300"
                  : "text-rose-600 dark:text-rose-300"
              }`}
            >
              {tokenMessage}
            </p>
          ) : null}
        </div>
      )}

      {loading && <p className="text-slate-400">در حال بارگذاری...</p>}

      {!loading && services.length === 0 && (
        <div className="card space-y-4 text-center">
          <p className="text-slate-300">هنوز مشخصات API دریافت نشده</p>
          <ol className="mx-auto max-w-md space-y-2 text-right text-sm text-slate-400">
            <li>۱. در تنظیمات، اتصال API را ذخیره کنید</li>
            <li>۲. در صورت نیاز لاگین و ذخیره سشن را انجام دهید</li>
            <li>۳. همین‌جا «دریافت مشخصات Swagger» را بزنید</li>
          </ol>
          <div className="flex flex-wrap items-center justify-center gap-3">
            {onGoSettings ? (
              <button type="button" className="btn-secondary" onClick={onGoSettings}>
                رفتن به تنظیمات
              </button>
            ) : null}
            <button
              type="button"
              className="btn-primary"
              onClick={onSync}
              disabled={syncing || isBusy}
            >
              {syncing ? "در حال دریافت..." : "دریافت مشخصات Swagger"}
            </button>
          </div>
        </div>
      )}

      {activeService && (
        <div className="card">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4 border-b border-white/5 pb-5">
            <div className="min-w-[240px] flex-1 max-w-lg">
              <label className="label" htmlFor="openapi-service-select">
                سرویس OpenAPI
              </label>
              <select
                id="openapi-service-select"
                className="input"
                value={activeService.id}
                disabled={isBusy}
                onChange={(e) => {
                  setActiveServiceId(e.target.value);
                  setEditingKey(null);
                }}
              >
                {services.map((svc) => (
                  <option key={svc.id} value={svc.id}>
                    {svc.name}
                  </option>
                ))}
              </select>
              <p className="mt-1.5 break-all text-xs text-slate-500">{activeService.spec_url}</p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={allActiveServiceSelected}
                  ref={(el) => {
                    if (el) el.indeterminate = someActiveServiceSelected;
                  }}
                  disabled={isBusy}
                  onChange={() => toggleService(activeService)}
                  className="h-4 w-4 rounded border-white/20"
                  title="انتخاب همه APIهای این سرویس"
                />
                انتخاب همه این سرویس
              </label>
              <span className="badge bg-shahab-500/20 text-shahab-100">
                {activeServiceSelectedCount > 0
                  ? `${activeServiceSelectedCount}/${activeService.endpoint_count} انتخاب`
                  : `${activeService.endpoint_count} API`}
              </span>
              <button
                type="button"
                className="btn-secondary text-xs"
                disabled={isBusy}
                onClick={() => expandServiceEndpoints(activeServiceKeys)}
              >
                باز کردن همه
              </button>
              <button
                type="button"
                className="btn-secondary text-xs"
                disabled={isBusy || expandedKeys.size === 0}
                onClick={collapseAllEndpoints}
              >
                بستن همه
              </button>
            </div>
          </div>

          <div className="space-y-3">
            {activeService.endpoints.map((ep) => {
              const key = endpointKey(activeService.id, ep.method, ep.path);
              const isRunning = runningKey === key;
              const isSelected = selected.has(key);
              const saved = savedConfigMap[key];
              const swaggerDefault = buildDefaultApiConfig(ep);
              const displayConfig = effectiveApiConfig(ep, savedConfigMap, key);
              const isCustom = saved !== undefined && !configsEqual(saved, swaggerDefault);
              const displayPath = displayConfig.path;
              const isEditing = editingKey === key;
              const isExpanded = expandedKeys.has(key);
              const probeResult = probeResults[key];

              return (
                <div
                  key={key}
                  className={`rounded-xl border transition ${
                    isSelected
                      ? "border-shahab-500/50 bg-shahab-500/10"
                      : "border-slate-200/80 bg-slate-50 hover:border-slate-300 hover:bg-white dark:border-white/5 dark:bg-slate-900/50 dark:hover:border-white/10 dark:hover:bg-slate-900/50"
                  }`}
                >
                  <div className="flex items-start gap-2 p-3">
                    <button
                      type="button"
                      className="mt-0.5 rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-200/80 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
                      disabled={isBusy}
                      aria-expanded={isExpanded}
                      aria-label={isExpanded ? "بستن جزئیات API" : "نمایش جزئیات API"}
                      onClick={() => toggleExpanded(key)}
                    >
                      <ChevronIcon open={isExpanded} />
                    </button>
                    <input
                      type="checkbox"
                      checked={isSelected}
                      disabled={isBusy}
                      onChange={() => toggle(key)}
                      onClick={(e) => e.stopPropagation()}
                      className="mt-2 h-4 w-4 shrink-0 rounded border-slate-300 dark:border-white/20"
                    />
                    <button
                      type="button"
                      className="min-w-0 flex-1 text-right"
                      disabled={isBusy}
                      onClick={() => toggleExpanded(key)}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`badge ${methodClass(ep.method)}`}>{ep.method}</span>
                        <code className="break-all text-sm font-medium text-slate-800 dark:text-cyan-200">
                          {displayPath}
                        </code>
                        {isCustom && (
                          <span className="badge bg-amber-500/20 text-amber-200">پیکربندی سفارشی</span>
                        )}
                        {!isExpanded && probeResult && (
                          <span
                            className={`badge ${
                              probeResult.status_code >= 200 && probeResult.status_code < 400
                                ? "bg-emerald-500/20 text-emerald-200"
                                : "bg-rose-500/20 text-rose-200"
                            }`}
                          >
                            {probeResult.status_code || "—"}
                          </span>
                        )}
                      </div>
                      {ep.summary && (
                        <p
                          className={`mt-1 text-sm text-slate-400 ${isExpanded ? "" : "line-clamp-1"}`}
                        >
                          {ep.summary}
                        </p>
                      )}
                      {!isExpanded && displayPath !== ep.path && (
                        <p className="mt-1 truncate text-xs text-slate-500">
                          Swagger: <code className="text-slate-400">{ep.path}</code>
                        </p>
                      )}
                    </button>
                  </div>

                  {isExpanded && (
                    <div className="border-t border-white/5 px-4 pb-4 pt-3">
                      <div className="flex flex-wrap items-start gap-3">
                        <div className="min-w-0 flex-1">
                          {displayPath !== ep.path && (
                            <p className="mb-2 text-xs text-slate-500">
                              مسیر Swagger: <code className="text-slate-400">{ep.path}</code>
                            </p>
                          )}

                          <EndpointSwaggerParams
                            ep={ep}
                            config={displayConfig}
                            disabled={isBusy}
                            onConfigChange={(next) => handleConfigChange(key, ep, next)}
                          />

                          <div className="mt-3">
                            <button
                              className="btn-secondary text-sm"
                              disabled={isBusy}
                              onClick={() => setEditingKey(isEditing ? null : key)}
                            >
                              {isEditing ? "بستن ویرایشگر" : "تغییر پیکربندی"}
                            </button>
                          </div>

                          {isEditing && (
                            <ApiConfigEditor
                              ep={ep}
                              saved={saved}
                              onSave={(config) => handleSaveConfig(key, ep, config)}
                              onClose={() => setEditingKey(null)}
                            />
                          )}
                        </div>
                        <div className="flex shrink-0 flex-col gap-2 sm:flex-row">
                          <button
                            className="btn-accent-cyan shrink-0"
                            disabled={isBusy || (Boolean(selectedTokenId) && !authTokenValue)}
                            onClick={() => handleProbe(activeService, ep, key)}
                          >
                            {probingKey === key ? "API..." : "API"}
                          </button>
                          {runningContractKey === key && activeRunId ? (
                            <button className="btn-accent-rose shrink-0" onClick={onCancel}>
                              لغو
                            </button>
                          ) : (
                            <button
                              className="btn-accent-violet shrink-0"
                              disabled={isBusy}
                              onClick={() =>
                                onRunEndpointContract(
                                  buildRunItem(activeService, ep, key, defaultParams, savedConfigMap),
                                )
                              }
                            >
                              {runningContractKey === key ? "Schemathesis..." : "Schemathesis"}
                            </button>
                          )}
                          {isRunning && activeRunId ? (
                            <button className="btn-accent-rose shrink-0" onClick={onCancel}>
                              لغو
                            </button>
                          ) : (
                            <button
                              className="btn-secondary shrink-0 text-sm"
                              disabled={isBusy}
                              onClick={() =>
                                openK6Dialog({ kind: "single", service: activeService, ep, key })
                              }
                            >
                              {isRunning ? "k6..." : "k6"}
                            </button>
                          )}
                        </div>
                      </div>
                      {probeResult && <ProbeResultPanel result={probeResult} />}
                      {endpointContractResults[key] ? (
                        <EndpointContractPanel child={endpointContractResults[key]} />
                      ) : runningContractKey === key ? (
                        <div className="mt-3 rounded-xl border border-violet-500/30 bg-violet-500/5 p-3 text-xs text-violet-200">
                          در حال اجرای Schemathesis…
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <K6RunDialog
        open={k6Dialog != null}
        title={k6Dialog?.kind === "batch" ? "اجرای k6 گروهی" : "اجرای k6"}
        subtitle={
          k6Dialog?.kind === "batch"
            ? `${k6Dialog.count} API انتخاب‌شده — پارامترها برای همه اعمال می‌شود`
            : k6Dialog?.kind === "single"
              ? `${k6Dialog.ep.method} ${k6Dialog.ep.path}`
              : undefined
        }
        params={k6Draft}
        onChange={setK6Draft}
        onConfirm={handleK6Confirm}
        onClose={() => setK6Dialog(null)}
      />
    </div>
  );
}
