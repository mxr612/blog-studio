import { CITATION_STYLES, type CitationStyle } from "./types.js";

export interface ExtractedCitationFrontmatter {
  body: string;
  bibliography: string | null;
  citationStyle: CitationStyle | null;
  frontmatter: string | null;
}

/**
 * Normalize a citation style string, falling back to `"apa"`.
 */
export function normalizeCitationStyle(value: unknown): CitationStyle {
  if (typeof value === "string") {
    const trimmed = value.trim().toLowerCase();
    if ((CITATION_STYLES as readonly string[]).includes(trimmed)) {
      return trimmed as CitationStyle;
    }
  }
  return "apa";
}

function stripInlineYamlComment(raw: string): string {
  let quote = "";
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote) {
      if (quote === '"' && ch === "\\") {
        i += 1;
        continue;
      }
      if (quote === "'" && ch === "'" && raw[i + 1] === "'") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (
      ch === "#" &&
      (i === 0 || raw[i - 1] === " " || raw[i - 1] === "\t")
    ) {
      return raw.slice(0, i).trimEnd();
    }
  }
  return raw.trimEnd();
}

function parseSimpleYamlScalar(rawValue: string): string | null | undefined {
  const cleaned = stripInlineYamlComment(rawValue).trim();
  if (cleaned === "" || cleaned === "null" || cleaned === "~") {
    return null;
  }
  if (cleaned.startsWith("'")) {
    if (!cleaned.endsWith("'") || cleaned.length < 2) return undefined;
    return cleaned.slice(1, -1).replace(/''/g, "'");
  }
  if (cleaned.startsWith('"')) {
    if (!cleaned.endsWith('"') || cleaned.length < 2) return undefined;
    try {
      const parsed: unknown = JSON.parse(cleaned);
      return typeof parsed === "string" ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  return cleaned;
}

function parseYamlBlockScalar(
  lines: string[],
  startIndex: number,
  header: string,
): { value: string; nextIndex: number } {
  const folded = header.startsWith(">");
  const chomp = header.includes("-")
    ? "strip"
    : header.includes("+")
      ? "keep"
      : "clip";
  const digitMatch = /\d+/.exec(header);
  let baseIndent = digitMatch ? Number.parseInt(digitMatch[0], 10) : -1;

  const rawLines: string[] = [];
  let index = startIndex;

  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (/^[ \t]*$/.test(line)) {
      rawLines.push("");
      index += 1;
      continue;
    }
    const indentMatch = /^([ ]+)/.exec(line);
    if (!indentMatch) break;
    const indent = (indentMatch[1] ?? "").length;
    if (baseIndent === -1) baseIndent = indent;
    if (indent < baseIndent) break;
    rawLines.push(line.slice(baseIndent));
    index += 1;
  }

  let trailingCount = 0;
  while (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
    trailingCount += 1;
  }

  let text = "";
  if (rawLines.length > 0) {
    if (!folded) {
      text = rawLines.join("\n");
    } else {
      const chunks: string[] = [];
      let paragraph: string[] = [];
      for (const line of rawLines) {
        if (line === "") {
          if (paragraph.length > 0) {
            chunks.push(paragraph.join(" "));
            paragraph = [];
          } else {
            chunks.push("");
          }
        } else {
          paragraph.push(line);
        }
      }
      if (paragraph.length > 0) chunks.push(paragraph.join(" "));
      text = chunks.join("\n\n");
    }
    if (chomp === "clip") text += "\n";
    else if (chomp === "keep") text += "\n".repeat(trailingCount + 1);
  } else if (chomp === "keep") {
    text = "\n".repeat(trailingCount);
  }

  return { value: text, nextIndex: index - 1 };
}

/**
 * Extract recognized citation YAML frontmatter (`citationStyle` and/or `bibliography`)
 * from the top of a Markdown `body`, leaving ordinary Markdown horizontal rules
 * and non-citation YAML frontmatter untouched.
 */
export function extractCitationFrontmatter(
  rawBody: string | null | undefined,
): ExtractedCitationFrontmatter {
  const raw = String(rawBody ?? "");
  const normalized = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const openMatch = /^---[ \t]*\n/.exec(normalized);
  if (!openMatch) {
    return { body: raw, bibliography: null, citationStyle: null, frontmatter: null };
  }

  const openEnd = openMatch[0].length;
  let searchFrom = openEnd - 1;
  let closeLineStart = -1;
  let closeLineEnd = -1;

  while (searchFrom < normalized.length) {
    const idx = normalized.indexOf("\n---", searchFrom);
    if (idx < 0) break;
    const afterMarker = idx + 4;
    const nextNewline = normalized.indexOf("\n", afterMarker);
    const tail =
      nextNewline < 0
        ? normalized.slice(afterMarker)
        : normalized.slice(afterMarker, nextNewline);
    if (/^[ \t]*$/.test(tail)) {
      closeLineStart = idx;
      closeLineEnd = nextNewline < 0 ? normalized.length : nextNewline + 1;
      break;
    }
    searchFrom = idx + 4;
  }

  if (closeLineStart < 0) {
    return { body: raw, bibliography: null, citationStyle: null, frontmatter: null };
  }

  const headerText = normalized.slice(openEnd, closeLineStart);
  if (!headerText.trim()) {
    return { body: raw, bibliography: null, citationStyle: null, frontmatter: null };
  }

  const lines = headerText.split("\n");
  let sawKey = false;
  let bibliography: string | null = null;
  let citationStyle: CitationStyle | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const keyMatch = /^([A-Za-z][A-Za-z0-9_-]*):(.*)$/.exec(line);
    if (!keyMatch) {
      return { body: raw, bibliography: null, citationStyle: null, frontmatter: null };
    }
    const key = keyMatch[1] ?? "";
    const rest = (keyMatch[2] ?? "").trim();

    if (key === "citationStyle") {
      if (/^[|>][+-]?\d*(?:[ \t]*(?:#.*)?)?$/.test(rest)) {
        return { body: raw, bibliography: null, citationStyle: null, frontmatter: null };
      }
      const parsed = parseSimpleYamlScalar(rest);
      if (parsed === undefined) {
        return { body: raw, bibliography: null, citationStyle: null, frontmatter: null };
      }
      if (parsed === null || parsed.trim() === "") {
        citationStyle = null;
      } else {
        const lower = parsed.trim().toLowerCase();
        if (!(CITATION_STYLES as readonly string[]).includes(lower)) {
          return { body: raw, bibliography: null, citationStyle: null, frontmatter: null };
        }
        citationStyle = lower as CitationStyle;
      }
      sawKey = true;
      continue;
    }

    if (key === "bibliography") {
      let bibRaw: string | null | undefined;
      const blockMatch = /^([|>][+-]?\d*)[ \t]*(?:#.*)?$/.exec(rest);
      if (blockMatch?.[1]) {
        const block = parseYamlBlockScalar(lines, i + 1, blockMatch[1]);
        bibRaw = block.value;
        i = block.nextIndex;
      } else {
        bibRaw = parseSimpleYamlScalar(rest);
        if (bibRaw === undefined) {
          return { body: raw, bibliography: null, citationStyle: null, frontmatter: null };
        }
      }
      if (bibRaw === null) {
        bibliography = null;
      } else {
        const normBib = bibRaw.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
        bibliography = normBib.trim() ? normBib : null;
      }
      sawKey = true;
      continue;
    }

    return { body: raw, bibliography: null, citationStyle: null, frontmatter: null };
  }

  if (!sawKey) {
    return { body: raw, bibliography: null, citationStyle: null, frontmatter: null };
  }

  let body = normalized.slice(closeLineEnd);
  if (body.startsWith("\n")) body = body.slice(1);
  const frontmatter = `---\n${headerText}\n---`;

  return { body, bibliography, citationStyle, frontmatter };
}

/**
 * Strip recognized leading citation YAML frontmatter from a Markdown `body`.
 */
export function stripCitationFrontmatter(
  rawBody: string | null | undefined,
): string {
  return extractCitationFrontmatter(rawBody).body;
}

/**
 * Embed citation metadata (`citationStyle` / `bibliography`) as YAML frontmatter
 * at the top of a Markdown `body`, idempotently replacing any existing citation frontmatter.
 */
export function embedCitationFrontmatter(
  rawBody: string | null | undefined,
  options: {
    bibliography?: string | null;
    citationStyle?: string | null;
  } = {},
): string {
  const extracted = extractCitationFrontmatter(rawBody);
  const cleanBody = extracted.body.replace(/\r\n?/g, "\n");
  const bibRaw =
    options.bibliography !== undefined
      ? options.bibliography
      : extracted.bibliography;
  const styleRaw =
    options.citationStyle !== undefined
      ? options.citationStyle
      : extracted.citationStyle;

  const cleanBib =
    typeof bibRaw === "string"
      ? bibRaw.replace(/\r\n?/g, "\n").replace(/\n+$/, "")
      : "";
  const hasBib = cleanBib.trim().length > 0;
  const style = normalizeCitationStyle(styleRaw);

  if (!hasBib && style === "apa") {
    return cleanBody;
  }

  const lines = ["---", `citationStyle: ${style}`];
  if (hasBib) {
    lines.push("bibliography: |-");
    for (const line of cleanBib.split("\n")) {
      lines.push(line === "" ? "" : `  ${line}`);
    }
  }
  lines.push("---");

  const header = lines.join("\n");
  const trimmedLeading = cleanBody.replace(/^\n+/, "");
  return trimmedLeading ? `${header}\n\n${trimmedLeading}` : `${header}\n`;
}
