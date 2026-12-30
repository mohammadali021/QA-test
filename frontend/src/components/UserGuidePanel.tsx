import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { extractHeadings, MarkdownContent } from "../lib/markdown";

function splitGuideContent(content: string): { title: string; body: string } {
  const match = content.match(/^#\s+(.+?)\s*\n+/);
  if (!match) {
    return { title: "راهنمای کاربری", body: content };
  }
  return { title: match[1].trim(), body: content.slice(match[0].length) };
}

export default function UserGuidePanel() {
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .getUserGuide()
      .then((text) => {
        if (!cancelled) setContent(text);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "خطا در بارگذاری راهنما");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const parsed = useMemo(() => (content ? splitGuideContent(content) : null), [content]);

  const headings = useMemo(
    () =>
      parsed
        ? extractHeadings(parsed.body).filter((heading) => heading.level === 2 && heading.text !== "فهرست")
        : [],
    [parsed],
  );

  const scrollToHeading = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  if (loading) {
    return (
      <div className="card">
        <p className="text-sm text-slate-400">در حال بارگذاری راهنما…</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="card border-rose-500/30 bg-rose-500/5">
        <p className="text-sm text-rose-200">{error}</p>
      </div>
    );
  }

  if (!parsed) {
    return null;
  }

  return (
    <div className="space-y-5">
      <p className="text-sm text-slate-400">
        {parsed.title} — راهنمای گام‌به‌گام استفاده از سامانه
      </p>

      {headings.length > 0 ? (
        <div className="sticky top-0 z-10 -mx-1 rounded-xl border border-white/10 bg-[var(--toast-bg)] px-3 py-3 backdrop-blur-md">
          <p className="mb-2 text-[11px] font-semibold text-slate-500">پرش به بخش</p>
          <div className="flex flex-wrap gap-1.5">
            {headings.map((heading) => (
              <button
                key={heading.id}
                type="button"
                onClick={() => scrollToHeading(heading.id)}
                className="rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-xs text-slate-300 transition hover:border-shahab-500/40 hover:bg-shahab-500/10 hover:text-shahab-100"
              >
                {heading.text}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="card min-w-0 p-6 lg:p-8">
        <MarkdownContent source={parsed.body} />
      </div>
    </div>
  );
}
