import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import BolootAcornLogo from "./BolootAcornLogo";
import StatusBanner from "./StatusBanner";
import {
  IconApi,
  IconK6,
  IconLogout,
  IconResults,
  IconRules,
  IconScenarios,
  IconSchedule,
  IconSettings,
  IconSetup,
  IconUsers,
  IconCicd,
  IconGuide,
  IconSidebarCollapse,
  IconSidebarExpand,
} from "./NavIcons";
import ThemeToggle from "./ThemeToggle";
import NotificationBell from "./NotificationBell";

export type AppTab =
  | "settings"
  | "swagger"
  | "api-rules"
  | "setups"
  | "scenarios-api"
  | "scenarios-k6"
  | "schedules"
  | "cicd"
  | "results"
  | "guide"
  | "users";

type IconComponent = ComponentType<{ className?: string }>;

interface NavItem {
  id: AppTab;
  label: string;
  Icon: IconComponent;
  adminOnly?: boolean;
}

interface NavGroup {
  title?: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    items: [{ id: "settings", label: "تنظیمات", Icon: IconSettings }],
  },
  {
    title: "مرور",
    items: [{ id: "swagger", label: "APIها", Icon: IconApi }],
  },
  {
    title: "مشترک",
    items: [
      { id: "api-rules", label: "قوانین", Icon: IconRules },
      { id: "setups", label: "Setup و Token", Icon: IconSetup },
    ],
  },
  {
    title: "تست API",
    items: [{ id: "scenarios-api", label: "سناریو API", Icon: IconScenarios }],
  },
  {
    title: "تست فشار k6",
    items: [{ id: "scenarios-k6", label: "سناریو k6", Icon: IconK6 }],
  },
  {
    items: [
      { id: "schedules", label: "زمان‌بندی", Icon: IconSchedule },
      { id: "cicd", label: "CI/CD", Icon: IconCicd },
      { id: "results", label: "نتایج", Icon: IconResults },
      { id: "users", label: "کاربران", Icon: IconUsers, adminOnly: true },
    ],
  },
];

export const TAB_TITLES: Record<AppTab, string> = {
  settings: "تنظیمات",
  swagger: "APIها",
  "api-rules": "قوانین",
  setups: "Setup و Token",
  "scenarios-api": "سناریو API",
  "scenarios-k6": "سناریو k6",
  schedules: "زمان‌بندی",
  cicd: "CI/CD",
  results: "نتایج",
  guide: "راهنما",
  users: "کاربران",
};

const SIDEBAR_KEY = "boloot_sidebar_expanded";

function readSidebarExpanded(): boolean {
  try {
    const raw = localStorage.getItem(SIDEBAR_KEY);
    if (raw === null) return true;
    return raw === "1";
  } catch {
    return true;
  }
}

interface Props {
  tab: AppTab;
  onTabChange: (tab: AppTab) => void;
  username: string;
  isStaff: boolean;
  message: string;
  onDismissMessage: () => void;
  onLogout: () => void;
  children: ReactNode;
}

export default function AppShell({
  tab,
  onTabChange,
  username,
  isStaff,
  message,
  onDismissMessage,
  onLogout,
  children,
}: Props) {
  const [expanded, setExpanded] = useState(readSidebarExpanded);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_KEY, expanded ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [expanded]);

  const groups = NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((n) => !n.adminOnly || isStaff),
  })).filter((group) => group.items.length > 0);

  const iconClass = expanded ? "h-6 w-6" : "h-5 w-5";
  const footerIconClass = expanded ? "h-5 w-5" : "h-5 w-5";

  return (
    <div className="app-shell-bg min-h-screen">
      <div className="mx-auto flex min-h-screen max-w-[1600px]">
        <aside
          className={`app-sidebar sticky top-0 flex h-screen shrink-0 flex-col border-l transition-[width] duration-200 ease-out ${
            expanded ? "w-[16.5rem]" : "w-[4.25rem]"
          }`}
        >
          <div
            className={`flex items-center border-b border-white/5 ${
              expanded ? "gap-3 px-3 py-4" : "flex-col gap-2 px-2 py-3"
            }`}
          >
            <BolootAcornLogo className={`shrink-0 text-shahab-400 ${expanded ? "h-9 w-9" : "h-8 w-8"}`} />
            {expanded ? (
              <div className="min-w-0 flex-1">
                <p className="truncate text-base font-bold text-white">بلوط</p>
                <p className="truncate text-xs text-slate-500">سامانه تست API</p>
              </div>
            ) : null}
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              title={expanded ? "جمع کردن منو" : "باز کردن منو"}
              aria-label={expanded ? "جمع کردن منو" : "باز کردن منو"}
              aria-expanded={expanded}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition hover:bg-white/5 hover:text-slate-200"
            >
              {expanded ? (
                <IconSidebarCollapse className="h-5 w-5" />
              ) : (
                <IconSidebarExpand className="h-5 w-5" />
              )}
            </button>
          </div>

          <nav className={`flex-1 overflow-y-auto ${expanded ? "space-y-4 p-2.5" : "space-y-2 p-1.5"}`}>
            {groups.map((group, groupIdx) => (
              <div key={group.title ?? `group-${groupIdx}`}>
                {group.title && expanded ? (
                  <p className="mb-1.5 px-2.5 text-xs font-semibold text-slate-500">{group.title}</p>
                ) : null}
                {!expanded && groupIdx > 0 ? (
                  <div className="mx-auto mb-2 h-px w-6 bg-white/10" aria-hidden />
                ) : null}
                <div className={expanded ? "space-y-1" : "space-y-1"}>
                  {group.items.map((item) => {
                    const active = tab === item.id;
                    const { Icon } = item;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        title={item.label}
                        onClick={() => onTabChange(item.id)}
                        className={`flex w-full items-center rounded-xl transition ${
                          expanded
                            ? "gap-3 px-3 py-2.5 text-[15px] font-medium"
                            : "justify-center px-0 py-2.5"
                        } ${
                          active
                            ? "bg-shahab-500/15 text-shahab-100 ring-1 ring-shahab-500/30"
                            : "text-slate-400 hover:bg-white/5 hover:text-slate-200"
                        }`}
                      >
                        <span className={`shrink-0 ${active ? "text-shahab-400" : "text-slate-500"}`}>
                          <Icon className={iconClass} />
                        </span>
                        {expanded ? <span className="truncate">{item.label}</span> : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>

          <div className={`shrink-0 space-y-2 border-t border-white/5 ${expanded ? "p-2.5" : "p-1.5"}`}>
            <ThemeToggle expanded={expanded} />

            {expanded ? (
              <div className="rounded-xl border border-white/5 bg-white/[0.03] px-3 py-2.5">
                <div className="flex items-center gap-2.5">
                  <span
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-shahab-500/15 text-sm font-bold text-shahab-300 ring-1 ring-shahab-500/25"
                    aria-hidden
                  >
                    {username.trim().charAt(0).toUpperCase() || "?"}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-white" dir="ltr" title={username}>
                      {username}
                    </p>
                    <span
                      className={`mt-0.5 inline-flex rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                        isStaff
                          ? "bg-amber-500/15 text-amber-200 ring-1 ring-amber-500/20"
                          : "bg-slate-500/15 text-slate-400 ring-1 ring-white/5"
                      }`}
                    >
                      {isStaff ? "مدیر" : "کاربر"}
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              <div
                className="mx-auto flex h-9 w-9 items-center justify-center rounded-full bg-shahab-500/15 text-sm font-bold text-shahab-300 ring-1 ring-shahab-500/25"
                title={username}
                aria-hidden
              >
                {username.trim().charAt(0).toUpperCase() || "?"}
              </div>
            )}

            {expanded ? (
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => onTabChange("guide")}
                  title="راهنمای کاربری"
                  className={`flex items-center justify-center gap-1.5 rounded-xl px-2 py-2.5 text-sm font-medium transition ${
                    tab === "guide"
                      ? "bg-shahab-500/15 text-shahab-100 ring-1 ring-shahab-500/30"
                      : "text-slate-500 hover:bg-white/5 hover:text-slate-300"
                  }`}
                >
                  <IconGuide className={`shrink-0 ${footerIconClass} ${tab === "guide" ? "text-shahab-400" : ""}`} />
                  <span className="truncate">راهنما</span>
                </button>
                <button
                  type="button"
                  onClick={onLogout}
                  title="خروج از سامانه"
                  className="flex items-center justify-center gap-1.5 rounded-xl px-2 py-2.5 text-sm font-medium text-slate-500 transition hover:bg-white/5 hover:text-rose-300"
                >
                  <IconLogout className={`shrink-0 ${footerIconClass}`} />
                  <span className="truncate">خروج</span>
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-1">
                <button
                  type="button"
                  onClick={() => onTabChange("guide")}
                  title="راهنما"
                  className={`flex items-center justify-center rounded-xl py-2.5 transition ${
                    tab === "guide"
                      ? "bg-shahab-500/15 text-shahab-100 ring-1 ring-shahab-500/30"
                      : "text-slate-500 hover:bg-white/5 hover:text-slate-300"
                  }`}
                >
                  <IconGuide className={`${footerIconClass} ${tab === "guide" ? "text-shahab-400" : ""}`} />
                </button>
                <button
                  type="button"
                  onClick={onLogout}
                  title="خروج"
                  className="flex items-center justify-center rounded-xl py-2.5 text-slate-500 transition hover:bg-white/5 hover:text-rose-300"
                >
                  <IconLogout className={footerIconClass} />
                </button>
              </div>
            )}
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <main className="flex-1 px-6 py-5">
            <header className="mb-5 flex items-center justify-between gap-4 border-b border-white/5 pb-4">
              <h1 className="min-w-0 text-lg font-bold text-white">{TAB_TITLES[tab]}</h1>
              <NotificationBell />
            </header>
            {children}
          </main>
        </div>
      </div>
      <StatusBanner message={message} onDismiss={onDismissMessage} />
    </div>
  );
}
