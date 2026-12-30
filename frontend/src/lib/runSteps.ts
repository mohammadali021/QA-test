import type { RunChildResult, RunSummary } from "../types";
import { setupRunsFromMetrics } from "./runOrigin";

export type StepVisualStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

export interface RunStepView {
  key: string;
  index: number;
  label: string;
  status: StepVisualStatus;
  method?: string;
  path?: string;
  phase?: string;
}

export function childStepStatus(child: RunChildResult): StepVisualStatus {
  if (child.status === "running") return "running";
  if (child.status === "completed") return "completed";
  if (child.status === "failed") return "failed";
  if (child.status === "cancelled") return "cancelled";
  return "pending";
}

export function stepsFromRun(run: RunSummary): RunStepView[] {
  const live = run.metrics?.live_run;
  if (live && typeof live === "object" && Array.isArray((live as RunSummary).children)) {
    return mapChildSteps((live as RunSummary).children ?? [], "live");
  }

  if (run.run_type === "schedule" && run.status === "running" && run.metrics?.phase === "setup") {
    const setupRuns = setupRunsFromMetrics(run.metrics);
    const activeSetup = [...setupRuns].reverse().find((item) => item.status === "running");
    if (activeSetup?.children?.length) {
      return mapChildSteps(activeSetup.children, `setup-${activeSetup.run_id}`);
    }
  }

  return mapChildSteps(run.children ?? [], run.run_id);
}

function mapChildSteps(children: RunChildResult[], keyPrefix: string): RunStepView[] {
  return children.map((child) => ({
    key: `${keyPrefix}-${child.index}-${child.path}-${child.method}`,
    index: child.index,
    label: child.label,
    status: childStepStatus(child),
    method: child.method,
    path: child.path,
    phase: String((child.metrics as Record<string, unknown> | undefined)?.phase ?? ""),
  }));
}

export function stepStatusLabel(status: StepVisualStatus): string {
  switch (status) {
    case "running":
      return "در حال اجرا";
    case "completed":
      return "موفق";
    case "failed":
      return "ناموفق";
    case "cancelled":
      return "لغو";
    default:
      return "در صف";
  }
}

export function stepStatusClass(status: StepVisualStatus): string {
  switch (status) {
    case "running":
      return "border-amber-400/40 bg-amber-500/10 text-amber-100";
    case "completed":
      return "border-emerald-500/25 bg-emerald-500/10 text-emerald-200";
    case "failed":
      return "border-rose-500/25 bg-rose-500/10 text-rose-200";
    case "cancelled":
      return "border-slate-500/25 bg-slate-500/10 text-slate-300";
    default:
      return "border-white/5 bg-white/5 text-slate-500";
  }
}
