/** Readable response body — indent JSON and unescape \\u to real characters. */

export function formatProbeBodyPreview(body: string): string {
  const text = (body ?? "").trim();
  if (!text) return "";
  try {
    const parsed = JSON.parse(text);
    return JSON.stringify(deepParseJsonStrings(parsed), null, 2);
  } catch {
    return body;
  }
}

/** Scenario/probe step log: pretty-print the body section like the API panel. */

export function formatProbeChildLog(log: string): string {
  const raw = log ?? "";
  const marker = "--- body preview ---";
  const idx = raw.indexOf(marker);
  if (idx < 0) return raw;

  const header = raw.slice(0, idx).trimEnd();
  let bodyPart = raw.slice(idx + marker.length).trim();
  const truncNote = "… (پاسخ خیلی بزرگ بود — بخشی نمایش داده شد)";
  let truncated = false;
  if (bodyPart.endsWith(truncNote)) {
    truncated = true;
    bodyPart = bodyPart.slice(0, -truncNote.length).trimEnd();
  } else if (/\n\n… \(برش خورده\)\s*$/.test(bodyPart)) {
    truncated = true;
    bodyPart = bodyPart.replace(/\n\n… \(برش خورده\)\s*$/, "").trimEnd();
  }

  const pretty = formatProbeBodyPreview(bodyPart);
  const parts = [header, "", marker, pretty];
  if (truncated) parts.push("", truncNote);
  return parts.join("\n").replace(/^\n+/, "");
}

function deepParseJsonStrings(value: unknown, depth = 0): unknown {
  if (depth > 6) return value;
  if (Array.isArray(value)) {
    return value.map((item) => deepParseJsonStrings(item, depth + 1));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = deepParseJsonStrings(item, depth + 1);
    }
    return out;
  }
  if (typeof value === "string") {
    const s = value.trim();
    if ((s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[") && s.endsWith("]"))) {
      try {
        return deepParseJsonStrings(JSON.parse(value), depth + 1);
      } catch {
        return value;
      }
    }
  }
  return value;
}
