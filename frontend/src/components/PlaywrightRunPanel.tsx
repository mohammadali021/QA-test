import { useEffect, useMemo, useRef } from "react";
import PlaywrightVideoPlayer from "./PlaywrightVideoPlayer";

interface Props {
  log: string | null;
  videoUrl: string | null;
}

function splitLog(log: string): { summary: string; body: string } {
  const marker = "=== خروجی Playwright ===";
  if (!log.includes("=== خلاصه اجرا ===")) {
    return { summary: "", body: log };
  }
  const idx = log.indexOf(marker);
  if (idx < 0) {
    return { summary: log.trim(), body: "" };
  }
  return {
    summary: log.slice(0, idx).trim(),
    body: log.slice(idx).trim(),
  };
}

export default function PlaywrightRunPanel({ log, videoUrl }: Props) {
  const bodyRef = useRef<HTMLPreElement>(null);
  const parts = useMemo(() => (log ? splitLog(log) : { summary: "", body: "" }), [log]);

  useEffect(() => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [log]);

  if (!log && !videoUrl) return null;

  return (
    <div className="mt-4 space-y-4 rounded-xl border border-slate-200/80 bg-slate-50/80 p-4 dark:border-white/10 dark:bg-white/[0.03]">
      {parts.summary && (
        <div>
          <p className="mb-2 text-sm font-medium text-slate-700 dark:text-white">خلاصه</p>
          <pre
            dir="rtl"
            className="rounded-lg border border-amber-600/25 bg-amber-50 p-3 font-mono text-xs leading-relaxed text-amber-900 whitespace-pre-wrap dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100"
          >
            {parts.summary}
          </pre>
        </div>
      )}
      {parts.body && (
        <div>
          <p className="mb-2 text-sm font-medium text-slate-700 dark:text-white">لاگ کامل Playwright</p>
          <pre
            ref={bodyRef}
            dir="ltr"
            className="max-h-96 overflow-auto rounded-lg border border-slate-200 bg-white p-3 font-mono text-xs leading-relaxed text-slate-700 whitespace-pre-wrap text-left dark:border-white/10 dark:bg-black/40 dark:text-slate-200"
          >
            {parts.body}
          </pre>
        </div>
      )}
      {!parts.body && log && (
        <div>
          <p className="mb-2 text-sm font-medium text-slate-700 dark:text-white">لاگ Playwright</p>
          <pre
            ref={bodyRef}
            dir="ltr"
            className="max-h-96 overflow-auto rounded-lg border border-slate-200 bg-white p-3 font-mono text-xs leading-relaxed text-slate-700 whitespace-pre-wrap text-left dark:border-white/10 dark:bg-black/40 dark:text-slate-200"
          >
            {log}
          </pre>
        </div>
      )}
      <PlaywrightVideoPlayer videoUrl={videoUrl} />
    </div>
  );
}
