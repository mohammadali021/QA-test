import { useEffect, useState } from "react";
import type { RunChildResult, RunSummary } from "../types";
import {
  extractLogSummary,
  formatContractSummary,
  formatDateTime,
  formatDuration,
  formatMetrics,
  formatSchemathesisLog,
  contractStatusColor,
  contractStatusLabel,
  methodClass,
  statusColor,
  statusLabel,
} from "../lib/format";
import { isScheduledRun, isScheduleParentRun, runKindBadge, runKindBadgeClass, setupRunsFromMetrics } from "../lib/runOrigin";
import { childStepStatus } from "../lib/runSteps";
import { formatProbeBodyPreview, formatProbeChildLog } from "../lib/formatProbeBody";
import { ProbeHeadersBlock } from "./ProbeHeadersBlock";
import RunStepsTimeline from "./RunStepsTimeline";

function ContractChildRow({ child }: { child: RunChildResult }) {
  const [openFindings, setOpenFindings] = useState(false);
  const [openLog, setOpenLog] = useState(false);
  const hasFindings = child.findings.length > 0;
  const hasLog = Boolean(child.log);

  return (
    <div className="rounded-xl border border-white/5 bg-black/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <span className="text-xs text-slate-500">#{child.index}</span>
          <span className={`badge ${contractStatusColor(child)}`}>{contractStatusLabel(child)}</span>
          <span className="font-medium text-violet-200">{child.label}</span>
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <span className="text-emerald-400">✓ {child.contract_passed}</span>
          <span className="text-rose-400">✗ {child.contract_failed}</span>
          <span>{formatDuration(child.elapsed_seconds)}</span>
          {hasFindings && (
            <button className="btn-secondary px-2 py-1 text-xs" onClick={() => setOpenFindings(!openFindings)}>
              {openFindings ? "بستن یافته‌ها" : "یافته‌ها"}
            </button>
          )}
          {hasLog && (
            <button className="btn-secondary px-2 py-1 text-xs" onClick={() => setOpenLog(!openLog)}>
              {openLog ? "بستن لاگ" : "لاگ Schemathesis"}
            </button>
          )}
        </div>
      </div>
      {openFindings && hasFindings && (
        <div className="mt-3 space-y-2">
          {child.findings.map((f, i) => (
            <div
              key={`${f.operation}-${i}`}
              className="rounded-lg border border-rose-500/20 bg-rose-500/5 p-3 text-xs"
            >
              <div className="font-medium text-rose-200">{f.operation || f.check_name}</div>
              {f.status_code != null && (
                <div className="mt-1 text-slate-400">HTTP {f.status_code}</div>
              )}
              <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap text-slate-300">
                {f.message}
              </pre>
            </div>
          ))}
        </div>
      )}
      {openLog && hasLog && (
        <div className="mt-3">
          <h5 className="mb-2 text-xs font-medium text-violet-200">لاگ Schemathesis</h5>
          <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-black/40 p-3 text-xs leading-6 text-slate-300">
            {formatSchemathesisLog(child.log)}
          </pre>
        </div>
      )}
    </div>
  );
}

function ProbeChildRow({ child, highlight = false }: { child: RunChildResult; highlight?: boolean }) {
  const [open, setOpen] = useState(false);
  const metrics = child.metrics || {};
  const visual = highlight ? "running" : childStepStatus(child);
  const passed = metrics.passed !== false;
  const bodyPreview =
    typeof metrics.body_preview === "string" ? metrics.body_preview : "";
  const bodyTruncated = metrics.body_truncated === true;
  const responseHeaders =
    metrics.headers && typeof metrics.headers === "object" && !Array.isArray(metrics.headers)
      ? (metrics.headers as Record<string, string>)
      : undefined;
  const checkFailures = Array.isArray(metrics.check_failures)
    ? metrics.check_failures.map(String).filter(Boolean)
    : [];
  const logFailureLines = (() => {
    if (checkFailures.length > 0) return checkFailures;
    const log = child.log || "";
    const marker = "--- body preview ---";
    const head = (log.includes(marker) ? log.split(marker)[0] : log).trim();
    return head
      .split("\n")
      .map((line) => line.trim())
      .filter(
        (line) =>
          line &&
          !/^HTTP\s+\d+/i.test(line) &&
          !line.startsWith("---"),
      );
  })();
  const borderClass =
    visual === "running"
      ? "border-amber-400/40 bg-amber-500/5"
      : visual === "pending"
        ? "border-white/5 bg-white/[0.02] opacity-70"
        : "border-white/5 bg-black/20";
  return (
    <div className={`rounded-xl border p-3 ${borderClass}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <span className="text-xs text-slate-500">#{child.index}</span>
          {visual === "running" ? (
            <span className="badge bg-amber-500/20 text-amber-100">در حال اجرا</span>
          ) : visual === "pending" ? (
            <span className="badge bg-white/10 text-slate-400">در صف</span>
          ) : (
            <span className={`badge ${passed ? "bg-emerald-500/20 text-emerald-200" : "bg-rose-500/20 text-rose-200"}`}>
              {passed ? "pass" : "fail"}
            </span>
          )}
          <span className={`badge ${methodClass(child.method)}`}>{child.method}</span>
          <code className="text-xs text-cyan-200">{child.path}</code>
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-500">
          {metrics.status_code != null && <span>HTTP {String(metrics.status_code)}</span>}
          {metrics.elapsed_ms != null && <span>{String(metrics.elapsed_ms)}ms</span>}
          {metrics.retry_attempts != null && Number(metrics.retry_attempts) > 0 && (
            <span className="badge bg-amber-500/20 text-amber-100">
              {Number(metrics.retry_attempts) > 1
                ? `${metrics.retry_attempts} تلاش (retry)`
                : "۱ تلاش"}
            </span>
          )}
          <span>{formatDuration(child.elapsed_seconds)}</span>
          {(child.log || bodyPreview || Object.keys(responseHeaders || {}).length > 0 || logFailureLines.length > 0) && (
            <button className="btn-secondary px-2 py-1 text-xs" onClick={() => setOpen(!open)}>
              {open ? "بستن" : "جزئیات"}
            </button>
          )}
        </div>
      </div>
      {!passed && logFailureLines.length > 0 && (
        <ul className="mt-2 space-y-1">
          {logFailureLines.map((msg) => (
            <li
              key={msg}
              className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-100"
            >
              {msg}
            </li>
          ))}
        </ul>
      )}
      {open && (
        <div className="mt-3 space-y-3">
          <ProbeHeadersBlock headers={responseHeaders} />
          {bodyPreview ? (
            <div>
              <p className="mb-2 text-xs font-medium text-slate-700 dark:text-slate-300">بدنه پاسخ</p>
              <pre
                className="max-h-[28rem] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-slate-200 bg-black/40 p-3 text-[11px] leading-5 text-slate-300 dark:border-white/10"
                dir="ltr"
              >
                {formatProbeBodyPreview(bodyPreview)}
                {bodyTruncated ? "\n\n… (پاسخ خیلی بزرگ بود — بخشی نمایش داده شد)" : ""}
              </pre>
            </div>
          ) : !responseHeaders || Object.keys(responseHeaders).length === 0 ? (
            child.log ? (
              <pre
                className="max-h-[28rem] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-black/40 p-3 text-[11px] leading-5 text-slate-300"
                dir="ltr"
              >
                {formatProbeChildLog(child.log)}
              </pre>
            ) : null
          ) : null}
        </div>
      )}
    </div>
  );
}

function K6ChildRow({ child }: { child: RunChildResult }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-xl border border-white/5 bg-black/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <span className="text-xs text-slate-500">#{child.index}</span>
          <span className={`badge ${statusColor(child.status)}`}>{statusLabel(child.status)}</span>
          <span className={`badge ${methodClass(child.method)}`}>{child.method}</span>
          <code className="break-all text-xs text-cyan-200">{child.path}</code>
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <span>VUS: {child.vus}</span>
          <span>مدت: {child.duration}</span>
          <span>{formatDuration(child.elapsed_seconds)}</span>
          {child.log && (
            <button className="btn-secondary px-2 py-1 text-xs" onClick={() => setOpen(!open)}>
              {open ? "بستن" : "جزئیات"}
            </button>
          )}
          {child.grafana_url && (
            <a className="btn-secondary px-2 py-1 text-xs" href={child.grafana_url} target="_blank" rel="noreferrer">
              Grafana
            </a>
          )}
        </div>
      </div>
      {open && (
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          <pre className="max-h-40 overflow-auto rounded-lg bg-black/40 p-3 text-xs text-emerald-200">
            {formatMetrics(child.metrics)}
          </pre>
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-black/40 p-3 text-xs text-slate-300">
            {extractLogSummary(child.log)}
          </pre>
        </div>
      )}
    </div>
  );
}

function ExtractedVarsBlock({ vars }: { vars: Record<string, string> }) {
  const entries = Object.entries(vars);
  if (entries.length === 0) return null;
  return (
    <div className="mt-2 space-y-1 rounded-lg border border-cyan-500/15 bg-cyan-500/5 p-2 text-[11px]">
      <p className="font-medium text-cyan-100">متغیرهای استخراج‌شده</p>
      {entries.map(([name, value]) => (
        <div key={name} className="grid gap-1 md:grid-cols-[6rem_1fr]">
          <span className="font-mono text-cyan-200">{name}</span>
          <span className="break-all font-mono text-slate-300">{value || "—"}</span>
        </div>
      ))}
    </div>
  );
}

function SetupRunsBlock({ setupRuns }: { setupRuns: RunSummary[] }) {
  if (setupRuns.length === 0) return null;
  return (
    <div className="space-y-3">
      {setupRuns.map((setupRun) => (
        <SetupRunSection key={setupRun.run_id} setupRun={setupRun} />
      ))}
    </div>
  );
}

function SetupRunSection({ setupRun }: { setupRun: RunSummary }) {
  const [open, setOpen] = useState(true);
  const extracted = (setupRun.metrics?.extracted_vars ?? {}) as Record<string, string>;

  return (
    <div className="mb-4 rounded-xl border border-amber-500/20 bg-amber-500/5 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="badge bg-amber-500/20 text-amber-100">Setup</span>
          <span className={`badge ${statusColor(setupRun.status)}`}>{statusLabel(setupRun.status)}</span>
          <span className="text-sm font-medium text-amber-100">{setupRun.label}</span>
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <span>{formatDuration(setupRun.elapsed_seconds)}</span>
          <button className="btn-secondary px-2 py-1 text-xs" onClick={() => setOpen(!open)}>
            {open ? "جمع Setup" : "نمایش Setup"}
          </button>
        </div>
      </div>
      {open && (
        <div className="mt-3 space-y-2 border-t border-amber-500/10 pt-3">
          {setupRun.children.map((step) => (
            <ProbeChildRow key={`setup-${step.index}-${step.path}-${step.method}`} child={step} />
          ))}
          <ExtractedVarsBlock vars={extracted} />
        </div>
      )}
    </div>
  );
}

function ScheduleScenarioChildRow({ child }: { child: RunChildResult }) {
  const [open, setOpen] = useState(false);
  const nested = (child.metrics?.nested_run ?? null) as RunSummary | null;
  const nestedSetups = setupRunsFromMetrics(nested?.metrics);
  const nestedProbe = nested?.run_type === "probe";
  const nestedBatch = nested?.run_type === "batch";
  const nestedKindBadge = nested ? runKindBadge(nested) : null;
  const nestedScheduleBadge = nested ? isScheduledRun(nested) : false;

  return (
    <div className="rounded-xl border border-white/5 bg-black/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <span className="text-xs text-slate-500">#{child.index}</span>
          <span className={`badge ${statusColor(child.status)}`}>{statusLabel(child.status)}</span>
          <span className="font-medium text-amber-100">{child.label}</span>
          {nestedScheduleBadge && (
            <span className="badge bg-amber-500/15 text-amber-200 ring-1 ring-amber-500/25">زمان‌بندی</span>
          )}
          {nestedKindBadge && (
            <span className={`badge ${runKindBadgeClass(nestedKindBadge)}`}>{nestedKindBadge}</span>
          )}
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <span>{formatDuration(child.elapsed_seconds)}</span>
          {nested && (
            <button className="btn-secondary px-2 py-1 text-xs" onClick={() => setOpen(!open)}>
              {open ? "بستن جزئیات" : "جزئیات سناریو"}
            </button>
          )}
        </div>
      </div>

      {open && nested && (
        <div className="mt-3 space-y-2 border-t border-white/5 pt-3">
          <div className="text-xs text-slate-400">{nested.label}</div>
          {nestedSetups.length > 0 && <SetupRunsBlock setupRuns={nestedSetups} />}
          {nestedProbe &&
            nested.children.map((step) => (
              <ProbeChildRow key={`${step.index}-${step.path}-${step.method}`} child={step} />
            ))}
          {nestedBatch &&
            nested.children.map((step) => (
              <K6ChildRow key={`${step.index}-${step.path}-${step.method}`} child={step} />
            ))}
          {nested.run_type === "single" && (
            <div className="grid gap-3 lg:grid-cols-2">
              <pre className="max-h-40 overflow-auto rounded-lg bg-black/40 p-3 text-xs text-emerald-200">
                {formatMetrics(nested.metrics || nested.children[0]?.metrics || {})}
              </pre>
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-black/40 p-3 text-xs text-slate-300">
                {extractLogSummary(nested.log || nested.children[0]?.log || "")}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function batchStats(run: RunSummary) {
  const completed = run.children.filter((c) => c.status === "completed").length;
  const failed = run.children.filter((c) => c.status === "failed").length;
  const cancelled = run.children.filter((c) => c.status === "cancelled").length;
  const pending = run.children.filter((c) => c.status === "pending" || c.status === "running").length;
  return { completed, failed, cancelled, pending };
}

interface Props {
  run: RunSummary;
  onCancel?: (runId: string) => void;
  isActive?: boolean;
}

export default function RunCard({ run, onCancel, isActive = false }: Props) {
  const [expanded, setExpanded] = useState(false);
  const isRunning = run.status === "running";
  useEffect(() => {
    if (isRunning || isActive) setExpanded(true);
  }, [isRunning, isActive]);
  const isContract = run.run_type === "contract";
  const isProbe = run.run_type === "probe";
  const isBatch = run.run_type === "batch";
  const isSchedule = isScheduleParentRun(run);
  const progress =
    (isBatch || isContract || isProbe || isSchedule) && run.progress_total > 0
      ? Math.round((run.progress_current / run.progress_total) * 100)
      : null;
  const stats = isBatch || isContract || isProbe || isSchedule ? batchStats(run) : null;
  const scheduleErrors =
    isSchedule && Array.isArray(run.metrics?.errors)
      ? (run.metrics.errors as string[])
      : [];
  const loginFailed = isSchedule && run.metrics?.login_failed === true;
  const loginError = typeof run.metrics?.login_error === "string" ? run.metrics.login_error : "";
  const schedulePlaywrightLog =
    typeof run.metrics?.playwright_log === "string" ? run.metrics.playwright_log : "";
  const kindBadge = runKindBadge(run);
  const showScheduleBadge = isScheduledRun(run);
  const setupRuns = isProbe || isSchedule ? setupRunsFromMetrics(run.metrics) : [];
  const scenarioExtracted = (run.metrics?.extracted_vars ?? {}) as Record<string, string>;

  return (
    <div className="card">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`badge ${statusColor(run.status)}`}>{statusLabel(run.status)}</span>
            {showScheduleBadge && (
              <span className="badge bg-amber-500/15 text-amber-200 ring-1 ring-amber-500/25">
                زمان‌بندی
              </span>
            )}
            {kindBadge && (
              <span className={`badge ${runKindBadgeClass(kindBadge)}`}>{kindBadge}</span>
            )}
            {setupRuns.length > 0 && (
              <span className="badge bg-amber-500/15 text-amber-200 ring-1 ring-amber-500/25">Setup</span>
            )}
            <span className="font-semibold text-white">{run.label}</span>
          </div>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
            <span>شروع: {formatDateTime(run.started_at)}</span>
            <span className="font-mono text-slate-600" dir="ltr">
              id: {run.run_id}
            </span>
            {run.username && <span>کاربر: {run.username}</span>}
            {run.finished_at && <span>پایان: {formatDateTime(run.finished_at)}</span>}
            <span>زمان اجرا: {formatDuration(run.elapsed_seconds)}</span>
            {run.run_type === "single" && (
              <>
                <span>VUS: {run.vus}</span>
                <span>مدت: {run.duration}</span>
              </>
            )}
            {(isBatch || isContract || isProbe || isSchedule) && (
              <>
                <span>{run.progress_total} {isSchedule ? "سناریو" : "API"}</span>
                {!expanded && stats && (
                  <span className="text-slate-400">
                    ✓ {stats.completed} موفق
                    {stats.failed > 0 && ` · ✗ ${stats.failed} ناموفق`}
                    {stats.cancelled > 0 && ` · ○ ${stats.cancelled} لغو`}
                    {stats.pending > 0 && ` · … ${stats.pending} باقی‌مانده`}
                  </span>
                )}
                {isContract && run.metrics && (
                  <span className="text-violet-300">{formatContractSummary(run.metrics)}</span>
                )}
              </>
            )}
          </div>
          {isRunning && run.current_label && (
            <p className="mt-2 text-sm text-amber-200">در حال اجرا: {run.current_label}</p>
          )}
          {progress != null && isRunning && (
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-gradient-to-l from-shahab-500 to-cyan-400 transition-all"
                style={{ width: `${progress}%` }}
              />
            </div>
          )}
          {isRunning && <RunStepsTimeline run={run} />}
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {isRunning && onCancel && (
            <button
              className="btn-accent-rose px-4 py-2"
              onClick={() => onCancel(run.run_id)}
            >
              لغو
            </button>
          )}
          <button className="btn-secondary text-xs" onClick={() => setExpanded(!expanded)}>
            {expanded ? "جمع کردن" : "نمایش جزئیات"}
          </button>
          {run.grafana_url && !isContract && (
            <a className="btn-secondary text-xs" href={run.grafana_url} target="_blank" rel="noreferrer">
              Grafana
            </a>
          )}
        </div>
      </div>

      {expanded && (isBatch || isContract || isProbe || isSchedule) && (
        <div className="space-y-2 border-t border-white/5 pt-4">
          {scheduleErrors.length > 0 && (
            <div className="mb-3 rounded-lg border border-rose-500/20 bg-rose-500/5 p-3 text-xs text-rose-200">
              {scheduleErrors.join(" · ")}
            </div>
          )}
          {loginFailed && (
            <div className="mb-3 space-y-2 rounded-lg border border-rose-500/25 bg-rose-500/10 p-3">
              <p className="text-sm font-medium text-rose-200">خطا در ورود و سشن</p>
              {loginError && <p className="text-xs text-rose-100/90">{loginError}</p>}
              {schedulePlaywrightLog && (
                <div>
                  <h4 className="mb-2 text-xs font-medium text-violet-200">لاگ Playwright</h4>
                  <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-black/40 p-3 text-xs leading-6 text-slate-300">
                    {schedulePlaywrightLog}
                  </pre>
                </div>
              )}
            </div>
          )}
          {isContract && run.log && (
            <div className="mb-4">
              <h4 className="mb-2 text-sm font-medium text-violet-200">لاگ Schemathesis (اجرای کلی)</h4>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-xl bg-black/40 p-4 text-xs leading-6 text-slate-300">
                {formatSchemathesisLog(run.log)}
              </pre>
            </div>
          )}
          {setupRuns.length > 0 && <SetupRunsBlock setupRuns={setupRuns} />}
          {isProbe && setupRuns.length === 0 && Object.keys(scenarioExtracted).length > 0 && (
            <ExtractedVarsBlock vars={scenarioExtracted} />
          )}
          {[...run.children].reverse().map((child) =>
            isSchedule ? (
              <ScheduleScenarioChildRow key={`${child.index}-${child.service_id}`} child={child} />
            ) : isContract ? (
              <ContractChildRow key={`${child.index}-${child.service_id}`} child={child} />
            ) : isProbe ? (
              <ProbeChildRow
                key={`${child.index}-${child.path}-${child.method}`}
                child={child}
                highlight={child.status === "running"}
              />
            ) : (
              <K6ChildRow key={`${child.index}-${child.path}-${child.method}`} child={child} />
            ),
          )}
        </div>
      )}

      {expanded && run.run_type === "single" && (
        <div className="grid gap-4 border-t border-white/5 pt-4 lg:grid-cols-2">
          <div>
            <h4 className="mb-2 text-sm font-medium text-slate-300">خلاصه متریک</h4>
            <pre className="max-h-48 overflow-auto rounded-xl bg-black/40 p-4 text-xs leading-6 text-emerald-200">
              {formatMetrics(run.metrics || run.children[0]?.metrics || {})}
            </pre>
          </div>
          <div>
            <h4 className="mb-2 text-sm font-medium text-slate-300">لاگ k6</h4>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-xl bg-black/40 p-4 text-xs leading-6 text-slate-300">
              {extractLogSummary(run.log || run.children[0]?.log || "")}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
