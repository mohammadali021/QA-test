import type { ApiTestRule } from "../lib/testRules";
import { matchRulesForEndpoint } from "../lib/testRules";

interface Props {
  rules: ApiTestRule[];
  serviceId: string;
  method: string;
  path: string;
  selectedRuleId?: string | null;
  onSelect: (rule: ApiTestRule | null) => void;
  disabled?: boolean;
}

export default function ApiRulePicker({
  rules,
  serviceId,
  method,
  path,
  selectedRuleId,
  onSelect,
  disabled,
}: Props) {
  const matched = matchRulesForEndpoint(rules, serviceId, method, path);

  if (matched.length === 0) {
    return (
      <div>
        <label className="label">قانون تست API</label>
        <p className="text-xs text-slate-500">
          برای این API قانونی تعریف نشده — در منوی «قوانین» یک قانون برای{" "}
          <code dir="ltr">
            {method} {path}
          </code>{" "}
          بسازید
        </p>
      </div>
    );
  }

  return (
    <div>
      <label className="label">قانون تست API</label>
      <select
        className="input text-sm"
        value={selectedRuleId && matched.some((r) => r.id === selectedRuleId) ? selectedRuleId : ""}
        disabled={disabled}
        onChange={(e) => {
          const id = e.target.value;
          if (!id) {
            onSelect(null);
            return;
          }
          const picked = matched.find((r) => r.id === id);
          if (picked) {
            onSelect({ ...picked, enabled: true });
          }
        }}
      >
        <option value="">بدون قانون</option>
        {matched.map((r) => (
          <option key={r.id} value={r.id}>
            {r.label}
          </option>
        ))}
      </select>
      <p className="mt-1 text-[11px] text-slate-500">
        محتوای قانون از بخش «قوانین» خوانده می‌شود. بعد از ویرایش قانون، سناریو را ذخیره کنید یا دوباره اجرا
        کنید تا نسخهٔ جدید اعمال شود.
      </p>
    </div>
  );
}
