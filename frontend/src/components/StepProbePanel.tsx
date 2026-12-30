import { useState } from "react";
import { api } from "../api";
import type { EndpointApiConfig } from "../lib/apiConfig";
import {
  configForProbe,
  extractRuleReady,
  extractVarsFromProbe,
  parseProbeBodyPreview,
  tryApplyVarsToApiConfig,
  type ExtractRule,
} from "../lib/extractVars";
import { formatProbeBodyPreview } from "../lib/formatProbeBody";
import { withAuthTokenHeader } from "../lib/tokens";
import type { ProbeResult } from "../types";
import { ProbeHeadersBlock } from "./ProbeHeadersBlock";

interface Props {
  serviceId: string;
  path: string;
  method: string;
  config: EndpointApiConfig;
  extract?: ExtractRule[];
  contextVars?: Record<string, string>;
  /** Bearer token value from scenario Token (injected into Authorization). */
  authToken?: string;
  /** Token selected but not ready yet — blocks probe. */
  authTokenPending?: boolean;
  onExtracted?: (vars: Record<string, string>) => void;
}

export default function StepProbePanel({
  serviceId,
  path,
  method,
  config,
  extract = [],
  contextVars = {},
  authToken = "",
  authTokenPending = false,
  onExtracted,
}: Props) {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ProbeResult | null>(null);
  const [extractPreview, setExtractPreview] = useState<{
    vars: Record<string, string>;
    errors: string[];
  } | null>(null);
  const [injectError, setInjectError] = useState("");

  const runProbe = async () => {
    setLoading(true);
    setResult(null);
    setExtractPreview(null);
    setInjectError("");

    if (authTokenPending) {
      setInjectError("Token هنوز آماده نیست — صبر کنید یا دوباره انتخاب کنید");
      setLoading(false);
      return;
    }

    const { config: resolved, error } = tryApplyVarsToApiConfig(config, contextVars);
    if (error) {
      setInjectError(error);
      setLoading(false);
      return;
    }

    try {
      const withAuth = withAuthTokenHeader(resolved, authToken) ?? resolved;
      const apiConfig = configForProbe(withAuth);
      const probe = await api.probeEndpoint({
        service_id: serviceId,
        path,
        method,
        refresh_session: true,
        api_config: apiConfig,
      });
      setResult(probe);

      const rules = extract.filter(extractRuleReady);
      if (rules.length === 0) return;

      const body = parseProbeBodyPreview(probe.body_preview, probe.body_truncated);
      const preview = extractVarsFromProbe(body, probe.headers, rules);
      setExtractPreview(preview);
      if (preview.errors.length === 0 && Object.keys(preview.vars).length > 0) {
        onExtracted?.(preview.vars);
      }
    } catch (err) {
      setResult({
        url: "",
        method,
        status_code: 0,
        elapsed_ms: 0,
        content_type: "",
        body_preview: "",
        body_truncated: false,
        headers: {},
        error: String(err),
      });
    } finally {
      setLoading(false);
    }
  };

  const ok = result && !result.error && result.status_code >= 200 && result.status_code < 400;

  return (
    <div className="rounded-xl border border-shahab-500/20 bg-shahab-500/5 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn-secondary text-xs"
          disabled={loading || authTokenPending}
          onClick={() => void runProbe()}
        >
          {loading ? "در حال تست..." : authTokenPending ? "منتظر Token..." : "تست این step"}
        </button>
        {authToken.trim() ? (
          <span className="text-[11px] text-violet-600 dark:text-violet-300">
            هدر Authorization از Token سناریو اعمال می‌شود
          </span>
        ) : null}
        {Object.keys(contextVars).length > 0 && (
          <span className="text-[11px] text-slate-500">
            متغیرهای prior:{" "}
            {Object.keys(contextVars)
              .map((k) => `{{${k}}}`)
              .join(", ")}
          </span>
        )}
      </div>

      {injectError && <p className="mt-2 text-xs text-rose-300">{injectError}</p>}

      {result && (
        <div className="mt-3 text-xs">
          {result.error ? (
            <p className="text-rose-200">خطا: {result.error}</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`badge ${ok ? "bg-emerald-500/20 text-emerald-200" : "bg-rose-500/20 text-rose-200"}`}
                >
                  {result.status_code || "—"}
                </span>
                <span className="text-slate-400">{result.elapsed_ms}ms</span>
                {result.content_type && (
                  <span className="text-slate-500">{result.content_type}</span>
                )}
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
            </>
          )}
        </div>
      )}

      {extractPreview && (
        <div className="mt-3 rounded-lg border border-cyan-500/20 bg-cyan-500/5 p-3 text-xs">
          <p className="font-medium text-cyan-100">پیش‌نمایش استخراج</p>
          {extractPreview.errors.length > 0 && (
            <p className="mt-1 text-rose-300">{extractPreview.errors.join(" · ")}</p>
          )}
          {Object.keys(extractPreview.vars).length > 0 ? (
            <dl className="mt-2 space-y-1">
              {Object.entries(extractPreview.vars).map(([name, value]) => (
                <div key={name} className="grid gap-1 md:grid-cols-[6rem_1fr]">
                  <dt className="font-mono text-cyan-200">{name}</dt>
                  <dd className="break-all font-mono text-slate-300">{value || "—"}</dd>
                </div>
              ))}
            </dl>
          ) : (
            !extractPreview.errors.length && (
              <p className="mt-1 text-slate-500">متغیری استخراج نشد</p>
            )
          )}
        </div>
      )}
    </div>
  );
}
