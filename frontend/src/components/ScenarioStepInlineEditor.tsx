import { buildDefaultApiConfig } from "../lib/apiConfig";
import { defaultScenarioK6Rule, type ScenarioK6Rule } from "../lib/k6Rules";
import {
  findEndpoint,
  stepDisplayLabel,
  type ScenarioExtractVar,
  type ScenarioRunMode,
  type ScenarioStep,
} from "../lib/scenarios";
import type { ServiceInfo } from "../types";
import type { ApiTestRule } from "../lib/testRules";
import ApiRulePicker from "./ApiRulePicker";
import EndpointSwaggerParams from "./EndpointSwaggerParams";
import StepProbePanel from "./StepProbePanel";

interface Props {
  mode: ScenarioRunMode;
  step: ScenarioStep;
  services: ServiceInfo[];
  globalRules?: ApiTestRule[];
  contextVars?: Record<string, string>;
  authToken?: string;
  authTokenPending?: boolean;
  showAdvanced?: boolean;
  onChange: (patch: Partial<ScenarioStep>) => void;
  onExtractPreview?: (vars: Record<string, string>) => void;
  onClose: () => void;
}

export default function ScenarioStepInlineEditor({
  mode,
  step,
  services,
  globalRules = [],
  contextVars = {},
  authToken = "",
  authTokenPending = false,
  showAdvanced = false,
  onChange,
  onExtractPreview,
  onClose,
}: Props) {
  const isK6 = mode === "k6";
  const ep = findEndpoint(services, step.service_id, step.path, step.method);
  const config = step.api_config ?? (ep ? buildDefaultApiConfig(ep) : null);

  if (!ep || !config) {
    return (
      <div className="mt-2 rounded-xl border border-rose-500/20 bg-rose-500/5 p-3 text-xs text-rose-700 dark:text-rose-200">
        endpoint در Swagger پیدا نشد
      </div>
    );
  }

  const updateExtract = (extract: ScenarioExtractVar[]) => onChange({ extract });
  const k6Rule: ScenarioK6Rule = step.k6_rule ?? defaultScenarioK6Rule();
  const updateK6Rule = (patch: Partial<ScenarioK6Rule>) =>
    onChange({ k6_rule: { ...k6Rule, ...patch } });

  return (
    <div className="mt-2 space-y-3 rounded-xl border border-cyan-500/25 bg-cyan-500/5 p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-[color:var(--app-fg)]">پیکربندی step</p>
        <button type="button" className="btn-secondary px-2 py-1 text-[11px]" onClick={onClose}>
          بستن
        </button>
      </div>

      <div>
        <label className="label">عنوان step</label>
        <input
          className="input text-sm"
          value={step.label ?? ""}
          placeholder={stepDisplayLabel(step, ep)}
          onChange={(e) => onChange({ label: e.target.value })}
        />
      </div>

      <EndpointSwaggerParams
        ep={ep}
        config={config}
        onConfigChange={(next) => onChange({ api_config: next })}
      />

      <div className="rounded-xl border border-[color:var(--surface-border)] bg-[color:var(--surface)] p-3">
        <h4 className="text-sm font-medium text-[color:var(--app-fg)]">استخراج متغیر</h4>
        <p className="mt-1 text-[11px] text-[color:var(--muted)]">
          از بدنه JSON (<code dir="ltr">id</code> / <code dir="ltr">data.id</code>) یا از هدر پاسخ (
          <code dir="ltr">Location</code>) — برای استفاده با <code dir="ltr">{`{{name}}`}</code>
        </p>
        <div className="mt-3 space-y-2">
          {(step.extract ?? []).map((item, extractIndex) => {
            const source = item.source === "header" ? "header" : "body";
            return (
              <div
                key={`${step.id}-ex-${extractIndex}`}
                className="grid gap-2 sm:grid-cols-[1fr_7rem_1.4fr_auto]"
              >
                <input
                  className="input text-sm"
                  dir="ltr"
                  placeholder="نام متغیر"
                  value={item.name}
                  onChange={(e) => {
                    const next = [...(step.extract ?? [])];
                    next[extractIndex] = { ...next[extractIndex], name: e.target.value };
                    updateExtract(next);
                  }}
                />
                <select
                  className="input text-sm"
                  value={source}
                  onChange={(e) => {
                    const nextSource = e.target.value === "header" ? "header" : "body";
                    const next = [...(step.extract ?? [])];
                    next[extractIndex] = {
                      ...next[extractIndex],
                      source: nextSource,
                      json_path: nextSource === "body" ? next[extractIndex].json_path : "",
                      header:
                        nextSource === "header"
                          ? next[extractIndex].header || next[extractIndex].json_path || ""
                          : "",
                    };
                    updateExtract(next);
                  }}
                >
                  <option value="body">بدنه</option>
                  <option value="header">هدر</option>
                </select>
                <input
                  className="input text-sm"
                  dir="ltr"
                  placeholder={source === "header" ? "Location" : "json path"}
                  value={source === "header" ? item.header || item.json_path : item.json_path}
                  onChange={(e) => {
                    const next = [...(step.extract ?? [])];
                    next[extractIndex] =
                      source === "header"
                        ? { ...next[extractIndex], source: "header", header: e.target.value, json_path: "" }
                        : { ...next[extractIndex], source: "body", json_path: e.target.value, header: "" };
                    updateExtract(next);
                  }}
                />
                <button
                  type="button"
                  className="btn-secondary px-2 text-xs"
                  onClick={() =>
                    updateExtract((step.extract ?? []).filter((_, i) => i !== extractIndex))
                  }
                >
                  حذف
                </button>
              </div>
            );
          })}
          <button
            type="button"
            className="btn-secondary text-xs"
            onClick={() =>
              updateExtract([
                ...(step.extract ?? []),
                { name: "", source: "body", json_path: "", header: "" },
              ])
            }
          >
            + متغیر
          </button>
        </div>
      </div>

      {!isK6 && (
        <StepProbePanel
          serviceId={step.service_id}
          path={step.path}
          method={step.method}
          config={config}
          extract={step.extract ?? []}
          contextVars={contextVars}
          authToken={authToken}
          authTokenPending={authTokenPending}
          onExtracted={onExtractPreview}
        />
      )}

      <ApiRulePicker
        rules={globalRules}
        serviceId={step.service_id}
        method={step.method}
        path={step.path}
        selectedRuleId={step.api_rule?.enabled ? step.api_rule.id : null}
        onSelect={(next) => onChange({ api_rule: next })}
      />

      {isK6 && showAdvanced && (
        <div className="space-y-3 rounded-xl border border-violet-500/30 bg-violet-500/5 p-3">
          <h4 className="text-sm font-medium text-[color:var(--app-fg)]">تنظیمات بیشتر k6</h4>

          <div>
            <label className="mb-3 flex cursor-pointer items-center gap-2 text-sm text-[color:var(--app-fg)]">
              <input
                type="checkbox"
                className="h-4 w-4 rounded"
                checked={k6Rule.enabled}
                onChange={(e) => updateK6Rule({ enabled: e.target.checked })}
              />
              آستانه‌های k6 برای این step
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="label">خطای HTTP ≤</label>
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  max={1}
                  className="input"
                  dir="ltr"
                  disabled={!k6Rule.enabled}
                  placeholder="0.01"
                  value={k6Rule.http_req_failed_rate ?? ""}
                  onChange={(e) =>
                    updateK6Rule({
                      http_req_failed_rate:
                        e.target.value.trim() === "" ? null : Number(e.target.value),
                    })
                  }
                />
                <p className="mt-1 text-[11px] text-[color:var(--muted)]">مثلاً 0.01 = حداکثر ۱٪</p>
              </div>
              <div>
                <label className="label">p95 latency (ms)</label>
                <input
                  type="number"
                  min={0}
                  className="input"
                  dir="ltr"
                  disabled={!k6Rule.enabled}
                  placeholder="500"
                  value={k6Rule.http_req_duration_p95_ms ?? ""}
                  onChange={(e) =>
                    updateK6Rule({
                      http_req_duration_p95_ms:
                        e.target.value.trim() === "" ? null : Number(e.target.value),
                    })
                  }
                />
              </div>
            </div>
          </div>

          <div>
            <h5 className="mb-2 text-xs font-medium text-[color:var(--app-fg)]">
              Override بار این step
            </h5>
            <p className="mb-2 text-[11px] text-[color:var(--muted)]">
              اگر خالی باشد از تنظیمات بار سناریو استفاده می‌شود.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="label">VUs</label>
                <input
                  type="number"
                  min={1}
                  className="input"
                  dir="ltr"
                  placeholder="—"
                  value={step.vus ?? ""}
                  onChange={(e) =>
                    onChange({
                      vus: e.target.value.trim() === "" ? null : Number(e.target.value) || null,
                    })
                  }
                />
              </div>
              <div>
                <label className="label">Duration</label>
                <input
                  className="input"
                  dir="ltr"
                  placeholder="30s"
                  value={step.duration ?? ""}
                  onChange={(e) =>
                    onChange({
                      duration: e.target.value.trim() === "" ? null : e.target.value,
                    })
                  }
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
