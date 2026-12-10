import type { Fragment, Mark, Node as ProseNode, Slice } from "@milkdown/kit/prose/model";
import {
  flattenReferenceEntryHtml,
  formatStudioCitations,
  normalizeCitationStyle,
  referenceEntryHtmlToPlainText,
  type CitationStyle,
  type StudioCitationFormatResult,
} from "./citations";
import {
  getCachedLocalImage,
  getCachedVisual,
  visualCacheKey,
  type RasterizedVisual,
} from "./clipboard-visuals";
import { HTML_EMBED_LANGUAGE, renderHtmlEmbedPreview } from "./html-embed";
import { isMermaidLanguage } from "./mermaid";

export const STUDIO_CLIPBOARD_MIME = "application/x-blog-studio-pm-html";

const COPY_MARKER_PREFIX = "<!--blog-studio-copy:";
const COPY_MARKER_SUFFIX = "-->";
const COPY_MARKER_RE = /<!--blog-studio-copy:([A-Za-z0-9_-]+)-->/;

export function embedCopyMarker(html: string, copyId: string): string {
  return `${html}${COPY_MARKER_PREFIX}${copyId}${COPY_MARKER_SUFFIX}`;
}

export function extractCopyMarker(html: string): string | null {
  const match = COPY_MARKER_RE.exec(html);
  return match?.[1] ?? null;
}

export interface PendingVisualItem {
  kind: "latex" | "mermaid";
  source: string;
  key: string;
}

export interface PendingLocalImageItem {
  rawSrc: string;
  assetUrl: string;
}

export interface SerializeSelectionOptions {
  bibliography: string;
  citationStyle: CitationStyle | string | null | undefined;
  baseUrl?: string | null;
  referencesHeading?: string | null;
  resolveLocalImageUrl?: (url: string) => string;
  visualImages?: ReadonlyMap<string, RasterizedVisual>;
  localImages?: ReadonlyMap<string, string>;
}

export interface SerializedExternalClipboard {
  html: string;
  plainText: string;
  pendingVisuals: PendingVisualItem[];
  pendingLocalImages: PendingLocalImageItem[];
  singleVisual: PendingVisualItem | null;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeAttr(text: string): string {
  return escapeHtml(text);
}

export function isLocalRelativeImageUrl(dest: string): boolean {
  const trimmed = dest.trim();
  if (!trimmed) return false;
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("//")
  ) {
    return false;
  }
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)) {
    return false;
  }
  return true;
}

function isSafeLinkHref(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed) return false;
  if (
    trimmed.startsWith("#") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../")
  ) {
    return true;
  }
  return /^(?:https?:|mailto:)/i.test(trimmed);
}

function isSafeExternalImageSrc(src: string): boolean {
  const trimmed = src.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  return /^(?:https?:\/\/|data:image\/(?:png|jpe?g|gif|webp|avif);base64,|studio-asset:\/\/)/i.test(
    trimmed,
  );
}

export function resolveExternalImageUrl(
  src: string,
  options: Pick<
    SerializeSelectionOptions,
    "baseUrl" | "resolveLocalImageUrl" | "localImages"
  >,
  pendingLocalImages?: Map<string, PendingLocalImageItem>,
): string {
  const trimmed = src.trim();
  if (!trimmed) return "";

  if (isLocalRelativeImageUrl(trimmed)) {
    const assetUrl = options.resolveLocalImageUrl
      ? options.resolveLocalImageUrl(trimmed)
      : trimmed;
    const provided =
      options.localImages?.get(trimmed) ??
      (assetUrl ? options.localImages?.get(assetUrl) : undefined) ??
      (assetUrl.startsWith("studio-asset://")
        ? getCachedLocalImage(assetUrl)
        : null);
    if (provided) return provided;

    if (assetUrl.startsWith("studio-asset://")) {
      if (pendingLocalImages && !pendingLocalImages.has(assetUrl)) {
        pendingLocalImages.set(assetUrl, { rawSrc: trimmed, assetUrl });
      }
      return assetUrl;
    }
    return assetUrl;
  }

  if (trimmed.startsWith("studio-asset://")) {
    const provided =
      options.localImages?.get(trimmed) ?? getCachedLocalImage(trimmed);
    if (provided) return provided;
    if (pendingLocalImages && !pendingLocalImages.has(trimmed)) {
      pendingLocalImages.set(trimmed, { rawSrc: trimmed, assetUrl: trimmed });
    }
    return trimmed;
  }

  if (trimmed.startsWith("/uploads/") && options.baseUrl?.trim()) {
    return `${options.baseUrl.trim().replace(/\/+$/, "")}${trimmed}`;
  }

  if (trimmed.startsWith("//")) {
    return `https:${trimmed}`;
  }

  return isSafeExternalImageSrc(trimmed) ? trimmed : "";
}

function collectCitationRaws(fragment: Fragment, out: string[]) {
  for (let i = 0; i < fragment.childCount; i += 1) {
    const child = fragment.child(i);
    if (child.type.name === "citation") {
      out.push(String(child.attrs.raw ?? ""));
    } else if (child.childCount > 0) {
      collectCitationRaws(child.content, out);
    }
  }
}

interface SupportedMark {
  mark: Mark;
  openTag: string;
  closeTag: string;
}

function toSupportedMark(mark: Mark): SupportedMark | null {
  switch (mark.type.name) {
    case "link": {
      const href = String(mark.attrs.href ?? "").trim();
      if (!isSafeLinkHref(href)) return null;
      const title = String(mark.attrs.title ?? "").trim();
      return {
        mark,
        openTag: `<a href="${escapeAttr(href)}"${title ? ` title="${escapeAttr(title)}"` : ""}>`,
        closeTag: "</a>",
      };
    }
    case "strong":
      return { mark, openTag: "<strong>", closeTag: "</strong>" };
    case "emphasis":
      return { mark, openTag: "<em>", closeTag: "</em>" };
    case "strike_through":
      return { mark, openTag: "<del>", closeTag: "</del>" };
    case "inlineCode":
      return { mark, openTag: "<code>", closeTag: "</code>" };
    default:
      return null;
  }
}

interface RenderContext {
  options: SerializeSelectionOptions;
  citationResult: StudioCitationFormatResult | null;
  citationIdx: number;
  pendingVisuals: Map<string, PendingVisualItem>;
  pendingLocalImages: Map<string, PendingLocalImageItem>;
}

function lookupVisual(
  ctx: RenderContext,
  kind: "latex" | "mermaid",
  source: string,
): RasterizedVisual | null {
  const key = visualCacheKey(kind, source);
  const fromOpt = ctx.options.visualImages?.get(key);
  if (fromOpt) return fromOpt;
  return getCachedVisual(kind, source);
}

function renderInlineLeaf(
  node: ProseNode,
  ctx: RenderContext,
): { html: string; plain: string } {
  switch (node.type.name) {
    case "text": {
      const text = node.text ?? "";
      return { html: escapeHtml(text), plain: text };
    }
    case "hardbreak":
      return { html: "<br>", plain: "\n" };
    case "citation": {
      const idx = ctx.citationIdx;
      ctx.citationIdx += 1;
      const fallback = `[${String(node.attrs.raw ?? "")}]`;
      const label = ctx.citationResult?.labels[idx] ?? fallback;
      const labelHtml =
        ctx.citationResult?.labelHtmls[idx] ?? escapeHtml(fallback);
      return { html: labelHtml, plain: label };
    }
    case "math_inline": {
      const value = String(node.attrs.value ?? "").trim();
      if (!value) return { html: "", plain: "" };
      const formula = `$${value}$`;
      return { html: escapeHtml(formula), plain: formula };
    }
    case "image": {
      const rawSrc = String(node.attrs.src ?? "");
      const alt = String(node.attrs.alt ?? "");
      const title = String(node.attrs.title ?? "");
      const src = resolveExternalImageUrl(
        rawSrc,
        ctx.options,
        ctx.pendingLocalImages,
      );
      const html = src
        ? `<img src="${escapeAttr(src)}"${alt ? ` alt="${escapeAttr(alt)}"` : ""}${title ? ` title="${escapeAttr(title)}"` : ""} style="max-width:100%;height:auto;">`
        : alt
          ? escapeHtml(alt)
          : "";
      return { html, plain: alt || title || "" };
    }
    case "footnote_reference": {
      const label = String(node.attrs.label ?? "");
      return {
        html: `<sup>[${escapeHtml(label)}]</sup>`,
        plain: `[${label}]`,
      };
    }
    case "html": {
      const value = String(node.attrs.value ?? node.textContent ?? "");
      return { html: escapeHtml(value), plain: value };
    }
    default: {
      if (node.isText) {
        const text = node.text ?? "";
        return { html: escapeHtml(text), plain: text };
      }
      if (node.childCount > 0) {
        return renderInlineFragment(node.content, ctx);
      }
      const text = node.textContent;
      return { html: escapeHtml(text), plain: text };
    }
  }
}

function renderInlineRange(
  fragment: Fragment,
  startIdx: number,
  endIdx: number,
  ctx: RenderContext,
): { html: string; plain: string } {
  const htmlParts: string[] = [];
  const plainParts: string[] = [];
  let openMarks: SupportedMark[] = [];

  for (let i = startIdx; i < endIdx; i += 1) {
    const child = fragment.child(i);
    const targetMarks: SupportedMark[] = [];
    for (const mark of child.marks) {
      const supported = toSupportedMark(mark);
      if (supported) targetMarks.push(supported);
    }

    let common = 0;
    while (
      common < openMarks.length &&
      common < targetMarks.length &&
      openMarks[common]!.mark.eq(targetMarks[common]!.mark)
    ) {
      common += 1;
    }

    for (let j = openMarks.length - 1; j >= common; j -= 1) {
      htmlParts.push(openMarks[j]!.closeTag);
    }
    for (let j = common; j < targetMarks.length; j += 1) {
      htmlParts.push(targetMarks[j]!.openTag);
    }
    openMarks = targetMarks;

    const leaf = renderInlineLeaf(child, ctx);
    htmlParts.push(leaf.html);
    plainParts.push(leaf.plain);
  }

  for (let j = openMarks.length - 1; j >= 0; j -= 1) {
    htmlParts.push(openMarks[j]!.closeTag);
  }

  return {
    html: htmlParts.join(""),
    plain: plainParts.join(""),
  };
}

function renderInlineFragment(
  fragment: Fragment,
  ctx: RenderContext,
): { html: string; plain: string } {
  return renderInlineRange(fragment, 0, fragment.childCount, ctx);
}

function renderListItem(
  node: ProseNode,
  ctx: RenderContext,
  marker: string,
  listDepth: number,
): { html: string; plain: string } {
  const checked = node.attrs.checked;
  const isTask = checked === true || checked === false;
  const htmlTaskPrefix = checked === true ? "☑ " : checked === false ? "☐ " : "";
  const effectiveMarker = isTask ? (checked === true ? "[x] " : "[ ] ") : marker;

  const htmlBlocks: string[] = [];
  const plainBlocks: string[] = [];
  const baseIndent = "  ".repeat(listDepth);
  const childIndent = "  ".repeat(listDepth + 1);

  for (let i = 0; i < node.childCount; i += 1) {
    const child = node.child(i);
    if (child.type.name === "bullet_list" || child.type.name === "ordered_list") {
      const nested = renderList(child, ctx, listDepth + 1);
      if (nested.html) htmlBlocks.push(nested.html);
      if (nested.plain) plainBlocks.push(nested.plain);
      continue;
    }

    if (child.type.name === "paragraph") {
      const inline = renderInlineFragment(child.content, ctx);
      const canUnwrap =
        i === 0 &&
        (node.childCount === 1 ||
          (node.childCount > 1 &&
            ["bullet_list", "ordered_list"].includes(
              node.child(1).type.name,
            )));
      const prefixedHtml =
        i === 0 && htmlTaskPrefix ? `${htmlTaskPrefix}${inline.html}` : inline.html;
      htmlBlocks.push(canUnwrap ? prefixedHtml : `<p>${prefixedHtml}</p>`);

      const lines = inline.plain.split("\n");
      const formattedLines = lines.map((line, lineIdx) => {
        if (i === 0 && lineIdx === 0) {
          return `${baseIndent}${effectiveMarker}${line}`;
        }
        return line ? `${childIndent}${line}` : "";
      });
      plainBlocks.push(formattedLines.join("\n"));
      continue;
    }

    const rendered = renderBlockNode(child, ctx, listDepth + 1);
    if (i === 0 && htmlTaskPrefix) {
      htmlBlocks.push(`${htmlTaskPrefix}${rendered.html}`);
    } else if (rendered.html) {
      htmlBlocks.push(rendered.html);
    }
    if (rendered.plain) {
      const lines = rendered.plain.split("\n").map((line, lineIdx) => {
        if (i === 0 && lineIdx === 0) {
          return `${baseIndent}${effectiveMarker}${line}`;
        }
        return line ? `${childIndent}${line}` : "";
      });
      plainBlocks.push(lines.join("\n"));
    } else if (i === 0) {
      plainBlocks.push(`${baseIndent}${effectiveMarker}`);
    }
  }

  if (node.childCount === 0) {
    htmlBlocks.push(htmlTaskPrefix);
    plainBlocks.push(`${baseIndent}${effectiveMarker}`);
  }

  return {
    html: `<li>${htmlBlocks.join("")}</li>`,
    plain: plainBlocks.join("\n"),
  };
}

function renderList(
  node: ProseNode,
  ctx: RenderContext,
  listDepth: number,
): { html: string; plain: string } {
  const isOrdered = node.type.name === "ordered_list";
  const start = Number(node.attrs.order ?? 1);
  const startOrder = Number.isFinite(start) && start > 0 ? start : 1;

  const itemsHtml: string[] = [];
  const itemsPlain: string[] = [];

  for (let i = 0; i < node.childCount; i += 1) {
    const child = node.child(i);
    const marker = isOrdered ? `${startOrder + i}. ` : "- ";
    const item =
      child.type.name === "list_item"
        ? renderListItem(child, ctx, marker, listDepth)
        : renderBlockNode(child, ctx, listDepth);
    itemsHtml.push(item.html);
    itemsPlain.push(item.plain);
  }

  const tag = isOrdered ? "ol" : "ul";
  const startAttr =
    isOrdered && startOrder !== 1 ? ` start="${startOrder}"` : "";
  return {
    html: `<${tag}${startAttr}>${itemsHtml.join("")}</${tag}>`,
    plain: itemsPlain.join("\n"),
  };
}

function renderTableCell(
  cell: ProseNode,
  ctx: RenderContext,
  tag: "th" | "td",
): { html: string; plain: string } {
  const alignRaw = String(cell.attrs.alignment ?? "").trim().toLowerCase();
  const validAlign =
    alignRaw === "left" || alignRaw === "center" || alignRaw === "right"
      ? alignRaw
      : "";
  const style = `border:1px solid #d0d7de;padding:6px 10px;${validAlign ? `text-align:${validAlign};` : ""}`;

  let htmlContent = "";
  const plainParts: string[] = [];
  if (cell.childCount === 1 && cell.firstChild?.type.name === "paragraph") {
    const inline = renderInlineFragment(cell.firstChild.content, ctx);
    htmlContent = inline.html;
    plainParts.push(inline.plain);
  } else {
    const htmlBlocks: string[] = [];
    for (let i = 0; i < cell.childCount; i += 1) {
      const child = cell.child(i);
      const rendered = renderBlockNode(child, ctx, 0);
      if (rendered.html) htmlBlocks.push(rendered.html);
      if (rendered.plain) plainParts.push(rendered.plain);
    }
    htmlContent = htmlBlocks.join("");
  }

  const plainCell = plainParts
    .join(" ")
    .replace(/\r?\n+/g, " ")
    .trim();

  return {
    html: `<${tag} style="${style}">${htmlContent}</${tag}>`,
    plain: plainCell,
  };
}

function renderTable(
  node: ProseNode,
  ctx: RenderContext,
): { html: string; plain: string } {
  const theadRows: string[] = [];
  const tbodyRows: string[] = [];
  const plainRows: string[] = [];

  for (let i = 0; i < node.childCount; i += 1) {
    const row = node.child(i);
    const isHeaderRow = row.type.name === "table_header_row";
    const cellHtmls: string[] = [];
    const cellPlains: string[] = [];

    for (let c = 0; c < row.childCount; c += 1) {
      const cell = row.child(c);
      const tag =
        cell.type.name === "table_header" || isHeaderRow ? "th" : "td";
      const rendered = renderTableCell(cell, ctx, tag);
      cellHtmls.push(rendered.html);
      cellPlains.push(rendered.plain);
    }

    const rowHtml = `<tr>${cellHtmls.join("")}</tr>`;
    if (isHeaderRow) {
      theadRows.push(rowHtml);
    } else {
      tbodyRows.push(rowHtml);
    }
    plainRows.push(cellPlains.join("\t"));
  }

  const sections: string[] = [];
  if (theadRows.length > 0) sections.push(`<thead>${theadRows.join("")}</thead>`);
  if (tbodyRows.length > 0) sections.push(`<tbody>${tbodyRows.join("")}</tbody>`);

  return {
    html: `<table style="border-collapse:collapse;margin:10px 0;">${sections.join("")}</table>`,
    plain: plainRows.join("\n"),
  };
}

function renderCodeBlock(
  node: ProseNode,
  ctx: RenderContext,
): { html: string; plain: string } {
  const language = String(node.attrs.language ?? "").trim();
  const langLower = language.toLowerCase();
  const content = node.textContent;

  if (langLower === "latex") {
    const trimmed = content.trim();
    if (!trimmed) return { html: "", plain: "" };
    const key = visualCacheKey("latex", trimmed);
    const visual = lookupVisual(ctx, "latex", trimmed);
    const html = visual
      ? `<p style="text-align:center;margin:12px 0;"><img src="${escapeAttr(visual.dataUrl)}" alt="${escapeAttr(trimmed)}" width="${visual.width}" height="${visual.height}" style="max-width:100%;height:auto;"></p>`
      : `<pre><code>${escapeHtml(`$$\n${trimmed}\n$$`)}</code></pre>`;
    if (!visual && !ctx.pendingVisuals.has(key)) {
      ctx.pendingVisuals.set(key, { kind: "latex", source: trimmed, key });
    }
    return { html, plain: `$$\n${trimmed}\n$$` };
  }

  if (isMermaidLanguage(langLower)) {
    const trimmed = content.trim();
    if (!trimmed) return { html: "", plain: "" };
    const key = visualCacheKey("mermaid", trimmed);
    const visual = lookupVisual(ctx, "mermaid", trimmed);
    const html = visual
      ? `<p style="text-align:center;margin:12px 0;"><img src="${escapeAttr(visual.dataUrl)}" alt="Mermaid diagram" width="${visual.width}" height="${visual.height}" style="max-width:100%;height:auto;"></p>`
      : `<pre><code>${escapeHtml(content)}</code></pre>`;
    if (!visual && !ctx.pendingVisuals.has(key)) {
      ctx.pendingVisuals.set(key, { kind: "mermaid", source: trimmed, key });
    }
    return { html, plain: trimmed };
  }

  if (langLower === HTML_EMBED_LANGUAGE) {
    const trimmed = content.trim();
    const html =
      trimmed && typeof document !== "undefined"
        ? renderHtmlEmbedPreview(content).outerHTML
        : `<pre><code>${escapeHtml(content)}</code></pre>`;
    return { html, plain: trimmed };
  }

  return {
    html: `<pre style="background:#f6f8fa;padding:10px 12px;border-radius:6px;overflow-x:auto;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:13px;"><code>${escapeHtml(content)}</code></pre>`,
    plain: content,
  };
}

function renderBlockNode(
  node: ProseNode,
  ctx: RenderContext,
  listDepth: number,
): { html: string; plain: string } {
  switch (node.type.name) {
    case "paragraph": {
      const inline = renderInlineFragment(node.content, ctx);
      return {
        html: inline.html ? `<p>${inline.html}</p>` : "<p><br></p>",
        plain: inline.plain,
      };
    }
    case "heading": {
      const level = Math.max(1, Math.min(6, Number(node.attrs.level) || 1));
      const inline = renderInlineFragment(node.content, ctx);
      return {
        html: `<h${level}>${inline.html}</h${level}>`,
        plain: inline.plain,
      };
    }
    case "bullet_list":
    case "ordered_list":
      return renderList(node, ctx, listDepth);
    case "list_item":
      return renderListItem(node, ctx, "- ", listDepth);
    case "blockquote": {
      const inner = renderBlockFragment(node.content, ctx, listDepth);
      const indentedPlain = inner.plain
        .split("\n")
        .map((line) => (line.length > 0 ? `  ${line}` : ""))
        .join("\n");
      return {
        html: `<blockquote style="margin:8px 0;padding-left:12px;border-left:3px solid #d0d7de;color:#57606a;">${inner.html}</blockquote>`,
        plain: indentedPlain,
      };
    }
    case "code_block":
      return renderCodeBlock(node, ctx);
    case "image-block": {
      const rawSrc = String(node.attrs.src ?? "");
      const alt = String(node.attrs.alt ?? "");
      const caption = String(node.attrs.caption ?? "").trim();
      const src = resolveExternalImageUrl(
        rawSrc,
        ctx.options,
        ctx.pendingLocalImages,
      );
      let html = "";
      if (src) {
        const imgHtml = `<img src="${escapeAttr(src)}"${alt ? ` alt="${escapeAttr(alt)}"` : ""} style="max-width:100%;height:auto;">`;
        html = caption
          ? `<figure style="margin:12px 0;text-align:center;">${imgHtml}<figcaption style="font-size:0.9em;color:#666;margin-top:4px;">${escapeHtml(caption)}</figcaption></figure>`
          : `<p>${imgHtml}</p>`;
      } else if (caption) {
        html = `<p>${escapeHtml(caption)}</p>`;
      }
      return { html, plain: caption || alt || "" };
    }
    case "table":
      return renderTable(node, ctx);
    case "hr":
      return { html: "<hr>", plain: "---" };
    case "footnote_definition": {
      const label = String(node.attrs.label ?? "");
      if (node.childCount === 1 && node.firstChild?.type.name === "paragraph") {
        const inline = renderInlineFragment(node.firstChild.content, ctx);
        return {
          html: `<p><sup>[${escapeHtml(label)}]</sup> ${inline.html}</p>`,
          plain: `[${label}] ${inline.plain}`,
        };
      }
      const inner = renderBlockFragment(node.content, ctx, listDepth);
      return {
        html: `<p><sup>[${escapeHtml(label)}]</sup></p>${inner.html}`,
        plain: `[${label}] ${inner.plain}`,
      };
    }
    case "html": {
      const value = String(node.attrs.value ?? node.textContent ?? "");
      return { html: `<p>${escapeHtml(value)}</p>`, plain: value };
    }
    default: {
      if (node.isInline || node.isText) {
        return renderInlineLeaf(node, ctx);
      }
      if (node.childCount > 0) {
        return renderBlockFragment(node.content, ctx, listDepth);
      }
      const text = node.textContent;
      return {
        html: text ? `<p>${escapeHtml(text)}</p>` : "",
        plain: text,
      };
    }
  }
}

function renderBlockFragment(
  fragment: Fragment,
  ctx: RenderContext,
  listDepth: number,
): { html: string; plain: string } {
  const htmlParts: string[] = [];
  const plainParts: string[] = [];

  for (let i = 0; i < fragment.childCount; i += 1) {
    const child = fragment.child(i);
    if (child.isInline || child.isText) {
      // Collect adjacent inline nodes (possible when slicing at inline boundaries)
      let j = i;
      while (j < fragment.childCount) {
        const inlineNode = fragment.child(j);
        if (!inlineNode.isInline && !inlineNode.isText) break;
        j += 1;
      }
      const inlineRun = renderInlineRange(fragment, i, j, ctx);
      i = j - 1;
      htmlParts.push(inlineRun.html);
      plainParts.push(inlineRun.plain);
      continue;
    }

    const rendered = renderBlockNode(child, ctx, listDepth);
    if (rendered.html) htmlParts.push(rendered.html);
    plainParts.push(rendered.plain);
  }

  return {
    html: htmlParts.join(""),
    plain: plainParts.join("\n\n"),
  };
}

function detectSingleVisual(slice: Slice): PendingVisualItem | null {
  if (slice.content.childCount !== 1) return null;
  const first = slice.content.firstChild;
  if (!first || first.type.name !== "code_block") return null;
  const lang = String(first.attrs.language ?? "").trim().toLowerCase();
  const trimmed = first.textContent.trim();
  if (!trimmed) return null;
  if (lang === "latex") {
    return {
      kind: "latex",
      source: trimmed,
      key: visualCacheKey("latex", trimmed),
    };
  }
  if (isMermaidLanguage(lang)) {
    return {
      kind: "mermaid",
      source: trimmed,
      key: visualCacheKey("mermaid", trimmed),
    };
  }
  return null;
}

export function serializeSliceForExternalClipboard(
  slice: Slice,
  options: SerializeSelectionOptions,
): SerializedExternalClipboard {
  const style = normalizeCitationStyle(options.citationStyle);
  const clusterRaws: string[] = [];
  collectCitationRaws(slice.content, clusterRaws);

  const citationResult =
    clusterRaws.length > 0
      ? formatStudioCitations(clusterRaws, options.bibliography, style)
      : null;

  const ctx: RenderContext = {
    options,
    citationResult,
    citationIdx: 0,
    pendingVisuals: new Map(),
    pendingLocalImages: new Map(),
  };

  const singleVisual = detectSingleVisual(slice);
  const hasReferences = Boolean(
    citationResult && citationResult.referenceHtmls.length > 0,
  );

  const isPartialSingleParagraph =
    !hasReferences &&
    slice.openStart >= 1 &&
    slice.openEnd >= 1 &&
    slice.content.childCount === 1 &&
    slice.content.firstChild?.type.name === "paragraph";

  let bodyHtml = "";
  let bodyPlain = "";

  if (isPartialSingleParagraph && slice.content.firstChild) {
    const inline = renderInlineFragment(slice.content.firstChild.content, ctx);
    bodyHtml = inline.html;
    bodyPlain = inline.plain;
  } else {
    const blocks = renderBlockFragment(slice.content, ctx, 0);
    bodyHtml = blocks.html;
    bodyPlain = blocks.plain;
  }

  let html = bodyHtml;
  let plainText = bodyPlain;

  if (hasReferences && citationResult) {
    const customHeading = options.referencesHeading?.trim();
    const heading =
      customHeading ||
      (style === "gb-t-7714" || /[\u3400-\u9fff]/.test(bodyPlain)
        ? "参考文献"
        : "References");

    const refParagraphs = citationResult.referenceHtmls
      .map((entry) => {
        const entryHtml = flattenReferenceEntryHtml(entry.html);
        if (citationResult.referenceLayout === "hanging") {
          return `<p style="padding-left:2em;text-indent:-2em;margin:4px 0;">${entryHtml}</p>`;
        }
        return `<p style="margin:4px 0;">${entryHtml}</p>`;
      })
      .join("");

    const refPlainLines = citationResult.referenceHtmls
      .map((entry) => referenceEntryHtmlToPlainText(entry.html))
      .filter((line) => line.length > 0);

    html = `${bodyHtml}<section><h3>${escapeHtml(heading)}</h3>${refParagraphs}</section>`;
    if (refPlainLines.length > 0) {
      const separator = plainText ? "\n\n" : "";
      plainText = `${plainText}${separator}${heading}\n${refPlainLines.join("\n")}`;
    }
  }

  return {
    html,
    plainText,
    pendingVisuals: [...ctx.pendingVisuals.values()],
    pendingLocalImages: [...ctx.pendingLocalImages.values()],
    singleVisual,
  };
}
