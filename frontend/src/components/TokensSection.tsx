import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { buildDefaultApiConfig } from "../lib/apiConfig";
import { endpointKey } from "../lib/endpointKey";
import { methodClass } from "../lib/format";
import {
  createTokenStepFromEndpoint,
  defaultToken,
  hydrateToken,
  normalizeTokenFromApi,
  tokenForSave,
  validateToken,
  type IntegrationToken,
} from "../lib/tokens";
import { normalizeStepOrders } from "../lib/scenarios";
import type { ScenarioExtractVar, ScenarioStep } from "../lib/scenarios";
import { findEndpoint } from "../lib/scenarios";
import type { EndpointInfo, RunSummary, ServiceInfo } from "../types";
import StepProbePanel from "./StepProbePanel";
import EndpointSwaggerParams from "./EndpointSwaggerParams";
import IconActionButton from "./IconActionButton";
import { ConfirmDialog } from "./AppDialog";
import { IconKey, IconPencil, IconPlay, IconPlus, IconTrash, IconX } from "./NavIcons";
import StatusBanner from "./StatusBanner";

interface Props {
  userId: number;
  services: ServiceInfo[];
  tokens: IntegrationToken[];
  onTokensChange: (tokens: IntegrationToken[]) => void;
  onRunStarted?: (run: RunSummary) => void;
  onTokenVarsChange?: (varsByTokenId: Record<string, Record<string, string>>) => void;
}

export default function TokensSection({
  userId,
  services,
  tokens,
  onTokensChange,
  onRunStarted,
  onTokenVarsChange,
}: Props) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [expandedStepKey, setExpandedStepKey] = useState<string | null>(null);
  const [pickerServiceId, setPickerServiceId] = useState("");
  const [pendingDelete, setPendingDelete] = useState<{ id: string; label: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  /** tokenId → stepKey → extracted vars from last successful test */

  const [stepPreviewVars, setStepPreviewVars] = useState<
    Record<string, Record<string, Record<string, string>>>
  >({});

  const buildStepContext = (
    tokenId: string,
    stepIndex: number,
    steps: ScenarioStep[],
  ): Record<string, string> => {
    const ctx: Record<string, string> = {};
    const byStep = stepPreviewVars[tokenId] ?? {};
    for (let i = 0; i < stepIndex; i++) {
      const key = endpointKey(steps[i].service_id, steps[i].method, steps[i].path);
      Object.assign(ctx, byStep[key] ?? {});
    }
    return ctx;
  };

  const mergeTokenVars = (
    byStep: Record<string, Record<string, string>>,
    steps: ScenarioStep[],
  ): Record<string, string> => {
    const merged: Record<string, string> = {};
    for (const step of [...steps].sort((a, b) => a.order - b.order)) {
      const key = endpointKey(step.service_id, step.method, step.path);
      Object.assign(merged, byStep[key] ?? {});
    }
    return merged;
  };

  const saveStepExtractPreview = (
    tokenId: string,
    stepKey: string,
    vars: Record<string, string>,
  ) => {
    setStepPreviewVars((prev) => {
      const nextByStep = { ...(prev[tokenId] ?? {}), [stepKey]: vars };
      const next = { ...prev, [tokenId]: nextByStep };
      const token = tokens.find((s) => s.id === tokenId);
      if (token && onTokenVarsChange) {
        onTokenVarsChange({
          [tokenId]: mergeTokenVars(nextByStep, token.steps),
        });
      }
      return next;
    });
  };

  const pickerService = services.find((s) => s.id === pickerServiceId) ?? services[0] ?? null;

  useEffect(() => {
    if (services.length > 0 && !pickerServiceId) {
      setPickerServiceId(services[0].id);
    }
  }, [services, pickerServiceId]);

  const updateTokenInState = (tokenId: string, patch: Partial<IntegrationToken>) => {
    onTokensChange(tokens.map((s) => (s.id === tokenId ? { ...s, ...patch } : s)));
  };

  const updateStep = (tokenId: string, stepKey: string, patch: Partial<ScenarioStep>) => {
    onTokensChange(
      tokens.map((token) => {
        if (token.id !== tokenId) return token;
        return {
          ...token,
          steps: token.steps.map((step) => {
            const key = endpointKey(step.service_id, step.method, step.path);
            return key === stepKey ? { ...step, ...patch } : step;
          }),
        };
      }),
    );
  };

  const updateStepExtract = (
    tokenId: string,
    stepKey: string,
    extract: ScenarioExtractVar[],
  ) => {
    updateStep(tokenId, stepKey, { extract });
  };

  const saveToken = async (token: IntegrationToken) => {
    setMessage("");
    setSavingId(token.id);
    const hydrated = hydrateToken(token, services, userId);
    const errors = validateToken(hydrated, services);
    if (errors.length > 0) {
      setMessage(errors.join(" · "));
      setSavingId(null);
      return null;
    }
    const payload = tokenForSave(hydrated);
    try {
      const exists = tokens.some((s) => s.id === token.id);
      const saved = exists
        ? await api.updateToken(token.id, payload)
        : await api.createToken(payload);
      const normalized = normalizeTokenFromApi(saved);
      onTokensChange(
        exists
          ? tokens.map((s) => (s.id === normalized.id ? normalized : s))
          : [normalized, ...tokens.filter((s) => s.id !== normalized.id)],
      );
      setMessage("Token ذخیره شد");
      return normalized;
    } catch (e) {
      setMessage(String(e));
      return null;
    } finally {
      setSavingId(null);
    }
  };

  const addToken = async () => {
    const token = tokenForSave(defaultToken());
    setMessage("");
    try {
      const saved = await api.createToken(token);
      const normalized = normalizeTokenFromApi(saved);
      onTokensChange([normalized, ...tokens]);
      setEditingId(normalized.id);
    } catch (e) {
      setMessage(String(e));
    }
  };

  const removeToken = async (id: string) => {
    setMessage("");
    setDeleting(true);
    try {
      await api.deleteToken(id);
      onTokensChange(tokens.filter((s) => s.id !== id));
      if (editingId === id) setEditingId(null);
      setPendingDelete(null);
      setMessage("Token حذف شد");
    } catch (e) {
      setMessage(String(e));
    } finally {
      setDeleting(false);
    }
  };

  const runToken = async (token: IntegrationToken) => {
    setMessage("");
    setRunningId(token.id);
    try {
      const saved = await saveToken(token);
      if (!saved) return;
      const res = await api.runToken(saved.id);
      if (res.run) onRunStarted?.(res.run);
      setMessage(res.run_id ? `Token اجرا شد — ${res.run_id}` : "Token اجرا شد");
    } catch (e) {
      setMessage(String(e));
    } finally {
      setRunningId(null);
    }
  };

  const toggleStep = (
    tokenId: string,
    svc: ServiceInfo,
    ep: EndpointInfo,
    checked: boolean,
  ) => {
    const token = tokens.find((s) => s.id === tokenId);
    if (!token) return;
    const key = endpointKey(svc.id, ep.method, ep.path);
    if (checked) {
      if (token.steps.some((s) => endpointKey(s.service_id, s.method, s.path) === key)) return;
      const next = createTokenStepFromEndpoint(svc, ep, token.steps.length + 1, userId);
      updateTokenInState(tokenId, { steps: normalizeStepOrders([...token.steps, next]) });
    } else {
      updateTokenInState(tokenId, {
        steps: normalizeStepOrders(
          token.steps.filter((s) => endpointKey(s.service_id, s.method, s.path) !== key),
        ),
      });
    }
  };

  const selectedKeysFor = (token: IntegrationToken) =>
    new Set(token.steps.map((s) => endpointKey(s.service_id, s.method, s.path)));

  const orderedTokens = useMemo(
    () => [...tokens].sort((a, b) => a.label.localeCompare(b.label, "fa")),
    [tokens],
  );

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[color:var(--app-fg)] flex items-center gap-2">
            <IconKey className="h-5 w-5 text-violet-400" />
            Tokenها
          </h2>
          <p className="mt-1 text-sm text-[color:var(--muted)]">
            برای احراز هویت API — حتماً یک قانون استخراج با نام دقیق{" "}
            <code dir="ltr">token</code> تعریف کنید. مقدار آن در هدر{" "}
            <code dir="ltr">Authorization</code> سناریو ارسال می‌شود.
          </p>
        </div>
        <button type="button" className="btn-primary" onClick={() => void addToken()}>
          <IconPlus className="inline h-4 w-4" /> Token جدید
        </button>
      </div>

      {message ? <StatusBanner message={message} onDismiss={() => setMessage("")} /> : null}

      {orderedTokens.length === 0 ? (
        <p className="text-sm text-slate-500">هنوز Tokenی ساخته نشده.</p>
      ) : (
        <div className="space-y-4">
          {orderedTokens.map((token) => {
            const isEditing = editingId === token.id;
            const orderedSteps = [...token.steps].sort((a, b) => a.order - b.order);
            const selectedKeys = selectedKeysFor(token);

            return (
              <div key={token.id} className="card">
                <div className="flex flex-wrap items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <h3 className="flex items-center gap-2 font-semibold text-white">
                      <IconKey className="h-4 w-4 shrink-0 text-violet-300" />
                      {token.label || token.id}
                    </h3>
                    <p className="text-xs text-slate-500">
                      {orderedSteps.length} step
                      {token.last_run_at ? ` · آخرین اجرا: ${token.last_run_at.slice(0, 16)}` : ""}
                    </p>
                  </div>
                  <div className="flex gap-1">
                    <IconActionButton
                      title="اجرا"
                      onClick={() => void runToken(token)}
                      disabled={runningId === token.id}
                    >
                      <IconPlay />
                    </IconActionButton>
                    <IconActionButton
                      title={isEditing ? "بستن" : "ویرایش"}
                      onClick={() => setEditingId(isEditing ? null : token.id)}
                    >
                      {isEditing ? <IconX /> : <IconPencil />}
                    </IconActionButton>
                    <IconActionButton
                      title="حذف"
                      variant="danger"
                      onClick={() =>
                        setPendingDelete({
                          id: token.id,
                          label: token.label?.trim() || token.id,
                        })
                      }
                    >
                      <IconTrash />
                    </IconActionButton>
                  </div>
                </div>

                {isEditing && (
                  <div className="mt-4 space-y-4 border-t border-white/5 pt-4">
                    <div className="grid gap-4 md:grid-cols-2">
                      <div>
                        <label className="label">نام Token</label>
                        <input
                          className="input"
                          value={token.label}
                          onChange={(e) => updateTokenInState(token.id, { label: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="label">توضیح</label>
                        <input
                          className="input"
                          value={token.description ?? ""}
                          onChange={(e) =>
                            updateTokenInState(token.id, { description: e.target.value })
                          }
                        />
                      </div>
                    </div>

                    {orderedSteps.length > 0 && (
                      <div className="rounded-xl border border-white/10 bg-black/20 p-3">
                        <p className="mb-2 text-xs font-medium text-slate-300">
                          Stepها (به ترتیب اجرا — sequential)
                        </p>
                        <div className="space-y-2">
                          {orderedSteps.map((step, index) => {
                            const stepKey = endpointKey(step.service_id, step.method, step.path);
                            const expandKey = `${token.id}:${stepKey}`;
                            const epInfo = findEndpoint(
                              services,
                              step.service_id,
                              step.path,
                              step.method,
                            );
                            const displayConfig =
                              step.api_config ?? (epInfo ? buildDefaultApiConfig(epInfo) : null);
                            const stepOpen = expandedStepKey === expandKey;

                            return (
                              <div
                                key={stepKey}
                                className="rounded-lg border border-white/5 bg-white/5 px-3 py-2"
                              >
                                <div className="flex flex-wrap items-center gap-2 text-xs">
                                  <span className="badge bg-amber-500/20 text-amber-100">
                                    {index + 1}
                                  </span>
                                  <span className={`badge ${methodClass(step.method)}`}>
                                    {step.method}
                                  </span>
                                  <code className="break-all text-cyan-200">{step.path}</code>
                                  {epInfo && (
                                    <button
                                      type="button"
                                      className="btn-secondary ms-auto px-2 py-1 text-[11px]"
                                      onClick={() =>
                                        setExpandedStepKey(stepOpen ? null : expandKey)
                                      }
                                    >
                                      {stepOpen ? "بستن" : "پیکربندی"}
                                    </button>
                                  )}
                                </div>

                                {stepOpen && epInfo && displayConfig && (
                                  <div className="mt-3 space-y-4 border-t border-white/5 pt-3">
                                    <EndpointSwaggerParams
                                      ep={epInfo}
                                      config={displayConfig}
                                      onConfigChange={(next) =>
                                        updateStep(token.id, stepKey, { api_config: next })
                                      }
                                    />
                                    <div className="rounded-xl border border-violet-500/15 bg-violet-500/5 p-3">
                                      <h4 className="text-sm font-medium text-violet-100">
                                        استخراج متغیر
                                      </h4>
                                      <p className="mt-1 text-[11px] text-slate-400">
                                        یکی از قوانین باید نام{" "}
                                        <code className="text-violet-200">token</code> داشته باشد
                                        — از بدنه JSON یا هدر پاسخ
                                      </p>
                                      <div className="mt-3 space-y-2">
                                        {(step.extract ?? []).length > 0 && (
                                          <div className="hidden gap-2 text-[10px] uppercase tracking-wide text-slate-500 md:grid md:grid-cols-[1fr_7rem_1.4fr_auto]">
                                            <span>نام متغیر</span>
                                            <span>منبع</span>
                                            <span>مسیر / هدر</span>
                                            <span />
                                          </div>
                                        )}
                                        {(step.extract ?? []).map((item, extractIndex) => {
                                          const source = item.source === "header" ? "header" : "body";
                                          return (
                                          <div
                                            key={`${stepKey}-ex-${extractIndex}`}
                                            className="grid gap-2 md:grid-cols-[1fr_7rem_1.4fr_auto]"
                                          >
                                            <input
                                              className="input text-sm"
                                              dir="ltr"
                                              placeholder="token"
                                              value={item.name}
                                              onChange={(e) => {
                                                const next = [...(step.extract ?? [])];
                                                next[extractIndex] = {
                                                  ...next[extractIndex],
                                                  name: e.target.value,
                                                };
                                                updateStepExtract(token.id, stepKey, next);
                                              }}
                                            />
                                            <select
                                              className="input text-sm"
                                              value={source}
                                              onChange={(e) => {
                                                const nextSource =
                                                  e.target.value === "header" ? "header" : "body";
                                                const next = [...(step.extract ?? [])];
                                                next[extractIndex] = {
                                                  ...next[extractIndex],
                                                  source: nextSource,
                                                  json_path:
                                                    nextSource === "body"
                                                      ? next[extractIndex].json_path
                                                      : "",
                                                  header:
                                                    nextSource === "header"
                                                      ? next[extractIndex].header ||
                                                        next[extractIndex].json_path ||
                                                        ""
                                                      : "",
                                                };
                                                updateStepExtract(token.id, stepKey, next);
                                              }}
                                            >
                                              <option value="body">بدنه</option>
                                              <option value="header">هدر</option>
                                            </select>
                                            <input
                                              className="input text-sm"
                                              dir="ltr"
                                              placeholder={
                                                source === "header" ? "Location" : "0.data_source_name"
                                              }
                                              value={
                                                source === "header"
                                                  ? item.header || item.json_path
                                                  : item.json_path
                                              }
                                              onChange={(e) => {
                                                const next = [...(step.extract ?? [])];
                                                next[extractIndex] =
                                                  source === "header"
                                                    ? {
                                                        ...next[extractIndex],
                                                        source: "header",
                                                        header: e.target.value,
                                                        json_path: "",
                                                      }
                                                    : {
                                                        ...next[extractIndex],
                                                        source: "body",
                                                        json_path: e.target.value,
                                                        header: "",
                                                      };
                                                updateStepExtract(token.id, stepKey, next);
                                              }}
                                            />
                                            <button
                                              type="button"
                                              className="btn-secondary px-2 text-xs"
                                              onClick={() =>
                                                updateStepExtract(
                                                  token.id,
                                                  stepKey,
                                                  (step.extract ?? []).filter(
                                                    (_, i) => i !== extractIndex,
                                                  ),
                                                )
                                              }
                                            >
                                              حذف
                                            </button>
                                          </div>
                                          );
                                        })}
                                        <button
                                          type="button"
                                          className="btn-secondary text-xs"
                                          onClick={() =>
                                            updateStepExtract(token.id, stepKey, [
                                              ...(step.extract ?? []),
                                              { name: "", source: "body", json_path: "", header: "" },
                                            ])
                                          }
                                        >
                                          + متغیر
                                        </button>
                                      </div>
                                    </div>

                                    <StepProbePanel
                                      serviceId={step.service_id}
                                      path={step.path}
                                      method={step.method}
                                      config={displayConfig}
                                      extract={step.extract ?? []}
                                      contextVars={buildStepContext(token.id, index, orderedSteps)}
                                      onExtracted={(vars) =>
                                        saveStepExtractPreview(token.id, stepKey, vars)
                                      }
                                    />
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {services.length > 0 && (
                      <div>
                        <div className="mb-2 max-w-md">
                          <label className="label">سرویس</label>
                          <select
                            className="input"
                            value={pickerService?.id ?? ""}
                            onChange={(e) => setPickerServiceId(e.target.value)}
                          >
                            {services.map((svc) => (
                              <option key={svc.id} value={svc.id}>
                                {svc.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="max-h-48 overflow-y-auto rounded-xl border border-white/10">
                          {pickerService?.endpoints.map((ep) => {
                            const key = endpointKey(pickerService.id, ep.method, ep.path);
                            return (
                              <label
                                key={key}
                                className="flex cursor-pointer items-center gap-2 border-b border-white/5 px-3 py-2 text-xs last:border-0"
                              >
                                <input
                                  type="checkbox"
                                  checked={selectedKeys.has(key)}
                                  onChange={(e) =>
                                    toggleStep(token.id, pickerService, ep, e.target.checked)
                                  }
                                  className="h-4 w-4 rounded"
                                />
                                <span className={`badge ${methodClass(ep.method)}`}>{ep.method}</span>
                                <code className="text-cyan-200">{ep.path}</code>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-300">
                        <input
                          type="checkbox"
                          checked={token.stop_on_failure}
                          onChange={(e) =>
                            updateTokenInState(token.id, { stop_on_failure: e.target.checked })
                          }
                          className="h-4 w-4 rounded"
                        />
                        توقف در اولین خطا
                      </label>
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={savingId === token.id}
                        onClick={() => void saveToken(token)}
                      >
                        {savingId === token.id ? "در حال ذخیره..." : "ذخیره Token"}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="حذف Token"
        description={
          pendingDelete ? (
            <>
              Token{" "}
              <span className="font-semibold text-[color:var(--app-fg)]">«{pendingDelete.label}»</span>{" "}
              حذف شود؟
            </>
          ) : null
        }
        confirmLabel="حذف"
        busy={deleting}
        onCancel={() => {
          if (!deleting) setPendingDelete(null);
        }}
        onConfirm={() => {
          if (pendingDelete) void removeToken(pendingDelete.id);
        }}
      />
    </div>
  );
}
