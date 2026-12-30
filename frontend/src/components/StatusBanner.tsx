import { useEffect } from "react";
import { detectTone, type NotificationTone } from "../lib/notifications";
import { useNotifications } from "./NotificationProvider";

const TONE_CLASS: Record<NotificationTone, string> = {
  info: "border-shahab-500/40 text-shahab-800 shadow-shahab-500/10 dark:text-shahab-100",
  success: "border-emerald-500/40 text-emerald-800 shadow-emerald-500/10 dark:text-emerald-100",
  error: "border-rose-500/40 text-rose-800 shadow-rose-500/10 dark:text-rose-100",
};

const DOT_CLASS: Record<NotificationTone, string> = {
  info: "bg-shahab-500",
  success: "bg-emerald-500",
  error: "bg-rose-500",
};

interface Props {
  message: string;
  onDismiss: () => void;
  autoHideMs?: number;
}

/** Floating toast — bottom-left; also recorded in the bell list */

export default function StatusBanner({ message, onDismiss, autoHideMs = 6000 }: Props) {
  const { push } = useNotifications();

  useEffect(() => {
    if (!message) return;
    push(message);
  }, [message, push]);

  useEffect(() => {
    if (!message || autoHideMs <= 0) return;
    const tone = detectTone(message);
    const ms = tone === "error" ? Math.max(autoHideMs, 10000) : autoHideMs;
    const timer = window.setTimeout(onDismiss, ms);
    return () => window.clearTimeout(timer);
  }, [message, autoHideMs, onDismiss]);

  if (!message) return null;

  const tone = detectTone(message);

  return (
    <div
      className="pointer-events-none fixed bottom-6 left-6 z-[80] flex w-[min(24rem,calc(100vw-3rem))] flex-col gap-2"
      aria-live="polite"
    >
      <div
        className={`pointer-events-auto flex items-start gap-3 rounded-2xl border px-4 py-3.5 text-sm shadow-2xl backdrop-blur-xl animate-toast-in ${TONE_CLASS[tone]}`}
        style={{ background: "var(--toast-bg)" }}
        role="status"
      >
        <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${DOT_CLASS[tone]}`} aria-hidden />
        <p className="min-w-0 flex-1 leading-6">{message}</p>
        <button
          type="button"
          onClick={onDismiss}
          className="shrink-0 rounded-lg px-2 py-0.5 text-xs text-slate-400 transition hover:bg-black/5 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-white"
          aria-label="بستن اعلان"
        >
          بستن
        </button>
      </div>
    </div>
  );
}
