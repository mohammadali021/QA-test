import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { buildDefaultApiConfig } from "../lib/apiConfig";
import { endpointKey } from "../lib/endpointKey";
import { methodClass } from "../lib/format";
import {
  createSetupStepFromEndpoint,
  defaultSetup,
  hydrateSetup,
  normalizeSetupFromApi,
  setupForSave,
  validateSetup,
  type IntegrationSetup,
} from "../lib/setups";
import { normalizeStepOrders } from "../lib/scenarios";
import type { ScenarioExtractVar, ScenarioStep } from "../lib/scenarios";
import { findEndpoint } from "../lib/scenarios";
import type { EndpointInfo, RunSummary, ServiceInfo } from "../types";
import StepProbePanel from "./StepProbePanel";
import EndpointSwaggerParams from "./EndpointSwaggerParams";
import IconActionButton from "./IconActionButton";
import { ConfirmDialog } from "./AppDialog";
import { IconPencil, IconPlay, IconPlus, IconSetup, IconTrash, IconX } from "./NavIcons";
import StatusBanner from "./StatusBanner";

interface Props {
  userId: number;
  services: ServiceInfo[];
  setups: IntegrationSetup[];
  onSetupsChange: (setups: IntegrationSetup[]) => void;
  onRunStarted?: (run: RunSummary) => void;
  onSetupVarsChange?: (varsBySetupId: Record<string, Record<string, string>>) => void;
}

export default function SetupsSection({
  userId,
  services,
  setups,
  onSetupsChange,
  onRunStarted,
  onSetupVarsChange,
}: Props) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [expandedStepKey, setExpandedStepKey] = useState<string | null>(null);
  const [pickerServiceId, setPickerServiceId] = useState("");
  const [pendingDelete, setPendingDelete] = useState<{ id: string; label: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  /** setupId → stepKey → extracted vars from last successful test */

  const [stepPreviewVars, setStepPreviewVars] = useState<
    Record<string, Record<string, Record<string, string>>>
  >({});

  const buildStepContext = (
    setupId: string,
    stepIndex: number,
    steps: ScenarioStep[],
  ): Record<string, string> => {
    const ctx: Record<string, string> = {};
    const byStep = stepPreviewVars[setupId] ?? {};
    for (let i = 0; i < stepIndex; i++) {
      const key = endpointKey(steps[i].service_id, steps[i].method, steps[i].path);
      Object.assign(ctx, byStep[key] ?? {});
    }
    return ctx;
  };

  const mergeSetupVars = (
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
    setupId: string,
    stepKey: string,
    vars: Record<string, string>,
  ) => {
    setStepPreviewVars((prev) => {
      const nextByStep = { ...(prev[setupId] ?? {}), [stepKey]: vars };
      const next = { ...prev, [setupId]: nextByStep };
      const setup = setups.find((s) => s.id === setupId);
      if (setup && onSetupVarsChange) {
        onSetupVarsChange({
          [setupId]: mergeSetupVars(nextByStep, setup.steps),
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

  const updateSetupInState = (setupId: string, patch: Partial<IntegrationSetup>) => {
    onSetupsChange(setups.map((s) => (s.id === setupId ? { ...s, ...patch } : s)));
  };

  const updateStep = (setupId: string, stepKey: string, patch: Partial<ScenarioStep>) => {
    onSetupsChange(
      setups.map((setup) => {
        if (setup.id !== setupId) return setup;
        return {
          ...setup,
          steps: setup.steps.map((step) => {
            const key = endpointKey(step.service_id, step.method, step.path);
            return key === stepKey ? { ...step, ...patch } : step;
          }),
        };
      }),
    );
  };

  const updateStepExtract = (
    setupId: string,
    stepKey: string,
    extract: ScenarioExtractVar[],
  ) => {
    updateStep(setupId, stepKey, { extract });
  };

  const saveSetup = async (setup: IntegrationSetup) => {
    setMessage("");
    setSavingId(setup.id);
    const hydrated = hydrateSetup(setup, services, userId);
    const errors = validateSetup(hydrated, services);
    if (errors.length > 0) {
      setMessage(errors.join(" · "));
      setSavingId(null);
      return null;
    }
    const payload = setupForSave(hydrated);
    try {
      const exists = setups.some((s) => s.id === setup.id);
      const saved = exists
        ? await api.updateSetup(setup.id, payload)
        : await api.createSetup(payload);
      const normalized = normalizeSetupFromApi(saved);
      onSetupsChange(
        exists
          ? setups.map((s) => (s.id === normalized.id ? normalized : s))
          : [normalized, ...setups.filter((s) => s.id !== normalized.id)],
      );
      setMessage("Setup ذخیره شد");
      return normalized;
    } catch (e) {
      setMessage(String(e));
      return null;
    } finally {
      setSavingId(null);
    }
  };

  const addSetup = async () => {
    const setup = setupForSave(defaultSetup());
    setMessage("");
    try {
      const saved = await api.createSetup(setup);
      const normalized = normalizeSetupFromApi(saved);
      onSetupsChange([normalized, ...setups]);
      setEditingId(normalized.id);
    } catch (e) {
      setMessage(String(e));
    }
  };

  const removeSetup = async (id: string) => {
    setMessage("");
    setDeleting(true);
    try {
      await api.deleteSetup(id);
      onSetupsChange(setups.filter((s) => s.id !== id));
      if (editingId === id) setEditingId(null);
      setPendingDelete(null);
      setMessage("Setup حذف شد");
    } catch (e) {
      setMessage(String(e));
    } finally {
      setDeleting(false);
    }
  };

  const runSetup = async (setup: IntegrationSetup) => {
    setMessage("");
    setRunningId(setup.id);
    try {
      const saved = await saveSetup(setup);
      if (!saved) return;
      const res = await api.runSetup(saved.id);
      if (res.run) onRunStarted?.(res.run);
      setMessage(res.run_id ? `Setup اجرا شد — ${res.run_id}` : "Setup اجرا شد");
    } catch (e) {
      setMessage(String(e));
    } finally {
      setRunningId(null);
    }
  };

  const toggleStep = (
    setupId: string,
    svc: ServiceInfo,
    ep: EndpointInfo,
    checked: boolean,
  ) => {
    const setup = setups.find((s) => s.id === setupId);
    if (!setup) return;
    const key = endpointKey(svc.id, ep.method, ep.path);
    if (checked) {
      if (setup.steps.some((s) => endpointKey(s.service_id, s.method, s.path) === key)) return;
      const next = createSetupStepFromEndpoint(svc, ep, setup.steps.length + 1, userId);
      updateSetupInState(setupId, { steps: normalizeStepOrders([...setup.steps, next]) });
    } else {
      updateSetupInState(setupId, {
        steps: normalizeStepOrders(
          setup.steps.filter((s) => endpointKey(s.service_id, s.method, s.path) !== key),
        ),
      });
    }
  };

  const selectedKeysFor = (setup: IntegrationSetup) =>
    new Set(setup.steps.map((s) => endpointKey(s.service_id, s.method, s.path)));

  const orderedSetups = useMemo(
    () => [...setups].sort((a, b) => a.label.localeCompare(b.label, "fa")),
    [setups],
  );

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[color:var(--app-fg)] flex items-center gap-2">
            <IconSetup className="h-5 w-5 text-amber-400" />
            Setupها
          </h2>
          <p className="mt-1 text-sm text-[color:var(--muted)]">
            قبل از اجرای سناریو (دستی یا زمان‌بندی) اجرا می‌شوند — متغیرها مثل{" "}
            <code dir="ltr">{`{{token}}`}</code> در سناریو قابل استفاده‌اند.
          </p>
        </div>
        <button type="button" className="btn-primary" onClick={() => void addSetup()}>
          <IconPlus className="inline h-4 w-4" /> Setup جدید
        </button>
      </div>

      {message ? <StatusBanner message={message} onDismiss={() => setMessage("")} /> : null}

      {orderedSetups.length === 0 ? (
        <p className="text-sm text-slate-500">هنوز Setupی ساخته نشده.</p>
      ) : (
        <div className="space-y-4">
          {orderedSetups.map((setup) => {
            const isEditing = editingId === setup.id;
            const orderedSteps = [...setup.steps].sort((a, b) => a.order - b.order);
            const selectedKeys = selectedKeysFor(setup);

            return (
              <div key={setup.id} className="card">
                <div className="flex flex-wrap items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <h3 className="flex items-center gap-2 font-semibold text-white">
                      <IconSetup className="h-4 w-4 shrink-0 text-amber-300" />
                      {setup.label || setup.id}
                    </h3>
                    <p className="text-xs text-slate-500">
                      {orderedSteps.length} step
                      {setup.last_run_at ? ` · آخرین اجرا: ${setup.last_run_at.slice(0, 16)}` : ""}
                    </p>
                  </div>
                  <div className="flex gap-1">
                    <IconActionButton
                      title="اجرا"
                      onClick={() => void runSetup(setup)}
                      disabled={runningId === setup.id}
                    >
                      <IconPlay />
                    </IconActionButton>
                    <IconActionButton
                      title={isEditing ? "بستن" : "ویرایش"}
                      onClick={() => setEditingId(isEditing ? null : setup.id)}
                    >
                      {isEditing ? <IconX /> : <IconPencil />}
                    </IconActionButton>
                    <IconActionButton
                      title="حذف"
                      variant="danger"
                      onClick={() =>
                        setPendingDelete({
                          id: setup.id,
                          label: setup.label?.trim() || setup.id,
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
                        <label className="label">نام Setup</label>
                        <input
                          className="input"
                          value={setup.label}
                          onChange={(e) => updateSetupInState(setup.id, { label: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="label">توضیح</label>
                        <input
                          className="input"
                          value={setup.description ?? ""}
                          onChange={(e) =>
                            updateSetupInState(setup.id, { description: e.target.value })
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
                            const expandKey = `${setup.id}:${stepKey}`;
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
                                        updateStep(setup.id, stepKey, { api_config: next })
                                      }
                                    />
                                    <div className="rounded-xl border border-cyan-500/15 bg-cyan-500/5 p-3">
                                      <h4 className="text-sm font-medium text-cyan-100">
                                        استخراج متغیر
                                      </h4>
                                      <p className="mt-1 text-[11px] text-slate-400">
                                        از بدنه JSON یا هدر پاسخ — برای{" "}
                                        <code className="text-cyan-200">{`{{name}}`}</code>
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
                                              placeholder="ds_name"
                                              value={item.name}
                                              onChange={(e) => {
                                                const next = [...(step.extract ?? [])];
                                                next[extractIndex] = {
                                                  ...next[extractIndex],
                                                  name: e.target.value,
                                                };
                                                updateStepExtract(setup.id, stepKey, next);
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
                                                updateStepExtract(setup.id, stepKey, next);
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
                                                updateStepExtract(setup.id, stepKey, next);
                                              }}
                                            />
                                            <button
                                              type="button"
                                              className="btn-secondary px-2 text-xs"
                                              onClick={() =>
                                                updateStepExtract(
                                                  setup.id,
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
                                            updateStepExtract(setup.id, stepKey, [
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
                                      contextVars={buildStepContext(setup.id, index, orderedSteps)}
                                      onExtracted={(vars) =>
                                        saveStepExtractPreview(setup.id, stepKey, vars)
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
                                    toggleStep(setup.id, pickerService, ep, e.target.checked)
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
                          checked={setup.stop_on_failure}
                          onChange={(e) =>
                            updateSetupInState(setup.id, { stop_on_failure: e.target.checked })
                          }
                          className="h-4 w-4 rounded"
                        />
                        توقف در اولین خطا
                      </label>
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={savingId === setup.id}
                        onClick={() => void saveSetup(setup)}
                      >
                        {savingId === setup.id ? "در حال ذخیره..." : "ذخیره Setup"}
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
        title="حذف Setup"
        description={
          pendingDelete ? (
            <>
              Setup{" "}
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
          if (pendingDelete) void removeSetup(pendingDelete.id);
        }}
      />
    </div>
  );
}
