import { useState } from "react";
import type { AppConfig } from "../types";
import {
  buildDefaultEnvVars,
  mergePlaywrightConfig,
  patchPlaywrightAuth,
  switchAuthMode,
  type PlaywrightEnvVar,
} from "../lib/playwrightDefaults";
import PlaywrightFunctionsPanel from "./PlaywrightFunctionsPanel";
import PlaywrightRunPanel from "./PlaywrightRunPanel";

interface Props {
  config: AppConfig;
  onChange: (config: AppConfig) => void;
  onSave: () => void;
  onLogin: () => void;
  onTestSwagger: () => void;
  onClearSession: () => void;
  hasSession: boolean;
  saving: boolean;
  loggingIn: boolean;
  testingSwagger: boolean;
  swaggerTestResult: string;
  playwrightVideoUrl: string | null;
  playwrightLog: string | null;
}

const SETTINGS_SECTIONS = [
  { id: "auth", label: "ورود و سشن" },
  { id: "api", label: "اتصال API" },
  { id: "proxy", label: "پروکسی" },
  { id: "k6", label: "k6" },
  { id: "api-probe", label: "تست API" },
  { id: "schemathesis", label: "Schemathesis" },
  { id: "retention", label: "نگهداری گزارش‌ها" },
] as const;

type SettingsSection = (typeof SETTINGS_SECTIONS)[number]["id"];

export default function SettingsPanel({
  config,
  onChange,
  onSave,
  onLogin,
  onTestSwagger,
  onClearSession,
  hasSession,
  saving,
  loggingIn,
  testingSwagger,
  swaggerTestResult,
  playwrightVideoUrl,
  playwrightLog,
}: Props) {
  const [section, setSection] = useState<SettingsSection>("auth");

  const set = <K extends keyof AppConfig>(key: K, value: AppConfig[K]) =>
    onChange({ ...config, [key]: value });

  const setApiAddress = (key: "base_url" | "swagger_config_path", value: string) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return set(key, value);
    }
    if (/^https?:$/.test(url.protocol) && /\/swagger\/index\.html$/i.test(url.pathname)) {
      return onChange({ ...config, base_url: url.origin, swagger_config_path: url.pathname + url.search });
    }
    set(key, value);
  };

  const pw = mergePlaywrightConfig(config);
  const authMode = config.auth?.mode ?? "keycloak";

  const setPlaywright = (patch: Partial<typeof pw>) => {
    set("auth", patchPlaywrightAuth(config, patch));
  };

  const setEnvVar = (index: number, patch: Partial<PlaywrightEnvVar>) => {
    const next = pw.env_vars.map((row, i) => (i === index ? { ...row, ...patch } : row));
    setPlaywright({ env_vars: next });
  };

  const addEnvVar = () => {
    setPlaywright({ env_vars: [...pw.env_vars, { key: "", value: "" }] });
  };

  const removeEnvVar = (index: number) => {
    setPlaywright({ env_vars: pw.env_vars.filter((_, i) => i !== index) });
  };

  const resetEnvVars = () => {
    setPlaywright({ env_vars: buildDefaultEnvVars(config) });
  };

  const setAuthMode = (mode: "keycloak" | "sso") => {
    set("auth", switchAuthMode(config, mode));
  };

  const codeAreaClass =
    "input min-h-[220px] resize-y font-mono text-xs leading-relaxed ltr text-left";

  const renderAuthSection = () => (
    <div className="card">
      <h2 className="mb-4 text-lg font-bold text-white">ورود و سشن</h2>
      <div className="space-y-4">
        <div className="max-w-md">
          <label className="label">نوع ورود</label>
          <select
            className="input"
            value={authMode}
            onChange={(e) => setAuthMode(e.target.value as "keycloak" | "sso")}
          >
            <option value="keycloak">SSO</option>
            <option value="sso">Keycloak</option>
          </select>
          <p className="mt-1.5 text-xs text-slate-500">
            SSO: ورود ساده با نام کاربری و رمز · Keycloak: پیکربندی کامل (URL، realm، client).
            تنظیمات هر حالت جدا ذخیره می‌شود و با عوض کردن نوع ورود پاک نمی‌شود.
          </p>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-300">
            <input
              type="checkbox"
              checked={config.keycloak.auto_login_k6 ?? config.keycloak.enabled}
              onChange={(e) =>
                set("keycloak", {
                  ...config.keycloak,
                  auto_login_k6: e.target.checked,
                  enabled:
                    e.target.checked ||
                    (config.keycloak.auto_login_schemathesis ?? config.keycloak.enabled),
                })
              }
              className="h-4 w-4 shrink-0 rounded"
            />
            فعال — قبل از هر تست k6 لاگین و ذخیره سشن
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-300">
            <input
              type="checkbox"
              checked={config.keycloak.auto_login_schemathesis ?? config.keycloak.enabled}
              onChange={(e) =>
                set("keycloak", {
                  ...config.keycloak,
                  auto_login_schemathesis: e.target.checked,
                  enabled:
                    e.target.checked || (config.keycloak.auto_login_k6 ?? config.keycloak.enabled),
                })
              }
              className="h-4 w-4 shrink-0 rounded"
            />
            فعال — قبل از هر تست Schemathesis لاگین و ذخیره سشن
          </label>
        </div>
      </div>

      <div className="mt-6 space-y-4 border-t border-white/10 pt-6">
          <p className="text-sm text-slate-400">
            لاگین با Playwright در Docker — ایمیج توسط دیپلوی (تگ pipeline) تنظیم می‌شود؛ سشن و
            کوکی‌ها برای تست‌های k6 و probe ذخیره می‌شوند.
          </p>

          <div>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <label className="label mb-0">متغیرهای محیطی (process.env)</label>
              <div className="flex gap-2">
                <button type="button" className="btn-secondary text-xs" onClick={resetEnvVars}>
                  بازنشانی پیش‌فرض
                </button>
                <button type="button" className="btn-secondary text-xs" onClick={addEnvVar}>
                  + افزودن متغیر
                </button>
              </div>
            </div>
            <div className="space-y-2">
              {pw.env_vars.map((row, index) => (
                <div key={index} className="flex flex-wrap items-center gap-2">
                  <input
                    className="input min-w-[140px] flex-1 font-mono text-xs ltr text-left"
                    placeholder="KEY"
                    value={row.key}
                    onChange={(e) => setEnvVar(index, { key: e.target.value })}
                  />
                  <input
                    className="input min-w-[200px] flex-[2] font-mono text-xs ltr text-left"
                    placeholder="value"
                    value={row.value}
                    onChange={(e) => setEnvVar(index, { value: e.target.value })}
                    type={row.key.toLowerCase().includes("password") ? "password" : "text"}
                  />
                  <button
                    type="button"
                    className="btn-secondary shrink-0 text-xs"
                    onClick={() => removeEnvVar(index)}
                  >
                    حذف
                  </button>
                </div>
              ))}
              {pw.env_vars.length === 0 && (
                <p className="text-xs text-slate-500">هنوز متغیری تعریف نشده.</p>
              )}
            </div>
          </div>

          <PlaywrightFunctionsPanel
            functions={pw.functions}
            codeAreaClass={codeAreaClass}
            onChange={(functions) => setPlaywright({ functions })}
          />

          <div>
            <label className="label">کد تست Playwright (login.spec.ts)</label>
            <textarea
              className={codeAreaClass}
              dir="ltr"
              spellCheck={false}
              value={pw.test_code}
              onChange={(e) => setPlaywright({ test_code: e.target.value })}
            />
          </div>
        </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button className="btn-primary" onClick={onLogin} disabled={loggingIn}>
          {loggingIn ? "در حال لاگین..." : "لاگین و ذخیره سشن"}
        </button>
        <button className="btn-secondary" onClick={onClearSession}>
          پاک کردن سشن
        </button>
        <span
          className={`badge ${hasSession ? "bg-emerald-500/20 text-emerald-300" : "bg-rose-500/20 text-rose-300"}`}
        >
          {hasSession ? "سشن فعال" : "بدون سشن"}
        </span>
      </div>

      <PlaywrightRunPanel log={playwrightLog} videoUrl={playwrightVideoUrl} />
    </div>
  );

  const renderApiSection = () => (
    <div className="card">
      <h2 className="mb-4 text-lg font-bold text-white">اتصال API</h2>
      <p className="mb-4 text-xs text-amber-800 dark:text-amber-200/90">
        لینک کامل Swagger عمومی را در آدرس پایه بچسبانید. مسیر swagger/index.html خودکار جدا می‌شود. سپس در بخش API «دریافت مشخصات Swagger» را بزنید.
      </p>
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <label className="label">آدرس پایه API یا لینک Swagger UI</label>
          <input
            className="input"
            value={config.base_url}
            onChange={(e) => setApiAddress("base_url", e.target.value)}
            placeholder="https://shahab-dev.mahsan.internal"
          />
        </div>
        <div>
          <label className="label">IP resolve (اختیاری)</label>
          <input
            className="input"
            value={config.resolve_ip}
            onChange={(e) => set("resolve_ip", e.target.value)}
            placeholder="192.168.128.18"
          />
        </div>
        <div>
          <label className="label">مسیر swagger-config یا Swagger UI عمومی</label>
          <input
            className="input"
            value={config.swagger_config_path}
            onChange={(e) => setApiAddress("swagger_config_path", e.target.value)}
          />
        </div>
        <div className="flex items-end gap-4">
          <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-300">
            <input
              type="checkbox"
              checked={config.ssl_verify}
              onChange={(e) => set("ssl_verify", e.target.checked)}
              className="h-4 w-4 rounded"
            />
            بررسی گواهی SSL
          </label>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-white/5 pt-4">
        <button className="btn-secondary" onClick={onTestSwagger} disabled={testingSwagger}>
          {testingSwagger ? "در حال تست..." : "تست اتصال Swagger"}
        </button>
        <span className="text-xs text-slate-500">تایم‌اوت: ۲۰ ثانیه</span>
        {swaggerTestResult && (
          <p
            className={`text-sm ${
              swaggerTestResult.startsWith("✓")
                ? "text-emerald-300"
                : swaggerTestResult.startsWith("✗")
                  ? "text-rose-300"
                  : "text-slate-300"
            }`}
          >
            {swaggerTestResult}
          </p>
        )}
      </div>
    </div>
  );

  const renderProxySection = () => (
    <div className="card">
      <h2 className="mb-4 text-lg font-bold text-white">پروکسی ترمینال</h2>
      <div className="grid gap-4 md:grid-cols-3">
        {(
          [
            ["no_proxy", "بدون پروکسی (پیشنهادی)"],
            ["system", "استفاده از پروکسی سیستم"],
            ["custom", "پروکسی سفارشی"],
          ] as const
        ).map(([value, label]) => (
          <label
            key={value}
            className={`cursor-pointer rounded-xl border p-4 text-sm transition ${
              config.proxy_mode === value
                ? "border-shahab-500 bg-shahab-500/10"
                : "border-white/10 bg-white/5"
            }`}
          >
            <input
              type="radio"
              name="proxy"
              className="ml-2"
              checked={config.proxy_mode === value}
              onChange={() => set("proxy_mode", value)}
            />
            {label}
          </label>
        ))}
      </div>
      {config.proxy_mode === "custom" && (
        <div className="mt-4">
          <label className="label">آدرس پروکسی</label>
          <input
            className="input"
            value={config.proxy_url}
            onChange={(e) => set("proxy_url", e.target.value)}
            placeholder="http://user:pass@host:port"
          />
        </div>
      )}
    </div>
  );

  const renderK6Section = () => (
    <div className="card">
      <h2 className="mb-4 text-lg font-bold text-white">پارامترهای پیش‌فرض k6</h2>
      <p className="mb-4 text-sm text-slate-400">
        این مقادیر هنگام اجرای k6 در صفحه APIها به‌عنوان پیش‌فرض پیشنهاد می‌شوند.
      </p>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <div>
          <label className="label">تعداد کاربر هم‌زمان (K6_VUS)</label>
          <input
            type="number"
            min={1}
            className="input"
            value={config.k6.vus}
            onChange={(e) => set("k6", { ...config.k6, vus: Number(e.target.value) || 10 })}
          />
        </div>
        <div>
          <label className="label">مدت تست (K6_DURATION)</label>
          <input
            className="input"
            value={config.k6.duration}
            onChange={(e) => set("k6", { ...config.k6, duration: e.target.value })}
            placeholder="30s"
          />
        </div>
        <div>
          <label className="label">نحوه اجرای k6</label>
          <select
            className="input"
            value={config.k6.run_mode}
            onChange={(e) =>
              set("k6", { ...config.k6, run_mode: e.target.value as "docker" | "host" })
            }
          >
            <option value="docker">Docker (پیش‌فرض)</option>
            <option value="host">مستقیم روی host</option>
          </select>
        </div>
        <div className="md:col-span-2 xl:col-span-1">
          <label className="label">URL کامل داشبورد Grafana</label>
          <input
            className="input ltr text-left"
            value={config.grafana_url}
            onChange={(e) => set("grafana_url", e.target.value)}
            placeholder="http://qa.balout.co:3000/d/.../k6-prometheus?orgId=1"
          />
          <p className="mt-1 text-xs text-slate-500">
            این فیلد باید URL کامل داشبورد باشد؛
            <code dir="ltr">var-testid</code> به همین لینک اضافه می‌شود.
          </p>
        </div>
      </div>
    </div>
  );

  const renderApiProbeSection = () => (
    <div className="card">
      <h2 className="mb-4 text-lg font-bold text-white">تست API موازی</h2>
      <p className="mb-4 text-sm text-slate-400">
        هنگام «اجرای APIهای انتخاب‌شده»، چند درخواست هم‌زمان ارسال می‌شود.
      </p>
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <label className="label">درجه موازی‌سازی (worker هم‌زمان)</label>
          <input
            type="number"
            min={1}
            max={50}
            className="input"
            value={config.api_probe?.parallel_workers ?? 5}
            onChange={(e) =>
              set("api_probe", {
                parallel_workers: Math.min(50, Math.max(1, Number(e.target.value) || 5)),
                request_timeout: config.api_probe?.request_timeout ?? 20,
              })
            }
          />
        </div>
        <div>
          <label className="label">تایم‌اوت هر درخواست (ثانیه)</label>
          <input
            type="number"
            min={1}
            max={120}
            className="input"
            value={config.api_probe?.request_timeout ?? 20}
            onChange={(e) =>
              set("api_probe", {
                parallel_workers: config.api_probe?.parallel_workers ?? 5,
                request_timeout: Math.min(120, Math.max(1, Number(e.target.value) || 20)),
              })
            }
          />
        </div>
      </div>
    </div>
  );

  const renderSchemathesisSection = () => (
    <div className="card">
      <h2 className="mb-4 text-lg font-bold text-white">Schemathesis</h2>
      <p className="mb-4 text-sm text-slate-400">
        روی specهای sync‌شده از Swagger، تست property-based اجرا می‌شود.
      </p>
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <label className="label">حداکثر مثال هر endpoint</label>
          <input
            type="number"
            min={1}
            className="input"
            value={config.schemathesis?.max_examples ?? 20}
            onChange={(e) =>
              set("schemathesis", {
                max_examples: Number(e.target.value) || 20,
                request_timeout: config.schemathesis?.request_timeout ?? 20,
              })
            }
          />
        </div>
        <div>
          <label className="label">تایم‌اوت هر درخواست (ثانیه)</label>
          <input
            type="number"
            min={1}
            className="input"
            value={config.schemathesis?.request_timeout ?? 20}
            onChange={(e) =>
              set("schemathesis", {
                max_examples: config.schemathesis?.max_examples ?? 20,
                request_timeout: Number(e.target.value) || 20,
              })
            }
          />
        </div>
      </div>
    </div>
  );

  const renderRetentionSection = () => (
    <div className="card">
      <h2 className="mb-4 text-lg font-bold text-white">نگهداری گزارش‌ها</h2>
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <label className="label">مدت نگهداری نتایج (روز)</label>
          <input
            type="number"
            min={0}
            max={365}
            className="input"
            value={config.results_retention_days ?? 7}
            onChange={(e) =>
              set(
                "results_retention_days",
                Math.min(365, Math.max(0, Number(e.target.value) || 0)),
              )
            }
          />
          <p className="mt-2 text-xs text-slate-500">
            پیش‌فرض ۷ روز — گزارش‌های قدیمی‌تر خودکار حذف می‌شوند. ۰ = غیرفعال.
          </p>
        </div>
      </div>
    </div>
  );

  const renderSection = () => {
    switch (section) {
      case "auth":
        return renderAuthSection();
      case "api":
        return renderApiSection();
      case "proxy":
        return renderProxySection();
      case "k6":
        return renderK6Section();
      case "api-probe":
        return renderApiProbeSection();
      case "schemathesis":
        return renderSchemathesisSection();
      case "retention":
        return renderRetentionSection();
    }
  };

  return (
    <div className="flex items-start gap-4">
      <nav className="card w-52 shrink-0 py-2">
        <p className="mb-2 px-3 text-[11px] font-semibold text-slate-500">بخش‌ها</p>
        <div className="flex flex-col gap-0.5 px-2">
          {SETTINGS_SECTIONS.map((item) => {
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`w-full rounded-lg px-3 py-2 text-right text-sm font-medium transition ${
                  active
                    ? "border-r-2 border-shahab-400 bg-shahab-500/15 text-shahab-100"
                    : "border-r-2 border-transparent text-slate-400 hover:bg-white/5 hover:text-slate-200"
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </nav>

      <div className="min-w-0 flex-1 space-y-4">
        {renderSection()}

        <div className="card flex flex-wrap items-center gap-4">
          <button className="btn-primary" onClick={onSave} disabled={saving}>
            {saving ? "در حال ذخیره..." : "ذخیره تنظیمات"}
          </button>
        </div>
      </div>
    </div>
  );
}
