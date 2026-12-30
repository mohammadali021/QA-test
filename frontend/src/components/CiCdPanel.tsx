import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "../api";
import { buildResultsUrl } from "../lib/urlState";
import { buildGitLabCiSnippet, buildPipelineSample } from "../lib/cicdPipeline";
import { normalizeSchedules, type ScheduleJob } from "../lib/schedules";
import StatusBanner from "./StatusBanner";
import { ConfirmDialog } from "./AppDialog";

interface ApiKeyRecord {
  id: string;
  label: string;
  prefix: string;
  key?: string;
  created_at?: string | null;
  last_used_at?: string | null;
}

interface RunResponse {
  status: string;
  run_id?: string;
  run?: { run_id?: string; status?: string };
  result?: { status?: string; run_id?: string };
}

function copyText(text: string, onDone?: (ok: boolean) => void) {
  void navigator.clipboard.writeText(text).then(
    () => onDone?.(true),
    () => onDone?.(false),
  );
}

function apiBaseUrl(): string {
  const env = import.meta.env.VITE_API_URL || "";
  if (env) return env.replace(/\/$/, "");
  return window.location.origin.replace(/\/$/, "");
}

function buildCurl(scheduleId: string, apiKey: string): string {
  const base = apiBaseUrl();
  const sid = scheduleId.trim() || "SCHEDULE_ID";
  return `curl -X POST \\
  -H "Authorization: Bearer ${apiKey}" \\
  -H "Content-Type: application/json" \\
  "${base}/api/schedules/${sid}/run-now"`;
}

function buildStatusCurl(runId: string, apiKey: string): string {
  const base = apiBaseUrl();
  const rid = runId.trim() || "RUN_ID";
  return `curl \\
  -H "Authorization: Bearer ${apiKey}" \\
  "${base}/api/cicd/runs/${rid}/status"`;
}

function buildReportCurl(runId: string, apiKey: string, reportUrl?: string): string {
  const base = apiBaseUrl();
  const rid = runId.trim() || "RUN_ID";
  const params = new URLSearchParams({ format: "full" });
  if (reportUrl?.trim()) {
    params.set("report_url", reportUrl.trim());
  }
  return `curl \\
  -H "Authorization: Bearer ${apiKey}" \\
  "${base}/api/cicd/runs/${rid}/report?${params.toString()}"`;
}

function outcomeLabel(outcome: string): string {
  switch (outcome) {
    case "pass":
      return "موفق (pass)";
    case "fail":
      return "ناموفق (fail)";
    case "running":
      return "در حال اجرا";
    case "cancelled":
      return "لغو شده";
    default:
      return outcome || "—";
  }
}

interface RunStatusResponse {
  run_id: string;
  active: boolean;
  finished: boolean;
  status: string;
  outcome: string;
  label?: string;
  run_type?: string;
  started_at?: string;
  finished_at?: string | null;
  elapsed_seconds?: number | null;
}

interface RunReportResponse extends RunStatusResponse {
  report_format?: string;
  report_text?: string;
  report_text_sms?: string;
  report_text_full?: string;
  report_lines?: string[];
  report_url?: string;
  summary?: Record<string, unknown>;
}

function firstStoredKey(keys: ApiKeyRecord[]): string {
  return keys.find((item) => item.key?.trim())?.key?.trim() ?? "";
}

function SectionToggle({
  title,
  summary,
  open,
  onToggle,
  actions,
}: {
  title: string;
  summary: string;
  open: boolean;
  onToggle: () => void;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <button
        type="button"
        className="flex items-center gap-2 text-sm font-semibold text-white hover:text-shahab-100"
        onClick={onToggle}
      >
        <span className="text-slate-500">{open ? "▼" : "◀"}</span>
        {title}
      </button>
      {open ? actions : <span className="text-xs text-slate-500">{summary}</span>}
    </div>
  );
}

export default function CiCdPanel() {
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [schedules, setSchedules] = useState<ScheduleJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [scheduleId, setScheduleId] = useState("");
  const [running, setRunning] = useState(false);
  const [creatingKey, setCreatingKey] = useState(false);
  const [lastRunId, setLastRunId] = useState("");
  const [lastStatus, setLastStatus] = useState("");
  const [lastResponse, setLastResponse] = useState<RunResponse | null>(null);
  const [checkRunId, setCheckRunId] = useState("");
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [statusResponse, setStatusResponse] = useState<RunStatusResponse | null>(null);
  const [apiKeyOpen, setApiKeyOpen] = useState(false);
  const [runJobOpen, setRunJobOpen] = useState(false);
  const [statusCheckOpen, setStatusCheckOpen] = useState(false);
  const [reportCheckOpen, setReportCheckOpen] = useState(false);
  const [pipelineOpen, setPipelineOpen] = useState(false);
  const [checkingReport, setCheckingReport] = useState(false);
  const [pendingRevokeId, setPendingRevokeId] = useState<string | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [reportResponse, setReportResponse] = useState<RunReportResponse | null>(null);
  const [reportFormat, setReportFormat] = useState<"sms" | "full">("full");

  const activeApiKey = useMemo(
    () => apiKeyInput.trim() || firstStoredKey(keys),
    [apiKeyInput, keys],
  );

  const curlCommand = useMemo(
    () => buildCurl(scheduleId, activeApiKey),
    [scheduleId, activeApiKey],
  );

  const statusCurlCommand = useMemo(
    () => buildStatusCurl(checkRunId || lastRunId, activeApiKey),
    [checkRunId, lastRunId, activeApiKey],
  );

  const reportCurlCommand = useMemo(() => {
    const rid = checkRunId || lastRunId;
    const reportUrl = rid ? buildResultsUrl(rid) : "";
    return buildReportCurl(rid, activeApiKey, reportUrl);
  }, [checkRunId, lastRunId, activeApiKey]);

  const pipelineSample = useMemo(
    () => buildPipelineSample(apiBaseUrl(), activeApiKey, scheduleId, window.location.origin),
    [activeApiKey, scheduleId],
  );

  const gitlabCiSnippet = useMemo(
    () => buildGitLabCiSnippet(scheduleId, window.location.origin, apiBaseUrl()),
    [scheduleId],
  );

  const load = async () => {
    setLoading(true);
    try {
      const [keyRows, scheduleRows] = await Promise.all([
        api.listApiKeys(),
        api.listSchedules(),
      ]);
      setKeys(keyRows);
      const normalized = normalizeSchedules(scheduleRows);
      setSchedules(normalized);
      if (!scheduleId && normalized[0]?.id) {
        setScheduleId(normalized[0].id);
      }
      if (!apiKeyInput.trim()) {
        const stored = firstStoredKey(keyRows);
        if (stored) setApiKeyInput(stored);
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

  const createKey = async () => {
    setCreatingKey(true);
    setMessage("");
    try {
      const res = await api.createApiKey("CI/CD");
      setApiKeyInput(res.key);
      setKeys((prev) => [res.record, ...prev]);
      setMessage("کلید API ساخته شد");
    } catch (e) {
      setMessage(String(e));
    } finally {
      setCreatingKey(false);
    }
  };

  const revokeKey = async (keyId: string) => {
    setPendingRevokeId(keyId);
  };

  const confirmRevokeKey = async () => {
    if (!pendingRevokeId) return;
    setMessage("");
    setRevoking(true);
    try {
      await api.deleteApiKey(pendingRevokeId);
      setKeys((prev) => {
        const next = prev.filter((item) => item.id !== pendingRevokeId);
        if (apiKeyInput && prev.find((item) => item.id === pendingRevokeId)?.key === apiKeyInput) {
          setApiKeyInput(firstStoredKey(next));
        }
        return next;
      });
      setPendingRevokeId(null);
      setMessage("کلید حذف شد");
    } catch (e) {
      setMessage(String(e));
    } finally {
      setRevoking(false);
    }
  };

  const runSchedule = async () => {
    const sid = scheduleId.trim();
    if (!sid) {
      setMessage("شناسه وظیفه را وارد کنید");
      return;
    }
    const key = activeApiKey;
    if (!key) {
      setMessage("ابتدا یک کلید API بسازید");
      return;
    }
    setRunning(true);
    setMessage("");
    setLastRunId("");
    setLastStatus("");
    setLastResponse(null);
    try {
      const res = await api.runScheduleCicd(sid, key);
      const runId = String(res.run_id || res.run?.run_id || res.result?.run_id || "");
      const status = String(res.status || res.run?.status || res.result?.status || "");
      setLastResponse(res);
      setLastRunId(runId);
      setCheckRunId(runId);
      setLastStatus(status);
      setMessage(runId ? `اجرا شروع شد — run_id: ${runId}` : "درخواست ارسال شد");
    } catch (e) {
      setMessage(String(e));
    } finally {
      setRunning(false);
    }
  };

  const checkRunStatus = async () => {
    const rid = (checkRunId || lastRunId).trim();
    if (!rid) {
      setMessage("run_id گزارش را وارد کنید");
      return;
    }
    const key = activeApiKey;
    if (!key) {
      setMessage("ابتدا یک کلید API بسازید");
      return;
    }
    setCheckingStatus(true);
    try {
      const res = await api.getRunStatusCicd(rid, key);
      setStatusResponse(res);
      if (res.run_id !== checkRunId) {
        setCheckRunId(res.run_id);
      }
      setMessage(
        res.active
          ? `گزارش ${rid} هنوز در حال اجراست`
          : `گزارش ${rid} تمام شد — ${outcomeLabel(res.outcome)}`,
      );
    } catch (e) {
      setMessage(String(e));
    } finally {
      setCheckingStatus(false);
    }
  };

  const fetchRunReport = async () => {
    const rid = (checkRunId || lastRunId).trim();
    if (!rid) {
      setMessage("run_id گزارش را وارد کنید");
      return;
    }
    const key = activeApiKey;
    if (!key) {
      setMessage("ابتدا یک کلید API بسازید");
      return;
    }
    setCheckingReport(true);
    try {
      const res = await api.getRunReportCicd(rid, key, {
        format: reportFormat,
        reportUrl: buildResultsUrl(rid),
      });
      setReportResponse(res);
      if (res.run_id !== checkRunId) {
        setCheckRunId(res.run_id);
      }
      setMessage(res.active ? `گزارش ${rid} هنوز در حال اجراست` : `متن گزارش ${rid} دریافت شد`);
    } catch (e) {
      setMessage(String(e));
    } finally {
      setCheckingReport(false);
    }
  };

  const displayStatus = statusResponse;
  const activeLabel = !displayStatus
    ? checkingStatus
      ? "در حال بررسی..."
      : "—"
    : displayStatus.active
      ? "بله (running)"
      : "خیر (تمام شده)";
  const statusValue = !displayStatus ? (checkingStatus ? "..." : "—") : displayStatus.status;
  const outcomeValue = !displayStatus ? (checkingStatus ? "..." : "—") : displayStatus.outcome;
  const outcomeText = !displayStatus
    ? checkingStatus
      ? "در حال بررسی..."
      : "—"
    : outcomeLabel(displayStatus.outcome);

  if (loading) {
    return <div className="card text-slate-400">در حال بارگذاری CI/CD...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="card">
        <p className="text-sm text-slate-400">
          کلید API بسازید، وظیفه زمان‌بندی را با curl یا دکمه «اجرا» trigger کنید، و{" "}
          <code className="text-cyan-200">run_id</code> گزارش را از پاسخ API بگیرید.
        </p>
      </div>

      {message ? (
        <StatusBanner message={message} onDismiss={() => setMessage("")} />
      ) : null}

      <div className="card space-y-4">
        <SectionToggle
          title="کلید API"
          summary={keys.length > 0 ? `${keys.length} کلید فعال` : "ساخت و مدیریت کلید"}
          open={apiKeyOpen}
          onToggle={() => setApiKeyOpen((open) => !open)}
          actions={
            <button
              type="button"
              className="btn-primary text-sm"
              disabled={creatingKey}
              onClick={() => {
                createKey().catch(() => undefined);
              }}
            >
              {creatingKey ? "در حال ساخت..." : "ساخت کلید جدید"}
            </button>
          }
        />

        {apiKeyOpen ? (
          <>
        <div>
          <label className="label">کلید API برای اجرا</label>
          <input
            className="input font-mono text-sm"
            dir="ltr"
            placeholder="blt_1_..."
            value={apiKeyInput}
            onChange={(e) => setApiKeyInput(e.target.value)}
          />
        </div>

        {keys.length > 0 ? (
          <div className="space-y-3">
            <p className="text-xs text-slate-500">کلیدهای فعال</p>
            {keys.map((item) => (
              <div
                key={item.id}
                className="space-y-2 rounded-xl border border-white/5 bg-black/20 px-3 py-3"
                dir="ltr"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm text-white">{item.label}</p>
                    <p className="font-mono text-[11px] text-slate-500">{item.id}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {item.key ? (
                      <>
                        <button
                          type="button"
                          className="btn-secondary px-3 py-1 text-xs"
                          onClick={() => setApiKeyInput(item.key ?? "")}
                        >
                          استفاده
                        </button>
                        <button
                          type="button"
                          className="btn-secondary px-3 py-1 text-xs"
                          onClick={() =>
                            copyText(item.key ?? "", (ok) =>
                              setMessage(ok ? "کلید API کپی شد" : "کپی ناموفق"),
                            )
                          }
                        >
                          کپی
                        </button>
                      </>
                    ) : null}
                    <button
                      type="button"
                      className="btn-secondary px-3 py-1 text-xs text-rose-200"
                      onClick={() => revokeKey(item.id)}
                    >
                      حذف
                    </button>
                  </div>
                </div>
                {item.key ? (
                  <input className="input font-mono text-xs" readOnly value={item.key} />
                ) : (
                  <p className="text-xs text-amber-200">
                    کلید قدیمی — مقدار کامل ذخیره نشده؛ یک کلید جدید بسازید.
                  </p>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-slate-500">هنوز کلید API نساخته‌اید.</p>
        )}
          </>
        ) : null}
      </div>

      <div className="card space-y-4">
        <SectionToggle
          title="اجرای وظیفه زمان‌بندی"
          summary={scheduleId ? `job: ${scheduleId}` : "trigger با curl یا UI"}
          open={runJobOpen}
          onToggle={() => setRunJobOpen((open) => !open)}
        />

        {runJobOpen ? (
          <>
        <div>
          <label className="label">شناسه وظیفه (schedule id)</label>
          {schedules.length > 0 ? (
            <select
              className="input font-mono text-sm"
              dir="ltr"
              value={scheduleId}
              onChange={(e) => setScheduleId(e.target.value)}
            >
              {schedules.map((job) => (
                <option key={job.id} value={job.id}>
                  {job.label} — {job.id}
                </option>
              ))}
            </select>
          ) : (
            <input
              className="input font-mono text-sm"
              dir="ltr"
              placeholder="sched-xxxxx"
              value={scheduleId}
              onChange={(e) => setScheduleId(e.target.value)}
            />
          )}
          <p className="mt-1 text-[11px] text-slate-500">
            شناسه وظیفه را از تب «زمان‌بندی» کپی کنید.
          </p>
        </div>

        <div>
          <label className="label">دستور curl</label>
          {!activeApiKey ? (
            <p className="text-sm text-amber-200">برای نمایش curl ابتدا یک کلید API بسازید.</p>
          ) : (
            <pre className="overflow-x-auto rounded-xl bg-black/40 p-3 text-xs text-slate-300" dir="ltr">
              {curlCommand}
            </pre>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-secondary text-sm"
              disabled={!activeApiKey}
              onClick={() => copyText(curlCommand, (ok) => setMessage(ok ? "curl کپی شد" : "کپی ناموفق"))}
            >
              کپی curl
            </button>
            <button
              type="button"
              className="btn-primary text-sm"
              disabled={running || !activeApiKey}
              onClick={() => {
                runSchedule().catch(() => undefined);
              }}
            >
              {running ? "در حال اجرا..." : "اجرا"}
            </button>
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label className="label">run_id گزارش</label>
            <input
              className="input font-mono text-sm"
              dir="ltr"
              readOnly
              placeholder="بعد از اجرا اینجا نمایش داده می‌شود"
              value={lastRunId}
            />
          </div>
          <div>
            <label className="label">وضعیت پاسخ API</label>
            <input className="input text-sm" readOnly value={lastStatus} placeholder="—" />
          </div>
        </div>

        {lastRunId ? (
          <div className="flex flex-wrap gap-3">
            <a className="btn-secondary text-sm" href={buildResultsUrl(lastRunId)}>
              نمایش نتیجه در UI
            </a>
            <button
              type="button"
              className="btn-secondary text-sm"
              onClick={() => copyText(lastRunId, (ok) => setMessage(ok ? "run_id کپی شد" : "کپی ناموفق"))}
            >
              کپی run_id
            </button>
          </div>
        ) : null}

        {lastResponse ? (
          <div>
            <label className="label">پاسخ کامل API</label>
            <pre className="max-h-64 overflow-auto rounded-xl bg-black/40 p-3 text-xs text-slate-300" dir="ltr">
              {JSON.stringify(lastResponse, null, 2)}
            </pre>
          </div>
        ) : null}
          </>
        ) : null}
      </div>

      <div className="card space-y-4">
        <SectionToggle
          title="بررسی وضعیت گزارش"
          summary={checkRunId || lastRunId ? `run: ${checkRunId || lastRunId}` : "poll وضعیت pass/fail"}
          open={statusCheckOpen}
          onToggle={() => setStatusCheckOpen((open) => !open)}
        />

        {statusCheckOpen ? (
          <>
        <p className="text-sm text-slate-400">
          با <code className="text-cyan-200">run_id</code> بپرسید گزارش هنوز{" "}
          <code className="text-cyan-200">running</code> است یا تمام شده — و در صورت پایان،{" "}
          <code className="text-emerald-300">pass</code> یا{" "}
          <code className="text-rose-300">fail</code>.
        </p>

        <div>
          <label className="label">run_id گزارش</label>
          <input
            className="input font-mono text-sm"
            dir="ltr"
            placeholder="مثلاً 32a1b972fd09"
            value={checkRunId}
            onChange={(e) => setCheckRunId(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void checkRunStatus();
              }
            }}
          />
        </div>

        <div>
          <label className="label">دستور curl وضعیت</label>
          {!activeApiKey ? (
            <p className="text-sm text-amber-200">برای نمایش curl ابتدا یک کلید API بسازید.</p>
          ) : (
            <pre className="overflow-x-auto rounded-xl bg-black/40 p-3 text-xs text-slate-300" dir="ltr">
              {statusCurlCommand}
            </pre>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-secondary text-sm"
              disabled={!activeApiKey}
              onClick={() =>
                copyText(statusCurlCommand, (ok) => setMessage(ok ? "curl وضعیت کپی شد" : "کپی ناموفق"))
              }
            >
              کپی curl
            </button>
            <button
              type="button"
              className="btn-primary text-sm"
              disabled={checkingStatus || !activeApiKey}
              onClick={(e) => {
                e.preventDefault();
                void checkRunStatus();
              }}
            >
              {checkingStatus ? "در حال بررسی..." : "بررسی وضعیت"}
            </button>
          </div>
        </div>

        <div
          className={`space-y-4 rounded-xl border border-white/5 bg-black/20 p-4 transition-opacity ${
            checkingStatus ? "opacity-70" : ""
          }`}
        >
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            <div>
              <label className="label">در حال اجرا؟</label>
              <input
                className={`input text-sm ${
                  displayStatus?.active ? "text-amber-200" : displayStatus ? "text-slate-200" : ""
                }`}
                readOnly
                value={activeLabel}
              />
            </div>
            <div>
              <label className="label">status</label>
              <input className="input font-mono text-sm" dir="ltr" readOnly value={statusValue} />
            </div>
            <div>
              <label className="label">outcome</label>
              <input
                className={`input font-mono text-sm ${
                  displayStatus?.outcome === "pass"
                    ? "text-emerald-300"
                    : displayStatus?.outcome === "fail"
                      ? "text-rose-300"
                      : displayStatus?.outcome === "running"
                        ? "text-amber-200"
                        : ""
                }`}
                dir="ltr"
                readOnly
                value={outcomeValue}
              />
            </div>
            <div>
              <label className="label">نتیجه</label>
              <input
                className={`input text-sm ${
                  displayStatus?.outcome === "pass"
                    ? "text-emerald-300"
                    : displayStatus?.outcome === "fail"
                      ? "text-rose-300"
                      : ""
                }`}
                readOnly
                value={outcomeText}
              />
            </div>
          </div>
          <div>
            <label className="label">پاسخ API وضعیت</label>
            <pre className="max-h-48 overflow-auto rounded-xl bg-black/40 p-3 text-xs text-slate-300" dir="ltr">
              {displayStatus
                ? JSON.stringify(displayStatus, null, 2)
                : "بعد از «بررسی وضعیت» پاسخ API اینجا نمایش داده می‌شود."}
            </pre>
          </div>
        </div>
          </>
        ) : null}
      </div>

      <div className="card space-y-4">
        <SectionToggle
          title="متن گزارش (پیامک / Pipeline)"
          summary={checkRunId || lastRunId ? `run: ${checkRunId || lastRunId}` : "خلاصه خطا و retry"}
          open={reportCheckOpen}
          onToggle={() => setReportCheckOpen((open) => !open)}
        />

        {reportCheckOpen ? (
          <>
        <p className="text-sm text-slate-400">
          علاوه بر وضعیت، متن خلاصه گزارش را بگیرید — مناسب چاپ در job pipeline یا ارسال
          پیامک. شامل سناریوی ناموفق، تعداد retry و جزئیات کلی است.
        </p>

        <div className="flex flex-wrap items-end gap-4">
          <div className="min-w-[12rem] flex-1">
            <label className="label">run_id گزارش</label>
            <input
              className="input font-mono text-sm"
              dir="ltr"
              placeholder="مثلاً 32a1b972fd09"
              value={checkRunId}
              onChange={(e) => setCheckRunId(e.target.value)}
            />
          </div>
          <div>
            <label className="label">فرمت</label>
            <select
              className="input text-sm"
              value={reportFormat}
              onChange={(e) => setReportFormat(e.target.value as "sms" | "full")}
            >
              <option value="sms">پیامک (کوتاه)</option>
              <option value="full">کامل (pipeline)</option>
            </select>
          </div>
        </div>

        <div>
          <label className="label">دستور curl گزارش</label>
          {!activeApiKey ? (
            <p className="text-sm text-amber-200">برای نمایش curl ابتدا یک کلید API بسازید.</p>
          ) : (
            <pre className="overflow-x-auto rounded-xl bg-black/40 p-3 text-xs text-slate-300" dir="ltr">
              {reportCurlCommand}
            </pre>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-secondary text-sm"
              disabled={!activeApiKey}
              onClick={() =>
                copyText(reportCurlCommand, (ok) => setMessage(ok ? "curl گزارش کپی شد" : "کپی ناموفق"))
              }
            >
              کپی curl
            </button>
            <button
              type="button"
              className="btn-primary text-sm"
              disabled={checkingReport || !activeApiKey}
              onClick={(e) => {
                e.preventDefault();
                void fetchRunReport();
              }}
            >
              {checkingReport ? "در حال دریافت..." : "دریافت متن گزارش"}
            </button>
            {reportResponse?.report_text_sms ? (
              <button
                type="button"
                className="btn-secondary text-sm"
                onClick={() =>
                  copyText(reportResponse.report_text_sms || "", (ok) =>
                    setMessage(ok ? "متن پیامک کپی شد" : "کپی ناموفق"),
                  )
                }
              >
                کپی متن پیامک
              </button>
            ) : null}
          </div>
        </div>

        <div
          className={`space-y-4 rounded-xl border border-white/5 bg-black/20 p-4 transition-opacity ${
            checkingReport ? "opacity-70" : ""
          }`}
        >
          <div>
            <label className="label">متن گزارش</label>
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-xl bg-black/40 p-3 text-xs leading-relaxed text-slate-200">
              {reportResponse?.report_text ||
                reportResponse?.report_text_full ||
                "بعد از «دریافت متن گزارش» اینجا نمایش داده می‌شود."}
            </pre>
          </div>
          {reportFormat === "full" && reportResponse?.report_text_sms ? (
            <div>
              <label className="label">نسخه پیامک (SMS_TEXT)</label>
              <pre className="overflow-x-auto rounded-xl bg-black/40 p-3 text-xs text-amber-100" dir="ltr">
                {reportResponse.report_text_sms}
              </pre>
            </div>
          ) : null}
          <div>
            <label className="label">پاسخ کامل API</label>
            <pre className="max-h-48 overflow-auto rounded-xl bg-black/40 p-3 text-xs text-slate-300" dir="ltr">
              {reportResponse
                ? JSON.stringify(reportResponse, null, 2)
                : "—"}
            </pre>
          </div>
        </div>
          </>
        ) : null}
      </div>

      <div className="card space-y-4">
        <SectionToggle
          title="نمونه Pipeline"
          summary="bash + GitLab CI"
          open={pipelineOpen}
          onToggle={() => setPipelineOpen((open) => !open)}
          actions={
            <button
              type="button"
              className="btn-secondary text-sm"
              onClick={() =>
                copyText(pipelineSample, (ok) => setMessage(ok ? "اسکریپت pipeline کپی شد" : "کپی ناموفق"))
              }
            >
              کپی اسکریپت
            </button>
          }
        />
        {pipelineOpen ? (
          <>
        <p className="text-sm text-slate-400">
          اسکریپت از GitLab Variables می‌خواند:{" "}
          <code className="text-cyan-700 dark:text-cyan-200">BLOOT_API_KEY</code>،{" "}
          <code className="text-cyan-700 dark:text-cyan-200">BLOOT_API_URL</code>،{" "}
          <code className="text-cyan-700 dark:text-cyan-200">JOB_ID</code> — کلید را داخل فایل نگذارید.
          در صورت <code className="text-rose-700 dark:text-rose-300">fail</code> با کد ۱ خارج می‌شود.
        </p>
        <pre
          className="max-h-[28rem] overflow-auto rounded-xl bg-black/40 p-3 text-xs leading-relaxed text-slate-300"
          dir="ltr"
        >
          {pipelineSample}
        </pre>

        <div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <label className="label mb-0">نمونه GitLab CI</label>
            <button
              type="button"
              className="btn-secondary px-3 py-1 text-xs"
              onClick={() =>
                copyText(gitlabCiSnippet, (ok) =>
                  setMessage(ok ? "نمونه GitLab CI کپی شد" : "کپی ناموفق"),
                )
              }
            >
              کپی
            </button>
          </div>
          <pre className="overflow-x-auto rounded-xl bg-black/40 p-3 text-xs text-slate-300" dir="ltr">
            {gitlabCiSnippet}
          </pre>
        </div>
          </>
        ) : null}
      </div>

      <ConfirmDialog
        open={Boolean(pendingRevokeId)}
        title="حذف کلید API"
        description="این کلید API غیرفعال و حذف شود؟"
        confirmLabel="حذف"
        busy={revoking}
        onCancel={() => {
          if (!revoking) setPendingRevokeId(null);
        }}
        onConfirm={() => void confirmRevokeKey()}
      />
    </div>
  );
}
