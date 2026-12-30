import type { EndpointInfo } from "../types";
import type { EndpointApiConfig } from "../lib/apiConfig";
import {
  buildEndpointSwaggerParamsView,
  inputValueForParam,
  locationLabel,
  type SwaggerParamRow,
  updateConfigParam,
} from "../lib/swaggerParams";

interface Props {
  ep: EndpointInfo;
  config: EndpointApiConfig;
  disabled?: boolean;
  onConfigChange: (config: EndpointApiConfig) => void;
}

function ParamTable({
  rows,
  showRequiredColumn = true,
  disabled,
  onParamChange,
}: {
  rows: SwaggerParamRow[];
  showRequiredColumn?: boolean;
  disabled?: boolean;
  onParamChange: (row: SwaggerParamRow, value: string) => void;
}) {
  if (rows.length === 0) return null;

  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-white/10">
      <table className="w-full min-w-[520px] text-left text-xs">
        <thead className="bg-slate-100 text-slate-600 dark:bg-white/5 dark:text-slate-400">
          <tr>
            <th className="px-3 py-2 font-medium">نام</th>
            <th className="px-3 py-2 font-medium">محل</th>
            {showRequiredColumn && <th className="px-3 py-2 font-medium">اجباری</th>}
            <th className="px-3 py-2 font-medium">نوع</th>
            <th className="px-3 py-2 font-medium">مقدار</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 text-slate-700 dark:divide-white/5 dark:text-slate-300">
          {rows.map((row) => (
            <tr key={`${row.in}:${row.name}`} className="align-top">
              <td className="px-3 py-2 font-mono font-medium text-slate-800 dark:text-shahab-100">
                {row.name}
                {row.required && <span className="mr-1 text-rose-600 dark:text-rose-400">*</span>}
              </td>
              <td className="px-3 py-2 text-slate-600 dark:text-slate-400">{locationLabel(row.in)}</td>
              {showRequiredColumn && (
                <td className="px-3 py-2">
                  {row.required ? (
                    <span className="badge bg-rose-500/15 text-rose-700 dark:bg-rose-500/20 dark:text-rose-200">
                      بله
                    </span>
                  ) : (
                    <span className="text-slate-500">خیر</span>
                  )}
                </td>
              )}
              <td className="px-3 py-2 font-mono text-slate-600 dark:text-slate-400">{row.type}</td>
              <td className="min-w-[180px] px-3 py-2">
                <input
                  className="input py-1.5 font-mono text-[11px]"
                  dir="ltr"
                  disabled={disabled}
                  value={inputValueForParam(row)}
                  placeholder={
                    row.in === "path" ? `{${row.name}}` : row.type.includes("integer") ? "0" : ""
                  }
                  onChange={(e) => onParamChange(row, e.target.value)}
                />
                {row.description && (
                  <p className="mt-1 text-[11px] leading-5 text-slate-500">{row.description}</p>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function EndpointSwaggerParams({
  ep,
  config,
  disabled,
  onConfigChange,
}: Props) {
  const view = buildEndpointSwaggerParamsView(ep, config);
  const hasRequiredParams = view.requiredParameters.length > 0;
  const hasOptionalParams = view.optionalParameters.length > 0;
  const hasBody = view.body != null;

  const handleParamChange = (row: SwaggerParamRow, value: string) => {
    onConfigChange(updateConfigParam(ep, config, row, value));
  };

  if (!hasRequiredParams && !hasOptionalParams && !hasBody) return null;

  return (
    <div className="mt-3 rounded-xl border border-sky-600/20 bg-sky-50/80 p-3 dark:border-sky-500/20 dark:bg-sky-500/5">
      <h4 className="text-sm font-semibold text-sky-900 dark:text-sky-100">پارامترها</h4>

      {hasRequiredParams && (
        <div className="mt-3">
          <p className="mb-2 text-xs font-medium text-rose-700 dark:text-rose-200">پارامترهای اجباری</p>
          <ParamTable
            rows={view.requiredParameters}
            showRequiredColumn={false}
            disabled={disabled}
            onParamChange={handleParamChange}
          />
        </div>
      )}

      {hasBody && (
        <div className="mt-3">
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
            <span className="font-mono font-medium text-slate-800 dark:text-shahab-100">Request body</span>
            {view.body!.required && <span className="text-rose-600 dark:text-rose-400">*</span>}
            <span className="badge bg-slate-200 text-slate-700 dark:bg-white/10 dark:text-slate-300">
              {view.body!.contentType}
            </span>
          </div>
          {view.body!.requiredProperties.length > 0 && (
            <p className="mb-2 text-[11px] text-slate-600 dark:text-slate-500">
              فیلدهای اجباری:{" "}
              {view.body!.requiredProperties.map((f) => f.name).join("، ")}
            </p>
          )}
          <textarea
            className="input min-h-[100px] font-mono text-[11px]"
            dir="ltr"
            disabled={disabled}
            value={config.body_json}
            placeholder={view.body!.isArray ? "[\n  {}\n]" : "{}"}
            onChange={(e) => onConfigChange({ ...config, body_json: e.target.value })}
          />
          {view.body!.isArray && (
            <p className="mt-1 text-[11px] text-amber-800 dark:text-amber-200/90">
              این API بدنه از نوع آرایه JSON می‌خواهد — با <code dir="ltr">[ ... ]</code> شروع کنید، نه{" "}
              <code dir="ltr">{"{ ... }"}</code>
            </p>
          )}
        </div>
      )}

      {hasOptionalParams && (
        <div className="relative mt-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-slate-700 dark:text-slate-300">پارامترهای اختیاری</p>
            <span className="badge bg-slate-200 text-slate-700 dark:bg-slate-500/20 dark:text-slate-300">
              اختیاری
            </span>
          </div>
          <ParamTable
            rows={view.optionalParameters}
            showRequiredColumn={false}
            disabled={disabled}
            onParamChange={handleParamChange}
          />
        </div>
      )}
    </div>
  );
}
