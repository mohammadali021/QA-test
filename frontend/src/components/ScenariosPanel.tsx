import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { endpointKey } from "../lib/endpointKey";
import {
  defaultScenario,
  findEndpoint,
  hydrateScenario,
  newScenarioId,
  normalizeScenarioFromApi,
  runModeLabel,
  resolveK6ScenarioFields,
  scenarioForSave,
  stepDisplayLabel,
  validateScenario,
  type IntegrationScenario,
  type ScenarioRunMode,
  type ScenarioStep,
} from "../lib/scenarios";
import { normalizeSetupFromApi, type IntegrationSetup } from "../lib/setups";
import { normalizeTokenFromApi, type IntegrationToken } from "../lib/tokens";
import { loadTestRules, type ApiTestRule } from "../lib/testRules";
import type { K6Config, RunSummary, ServiceInfo } from "../types";
import IconActionButton from "./IconActionButton";
import { AppDialog, ConfirmDialog } from "./AppDialog";
import ScenarioWorkspace from "./ScenarioWorkspace";
import { IconCopy, IconForward, IconPencil, IconPlay, IconTrash, IconX } from "./NavIcons";
import StatusBanner from "./StatusBanner";

interface Props {
  mode: ScenarioRunMode;
  userId: number;
  services: ServiceInfo[];
  k6Defaults?: K6Config;
  onRunStarted?: (run: RunSummary, runMode: ScenarioRunMode) => void;
  onForwardedToK6?: () => void;
}

export default function ScenariosPanel({
  mode,
  userId,
  services,
  k6Defaults,
  onRunStarted,
  onForwardedToK6,
}: Props) {
  const [allScenarios, setAllScenarios] = useState<IntegrationScenario[]>([]);
  const [setups, setSetups] = useState<IntegrationSetup[]>([]);
  const [tokens, setTokens] = useState<IntegrationToken[]>([]);
  /** scenarioId → stepId → extracted vars from step test in this session */

  const [stepPreviewVars, setStepPreviewVars] = useState<
    Record<string, Record<string, Record<string, string>>>
  >({});

  const buildStepContext = (
    scenario: IntegrationScenario,
    stepIndex: number,
    steps: ScenarioStep[],
  ): Record<string, string> => {
    const ctx: Record<string, string> = {};
    const byStep = stepPreviewVars[scenario.id] ?? {};
    for (let i = 0; i < stepIndex; i++) {
      Object.assign(ctx, byStep[steps[i].id] ?? {});
    }
    return ctx;
  };

  const saveStepExtractPreview = (
    scenarioId: string,
    stepId: string,
    vars: Record<string, string>,
  ) => {
    setStepPreviewVars((prev) => ({
      ...prev,
      [scenarioId]: { ...(prev[scenarioId] ?? {}), [stepId]: vars },
    }));
  };

  const [globalRules, setGlobalRules] = useState<ApiTestRule[]>(() => loadTestRules(userId));
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const [forwardingId, setForwardingId] = useState<string | null>(null);
  const [forwardSource, setForwardSource] = useState<IntegrationScenario | null>(null);
  const [forwardName, setForwardName] = useState("");
  const [pendingDelete, setPendingDelete] = useState<{ id: string; label: string } | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [pickerServiceId, setPickerServiceId] = useState<string>("");
  const allScenariosRef = useRef(allScenarios);
  const k6DefaultsRef = useRef(k6Defaults);

  useEffect(() => {
    allScenariosRef.current = allScenarios;
  }, [allScenarios]);

  useEffect(() => {
    k6DefaultsRef.current = k6Defaults;
  }, [k6Defaults]);

  const scenarios = useMemo(
    () => allScenarios.filter((s) => s.run_mode === mode),
    [allScenarios, mode],
  );

  const setScenarios = (updater: IntegrationScenario[] | ((prev: IntegrationScenario[]) => IntegrationScenario[])) => {
    setAllScenarios((prev) => {
      const other = prev.filter((s) => s.run_mode !== mode);
      const current = prev.filter((s) => s.run_mode === mode);
      const next = typeof updater === "function" ? updater(current) : updater;
      return [...next, ...other];
    });
  };

  const load = async () => {
    setLoading(true);
    try {
      const [data, setupsData, tokensData, remoteRules] = await Promise.all([
        api.listScenarios(),
        api.listSetups().catch(() => [] as IntegrationSetup[]),
        api.listTokens().catch(() => [] as IntegrationToken[]),
        api.getApiRules().catch(() => [] as ApiTestRule[]),
      ]);
      setAllScenarios(data.map(normalizeScenarioFromApi));
      setSetups(setupsData.map(normalizeSetupFromApi));
      setTokens(tokensData.map(normalizeTokenFromApi));
      if (remoteRules.length > 0) setGlobalRules(remoteRules);
      if (!pickerServiceId && services.length > 0) {
        setPickerServiceId(services[0].id);
      }
    } catch (e) {
      setMessage(String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load().catch(() => undefined);
  }, []);

  useEffect(() => {
    if (services.length > 0 && !pickerServiceId) {
      setPickerServiceId(services[0].id);
    }
  }, [services, pickerServiceId]);

  const updateScenarioInState = (scenarioId: string, patch: Partial<IntegrationScenario>) => {
    setScenarios((prev) => prev.map((s) => (s.id === scenarioId ? { ...s, ...patch } : s)));
  };

  const saveScenario = async (scenario: IntegrationScenario) => {
    setMessage("");
    setSavingId(scenario.id);
    const defaults = k6DefaultsRef.current;
    // Refresh step rules from the latest rules library

    const withFreshRules: IntegrationScenario = {
      ...scenario,
      steps: scenario.steps.map((step) => {
        const ruleId = step.api_rule?.id;
        if (!ruleId || !step.api_rule?.enabled) return step;
        const latest = globalRules.find((r) => r.id === ruleId);
        if (!latest) return step;
        return { ...step, api_rule: { ...latest, enabled: true } };
      }),
    };
    const hydrated = hydrateScenario(withFreshRules, services, userId);
    const payload = scenarioForSave(hydrated, defaults);
    try {
      const exists = allScenariosRef.current.some((s) => s.id === scenario.id);
      const saved = exists
        ? await api.updateScenario(scenario.id, payload)
        : await api.createScenario(payload);

      if (payload.run_mode === "k6") {
        const expected = resolveK6ScenarioFields(payload, defaults);
        const got = resolveK6ScenarioFields(normalizeScenarioFromApi(saved), defaults);
        if (
          got.k6_vus !== expected.k6_vus ||
          got.k6_duration !== expected.k6_duration ||
          got.k6_run_mode !== expected.k6_run_mode ||
          got.k6_workload_model !== expected.k6_workload_model
        ) {
          setMessage("ذخیره k6 روی سرور اعمال نشد — backend را restart کنید");
          return null;
        }
      }

      const normalized = normalizeScenarioFromApi(saved);
      setAllScenarios((prev) => {
        const idx = prev.findIndex((s) => s.id === saved.id);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = normalized;
          return copy;
        }
        return [normalized, ...prev];
      });
      setMessage("سناریو ذخیره شد");
      return normalized;
    } catch (e) {
      setMessage(String(e));
      return null;
    } finally {
      setSavingId(null);
    }
  };


  const openScenarioEdit = (scenario: IntegrationScenario) => {
    if (editingId === scenario.id) {
      setEditingId(null);
      return;
    }
    if (scenario.run_mode === "k6") {
      updateScenarioInState(scenario.id, resolveK6ScenarioFields(scenario, k6Defaults));
    }
    setEditingId(scenario.id);
  };

  const addScenario = async () => {
    const scenario = scenarioForSave(defaultScenario({ run_mode: mode }, k6Defaults), k6Defaults);
    setMessage("");
    try {
      const saved = await api.createScenario(scenario);
      let normalized = normalizeScenarioFromApi(saved);
      if (normalized.run_mode === "k6") {
        normalized = { ...normalized, ...resolveK6ScenarioFields(normalized, k6Defaults) };
      }
      setAllScenarios((prev) => [normalized, ...prev.filter((s) => s.id !== normalized.id)]);
      setEditingId(normalized.id);
    } catch (e) {
      setMessage(String(e));
    }
  };

  const removeScenario = async (id: string) => {
    setMessage("");
    setDeletingId(id);
    try {
      await api.deleteScenario(id);
      setScenarios((prev) => prev.filter((s) => s.id !== id));
      if (editingId === id) setEditingId(null);
      setPendingDelete(null);
      setMessage("سناریو حذف شد");
    } catch (e) {
      setMessage(String(e));
    } finally {
      setDeletingId(null);
    }
  };

  const duplicateScenario = async (scenario: IntegrationScenario) => {
    setMessage("");
    setDuplicatingId(scenario.id);
    try {
      const raw = JSON.parse(JSON.stringify(scenario)) as IntegrationScenario;
      const copy = scenarioForSave(
        defaultScenario(
          {
            ...raw,
            id: newScenarioId(),
            label: `${scenario.label} (کپی)`,
            last_run_at: null,
            last_run_id: null,
          },
          k6Defaults,
        ),
        k6Defaults,
      );
      const saved = await api.createScenario(copy);
      const normalized = normalizeScenarioFromApi(saved);
      setAllScenarios((prev) => [normalized, ...prev.filter((s) => s.id !== normalized.id)]);
      setEditingId(normalized.id);
      setMessage(`سناریو «${normalized.label}» ساخته شد`);
    } catch (e) {
      setMessage(String(e));
    } finally {
      setDuplicatingId(null);
    }
  };

  const openForwardToK6 = (scenario: IntegrationScenario) => {
    setForwardSource(scenario);
    setForwardName(scenario.label?.trim() ?? "");
  };

  const closeForwardDialog = () => {
    if (forwardingId) return;
    setForwardSource(null);
    setForwardName("");
  };

  const confirmForwardToK6 = async () => {
    if (!forwardSource) return;
    const label = forwardName.trim();
    if (!label) return;
    setMessage("");
    setForwardingId(forwardSource.id);
    try {
      const raw = JSON.parse(JSON.stringify(forwardSource)) as IntegrationScenario;
      const copy = scenarioForSave(
        defaultScenario(
          {
            ...raw,
            id: newScenarioId(),
            label,
            run_mode: "k6",
            parallel: false,
            last_run_at: null,
            last_run_id: null,
            k6_vus: null,
            k6_duration: null,
            k6_run_mode: null,
            k6_workload_model: "closed",
          },
          k6Defaults,
        ),
        k6Defaults,
      );
      const saved = await api.createScenario(copy);
      const normalized = {
        ...normalizeScenarioFromApi(saved),
        ...resolveK6ScenarioFields(normalizeScenarioFromApi(saved), k6Defaults),
      };
      setAllScenarios((prev) => [normalized, ...prev.filter((s) => s.id !== normalized.id)]);
      setForwardSource(null);
      setForwardName("");
      setMessage(`سناریو «${normalized.label}» به k6 منتقل شد`);
      onForwardedToK6?.();
    } catch (e) {
      setMessage(String(e));
    } finally {
      setForwardingId(null);
    }
  };

  const runScenario = async (scenario: IntegrationScenario) => {
    const current =
      allScenariosRef.current.find((s) => s.id === scenario.id) ?? scenario;
    const hydrated = hydrateScenario(current, services, userId);
    const validationErrors = validateScenario(hydrated, services);
    if (validationErrors.length > 0) {
      setMessage(`قبل از اجرا: ${validationErrors.join(" · ")}`);
      setEditingId(scenario.id);
      return;
    }
    setRunningId(scenario.id);
    setMessage("");
    try {
      const saved = await saveScenario(current);
      if (!saved) return;
      const res = await api.runScenario(current.id);
      if (res.scenario) {
        setAllScenarios((prev) =>
          prev.map((s) => (s.id === scenario.id ? normalizeScenarioFromApi(res.scenario!) : s)),
        );
      }
      if (res.run) {
        onRunStarted?.(res.run, current.run_mode);
        setMessage("سناریو در حال اجراست — گزارش در نتایج");
      }
    } catch (e) {
      setMessage(String(e));
    } finally {
      setRunningId(null);
    }
  };

  if (loading) {
    return <div className="card text-slate-400">در حال بارگذاری سناریوها...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="card flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-sm text-slate-400">
            {mode === "k6"
              ? "سناریوهای بار با k6 — چند درخواست پشت‌سرهم"
              : "چند درخواست HTTP پشت‌سرهم با قوانین اعتبارسنجی"}
            {scenarios.length > 0 ? ` · ${scenarios.length} سناریو` : ""}
          </p>
        </div>
        <button type="button" className="btn-primary text-sm" onClick={() => void addScenario()}>
          ایجاد سناریو
        </button>
      </div>

      {message ? (
        <StatusBanner message={message} onDismiss={() => setMessage("")} />
      ) : null}

      {scenarios.length === 0 && (
        <div className="card space-y-3 text-center">
          <p className="text-slate-400">سناریو تعریف نشده</p>
          <button type="button" className="btn-primary" onClick={() => void addScenario()}>
            ایجاد اولین سناریو
          </button>
        </div>
      )}

      <div className="space-y-4">
        {scenarios.map((scenario) => {
          const open = editingId === scenario.id;
          const orderedSteps = [...scenario.steps].sort((a, b) => a.order - b.order);
          const linkedSetup = setups.find((s) => s.id === scenario.setup_id);
          const linkedToken = tokens.find((t) => t.id === scenario.token_id);

          return (
            <div key={scenario.id} className="card">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-white">{scenario.label}</span>
                    <span className="badge bg-emerald-500/20 text-emerald-200">
                      {runModeLabel(scenario.run_mode)}
                    </span>
                    {linkedSetup && (
                      <span className="badge bg-amber-500/15 text-amber-200 ring-1 ring-amber-500/25">
                        Setup: {linkedSetup.label || linkedSetup.id}
                      </span>
                    )}
                    {linkedToken && (
                      <span className="badge bg-violet-500/15 text-violet-200 ring-1 ring-violet-500/25">
                        Token: {linkedToken.label || linkedToken.id}
                      </span>
                    )}
                    {scenario.stop_on_failure && (
                      <span className="badge bg-rose-500/20 text-rose-200">توقف در خطا</span>
                    )}
                    {scenario.retry_max_attempts != null && scenario.retry_max_attempts > 0 && (
                      <span className="badge bg-sky-500/20 text-sky-200">
                        retry ×{scenario.retry_max_attempts}
                      </span>
                    )}
                  </div>
                  {scenario.description ? (
                    <p className="mt-2 text-sm text-slate-400">{scenario.description}</p>
                  ) : null}
                  {orderedSteps.length > 0 && !open && (
                    <ol className="mt-3 space-y-1 text-xs text-slate-400">
                      {orderedSteps.map((step, index) => {
                        const ep = findEndpoint(services, step.service_id, step.path, step.method);
                        return (
                          <li key={endpointKey(step.service_id, step.method, step.path)} dir="ltr">
                            {index + 1}. {stepDisplayLabel(step, ep)}
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <IconActionButton
                    title={runningId === scenario.id ? "در حال اجرا..." : "اجرای سناریو"}
                    variant="primary"
                    disabled={runningId === scenario.id}
                    onClick={() => runScenario(scenario)}
                  >
                    <IconPlay className={`h-4 w-4 ${runningId === scenario.id ? "animate-pulse" : ""}`} />
                  </IconActionButton>
                  <IconActionButton
                    title={open ? "بستن ویرایش" : "ویرایش"}
                    onClick={() => openScenarioEdit(scenario)}
                  >
                    {open ? <IconX className="h-4 w-4" /> : <IconPencil className="h-4 w-4" />}
                  </IconActionButton>
                  <IconActionButton
                    title="کپی سناریو"
                    disabled={duplicatingId === scenario.id}
                    onClick={() => duplicateScenario(scenario)}
                  >
                    <IconCopy className={`h-4 w-4 ${duplicatingId === scenario.id ? "animate-pulse" : ""}`} />
                  </IconActionButton>
                  {mode === "api_probe" && (
                    <IconActionButton
                      title="انتقال به سناریو k6"
                      disabled={forwardingId === scenario.id}
                      onClick={() => openForwardToK6(scenario)}
                    >
                      <IconForward
                        className={`h-4 w-4 ${forwardingId === scenario.id ? "animate-pulse" : ""}`}
                      />
                    </IconActionButton>
                  )}
                  <IconActionButton
                    title="حذف سناریو"
                    variant="danger"
                    onClick={() =>
                      setPendingDelete({
                        id: scenario.id,
                        label: scenario.label?.trim() || scenario.id,
                      })
                    }
                  >
                    <IconTrash className="h-4 w-4" />
                  </IconActionButton>
                </div>
              </div>

              {open && (
                <ScenarioWorkspace
                  mode={mode}
                  scenario={scenario}
                  services={services}
                  userId={userId}
                  k6Defaults={k6Defaults}
                  setups={setups}
                  tokens={tokens}
                  globalRules={globalRules}
                  contextVarsForStep={(stepIndex, steps) =>
                    buildStepContext(scenario, stepIndex, steps)
                  }
                  onExtractPreview={(stepId, vars) =>
                    saveStepExtractPreview(scenario.id, stepId, vars)
                  }
                  saving={savingId === scenario.id}
                  pickerServiceId={pickerServiceId}
                  onPickerServiceId={setPickerServiceId}
                  onChange={(patch) => updateScenarioInState(scenario.id, patch)}
                  onSave={() => {
                    const current =
                      allScenariosRef.current.find((s) => s.id === scenario.id) ?? scenario;
                    void saveScenario(current);
                  }}
                />
              )}
            </div>
          );
        })}
      </div>

      <AppDialog
        open={Boolean(forwardSource)}
        title="انتقال به سناریو k6"
        busy={Boolean(forwardingId)}
        onClose={closeForwardDialog}
        footer={
          <>
            <button
              type="button"
              className="btn-secondary"
              disabled={Boolean(forwardingId)}
              onClick={closeForwardDialog}
            >
              انصراف
            </button>
            <button
              type="button"
              className="btn-primary min-w-[6.5rem]"
              disabled={Boolean(forwardingId) || !forwardName.trim()}
              onClick={() => void confirmForwardToK6()}
            >
              {forwardingId ? "در حال انتقال..." : "انتقال"}
            </button>
          </>
        }
      >
        <label className="label" htmlFor="forward-k6-name">
          نام سناریو
        </label>
        <input
          id="forward-k6-name"
          className="input"
          autoFocus
          value={forwardName}
          disabled={Boolean(forwardingId)}
          onChange={(e) => setForwardName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void confirmForwardToK6();
            }
          }}
        />
      </AppDialog>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="حذف سناریو"
        description={
          pendingDelete ? (
            <>
              سناریو <span className="font-semibold text-[color:var(--app-fg)]">«{pendingDelete.label}»</span>{" "}
              حذف شود؟
            </>
          ) : null
        }
        confirmLabel="حذف"
        busy={Boolean(deletingId)}
        onCancel={() => {
          if (!deletingId) setPendingDelete(null);
        }}
        onConfirm={() => {
          if (pendingDelete) void removeScenario(pendingDelete.id);
        }}
      />
    </div>
  );
}
