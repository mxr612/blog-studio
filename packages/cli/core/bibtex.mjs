/**
 * Pure BibTeX & Markdown citation scanning, tree-shaking, field sanitization,
 * and sidecar `.bib` path utilities.
 *
 * Intentionally dependency-free and free of `node:*` imports so both Electron
 * main/CLI and the Vite browser renderer can import it directly.
 */

const KEY_SEGMENT_RE =
  /^(?<prefix>[\s\S]*?)(?<![A-Za-z0-9_])(?<suppress>-?)@(?<rawKey>[A-Za-z0-9_][A-Za-z0-9_:.#$%&+?<>~/-]*)(?<after>[\s\S]*)$/;

export const DEFAULT_STRIPPED_BIB_FIELDS = new Set([
  "file",
  "abstract",
  "annote",
  "annotation",
  "keywords",
  "mendeley-tags",
  "groups",
  "local-url",
  "pdf",
  "timestamp",
  "date-added",
  "date-modified",
]);

/**
 * Derive the sibling sidecar `.bib` file path for a local Markdown post file.
 * @param {string} mdFilePath
 * @returns {string}
 */
export function sidecarBibPathForMarkdown(mdFilePath) {
  return /\.md$/i.test(mdFilePath)
    ? mdFilePath.replace(/\.md$/i, ".bib")
    : `${mdFilePath}.bib`;
}

/**
 * Split a BibTeX string into raw `@type{...}` blocks cleanly.
 * @param {string} bibtex
 * @returns {{ declarations: string[], entries: Array<{ key: string, raw: string }> }}
 */
export function splitBibtexEntries(bibtex) {
  const text = String(bibtex ?? "").replace(/\r\n?/g, "\n");
  /** @type {string[]} */
  const declarations = [];
  /** @type {Array<{ key: string, raw: string }>} */
  const entries = [];

  let i = 0;
  while (i < text.length) {
    const atIdx = text.indexOf("@", i);
    if (atIdx < 0) break;

    const headerMatch = /^@([A-Za-z]+)\s*([{(])/.exec(text.slice(atIdx));
    if (!headerMatch?.[1] || !headerMatch[2]) {
      i = atIdx + 1;
      continue;
    }

    const entryType = headerMatch[1].toLowerCase();
    const openChar = headerMatch[2];
    const closeChar = openChar === "{" ? "}" : ")";
    const bodyStart = atIdx + headerMatch[0].length;

    let pos = bodyStart;
    let depth = 1;
    let inTopQuote = false;

    while (pos < text.length && depth > 0) {
      const ch = text[pos];
      if (ch === "\\" && pos + 1 < text.length) {
        pos += 2;
        continue;
      }
      if (depth === 1 && ch === '"') {
        inTopQuote = !inTopQuote;
        pos += 1;
        continue;
      }
      if (!inTopQuote) {
        if (ch === openChar || (openChar === "{" && ch === "{")) {
          depth += 1;
        } else if (ch === closeChar) {
          depth -= 1;
          if (depth === 0) {
            pos += 1;
            break;
          }
        }
      }
      pos += 1;
    }

    if (depth !== 0) {
      i = atIdx + 1;
      continue;
    }

    const raw = text.slice(atIdx, pos).trim();
    i = pos;

    if (entryType === "comment") continue;
    if (entryType === "string" || entryType === "preamble") {
      declarations.push(raw);
      continue;
    }

    const keyMatch = /^[^,\s{}()]+/.exec(text.slice(bodyStart));
    const key = keyMatch?.[0]?.trim() ?? "";
    if (key) {
      entries.push({ key, raw });
    }
  }

  return { declarations, entries };
}

/**
 * Merge and deduplicate BibTeX chunks by citation key, preserving order.
 * Earlier chunks win when keys collide.
 * @param {string[]} chunks
 * @returns {string}
 */
export function dedupeBibtexEntries(chunks) {
  /** @type {string[]} */
  const declarations = [];
  const seenDecl = new Set();
  /** @type {string[]} */
  const orderedEntries = [];
  const seenKeys = new Set();

  for (const chunk of chunks) {
    if (!chunk || !chunk.trim()) continue;
    const parsed = splitBibtexEntries(chunk);
    for (const decl of parsed.declarations) {
      if (!seenDecl.has(decl)) {
        seenDecl.add(decl);
        declarations.push(decl);
      }
    }
    for (const entry of parsed.entries) {
      if (!seenKeys.has(entry.key)) {
        seenKeys.add(entry.key);
        orderedEntries.push(entry.raw);
      }
    }
  }

  return [...declarations, ...orderedEntries].join("\n\n");
}

/**
 * Merge nullable/optional BibTeX sources into a single deduplicated pool.
 * Earlier non-empty sources take precedence for duplicate keys.
 * @param {...(string | null | undefined)} chunks
 * @returns {string}
 */
export function mergeBibtexPools(...chunks) {
  const valid = chunks.filter(
    (c) => typeof c === "string" && c.trim().length > 0,
  );
  if (valid.length === 0) return "";
  return dedupeBibtexEntries(/** @type {string[]} */ (valid));
}

/**
 * Incrementally insert or update BibTeX entries in `existingBibtex` using
 * `incomingBibtex`, preserving existing entry order (updating matching keys in
 * place and appending new ones) and appending unique `@string`/`@preamble`
 * declarations.
 * @param {string | null | undefined} existingBibtex
 * @param {string | null | undefined} incomingBibtex
 * @returns {{
 *   bibtex: string,
 *   addedKeys: string[],
 *   updatedKeys: string[],
 *   declarationsAdded: number,
 * }}
 */
export function upsertBibtexEntries(existingBibtex, incomingBibtex) {
  const existingParsed = splitBibtexEntries(existingBibtex ?? "");
  const incomingParsed = splitBibtexEntries(incomingBibtex ?? "");

  /** @type {string[]} */
  const declarations = [];
  const seenDecl = new Set();
  for (const decl of existingParsed.declarations) {
    const trimmed = decl.trim();
    if (!trimmed || seenDecl.has(trimmed)) continue;
    seenDecl.add(trimmed);
    declarations.push(trimmed);
  }
  let declarationsAdded = 0;
  for (const decl of incomingParsed.declarations) {
    const trimmed = decl.trim();
    if (!trimmed || seenDecl.has(trimmed)) continue;
    seenDecl.add(trimmed);
    declarations.push(trimmed);
    declarationsAdded += 1;
  }

  /** @type {string[]} */
  const entriesOut = [];
  /** @type {Map<string, number>} */
  const existingIdxByKey = new Map();
  for (const entry of existingParsed.entries) {
    const trimmed = entry.raw.trim();
    if (!trimmed || existingIdxByKey.has(entry.key)) continue;
    existingIdxByKey.set(entry.key, entriesOut.length);
    entriesOut.push(trimmed);
  }

  /** @type {string[]} */
  const incomingOrder = [];
  /** @type {Map<string, string>} */
  const incomingByKey = new Map();
  for (const entry of incomingParsed.entries) {
    const trimmed = entry.raw.trim();
    if (!trimmed) continue;
    if (!incomingByKey.has(entry.key)) {
      incomingOrder.push(entry.key);
    }
    incomingByKey.set(entry.key, trimmed);
  }

  /** @type {string[]} */
  const addedKeys = [];
  /** @type {string[]} */
  const updatedKeys = [];
  for (const key of incomingOrder) {
    const raw = incomingByKey.get(key) ?? "";
    const existingIdx = existingIdxByKey.get(key);
    if (existingIdx !== undefined) {
      entriesOut[existingIdx] = raw;
      updatedKeys.push(key);
    } else {
      existingIdxByKey.set(key, entriesOut.length);
      entriesOut.push(raw);
      addedKeys.push(key);
    }
  }

  return {
    bibtex: [...declarations, ...entriesOut].join("\n\n"),
    addedKeys,
    updatedKeys,
    declarationsAdded,
  };
}

/**
 * Remove BibTeX entries whose keys match `keysToRemove` (with or without
 * leading `@`), preserving `@string`/`@preamble` declarations and all other
 * entries.
 * @param {string | null | undefined} existingBibtex
 * @param {Iterable<string>} keysToRemove
 * @returns {{
 *   bibtex: string,
 *   removedKeys: string[],
 *   notFoundKeys: string[],
 * }}
 */
export function removeBibtexEntries(existingBibtex, keysToRemove) {
  /** @type {string[]} */
  const normalizedTargets = [];
  const seenTargets = new Set();
  for (const rawKey of keysToRemove ?? []) {
    const key = String(rawKey ?? "").trim().replace(/^@+/, "");
    if (!key || seenTargets.has(key)) continue;
    seenTargets.add(key);
    normalizedTargets.push(key);
  }

  const parsed = splitBibtexEntries(existingBibtex ?? "");
  const removeSet = new Set(normalizedTargets);
  const removedSet = new Set();
  /** @type {string[]} */
  const keptEntries = [];
  for (const entry of parsed.entries) {
    if (removeSet.has(entry.key)) {
      removedSet.add(entry.key);
      continue;
    }
    const trimmed = entry.raw.trim();
    if (trimmed) keptEntries.push(trimmed);
  }

  /** @type {string[]} */
  const declarations = [];
  const seenDecl = new Set();
  for (const decl of parsed.declarations) {
    const trimmed = decl.trim();
    if (!trimmed || seenDecl.has(trimmed)) continue;
    seenDecl.add(trimmed);
    declarations.push(trimmed);
  }

  return {
    bibtex: [...declarations, ...keptEntries].join("\n\n"),
    removedKeys: normalizedTargets.filter((k) => removedSet.has(k)),
    notFoundKeys: normalizedTargets.filter((k) => !removedSet.has(k)),
  };
}

/**
 * Parse cited keys out of a bracketed Pandoc citation cluster body.
 * Matches `server/utils/citations.ts`'s `parseCitationCluster`.
 * @param {string} raw
 * @returns {string[] | null}
 */
function parseClusterKeys(raw) {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("^") || !trimmed.includes("@")) {
    return null;
  }

  const segments = trimmed.split(";");
  /** @type {string[]} */
  const keys = [];

  for (const seg of segments) {
    const segment = seg.trim();
    if (!segment) return null;
    const match = KEY_SEGMENT_RE.exec(segment);
    if (!match?.groups) return null;

    const rawKey = match.groups.rawKey ?? "";
    const rawAfter = match.groups.after ?? "";
    const cleanKey = rawKey.replace(/[.,;:]+$/, "");
    if (!cleanKey) return null;
    const keyTail = rawKey.slice(cleanKey.length);
    const afterText = `${keyTail}${rawAfter}`;

    if (/(?<![A-Za-z0-9_])-?@[A-Za-z0-9_]/.test(afterText)) {
      return null;
    }
    keys.push(cleanKey);
  }

  return keys.length > 0 ? keys : null;
}

/**
 * Extract deduplicated citation keys cited in a Markdown document in order of
 * first appearance, skipping code blocks, inline code, math, links, and images.
 * @param {string} markdown
 * @returns {string[]}
 */
export function extractCitedKeysFromMarkdown(markdown) {
  if (typeof markdown !== "string" || !markdown.includes("@")) return [];
  const normalized = markdown.replace(/\r\n?/g, "\n");
  /** @type {string[]} */
  const ordered = [];
  const seen = new Set();

  let i = 0;
  let atLineStart = true;
  /** @type {{ char: string, count: number } | null} */
  let fence = null;
  let inlineBackticks = 0;

  while (i < normalized.length) {
    if (atLineStart) {
      const rest = normalized.slice(i);
      const fenceMatch = /^ {0,3}(`{3,}|~{3,})([^\n]*)/.exec(rest);
      if (fenceMatch?.[1]) {
        const marker = fenceMatch[1];
        const char = marker[0] ?? "`";
        const count = marker.length;
        const tail = (fenceMatch[2] ?? "").trim();
        if (!fence) {
          if (!(char === "`" && tail.includes("`"))) {
            fence = { char, count };
          }
        } else if (fence.char === char && count >= fence.count && tail === "") {
          fence = null;
        }
        const nl = normalized.indexOf("\n", i);
        if (nl < 0) break;
        i = nl + 1;
        atLineStart = true;
        continue;
      }

      if (!fence && /^ {0,3}\[[^\]\n]+\]:/.test(rest)) {
        const nl = normalized.indexOf("\n", i);
        if (nl < 0) break;
        i = nl + 1;
        atLineStart = true;
        continue;
      }
    }

    const ch = normalized[i] ?? "";
    if (fence) {
      atLineStart = ch === "\n";
      i += 1;
      continue;
    }

    if (ch === "`") {
      let count = 0;
      while (normalized[i + count] === "`") count += 1;
      if (inlineBackticks === 0) inlineBackticks = count;
      else if (inlineBackticks === count) inlineBackticks = 0;
      i += count;
      atLineStart = false;
      continue;
    }

    if (inlineBackticks > 0) {
      if (ch === "\n" && normalized[i + 1] === "\n") {
        inlineBackticks = 0;
      }
      atLineStart = ch === "\n";
      i += 1;
      continue;
    }

    if (ch === "\\" && i + 1 < normalized.length) {
      if (normalized[i + 1] === "[") {
        const closeMath = normalized.indexOf("\\]", i + 2);
        if (closeMath >= 0) {
          atLineStart = false;
          i = closeMath + 2;
          continue;
        }
      }
      atLineStart = false;
      i += 2;
      continue;
    }

    if (ch === "$") {
      if (normalized[i + 1] === "$") {
        const closeDisplay = normalized.indexOf("$$", i + 2);
        if (closeDisplay >= 0) {
          const slice = normalized.slice(i, closeDisplay + 2);
          atLineStart = slice.endsWith("\n");
          i = closeDisplay + 2;
          continue;
        }
      } else {
        const nl = normalized.indexOf("\n", i + 1);
        const closeInline = normalized.indexOf("$", i + 1);
        if (closeInline > i + 1 && (nl < 0 || closeInline < nl)) {
          atLineStart = false;
          i = closeInline + 1;
          continue;
        }
      }
    }

    if (ch === "!" && normalized[i + 1] === "[") {
      atLineStart = false;
      i += 2;
      continue;
    }

    if (ch === "[") {
      let close = i + 1;
      let validEnd = -1;
      while (close < normalized.length) {
        const c = normalized[close];
        if (c === "\\") {
          close += 2;
          continue;
        }
        if (c === "\n" && normalized[close + 1] === "\n") break;
        if (c === "[") break;
        if (c === "]") {
          validEnd = close;
          break;
        }
        close += 1;
      }

      if (validEnd > i + 1) {
        const afterBracket = normalized[validEnd + 1];
        // `]:` only starts a link definition at line start (skipped above).
        const isMarkdownLink = afterBracket === "(" || afterBracket === "[";
        if (!isMarkdownLink) {
          const inner = normalized.slice(i + 1, validEnd);
          const keys = parseClusterKeys(inner);
          if (keys) {
            for (const key of keys) {
              if (!seen.has(key)) {
                seen.add(key);
                ordered.push(key);
              }
            }
            i = validEnd + 1;
            atLineStart = false;
            continue;
          }
        }
      }
    }

    atLineStart = ch === "\n";
    i += 1;
  }

  return ordered;
}

/**
 * Strip local-only, private, or bloated fields (e.g. `file`, `abstract`,
 * `annote`, `keywords`, `bdsk-*`) from a raw BibTeX entry while preserving all
 * bibliographic rendering fields verbatim.
 * @param {string} rawEntry
 * @param {Iterable<string>} [extraStripFields]
 * @returns {string}
 */
export function stripBibtexFields(rawEntry, extraStripFields) {
  const raw = String(rawEntry ?? "").trim();
  const headerMatch = /^(@[A-Za-z]+\s*([{(]))/.exec(raw);
  if (!headerMatch?.[1] || !headerMatch[2]) return raw;

  const header = headerMatch[1];
  const openChar = headerMatch[2];
  const closeChar = openChar === "{" ? "}" : ")";
  if (!raw.endsWith(closeChar)) return raw;

  const stripSet = extraStripFields
    ? new Set([
        ...DEFAULT_STRIPPED_BIB_FIELDS,
        ...[...extraStripFields].map((f) => String(f).toLowerCase()),
      ])
    : DEFAULT_STRIPPED_BIB_FIELDS;

  const inner = raw.slice(header.length, -1);

  // Locate first top-level comma separating citation key from field assignments.
  let commaPos = -1;
  let braceDepth = 0;
  let inTopQuote = false;
  for (let p = 0; p < inner.length; p += 1) {
    const ch = inner[p];
    if (ch === "\\" && p + 1 < inner.length) {
      p += 1;
      continue;
    }
    if (braceDepth === 0 && ch === '"') {
      inTopQuote = !inTopQuote;
      continue;
    }
    if (!inTopQuote) {
      if (ch === "{") braceDepth += 1;
      else if (ch === "}" && braceDepth > 0) braceDepth -= 1;
      else if (ch === "," && braceDepth === 0) {
        commaPos = p;
        break;
      }
    }
  }

  if (commaPos < 0) return raw;
  const keyPart = inner.slice(0, commaPos).trim();
  if (!keyPart) return raw;

  const fieldsBody = inner.slice(commaPos + 1);
  /** @type {string[]} */
  const segments = [];
  let segStart = 0;
  braceDepth = 0;
  inTopQuote = false;

  for (let p = 0; p < fieldsBody.length; p += 1) {
    const ch = fieldsBody[p];
    if (ch === "\\" && p + 1 < fieldsBody.length) {
      p += 1;
      continue;
    }
    if (braceDepth === 0 && ch === '"') {
      inTopQuote = !inTopQuote;
      continue;
    }
    if (!inTopQuote) {
      if (ch === "{") braceDepth += 1;
      else if (ch === "}" && braceDepth > 0) braceDepth -= 1;
      else if (ch === "," && braceDepth === 0) {
        segments.push(fieldsBody.slice(segStart, p));
        segStart = p + 1;
      }
    }
  }
  segments.push(fieldsBody.slice(segStart));

  /** @type {string[]} */
  const keptFields = [];
  for (const seg of segments) {
    const trimmed = seg.trim();
    if (!trimmed) continue;
    const fieldMatch = /^([A-Za-z0-9_:-]+)\s*=/.exec(trimmed);
    if (fieldMatch?.[1]) {
      const name = fieldMatch[1].toLowerCase();
      if (stripSet.has(name) || name.startsWith("bdsk-")) {
        continue;
      }
    }
    keptFields.push(trimmed);
  }

  if (keptFields.length === 0) {
    return `${header}${keyPart}\n${closeChar}`;
  }
  return `${header}${keyPart},\n  ${keptFields.join(",\n  ")}\n${closeChar}`;
}

/**
 * Tree-shake a BibTeX source pool down to only the entries cited in `markdown`,
 * stripping bloated/private fields and dropping unused `@string` macros.
 * @param {string} markdown
 * @param {string | null | undefined} [sourceBibtex]
 * @param {string | null | undefined} [fallbackBibtex]
 * @returns {string}
 */
export function pruneBibtexForMarkdown(markdown, sourceBibtex, fallbackBibtex) {
  const citedKeys = extractCitedKeysFromMarkdown(markdown ?? "");
  if (citedKeys.length === 0) return "";

  const primary = splitBibtexEntries(sourceBibtex ?? "");
  const fallback = fallbackBibtex
    ? splitBibtexEntries(fallbackBibtex)
    : { declarations: [], entries: [] };

  /** @type {Map<string, string>} */
  const byKey = new Map();
  for (const entry of primary.entries) {
    if (!byKey.has(entry.key)) byKey.set(entry.key, entry.raw);
  }
  for (const entry of fallback.entries) {
    if (!byKey.has(entry.key)) byKey.set(entry.key, entry.raw);
  }

  /** @type {string[]} */
  const keptEntries = [];
  for (const key of citedKeys) {
    const raw = byKey.get(key);
    if (raw) {
      keptEntries.push(stripBibtexFields(raw));
    }
  }

  if (keptEntries.length === 0) return "";

  const allDecls = [...primary.declarations, ...fallback.declarations];
  const seenDecl = new Set();
  const entriesBlob = keptEntries.join("\n\n");
  /** @type {string[]} */
  const keptDeclarations = [];

  for (const decl of allDecls) {
    if (seenDecl.has(decl)) continue;
    seenDecl.add(decl);
    if (/^@preamble\b/i.test(decl)) {
      keptDeclarations.push(decl);
      continue;
    }
    const strMatch = /^@string\s*[{(]\s*([A-Za-z0-9_:-]+)\s*=/i.exec(decl);
    if (!strMatch?.[1]) {
      keptDeclarations.push(decl);
      continue;
    }
    const macro = strMatch[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const tokenRe = new RegExp(
      `(?<![A-Za-z0-9_-])${macro}(?![A-Za-z0-9_-])`,
      "i",
    );
    if (tokenRe.test(entriesBlob)) {
      keptDeclarations.push(decl);
    }
  }

  return [...keptDeclarations, ...keptEntries].join("\n\n");
}

const CITATION_STYLES = /** @type {const} */ ([
  "apa",
  "ieee",
  "gb-t-7714",
  "chicago",
]);

/**
 * Normalize a citation style string, falling back to `"apa"`.
 * @param {unknown} value
 * @returns {"apa" | "ieee" | "gb-t-7714" | "chicago"}
 */
function normalizeCitationStyleValue(value) {
  if (typeof value === "string") {
    const trimmed = value.trim().toLowerCase();
    if (CITATION_STYLES.includes(/** @type {any} */ (trimmed))) {
      return /** @type {"apa" | "ieee" | "gb-t-7714" | "chicago"} */ (trimmed);
    }
  }
  return "apa";
}

/**
 * Strip an unquoted inline YAML `# comment`.
 * @param {string} raw
 * @returns {string}
 */
function stripInlineYamlComment(raw) {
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
    } else if (ch === "#" && (i === 0 || raw[i - 1] === " " || raw[i - 1] === "\t")) {
      return raw.slice(0, i).trimEnd();
    }
  }
  return raw.trimEnd();
}

/**
 * Parse a simple YAML scalar value from citation frontmatter.
 * Returns `undefined` when the raw expression is malformed (e.g. an unclosed quote).
 * @param {string} rawValue
 * @returns {string | null | undefined}
 */
function parseSimpleYamlScalar(rawValue) {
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
      const parsed = JSON.parse(cleaned);
      return typeof parsed === "string" ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  return cleaned;
}

/**
 * Parse an indented YAML block scalar (`|` / `|-` / `|+` / `>` / `>-` / `>+`).
 * @param {string[]} lines
 * @param {number} startIndex
 * @param {string} header
 * @returns {{ value: string, nextIndex: number }}
 */
function parseYamlBlockScalar(lines, startIndex, header) {
  const folded = header.startsWith(">");
  const chomp = header.includes("-")
    ? "strip"
    : header.includes("+")
      ? "keep"
      : "clip";
  const digitMatch = /\d+/.exec(header);
  let baseIndent = digitMatch ? Number.parseInt(digitMatch[0], 10) : -1;

  /** @type {string[]} */
  const rawLines = [];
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
      /** @type {string[]} */
      const chunks = [];
      /** @type {string[]} */
      let paragraph = [];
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
 * from the top of a Markdown `body`, without disturbing ordinary Markdown `---` rules
 * or non-citation YAML frontmatter blocks.
 * @param {string | null | undefined} rawBody
 * @returns {{
 *   body: string,
 *   bibliography: string | null,
 *   citationStyle: "apa" | "ieee" | "gb-t-7714" | "chicago" | null,
 *   frontmatter: string | null,
 * }}
 */
export function extractCitationFrontmatter(rawBody) {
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
  /** @type {string | null} */
  let bibliography = null;
  /** @type {"apa" | "ieee" | "gb-t-7714" | "chicago" | null} */
  let citationStyle = null;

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
        if (!CITATION_STYLES.includes(/** @type {any} */ (lower))) {
          return { body: raw, bibliography: null, citationStyle: null, frontmatter: null };
        }
        citationStyle = /** @type {"apa" | "ieee" | "gb-t-7714" | "chicago"} */ (lower);
      }
      sawKey = true;
      continue;
    }

    if (key === "bibliography") {
      let bibRaw = /** @type {string | null | undefined} */ (null);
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
 * Remove leading citation YAML frontmatter from a Markdown `body`.
 * @param {string | null | undefined} rawBody
 * @returns {string}
 */
export function stripCitationFrontmatter(rawBody) {
  return extractCitationFrontmatter(rawBody).body;
}

/**
 * Embed citation metadata (`citationStyle` / `bibliography`) as YAML frontmatter
 * at the top of a Markdown `body`, idempotently replacing any existing citation frontmatter.
 * When `bibliography` is empty and `citationStyle` is `"apa"`, returns the clean Markdown body
 * with no frontmatter header.
 * @param {string | null | undefined} rawBody
 * @param {{ bibliography?: string | null, citationStyle?: string | null }} [options]
 * @returns {string}
 */
export function embedCitationFrontmatter(rawBody, options = {}) {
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
  const style = normalizeCitationStyleValue(styleRaw);

  if (!hasBib && style === "apa") {
    return cleanBody;
  }

  /** @type {string[]} */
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
