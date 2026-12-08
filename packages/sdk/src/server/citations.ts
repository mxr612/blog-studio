import { createHash } from "node:crypto";
import { Cite } from "@citation-js/core";
import "@citation-js/plugin-bibtex";
import CSL from "citeproc";
import sanitizeHtml from "sanitize-html";
import {
  CITATION_STYLES,
  extractCitationFrontmatter,
  normalizeCitationStyle,
  type CitationStyle,
} from "../protocol/index.js";
import cslData from "./csl-data.json";

export {
  CITATION_STYLES,
  extractCitationFrontmatter,
  normalizeCitationStyle,
  type CitationStyle,
};

export interface ParsedCitationItem {
  key: string;
  suppressAuthor: boolean;
  prefix?: string;
  locator?: string;
  label?: string;
  suffix?: string;
}

export interface ParsedBibItem {
  id: string;
  csl: Record<string, unknown>;
}

const MAX_BIB_CACHE_ENTRIES = 64;
const bibCache = new Map<string, Map<string, Record<string, unknown>>>();

const LOCATOR_ALIASES: ReadonlyArray<[RegExp, string]> = [
  [/^(?:pp?\.?|pages?)\s+(.+)$/i, "page"],
  [/^(?:chap(?:ter)?s?\.?|ch\.?)\s+(.+)$/i, "chapter"],
  [/^(?:sect?(?:ion)?s?\.?|§)\s*(.+)$/i, "section"],
  [/^(?:fig(?:ure)?s?\.?)\s+(.+)$/i, "figure"],
  [/^(?:eq(?:uation)?s?\.?)\s+(.+)$/i, "equation"],
  [/^(?:vol(?:ume)?s?\.?)\s+(.+)$/i, "volume"],
  [/^(?:no\.?|issue)\s+(.+)$/i, "issue"],
  [/^(?:para(?:graph)?s?\.?|¶)\s*(.+)$/i, "paragraph"],
  [/^(?:lines?|ll?\.?)\s+(.+)$/i, "line"],
  [/^(?:notes?|n\.?)\s+(.+)$/i, "note"],
  [/^(?:part|pt\.?)\s+(.+)$/i, "part"],
  [/^(?:table|tbl\.?)\s+(.+)$/i, "table"],
];

const KEY_SEGMENT_RE =
  /^(?<prefix>[\s\S]*?)(?<![A-Za-z0-9_])(?<suppress>-?)@(?<rawKey>[A-Za-z0-9_][A-Za-z0-9_:.#$%&+?<>~/-]*)(?<after>[\s\S]*)$/;

function splitLocatorAndSuffix(afterText: string): {
  locator?: string;
  label?: string;
  suffix?: string;
} {
  const trimmed = afterText.trim();
  if (!trimmed) return {};
  const withoutLeadingComma = trimmed.replace(/^,\s*/, "");
  if (!withoutLeadingComma) return {};

  const commaIdx = withoutLeadingComma.indexOf(",");
  const candidate =
    commaIdx >= 0
      ? withoutLeadingComma.slice(0, commaIdx).trim()
      : withoutLeadingComma;
  const trailing =
    commaIdx >= 0 ? withoutLeadingComma.slice(commaIdx).trim() : "";

  for (const [pattern, label] of LOCATOR_ALIASES) {
    const m = pattern.exec(candidate);
    if (m?.[1]?.trim()) {
      return {
        locator: m[1].trim(),
        label,
        ...(trailing ? { suffix: trailing } : {}),
      };
    }
  }

  if (/^,\s*\d/.test(trimmed) && /^\d[\d\s–—-]*$/.test(candidate)) {
    return {
      locator: candidate,
      label: "page",
      ...(trailing ? { suffix: trailing } : {}),
    };
  }

  return {
    suffix: afterText.startsWith(",") ? afterText.trimEnd() : ` ${trimmed}`,
  };
}

export function parseCitationCluster(raw: string): ParsedCitationItem[] | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("^") || !trimmed.includes("@")) {
    return null;
  }

  const segments = trimmed.split(";");
  const items: ParsedCitationItem[] = [];

  for (const seg of segments) {
    const segment = seg.trim();
    if (!segment) return null;
    const match = KEY_SEGMENT_RE.exec(segment);
    if (!match?.groups) return null;

    const rawPrefix = match.groups.prefix ?? "";
    const suppressAuthor = match.groups.suppress === "-";
    const rawKey = match.groups.rawKey ?? "";
    const rawAfter = match.groups.after ?? "";

    const cleanKey = rawKey.replace(/[.,;:]+$/, "");
    if (!cleanKey) return null;
    const keyTail = rawKey.slice(cleanKey.length);
    const afterText = `${keyTail}${rawAfter}`;

    if (/(?<![A-Za-z0-9_])-?@[A-Za-z0-9_]/.test(afterText)) {
      return null;
    }

    const prefix = rawPrefix.trimStart() ? `${rawPrefix.trim()} ` : undefined;
    const { locator, label, suffix } = splitLocatorAndSuffix(afterText);

    items.push({
      key: cleanKey,
      suppressAuthor,
      ...(prefix ? { prefix } : {}),
      ...(locator ? { locator, label } : {}),
      ...(suffix ? { suffix } : {}),
    });
  }

  return items.length > 0 ? items : null;
}

export function parseBibtexMap(
  bibtex: string,
): Map<string, Record<string, unknown>> {
  const normalized = bibtex.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return new Map();

  const digest = createHash("sha256").update(normalized).digest("hex");
  const cached = bibCache.get(digest);
  if (cached) {
    bibCache.delete(digest);
    bibCache.set(digest, cached);
    return cached;
  }

  const map = new Map<string, Record<string, unknown>>();
  try {
    const cite = new Cite(normalized);
    for (const item of cite.data) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      const rawId =
        typeof record.id === "string"
          ? record.id
          : typeof record["citation-key"] === "string"
            ? record["citation-key"]
            : "";
      const id = rawId.trim();
      if (!id) continue;
      map.set(id, { ...record, id });
    }
  } catch {
    return new Map();
  }

  if (bibCache.size >= MAX_BIB_CACHE_ENTRIES) {
    const oldestKey = bibCache.keys().next().value;
    if (oldestKey !== undefined) bibCache.delete(oldestKey);
  }
  bibCache.set(digest, map);
  return map;
}

export function parseBibtex(bibtex: string): ParsedBibItem[] {
  return [...parseBibtexMap(bibtex).entries()].map(([id, csl]) => ({
    id,
    csl,
  }));
}

export function refDomId(key: string): string {
  if (/^[A-Za-z0-9_-]+$/.test(key)) {
    return `ref-${key}`;
  }
  const slug =
    key
      .replace(/[^A-Za-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "item";
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 8);
  return `ref-${slug}-${hash}`;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const citeprocHtmlFilter: Parameters<typeof sanitizeHtml>[1] = {
  allowedTags: ["i", "em", "b", "strong", "sup", "sub", "span", "div", "a"],
  allowedAttributes: {
    span: ["class"],
    div: ["class"],
    a: ["href", "target", "rel", "class"],
  },
  allowedSchemes: ["http", "https", "mailto"],
  allowProtocolRelative: false,
};

function sanitizeCiteprocHtml(html: string): string {
  return sanitizeHtml(html, citeprocHtmlFilter).trim();
}

function autoLinkBibliographyHtml(html: string): string {
  const parts = html.split(/(<[^>]+>)/g);
  let anchorDepth = 0;
  const linked = parts
    .map((part) => {
      if (part.startsWith("<") && part.endsWith(">")) {
        if (/^<a\b/i.test(part) && !/\/>$/.test(part)) anchorDepth += 1;
        else if (/^<\/a>/i.test(part))
          anchorDepth = Math.max(0, anchorDepth - 1);
        return part;
      }
      if (anchorDepth > 0 || !part) return part;

      return part.replace(
        /\b(https?:\/\/[^\s<>"']+|doi:\s*10\.\d{4,9}\/[^\s<>"']+)/gi,
        (match) => {
          const isDoi = /^doi:/i.test(match);
          let rawTarget = isDoi ? match.replace(/^doi:\s*/i, "") : match;
          let trailing = "";
          while (/[.,;:)]$/.test(rawTarget)) {
            if (
              rawTarget.endsWith(")") &&
              (rawTarget.match(/\(/g)?.length ?? 0) >=
                (rawTarget.match(/\)/g)?.length ?? 0)
            ) {
              break;
            }
            trailing = rawTarget.slice(-1) + trailing;
            rawTarget = rawTarget.slice(0, -1);
          }
          if (!rawTarget) return match;
          const href = isDoi ? `https://doi.org/${rawTarget}` : rawTarget;
          try {
            const parsed = new URL(href);
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
              return match;
            }
          } catch {
            return match;
          }
          const display = isDoi
            ? match.slice(0, match.length - trailing.length)
            : rawTarget;
          return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${display}</a>${trailing}`;
        },
      );
    })
    .join("");
  return sanitizeCiteprocHtml(linked);
}

interface TokenizedCluster {
  raw: string;
  items: ParsedCitationItem[];
}

function tokenizeMarkdownCitations(markdown: string) {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  let salt = "";
  do salt = Math.random().toString(36).slice(2, 10);
  while (normalized.includes(salt));
  const tokenFor = (index: number) => `CITE-${salt}-${index}-END`;

  const clusters: TokenizedCluster[] = [];
  let out = "";
  let i = 0;
  let atLineStart = true;
  let fence: { char: string; count: number } | null = null;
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
        if (nl < 0) {
          out += normalized.slice(i);
          break;
        }
        out += normalized.slice(i, nl + 1);
        i = nl + 1;
        atLineStart = true;
        continue;
      }

      if (!fence && /^ {0,3}\[[^\]\n]+\]:/.test(rest)) {
        const nl = normalized.indexOf("\n", i);
        if (nl < 0) {
          out += normalized.slice(i);
          break;
        }
        out += normalized.slice(i, nl + 1);
        i = nl + 1;
        atLineStart = true;
        continue;
      }
    }

    const ch = normalized[i] ?? "";
    if (fence) {
      out += ch;
      atLineStart = ch === "\n";
      i += 1;
      continue;
    }

    if (ch === "`") {
      let count = 0;
      while (normalized[i + count] === "`") count += 1;
      if (inlineBackticks === 0) inlineBackticks = count;
      else if (inlineBackticks === count) inlineBackticks = 0;
      out += normalized.slice(i, i + count);
      i += count;
      atLineStart = false;
      continue;
    }

    if (inlineBackticks > 0) {
      if (ch === "\n" && normalized[i + 1] === "\n") {
        inlineBackticks = 0;
      }
      out += ch;
      atLineStart = ch === "\n";
      i += 1;
      continue;
    }

    if (ch === "\\" && i + 1 < normalized.length) {
      if (normalized[i + 1] === "[") {
        const closeMath = normalized.indexOf("\\]", i + 2);
        if (closeMath >= 0) {
          out += normalized.slice(i, closeMath + 2);
          atLineStart = false;
          i = closeMath + 2;
          continue;
        }
      }
      out += normalized.slice(i, i + 2);
      atLineStart = false;
      i += 2;
      continue;
    }

    if (ch === "$") {
      if (normalized[i + 1] === "$") {
        const closeDisplay = normalized.indexOf("$$", i + 2);
        if (closeDisplay >= 0) {
          const slice = normalized.slice(i, closeDisplay + 2);
          out += slice;
          atLineStart = slice.endsWith("\n");
          i = closeDisplay + 2;
          continue;
        }
      } else {
        const nl = normalized.indexOf("\n", i + 1);
        const closeInline = normalized.indexOf("$", i + 1);
        if (closeInline > i + 1 && (nl < 0 || closeInline < nl)) {
          out += normalized.slice(i, closeInline + 1);
          atLineStart = false;
          i = closeInline + 1;
          continue;
        }
      }
    }

    if (ch === "!" && normalized[i + 1] === "[") {
      out += "![";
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
        const isMarkdownLink = afterBracket === "(" || afterBracket === "[";
        if (!isMarkdownLink) {
          const inner = normalized.slice(i + 1, validEnd);
          const parsed = parseCitationCluster(inner);
          if (parsed) {
            const idx = clusters.length;
            clusters.push({ raw: inner, items: parsed });
            out += tokenFor(idx);
            i = validEnd + 1;
            atLineStart = false;
            continue;
          }
        }
      }
    }

    out += ch;
    atLineStart = ch === "\n";
    i += 1;
  }

  return { markdown: out, clusters, tokenFor };
}

export interface RenderCitationsOptions {
  renderMarkdown: (markdown: string) => string;
  bibliography?: string | null;
  citationStyle?: string | null;
  locale?: "en" | "zh";
}

function buildBacklinksHtml(citeIds: string[], locale: "en" | "zh"): string {
  if (citeIds.length === 0) return "";
  const titleBase = locale === "zh" ? "回到正文引用位置" : "Back to citation";
  if (citeIds.length === 1) {
    const id = citeIds[0]!;
    return `<span class="reference-backlinks"><a class="reference-backlink" href="#${id}" aria-label="${titleBase}" title="${titleBase}">↩</a></span>`;
  }
  const links = citeIds
    .map(
      (id, idx) =>
        `<a class="reference-backlink" href="#${id}" aria-label="${titleBase} ${idx + 1}" title="${titleBase} ${idx + 1}">↩<sup>${idx + 1}</sup></a>`,
    )
    .join(" ");
  return `<span class="reference-backlinks">${links}</span>`;
}

interface CachedCslEngine {
  engine: InstanceType<typeof CSL.Engine>;
  setItems: (items: Map<string, Record<string, unknown>>) => void;
}

const EMPTY_CSL_ITEMS = new Map<string, Record<string, unknown>>();
const cslEngineCache = new Map<CitationStyle, CachedCslEngine>();

function getCslEngine(style: CitationStyle): CachedCslEngine {
  const cached = cslEngineCache.get(style);
  if (cached) return cached;

  const styleXml = cslData.styles[style] ?? cslData.styles.apa;
  const locales = cslData.locales as Record<string, string>;
  const cslLang = style === "gb-t-7714" ? "zh-CN" : "en-US";
  const forceLang = style === "gb-t-7714";
  let currentItems = EMPTY_CSL_ITEMS;

  const engine = new CSL.Engine(
    {
      retrieveLocale: (lang: string) => locales[lang] ?? locales["en-US"] ?? "",
      retrieveItem: (id: string) => currentItems.get(id),
    },
    styleXml,
    cslLang,
    forceLang,
  );
  engine.setOutputFormat("html");

  const entry: CachedCslEngine = {
    engine,
    setItems: (items) => {
      currentItems = items;
    },
  };
  cslEngineCache.set(style, entry);
  return entry;
}

export function renderMarkdownWithCitations(
  markdown: string,
  options: RenderCitationsOptions,
): string {
  if (!options || typeof options.renderMarkdown !== "function") {
    throw new TypeError("options.renderMarkdown function is required");
  }

  const extracted = extractCitationFrontmatter(markdown);
  const bodyMarkdown = extracted.body;
  const bibText =
    options.bibliography !== undefined && options.bibliography !== null
      ? options.bibliography
      : (extracted.bibliography ?? "");
  if (!bibText.trim()) {
    return options.renderMarkdown(bodyMarkdown);
  }

  const bibMap = parseBibtexMap(bibText);
  const tokenized = tokenizeMarkdownCitations(bodyMarkdown);
  if (tokenized.clusters.length === 0) {
    return options.renderMarkdown(bodyMarkdown);
  }

  const style = normalizeCitationStyle(
    options.citationStyle ?? extracted.citationStyle,
  );
  const locale = options.locale === "zh" ? "zh" : "en";

  const citeprocClusters: Array<{
    citationItems: Array<{
      id: string;
      locator?: string;
      label?: string;
      prefix?: string;
      suffix?: string;
      "suppress-author"?: boolean;
    }>;
    properties: { noteIndex: number };
  }> = [];
  const clusterIndexToCiteprocIndex = new Map<number, number>();
  const backlinksByKey = new Map<string, string[]>();

  tokenized.clusters.forEach((cluster, idx) => {
    const knownItems = cluster.items.filter((item) => bibMap.has(item.key));
    if (knownItems.length === 0) return;

    const citeDomId = `cite-${idx + 1}`;
    for (const item of knownItems) {
      const existing = backlinksByKey.get(item.key) ?? [];
      existing.push(citeDomId);
      backlinksByKey.set(item.key, existing);
    }

    clusterIndexToCiteprocIndex.set(idx, citeprocClusters.length);
    citeprocClusters.push({
      citationItems: knownItems.map((item) => ({
        id: item.key,
        ...(item.locator ? { locator: item.locator, label: item.label } : {}),
        ...(item.prefix ? { prefix: item.prefix } : {}),
        ...(item.suffix ? { suffix: item.suffix } : {}),
        ...(item.suppressAuthor ? { "suppress-author": true } : {}),
      })),
      properties: { noteIndex: 0 },
    });
  });

  let rebuilt: Array<[string, number, string]> = [];
  let bibliographyOutput:
    | [
        {
          hangingindent?: boolean;
          "second-field-align"?: string | boolean;
          entry_ids?: string[][];
        },
        string[],
      ]
    | false = false;

  if (citeprocClusters.length > 0) {
    const entry = getCslEngine(style);
    entry.setItems(bibMap);
    try {
      entry.engine.updateItems([]);
      rebuilt = entry.engine.rebuildProcessorState(
        citeprocClusters,
        "html",
        [],
      );
      bibliographyOutput = entry.engine.makeBibliography();
    } catch (error) {
      cslEngineCache.delete(style);
      throw error;
    } finally {
      entry.setItems(EMPTY_CSL_ITEMS);
    }
  }

  let html = options.renderMarkdown(tokenized.markdown);

  tokenized.clusters.forEach((cluster, idx) => {
    const token = tokenized.tokenFor(idx);
    const cpIdx = clusterIndexToCiteprocIndex.get(idx);
    const knownKeys = cluster.items
      .map((item) => item.key)
      .filter((key) => bibMap.has(key));

    let replacement: string;
    if (cpIdx === undefined || knownKeys.length === 0) {
      const allKeys = cluster.items.map((item) => item.key).join(",");
      replacement = `<span class="citation citation-missing" data-cite-keys="${escapeHtml(allKeys)}">[${escapeHtml(cluster.raw)}]</span>`;
    } else {
      const rawInline = rebuilt[cpIdx]?.[2] ?? `[${escapeHtml(cluster.raw)}]`;
      const sanitizedInline = sanitizeCiteprocHtml(rawInline);
      const firstKey = knownKeys[0]!;
      const joinedKeys = knownKeys.join(",");
      replacement = `<span class="citation" id="cite-${idx + 1}" data-cite-keys="${escapeHtml(joinedKeys)}"><a class="citation-link" href="#${refDomId(firstKey)}" data-cite-key="${escapeHtml(joinedKeys)}">${sanitizedInline}</a></span>`;
    }
    html = html.replaceAll(token, replacement);
  });

  if (bibliographyOutput && bibliographyOutput[1].length > 0) {
    const [meta, entries] = bibliographyOutput;
    const isNumeric = Boolean(meta["second-field-align"]);
    const isHanging = Boolean(meta.hangingindent) && !isNumeric;
    const listClass = isNumeric
      ? "references-list references-numeric"
      : isHanging
        ? "references-list references-hanging"
        : "references-list";
    const headingText = locale === "zh" ? "参考文献" : "References";
    const entryIds = meta.entry_ids ?? [];

    const itemsHtml = entries
      .map((entryHtml, idx) => {
        const key = String(entryIds[idx]?.[0] ?? `entry-${idx}`);
        const domId = refDomId(key);
        const linked = autoLinkBibliographyHtml(entryHtml);
        const backlinks = buildBacklinksHtml(
          backlinksByKey.get(key) ?? [],
          locale,
        );
        return `<li id="${domId}" class="reference-item" data-cite-key="${escapeHtml(key)}"><div class="reference-body">${linked}</div>${backlinks}</li>`;
      })
      .join("");

    html += `<section class="references" aria-label="${headingText}"><h2 class="references-heading">${headingText}</h2><ol class="${listClass}">${itemsHtml}</ol></section>`;
  }

  return html;
}
