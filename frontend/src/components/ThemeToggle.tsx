import { useTheme } from "./ThemeProvider";
import { themeLabel } from "../lib/theme";
import { IconThemeDark, IconThemeLight } from "./NavIcons";

interface Props {
  expanded: boolean;
}

export default function ThemeToggle({ expanded }: Props) {
  const { preference, cycleTheme } = useTheme();

  const Icon = preference === "light" ? IconThemeLight : IconThemeDark;

  const base =
    "rounded-xl text-slate-500 transition hover:bg-black/5 hover:text-slate-700 dark:hover:bg-white/5 dark:hover:text-slate-200";

  if (expanded) {
    return (
      <button
        type="button"
        onClick={cycleTheme}
        title={`تم: ${themeLabel(preference)} — کلیک برای تغییر`}
        className={`flex w-full items-center justify-center gap-2 px-2 py-2.5 text-sm font-medium ${base}`}
      >
        <Icon className="h-5 w-5 shrink-0" />
        <span>تم: {themeLabel(preference)}</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={cycleTheme}
      title={`تم: ${themeLabel(preference)}`}
      aria-label={`تم ${themeLabel(preference)}`}
      className={`flex w-full items-center justify-center py-2.5 ${base}`}
    >
      <Icon className="h-5 w-5" />
    </button>
  );
}
