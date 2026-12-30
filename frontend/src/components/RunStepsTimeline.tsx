import type { RunSummary } from "../types";
import { stepsFromRun, stepStatusClass, stepStatusLabel } from "../lib/runSteps";

interface Props {
  run: RunSummary;
}

export default function RunStepsTimeline({ run }: Props) {
  const steps = stepsFromRun(run);
  if (steps.length === 0) return null;

  return (
    <div className="mt-3 rounded-xl border border-white/5 bg-black/20 p-3">
      <p className="mb-2 text-xs font-medium text-slate-300">ترتیب stepها</p>
      <ol className="space-y-1.5">
        {steps.map((step) => (
          <li
            key={step.key}
            className={`flex flex-wrap items-center gap-2 rounded-lg border px-2.5 py-2 text-xs ${stepStatusClass(step.status)}`}
          >
            <span className="font-mono text-[10px] opacity-70">#{step.index}</span>
            {step.phase === "setup" && (
              <span className="badge bg-amber-500/20 text-amber-100">Setup</span>
            )}
            {step.status === "running" && (
              <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-amber-300" />
            )}
            <span className="min-w-0 flex-1 break-all">{step.label}</span>
            <span className="text-[10px] opacity-80">{stepStatusLabel(step.status)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
