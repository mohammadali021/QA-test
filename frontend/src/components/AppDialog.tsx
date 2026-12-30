import { useEffect, type ReactNode } from "react";

interface AppDialogProps {
  open: boolean;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  maxWidthClass?: string;
  busy?: boolean;
  onClose: () => void;
}

export function AppDialog({
  open,
  title,
  description,
  children,
  footer,
  maxWidthClass = "max-w-md",
  busy = false,
  onClose,
}: AppDialogProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-[2px] dark:bg-black/65"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className={`w-full ${maxWidthClass} rounded-2xl border border-[color:var(--surface-border)] bg-[color:var(--surface)] p-5 shadow-2xl shadow-slate-900/20 dark:shadow-black/40`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="app-dialog-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="app-dialog-title" className="text-lg font-bold text-[color:var(--app-fg)]">
          {title}
        </h3>
        {description ? (
          <div className="mt-2 text-sm leading-6 text-[color:var(--muted)]">{description}</div>
        ) : null}
        {children ? <div className="mt-4">{children}</div> : null}
        {footer ? <div className="mt-5 flex flex-wrap items-center justify-end gap-2">{footer}</div> : null}
      </div>
    </div>
  );
}

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "danger" | "primary";
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = "تأیید",
  cancelLabel = "انصراف",
  tone = "danger",
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const confirmClass =
    tone === "danger"
      ? "inline-flex min-w-[6.5rem] items-center justify-center rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
      : "btn-primary min-w-[6.5rem]";

  return (
    <AppDialog
      open={open}
      title={title}
      description={description}
      busy={busy}
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="btn-secondary" disabled={busy} onClick={onCancel}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={confirmClass}
            disabled={busy}
            onClick={onConfirm}
            autoFocus
          >
            {busy ? "لطفاً صبر کنید..." : confirmLabel}
          </button>
        </>
      }
    />
  );
}
