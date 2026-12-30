/** Response headers — same conditional pattern as EndpointSwaggerParams (hide if empty). */

export function formatProbeHeaders(
  headers: Record<string, string> | null | undefined,
): string {
  const entries = headerEntries(headers);
  if (entries.length === 0) return "";
  return entries.map(([key, value]) => `${key}: ${value}`).join("\n");
}

function headerEntries(
  headers: Record<string, string> | null | undefined,
): [string, string][] {
  if (!headers) return [];
  return Object.entries(headers).filter(
    ([key, value]) => key.trim().length > 0 && String(value ?? "").length > 0,
  );
}

export function ProbeHeadersBlock({
  headers,
  className = "",
}: {
  headers: Record<string, string> | null | undefined;
  className?: string;
}) {
  const entries = headerEntries(headers);
  if (entries.length === 0) return null;

  return (
    <div className={className}>
      <p className="mb-2 text-xs font-medium text-slate-700 dark:text-slate-300">
        هدرهای پاسخ
      </p>
      <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-white/10">
        <table className="w-full min-w-[320px] text-left text-xs" dir="ltr">
          <thead className="bg-slate-100 text-slate-600 dark:bg-white/5 dark:text-slate-400">
            <tr>
              <th className="px-3 py-2 font-medium">Name</th>
              <th className="px-3 py-2 font-medium">Value</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-slate-700 dark:divide-white/5 dark:text-slate-300">
            {entries.map(([key, value]) => (
              <tr key={key} className="align-top">
                <td className="whitespace-nowrap px-3 py-2 font-mono font-medium text-slate-800 dark:text-shahab-100">
                  {key}
                </td>
                <td className="break-all px-3 py-2 font-mono text-slate-600 dark:text-slate-300">
                  {value}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
