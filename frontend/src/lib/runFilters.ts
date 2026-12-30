import type { RunSummary } from "../types";
import { isScheduleParentRun, runKindBadge } from "./runOrigin";

export type RunStatusFilter = "all" | "running" | "completed" | "failed" | "cancelled";
export type RunKindFilter = "all" | "api" | "k6" | "schedule" | "schemathesis";

export interface RunListFilters {
  runId: string;
  status: RunStatusFilter;
  kind: RunKindFilter;
}

export const defaultRunListFilters: RunListFilters = {
  runId: "",
  status: "all",
  kind: "all",
};

function runKindKey(run: RunSummary): RunKindFilter | null {
  if (isScheduleParentRun(run)) return "schedule";
  const badge = runKindBadge(run);
  if (badge === "API") return "api";
  if (badge === "k6") return "k6";
  if (badge === "Schemathesis") return "schemathesis";
  return null;
}

export function filterRuns(runs: RunSummary[], filters: RunListFilters): RunSummary[] {
  const idQuery = filters.runId.trim().toLowerCase();

  return runs.filter((run) => {
    if (idQuery) {
      const haystack = [run.run_id, run.test_id, run.label].join(" ").toLowerCase();
      if (!haystack.includes(idQuery)) return false;
    }

    if (filters.status !== "all" && run.status !== filters.status) return false;

    if (filters.kind !== "all") {
      const key = runKindKey(run);
      if (key !== filters.kind) return false;
    }

    return true;
  });
}

export function hasActiveRunFilters(filters: RunListFilters): boolean {
  return (
    filters.runId.trim() !== "" || filters.status !== "all" || filters.kind !== "all"
  );
}
