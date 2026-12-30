import { useState } from "react";
import type { PlaywrightFunction } from "../types";
import {
  createPlaywrightFunction,
  newFunctionTemplate,
} from "../lib/playwrightDefaults";
import { AppDialog, ConfirmDialog } from "./AppDialog";

interface Props {
  functions: PlaywrightFunction[];
  onChange: (functions: PlaywrightFunction[]) => void;
  codeAreaClass: string;
}

function fileStem(filename: string): string {
  return filename.replace(/\.ts$/i, "");
}

export default function PlaywrightFunctionsPanel({
  functions,
  onChange,
  codeAreaClass,
}: Props) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<PlaywrightFunction | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const openNew = () => {
    const fn = createPlaywrightFunction("helper");
    setDraft(fn);
    setOpen(true);
  };

  const openEdit = (fn: PlaywrightFunction) => {
    setDraft({ ...fn });
    setOpen(true);
  };

  const closeModal = () => {
    setConfirmRemove(false);
    setOpen(false);
    setDraft(null);
  };

  const saveDraft = () => {
    if (!draft) return;
    const exportName = draft.export_name.trim() || "helper";
    const filename = draft.filename.trim().endsWith(".ts")
      ? draft.filename.trim()
      : `${draft.filename.trim() || exportName}.ts`;
    const next: PlaywrightFunction = {
      ...draft,
      name: draft.name.trim() || exportName,
      export_name: exportName,
      filename,
      code: draft.code.trim() ? draft.code : newFunctionTemplate(exportName),
    };

    const exists = functions.some((f) => f.id === next.id);
    if (exists) {
      onChange(functions.map((f) => (f.id === next.id ? next : f)));
    } else {
      onChange([...functions, next]);
    }
    closeModal();
  };

  const removeDraft = () => {
    if (!draft || draft.is_entry) return;
    onChange(functions.filter((f) => f.id !== draft.id));
    setConfirmRemove(false);
    closeModal();
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <label className="label mb-0">توابع Playwright</label>
        <button type="button" className="btn-secondary text-xs" onClick={openNew}>
          + افزودن تابع
        </button>
      </div>
      <p className="mb-3 text-xs text-[color:var(--muted)]">
        هر تابع در فایل جداگانه ذخیره می‌شود — تابع «ورود اصلی» برای لاگین و ذخیره سشن
        استفاده می‌شود.
      </p>
      <div className="space-y-2">
        {functions.map((fn) => (
          <button
            key={fn.id}
            type="button"
            className="flex w-full items-center justify-between gap-3 rounded-xl border border-[color:var(--surface-border)] bg-[color:var(--surface)] px-4 py-3 text-right transition hover:bg-[color:var(--surface-hover)]"
            onClick={() => openEdit(fn)}
          >
            <div className="min-w-0 flex-1">
              <p className="font-medium text-[color:var(--app-fg)]">{fn.name}</p>
              <p className="font-mono text-xs text-[color:var(--muted)] ltr text-left">{fn.filename}</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {fn.is_entry && (
                <span className="badge bg-shahab-500/20 text-shahab-700 dark:text-shahab-200">
                  ورود اصلی
                </span>
              )}
              <span className="text-xs text-[color:var(--muted)]">ویرایش</span>
            </div>
          </button>
        ))}
      </div>

      <AppDialog
        open={open && Boolean(draft)}
        title={draft && functions.some((f) => f.id === draft.id) ? "ویرایش تابع" : "تابع جدید"}
        maxWidthClass="max-w-3xl"
        onClose={closeModal}
        footer={
          draft ? (
            <>
              <div className="me-auto">
                {!draft.is_entry && functions.some((f) => f.id === draft.id) && (
                  <button
                    type="button"
                    className="btn-secondary text-rose-600 dark:text-rose-300"
                    onClick={() => setConfirmRemove(true)}
                  >
                    حذف تابع
                  </button>
                )}
              </div>
              <button type="button" className="btn-secondary" onClick={closeModal}>
                انصراف
              </button>
              <button
                type="button"
                className="btn-primary min-w-[6.5rem]"
                disabled={!draft.export_name.trim() || !draft.code.trim()}
                onClick={saveDraft}
              >
                ذخیره تابع
              </button>
            </>
          ) : null
        }
      >
        {draft ? (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label">نام تابع (export)</label>
                <input
                  className="input font-mono text-xs ltr text-left"
                  value={draft.export_name}
                  disabled={draft.is_entry}
                  onChange={(e) => {
                    const export_name = e.target.value.replace(/[^\w]/g, "");
                    setDraft({
                      ...draft,
                      export_name,
                      name: export_name,
                      filename: draft.is_entry ? draft.filename : `${export_name || "helper"}.ts`,
                      code:
                        draft.is_entry || draft.code.includes("export async function")
                          ? draft.code
                          : newFunctionTemplate(export_name || "helper"),
                    });
                  }}
                  placeholder="myHelper"
                />
              </div>
              <div>
                <label className="label">نام فایل</label>
                <input
                  className="input font-mono text-xs ltr text-left"
                  value={draft.filename}
                  disabled={draft.is_entry}
                  onChange={(e) => setDraft({ ...draft, filename: e.target.value })}
                  placeholder="myHelper.ts"
                />
              </div>
            </div>
            <div>
              <label className="label">کد تابع ({fileStem(draft.filename)})</label>
              <textarea
                className={`${codeAreaClass} min-h-[280px]`}
                dir="ltr"
                spellCheck={false}
                value={draft.code}
                onChange={(e) => setDraft({ ...draft, code: e.target.value })}
              />
            </div>
          </div>
        ) : null}
      </AppDialog>

      <ConfirmDialog
        open={confirmRemove}
        title="حذف تابع"
        description={
          draft ? (
            <>
              تابع{" "}
              <span className="font-semibold text-[color:var(--app-fg)]">
                «{draft.name || draft.export_name}»
              </span>{" "}
              حذف شود؟
            </>
          ) : null
        }
        confirmLabel="حذف"
        onCancel={() => setConfirmRemove(false)}
        onConfirm={removeDraft}
      />
    </div>
  );
}
