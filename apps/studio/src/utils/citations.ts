import { Cite } from "@citation-js/core";
import "@citation-js/plugin-bibtex";
import CSL from "citeproc";
import { t } from "../i18n";
import { CITATION_STYLES, type CitationStyle } from "../types/studio";
import cslData from "./csl-data.json";

export { CITATION_STYLES, type CitationStyle };

export const CITATION_STYLE_LABELS: Record<CitationStyle, string> = {
  apa: "APA 7th",
  ieee: "IEEE",
  "gb-t-7714": "GB/T 7714-2015",
  chicago: "Chicago 17th",
};

export interface ParsedCitationItem {
  key: string;
  suppressAuthor: boolean;
  prefix?: string;
  locator?: string;
  label?: string;
  suffix?: string;
}

export interface BibEntry {
  key: string;
  title: string;
  authors: string;
  authorShort: string;
  year: string;
  venue: string;
  doi: string;
  url: string;
  type: string;
  searchText: string;
  cslItem: Record<string, unknown>;
}

export interface ParsedBibResult {
  entries: BibEntry[];
  byKey: Map<string, BibEntry>;
  error: string | null;
}

export type ReferenceListLayout = "numeric" | "hanging" | "plain";

export interface StudioCitationFormatResult {
  labels: string[];
  labelHtmls: string[];
  tooltips: string[];
  resolved: boolean[];
  referenceHtmls: { key: string; html: string }[];
  referenceLayout: ReferenceListLayout;
  citedCounts: Map<string, number>;
  missingKeys: string[];
}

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

const LABEL_TO_ABBR: Record<string, string> = {
  page: "p.",
  chapter: "ch.",
  section: "sec.",
  figure: "fig.",
  equation: "eq.",
  volume: "vol.",
  issue: "no.",
  paragraph: "para.",
  line: "line",
  note: "note",
  part: "pt.",
  table: "tbl.",
};

const KEY_SEGMENT_RE =
  /^(?<prefix>[\s\S]*?)(?<![A-Za-z0-9_])(?<suppress>-?)@(?<rawKey>[A-Za-z0-9_][A-Za-z0-9_:.#$%&+?<>~/-]*)(?<after>[\s\S]*)$/;

export function normalizeCitationStyle(value: unknown): CitationStyle {
  if (typeof value === "string") {
    const trimmed = value.trim().toLowerCase();
    if ((CITATION_STYLES as readonly string[]).includes(trimmed)) {
      return trimmed as CitationStyle;
    }
  }
  return "apa";
}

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

    const prefix = rawPrefix.trimStart()
      ? `${rawPrefix.trim()} `
      : undefined;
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

export function serializeCitationCluster(items: ParsedCitationItem[]): string {
  return items
    .map((item) => {
      const prefix = item.prefix?.trim() ? `${item.prefix.trim()} ` : "";
      const marker = `${item.suppressAuthor ? "-" : ""}@${item.key}`;
      let locatorPart = "";
      if (item.locator?.trim()) {
        const trimmedLoc = item.locator.trim();
        const alreadyPrefixed = LOCATOR_ALIASES.some(([re]) =>
          re.test(trimmedLoc),
        );
        if (alreadyPrefixed) {
          locatorPart = `, ${trimmedLoc}`;
        } else {
          const abbr = LABEL_TO_ABBR[item.label ?? "page"] ?? "p.";
          locatorPart = `, ${abbr} ${trimmedLoc}`;
        }
      }
      const suffix = item.suffix ?? "";
      return `${prefix}${marker}${locatorPart}${suffix}`;
    })
    .join("; ");
}

export type InlineCitationCommitResult =
  | { action: "delete" }
  | { action: "update"; raw: string }
  | { action: "plain"; text: string };

export function resolveInlineCitationCommit(
  input: string,
): InlineCitationCommitResult {
  const normalized = input.replace(/\r?\n/g, " ").trim();
  const unwrapped = /^\[([^\[\]]*)\]$/.exec(normalized);
  const cleaned = (unwrapped ? (unwrapped[1] ?? "") : normalized).trim();
  if (!cleaned) {
    return { action: "delete" };
  }
  if (parseCitationCluster(cleaned)) {
    return { action: "update", raw: cleaned };
  }
  return { action: "plain", text: `[${cleaned}]` };
}

export interface InlineCitationAutocompleteMatch {
  startOffset: number;
  endOffset: number;
  query: string;
}

const INLINE_AT_TRIGGER_RE =
  /(?:^|[\s;,([{\u3000-\u303F\uFF00-\uFFEF\u4e00-\u9fff-])@([A-Za-z0-9_.:/\-\u4e00-\u9fff]*)$/;

export function matchInlineCitationAutocomplete(
  text: string,
  caretOffset: number,
): InlineCitationAutocompleteMatch | null {
  const clamped = Math.max(0, Math.min(caretOffset, text.length));
  const before = text.slice(0, clamped);
  const match = INLINE_AT_TRIGGER_RE.exec(before);
  if (!match) return null;
  const query = match[1] ?? "";
  return {
    startOffset: before.length - (1 + query.length),
    endOffset: before.length,
    query,
  };
}

export function applyInlineCitationAutocomplete(
  text: string,
  startOffset: number,
  endOffset: number,
  key: string,
): { nextText: string; nextCaret: number } {
  const safeStart = Math.max(0, Math.min(startOffset, text.length));
  const safeEnd = Math.max(safeStart, Math.min(endOffset, text.length));
  const inserted = `@${key}`;
  const nextText = `${text.slice(0, safeStart)}${inserted}${text.slice(safeEnd)}`;
  return {
    nextText,
    nextCaret: safeStart + inserted.length,
  };
}

function formatAuthorNames(rawAuthors: unknown): {
  authors: string;
  authorShort: string;
} {
  if (!Array.isArray(rawAuthors) || rawAuthors.length === 0) {
    return { authors: "", authorShort: "" };
  }
  const fullNames: string[] = [];
  const familyNames: string[] = [];
  for (const person of rawAuthors) {
    if (!person || typeof person !== "object") continue;
    const rec = person as Record<string, unknown>;
    if (typeof rec.literal === "string" && rec.literal.trim()) {
      const lit = rec.literal.trim();
      fullNames.push(lit);
      familyNames.push(lit);
      continue;
    }
    const family = typeof rec.family === "string" ? rec.family.trim() : "";
    const given = typeof rec.given === "string" ? rec.given.trim() : "";
    const display =
      family && given ? `${family}, ${given}` : family || given || "";
    if (display) fullNames.push(display);
    if (family || given) familyNames.push(family || given);
  }
  const authors = fullNames.join("; ");
  let authorShort = "";
  if (familyNames.length === 1) authorShort = familyNames[0]!;
  else if (familyNames.length === 2)
    authorShort = `${familyNames[0]} & ${familyNames[1]}`;
  else if (familyNames.length > 2) authorShort = `${familyNames[0]} et al.`;
  return { authors, authorShort };
}

function extractYear(item: Record<string, unknown>): string {
  const issued = item.issued;
  if (!issued || typeof issued !== "object") return "";
  const rec = issued as Record<string, unknown>;
  if (Array.isArray(rec["date-parts"]) && Array.isArray(rec["date-parts"][0])) {
    const year = rec["date-parts"][0][0];
    if (year !== undefined && year !== null) return String(year);
  }
  if (typeof rec.literal === "string" && rec.literal.trim()) {
    return rec.literal.trim();
  }
  if (typeof rec.raw === "string" && rec.raw.trim()) {
    return rec.raw.trim();
  }
  return "";
}

let cachedBibSource = "";
let cachedBibResult: ParsedBibResult = {
  entries: [],
  byKey: new Map(),
  error: null,
};

export function parseBibtexEntries(
  bibtex: string | null | undefined,
): ParsedBibResult {
  const normalized =
    typeof bibtex === "string" ? bibtex.replace(/\r\n?/g, "\n").trim() : "";
  if (!normalized) {
    return { entries: [], byKey: new Map(), error: null };
  }
  if (normalized === cachedBibSource) {
    return cachedBibResult;
  }

  const entries: BibEntry[] = [];
  const byKey = new Map<string, BibEntry>();

  try {
    const cite = new Cite(normalized);
    for (const rawItem of cite.data) {
      if (!rawItem || typeof rawItem !== "object") continue;
      const item = rawItem as Record<string, unknown>;
      const rawKey =
        typeof item.id === "string"
          ? item.id
          : typeof item["citation-key"] === "string"
            ? item["citation-key"]
            : "";
      const key = rawKey.trim();
      if (!key) continue;

      const title =
        typeof item.title === "string"
          ? item.title.replace(/\s+/g, " ").trim()
          : key;
      const { authors, authorShort } = formatAuthorNames(item.author);
      const year = extractYear(item);
      const venue =
        (typeof item["container-title"] === "string" &&
          item["container-title"].trim()) ||
        (typeof item.publisher === "string" && item.publisher.trim()) ||
        "";
      const doi = typeof item.DOI === "string" ? item.DOI.trim() : "";
      const url = typeof item.URL === "string" ? item.URL.trim() : "";
      const type = typeof item.type === "string" ? item.type : "article";
      const cslItem = { ...item, id: key };

      const entry: BibEntry = {
        key,
        title,
        authors,
        authorShort,
        year,
        venue,
        doi,
        url,
        type,
        searchText: [key, title, authors, year, venue, doi]
          .join("\n")
          .toLowerCase(),
        cslItem,
      };
      if (!byKey.has(key)) {
        entries.push(entry);
        byKey.set(key, entry);
      }
    }
    cachedBibSource = normalized;
    cachedBibResult = { entries, byKey, error: null };
    return cachedBibResult;
  } catch (err) {
    return {
      entries: [],
      byKey: new Map(),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function decodeCiteprocHtmlToText(html: string): string {
  const withoutTags = html.replace(/<[^>]+>/g, "");
  return withoutTags
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&nbsp;", " ")
    .trim();
}

const ALLOWED_PREVIEW_TAGS = new Set([
  "I",
  "EM",
  "B",
  "STRONG",
  "SUP",
  "SUB",
  "SPAN",
  "DIV",
  "A",
]);

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function autoLinkPreviewHtml(rawHtml: string): string {
  // Split into tags vs text runs so we never rewrite inside HTML attributes or existing <a> elements.
  const parts = rawHtml.split(/(<[^>]+>)/g);
  let anchorDepth = 0;
  return parts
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
}

function sanitizePreviewHtml(rawHtml: string): string {
  if (typeof document === "undefined") {
    return rawHtml.replace(/<script[\s\S]*?<\/script>/gi, "");
  }
  const tpl = document.createElement("template");
  tpl.innerHTML = rawHtml;
  const walk = (node: Node) => {
    const children = [...node.childNodes];
    for (const child of children) {
      if (child.nodeType === Node.TEXT_NODE) continue;
      if (child.nodeType !== Node.ELEMENT_NODE) {
        node.removeChild(child);
        continue;
      }
      const el = child as HTMLElement;
      walk(el);
      if (!ALLOWED_PREVIEW_TAGS.has(el.tagName)) {
        const frag = document.createDocumentFragment();
        while (el.firstChild) frag.appendChild(el.firstChild);
        node.replaceChild(frag, el);
        continue;
      }
      for (const attr of [...el.attributes]) {
        const name = attr.name.toLowerCase();
        if (el.tagName === "A") {
          if (name === "href") {
            const val = attr.value.trim();
            if (!/^https?:\/\//i.test(val) && !/^mailto:/i.test(val)) {
              el.removeAttribute(attr.name);
            }
          } else if (name !== "class") {
            el.removeAttribute(attr.name);
          }
        } else if (name !== "class") {
          el.removeAttribute(attr.name);
        }
      }
      if (el.tagName === "A" && el.hasAttribute("href")) {
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noopener noreferrer");
      }
    }
  };
  walk(tpl.content);
  return tpl.innerHTML.trim();
}

interface CachedStudioCslEngine {
  engine: InstanceType<typeof CSL.Engine>;
  setEntries: (entries: Map<string, BibEntry>) => void;
}

const EMPTY_BIB_ENTRIES = new Map<string, BibEntry>();
const studioCslEngineCache = new Map<CitationStyle, CachedStudioCslEngine>();

function getStudioCslEngine(style: CitationStyle): CachedStudioCslEngine {
  const cached = studioCslEngineCache.get(style);
  if (cached) return cached;

  const styleXml = cslData.styles[style] ?? cslData.styles.apa;
  const locales = cslData.locales as Record<string, string>;
  const cslLang = style === "gb-t-7714" ? "zh-CN" : "en-US";
  const forceLang = style === "gb-t-7714";
  let currentEntries = EMPTY_BIB_ENTRIES;

  const engine = new CSL.Engine(
    {
      retrieveLocale: (lang: string) =>
        locales[lang] ?? locales["en-US"] ?? "",
      retrieveItem: (id: string) => currentEntries.get(id)?.cslItem,
    },
    styleXml,
    cslLang,
    forceLang,
  );
  engine.setOutputFormat("html");

  const entry: CachedStudioCslEngine = {
    engine,
    setEntries: (entries) => {
      currentEntries = entries;
    },
  };
  studioCslEngineCache.set(style, entry);
  return entry;
}

export function formatStudioCitations(
  clusterRaws: string[],
  bibtex: string,
  styleInput: unknown,
): StudioCitationFormatResult {
  const { byKey } = parseBibtexEntries(bibtex);
  const style = normalizeCitationStyle(styleInput);
  const citedCounts = new Map<string, number>();
  const missingSet = new Set<string>();

  const parsedClusters = clusterRaws.map((raw) => parseCitationCluster(raw));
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
  const clusterToCpIdx = new Map<number, number>();

  parsedClusters.forEach((items, idx) => {
    if (!items) return;
    const knownItems: ParsedCitationItem[] = [];
    for (const item of items) {
      citedCounts.set(item.key, (citedCounts.get(item.key) ?? 0) + 1);
      if (byKey.has(item.key)) {
        knownItems.push(item);
      } else {
        missingSet.add(item.key);
      }
    }
    if (knownItems.length > 0) {
      clusterToCpIdx.set(idx, citeprocClusters.length);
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
    }
  });

  let rebuilt: Array<[string, number, string]> = [];
  let bibOut:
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
    let entry: CachedStudioCslEngine | null = null;
    try {
      entry = getStudioCslEngine(style);
      entry.setEntries(byKey);
      entry.engine.updateItems([]);
      rebuilt = entry.engine.rebuildProcessorState(
        citeprocClusters,
        "html",
        [],
      );
      bibOut = entry.engine.makeBibliography();
    } catch (err) {
      console.warn("[studio-citations] CSL render failed:", err);
      studioCslEngineCache.delete(style);
      rebuilt = [];
      bibOut = false;
    } finally {
      entry?.setEntries(EMPTY_BIB_ENTRIES);
    }
  }

  const labels: string[] = [];
  const labelHtmls: string[] = [];
  const tooltips: string[] = [];
  const resolved: boolean[] = [];

  clusterRaws.forEach((raw, idx) => {
    const items = parsedClusters[idx];
    const cpIdx = clusterToCpIdx.get(idx);
    if (!items || cpIdx === undefined) {
      const fallback = `[${raw}]`;
      labels.push(fallback);
      labelHtmls.push(escapeHtml(fallback));
      tooltips.push(
        items
          ? t("editor.missingBibKeys", {
              keys: items.map((i) => `@${i.key}`).join(", "),
            })
          : fallback,
      );
      resolved.push(false);
      return;
    }

    const allKnown = items.every((item) => byKey.has(item.key));
    const missingInCluster = items
      .filter((item) => !byKey.has(item.key))
      .map((item) => `@${item.key}`);
    const cpHtml = rebuilt[cpIdx]?.[2];
    const fallback = `[${raw}]`;
    const textLabel = cpHtml ? decodeCiteprocHtmlToText(cpHtml) : fallback;
    const sanitizedHtml = cpHtml ? sanitizePreviewHtml(cpHtml) : "";
    const resolvedText = textLabel || fallback;
    const resolvedHtml = sanitizedHtml || escapeHtml(fallback);

    if (allKnown) {
      labels.push(resolvedText);
      labelHtmls.push(resolvedHtml);
    } else {
      const missingSuffix = ` (!${missingInCluster.join(",")})`;
      labels.push(`${resolvedText}${missingSuffix}`);
      labelHtmls.push(`${resolvedHtml}${escapeHtml(missingSuffix)}`);
    }

    const tipParts = items.map((item) => {
      const entry = byKey.get(item.key);
      if (!entry) return t("editor.missingBibEntry", { key: item.key });
      const meta = [entry.authorShort, entry.year].filter(Boolean).join(" ");
      return meta ? `${meta} — ${entry.title}` : `${entry.key} — ${entry.title}`;
    });
    tooltips.push(tipParts.join("\n"));
    resolved.push(allKnown);
  });

  const referenceHtmls: { key: string; html: string }[] = [];
  let referenceLayout: ReferenceListLayout = "plain";
  if (bibOut && bibOut[1].length > 0) {
    const [meta, entries] = bibOut;
    const isNumeric = Boolean(meta["second-field-align"]);
    const isHanging = Boolean(meta.hangingindent) && !isNumeric;
    referenceLayout = isNumeric ? "numeric" : isHanging ? "hanging" : "plain";
    const entryIds = meta.entry_ids ?? [];
    entries.forEach((html, idx) => {
      const key = String(entryIds[idx]?.[0] ?? `entry-${idx}`);
      referenceHtmls.push({
        key,
        html: sanitizePreviewHtml(autoLinkPreviewHtml(html)),
      });
    });
  }

  return {
    labels,
    labelHtmls,
    tooltips,
    resolved,
    referenceHtmls,
    referenceLayout,
    citedCounts,
    missingKeys: [...missingSet],
  };
}

/**
 * Flatten a citeproc bibliography entry HTML snippet into inline-friendly HTML
 * suitable for external rich-text clipboards (unwraps `div.csl-entry`, keeps
 * `div.csl-left-margin` + `div.csl-right-inline` on the same line with a
 * space, and removes internal `class` attributes).
 */
export function flattenReferenceEntryHtml(entryHtml: string): string {
  let html = String(entryHtml ?? "").trim();
  if (!html) return "";

  html = html.replace(
    /^<div\b[^>]*class=["'][^"']*\bcsl-entry\b[^"']*["'][^>]*>\s*([\s\S]*?)\s*<\/div>$/i,
    "$1",
  );

  html = html.replace(
    /<div\b[^>]*class=["'][^"']*\bcsl-left-margin\b[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*<div\b[^>]*class=["'][^"']*\bcsl-right-inline\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi,
    (_m, rawLeft: string, rawRight: string) => {
      const left = rawLeft.trim();
      const right = rawRight.trim();
      if (!left) return right ? `<span>${right}</span>` : "";
      if (!right) return `<span>${left}</span>`;
      const needsSpace =
        !/(?:\s|&nbsp;)$/i.test(rawLeft) && !/^(?:\s|&nbsp;)/i.test(rawRight);
      return `<span>${left}</span>${needsSpace ? " " : ""}<span>${right}</span>`;
    },
  );

  html = html.replace(/<\/?div\b[^>]*>/gi, " ");
  html = html.replace(
    /<([a-zA-Z0-9]+)(\s+[^>]*?)>/g,
    (_m, tag: string, attrs: string) => {
      const cleanedAttrs = attrs.replace(
        /\s+class=(?:"[^"]*"|'[^']*')/gi,
        "",
      );
      return `<${tag}${cleanedAttrs}>`;
    },
  );

  return html.replace(/\s*\r?\n\s*/g, " ").trim();
}

/**
 * Convert a citeproc bibliography entry HTML snippet into readable plain text,
 * preserving spacing between numeric labels (e.g. `[1]`) and entry text.
 */
export function referenceEntryHtmlToPlainText(entryHtml: string): string {
  const flattened = flattenReferenceEntryHtml(entryHtml);
  return decodeCiteprocHtmlToText(flattened).replace(/\s+/g, " ").trim();
}
