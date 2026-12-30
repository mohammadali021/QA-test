import { useEffect, useMemo, useState } from "react";
import type { RunSummary } from "../types";
import {
  defaultRunListFilters,
  filterRuns,
  hasActiveRunFilters,
  type RunKindFilter,
  type RunListFilters,
  type RunStatusFilter,
} from "../lib/runFilters";
import { visibleRuns } from "../lib/runOrigin";
import { ConfirmDialog } from "./AppDialog";
import RunCard from "./RunCard";

const PAGE_SIZE = 20;

interface Props {
  runs: RunSummary[];
  activeRunId: string | null;
  filters: RunListFilters;
  onFiltersChange: (filters: RunListFilters) => void;
  onRefresh: () => void;
  onCancel: (runId: string) => void;
  onDeleteSelected: (runIds: string[]) => void;
  onGoApis?: () => void;
  grafanaUrl: string;
}

export default function ResultsPanel({
  runs,
  activeRunId,
  filters,
  onFiltersChange,
  onRefresh,
  onCancel,
  onDeleteSelected,
  onGoApis,
  grafanaUrl,
}: Props) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [page, setPage] = useState(1);

  const allVisible = useMemo(
    () =>
      visibleRuns(runs).sort(
        (a, b) => new Date(b.started_at).getTime() - new Date(a.started_at).getTime(),
      ),
    [runs],
  );

  const sorted = useMemo(() => filterRuns(allVisible, filters), [allVisible, filters]);

  useEffect(() => {
    setPage(1);
  }, [filters.runId, filters.status, filters.kind]);

  const updateFilter = <K extends keyof RunListFilters>(key: K, value: RunListFilters[K]) => {
    onFiltersChange({ ...filters, [key]: value });
  };

  const clearFilters = () => onFiltersChange(defaultRunListFilters);

  const deletableIds = useMemo(
    () => sorted.filter((r) => r.status !== "running").map((r) => r.run_id),
    [sorted],
  );

  const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));

  useEffect(() => {
    setPage((current) => Math.min(current, totalPages));
  }, [totalPages]);

  const pageRuns = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE;
    return sorted.slice(start, start + PAGE_SIZE);
  }, [sorted, page]);

  const rangeStart = sorted.length === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const rangeEnd = Math.min(page * PAGE_SIZE, sorted.length);
  const showPagination = sorted.length > PAGE_SIZE;

  const toggle = (runId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(runId)) next.delete(runId);
      else next.add(runId);
      return next;
    });
  };

  const selectAll = () => setSelected(new Set(deletableIds));
  const clearSelection = () => setSelected(new Set());
  const [confirmDeleteCount, setConfirmDeleteCount] = useState<number | null>(null);

  const handleDeleteSelected = () => {
    const ids = [...selected].filter((id) => deletableIds.includes(id));
    if (ids.length === 0) return;
    setConfirmDeleteCount(ids.length);
  };

  const confirmDeleteSelected = () => {
    const ids = [...selected].filter((id) => deletableIds.includes(id));
    if (ids.length === 0) {
      setConfirmDeleteCount(null);
      return;
    }
    onDeleteSelected(ids);
    clearSelection();
    setConfirmDeleteCount(null);
  };

  return (
    <div className="space-y-6">
      <div className="card flex flex-wrap items-center justify-between gap-4">
        <div>
          {allVisible.length > 0 && (
            <p className="text-sm text-slate-500">
              {hasActiveRunFilters(filters)
                ? `${sorted.length} از ${allVisible.length} گزارش`
                : `${allVisible.length} گزارش`}
              {showPagination ? ` · نمایش ${rangeStart}–${rangeEnd}` : null}
            </p>
          )}
          {allVisible.length === 0 && (
            <p className="text-sm text-slate-400">گزارش اجراهای تست اینجا نمایش داده می‌شود</p>
          )}
        </div>
        <div className="flex flex-wrap gap-3">
          <button className="btn-secondary" onClick={onRefresh}>
            بروزرسانی
          </button>
          {activeRunId && (
            <button className="btn-accent-rose" onClick={() => onCancel(activeRunId)}>
              لغو اجرای جاری
            </button>
          )}
          <a className="btn-secondary" href={grafanaUrl} target="_blank" rel="noreferrer">
            باز کردن Grafana
          </a>
        </div>
      </div>

      {allVisible.length > 0 && (
        <div className="card space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium text-slate-200">فیلتر نتایج</h3>
            <div className="flex flex-wrap items-center gap-2">
              {hasActiveRunFilters(filters) && (
                <>
                  <button
                    type="button"
                    className="btn-secondary px-3 py-1 text-xs"
                    onClick={() => {
                      void navigator.clipboard.writeText(window.location.href);
                    }}
                  >
                    کپی لینک فیلتر
                  </button>
                  <button type="button" className="btn-secondary px-3 py-1 text-xs" onClick={clearFilters}>
                    پاک کردن فیلترها
                  </button>
                </>
              )}
            </div>
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <div>
              <label className="label text-xs">شناسه نتیجه (run_id)</label>
              <input
                className="input text-sm font-mono"
                dir="ltr"
                placeholder="مثلاً a1b2c3d4"
                value={filters.runId}
                onChange={(e) => updateFilter("runId", e.target.value)}
              />
            </div>
            <div>
              <label className="label text-xs">وضعیت</label>
              <select
                className="input text-sm"
                value={filters.status}
                onChange={(e) => updateFilter("status", e.target.value as RunStatusFilter)}
              >
                <option value="all">همه</option>
                <option value="running">در حال اجرا</option>
                <option value="completed">موفق</option>
                <option value="failed">ناموفق</option>
                <option value="cancelled">لغو‌شده</option>
              </select>
            </div>
            <div>
              <label className="label text-xs">نوع</label>
              <select
                className="input text-sm"
                value={filters.kind}
                onChange={(e) => updateFilter("kind", e.target.value as RunKindFilter)}
              >
                <option value="all">همه</option>
                <option value="api">API</option>
                <option value="k6">k6</option>
                <option value="schedule">زمان‌بندی</option>
                <option value="schemathesis">Schemathesis</option>
              </select>
            </div>
          </div>
        </div>
      )}

      {sorted.length > 0 && (
        <div className="card flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <button className="btn-secondary text-sm" onClick={selectAll} disabled={deletableIds.length === 0}>
              انتخاب همه
            </button>
            <button className="btn-secondary text-sm" onClick={clearSelection} disabled={selected.size === 0}>
              پاک کردن انتخاب
            </button>
            <span className="text-sm text-slate-400">
              {selected.size} مورد از {deletableIds.length} گزارش قابل حذف
            </span>
          </div>
          <button
            className="btn-accent-rose disabled:opacity-40"
            disabled={selected.size === 0}
            onClick={handleDeleteSelected}
          >
            حذف گزارش‌های انتخاب‌شده ({selected.size})
          </button>
        </div>
      )}

      {allVisible.length === 0 && (
        <div className="card space-y-4 text-center">
          <p className="text-slate-400">هنوز تستی اجرا نشده</p>
          {onGoApis ? (
            <button type="button" className="btn-primary" onClick={onGoApis}>
              رفتن به APIها
            </button>
          ) : (
            <p className="text-sm text-slate-500">از بخش APIها یک endpoint انتخاب و اجرا کنید.</p>
          )}
        </div>
      )}

      {allVisible.length > 0 && sorted.length === 0 && (
        <div className="card space-y-3 text-center">
          <p className="text-slate-400">گزارشی با این فیلتر پیدا نشد.</p>
          <button type="button" className="btn-secondary" onClick={clearFilters}>
            پاک کردن فیلترها
          </button>
        </div>
      )}

      {pageRuns.map((run) => {
        const canSelect = run.status !== "running";
        return (
          <div key={run.run_id} className="flex items-start gap-3">
            <input
              type="checkbox"
              className="mt-6 h-4 w-4 shrink-0 rounded border-white/20 disabled:opacity-30"
              checked={selected.has(run.run_id)}
              disabled={!canSelect}
              onChange={() => toggle(run.run_id)}
              title={canSelect ? "انتخاب برای حذف" : "گزارش در حال اجراست"}
            />
            <div className="min-w-0 flex-1">
              <RunCard run={run} onCancel={onCancel} isActive={run.run_id === activeRunId} />
            </div>
          </div>
        );
      })}

      {showPagination && (
        <div className="card flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            className="btn-secondary text-sm"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            قبلی
          </button>
          <span className="text-sm text-slate-400">
            صفحه {page} از {totalPages}
          </span>
          <button
            type="button"
            className="btn-secondary text-sm"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
          >
            بعدی
          </button>
        </div>
      )}

      <ConfirmDialog
        open={confirmDeleteCount != null}
        title="حذف گزارش‌ها"
        description={
          confirmDeleteCount != null ? (
            <>
              <span className="font-semibold text-[color:var(--app-fg)]">{confirmDeleteCount}</span>{" "}
              گزارش انتخاب‌شده حذف شود؟
            </>
          ) : null
        }
        confirmLabel="حذف"
        onCancel={() => setConfirmDeleteCount(null)}
        onConfirm={confirmDeleteSelected}
      />
    </div>
  );
}
