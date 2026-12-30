import type { RunSummary } from "../types";

export function isScheduleParentRun(run: RunSummary): boolean {
  return run.run_type === "schedule";
}

export function isHiddenScheduleChildRun(run: RunSummary): boolean {
  return Boolean(run.metrics?.parent_schedule_run_id);
}

export function isHiddenSetupChildRun(run: RunSummary): boolean {
  return Boolean(run.metrics?.parent_scenario_run_id);
}

export function isHiddenChildRun(run: RunSummary): boolean {
  return isHiddenScheduleChildRun(run) || isHiddenSetupChildRun(run);
}

export function isScheduledRun(run: RunSummary): boolean {
  if (isScheduleParentRun(run)) return true;
  const source = run.metrics?.source;
  if (source === "schedule") return true;
  if (run.metrics?.schedule_id) return true;
  return run.label.includes("[زمان‌بندی]") || run.label.startsWith("زمان‌بندی ·");
}

/** Run-type badge — API / k6 / Schemathesis (schedules separate). */

export function runKindBadge(run: RunSummary): string | null {
  if (run.run_type === "schedule") return null;

  const tool = run.metrics?.tool;

  if (run.run_type === "contract" || tool === "schemathesis") return "Schemathesis";
  if (run.run_type === "probe" || tool === "api_probe") return "API";
  if (run.run_type === "batch" || tool === "k6") return "k6";
  if (run.run_type === "single") return "k6";

  return null;
}

export function runKindBadgeClass(badge: string): string {
  if (badge === "Schemathesis") return "bg-violet-500/20 text-violet-200";
  if (badge === "API") return "bg-cyan-500/20 text-cyan-200";
  if (badge === "k6") return "bg-shahab-500/20 text-shahab-100";
  return "bg-white/10 text-slate-300";
}

export function runOriginLabel(run: RunSummary): string | null {
  if (!isScheduledRun(run)) return null;
  return "زمان‌بندی";
}

export function visibleRuns(runs: RunSummary[]): RunSummary[] {
  return runs.filter((run) => !isHiddenChildRun(run));
}

export function setupRunFromMetrics(metrics: Record<string, unknown> | undefined): RunSummary | null {
  const runs = setupRunsFromMetrics(metrics);
  return runs.length > 0 ? runs[runs.length - 1] : null;
}

export function setupRunsFromMetrics(metrics: Record<string, unknown> | undefined): RunSummary[] {
  if (!metrics) return [];
  const list = metrics.setup_runs;
  if (Array.isArray(list) && list.length > 0) {
    return list.filter((item) => item && typeof item === "object") as RunSummary[];
  }
  const single = metrics.setup_run;
  if (single && typeof single === "object") {
    return [single as RunSummary];
  }
  return [];
}
