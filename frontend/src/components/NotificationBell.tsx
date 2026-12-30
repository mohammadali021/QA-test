import { useEffect, useRef, useState } from "react";
import { formatNotificationTime } from "../lib/notifications";
import { IconBell, IconX } from "./NavIcons";
import { useNotifications } from "./NotificationProvider";

const TONE_DOT = {
  info: "bg-shahab-500",
  success: "bg-emerald-500",
  error: "bg-rose-500",
} as const;

export default function NotificationBell() {
  const { items, unreadCount, markAllRead, clearAll, remove } = useNotifications();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    markAllRead();

    const onPointer = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, markAllRead]);

  return (
    <div className="relative shrink-0" ref={rootRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="اعلان‌ها"
        aria-label="اعلان‌ها"
        aria-expanded={open}
        className="relative flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-slate-400 transition hover:bg-white/10 hover:text-slate-200 dark:border-white/10"
      >
        <IconBell className="h-5 w-5" />
        {unreadCount > 0 ? (
          <span className="absolute -left-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white">
            {unreadCount > 9 ? "۹+" : unreadCount.toLocaleString("fa-IR")}
          </span>
        ) : null}
      </button>

      {open ? (
        <div className="absolute left-0 top-full z-[70] mt-2 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-white/10 bg-[var(--toast-bg)] shadow-2xl backdrop-blur-xl">
          <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3 py-2.5">
            <p className="text-sm font-semibold text-white">اعلان‌ها</p>
            <button
              type="button"
              className="text-xs text-slate-400 transition hover:text-slate-200 disabled:opacity-40"
              disabled={items.length === 0}
              onClick={clearAll}
            >
              پاک کردن همه
            </button>
          </div>

          {items.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-slate-500">اعلانی نیست</p>
          ) : (
            <ul className="max-h-[24rem] overflow-y-auto">
              {items.map((item) => (
                <li
                  key={item.id}
                  className={`border-b border-white/5 px-3 py-3 last:border-b-0 ${
                    item.read ? "opacity-80" : "bg-shahab-500/5"
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    <span
                      className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${TONE_DOT[item.tone]}`}
                      aria-hidden
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm leading-6 text-slate-200">{item.text}</p>
                      <p className="mt-1 text-[11px] text-slate-500">{formatNotificationTime(item.at)}</p>
                    </div>
                    <button
                      type="button"
                      className="rounded-lg p-1 text-slate-500 transition hover:bg-white/5 hover:text-slate-300"
                      aria-label="حذف اعلان"
                      onClick={() => remove(item.id)}
                    >
                      <IconX className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
