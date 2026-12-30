import {
  defaultRule,
  formatContainsText,
  parseContainsText,
  type ApiTestRule,
} from "../lib/testRules";

interface Props {
  rule: ApiTestRule;
  onChange: (rule: ApiTestRule) => void;
  disabled?: boolean;
  /** When the rule name is edited outside the form */

  hideLabel?: boolean;
}

export default function ApiTestRuleForm({ rule, onChange, disabled, hideLabel }: Props) {
  const patch = (next: Partial<ApiTestRule>) => onChange({ ...rule, ...next });
  const patchRetry = (next: Partial<ApiTestRule["retry"]>) =>
    onChange({ ...rule, retry: { ...rule.retry, ...next } });

  return (
    <div className="space-y-3">
      <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-800 dark:text-slate-300">
        <input
          type="checkbox"
          checked={rule.enabled}
          disabled={disabled}
          onChange={(e) => patch({ enabled: e.target.checked })}
          className="h-4 w-4 rounded"
        />
        فعال‌سازی قانون اعتبارسنجی پاسخ
      </label>

      {rule.enabled && (
        <>
          {!hideLabel && (
            <div>
              <label className="label">عنوان قانون</label>
              <input
                className="input"
                disabled={disabled}
                value={rule.label}
                onChange={(e) => patch({ label: e.target.value })}
              />
            </div>
          )}

          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <label className="label">وضعیت‌های مجاز (با کاما)</label>
              <input
                className="input font-mono text-sm"
                dir="ltr"
                disabled={disabled}
                value={rule.expect_status.join(", ")}
                onChange={(e) => {
                  const codes = e.target.value
                    .split(/[,\s]+/)
                    .map((s) => parseInt(s.trim(), 10))
                    .filter((n) => Number.isFinite(n));
                  patch({ expect_status: codes.length ? codes : [200] });
                }}
              />
            </div>
            <div>
              <label className="label">حداکثر زمان پاسخ (ms) — اختیاری</label>
              <input
                type="number"
                min={1}
                className="input"
                disabled={disabled}
                value={rule.max_elapsed_ms ?? ""}
                onChange={(e) => {
                  const n = e.target.value === "" ? null : Math.max(1, Number(e.target.value));
                  patch({ max_elapsed_ms: n });
                }}
                placeholder="3000"
              />
            </div>
          </div>

          <div>
            <label className="label">بدنه باید شامل این عبارات باشد (هر خط یک عبارت)</label>
            <textarea
              className="input min-h-[72px] font-mono text-sm"
              dir="ltr"
              disabled={disabled}
              value={formatContainsText(rule.expect_body_contains)}
              onChange={(e) => patch({ expect_body_contains: parseContainsText(e.target.value) })}
              placeholder={'"id"\n"name"'}
            />
            <label className="mt-2 flex cursor-pointer items-center gap-2 text-xs text-slate-400">
              <input
                type="checkbox"
                checked={rule.expect_body_contains_consecutive}
                disabled={disabled}
                onChange={(e) => patch({ expect_body_contains_consecutive: e.target.checked })}
                className="h-4 w-4 rounded"
              />
              خطوط پشت‌سرهم — همه خطوط به همین ترتیب و متوالی در JSON پاسخ باشند
            </label>
            <p className="mt-1 text-[11px] text-slate-500">
              {rule.expect_body_contains_consecutive
                ? "هر خط در textarea بخشی از یک بلوک پیوسته است؛ فاصله و ترتیب خطوط باید دقیقاً با پاسخ یکی باشد."
                : "هر خط جداگانه در هر جای بدنه کافی است — ترتیب و مجاورت مهم نیست."}
            </p>
          </div>

          <div>
            <label className="label">ساختار JSON مورد انتظار (subset — اختیاری)</label>
            <textarea
              className="input min-h-[96px] font-mono text-xs"
              dir="ltr"
              disabled={disabled}
              value={rule.expect_body_json}
              onChange={(e) => patch({ expect_body_json: e.target.value })}
              placeholder={'[\n  { "id": "" }\n]'}
            />
          </div>

          <div className="rounded-xl border border-violet-500/25 bg-violet-500/5 p-3">
            <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-800 dark:text-violet-100">
              <input
                type="checkbox"
                checked={rule.retry.enabled}
                disabled={disabled}
                onChange={(e) => patchRetry({ enabled: e.target.checked })}
                className="h-4 w-4 rounded"
              />
              Retry — تلاش مجدد تا رسیدن به نتیجه
            </label>
            <p className="mt-1 text-[11px] leading-5 text-slate-500">
              اگر شرط‌های زیر برقرار باشند دوباره درخواست زده می‌شود (حتی اگر HTTP/اعتبارسنجی پاس
              باشد — مناسب polling مثل وضعیت <code className="text-cyan-200">in_progress</code>).
              اگر هیچ شرط when ست نباشد، فقط وقتی اعتبارسنجی ناموفق است retry می‌شود.
            </p>

            {rule.retry.enabled && (
              <div className="mt-3 space-y-3">
                <div className="grid gap-3 md:grid-cols-2">
                  <div>
                    <label className="label">حداکثر تعداد تلاش</label>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      className="input"
                      disabled={disabled}
                      value={rule.retry.max_attempts}
                      onChange={(e) =>
                        patchRetry({
                          max_attempts: Math.max(1, Math.min(50, Number(e.target.value) || 3)),
                        })
                      }
                    />
                  </div>
                  <div>
                    <label className="label">فاصله بین تلاش‌ها (ms)</label>
                    <input
                      type="number"
                      min={0}
                      max={300000}
                      className="input"
                      disabled={disabled}
                      value={rule.retry.interval_ms}
                      onChange={(e) =>
                        patchRetry({
                          interval_ms: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                    />
                  </div>
                </div>

                <div>
                  <label className="label">
                    Retry وقتی بدنه هنوز شامل این عبارات است (هر خط یک عبارت)
                  </label>
                  <p className="mb-1 text-[10px] text-slate-500">
                    مثال: اگر هنوز <code className="text-cyan-200">in_progress</code> در بدنه بود →
                    دوباره تلاش کن
                  </p>
                  <textarea
                    className="input min-h-[60px] font-mono text-sm"
                    dir="ltr"
                    disabled={disabled}
                    value={formatContainsText(rule.retry.when_body_contains)}
                    onChange={(e) =>
                      patchRetry({ when_body_contains: parseContainsText(e.target.value) })
                    }
                    placeholder="in_progress"
                  />
                </div>

                <div>
                  <label className="label">
                    Retry وقتی بدنه هنوز فاقد این عبارات است (هر خط یک عبارت)
                  </label>
                  <p className="mb-1 text-[10px] text-slate-500">
                    مثال: تا وقتی <code className="text-cyan-200">completed</code> نیامده → دوباره
                    تلاش کن
                  </p>
                  <textarea
                    className="input min-h-[60px] font-mono text-sm"
                    dir="ltr"
                    disabled={disabled}
                    value={formatContainsText(rule.retry.when_body_missing)}
                    onChange={(e) =>
                      patchRetry({ when_body_missing: parseContainsText(e.target.value) })
                    }
                    placeholder="completed"
                  />
                </div>

                <div>
                  <label className="label">Retry اگر status در این لیست بود (با کاما)</label>
                  <input
                    className="input font-mono text-sm"
                    dir="ltr"
                    disabled={disabled}
                    value={rule.retry.when_status.join(", ")}
                    onChange={(e) => {
                      const codes = e.target.value
                        .split(/[,\s]+/)
                        .map((s) => parseInt(s.trim(), 10))
                        .filter((n) => Number.isFinite(n));
                      patchRetry({ when_status: codes });
                    }}
                    placeholder="202, 404"
                  />
                </div>

                <p className="text-[11px] text-slate-500">
                  اگر هیچ شرط retry پر نشود، در صورت شکست اعتبارسنجی تا رسیدن به حداکثر تلاش
                  retry می‌شود.
                </p>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export function ruleForStep(
  serviceId: string,
  method: string,
  path: string,
  existing?: ApiTestRule | null,
): ApiTestRule {
  if (existing) {
    return {
      ...existing,
      service_id: serviceId,
      method,
      path,
    };
  }
  return defaultRule({
    label: `${method} ${path}`,
    service_id: serviceId,
    method,
    path,
    enabled: false,
  });
}
