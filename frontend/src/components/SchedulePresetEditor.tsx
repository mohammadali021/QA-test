import { useEffect, useState } from "react";
import {
  REPEAT_KIND_OPTIONS,
  WEEKDAY_OPTIONS,
  defaultPreset,
  describeSchedule,
  formatDailyTime,
  parseCronPreset,
  presetToCron,
  type SchedulePreset,
  type ScheduleRepeatKind,
} from "../lib/schedules";

interface Props {
  jobId: string;
  cron: string;
  onChange: (cron: string) => void;
  nextRunHint?: string | null;
}

export default function SchedulePresetEditor({ jobId, cron, onChange, nextRunHint }: Props) {
  const parsed = parseCronPreset(cron);
  const [kind, setKind] = useState<ScheduleRepeatKind>(parsed.kind);

  useEffect(() => {
    setKind(parseCronPreset(cron).kind);
  }, [jobId]);

  const preset = kind === "custom" ? { kind: "custom" as const, customCron: cron } : parseCronPreset(cron);

  const applyPreset = (next: SchedulePreset) => {
    onChange(presetToCron(next));
  };

  const setKindAndApply = (nextKind: ScheduleRepeatKind) => {
    setKind(nextKind);
    if (nextKind === "custom") {
      onChange(cron.trim() || "0 8 * * *");
      return;
    }
    applyPreset(defaultPreset(nextKind));
  };

  return (
    <div className="space-y-3">
      <div>
        <label className="label">نوع تکرار</label>
        <select
          className="input"
          value={kind}
          onChange={(e) => setKindAndApply(e.target.value as ScheduleRepeatKind)}
        >
          {REPEAT_KIND_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <p className="mt-1.5 text-xs text-slate-500">
          {kind === "custom" ? cron : describeSchedule(cron)}
        </p>
      </div>

      {kind === "minutes" && (
        <div>
          <label className="label">فاصله (دقیقه)</label>
          <input
            type="number"
            className="input"
            min={1}
            max={59}
            dir="ltr"
            value={preset.intervalMinutes ?? 15}
            onChange={(e) => {
              const n = parseInt(e.target.value, 10);
              if (!Number.isFinite(n)) return;
              applyPreset({ kind: "minutes", intervalMinutes: n });
            }}
          />
          <p className="mt-1 text-[11px] text-slate-600">۱ تا ۵۹ دقیقه</p>
        </div>
      )}

      {kind === "hours" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label">فاصله (ساعت)</label>
            <input
              type="number"
              className="input"
              min={1}
              max={23}
              dir="ltr"
              value={preset.intervalHours ?? 2}
              onChange={(e) => {
                const n = parseInt(e.target.value, 10);
                if (!Number.isFinite(n)) return;
                applyPreset({ kind: "hours", intervalHours: n, minute: preset.minute ?? 0 });
              }}
            />
          </div>
          <div>
            <label className="label">دقیقه شروع هر دور</label>
            <input
              type="number"
              className="input"
              min={0}
              max={59}
              dir="ltr"
              value={preset.minute ?? 0}
              onChange={(e) => {
                const n = parseInt(e.target.value, 10);
                if (!Number.isFinite(n)) return;
                applyPreset({ kind: "hours", intervalHours: preset.intervalHours ?? 2, minute: n });
              }}
            />
          </div>
        </div>
      )}

      {kind === "daily" && (
        <div>
          <label className="label">ساعت اجرا</label>
          <input
            type="time"
            className="input"
            dir="ltr"
            value={formatDailyTime(preset.hour ?? 8, preset.minute ?? 0)}
            onChange={(e) => {
              const [h, m] = e.target.value.split(":").map(Number);
              if (!Number.isFinite(h) || !Number.isFinite(m)) return;
              applyPreset({ kind: "daily", hour: h, minute: m });
            }}
          />
        </div>
      )}

      {kind === "weekly" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label">روز هفته</label>
            <select
              className="input"
              value={preset.weekday ?? 1}
              onChange={(e) =>
                applyPreset({
                  kind: "weekly",
                  weekday: parseInt(e.target.value, 10),
                  hour: preset.hour ?? 9,
                  minute: preset.minute ?? 0,
                })
              }
            >
              {WEEKDAY_OPTIONS.map((d) => (
                <option key={d.value} value={d.value}>
                  {d.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">ساعت اجرا</label>
            <input
              type="time"
              className="input"
              dir="ltr"
              value={formatDailyTime(preset.hour ?? 9, preset.minute ?? 0)}
              onChange={(e) => {
                const [h, m] = e.target.value.split(":").map(Number);
                if (!Number.isFinite(h) || !Number.isFinite(m)) return;
                applyPreset({
                  kind: "weekly",
                  weekday: preset.weekday ?? 1,
                  hour: h,
                  minute: m,
                });
              }}
            />
          </div>
        </div>
      )}

      {kind === "custom" && (
        <div>
          <label className="label">cron</label>
          <input
            className="input font-mono text-sm"
            dir="ltr"
            placeholder="0 8 * * *"
            value={cron}
            onChange={(e) => onChange(e.target.value)}
          />
          <p className="mt-1 text-[11px] text-slate-600">
            فرمت: دقیقه ساعت روز ماه روزهفته — Asia/Tehran
          </p>
        </div>
      )}

      {nextRunHint ? (
        <p className="text-xs text-cyan-200/90">{nextRunHint}</p>
      ) : null}
    </div>
  );
}
