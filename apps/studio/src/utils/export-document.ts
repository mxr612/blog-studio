import katex from "katex";
import {
  extractWechatRenderAssets,
  renderWechatArticleHtml,
  stripLeadingFrontmatter,
  WECHAT_THEME_STYLES,
  type WechatThemeTokens,
} from "@mxr612/blog-cli/wechat-render";
import type { WechatThemeId } from "../types/studio";
import { flattenReferenceEntryHtml, formatStudioCitations } from "./citations";
import { isLocalRelativeImageUrl } from "./clipboard-serializer";
import { inlineLocalImageToDataUrl } from "./clipboard-visuals";
import type { ExportArticleInput } from "./export-markdown";
import { getInlinedKatexCss } from "./katex-inline-css";
import { extractMarkdownCitationClusters } from "./markdown-source";
import { renderMermaidSvg } from "./mermaid";

export type ExportFormat =
  | "long-image"
  | "cards"
  | "pdf"
  | "html"
  | "markdown"
  | "docx";

export type LongImageWidthPreset = 420 | 560 | 720;
export type CardAspectPreset = "3:4" | "4:5" | "1:1";
export type PdfPageSize = "A4" | "Letter";
export type PdfMarginPreset = "compact" | "normal" | "wide";

export interface ExportDocumentOptions {
  target: "html" | "pdf" | "long-image";
  theme?: WechatThemeId;
  width?: LongImageWidthPreset;
  cardFrame?: boolean;
  pageSize?: PdfPageSize;
  marginPreset?: PdfMarginPreset;
  showPageNumbers?: boolean;
  previewMode?: boolean;
  includeTitle?: boolean;
  includeMeta?: boolean;
  includeSummary?: boolean;
  footerText?: string;
}

export interface RenderedExportArticle {
  bodyHtml: string;
  hasMath: boolean;
  hasMermaid: boolean;
  themeTokens: WechatThemeTokens;
  plainText: string;
  referencesHeading: string;
}

export function escapeHtmlText(value: string): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function decodeSegmentSafe(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function toStudioAssetUrl(rawPath: string): string | null {
  const trimmed = rawPath.trim();
  if (trimmed.startsWith("studio-asset://")) return trimmed;
  if (!isLocalRelativeImageUrl(trimmed)) return null;
  const cleanRel = trimmed.split(/[?#]/)[0] ?? trimmed;
  const normalized = cleanRel.replace(/^(?:\.\/)+/, "");
  const encodedPath = normalized
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(decodeSegmentSafe(segment)))
    .join("/");
  return encodedPath ? `studio-asset://local/${encodedPath}` : null;
}

export function resolveThemeTokens(theme?: WechatThemeId): WechatThemeTokens {
  return WECHAT_THEME_STYLES[theme ?? "classic"] ?? WECHAT_THEME_STYLES.classic;
}

export async function resolveExportImageUrl(
  rawSrc: string,
  options: {
    baseUrl?: string | null;
    localFilePath?: string | null;
    inlineImages?: boolean;
  },
): Promise<string> {
  const trimmed = rawSrc.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("data:image/")) return trimmed;

  const baseUrl = options.baseUrl?.trim().replace(/\/+$/, "") || "";
  const fetchViaMain =
    typeof window !== "undefined" &&
    typeof window.studio?.exportFetchImageDataUrl === "function"
      ? window.studio.exportFetchImageDataUrl
      : null;

  if (trimmed.startsWith("/uploads/")) {
    const absUrl = baseUrl ? `${baseUrl}${trimmed}` : trimmed;
    if (options.inlineImages && absUrl.startsWith("http") && fetchViaMain) {
      try {
        const res = await fetchViaMain({
          url: absUrl,
          localFilePath: options.localFilePath ?? null,
        });
        if (res.ok && res.dataUrl) return res.dataUrl;
      } catch {
        // Fallback to absolute URL
      }
    }
    return absUrl;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    if (options.inlineImages && fetchViaMain) {
      try {
        const res = await fetchViaMain({
          url: trimmed,
          localFilePath: options.localFilePath ?? null,
        });
        if (res.ok && res.dataUrl) return res.dataUrl;
      } catch {
        // Fallback to remote URL
      }
    }
    return trimmed;
  }

  if (trimmed.startsWith("studio-asset://") || isLocalRelativeImageUrl(trimmed)) {
    const assetUrl = toStudioAssetUrl(trimmed);
    if (assetUrl) {
      const localData = await inlineLocalImageToDataUrl(assetUrl);
      if (localData) return localData;
    }
    if (fetchViaMain) {
      try {
        const res = await fetchViaMain({
          url: trimmed,
          localFilePath: options.localFilePath ?? null,
        });
        if (res.ok && res.dataUrl) return res.dataUrl;
      } catch {
        // Ignore fetch errors
      }
    }
    return assetUrl ?? trimmed;
  }

  return trimmed;
}

/**
 * Render article Markdown into vector HTML (KaTeX HTML + Mermaid SVG + BibTeX citations),
 * reusing `wechat-render.mjs` theme styling.
 */
export async function renderExportArticleBody(
  article: ExportArticleInput,
  options: {
    theme?: WechatThemeId;
    footnoteLinks?: boolean;
    inlineImages?: boolean;
    includeReferences?: boolean;
    baseUrl?: string | null;
    localFilePath?: string | null;
    referencesHeading?: string;
  } = {},
): Promise<RenderedExportArticle> {
  const body = String(article.body ?? "");
  const themeTokens = resolveThemeTokens(options.theme);
  const assets = extractWechatRenderAssets(body);
  const visualMap = new Map<string, { html: string }>();

  let hasMath = false;
  let hasMermaid = false;

  for (const tex of assets.blockLatex) {
    try {
      const html = katex.renderToString(tex, {
        displayMode: true,
        throwOnError: false,
        strict: "ignore",
      });
      visualMap.set(`latex:${tex}`, { html });
      hasMath = true;
    } catch {
      // Keep fallback box
    }
  }

  for (const tex of assets.inlineLatex) {
    try {
      const html = katex.renderToString(tex, {
        displayMode: false,
        throwOnError: false,
        strict: "ignore",
      });
      visualMap.set(`latex-inline:${tex}`, { html });
      hasMath = true;
    } catch {
      // Keep fallback inline math text
    }
  }

  await Promise.all(
    assets.mermaidBlocks.map(async (diagram) => {
      try {
        const svg = await renderMermaidSvg(diagram, false);
        if (svg) {
          visualMap.set(`mermaid:${diagram}`, { html: svg });
          hasMermaid = true;
        }
      } catch {
        // Fall back to rendered code block if Mermaid syntax fails
      }
    }),
  );

  const imageUrlMap = new Map<string, string>();
  await Promise.all(
    assets.images.map(async ({ rawSrc }) => {
      const trimmed = rawSrc.trim();
      if (!trimmed) return;
      const resolved = await resolveExportImageUrl(trimmed, {
        baseUrl: options.baseUrl ?? article.baseUrl,
        localFilePath: options.localFilePath ?? article.localFilePath,
        inlineImages: options.inlineImages !== false,
      });
      if (resolved) {
        imageUrlMap.set(trimmed, resolved);
      }
    }),
  );

  let citationLabels: Map<string, string> | undefined;
  let referencesHtml: string[] | undefined;
  const referencesHeading =
    options.referencesHeading ??
    (article.citationStyle === "gb-t-7714" || /[\u3400-\u9fff]/.test(body)
      ? "参考文献"
      : "References");

  const bib = String(article.bibliography ?? "").trim();
  const clusterRaws = extractMarkdownCitationClusters(
    stripLeadingFrontmatter(body),
  );
  if (bib && clusterRaws.length > 0) {
    const formatted = formatStudioCitations(
      clusterRaws,
      bib,
      article.citationStyle,
    );
    citationLabels = new Map<string, string>();
    clusterRaws.forEach((raw, idx) => {
      const label = formatted.labels[idx];
      if (label) citationLabels!.set(raw, label);
    });
    if (options.includeReferences !== false && formatted.referenceHtmls.length > 0) {
      referencesHtml = formatted.referenceHtmls
        .map((r) => flattenReferenceEntryHtml(r.html))
        .filter(Boolean);
    }
  }

  const rendered = renderWechatArticleHtml(body, {
    theme: themeTokens.id,
    footnoteLinks: options.footnoteLinks ?? false,
    imageUrlMap,
    visualMap,
    citationLabels,
    referencesHtml,
    referencesHeading,
    includeTitleHeading: false,
  });

  return {
    bodyHtml: rendered.html,
    hasMath,
    hasMermaid,
    themeTokens,
    plainText: rendered.plainText,
    referencesHeading,
  };
}

export function formatExportDateLabel(iso?: string | null): string {
  if (!iso) return "";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "";
  const y = parsed.getFullYear();
  const m = String(parsed.getMonth() + 1).padStart(2, "0");
  const d = String(parsed.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function buildArticleHeaderHtml(
  article: ExportArticleInput,
  t: WechatThemeTokens,
  options: {
    includeTitle?: boolean;
    includeMeta?: boolean;
    includeSummary?: boolean;
  },
): string {
  const parts: string[] = [];
  const cleanTitle = String(article.title ?? "").trim();
  const dateLabel = formatExportDateLabel(
    article.publishedAt ?? article.updatedAt,
  );
  const tags = (article.tags ?? []).map((tag) => tag.trim()).filter(Boolean);
  const summary = String(article.summary ?? "").trim();

  if (options.includeTitle !== false && cleanTitle) {
    parts.push(
      `<h1 class="export-article-title" style="color:${t.text};">${escapeHtmlText(cleanTitle)}</h1>`,
    );
  }
  if (options.includeMeta !== false && (dateLabel || tags.length > 0)) {
    const items: string[] = [];
    if (dateLabel) {
      items.push(
        `<span class="export-meta-date" style="color:${t.muted};">${escapeHtmlText(dateLabel)}</span>`,
      );
    }
    for (const tag of tags) {
      items.push(
        `<span class="export-meta-tag" style="color:${t.accent};background:${t.softBg};border-color:${t.border};"># ${escapeHtmlText(tag)}</span>`,
      );
    }
    parts.push(`<div class="export-article-meta">${items.join("")}</div>`);
  }
  if (options.includeSummary !== false && summary) {
    parts.push(
      `<blockquote class="export-article-summary" style="color:${t.muted};background:${t.quoteBg};border-left-color:${t.quoteBorder};">${escapeHtmlText(summary)}</blockquote>`,
    );
  }
  return parts.length > 0
    ? `<header class="export-article-header">${parts.join("")}</header>`
    : "";
}

export function buildArticleFooterHtml(
  t: WechatThemeTokens,
  footerText?: string,
): string {
  const trimmed = String(footerText ?? "").trim();
  if (!trimmed) return "";
  return `<footer class="export-article-footer" style="color:${t.muted};border-top-color:${t.border};">${escapeHtmlText(trimmed)}</footer>`;
}

export function exportFontFamilyForTheme(themeId: WechatThemeId): string {
  if (themeId === "academic" || themeId === "warm") {
    return `"Songti SC", "STSong", "Noto Serif SC", Georgia, "Times New Roman", serif`;
  }
  return `-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Inter", system-ui, sans-serif`;
}

export function pdfMarginInches(preset: PdfMarginPreset | undefined): {
  top: number;
  bottom: number;
  left: number;
  right: number;
} {
  if (preset === "compact") {
    return { top: 0.45, bottom: 0.55, left: 0.45, right: 0.45 };
  }
  if (preset === "wide") {
    return { top: 0.9, bottom: 0.95, left: 0.9, right: 0.9 };
  }
  return { top: 0.65, bottom: 0.72, left: 0.65, right: 0.65 };
}

/**
 * Assemble a complete standalone HTML document suitable for offline viewing,
 * Chromium `printToPDF`, or offscreen CDP long-image capture.
 */
export function buildExportHtmlDocument(
  rendered: RenderedExportArticle,
  article: ExportArticleInput,
  options: ExportDocumentOptions,
): string {
  const t = rendered.themeTokens;
  const fontFamily = exportFontFamilyForTheme(t.id);
  const titleText = escapeHtmlText(article.title?.trim() || "Untitled");
  const headerHtml = buildArticleHeaderHtml(article, t, {
    includeTitle: options.includeTitle,
    includeMeta: options.includeMeta,
    includeSummary: options.includeSummary,
  });
  const footerHtml = buildArticleFooterHtml(t, options.footerText);
  const isLongImage = options.target === "long-image";
  const isPdf = options.target === "pdf";
  const targetWidth = options.width ?? 420;
  const cardFrame = Boolean(options.cardFrame);
  const isMobile = isLongImage && targetWidth <= 460;
  const isMedium = isLongImage && targetWidth > 460 && targetWidth <= 600;
  const outerPad =
    isLongImage && cardFrame ? (isMobile ? 10 : isMedium ? 16 : 22) : 0;

  const katexStyle = rendered.hasMath
    ? `<style>${getInlinedKatexCss()}</style>`
    : "";

  const wrapPreCss =
    isPdf || isLongImage
      ? `pre, pre code { white-space: pre-wrap !important; word-break: break-word !important; overflow-x: visible !important; }`
      : `pre { overflow-x: auto; }`;

  const mobileLongCss = isMobile
    ? `
    .export-article-header { margin-bottom: 18px; }
    .export-article-title { margin: 0 0 10px; font-size: 22px; line-height: 1.38; letter-spacing: -0.01em; }
    .export-article-meta { gap: 5px 7px; margin-bottom: 12px; font-size: 12.5px; }
    .export-article-summary { padding: 10px 12px; font-size: 14.5px; line-height: 1.7; }
    .export-article-body section[data-blog-studio-theme] { font-size: 16.5px !important; line-height: 1.85 !important; }
    .export-article-body section[data-blog-studio-theme] > :first-child { margin-top: 0 !important; }
    .export-article-body section[data-blog-studio-theme] > :last-child { margin-bottom: 0 !important; }
    .export-article-body p { font-size: 16.5px !important; line-height: 1.85 !important; margin: 0 0 14px !important; letter-spacing: 0.01em !important; }
    .export-article-body ul, .export-article-body ol { margin: 10px 0 14px !important; padding-left: 20px !important; }
    .export-article-body li { font-size: 16px !important; line-height: 1.8 !important; margin: 5px 0 !important; }
    .export-article-body h1 { font-size: 20.5px !important; margin: 22px 0 10px !important; }
    .export-article-body h2 { font-size: 18.5px !important; line-height: 1.4 !important; margin: 22px 0 10px !important; }
    .export-article-body h3 { font-size: 16.5px !important; line-height: 1.45 !important; margin: 18px 0 8px !important; }
    .export-article-body blockquote { margin: 14px 0 !important; padding: 10px 13px !important; }
    .export-article-body blockquote p { font-size: 15px !important; line-height: 1.75 !important; margin: 0 !important; }
    .export-article-body :not(pre) > code { padding: 1px 5px !important; font-size: 0.88em !important; }
    .export-article-body pre { padding: 12px 13px !important; font-size: 12.5px !important; line-height: 1.6 !important; }
    .export-article-body th, .export-article-body td { padding: 5px 6px !important; font-size: 12px !important; min-width: 0 !important; white-space: normal !important; word-break: normal !important; overflow-wrap: break-word !important; }
    .export-article-body section[data-blog-studio-references] p, .export-article-body section[data-blog-studio-footnotes] p { font-size: 13px !important; line-height: 1.6 !important; margin: 0 0 7px !important; }
    .export-article-footer { margin-top: 20px; padding-top: 12px; }`
    : "";

  const printCss = isPdf
    ? `
    @page {
      size: ${options.pageSize === "Letter" ? "letter" : "A4"};
    }
    @media print {
      body { background: #ffffff !important; padding: 0 !important; }
      .export-capture-root { padding: 0 !important; max-width: none !important; box-shadow: none !important; border: none !important; }
      h1, h2, h3, h4, h5, h6 { break-after: avoid; page-break-after: avoid; }
      pre, blockquote, table, figure, [data-blog-studio-figure], [data-blog-studio-math="block"], [data-blog-studio-mermaid] {
        break-inside: avoid;
        page-break-inside: avoid;
      }
      img, svg { break-inside: avoid; page-break-inside: avoid; }
    }`
    : "";

  const bodyPadding = isLongImage || isPdf ? "0" : "32px 16px";
  const outerBg =
    isLongImage && cardFrame
      ? t.softBg
      : options.target === "html"
        ? "#f7f7f5"
        : "#ffffff";
  const pdfMargins = pdfMarginInches(options.marginPreset);
  const pdfWidth = options.pageSize === "Letter" ? 816 : 794;
  const pdfMinHeight = options.pageSize === "Letter" ? 1056 : 1123;
  const sheetStyle = isLongImage
    ? cardFrame
      ? `width:100%;padding:${isMobile ? "22px 18px 20px" : isMedium ? "28px 26px" : "34px 32px"};border-radius:${isMobile ? "12px" : "14px"};border:1px solid ${t.border};box-shadow:0 8px 24px rgba(15,23,42,0.06);background:#ffffff;`
      : `width:100%;padding:${isMobile ? "24px 18px" : isMedium ? "28px 26px" : "34px 32px"};background:#ffffff;`
    : options.target === "html"
      ? `max-width:740px;margin:0 auto;padding:44px 48px;border-radius:12px;border:1px solid ${t.border};box-shadow:0 8px 28px rgba(15,23,42,0.05);background:#ffffff;`
      : options.previewMode
        ? `width:${pdfWidth}px;min-height:${pdfMinHeight}px;padding:${Math.round(pdfMargins.top * 96)}px ${Math.round(pdfMargins.right * 96)}px ${Math.round(pdfMargins.bottom * 96)}px ${Math.round(pdfMargins.left * 96)}px;background:#ffffff;`
        : `width:100%;padding:0;background:#ffffff;`;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${titleText}</title>
  ${katexStyle}
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: ${outerBg};
      color: ${t.text};
      font-family: ${fontFamily};
      -webkit-font-smoothing: antialiased;
    }
    body {
      padding: ${bodyPadding};
    }
    .export-capture-root {
      display: block;
      ${isLongImage ? `width:${targetWidth}px;padding:${outerPad}px;background:${cardFrame ? t.softBg : "#ffffff"};` : ""}
    }
    .export-sheet {
      ${sheetStyle}
    }
    .export-article-header {
      margin-bottom: 24px;
    }
    .export-article-title {
      margin: 0 0 12px;
      font-size: ${isLongImage && targetWidth <= 440 ? "22px" : "26px"};
      line-height: 1.35;
      font-weight: 700;
      letter-spacing: -0.015em;
      word-break: break-word;
    }
    .export-article-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px 8px;
      margin-bottom: 14px;
      font-size: 12.5px;
    }
    .export-meta-tag {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid transparent;
      font-size: 11.5px;
      line-height: 1.4;
    }
    .export-article-summary {
      margin: 0;
      padding: 12px 14px;
      border-left: 3px solid;
      border-radius: 0 8px 8px 0;
      font-size: 14px;
      line-height: 1.65;
    }
    .export-article-body section[data-blog-studio-theme] {
      font-family: inherit !important;
      padding: 0 !important;
    }
    .export-article-body img,
    .export-article-body svg {
      max-width: 100%;
      height: auto;
    }
    .export-article-body [data-blog-studio-math="block"] .katex-display {
      margin: 0.4em 0;
      overflow-x: ${isPdf || isLongImage ? "visible" : "auto"};
      overflow-y: hidden;
    }
    .export-article-body [data-blog-studio-mermaid] svg {
      display: block;
      margin: 0 auto;
    }
    ${wrapPreCss}
    .export-article-footer {
      margin-top: 28px;
      padding-top: 14px;
      border-top: 1px solid;
      font-size: 12px;
      line-height: 1.5;
      text-align: center;
    }
    ${mobileLongCss}
    ${printCss}
  </style>
</head>
<body>
  <div class="${isLongImage ? "export-capture-root" : "export-doc-wrap"}">
    <article class="export-sheet">
      ${headerHtml}
      <div class="export-article-body">${rendered.bodyHtml}</div>
      ${footerHtml}
    </article>
  </div>
</body>
</html>`;
}
