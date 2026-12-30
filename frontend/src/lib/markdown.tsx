import type { ReactNode } from "react";

export function slugifyHeading(text: string): string {
  return text.trim().replace(/\s+/g, "-");
}

function parseInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let i = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) {
      nodes.push(text.slice(last, match.index));
    }
    const token = match[0];
    if (token.startsWith("**")) {
      nodes.push(
        <strong key={`${keyPrefix}-b-${i}`} className="font-semibold text-white">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("`")) {
      nodes.push(
        <code
          key={`${keyPrefix}-c-${i}`}
          className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[0.9em] text-cyan-800 dark:bg-slate-800 dark:text-cyan-200"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("[")) {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (linkMatch) {
        const [, label, href] = linkMatch;
        if (href.startsWith("#")) {
          nodes.push(
            <a
              key={`${keyPrefix}-a-${i}`}
              href={href}
              onClick={(event) => {
                event.preventDefault();
                document.getElementById(href.slice(1))?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
              className="text-shahab-300 underline decoration-shahab-500/40 underline-offset-2 hover:text-shahab-200"
            >
              {label}
            </a>,
          );
        } else if (/^https?:\/\//i.test(href)) {
          nodes.push(
            <a
              key={`${keyPrefix}-a-${i}`}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-shahab-300 underline decoration-shahab-500/40 underline-offset-2 hover:text-shahab-200"
            >
              {label}
            </a>,
          );
        } else {
          nodes.push(
            <span key={`${keyPrefix}-a-${i}`} className="text-slate-400" title={href}>
              {label}
            </span>,
          );
        }
      }
    }
    last = match.index + token.length;
    i += 1;
  }

  if (last < text.length) {
    nodes.push(text.slice(last));
  }
  return nodes.length ? nodes : [text];
}

function isTableRow(line: string): boolean {
  return line.trim().startsWith("|") && line.trim().endsWith("|");
}

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  return /^\|[\s\-:|]+\|$/.test(line.trim());
}

type Block =
  | { type: "code"; content: string }
  | { type: "table"; rows: string[][] }
  | { type: "blockquote"; lines: string[] }
  | { type: "ul"; items: string[] }
  | { type: "ol"; items: string[] }
  | { type: "hr" }
  | { type: "h1" | "h2" | "h3"; text: string }
  | { type: "p"; text: string };

function parseBlocks(source: string): Block[] {
  const blocks: Block[] = [];
  const parts = source.split(/(```[\s\S]*?```)/g);
  let blockKey = 0;

  for (const part of parts) {
    if (part.startsWith("```") && part.endsWith("```")) {
      const content = part.replace(/^```[^\n]*\n?/, "").replace(/\n?```$/, "");
      blocks.push({ type: "code", content });
      continue;
    }

    const lines = part.split("\n");
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i += 1;
        continue;
      }

      if (/^---+$/.test(trimmed)) {
        blocks.push({ type: "hr" });
        i += 1;
        continue;
      }

      if (trimmed.startsWith("### ")) {
        blocks.push({ type: "h3", text: trimmed.slice(4).trim() });
        i += 1;
        continue;
      }

      if (trimmed.startsWith("## ")) {
        blocks.push({ type: "h2", text: trimmed.slice(3).trim() });
        i += 1;
        continue;
      }

      if (trimmed.startsWith("# ")) {
        blocks.push({ type: "h1", text: trimmed.slice(2).trim() });
        i += 1;
        continue;
      }

      if (isTableRow(trimmed)) {
        const rows: string[][] = [];
        while (i < lines.length && isTableRow(lines[i].trim())) {
          const rowLine = lines[i].trim();
          if (!isTableSeparator(rowLine)) {
            rows.push(parseTableRow(rowLine));
          }
          i += 1;
        }
        if (rows.length) blocks.push({ type: "table", rows });
        continue;
      }

      if (trimmed.startsWith(">")) {
        const quoteLines: string[] = [];
        while (i < lines.length && lines[i].trim().startsWith(">")) {
          quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
          i += 1;
        }
        blocks.push({ type: "blockquote", lines: quoteLines });
        continue;
      }

      if (/^[-*]\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
          items.push(lines[i].trim().replace(/^[-*]\s+/, ""));
          i += 1;
        }
        blocks.push({ type: "ul", items });
        continue;
      }

      if (/^\d+\.\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          items.push(lines[i].trim().replace(/^\d+\.\s+/, ""));
          i += 1;
        }
        blocks.push({ type: "ol", items });
        continue;
      }

      const paraLines: string[] = [trimmed];
      i += 1;
      while (i < lines.length) {
        const next = lines[i].trim();
        if (
          !next ||
          next.startsWith("#") ||
          isTableRow(next) ||
          next.startsWith(">") ||
          /^[-*]\s+/.test(next) ||
          /^\d+\.\s+/.test(next) ||
          /^---+$/.test(next)
        ) {
          break;
        }
        paraLines.push(next);
        i += 1;
      }
      blocks.push({ type: "p", text: paraLines.join(" ") });
      blockKey += 1;
    }
  }

  return blocks;
}

export function extractHeadings(markdown: string): { level: number; text: string; id: string }[] {
  const headings: { level: number; text: string; id: string }[] = [];
  for (const line of markdown.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("### ")) {
      const text = trimmed.slice(4).trim();
      headings.push({ level: 3, text, id: slugifyHeading(text) });
    } else if (trimmed.startsWith("## ")) {
      const text = trimmed.slice(3).trim();
      headings.push({ level: 2, text, id: slugifyHeading(text) });
    }
  }
  return headings;
}

export function MarkdownContent({ source }: { source: string }) {
  const blocks = parseBlocks(source);

  return (
    <article className="user-guide-prose space-y-4 text-sm leading-7 text-slate-300">
      {blocks.map((block, idx) => {
        const key = `block-${idx}`;
        switch (block.type) {
          case "h1":
            return (
              <h1
                key={key}
                id={slugifyHeading(block.text)}
                className="scroll-mt-6 border-b border-white/10 pb-3 text-2xl font-bold text-white"
              >
                {parseInline(block.text, key)}
              </h1>
            );
          case "h2":
            return (
              <h2
                key={key}
                id={slugifyHeading(block.text)}
                className="scroll-mt-6 border-b border-white/5 pb-2 pt-6 text-lg font-bold text-white first:pt-0"
              >
                {parseInline(block.text, key)}
              </h2>
            );
          case "h3":
            return (
              <h3
                key={key}
                id={slugifyHeading(block.text)}
                className="scroll-mt-6 pt-4 text-base font-semibold text-slate-100"
              >
                {parseInline(block.text, key)}
              </h3>
            );
          case "p":
            return (
              <p key={key} className="text-slate-300">
                {parseInline(block.text, key)}
              </p>
            );
          case "hr":
            return <hr key={key} className="border-white/10" />;
          case "code":
            return (
              <pre
                key={key}
                className="overflow-x-auto rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs leading-6 text-slate-800 dark:border-white/10 dark:bg-slate-950/80 dark:text-cyan-100"
              >
                <code>{block.content}</code>
              </pre>
            );
          case "blockquote":
            return (
              <blockquote
                key={key}
                className="rounded-xl border-r-4 border-shahab-500/40 bg-shahab-500/5 px-4 py-3 text-slate-200"
              >
                {block.lines.map((line, lineIdx) => (
                  <p key={`${key}-q-${lineIdx}`} className={lineIdx ? "mt-2" : undefined}>
                    {parseInline(line, `${key}-q-${lineIdx}`)}
                  </p>
                ))}
              </blockquote>
            );
          case "ul":
            return (
              <ul key={key} className="list-disc space-y-1 pr-5 marker:text-shahab-400">
                {block.items.map((item, itemIdx) => (
                  <li key={`${key}-li-${itemIdx}`}>{parseInline(item, `${key}-li-${itemIdx}`)}</li>
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol key={key} className="list-decimal space-y-1 pr-5 marker:text-shahab-400">
                {block.items.map((item, itemIdx) => (
                  <li key={`${key}-li-${itemIdx}`}>{parseInline(item, `${key}-li-${itemIdx}`)}</li>
                ))}
              </ol>
            );
          case "table":
            return (
              <div key={key} className="overflow-x-auto rounded-xl border border-white/10">
                <table className="min-w-full text-right text-xs">
                  <thead className="bg-white/5 text-slate-200">
                    <tr>
                      {block.rows[0]?.map((cell, cellIdx) => (
                        <th key={`${key}-th-${cellIdx}`} className="px-3 py-2 font-semibold">
                          {parseInline(cell, `${key}-th-${cellIdx}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.slice(1).map((row, rowIdx) => (
                      <tr key={`${key}-tr-${rowIdx}`} className="border-t border-white/5">
                        {row.map((cell, cellIdx) => (
                          <td key={`${key}-td-${rowIdx}-${cellIdx}`} className="px-3 py-2">
                            {parseInline(cell, `${key}-td-${rowIdx}-${cellIdx}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          default:
            return null;
        }
      })}
    </article>
  );
}
