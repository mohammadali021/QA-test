export function methodClass(method: string): string {
  return `method-${method.toLowerCase()}`;
}

export function formatContractSummary(metrics: Record<string, unknown>): string {
  const passed = metrics.cases_passed ?? metrics.passed;
  const failed = metrics.cases_failed ?? metrics.failed;
  const total = metrics.total ?? (Number(passed || 0) + Number(failed || 0));
  if (passed == null && failed == null) return "—";
  return `موفق: ${passed ?? 0} | ناموفق: ${failed ?? 0} | کل: ${total ?? 0}`;
}

export function formatMetrics(metrics: Record<string, unknown>): string {
  if (metrics?.tool === "schemathesis") {
    return formatContractSummary(metrics);
  }
  if (!metrics || !metrics.metrics) return "—";
  const m = metrics.metrics as Record<string, { values?: Record<string, number> }>;
  const lines: string[] = [];
  for (const [key, val] of Object.entries(m)) {
    if (val?.values) {
      const parts = Object.entries(val.values)
        .map(([k, v]) => `${k}: ${typeof v === "number" ? v.toFixed(2) : v}`)
        .join(" | ");
      lines.push(`${key}: ${parts}`);
    }
  }
  return lines.slice(0, 8).join("\n") || "—";
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null) return "—";
  if (seconds < 60) return `${seconds.toFixed(1)} ثانیه`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m} دقیقه و ${s} ثانیه`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("fa-IR", {
      dateStyle: "short",
      timeStyle: "medium",
    });
  } catch {
    return iso;
  }
}

export function statusLabel(status: string): string {
  switch (status) {
    case "completed":
      return "موفق";
    case "failed":
      return "ناموفق";
    case "running":
      return "در حال اجرا";
    case "cancelled":
      return "لغو شده";
    case "pending":
      return "در صف";
    default:
      return status;
  }
}

export function contractStatusLabel(child: {
  status: string;
  contract_failed: number;
  contract_passed: number;
}): string {
  if (child.status === "running") return "در حال اجرا";
  if (child.status === "pending") return "در صف";
  if (child.status === "cancelled") return "لغو شده";
  if (child.contract_failed > 0) return "یافته";
  if (child.status === "failed") return "خطای اجرا";
  return "بدون یافته";
}

export function contractStatusColor(child: {
  status: string;
  contract_failed: number;
}): string {
  if (child.status === "running") return "bg-amber-500/20 text-amber-300";
  if (child.status === "pending") return "bg-white/5 text-slate-500";
  if (child.status === "cancelled") return "bg-slate-500/20 text-slate-400";
  if (child.contract_failed > 0) return "bg-orange-500/20 text-orange-200";
  if (child.status === "failed") return "bg-rose-500/20 text-rose-300";
  return "bg-emerald-500/20 text-emerald-300";
}

export function statusColor(status: string): string {
  switch (status) {
    case "completed":
      return "bg-emerald-500/20 text-emerald-300";
    case "failed":
      return "bg-rose-500/20 text-rose-300";
    case "running":
      return "bg-amber-500/20 text-amber-300";
    case "cancelled":
      return "bg-slate-500/20 text-slate-400";
    case "pending":
      return "bg-white/5 text-slate-500";
    default:
      return "bg-slate-500/20 text-slate-300";
  }
}

export function formatSchemathesisLog(log: string): string {
  if (!log) return "—";
  return log;
}

/** Error/finding summary for inline display under each API */

export function extractSchemathesisFailureExcerpt(log: string): string {
  if (!log) return "";

  const execErr = log.indexOf("Test Execution Error");
  if (execErr >= 0) {
    const chunk = log.slice(execErr, execErr + 2500).trim();
    const summaryIdx = chunk.indexOf("======= SUMMARY");
    return summaryIdx > 0 ? chunk.slice(0, summaryIdx).trim() : chunk;
  }

  const failuresIdx = log.indexOf("FAILURES");
  if (failuresIdx >= 0) {
    const chunk = log.slice(failuresIdx);
    const summaryIdx = chunk.indexOf("======= SUMMARY");
    const body = summaryIdx > 0 ? chunk.slice(0, summaryIdx) : chunk.slice(0, 4000);
    return body.trim();
  }

  const summaryMatch = log.match(/(\d+\s+passed[^\n]*\n[^\n]*failed[^\n]*)/i);
  if (summaryMatch) return summaryMatch[1].trim();

  const lines = log.split("\n").filter((l) => l.trim());
  return lines.slice(-15).join("\n");
}

export function extractLogSummary(log: string): string {
  if (!log) return "—";
  const lines = log.split("\n").filter((l) =>
    /http_req|checks_|running|✓|✗|default|thresholds/i.test(l),
  );
  return lines.slice(-12).join("\n") || log.slice(-600);
}
