import { useEffect, useState } from "react";
import { api } from "../api";
import {
  defaultSchedule,
  describeSchedule,
  formatCountdown,
  formatServerClock,
  formatServerDateTime,
  normalizeSchedules,
  timingByJobId,
  type ScheduleJob,
  type ScheduleStatus,
} from "../lib/schedules";
import SchedulePresetEditor from "./SchedulePresetEditor";
import IconActionButton from "./IconActionButton";
import { ConfirmDialog } from "./AppDialog";
import { IconPencil, IconPlay, IconTrash, IconX } from "./NavIcons";
import { normalizeScenarioFromApi, runModeLabel, type IntegrationScenario } from "../lib/scenarios";
import { normalizeSetupFromApi, type IntegrationSetup } from "../lib/setups";
import { buildResultsUrl } from "../lib/urlState";
import type { RunSummary } from "../types";
import StatusBanner from "./StatusBanner";

function copyText(text: string, onDone?: (ok: boolean) => void) {
  void navigator.clipboard.writeText(text).then(
    () => onDone?.(true),
    () => onDone?.(false),
  );
}

interface Props {
  onRunStarted?: (run: RunSummary) => void;
  onAutoRunDetected?: () => void;
}

export default function SchedulesPanel({ onRunStarted, onAutoRunDetected }: Props) {
  const [jobs, setJobs] = useState<ScheduleJob[]>([]);
  const [scenarios, setScenarios] = useState<IntegrationScenario[]>([]);
  const [setups, setSetups] = useState<IntegrationSetup[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [status, setStatus] = useState<ScheduleStatus | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; label: string } | null>(null);
  const [deleting, setDeleting] = useState(false);

  const refreshStatus = async () => {
    try {
      const next = await api.scheduleStatus();
      setStatus(next);
      if (next.jobs_meta?.length) {
        setJobs((prev) => {
          let changed = false;
          const merged = prev.map((job) => {
            const meta = next.jobs_meta?.find((m) => m.id === job.id);
            if (!meta) return job;
            if (meta.last_run_at && meta.last_run_at !== job.last_run_at) {
              changed = true;
            }
            return {
              ...job,
              last_run_at: meta.last_run_at ?? job.last_run_at,
              last_status: meta.last_status ?? job.last_status,
            };
          });
          if (changed) {
            void api.listSchedules().then((data) => setJobs(normalizeSchedules(data))).catch(() => undefined);
            onAutoRunDetected?.();
          }
          return merged;
        });
      }
    } catch {
      // Live status is optional; do not break the main UI on error

    }
  };

  useEffect(() => {
    void refreshStatus();
    const timer = window.setInterval(() => {
      void refreshStatus();
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const load = async () => {
    setLoading(true);
    try {
      const [scheduleData, scenarioData, setupsData] = await Promise.all([
        api.listSchedules(),
        api.listScenarios(),
        api.listSetups(),
      ]);
      setJobs(normalizeSchedules(scheduleData));
      setScenarios(scenarioData.map(normalizeScenarioFromApi));
      setSetups(setupsData.map(normalizeSetupFromApi));
    } catch (e) {
      setMessage(String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load().catch(() => undefined);
  }, []);

  const updateJobInState = (jobId: string, patch: Partial<ScheduleJob>) => {
    setJobs((prev) => prev.map((j) => (j.id === jobId ? { ...j, ...patch } : j)));
  };

  const saveJob = async (job: ScheduleJob) => {
    setMessage("");
    try {
      const exists = jobs.some((j) => j.id === job.id);
      const saved = exists
        ? await api.updateSchedule(job.id, job)
        : await api.createSchedule(job);
      const normalized = normalizeSchedules([saved])[0] ?? saved;
      setJobs((prev) => {
        const idx = prev.findIndex((j) => j.id === normalized.id);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = normalized;
          return copy;
        }
        return [normalized, ...prev];
      });
      setMessage("وظیفه ذخیره شد");
      return normalized;
    } catch (e) {
      setMessage(String(e));
      return null;
    }
  };

  const addJob = async () => {
    const job = defaultSchedule();
    setMessage("");
    try {
      const saved = await api.createSchedule(job);
      const normalized = normalizeSchedules([saved])[0] ?? saved;
      setJobs((prev) => [normalized, ...prev]);
      setEditingId(normalized.id);
    } catch (e) {
      setMessage(String(e));
    }
  };

  const removeJob = async (id: string) => {
    setMessage("");
    setDeleting(true);
    try {
      await api.deleteSchedule(id);
      setJobs((prev) => prev.filter((j) => j.id !== id));
      if (editingId === id) setEditingId(null);
      setPendingDelete(null);
      setMessage("وظیفه حذف شد");
    } catch (e) {
      setMessage(String(e));
    } finally {
      setDeleting(false);
    }
  };

  const runNow = async (job: ScheduleJob) => {
    if (job.scenario_ids.length === 0) {
      setMessage("حداقل یک سناریو انتخاب کنید");
      return;
    }
    setRunningId(job.id);
    setMessage("");
    try {
      const res = await api.runScheduleNow(job);
      if (res.job) {
        const normalized = normalizeSchedules([res.job])[0];
        if (normalized) {
          setJobs((prev) => prev.map((j) => (j.id === job.id ? normalized : j)));
        }
      }
      if (res.run) {
        onRunStarted?.(res.run);
        const count = Number(res.result?.scenario_count ?? job.scenario_ids.length);
        const done = res.result?.status === "completed" || res.result?.status === "partial";
        const runHint = res.run_id ? ` · run: ${res.run_id}` : "";
        setMessage(
          (count > 1
            ? done
              ? `${count} سناریو به ترتیب اجرا شد — نتایج در بخش گزارش`
              : `${count} سناریو در صف اجرای ترتیبی — نتایج در بخش گزارش`
            : done
              ? "سناریو اجرا شد — نتایج در بخش گزارش"
              : "گزارش در بخش نتایج ثبت شد — در حال اجرا") + runHint,
        );
      } else if (res.result?.status === "skipped") {
        setMessage(String(res.result.message || "سناریوی معتبر نیست"));
      } else {
        setMessage("اجرا شروع شد");
      }
    } catch (e) {
      setMessage(String(e));
    } finally {
      setRunningId(null);
    }
  };

  const toggleSetup = (jobId: string, setupId: string, checked: boolean) => {
    const job = jobs.find((j) => j.id === jobId);
    if (!job) return;
    const nextIds = checked
      ? [...job.setup_ids, setupId]
      : job.setup_ids.filter((id) => id !== setupId);
    updateJobInState(jobId, { setup_ids: nextIds });
  };

  const selectAllSetups = (jobId: string) => {
    updateJobInState(jobId, { setup_ids: setups.map((s) => s.id) });
  };

  const clearAllSetups = (jobId: string) => {
    updateJobInState(jobId, { setup_ids: [] });
  };

  const toggleScenario = (jobId: string, scenarioId: string, checked: boolean) => {
    const job = jobs.find((j) => j.id === jobId);
    if (!job) return;
    const nextIds = checked
      ? [...job.scenario_ids, scenarioId]
      : job.scenario_ids.filter((id) => id !== scenarioId);
    updateJobInState(jobId, { scenario_ids: nextIds });
  };

  const selectAllScenarios = (jobId: string) => {
    updateJobInState(jobId, { scenario_ids: scenarios.map((s) => s.id) });
  };

  const clearAllScenarios = (jobId: string) => {
    updateJobInState(jobId, { scenario_ids: [] });
  };

  if (loading) {
    return <div className="card text-slate-400">در حال بارگذاری وظایف...</div>;
  }

  const timingMap = timingByJobId(status);
  const serverTz = status?.timezone ?? "Asia/Tehran";

  return (
    <div className="space-y-6">
      <div className="card flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-sm text-slate-400">اجرای خودکار سناریوها در زمان مشخص</p>
          <p className="mt-1 text-xs text-slate-500">
            زمان سرور:{" "}
            <span className="font-mono text-slate-400" dir="ltr">
              {status ? formatServerClock(status.now, serverTz) : "—"}
            </span>
            <span className="mx-1.5 text-slate-600">·</span>
            {serverTz}
            {status ? (
              <>
                <span className="mx-1.5 text-slate-600">·</span>
                بررسی هر {status.tick_seconds} ثانیه
              </>
            ) : null}
          </p>
        </div>
        <button type="button" className="btn-primary text-sm" onClick={addJob}>
          وظیفه جدید
        </button>
      </div>

      {message ? (
        <StatusBanner message={message} onDismiss={() => setMessage("")} />
      ) : null}

      {jobs.length === 0 && (
        <div className="card space-y-3 text-center">
          <p className="text-slate-400">هنوز وظیفه‌ای تعریف نشده</p>
          <button type="button" className="btn-primary" onClick={addJob}>
            ایجاد اولین وظیفه
          </button>
        </div>
      )}

      <div className="space-y-4">
        {jobs.map((job) => {
          const open = editingId === job.id;
          const selectedSetupIds = new Set(job.setup_ids);
          const allSetupsSelected = setups.length > 0 && selectedSetupIds.size === setups.length;
          const selectedIds = new Set(job.scenario_ids);
          const allSelected = scenarios.length > 0 && selectedIds.size === scenarios.length;
          const timing = timingMap.get(job.id);
          const remainingMs = timing?.ms_until ?? null;
          const nextRunIso = timing?.next_run_at ?? null;

          return (
            <div key={job.id} className="card">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={job.enabled}
                        onChange={(e) => {
                          const next = { ...job, enabled: e.target.checked };
                          updateJobInState(job.id, { enabled: e.target.checked });
                          saveJob(next).catch(() => undefined);
                        }}
                        className="h-4 w-4 rounded"
                      />
                      <span className="font-semibold text-white">{job.label}</span>
                    </label>
                    <span className="badge bg-white/5 text-slate-300">
                      {describeSchedule(job.cron)}
                    </span>
                  </div>
                  <div
                    className="mt-2 inline-flex items-center gap-2 rounded-xl border border-white/10 bg-black/30 px-3 py-1.5 font-mono text-sm text-slate-200"
                    dir="ltr"
                    title="شناسه وظیفه برای CI/CD"
                  >
                    <span className="text-slate-500">id:</span>
                    <span className="font-semibold text-cyan-100">{job.id}</span>
                    <button
                      type="button"
                      className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-0.5 text-xs font-sans text-cyan-200 hover:bg-cyan-500/20"
                      onClick={() => copyText(job.id, (ok) => setMessage(ok ? "شناسه وظیفه کپی شد" : "کپی ناموفق"))}
                    >
                      کپی
                    </button>
                  </div>
                  <p className="mt-2 text-xs text-slate-500">
                    {job.scenario_ids.length} سناریو
                    {job.setup_ids.length > 0 ? ` · ${job.setup_ids.length} Setup` : ""}
                    {job.enabled && nextRunIso && remainingMs != null ? (
                      <>
                        {" · "}
                        <span className="text-shahab-100">
                          اجرای بعدی: {formatServerDateTime(nextRunIso, serverTz)}
                        </span>
                        {" · "}
                        <span className={timing?.is_due ? "text-amber-300" : "text-cyan-200"}>
                          {timing?.is_due ? "در حال انتظار برای اجرا" : `${formatCountdown(remainingMs)} مانده`}
                        </span>
                      </>
                    ) : !job.enabled ? (
                      " · غیرفعال"
                    ) : null}
                    {job.last_result?.run_id ? (
                      <>
                        {" · "}
                        <a
                          className="text-cyan-300 hover:underline"
                          href={buildResultsUrl(String(job.last_result.run_id))}
                        >
                          نتیجه آخرین اجرا
                        </a>
                      </>
                    ) : null}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <IconActionButton
                    title={runningId === job.id ? "در حال اجرا..." : "اجرا الان"}
                    variant="primary"
                    disabled={runningId === job.id}
                    onClick={() => {
                      const current = jobs.find((j) => j.id === job.id) ?? job;
                      runNow(current);
                    }}
                  >
                    <IconPlay className={`h-4 w-4 ${runningId === job.id ? "animate-pulse" : ""}`} />
                  </IconActionButton>
                  <IconActionButton
                    title={open ? "بستن ویرایش" : "ویرایش"}
                    onClick={() => setEditingId(open ? null : job.id)}
                  >
                    {open ? <IconX className="h-4 w-4" /> : <IconPencil className="h-4 w-4" />}
                  </IconActionButton>
                  <IconActionButton
                    title="حذف وظیفه"
                    variant="danger"
                    onClick={() =>
                      setPendingDelete({
                        id: job.id,
                        label: job.label?.trim() || job.id,
                      })
                    }
                  >
                    <IconTrash className="h-4 w-4" />
                  </IconActionButton>
                </div>
              </div>

              {open && (
                <div className="mt-4 space-y-4 border-t border-white/5 pt-4">
                  <div className="grid gap-4 lg:grid-cols-2">
                    <div>
                      <label className="label">نام وظیفه</label>
                      <input
                        className="input"
                        value={job.label}
                        onChange={(e) => updateJobInState(job.id, { label: e.target.value })}
                      />
                    </div>
                    <div className="flex items-end">
                      <button
                        type="button"
                        className="btn-primary w-full"
                        onClick={() => {
                          const current = jobs.find((j) => j.id === job.id);
                          if (current) saveJob(current).catch(() => undefined);
                        }}
                      >
                        ذخیره
                      </button>
                    </div>
                  </div>

                  <SchedulePresetEditor
                    jobId={job.id}
                    cron={job.cron}
                    onChange={(cron) => updateJobInState(job.id, { cron })}
                    nextRunHint={
                      job.enabled && nextRunIso && remainingMs != null
                        ? `اجرای بعدی (سرور): ${formatServerDateTime(nextRunIso, serverTz)} — ${
                            timing?.is_due
                              ? "الان باید اجرا شود"
                              : `${formatCountdown(remainingMs)} مانده`
                          }`
                        : null
                    }
                  />

                  <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-violet-500/20 bg-violet-500/5 p-3">
                    <input
                      type="checkbox"
                      checked={job.login_before_run}
                      onChange={(e) =>
                        updateJobInState(job.id, { login_before_run: e.target.checked })
                      }
                      className="mt-0.5 h-4 w-4 rounded"
                    />
                    <span className="text-sm leading-6 text-slate-200">
                      <span className="font-medium text-white">ورود و سشن قبل از اجرا</span>
                      <span className="mt-1 block text-xs text-slate-400">
                        با تنظیمات صفحه «ورود و سشن» ابتدا لاگین انجام می‌شود، سپس Setup و سناریوها
                        به ترتیب فعلی اجرا می‌شوند.
                      </span>
                    </span>
                  </label>

                  <div>
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <label className="label mb-0">Setup (قبل از سناریوها)</label>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          className="btn-secondary px-3 py-1 text-xs"
                          disabled={allSetupsSelected || setups.length === 0}
                          onClick={() => selectAllSetups(job.id)}
                        >
                          انتخاب همه
                        </button>
                        <button
                          type="button"
                          className="btn-secondary px-3 py-1 text-xs"
                          disabled={job.setup_ids.length === 0}
                          onClick={() => clearAllSetups(job.id)}
                        >
                          حذف همه
                        </button>
                      </div>
                    </div>
                    <p className="mb-2 text-[11px] text-slate-500">
                      Setupهای انتخاب‌شده یک‌بار قبل از اجرای سناریوها run می‌شوند؛ متغیرها در
                      سناریوهای API با <code className="text-cyan-200">{`{{name}}`}</code> در دسترس‌اند.
                    </p>
                    {setups.length === 0 ? (
                      <p className="text-sm text-slate-500">
                        ابتدا در بخش «سناریو API → Setup» یک Setup بسازید.
                      </p>
                    ) : (
                      <div className="max-h-48 space-y-1 overflow-y-auto rounded-xl border border-amber-500/15 bg-amber-500/5 p-3">
                        {setups.map((setup) => {
                          const checked = selectedSetupIds.has(setup.id);
                          return (
                            <label
                              key={setup.id}
                              className={`flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 hover:bg-white/5 ${
                                checked ? "bg-amber-500/10" : ""
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) => toggleSetup(job.id, setup.id, e.target.checked)}
                                className="h-4 w-4 rounded"
                              />
                              <span className="min-w-0 flex-1 text-sm text-white">
                                {setup.label || setup.id}
                              </span>
                              <span className="text-xs text-slate-500">{setup.steps.length} step</span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div>
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <label className="label mb-0">سناریوهای انتخاب‌شده</label>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          className="btn-secondary px-3 py-1 text-xs"
                          disabled={allSelected || scenarios.length === 0}
                          onClick={() => selectAllScenarios(job.id)}
                        >
                          انتخاب همه
                        </button>
                        <button
                          type="button"
                          className="btn-secondary px-3 py-1 text-xs"
                          disabled={job.scenario_ids.length === 0}
                          onClick={() => clearAllScenarios(job.id)}
                        >
                          حذف همه
                        </button>
                      </div>
                    </div>
                    {scenarios.length === 0 ? (
                      <p className="text-sm text-slate-500">
                        ابتدا در منو «سناریو API» یا «سناریو k6» یک سناریو بسازید.
                      </p>
                    ) : (
                      <div className="max-h-64 space-y-1 overflow-y-auto rounded-xl border border-white/5 p-3">
                        {scenarios.map((scenario) => {
                          const checked = selectedIds.has(scenario.id);
                          return (
                            <label
                              key={scenario.id}
                              className={`flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 hover:bg-white/5 ${
                                checked ? "bg-shahab-500/10" : ""
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) =>
                                  toggleScenario(job.id, scenario.id, e.target.checked)
                                }
                                className="h-4 w-4 rounded"
                              />
                              <span className="min-w-0 flex-1 text-sm text-white">
                                {scenario.label}
                              </span>
                              <span className="badge bg-emerald-500/20 text-emerald-200">
                                {runModeLabel(scenario.run_mode)}
                              </span>
                              <span className="text-xs text-slate-500">
                                {scenario.steps.length} step
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {job.last_result && (
                    <div>
                      <label className="label">نتیجه آخرین اجرا</label>
                      <pre
                        className="max-h-40 overflow-auto rounded-xl bg-black/40 p-3 text-xs text-slate-300"
                        dir="ltr"
                      >
                        {JSON.stringify(job.last_result, null, 2)}
                      </pre>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="حذف وظیفه"
        description={
          pendingDelete ? (
            <>
              وظیفه{" "}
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
          if (pendingDelete) void removeJob(pendingDelete.id);
        }}
      />
    </div>
  );
}
