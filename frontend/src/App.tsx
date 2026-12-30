import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, isRunActive, setUnauthorizedHandler, type PlatformUser } from "./api";
import LoginPage from "./components/LoginPage";
import AppShell, { type AppTab } from "./components/AppShell";
import SettingsPanel from "./components/SettingsPanel";
import SwaggerExplorer from "./components/SwaggerExplorer";
import ResultsPanel from "./components/ResultsPanel";
import UsersPanel from "./components/UsersPanel";
import TestRulesPanel from "./components/TestRulesPanel";
import SchedulesPanel from "./components/SchedulesPanel";
import CiCdPanel from "./components/CiCdPanel";
import ScenariosPanel from "./components/ScenariosPanel";
import SetupsPanel from "./components/SetupsPanel";
import UserGuidePanel from "./components/UserGuidePanel";
import type { SelectedEndpointRun } from "./lib/endpointKey";
import { endpointKey } from "./lib/endpointKey";
import { toRunApiConfig } from "./lib/apiConfig";
import { clearEndpointStorage, clearLegacyEndpointStorage } from "./lib/endpointStorage";
import { loadTestRules, saveTestRules } from "./lib/testRules";
import type { AppConfig, RunChildResult, RunSummary, ServiceInfo } from "./types";
import { type RunListFilters } from "./lib/runFilters";
import {
  mergeRunListFilters,
  readAppUrlState,
  writeAppUrlState,
} from "./lib/urlState";
import { mergePlaywrightConfig } from "./lib/playwrightDefaults";

type Tab = AppTab;

function upsertRun(runs: RunSummary[], updated: RunSummary): RunSummary[] {
  const idx = runs.findIndex((r) => r.run_id === updated.run_id);
  if (idx >= 0) {
    const next = [...runs];
    next[idx] = updated;
    return next;
  }
  return [updated, ...runs];
}

export default function App() {
  const [platformUser, setPlatformUser] = useState<PlatformUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState("");
  const [platformLoggingIn, setPlatformLoggingIn] = useState(false);
  const initialUrl = useMemo(() => readAppUrlState(), []);
  const [tab, setTab] = useState<Tab>(initialUrl.tab ?? "swagger");
  const [resultsFilters, setResultsFilters] = useState<RunListFilters>(() =>
    mergeRunListFilters(initialUrl.filters),
  );
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [services, setServices] = useState<ServiceInfo[]>([]);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [hasSession, setHasSession] = useState(false);
  const [playwrightVideoUrl, setPlaywrightVideoUrl] = useState<string | null>(null);
  const [playwrightLog, setPlaywrightLog] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [loggingIn, setLoggingIn] = useState(false);
  const [testingSwagger, setTestingSwagger] = useState(false);
  const [swaggerTestResult, setSwaggerTestResult] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [runningKey, setRunningKey] = useState<string | null>(null);
  const [runningBatch, setRunningBatch] = useState(false);
  const [runningProbe, setRunningProbe] = useState(false);
  const [runningContract, setRunningContract] = useState(false);
  const [runningContractKey, setRunningContractKey] = useState<string | null>(null);
  const [endpointContractResults, setEndpointContractResults] = useState<
    Record<string, RunChildResult>
  >({});
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const pollRef = useRef<number | null>(null);
  const pollMetaRef = useRef<{ contractKey?: string }>({});

  const refreshSession = useCallback(async () => {
    const s = await api.getSession();
    setHasSession(s.has_session);
    setPlaywrightVideoUrl(
      s.playwright_video_url ? `${s.playwright_video_url}?t=${Date.now()}` : null,
    );
    setPlaywrightLog(s.playwright_log ?? null);
  }, []);

  const loadRuns = useCallback(async () => {
    const r = await api.listRuns();
    setRuns(r.sort((a, b) => new Date(b.started_at).getTime() - new Date(a.started_at).getTime()));
  }, []);

  const loadAll = useCallback(async () => {
    let me: PlatformUser & { is_staff: boolean };
    try {
      me = await api.platformMe();
    } catch {
      setPlatformUser(null);
      return;
    }
    setPlatformUser(me);
    const [cfg, svc] = await Promise.all([
      api.getConfig(),
      api.listServices().catch(() => []),
    ]);
    const mergedAuthBase = {
      ...cfg,
      schemathesis: cfg.schemathesis ?? { max_examples: 20, request_timeout: 20 },
      api_probe: cfg.api_probe ?? { parallel_workers: 5, request_timeout: 20 },
    };
    const mergedPlaywright = mergePlaywrightConfig(mergedAuthBase);
    const authMode = cfg.auth?.mode ?? "keycloak";
    setConfig({
      ...cfg,
      schemathesis: cfg.schemathesis ?? { max_examples: 20, request_timeout: 20 },
      api_probe: cfg.api_probe ?? { parallel_workers: 5, request_timeout: 20 },
      auth: {
        ...cfg.auth,
        playwright: mergedPlaywright,
        playwright_profiles: {
          ...(cfg.auth?.playwright_profiles ?? {}),
          [authMode]: cfg.auth?.playwright_profiles?.[authMode] ?? mergedPlaywright,
        },
      },
    });
    setServices(svc);
    try {
      const remoteRules = await api.getApiRules();
      if (remoteRules.length > 0) {
        saveTestRules(me.id, remoteRules);
      } else {
        const local = loadTestRules(me.id);
        if (local.length > 0) {
          await api.saveApiRules(local);
        }
      }
    } catch {
      /* rules sync optional */
    }
    await loadRuns();
    await refreshSession();
  }, [loadRuns, refreshSession]);

  useEffect(() => {
    if (platformUser && !platformUser.is_staff && tab === "users") {
      setTab("swagger");
    }
  }, [platformUser, tab]);

  useEffect(() => {
    writeAppUrlState({ tab, filters: resultsFilters });
  }, [tab, resultsFilters]);

  const handleTabChange = useCallback((next: Tab) => {
    setMessage("");
    setTab(next);
  }, []);

  useEffect(() => {
    const onPopState = () => {
      const next = readAppUrlState();
      if (next.tab) setTab(next.tab);
      setResultsFilters(mergeRunListFilters(next.filters));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setPlatformUser(null);
      setConfig(null);
      setAuthError("نشست منقضی شده — لطفاً دوباره وارد سامانه شوید");
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        await loadAll();
      } catch {
        setPlatformUser(null);
      } finally {
        setAuthLoading(false);
      }
    })().catch((e) => setMessage(String(e)));
  }, [loadAll]);

  const stopPolling = useCallback(() => {
    if (pollRef.current != null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const startPolling = useCallback(
    (
      runId: string,
      kind: "single" | "batch" | "contract" | "probe",
      onDone?: (run: RunSummary) => void,
      meta?: { contractKey?: string },
    ) => {
      stopPolling();
      setActiveRunId(runId);
      pollMetaRef.current = meta ?? {};
      if (kind === "batch") setRunningBatch(true);
      if (kind === "probe") setRunningProbe(true);
      if (kind === "contract") {
        setRunningContract(true);
        if (meta?.contractKey) setRunningContractKey(meta.contractKey);
      }
      pollRef.current = window.setInterval(async () => {
        try {
          const run = await api.getRun(runId);
          setRuns((prev) => upsertRun(prev, run));
          const contractKey = pollMetaRef.current.contractKey;
          if (contractKey && run.children[0]) {
            setEndpointContractResults((prev) => ({
              ...prev,
              [contractKey]: run.children[0],
            }));
          }
          if (!isRunActive(run.status)) {
            stopPolling();
            setActiveRunId(null);
            setRunningKey(null);
            setRunningBatch(false);
            setRunningProbe(false);
            setRunningContract(false);
            setRunningContractKey(null);
            pollMetaRef.current = {};
            onDone?.(run);
          }
        } catch {
          /* ignore */
        }
      }, 1000);
    },
    [stopPolling],
  );

  useEffect(() => () => stopPolling(), [stopPolling]);

  const activeRunIds = useMemo(
    () => runs.filter((r) => isRunActive(r.status)).map((r) => r.run_id),
    [runs],
  );

  useEffect(() => {
    if (activeRunIds.length === 0) return;
    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const updates = await Promise.all(
            activeRunIds.map((id) => api.getRun(id).catch(() => null)),
          );
          setRuns((prev) => {
            let next = prev;
            for (const run of updates) {
              if (run) next = upsertRun(next, run);
            }
            return next;
          });
        } catch {
          /* ignore */
        }
      })();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeRunIds.join("|")]);

  const handleCancel = async (runId: string) => {
    try {
      const run = await api.cancelRun(runId);
      setRuns((prev) => upsertRun(prev, run));
      stopPolling();
      setActiveRunId(null);
      setRunningKey(null);
      setRunningBatch(false);
      setRunningProbe(false);
      setRunningContract(false);
      setRunningContractKey(null);
      setMessage("اجرا لغو شد");
    } catch (e) {
      setMessage(String(e));
    }
  };

  const handleDeleteSelected = async (runIds: string[]) => {
    try {
      await Promise.all(runIds.map((id) => api.deleteRun(id)));
      setRuns((prev) => prev.filter((r) => !runIds.includes(r.run_id)));
      if (activeRunId && runIds.includes(activeRunId)) {
        stopPolling();
        setActiveRunId(null);
        setRunningKey(null);
        setRunningBatch(false);
        setRunningProbe(false);
        setRunningContract(false);
        setRunningContractKey(null);
      }
      setMessage(`${runIds.length} گزارش حذف شد`);
    } catch (e) {
      setMessage(String(e));
      await loadRuns();
    }
  };

  const handleSave = async () => {
    if (!config) return;
    setSaving(true);
    setMessage("");
    try {
      const res = await api.saveConfig(config);
      const { cache_cleared, session_cleared, message, ...savedConfig } = res;
      setConfig(savedConfig as AppConfig);
      if (cache_cleared || session_cleared) {
        if (platformUser) clearEndpointStorage(platformUser.id);
        setServices([]);
      }
      setMessage(message || "تنظیمات ذخیره شد");
    } catch (e) {
      setMessage(String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleLogin = async () => {
    if (!config) return;
    setLoggingIn(true);
    setMessage("");
    try {
      const res = await api.loginKeycloak(true, config);
      setMessage(res.message);
      if (res.playwright_video_url) {
        setPlaywrightVideoUrl(`${res.playwright_video_url}?t=${Date.now()}`);
      }
      if (res.playwright_log) {
        setPlaywrightLog(res.playwright_log);
      }
      await refreshSession();
    } catch (e) {
      setMessage(String(e));
      if (e instanceof ApiError) {
        if (e.playwright_log) {
          setPlaywrightLog(e.playwright_log);
        }
        if (e.playwright_video_url) {
          setPlaywrightVideoUrl(`${e.playwright_video_url}?t=${Date.now()}`);
        }
      }
      await refreshSession();
    } finally {
      setLoggingIn(false);
    }
  };

  const handleClearSession = async () => {
    await api.clearSession();
    setHasSession(false);
    setPlaywrightVideoUrl(null);
    setPlaywrightLog(null);
    setMessage("سشن پاک شد");
  };

  const handleTestSwagger = async () => {
    if (!config) return;
    setTestingSwagger(true);
    setSwaggerTestResult("");
    setMessage("");
    try {
      const res = await api.testSwagger({ refresh_session: true, config });
      const preview =
        res.service_names.length > 0
          ? ` — ${res.service_names.slice(0, 5).join("، ")}${res.service_count > 5 ? "، ..." : ""}`
          : "";
      setSwaggerTestResult(
        `✓ ${res.message} (${res.http_status})${preview}`,
      );
      await refreshSession();
    } catch (e) {
      setSwaggerTestResult(`✗ ${String(e)}`);
    } finally {
      setTestingSwagger(false);
    }
  };

  const handleSync = async () => {
    if (!config) return;
    setSyncing(true);
    setMessage("");
    try {
      const saveRes = await api.saveConfig(config);
      const { cache_cleared, session_cleared, message, ...savedConfig } = saveRes;
      setConfig(savedConfig as AppConfig);
      if (cache_cleared || session_cleared) {
        if (platformUser) clearEndpointStorage(platformUser.id);
        setServices([]);
      }
      if (message) setMessage(message);

      const publicSwagger = /\/swagger\/index\.html(?:\?|$)/i.test(config.swagger_config_path);
      if (!publicSwagger && (config.keycloak.auto_login_k6 ?? config.keycloak.enabled)) {
        await api.loginKeycloak(true, config);
        await refreshSession();
      }
      const res = await api.syncSwagger(true, config);
      if (res.message) {
        setMessage(res.message);
      } else {
        setMessage(`دریافت شد: ${res.service_count} سرویس، ${res.total_endpoints} endpoint`);
      }
      const svc = await api.listServices();
      setServices(svc);
      setTab("swagger");
    } catch (e) {
      setMessage(String(e));
    } finally {
      setSyncing(false);
    }
  };

  const handleRunSingle = async (item: SelectedEndpointRun) => {
    const key = endpointKey(item.service_id, item.method, item.path);
    setRunningKey(key);
    setMessage("");
    try {
      if (config?.keycloak.auto_login_k6 ?? config?.keycloak.enabled) {
        await api.loginKeycloak(false);
      }
      const started = await api.runSingle({
        service_id: item.service_id,
        path: item.path,
        method: item.method,
        vus: item.vus,
        duration: item.duration,
        refresh_session: false,
        ...(item.api_config ? { api_config: toRunApiConfig(item.api_config) } : {}),
      });
      setRuns((prev) => upsertRun(prev, started));
      setTab("results");
      startPolling(started.run_id, "single", (run) => {
        setMessage(`تست ${item.method} ${item.path}: ${run.status}`);
      });
    } catch (e) {
      setMessage(String(e));
      setRunningKey(null);
    }
  };

  const handleRunSelectedProbe = async (items: SelectedEndpointRun[]) => {
    if (items.length === 0) {
      setMessage("حداقل یک API انتخاب کنید");
      return;
    }
    setRunningProbe(true);
    setMessage("");
    try {
      if (config?.keycloak.auto_login_k6 ?? config?.keycloak.enabled) {
        await api.loginKeycloak(false);
      }
      const started = await api.probeSelected({
        endpoints: items.map((item) => ({
          service_id: item.service_id,
          path: item.path,
          method: item.method,
          ...(item.api_config ? { api_config: toRunApiConfig(item.api_config) } : {}),
        })),
        refresh_session: false,
      });
      setRuns((prev) => upsertRun(prev, started));
      setTab("results");
      startPolling(started.run_id, "probe", (run) => {
        const ok = run.children.filter((c) => c.status === "completed").length;
        setMessage(`تست API انتخاب‌شده — ${ok}/${run.progress_total} موفق`);
      });
    } catch (e) {
      setMessage(String(e));
      setRunningProbe(false);
    }
  };

  const handleRunSelected = async (items: SelectedEndpointRun[]) => {
    if (items.length === 0) {
      setMessage("حداقل یک API انتخاب کنید");
      return;
    }
    setRunningBatch(true);
    setMessage("");
    try {
      if (config?.keycloak.auto_login_k6 ?? config?.keycloak.enabled) {
        await api.loginKeycloak(false);
      }
      const started = await api.runSelected({
        endpoints: items.map((item) => ({
          service_id: item.service_id,
          path: item.path,
          method: item.method,
          vus: item.vus,
          duration: item.duration,
          ...(item.api_config ? { api_config: toRunApiConfig(item.api_config) } : {}),
        })),
        refresh_session: true,
      });
      setRuns((prev) => upsertRun(prev, started));
      setTab("results");
      startPolling(started.run_id, "batch", (run) => {
        const ok = run.children.filter((c) => c.status === "completed").length;
        setMessage(`اجرای انتخاب‌شده پایان یافت — ${ok}/${run.progress_total} موفق`);
      });
    } catch (e) {
      setMessage(String(e));
      setRunningBatch(false);
    }
  };

  const handleRunSelectedContract = async (items: SelectedEndpointRun[]) => {
    if (items.length === 0) {
      setMessage("حداقل یک API انتخاب کنید");
      return;
    }
    setRunningContract(true);
    setRunningContractKey(null);
    setMessage("");
    try {
      if (config?.keycloak.auto_login_schemathesis ?? config?.keycloak.enabled) {
        await api.loginKeycloak(false);
      }
      const started = await api.runContractSelected({
        endpoints: items.map((item) => ({
          service_id: item.service_id,
          path: item.path,
          method: item.method,
        })),
        refresh_session: false,
      });
      setRuns((prev) => upsertRun(prev, started));
      setTab("results");
      startPolling(started.run_id, "contract", (run) => {
        const ok = run.children.filter(
          (c) => c.status === "completed" && c.contract_failed === 0,
        ).length;
        setMessage(`Schemathesis انتخاب‌شده — ${ok}/${run.progress_total} بدون یافته`);
      });
    } catch (e) {
      setMessage(String(e));
      setRunningContract(false);
    }
  };

  const handleRunEndpointContract = async (item: SelectedEndpointRun) => {
    const key = endpointKey(item.service_id, item.method, item.path);
    setRunningContractKey(key);
    setMessage("");
    try {
      if (config?.keycloak.auto_login_schemathesis ?? config?.keycloak.enabled) {
        await api.loginKeycloak(false);
      }
      const started = await api.runContractEndpoint({
        service_id: item.service_id,
        path: item.path,
        method: item.method,
        refresh_session: false,
      });
      setRuns((prev) => upsertRun(prev, started));
      if (started.children[0]) {
        setEndpointContractResults((prev) => ({
          ...prev,
          [key]: started.children[0],
        }));
      }
      startPolling(
        started.run_id,
        "contract",
        (run) => {
          const child = run.children[0];
          setMessage(
            `Schemathesis ${item.method} ${item.path}: ${child.contract_passed} pass / ${child.contract_failed} fail`,
          );
        },
        { contractKey: key },
      );
    } catch (e) {
      setMessage(String(e));
      setRunningContractKey(null);
    }
  };

  const handlePlatformLogin = async (username: string, password: string) => {
    setPlatformLoggingIn(true);
    setAuthError("");
    try {
      const res = await api.platformLogin(username, password);
      clearLegacyEndpointStorage();
      setPlatformUser(res.user);
      setAuthLoading(true);
      await loadAll();
    } catch (e) {
      setAuthError(String(e));
      setPlatformUser(null);
    } finally {
      setPlatformLoggingIn(false);
      setAuthLoading(false);
    }
  };

  const handlePlatformLogout = async () => {
    const uid = platformUser?.id;
    await api.platformLogout();
    if (uid != null) clearEndpointStorage(uid);
    clearLegacyEndpointStorage();
    setPlatformUser(null);
    setConfig(null);
    setServices([]);
    setRuns([]);
  };

  if (authLoading) {
    return (
      <div className="app-shell-bg flex min-h-screen items-center justify-center text-slate-500">
        در حال بارگذاری...
      </div>
    );
  }

  if (!platformUser) {
    return (
      <LoginPage onLogin={handlePlatformLogin} error={authError} loading={platformLoggingIn} />
    );
  }

  if (!config) {
    return (
      <div className="app-shell-bg flex min-h-screen items-center justify-center text-slate-500">
        در حال بارگذاری...
      </div>
    );
  }

  return (
    <AppShell
      tab={tab}
      onTabChange={handleTabChange}
      username={platformUser.username}
      isStaff={Boolean(platformUser.is_staff)}
      message={message}
      onDismissMessage={() => setMessage("")}
      onLogout={handlePlatformLogout}
    >
      {tab === "settings" ? (
        <SettingsPanel
          config={config}
          onChange={setConfig}
          onSave={handleSave}
          onLogin={handleLogin}
          onTestSwagger={handleTestSwagger}
          onClearSession={handleClearSession}
          hasSession={hasSession}
          saving={saving}
          loggingIn={loggingIn}
          testingSwagger={testingSwagger}
          swaggerTestResult={swaggerTestResult}
          playwrightVideoUrl={playwrightVideoUrl}
          playwrightLog={playwrightLog}
        />
      ) : null}

      <div className={tab === "swagger" ? undefined : "hidden"}>
        <SwaggerExplorer
          userId={platformUser.id}
          services={services}
          loading={false}
          syncing={syncing}
          defaultK6={{ vus: config.k6.vus, duration: config.k6.duration }}
          onSync={handleSync}
          onGoSettings={() => handleTabChange("settings")}
          onRunSingle={handleRunSingle}
          onRunSelected={handleRunSelected}
          onRunSelectedProbe={handleRunSelectedProbe}
          onRunSelectedContract={handleRunSelectedContract}
          onRunEndpointContract={handleRunEndpointContract}
          onCancel={() => activeRunId && handleCancel(activeRunId)}
          runningKey={runningKey}
          runningBatch={runningBatch}
          runningProbe={runningProbe}
          runningContract={runningContract}
          runningContractKey={runningContractKey}
          activeRunId={activeRunId}
          endpointContractResults={endpointContractResults}
        />
      </div>

      {tab === "api-rules" ? (
        <TestRulesPanel userId={platformUser.id} services={services} />
      ) : null}

      {tab === "setups" ? (
        <SetupsPanel
          userId={platformUser.id}
          services={services}
          onRunStarted={(run) => {
            setRuns((prev) => upsertRun(prev, run));
            setTab("results");
            if (isRunActive(run.status)) {
              startPolling(run.run_id, "probe", (finished) => {
                setMessage(`Setup: ${finished.label} — ${finished.status}`);
              });
            } else {
              setMessage(`Setup: ${run.label} — ${run.status}`);
            }
          }}
        />
      ) : null}

      {tab === "scenarios-api" ? (
        <ScenariosPanel
          mode="api_probe"
          userId={platformUser.id}
          services={services}
          k6Defaults={config.k6}
          onForwardedToK6={() => handleTabChange("scenarios-k6")}
          onRunStarted={(run, runMode) => {
            setRuns((prev) => upsertRun(prev, run));
            setTab("results");
            if (isRunActive(run.status)) {
              const kind = runMode === "k6" ? "batch" : "probe";
              startPolling(run.run_id, kind, (finished) => {
                setMessage(`سناریو: ${finished.label} — ${finished.status}`);
              });
            } else {
              setMessage(`سناریو: ${run.label} — ${run.status}`);
            }
          }}
        />
      ) : null}

      {tab === "scenarios-k6" ? (
        <ScenariosPanel
          mode="k6"
          userId={platformUser.id}
          services={services}
          k6Defaults={config.k6}
          onRunStarted={(run) => {
            setRuns((prev) => upsertRun(prev, run));
            setTab("results");
            if (isRunActive(run.status)) {
              startPolling(run.run_id, "batch", (finished) => {
                setMessage(`سناریو k6: ${finished.label} — ${finished.status}`);
              });
            } else {
              setMessage(`سناریو k6: ${run.label} — ${run.status}`);
            }
          }}
        />
      ) : null}

      {tab === "schedules" ? (
        <SchedulesPanel
          onAutoRunDetected={() => {
            void loadRuns();
          }}
          onRunStarted={(run) => {
            setRuns((prev) => upsertRun(prev, run));
            setTab("results");
            if (isRunActive(run.status)) {
              startPolling(run.run_id, "probe", (finished) => {
                setMessage(`وظیفه: ${finished.label} — ${finished.status}`);
              });
            } else {
              setMessage(`وظیفه: ${run.label} — ${run.status}`);
            }
          }}
        />
      ) : null}

      {tab === "cicd" ? <CiCdPanel /> : null}

      {tab === "results" ? (
        <ResultsPanel
          runs={runs}
          activeRunId={activeRunId}
          filters={resultsFilters}
          onFiltersChange={setResultsFilters}
          onRefresh={loadRuns}
          onCancel={handleCancel}
          onDeleteSelected={handleDeleteSelected}
          onGoApis={() => handleTabChange("swagger")}
          grafanaUrl={config.grafana_url}
        />
      ) : null}

      {tab === "users" && platformUser.is_staff ? (
        <UsersPanel currentUserId={platformUser.id} />
      ) : null}

      {tab === "guide" ? <UserGuidePanel /> : null}
    </AppShell>
  );
}
