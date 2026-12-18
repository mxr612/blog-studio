import { t } from "../i18n";

const CARET_HTML = '<span class="agent-typing-caret" aria-hidden="true"></span>';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttr(raw: string): string {
  return escapeHtml(raw).replace(/\n/g, "&#10;");
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function renderInline(raw: string, options: { allowBr?: boolean } = {}): string {
  // 1. Protect inline code spans first so markers inside backticks are never parsed
  const codeTokens: string[] = [];
  let text = raw.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    const idx = codeTokens.length;
    codeTokens.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  // 2. Protect markdown links (allowing http/https only, linear-time single-level parens)
  const linkTokens: string[] = [];
  text = text.replace(
    /\[([^\]\n]+)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)/g,
    (_m, label: string, href: string) => {
      if (!href) return _m;
      const idx = linkTokens.length;
      if (isSafeHttpUrl(href)) {
        linkTokens.push(
          `<a href="${escapeAttr(href.trim())}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`,
        );
      } else {
        linkTokens.push(escapeHtml(label));
      }
      return `\u0000LINK${idx}\u0000`;
    },
  );

  // 3. Protect Pandoc citation clusters (e.g. [@key], [@a; @b, p. 12])
  const citeTokens: string[] = [];
  text = text.replace(
    /\[(-?@[A-Za-z0-9_][^\]\n]*)\]/g,
    (full: string) => {
      const idx = citeTokens.length;
      citeTokens.push(`<span class="agent-cite-chip">${escapeHtml(full)}</span>`);
      return `\u0000CITE${idx}\u0000`;
    },
  );

  // 3.5 Protect explicit <br> / <br /> inside table cells while keeping backtick `<br>` literal
  const brTokens: string[] = [];
  if (options.allowBr) {
    text = text.replace(/<br\s*\/?>/gi, () => {
      const idx = brTokens.length;
      brTokens.push("<br />");
      return `\u0000BR${idx}\u0000`;
    });
  }

  // 4. Escape all remaining HTML text
  text = escapeHtml(text);

  // 5. Bold, italic, strikethrough
  text = text.replace(/\*\*([^\n*]+?)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/__([^\n_]+?)__/g, "<strong>$1</strong>");
  text = text.replace(/~~([^\n~]+?)~~/g, "<del>$1</del>");
  text = text.replace(/(^|[\s(（【「『、，。；：！？])\*([^\n*]+?)\*(?=[\s.,!?;:）】，。！？；：、」』]|$)/g, "$1<em>$2</em>");

  // 6. Restore protected tokens
  text = text.replace(/\u0000BR(\d+)\u0000/g, (_m, idx) => brTokens[Number(idx)] ?? "");
  text = text.replace(/\u0000CITE(\d+)\u0000/g, (_m, idx) => citeTokens[Number(idx)] ?? "");
  text = text.replace(/\u0000LINK(\d+)\u0000/g, (_m, idx) => linkTokens[Number(idx)] ?? "");
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx) => codeTokens[Number(idx)] ?? "");

  return text;
}

function renderCodeBlock(lang: string, code: string, withCaret: boolean): string {
  const cleanLang = lang.trim().toLowerCase();
  const displayLang = cleanLang ? escapeHtml(cleanLang) : "text";
  const escapedCode = escapeHtml(code);
  const caret = withCaret ? CARET_HTML : "";
  return [
    `<div class="agent-code-wrap">`,
    `<div class="agent-code-head">`,
    `<span class="agent-code-lang">${displayLang}</span>`,
    `<button type="button" class="agent-code-copy" data-copy-code="${escapeAttr(code)}">${escapeHtml(t("common.copy"))}</button>`,
    `</div>`,
    `<pre class="agent-code-pre"><code>${escapedCode}${caret}</code></pre>`,
    `</div>`,
  ].join("");
}

type TableAlign = "left" | "center" | "right" | null;

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) {
    s = s.slice(1);
  }
  if (s.endsWith("|")) {
    let backslashes = 0;
    for (let k = s.length - 2; k >= 0 && s[k] === "\\"; k -= 1) {
      backslashes += 1;
    }
    if (backslashes % 2 === 0) {
      s = s.slice(0, -1);
    }
  }

  const cells: string[] = [];
  let cell = "";
  let codeTickLen = 0;

  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i] ?? "";
    if (ch === "`") {
      let run = 1;
      while (i + run < s.length && s[i + run] === "`") {
        run += 1;
      }
      if (codeTickLen === 0) {
        codeTickLen = run;
      } else if (run === codeTickLen) {
        codeTickLen = 0;
      }
      cell += s.slice(i, i + run);
      i += run - 1;
      continue;
    }
    if (ch === "\\" && codeTickLen === 0 && i + 1 < s.length && s[i + 1] === "|") {
      cell += "|";
      i += 1;
      continue;
    }
    if (ch === "|" && codeTickLen === 0) {
      cells.push(cell.trim());
      cell = "";
      continue;
    }
    cell += ch;
  }

  cells.push(cell.trim());
  return cells;
}

function parseTableDelimiterRow(line: string): TableAlign[] | null {
  if (!line.includes("|")) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const alignments: TableAlign[] = [];
  for (const rawCell of cells) {
    const cell = rawCell.trim();
    if (!/^:?-{1,}:?$/.test(cell)) return null;
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) alignments.push("center");
    else if (right) alignments.push("right");
    else if (left) alignments.push("left");
    else alignments.push(null);
  }
  return alignments;
}

function isTableStart(
  lines: ReadonlyArray<string>,
  idx: number,
): { headers: string[]; alignments: TableAlign[] } | null {
  if (idx + 1 >= lines.length) return null;
  const headerLine = lines[idx] ?? "";
  if (!headerLine.includes("|")) return null;
  const alignments = parseTableDelimiterRow(lines[idx + 1] ?? "");
  if (!alignments) return null;
  const headers = splitTableRow(headerLine);
  if (
    headers.length === 0 ||
    headers.length !== alignments.length ||
    !headers.some((h) => h.length > 0)
  ) {
    return null;
  }
  return { headers, alignments };
}

function alignAttr(align: TableAlign): string {
  if (align === "center") return ' class="align-center"';
  if (align === "right") return ' class="align-right"';
  if (align === "left") return ' class="align-left"';
  return "";
}

function renderTable(
  headers: ReadonlyArray<string>,
  alignments: ReadonlyArray<TableAlign>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
): string {
  const headHtml = headers
    .map(
      (cell, idx) =>
        `<th${alignAttr(alignments[idx] ?? null)}>${renderInline(cell, { allowBr: true })}</th>`,
    )
    .join("");
  const bodyHtml =
    rows.length > 0
      ? `<tbody>${rows
          .map(
            (row) =>
              `<tr>${headers
                .map(
                  (_h, idx) =>
                    `<td${alignAttr(alignments[idx] ?? null)}>${renderInline(row[idx] ?? "", { allowBr: true })}</td>`,
                )
                .join("")}</tr>`,
          )
          .join("")}</tbody>`
      : "";
  return `<div class="agent-table-wrap"><table class="agent-table"><thead><tr>${headHtml}</tr></thead>${bodyHtml}</table></div>`;
}

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HR_RE = /^ {0,3}(?:[-*_]\s*){3,}$/;
const HEADING_RE = /^(#{1,6})\s+(\S.*)$/;
const BLOCKQUOTE_RE = /^>\s?/;
const UL_RE = /^\s*[-*+]\s+/;
const OL_RE = /^\s*\d+[.)]\s+/;

function isBlockStart(line: string, nextLine?: string): boolean {
  return (
    !line.trim() ||
    FENCE_OPEN_RE.test(line) ||
    HR_RE.test(line) ||
    HEADING_RE.test(line) ||
    BLOCKQUOTE_RE.test(line) ||
    UL_RE.test(line) ||
    OL_RE.test(line) ||
    (nextLine !== undefined && isTableStart([line, nextLine], 0) !== null)
  );
}

function appendCaretToLastBlock(htmlBlocks: string[]): string[] {
  if (htmlBlocks.length === 0) return [`<p>${CARET_HTML}</p>`];
  const out = [...htmlBlocks];
  const lastIdx = out.length - 1;
  const last = out[lastIdx] ?? "";
  const closingMatch =
    /(<\/(?:p|h[1-6]|li|blockquote|td|th)>)(<\/(?:ul|ol)>|<\/tr><\/(?:tbody|thead)><\/table><\/div>)?$/.exec(
      last,
    );
  if (closingMatch) {
    const insertAt = last.length - closingMatch[0].length;
    out[lastIdx] = `${last.slice(0, insertAt)}${CARET_HTML}${closingMatch[0]}`;
  } else {
    out[lastIdx] = `${last}${CARET_HTML}`;
  }
  return out;
}

/**
 * Safely render Markdown from the writing agent into sanitized HTML.
 * Supports streaming unclosed code fences and optional inline typewriter caret.
 */
export function renderAgentMarkdown(
  markdown: string,
  options: { streaming?: boolean; caret?: boolean } = {},
): string {
  const text = String(markdown ?? "").replace(/\r\n?/g, "\n");
  if (!text.trim()) {
    return options.caret ? `<p>${CARET_HTML}</p>` : "";
  }

  const lines = text.split("\n");
  const blocks: string[] = [];
  let i = 0;
  let caretPlacedInCode = false;

  while (i < lines.length) {
    const startI = i;
    const line = lines[i] ?? "";

    // Fenced code block
    const fenceOpen = FENCE_OPEN_RE.exec(line);
    const headingMatch = HEADING_RE.exec(line);

    if (fenceOpen?.[1]) {
      const marker = fenceOpen[1];
      const markerChar = marker[0] ?? "`";
      const markerLen = marker.length;
      const lang = (fenceOpen[2] ?? "").trim();
      const codeLines: string[] = [];
      let closed = false;
      const closeRe = new RegExp(`^ {0,3}${markerChar}{${markerLen},}[ \\t]*$`);
      i += 1;
      while (i < lines.length) {
        const inner = lines[i] ?? "";
        if (closeRe.test(inner)) {
          closed = true;
          i += 1;
          break;
        }
        codeLines.push(inner);
        i += 1;
      }
      const isLastUnclosed = !closed && i >= lines.length;
      const putCaretHere = Boolean(options.caret && isLastUnclosed);
      if (putCaretHere) caretPlacedInCode = true;
      blocks.push(renderCodeBlock(lang, codeLines.join("\n"), putCaretHere));
    } else if (!line.trim()) {
      i += 1;
    } else if (HR_RE.test(line)) {
      blocks.push("<hr />");
      i += 1;
    } else if (headingMatch?.[1] && headingMatch[2]) {
      const level = headingMatch[1].length;
      const content = headingMatch[2].replace(/\s+#+\s*$/, "").trim();
      blocks.push(`<h${level}>${renderInline(content)}</h${level}>`);
      i += 1;
    } else if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && BLOCKQUOTE_RE.test(lines[i] ?? "")) {
        quoteLines.push((lines[i] ?? "").replace(BLOCKQUOTE_RE, ""));
        i += 1;
      }
      blocks.push(
        `<blockquote>${quoteLines.map((l) => renderInline(l)).join("<br />")}</blockquote>`,
      );
    } else if (UL_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length && UL_RE.test(lines[i] ?? "")) {
        items.push((lines[i] ?? "").replace(UL_RE, ""));
        i += 1;
      }
      blocks.push(
        `<ul>${items.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ul>`,
      );
    } else if (OL_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length && OL_RE.test(lines[i] ?? "")) {
        items.push((lines[i] ?? "").replace(OL_RE, ""));
        i += 1;
      }
      blocks.push(
        `<ol>${items.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ol>`,
      );
    } else {
      const tableStart = isTableStart(lines, i);
      if (tableStart) {
        i += 2;
        const bodyRows: string[][] = [];
        while (i < lines.length) {
          const rowLine = lines[i] ?? "";
          if (
            !rowLine.trim() ||
            !rowLine.includes("|") ||
            FENCE_OPEN_RE.test(rowLine) ||
            HR_RE.test(rowLine) ||
            HEADING_RE.test(rowLine) ||
            BLOCKQUOTE_RE.test(rowLine) ||
            (!rowLine.trimStart().startsWith("|") &&
              (UL_RE.test(rowLine) || OL_RE.test(rowLine)))
          ) {
            break;
          }
          const rawCells = splitTableRow(rowLine);
          const padded = tableStart.headers.map(
            (_h, idx) => rawCells[idx] ?? "",
          );
          bodyRows.push(padded);
          i += 1;
        }
        blocks.push(
          renderTable(tableStart.headers, tableStart.alignments, bodyRows),
        );
      } else {
        // Paragraph (coalesce contiguous non-special lines; always consume at least one line)
        const paraLines: string[] = [];
        while (i < lines.length) {
          const cur = lines[i] ?? "";
          if (paraLines.length > 0 && isBlockStart(cur, lines[i + 1])) {
            break;
          }
          paraLines.push(cur);
          i += 1;
        }
        blocks.push(`<p>${paraLines.map((l) => renderInline(l)).join("<br />")}</p>`);
      }
    }

    if (i <= startI) {
      i = startI + 1;
    }
  }

  const finalBlocks =
    options.caret && !caretPlacedInCode ? appendCaretToLastBlock(blocks) : blocks;
  return finalBlocks.join("");
}
