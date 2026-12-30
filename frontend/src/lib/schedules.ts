export interface ScheduleJob {
  id: string;
  label: string;
  enabled: boolean;
  cron: string;
  login_before_run: boolean;
  scenario_ids: string[];
  setup_ids: string[];
  last_run_at?: string | null;
  last_auto_slot_at?: string | null;
  last_status?: string | null;
  last_result?: Record<string, unknown> | null;
}

export interface ScheduleJobTiming {
  id: string;
  enabled: boolean;
  cron: string;
  next_run_at: string | null;
  ms_until: number | null;
  is_due: boolean;
  active_slot_at: string | null;
  last_auto_slot_at?: string | null;
}

export interface ScheduleStatus {
  now: string;
  timezone: string;
  tick_seconds: number;
  grace_seconds: number;
  jobs: ScheduleJobTiming[];
  jobs_meta?: Array<{
    id: string;
    last_run_at?: string | null;
    last_status?: string | null;
  }>;
}

export function newScheduleId() {
  return `sched-${Date.now().toString(36)}`;
}

export type ScheduleRepeatKind = "minutes" | "hours" | "daily" | "weekly" | "custom";

export interface SchedulePreset {
  kind: ScheduleRepeatKind;
  intervalMinutes?: number;
  intervalHours?: number;
  hour?: number;
  minute?: number;
  weekday?: number;
  customCron?: string;
}

export const WEEKDAY_OPTIONS: { value: number; label: string }[] = [
  { value: 0, label: "یکشنبه" },
  { value: 1, label: "دوشنبه" },
  { value: 2, label: "سه‌شنبه" },
  { value: 3, label: "چهارشنبه" },
  { value: 4, label: "پنج‌شنبه" },
  { value: 5, label: "جمعه" },
  { value: 6, label: "شنبه" },
];

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/** Daily cron minute hour * * * from hour and minute */

export function dailyCron(hour: number, minute: number): string {
  const h = clamp(hour, 0, 23);
  const m = clamp(minute, 0, 59);
  return `${m} ${h} * * *`;
}

export function minutesCron(interval: number): string {
  return `*/${clamp(interval, 1, 59)} * * * *`;
}

export function hoursCron(interval: number, minute = 0): string {
  return `${clamp(minute, 0, 59)} */${clamp(interval, 1, 23)} * * *`;
}

export function weeklyCron(weekday: number, hour: number, minute: number): string {
  return `${clamp(minute, 0, 59)} ${clamp(hour, 0, 23)} * * ${clamp(weekday, 0, 6)}`;
}

export function defaultPreset(kind: ScheduleRepeatKind = "daily"): SchedulePreset {
  switch (kind) {
    case "minutes":
      return { kind, intervalMinutes: 15 };
    case "hours":
      return { kind, intervalHours: 2, minute: 0 };
    case "weekly":
      return { kind, weekday: 1, hour: 9, minute: 0 };
    case "custom":
      return { kind, customCron: "0 8 * * *" };
    default:
      return { kind: "daily", hour: 8, minute: 0 };
  }
}

export function parseCronPreset(cron: string): SchedulePreset {
  const raw = cron.trim();
  const parts = raw.split(/\s+/);
  if (parts.length < 5) {
    return { kind: "custom", customCron: raw || "0 8 * * *" };
  }

  const [min, hr, dom, mon, dow] = parts;

  const minEvery = min.match(/^\*\/(\d+)$/);
  if (minEvery && hr === "*" && dom === "*" && mon === "*" && dow === "*") {
    return { kind: "minutes", intervalMinutes: parseInt(minEvery[1], 10) };
  }

  const hrEvery = hr.match(/^\*\/(\d+)$/);
  if (hrEvery && dom === "*" && mon === "*" && dow === "*") {
    const minute = min === "*" ? 0 : parseInt(min, 10);
    if (Number.isFinite(minute)) {
      return { kind: "hours", intervalHours: parseInt(hrEvery[1], 10), minute };
    }
  }

  const minuteNum = parseInt(min, 10);
  const hourNum = parseInt(hr, 10);
  const dowNum = parseInt(dow, 10);
  if (
    dom === "*" &&
    mon === "*" &&
    dow !== "*" &&
    Number.isFinite(minuteNum) &&
    Number.isFinite(hourNum) &&
    Number.isFinite(dowNum)
  ) {
    return { kind: "weekly", minute: minuteNum, hour: hourNum, weekday: dowNum };
  }

  if (
    dom === "*" &&
    mon === "*" &&
    (dow === "*" || dow === "?") &&
    Number.isFinite(minuteNum) &&
    Number.isFinite(hourNum)
  ) {
    return { kind: "daily", minute: minuteNum, hour: hourNum };
  }

  return { kind: "custom", customCron: raw };
}

export function presetToCron(preset: SchedulePreset): string {
  switch (preset.kind) {
    case "minutes":
      return minutesCron(preset.intervalMinutes ?? 15);
    case "hours":
      return hoursCron(preset.intervalHours ?? 2, preset.minute ?? 0);
    case "daily":
      return dailyCron(preset.hour ?? 8, preset.minute ?? 0);
    case "weekly":
      return weeklyCron(preset.weekday ?? 1, preset.hour ?? 9, preset.minute ?? 0);
    case "custom":
      return (preset.customCron ?? "0 8 * * *").trim();
    default:
      return dailyCron(8, 0);
  }
}

export function describeSchedule(cron: string): string {
  const preset = parseCronPreset(cron);
  switch (preset.kind) {
    case "minutes":
      return `هر ${preset.intervalMinutes ?? 15} دقیقه`;
    case "hours": {
      const n = preset.intervalHours ?? 2;
      const m = preset.minute ?? 0;
      return m > 0 ? `هر ${n} ساعت (دقیقه ${m})` : `هر ${n} ساعت`;
    }
    case "daily":
      return `روزانه ${formatDailyTime(preset.hour ?? 8, preset.minute ?? 0)}`;
    case "weekly": {
      const day =
        WEEKDAY_OPTIONS.find((w) => w.value === preset.weekday)?.label ?? "—";
      return `هر ${day} ${formatDailyTime(preset.hour ?? 9, preset.minute ?? 0)}`;
    }
    case "custom":
      return preset.customCron ?? cron;
  }
}

export const REPEAT_KIND_OPTIONS: { value: ScheduleRepeatKind; label: string }[] = [
  { value: "minutes", label: "هر N دقیقه" },
  { value: "hours", label: "هر N ساعت" },
  { value: "daily", label: "روزانه" },
  { value: "weekly", label: "هفتگی" },
  { value: "custom", label: "cron" },
];

export function parseDailyCron(cron: string): { hour: number; minute: number } {
  const parts = cron.trim().split(/\s+/);
  if (parts.length >= 2) {
    const minute = parseInt(parts[0], 10);
    const hour = parseInt(parts[1], 10);
    if (Number.isFinite(minute) && Number.isFinite(hour)) {
      return { hour, minute };
    }
  }
  return { hour: 8, minute: 0 };
}

export function formatDailyTime(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export const SCHEDULE_TZ = "Asia/Tehran";

function getZonedParts(date: Date, timeZone: string) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts: Record<string, string> = {};
  for (const p of fmt.formatToParts(date)) {
    if (p.type !== "literal") parts[p.type] = p.value;
  }
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

function zonedWallTimeToDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): Date {
  let guess = Date.UTC(year, month - 1, day, hour, minute, second);
  for (let i = 0; i < 3; i++) {
    const parts = getZonedParts(new Date(guess), timeZone);
    const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    const desired = Date.UTC(year, month - 1, day, hour, minute, second);
    guess += desired - asUtc;
  }
  return new Date(guess);
}

/** Next run time for daily cron (minute hour * * *) — Asia/Tehran like the server */

export function nextRunFromCron(cron: string, now = new Date()): Date | null {
  const parts = cron.trim().split(/\s+/);
  if (parts.length < 2) return null;
  const targetMinute = parseInt(parts[0], 10);
  const targetHour = parseInt(parts[1], 10);
  if (!Number.isFinite(targetMinute) || !Number.isFinite(targetHour)) return null;

  const local = getZonedParts(now, SCHEDULE_TZ);
  const passed =
    local.hour > targetHour ||
    (local.hour === targetHour && local.minute >= targetMinute);

  return zonedWallTimeToDate(
    local.year,
    local.month,
    local.day + (passed ? 1 : 0),
    targetHour,
    targetMinute,
    0,
    SCHEDULE_TZ,
  );
}

export function msUntilNextRun(cron: string, now = new Date()): number | null {
  const next = nextRunFromCron(cron, now);
  if (!next) return null;
  return Math.max(0, next.getTime() - now.getTime());
}

export function formatClock(now: Date): string {
  return now.toLocaleTimeString("fa-IR", {
    timeZone: SCHEDULE_TZ,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function formatDateTime(date: Date): string {
  return date.toLocaleString("fa-IR", {
    timeZone: SCHEDULE_TZ,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatServerClock(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleTimeString("fa-IR", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function formatServerDateTime(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("fa-IR", {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function timingByJobId(status: ScheduleStatus | null): Map<string, ScheduleJobTiming> {
  const map = new Map<string, ScheduleJobTiming>();
  if (!status) return map;
  for (const job of status.jobs) {
    if (job.id) map.set(job.id, job);
  }
  return map;
}

export function formatCountdown(ms: number): string {
  if (ms <= 0) return "هم‌اکنون (در حال اجرا)";
  const totalSec = Math.ceil(ms / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} روز`);
  if (hours > 0) parts.push(`${hours} ساعت`);
  if (minutes > 0) parts.push(`${minutes} دقیقه`);
  if (parts.length === 0) parts.push(`${seconds} ثانیه`);
  else if (days === 0 && hours === 0 && minutes <= 2) parts.push(`${seconds} ثانیه`);
  return parts.join(" و ");
}

export function normalizeSchedule(raw: unknown): ScheduleJob | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string") return null;

  let scenarioIds: string[] = [];
  if (Array.isArray(r.scenario_ids)) {
    scenarioIds = r.scenario_ids.map(String).filter(Boolean);
  }

  let setupIds: string[] = [];
  if (Array.isArray(r.setup_ids)) {
    setupIds = r.setup_ids.map(String).filter(Boolean);
  }

  return {
    id: r.id,
    label: typeof r.label === "string" ? r.label : "وظیفه بدون نام",
    enabled: r.enabled !== false,
    cron: typeof r.cron === "string" ? r.cron : dailyCron(8, 0),
    login_before_run: r.login_before_run !== false,
    scenario_ids: scenarioIds,
    setup_ids: setupIds,
    last_run_at: typeof r.last_run_at === "string" ? r.last_run_at : null,
    last_auto_slot_at: typeof r.last_auto_slot_at === "string" ? r.last_auto_slot_at : null,
    last_status: typeof r.last_status === "string" ? r.last_status : null,
    last_result:
      r.last_result && typeof r.last_result === "object"
        ? (r.last_result as Record<string, unknown>)
        : null,
  };
}

export function normalizeSchedules(raw: unknown[]): ScheduleJob[] {
  return raw.map(normalizeSchedule).filter((j): j is ScheduleJob => j !== null);
}

export function defaultSchedule(partial?: Partial<ScheduleJob>): ScheduleJob {
  return {
    id: newScheduleId(),
    label: "وظیفه جدید",
    enabled: true,
    cron: dailyCron(8, 0),
    login_before_run: true,
    scenario_ids: [],
    setup_ids: [],
    ...partial,
  };
}
