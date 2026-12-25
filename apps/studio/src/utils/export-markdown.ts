import {
  extractCitationFrontmatter,
  stripCitationFrontmatter,
} from "@mxr612/blog-cli/bibtex";
import { stripMilkdownImageRatio } from "@mxr612/blog-cli/wechat-render";
import type { CitationStyle, PostStatus } from "../types/studio";
import { formatStudioCitations, referenceEntryHtmlToPlainText } from "./citations";
import { extractMarkdownCitationClusters } from "./markdown-source";

export interface ExportArticleInput {
  title: string;
  summary?: string;
  body: string;
  tags?: string[];
  status?: PostStatus;
  slug?: string;
  publishedAt?: string | null;
  updatedAt?: string | null;
  bibliography?: string | null;
  citationStyle?: CitationStyle | string | null;
  baseUrl?: string | null;
  localFilePath?: string | null;
  excludeFromRss?: boolean;
}

export type MarkdownExportMode = "clean" | "frontmatter";
export type MarkdownCitationMode = "expand" | "keep-pandoc";

export interface MarkdownExportOptions {
  mode: MarkdownExportMode;
  citationMode: MarkdownCitationMode;
  absolutizeUploads: boolean;
  includeTitle: boolean;
  includeSummary: boolean;
  referencesHeading?: string;
}

const INVALID_FILENAME_RE = /[<>:"/\\|?*\u0000-\u001f\u007f]/g;

/**
 * Derive a filesystem-safe export base filename without extension.
 */
export function sanitizeExportFilename(
  title?: string | null,
  slug?: string | null,
  fallback = "untitled",
): string {
  const clean = (raw: string | null | undefined) =>
    String(raw ?? "")
      .replace(INVALID_FILENAME_RE, " ")
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^[.\-\s]+|[.\-\s]+$/g, "")
      .slice(0, 80)
      .replace(/[.\-\s]+$/g, "");

  return clean(title) || clean(slug) || clean(fallback) || "untitled";
}

function mapOutsideCode(
  markdown: string,
  transformProse: (segment: string) => string,
): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  /** @type {string[]} */
  const out: string[] = [];
  let fence: { char: string; count: number } | null = null;

  for (const line of lines) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch?.[1]) {
      const marker = fenceMatch[1];
      const char = marker[0] ?? "`";
      const count = marker.length;
      const tail = (fenceMatch[2] ?? "").trim();
      if (!fence) {
        if (!(char === "`" && tail.includes("`"))) {
          fence = { char, count };
        }
        out.push(line);
        continue;
      }
      if (fence.char === char && count >= fence.count && tail === "") {
        fence = null;
      }
      out.push(line);
      continue;
    }
    if (fence) {
      out.push(line);
      continue;
    }

    // Split line by inline backtick code spans while preserving delimiters verbatim
    let cursor = 0;
    let lineOut = "";
    while (cursor < line.length) {
      const tickStart = line.indexOf("`", cursor);
      if (tickStart < 0) {
        lineOut += transformProse(line.slice(cursor));
        break;
      }
      if (tickStart > cursor) {
        lineOut += transformProse(line.slice(cursor, tickStart));
      }
      let tickLen = 1;
      while (line[tickStart + tickLen] === "`") tickLen += 1;
      const needle = "`".repeat(tickLen);
      const tickEnd = line.indexOf(needle, tickStart + tickLen);
      if (tickEnd < 0) {
        lineOut += line.slice(tickStart);
        break;
      }
      lineOut += line.slice(tickStart, tickEnd + tickLen);
      cursor = tickEnd + tickLen;
    }
    out.push(lineOut);
  }

  return out.join("\n");
}

/**
 * Rewrite root-relative `/uploads/...` Markdown image and link targets to absolute URLs,
 * leaving fenced code blocks and inline code spans untouched.
 */
export function absolutizeMarkdownUploads(
  markdown: string,
  baseUrl: string,
): string {
  const origin = baseUrl.trim().replace(/\/+$/, "");
  if (!origin || !/^https?:\/\//i.test(origin)) {
    return markdown;
  }
  return mapOutsideCode(markdown, (segment) =>
    segment.replace(
      /(!?\[(?:\\.|[^\]])*\]\(\s*<?)(\/uploads\/[^\s)>]+)/g,
      `$1${origin}$2`,
    ),
  );
}

/**
 * Expand Pandoc citation clusters (`[@key]`) into formatted citation text and
 * append a plain Markdown references section outside code blocks/spans.
 */
export function expandMarkdownCitations(
  body: string,
  bibliography: string,
  citationStyle?: string | null,
  referencesHeading?: string,
): string {
  const bib = bibliography.trim();
  if (!bib) return body;
  const clusterRaws = extractMarkdownCitationClusters(body);
  if (clusterRaws.length === 0) return body;

  const formatted = formatStudioCitations(clusterRaws, bib, citationStyle);
  const labelByRaw = new Map<string, string>();
  clusterRaws.forEach((raw, idx) => {
    const label = formatted.labels[idx];
    if (label) {
      labelByRaw.set(raw, label);
    }
  });
  if (labelByRaw.size === 0) return body;

  const replaced = mapOutsideCode(body, (segment) =>
    segment.replace(/\[([^\[\]\n]+)\](?!\()/g, (full, inner: string) => {
      const hit = labelByRaw.get(inner);
      return hit ?? full;
    }),
  );

  if (formatted.referenceHtmls.length === 0) {
    return replaced;
  }

  const heading =
    referencesHeading?.trim() ||
    (citationStyle === "gb-t-7714" || /[\u3400-\u9fff]/.test(body)
      ? "参考文献"
      : "References");

  const refLines = formatted.referenceHtmls
    .map((entry) => referenceEntryHtmlToPlainText(entry.html).trim())
    .filter(Boolean);

  if (refLines.length === 0) {
    return replaced;
  }

  const bodyTrimmed = replaced.replace(/\n+$/, "");
  return `${bodyTrimmed}\n\n## ${heading}\n\n${refLines.join("\n\n")}\n`;
}

const NAIVE_DATE_TIME_RE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?$/;
const CITATION_STYLES = ["apa", "ieee", "gb-t-7714", "chicago"] as const;

function normalizeCitationStyleLocal(
  value: unknown,
): (typeof CITATION_STYLES)[number] {
  if (typeof value === "string") {
    const trimmed = value.trim().toLowerCase();
    if ((CITATION_STYLES as readonly string[]).includes(trimmed)) {
      return trimmed as (typeof CITATION_STYLES)[number];
    }
  }
  return "apa";
}

function hasControlChar(str: string): boolean {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function formatYamlScalar(value: string | null | undefined): string {
  if (value === null || value === undefined) return "null";
  const str = String(value);
  if (str === "") return '""';
  const needsQuotes =
    /^\s|\s$/.test(str) ||
    hasControlChar(str) ||
    /^(?:true|false|null|~|yes|no|on|off)$/i.test(str) ||
    /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(str) ||
    /^[-?:,[\]{}#&*!|>'"%@`]/.test(str) ||
    str.includes(": ") ||
    str.includes(" #") ||
    str.endsWith(":");
  return needsQuotes ? JSON.stringify(str) : str;
}

function formatPostFrontmatterMarkdown(
  post: {
    slug?: string;
    title: string;
    summary: string;
    status: PostStatus;
    excludeFromRss?: boolean;
    tags: string[];
    publishedAt: string | null;
    updatedAt?: string;
    body: string;
    bibliography?: string;
    citationStyle?: string;
  },
  options: { inlineBibliography?: boolean } = {},
): string {
  const lines: string[] = ["---"];
  if (post.slug) lines.push(`slug: ${formatYamlScalar(post.slug)}`);
  lines.push(`title: ${formatYamlScalar(post.title)}`);
  lines.push(`summary: ${formatYamlScalar(post.summary)}`);
  lines.push(`status: ${formatYamlScalar(post.status)}`);
  if (post.excludeFromRss === true) {
    lines.push("excludeFromRss: true");
  }

  const tags = post.tags.map((t) => String(t).trim()).filter(Boolean);
  if (tags.length === 0) {
    lines.push("tags: []");
  } else {
    lines.push("tags:");
    for (const tag of tags) lines.push(`  - ${formatYamlScalar(tag)}`);
  }

  const publishedText = post.publishedAt ? String(post.publishedAt).trim() : "";
  const publishedValue = publishedText
    ? new Date(
        NAIVE_DATE_TIME_RE.test(publishedText)
          ? `${publishedText.replace(" ", "T")}Z`
          : publishedText,
      )
    : null;
  const publishedIso =
    publishedValue && !Number.isNaN(publishedValue.getTime())
      ? publishedValue.toISOString()
      : publishedText || null;
  lines.push(`publishedAt: ${formatYamlScalar(publishedIso)}`);

  const extracted = extractCitationFrontmatter(post.body ?? "");
  const bibSource =
    typeof post.bibliography === "string"
      ? post.bibliography
      : (extracted.bibliography ?? "");
  const rawBibliography = bibSource.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  const hasBib = rawBibliography.trim().length > 0;
  const rawStyle = post.citationStyle ?? extracted.citationStyle;
  if (rawStyle) {
    const normalizedStyle = normalizeCitationStyleLocal(rawStyle);
    if (normalizedStyle !== "apa" || hasBib) {
      lines.push(`citationStyle: ${formatYamlScalar(normalizedStyle)}`);
    }
  }
  if (options.inlineBibliography === true && hasBib) {
    lines.push("bibliography: |-");
    for (const line of rawBibliography.split("\n")) {
      lines.push(line === "" ? "" : `  ${line}`);
    }
  }

  if (post.updatedAt) {
    lines.push("# Read-only metadata (refreshed on pull/push)");
    lines.push(`updatedAt: ${formatYamlScalar(post.updatedAt)}`);
  }

  lines.push("---");
  const normalizedBody = extracted.body
    .replace(/\r\n/g, "\n")
    .replace(/\n+$/, "");
  return `${lines.join("\n")}\n\n${normalizedBody ? `${normalizedBody}\n` : ""}`;
}

/**
 * Build an exportable Markdown document in either clean-body or Blog Studio frontmatter mode.
 */
export function buildExportMarkdown(
  article: ExportArticleInput,
  options: MarkdownExportOptions,
): string {
  let body = stripCitationFrontmatter(String(article.body ?? "")).replace(
    /\r\n?/g,
    "\n",
  );

  if (options.absolutizeUploads && article.baseUrl) {
    body = absolutizeMarkdownUploads(body, article.baseUrl);
  }

  const bib = String(article.bibliography ?? "").trim();
  const expanded = options.citationMode === "expand" && Boolean(bib);
  if (expanded) {
    body = expandMarkdownCitations(
      body,
      bib,
      article.citationStyle,
      options.referencesHeading,
    );
  }

  if (options.mode === "frontmatter") {
    return formatPostFrontmatterMarkdown(
      {
        slug: article.slug || undefined,
        title: String(article.title ?? "").trim(),
        summary: String(article.summary ?? "").trim(),
        status: article.status ?? "draft",
        ...(article.excludeFromRss ? { excludeFromRss: true } : {}),
        tags: [...(article.tags ?? [])],
        publishedAt: article.publishedAt ?? null,
        updatedAt: article.updatedAt ?? undefined,
        body,
        bibliography:
          !expanded && options.citationMode === "keep-pandoc" && bib
            ? bib
            : undefined,
        citationStyle:
          !expanded && options.citationMode === "keep-pandoc" && bib
            ? (article.citationStyle ?? "apa")
            : undefined,
      },
      { inlineBibliography: !expanded && options.citationMode === "keep-pandoc" },
    );
  }

  const parts: string[] = [];
  const cleanTitle = String(article.title ?? "").trim();
  const cleanSummary = String(article.summary ?? "").trim();
  if (options.includeTitle && cleanTitle) {
    parts.push(`# ${cleanTitle}`);
  }
  if (options.includeSummary && cleanSummary) {
    parts.push(
      cleanSummary
        .split(/\r?\n/)
        .map((line) => (line.trim() ? `> ${line}` : ">"))
        .join("\n"),
    );
  }
  const trimmedBody = mapOutsideCode(body, (segment) =>
    segment.replace(
      /!\[((?:\\.|[^\]])*)\](\(\s*<?[^\s)>]+>?)/g,
      (_full, rawAlt: string, tail: string) =>
        `![${stripMilkdownImageRatio(rawAlt)}]${tail}`,
    ),
  ).replace(/^\n+|\n+$/g, "");
  if (trimmedBody) {
    parts.push(trimmedBody);
  }
  return `${parts.join("\n\n")}\n`;
}
