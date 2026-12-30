import { useEffect, useState } from "react";
import type { EndpointInfo } from "../types";
import {
  buildDefaultApiConfig,
  configsEqual,
  type EndpointApiConfig,
  headersToJson,
  parseBodyJson,
  parseStringMapJson,
  queryParamsToJson,
} from "../lib/apiConfig";

interface Props {
  ep: EndpointInfo;
  saved: EndpointApiConfig | undefined;
  onSave: (config: EndpointApiConfig) => void;
  onClose: () => void;
}

export default function ApiConfigEditor({ ep, saved, onSave, onClose }: Props) {
  const swaggerDefault = buildDefaultApiConfig(ep);
  const initial = saved ?? swaggerDefault;

  const [draft, setDraft] = useState<EndpointApiConfig>(initial);
  const [queryText, setQueryText] = useState(queryParamsToJson(initial.query_params));
  const [headersText, setHeadersText] = useState(headersToJson(initial.headers));
  const [bodyError, setBodyError] = useState("");
  const [mapError, setMapError] = useState("");

  useEffect(() => {
    setDraft(initial);
    setQueryText(queryParamsToJson(initial.query_params));
    setHeadersText(headersToJson(initial.headers));
    setBodyError("");
    setMapError("");
  }, [ep.path, ep.method, saved]);

  const isCustom = saved !== undefined && !configsEqual(saved, swaggerDefault);

  const applyDraftMaps = (): EndpointApiConfig | null => {
    try {
      parseBodyJson(draft.body_json);
      setBodyError("");
    } catch {
      setBodyError("بدنه JSON معتبر نیست");
      return null;
    }
    try {
      const query_params = parseStringMapJson(queryText);
      const headers = parseStringMapJson(headersText);
      setMapError("");
      return { ...draft, query_params, headers };
    } catch {
      setMapError("Query یا Headers باید JSON معتبر باشد");
      return null;
    }
  };

  const handleSave = () => {
    const next = applyDraftMaps();
    if (next) onSave(next);
  };

  const handleResetSwagger = () => {
    setDraft(swaggerDefault);
    setQueryText(queryParamsToJson(swaggerDefault.query_params));
    setHeadersText(headersToJson(swaggerDefault.headers));
    setBodyError("");
    setMapError("");
  };

  return (
    <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-amber-100">تغییر پیکربندی API</h4>
        {isCustom && <span className="badge bg-amber-500/20 text-amber-200">پیکربندی سفارشی ذخیره شده</span>}
      </div>

      <div className="space-y-3">
        <div>
          <label className="label">مسیر (Path)</label>
          <input
            className="input font-mono text-sm"
            value={draft.path}
            onChange={(e) => setDraft({ ...draft, path: e.target.value })}
            dir="ltr"
          />
          <p className="mt-1 text-xs text-slate-500">
            برای path param مقدار واقعی بگذارید، مثلاً <code className="text-slate-400">/investigations/abc-123</code>
            — قالب Swagger مثل <code className="text-slate-400">{"{id}"}</code> را قبل از اجرا جایگزین کنید
          </p>
        </div>

        <div>
          <label className="label">Query Parameters (JSON)</label>
          <textarea
            className="input min-h-[80px] font-mono text-xs"
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            dir="ltr"
          />
        </div>

        <div>
          <label className="label">Headers (JSON)</label>
          <textarea
            className="input min-h-[60px] font-mono text-xs"
            value={headersText}
            onChange={(e) => setHeadersText(e.target.value)}
            dir="ltr"
          />
        </div>

        {(ep.request_body || ["POST", "PUT", "PATCH"].includes(ep.method.toUpperCase())) && (
          <div>
            <label className="label">بدنه درخواست (JSON)</label>
            <textarea
              className="input min-h-[120px] font-mono text-xs"
              value={draft.body_json}
              onChange={(e) => setDraft({ ...draft, body_json: e.target.value })}
              dir="ltr"
            />
            {bodyError && <p className="mt-1 text-xs text-rose-400">{bodyError}</p>}
          </div>
        )}

        {mapError && <p className="text-xs text-rose-400">{mapError}</p>}

        <details className="text-xs text-slate-500">
          <summary className="cursor-pointer text-slate-400">
            پیکربندی پیش‌فرض استخراج‌شده از Swagger
          </summary>
          <pre className="mt-2 max-h-40 overflow-auto rounded-lg bg-black/30 p-3">
            {JSON.stringify(
              {
                path: swaggerDefault.path,
                query_params: swaggerDefault.query_params,
                headers: swaggerDefault.headers,
                body: (() => {
                  try {
                    return JSON.parse(swaggerDefault.body_json || "{}");
                  } catch {
                    return swaggerDefault.body_json;
                  }
                })(),
              },
              null,
              2,
            )}
          </pre>
        </details>
        <details className="text-xs text-slate-500">
          <summary className="cursor-pointer text-slate-400">schema خام OpenAPI</summary>
          <pre className="mt-2 max-h-40 overflow-auto rounded-lg bg-black/30 p-3">
            {JSON.stringify(
              { parameters: ep.parameters, request_body: ep.request_body },
              null,
              2,
            )}
          </pre>
        </details>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <button className="btn-primary text-sm" onClick={handleSave}>
          ذخیره
        </button>
        <button className="btn-secondary text-sm" onClick={onClose}>
          لغو
        </button>
        <button className="btn-secondary text-sm" onClick={handleResetSwagger}>
          بازگشت به تنظیمات Swagger
        </button>
      </div>
    </div>
  );
}
