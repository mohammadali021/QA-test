import type { ReactNode } from "react";

interface Props {
  title: string;
  onClick: () => void;
  disabled?: boolean;
  variant?: "default" | "primary" | "danger";
  children: ReactNode;
}

export default function IconActionButton({
  title,
  onClick,
  disabled,
  variant = "default",
  children,
}: Props) {
  const variantClass =
    variant === "primary"
      ? "border-shahab-500/40 bg-shahab-500/10 text-shahab-100 hover:bg-shahab-500/20"
      : variant === "danger"
        ? "border-rose-500/30 text-rose-300 hover:bg-rose-500/10"
        : "border-white/10 bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white";

  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition disabled:cursor-not-allowed disabled:opacity-50 ${variantClass}`}
    >
      {children}
    </button>
  );
}
