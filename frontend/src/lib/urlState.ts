import type { AppTab } from "../components/AppShell";
import {
  defaultRunListFilters,
  type RunKindFilter,
  type RunListFilters,
  type RunStatusFilter,
} from "./runFilters";

const VALID_TABS: AppTab[] = [
  "settings",
  "swagger",
  "api-rules",
  "setups",
  "scenarios-api",
  "scenarios-k6",
  "schedules",
  "cicd",
  "results",
  "guide",
  "users",
];

const VALID_STATUS: RunStatusFilter[] = ["all", "running", "completed", "failed", "cancelled"];
const VALID_KIND: RunKindFilter[] = ["all", "api", "k6", "schedule", "schemathesis"];

export interface AppUrlState {
  tab: AppTab | null;
  filters: RunListFilters;
}

function parseStatus(value: string | null): RunStatusFilter {
  if (value && VALID_STATUS.includes(value as RunStatusFilter)) {
    return value as RunStatusFilter;
  }
  return "all";
}

function parseKind(value: string | null): RunKindFilter {
  if (value && VALID_KIND.includes(value as RunKindFilter)) {
    return value as RunKindFilter;
  }
  return "all";
}

function parseTab(value: string | null): AppTab | null {
  if (value && VALID_TABS.includes(value as AppTab)) {
    return value as AppTab;
  }
  return null;
}

export function readAppUrlState(search = window.location.search): AppUrlState {
  const params = new URLSearchParams(search);
  const runId = (params.get("id") || params.get("run_id") || "").trim();
  const filters: RunListFilters = {
    runId,
    status: parseStatus(params.get("status")),
    kind: parseKind(params.get("kind")),
  };

  let tab = parseTab(params.get("tab"));
  if (!tab && (runId || filters.status !== "all" || filters.kind !== "all")) {
    tab = "results";
  }

  return { tab, filters };
}

export function writeAppUrlState(state: { tab: AppTab; filters: RunListFilters }): void {
  const params = new URLSearchParams();

  if (state.tab !== "swagger") {
    params.set("tab", state.tab);
  }

  const runId = state.filters.runId.trim();
  if (runId) params.set("id", runId);

  if (state.filters.status !== "all") {
    params.set("status", state.filters.status);
  }

  if (state.filters.kind !== "all") {
    params.set("kind", state.filters.kind);
  }

  const search = params.toString();
  const next = search ? `?${search}` : window.location.pathname;
  const current = window.location.pathname + window.location.search;
  if (next !== current) {
    window.history.replaceState(null, "", next);
  }
}

/** Direct results link — for CI/CD and sharing */

export function buildResultsUrl(
  runId: string,
  opts?: { status?: RunStatusFilter; kind?: RunKindFilter; origin?: string },
): string {
  const params = new URLSearchParams();
  params.set("tab", "results");
  const id = runId.trim();
  if (id) params.set("id", id);
  if (opts?.status && opts.status !== "all") params.set("status", opts.status);
  if (opts?.kind && opts.kind !== "all") params.set("kind", opts.kind);
  const base = (opts?.origin ?? window.location.origin).replace(/\/$/, "");
  return `${base}/?${params.toString()}`;
}

export function mergeRunListFilters(partial?: Partial<RunListFilters>): RunListFilters {
  return { ...defaultRunListFilters, ...partial };
}
