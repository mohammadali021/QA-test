import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import type { ServiceInfo } from "../types";
import { endpointKey } from "../lib/endpointKey";
import { methodClass } from "../lib/format";
import {
  defaultRule,
  loadTestRules,
  newRuleId,
  normalizeApiRules,
  saveTestRules,
  type ApiTestRule,
} from "../lib/testRules";
import ApiTestRuleForm from "./ApiTestRuleForm";
import { ConfirmDialog } from "./AppDialog";
import IconActionButton from "./IconActionButton";
import { IconCopy, IconPencil, IconTrash, IconX } from "./NavIcons";

interface Props {
  userId: number;
  services: ServiceInfo[];
}

export default function TestRulesPanel({ userId, services }: Props) {
  const [rules, setRules] = useState<ApiTestRule[]>(() => loadTestRules(userId));
  const [editingId, setEditingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncMessage, setSyncMessage] = useState("");
  const [saveMessage, setSaveMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; label: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const remote = await api.getApiRules();
        if (cancelled) return;
        if (remote.length > 0) {
          const normalized = normalizeApiRules(remote);
          setRules(normalized);
          saveTestRules(userId, normalized);
        } else {
          const local = loadTestRules(userId);
          setRules(local);
          if (local.length > 0) {
            await api.saveApiRules(local);
          }
        }
      } catch {
        if (!cancelled) setRules(loadTestRules(userId));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    setEditingId(null);
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const persist = useCallback(
    async (next: ApiTestRule[], opts?: { silent?: boolean }) => {
      setRules(next);
      saveTestRules(userId, next);
      setSyncMessage("");
      if (!opts?.silent) {
        setSaving(true);
        setSaveMessage("");
      }
      try {
        await api.saveApiRules(next);
        if (!opts?.silent) {
          setSaveMessage("قانون ذخیره شد");
        }
      } catch (e) {
        setSyncMessage(String(e));
        setSaveMessage("");
      } finally {
        if (!opts?.silent) setSaving(false);
      }
    },
    [userId],
  );

  const saveCurrentRule = async (ruleId: string) => {
    const current = rules.find((r) => r.id === ruleId);
    if (!current) return;
    await persist(rules);
  };

  const endpoints = useMemo(() => {
    const list: { service_id: string; service_name: string; method: string; path: string; key: string }[] =
      [];
    for (const svc of services) {
      for (const ep of svc.endpoints) {
        list.push({
          service_id: svc.id,
          service_name: svc.name,
          method: ep.method,
          path: ep.path,
          key: endpointKey(svc.id, ep.method, ep.path),
        });
      }
    }
    return list;
  }, [services]);

  const serviceOptions = useMemo(
    () =>
      services
        .filter((svc) => svc.endpoints.length > 0)
        .map((svc) => ({ id: svc.id, name: svc.name })),
    [services],
  );

  const endpointsForService = useCallback(
    (serviceId: string) => endpoints.filter((ep) => ep.service_id === serviceId),
    [endpoints],
  );

  const addRule = () => {
    const firstSvc = serviceOptions[0];
    const firstEp = firstSvc ? endpointsForService(firstSvc.id)[0] : undefined;
    const rule = defaultRule(
      firstEp
        ? {
            service_id: firstEp.service_id,
            method: firstEp.method,
            path: firstEp.path,
          }
        : undefined,
    );
    void persist([rule, ...rules]);
    setEditingId(rule.id);
  };

  const updateRule = (id: string, patch: Partial<ApiTestRule>) => {
    void persist(
      rules.map((r) => (r.id === id ? { ...r, ...patch } : r)),
      { silent: true },
    );
  };

  const removeRule = (id: string) => {
    void persist(rules.filter((r) => r.id !== id));
    if (editingId === id) setEditingId(null);
    setPendingDelete(null);
  };

  const duplicateRule = async (rule: ApiTestRule) => {
    setDuplicatingId(rule.id);
    setSaveMessage("");
    setSyncMessage("");
    try {
      const raw = JSON.parse(JSON.stringify(rule)) as ApiTestRule;
      const { id: _omit, ...rest } = raw;
      const copy = defaultRule({
        ...rest,
        id: newRuleId(),
        label: `${rule.label?.trim() || "قانون"} (کپی)`,
      });
      await persist([copy, ...rules]);
      setEditingId(copy.id);
      setSaveMessage(`قانون «${copy.label}» کپی شد`);
    } catch (e) {
      setSyncMessage(String(e));
    } finally {
      setDuplicatingId(null);
    }
  };

  const applyService = (rule: ApiTestRule, serviceId: string) => {
    if (rule.service_id === serviceId) return;
    const first = endpointsForService(serviceId)[0];
    if (!first) {
      updateRule(rule.id, { service_id: serviceId, method: "", path: "" });
      return;
    }
    updateRule(rule.id, {
      service_id: first.service_id,
      method: first.method,
      path: first.path,
    });
  };

  const applyEndpoint = (ruleId: string, key: string) => {
    const ep = endpoints.find((e) => e.key === key);
    if (!ep) return;
    updateRule(ruleId, {
      service_id: ep.service_id,
      method: ep.method,
      path: ep.path,
    });
  };

  const ruleDisplayName = (rule: ApiTestRule) => {
    const custom = rule.label.trim();
    if (custom) return custom;
    if (rule.method && rule.path) return `${rule.method} ${rule.path}`;
    return "قانون بدون نام";
  };

  return (
    <div className="space-y-6">
      {syncMessage ? (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          {syncMessage}
        </div>
      ) : null}

      {loading ? (
        <div className="card text-slate-400">در حال بارگذاری قوانین...</div>
      ) : (
        <>
      <div className="card flex flex-wrap items-center justify-between gap-4">
        <p className="text-sm text-slate-400">
          انتظارات پاسخ (status، body، زمان) برای endpointها
          {rules.length > 0 ? ` · ${rules.length} قانون` : ""}
        </p>
        <button
          type="button"
          className="btn-primary text-sm"
          disabled={endpoints.length === 0}
          onClick={addRule}
        >
          قانون جدید
        </button>
      </div>

      {services.length === 0 && (
        <div className="card text-center text-slate-400">
          ابتدا از بخش APIها، مشخصات Swagger را دریافت کنید تا endpointها برای تعریف قانون در دسترس باشند.
        </div>
      )}

      {rules.length === 0 && services.length > 0 && (
        <div className="card space-y-3 text-center">
          <p className="text-slate-400">
            هنوز قانونی تعریف نشده — مثلاً «GET /actions/ باید ۲۰۰ برگرداند و آرایه JSON باشد»
          </p>
          <button type="button" className="btn-primary" onClick={addRule} disabled={endpoints.length === 0}>
            ایجاد اولین قانون
          </button>
        </div>
      )}

      <div className="space-y-4">
        {rules.map((rule) => {
          const epKey = endpointKey(rule.service_id, rule.method, rule.path);
          const open = editingId === rule.id;
          return (
            <div key={rule.id} className="card">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="flex cursor-pointer items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={rule.enabled}
                        onChange={(e) => updateRule(rule.id, { enabled: e.target.checked })}
                        className="h-4 w-4 rounded"
                      />
                      <span className="font-semibold text-white">{ruleDisplayName(rule)}</span>
                    </label>
                    {rule.method && (
                      <span className={`badge ${methodClass(rule.method)}`}>{rule.method}</span>
                    )}
                    {rule.path && <code className="text-xs text-cyan-200">{rule.path}</code>}
                  </div>
                  <p className="mt-2 text-xs text-slate-500">
                    وضعیت: {rule.expect_status.join("، ") || "—"}
                    {rule.max_elapsed_ms != null ? ` · حداکثر ${rule.max_elapsed_ms}ms` : ""}
                    {rule.expect_body_contains.length > 0
                      ? rule.expect_body_contains_consecutive
                        ? ` · ${rule.expect_body_contains.length} خط پشت‌سرهم`
                        : ` · ${rule.expect_body_contains.length} عبارت در بدنه`
                      : ""}
                    {rule.retry.enabled
                      ? ` · retry ${rule.retry.max_attempts}× / ${rule.retry.interval_ms}ms`
                      : ""}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <IconActionButton
                    title="کپی قانون"
                    disabled={duplicatingId === rule.id}
                    onClick={() => void duplicateRule(rule)}
                  >
                    <IconCopy
                      className={`h-4 w-4 ${duplicatingId === rule.id ? "animate-pulse" : ""}`}
                    />
                  </IconActionButton>
                  <IconActionButton
                    title={open ? "بستن ویرایش" : "ویرایش"}
                    onClick={() => setEditingId(open ? null : rule.id)}
                  >
                    {open ? <IconX className="h-4 w-4" /> : <IconPencil className="h-4 w-4" />}
                  </IconActionButton>
                  <IconActionButton
                    title="حذف قانون"
                    variant="danger"
                    onClick={() =>
                      setPendingDelete({
                        id: rule.id,
                        label: rule.label?.trim() || rule.id,
                      })
                    }
                  >
                    <IconTrash className="h-4 w-4" />
                  </IconActionButton>
                </div>
              </div>

              {open && (
                <div className="mt-4 space-y-4 border-t border-white/5 pt-4">
                  <div>
                    <label className="label">نام قانون</label>
                    <input
                      className="input"
                      value={rule.label}
                      placeholder="مثلاً: دریافت لیست اکشن‌ها — 200"
                      onChange={(e) => updateRule(rule.id, { label: e.target.value })}
                    />
                    <p className="mt-1 text-[11px] text-slate-500">
                      برای تمایز چند قانون (حتی روی یک API) یک نام جدا بگذارید.
                    </p>
                  </div>

                  <div className="grid gap-3 md:grid-cols-2">
                    <div>
                      <label className="label">سرویس OpenAPI</label>
                      <select
                        className="input"
                        value={rule.service_id}
                        onChange={(e) => applyService(rule, e.target.value)}
                      >
                        {serviceOptions.length === 0 && !rule.service_id ? (
                          <option value="">سرویسی نیست</option>
                        ) : null}
                        {rule.service_id &&
                          !serviceOptions.some((s) => s.id === rule.service_id) && (
                            <option value={rule.service_id}>
                              {rule.service_id} (در Swagger فعلی نیست)
                            </option>
                          )}
                        {serviceOptions.map((svc) => (
                          <option key={svc.id} value={svc.id}>
                            {svc.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="label">API</label>
                      <select
                        className="input font-mono text-sm"
                        dir="ltr"
                        value={epKey}
                        disabled={!rule.service_id}
                        onChange={(e) => applyEndpoint(rule.id, e.target.value)}
                      >
                        {(() => {
                          const list = endpointsForService(rule.service_id);
                          const hasCurrent = list.some((ep) => ep.key === epKey);
                          return (
                            <>
                              {!hasCurrent && rule.method && rule.path ? (
                                <option value={epKey}>
                                  {rule.method} {rule.path}
                                </option>
                              ) : null}
                              {list.length === 0 && !rule.path ? (
                                <option value="">APIای نیست</option>
                              ) : null}
                              {list.map((ep) => (
                                <option key={ep.key} value={ep.key}>
                                  {ep.method} {ep.path}
                                </option>
                              ))}
                            </>
                          );
                        })()}
                      </select>
                    </div>
                  </div>

                  <ApiTestRuleForm
                    rule={rule}
                    onChange={(next) =>
                      void persist(
                        rules.map((r) => (r.id === rule.id ? next : r)),
                        { silent: true },
                      )
                    }
                    hideLabel
                  />

                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/5 pt-4">
                    <p className="text-xs text-slate-500">
                      {saveMessage && editingId === rule.id ? (
                        <span className="text-emerald-300">{saveMessage}</span>
                      ) : (
                        "تغییرات تا زدن ذخیره هم در حافظه می‌ماند؛ برای اعمال قطعی دکمه ذخیره را بزنید."
                      )}
                    </p>
                    <button
                      type="button"
                      className="btn-primary min-w-[8rem]"
                      disabled={saving}
                      onClick={() => void saveCurrentRule(rule.id)}
                    >
                      {saving ? "در حال ذخیره..." : "ذخیره قانون"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
        </>
      )}

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="حذف قانون"
        description={
          pendingDelete ? (
            <>
              قانون{" "}
              <span className="font-semibold text-[color:var(--app-fg)]">«{pendingDelete.label}»</span>{" "}
              حذف شود؟
            </>
          ) : null
        }
        confirmLabel="حذف"
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (pendingDelete) removeRule(pendingDelete.id);
        }}
      />
    </div>
  );
}
