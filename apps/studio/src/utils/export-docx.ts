import {
  canRenderInlineLatexAsHtml,
  stripLeadingFrontmatter,
  stripMilkdownImageRatio,
  unescapeMarkdownText,
  type WechatThemeTokens,
} from "@mxr612/blog-cli/wechat-render";
import type {
  AlignmentType as DocxAlignmentType,
  Paragraph as DocxParagraph,
  ParagraphChild,
  Table as DocxTable,
} from "docx";
import type { WechatThemeId } from "../types/studio";
import {
  flattenReferenceEntryHtml,
  formatStudioCitations,
  referenceEntryHtmlToPlainText,
} from "./citations";
import {
  rasterizeBlockLatexToPng,
  rasterizeInlineLatexToPng,
  rasterizeMermaidToPng,
} from "./clipboard-visuals";
import {
  formatExportDateLabel,
  resolveExportImageUrl,
  resolveThemeTokens,
  type PdfPageSize,
} from "./export-document";
import type { ExportArticleInput } from "./export-markdown";
import { extractMarkdownCitationClusters } from "./markdown-source";

export interface DocxExportOptions {
  theme?: WechatThemeId;
  pageSize?: PdfPageSize;
  showPageNumbers?: boolean;
  includeTitle?: boolean;
  includeMeta?: boolean;
  includeSummary?: boolean;
  includeReferences?: boolean;
  footerText?: string;
}

type DocxModule = typeof import("docx");

function hexColor(color: string, fallback = "2C3E50"): string {
  const cleaned = String(color ?? "").trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) return cleaned.toUpperCase();
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return cleaned
      .split("")
      .map((c) => c + c)
      .join("")
      .toUpperCase();
  }
  return fallback;
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

interface DecodedImage {
  type: "png" | "jpg" | "gif" | "bmp";
  bytes: Uint8Array;
  width: number;
  height: number;
}

function parseDataUrl(dataUrl: string): { mime: string; b64: string } | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(
    dataUrl.trim(),
  );
  if (!match?.[1] || !match[2]) return null;
  return { mime: match[1].toLowerCase(), b64: match[2].replace(/\s+/g, "") };
}

function detectImageTypeFromMime(
  mime: string,
): "png" | "jpg" | "gif" | "bmp" | null {
  if (mime === "image/png") return "png";
  if (mime === "image/jpeg" || mime === "image/jpg") return "jpg";
  if (mime === "image/gif") return "gif";
  if (mime === "image/bmp") return "bmp";
  return null;
}

function readPngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    if (width > 0 && height > 0) return { width, height };
  }
  return null;
}

async function convertWebpDataUrlToPng(
  dataUrl: string,
): Promise<{ dataUrl: string; width: number; height: number } | null> {
  if (typeof document === "undefined" || typeof Image === "undefined") {
    return null;
  }
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("WebP decode failed"));
      img.src = dataUrl;
    });
    const width = Math.max(1, img.naturalWidth || 400);
    const height = Math.max(1, img.naturalHeight || 300);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, width, height);
    return { dataUrl: canvas.toDataURL("image/png"), width, height };
  } catch {
    return null;
  }
}

async function measureDataUrlSize(
  dataUrl: string,
  bytes: Uint8Array,
): Promise<{ width: number; height: number }> {
  const pngDims = readPngSize(bytes);
  if (pngDims) return pngDims;
  if (typeof Image === "undefined") {
    return { width: 480, height: 320 };
  }
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("Image load failed"));
      img.src = dataUrl;
    });
    return {
      width: Math.max(1, img.naturalWidth || 480),
      height: Math.max(1, img.naturalHeight || 320),
    };
  } catch {
    return { width: 480, height: 320 };
  }
}

function clampImageWidth(
  width: number,
  height: number,
  maxWidth = 540,
): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: 200, height: 120 };
  if (width <= maxWidth) return { width: Math.round(width), height: Math.round(height) };
  const ratio = maxWidth / width;
  return {
    width: Math.round(maxWidth),
    height: Math.max(1, Math.round(height * ratio)),
  };
}

async function loadImageForDocx(
  rawSrc: string,
  article: ExportArticleInput,
  maxWidth = 540,
): Promise<DecodedImage | null> {
  const resolved = await resolveExportImageUrl(rawSrc, {
    baseUrl: article.baseUrl,
    localFilePath: article.localFilePath,
    inlineImages: true,
  });
  if (!resolved.startsWith("data:image/")) return null;
  let parsed = parseDataUrl(resolved);
  if (!parsed) return null;

  let width = 0;
  let height = 0;
  if (parsed.mime === "image/webp") {
    const converted = await convertWebpDataUrlToPng(resolved);
    if (!converted) return null;
    parsed = parseDataUrl(converted.dataUrl);
    if (!parsed) return null;
    width = converted.width;
    height = converted.height;
  }

  const type = detectImageTypeFromMime(parsed.mime);
  if (!type) return null;
  const bytes = base64ToBytes(parsed.b64);
  if (!width || !height) {
    const dims = await measureDataUrlSize(resolved, bytes);
    width = dims.width;
    height = dims.height;
  }
  const scaled = clampImageWidth(width, height, maxWidth);
  return { type, bytes, width: scaled.width, height: scaled.height };
}

function parseTableSeparatorLine(line: string): ("left" | "center" | "right")[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes("|") && !trimmed.includes("-")) return null;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return null;
  const aligns: ("left" | "center" | "right")[] = [];
  for (const cell of cells) {
    const c = cell.trim();
    if (!/^:?-{3,}:?$/.test(c)) return null;
    if (c.startsWith(":") && c.endsWith(":")) aligns.push("center");
    else if (c.endsWith(":")) aligns.push("right");
    else aligns.push("left");
  }
  return aligns;
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  return trimmed.split("|").map((c) => c.trim());
}

interface InlineRunStyle {
  bold?: boolean;
  italics?: boolean;
  strike?: boolean;
  color?: string;
}

interface DocxBuildCtx {
  docx: DocxModule;
  theme: WechatThemeTokens;
  article: ExportArticleInput;
  citationLabels: Map<string, string>;
  fontFamily: string;
}

async function buildInlineChildren(
  text: string,
  ctx: DocxBuildCtx,
  style: InlineRunStyle = {},
): Promise<ParagraphChild[]> {
  const { TextRun, ExternalHyperlink, ImageRun } = ctx.docx;
  const out: ParagraphChild[] = [];
  let buffer = "";

  const flushText = () => {
    if (!buffer) return;
    out.push(
      new TextRun({
        text: buffer,
        font: ctx.fontFamily,
        bold: style.bold,
        italics: style.italics,
        strike: style.strike,
        color: style.color ?? hexColor(ctx.theme.text),
      }),
    );
    buffer = "";
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i] ?? "";

    if (ch === "\\" && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!~|$]/.test(text[i + 1]!)) {
      buffer += text[i + 1]!;
      i += 2;
      continue;
    }

    // Inline code
    if (ch === "`") {
      let tickLen = 1;
      while (text[i + tickLen] === "`") tickLen += 1;
      const closeIdx = text.indexOf("`".repeat(tickLen), i + tickLen);
      if (closeIdx >= 0) {
        flushText();
        const code = text.slice(i + tickLen, closeIdx);
        out.push(
          new TextRun({
            text: code,
            font: "Consolas",
            color: hexColor(ctx.theme.inlineCodeText),
            shading: {
              fill: hexColor(ctx.theme.inlineCodeBg, "F0F3F2"),
            },
            bold: style.bold,
            italics: style.italics,
            strike: style.strike,
          }),
        );
        i = closeIdx + tickLen;
        continue;
      }
    }

    // Inline math `$...$`
    if (ch === "$" && text[i + 1] !== "$" && !/\s/.test(text[i + 1] ?? "")) {
      const closeIdx = text.indexOf("$", i + 1);
      if (closeIdx > i + 1 && !/\s/.test(text[closeIdx - 1] ?? "")) {
        const expr = text.slice(i + 1, closeIdx).trim();
        if (expr) {
          flushText();
          if (!canRenderInlineLatexAsHtml(expr)) {
            const visual = await rasterizeInlineLatexToPng(expr);
            if (visual) {
              out.push(
                new ImageRun({
                  type: "png",
                  data: base64ToBytes(visual.pngBase64),
                  transformation: {
                    width: Math.max(8, Math.round(visual.width)),
                    height: Math.max(8, Math.round(visual.height)),
                  },
                }),
              );
              i = closeIdx + 1;
              continue;
            }
          }
          out.push(
            new TextRun({
              text: expr,
              font: "Cambria Math",
              italics: true,
              color: style.color ?? hexColor(ctx.theme.text),
            }),
          );
          i = closeIdx + 1;
          continue;
        }
      }
    }

    // Inline image `![alt](src)`
    if (ch === "!" && text[i + 1] === "[") {
      const closeBracket = text.indexOf("]", i + 2);
      if (closeBracket > i && text[closeBracket + 1] === "(") {
        const closeParen = text.indexOf(")", closeBracket + 2);
        if (closeParen > closeBracket) {
          const alt = stripMilkdownImageRatio(
            unescapeMarkdownText(text.slice(i + 2, closeBracket)),
          );
          const destRaw = text.slice(closeBracket + 2, closeParen).trim();
          const dest = destRaw.split(/\s+/)[0]?.replace(/^<|>$/g, "") ?? "";
          flushText();
          const img = dest ? await loadImageForDocx(dest, ctx.article) : null;
          if (img) {
            out.push(
              new ImageRun({
                type: img.type,
                data: img.bytes,
                transformation: { width: img.width, height: img.height },
                altText: alt ? { title: alt, description: alt, name: alt } : undefined,
              }),
            );
          } else if (alt) {
            buffer += `[${alt}]`;
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Citation or link `[...]`
    if (ch === "[") {
      const closeBracket = text.indexOf("]", i + 1);
      if (closeBracket > i + 1) {
        const inner = text.slice(i + 1, closeBracket);
        if (text[closeBracket + 1] === "(") {
          const closeParen = text.indexOf(")", closeBracket + 2);
          if (closeParen > closeBracket) {
            const hrefRaw = text.slice(closeBracket + 2, closeParen).trim();
            const href = hrefRaw.split(/\s+/)[0]?.replace(/^<|>$/g, "") ?? "";
            flushText();
            const labelRuns = await buildInlineChildren(inner, ctx, {
              ...style,
              color: hexColor(ctx.theme.accent),
            });
            if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
              out.push(
                new ExternalHyperlink({
                  link: href,
                  children: labelRuns.map((child) =>
                    child instanceof TextRun
                      ? new TextRun({
                          text: inner,
                          font: ctx.fontFamily,
                          color: hexColor(ctx.theme.accent),
                          underline: {},
                          bold: style.bold,
                          italics: style.italics,
                        })
                      : child,
                  ),
                }),
              );
            } else {
              out.push(...labelRuns);
            }
            i = closeParen + 1;
            continue;
          }
        }
        const label = ctx.citationLabels.get(inner);
        if (label) {
          flushText();
          out.push(
            new TextRun({
              text: label,
              font: ctx.fontFamily,
              color: hexColor(ctx.theme.accent),
              bold: style.bold,
              italics: style.italics,
            }),
          );
          i = closeBracket + 1;
          continue;
        }
      }
    }

    // Bold + italic `***...***`
    if (text.startsWith("***", i)) {
      const closeIdx = text.indexOf("***", i + 3);
      if (closeIdx > i + 3) {
        flushText();
        out.push(
          ...(await buildInlineChildren(text.slice(i + 3, closeIdx), ctx, {
            ...style,
            bold: true,
            italics: true,
          })),
        );
        i = closeIdx + 3;
        continue;
      }
    }

    // Bold `**...**`
    if (text.startsWith("**", i)) {
      const closeIdx = text.indexOf("**", i + 2);
      if (closeIdx > i + 2) {
        flushText();
        out.push(
          ...(await buildInlineChildren(text.slice(i + 2, closeIdx), ctx, {
            ...style,
            bold: true,
          })),
        );
        i = closeIdx + 2;
        continue;
      }
    }

    // Strikethrough `~~...~~`
    if (text.startsWith("~~", i)) {
      const closeIdx = text.indexOf("~~", i + 2);
      if (closeIdx > i + 2) {
        flushText();
        out.push(
          ...(await buildInlineChildren(text.slice(i + 2, closeIdx), ctx, {
            ...style,
            strike: true,
          })),
        );
        i = closeIdx + 2;
        continue;
      }
    }

    // Italic `*...*`
    if (ch === "*" && text[i + 1] !== "*" && !/\s/.test(text[i + 1] ?? "")) {
      const closeIdx = text.indexOf("*", i + 1);
      if (closeIdx > i + 1) {
        flushText();
        out.push(
          ...(await buildInlineChildren(text.slice(i + 1, closeIdx), ctx, {
            ...style,
            italics: true,
          })),
        );
        i = closeIdx + 1;
        continue;
      }
    }

    buffer += ch;
    i += 1;
  }

  flushText();
  return out;
}

function mapTableAlign(
  align: "left" | "center" | "right",
  AlignmentType: typeof DocxAlignmentType,
) {
  if (align === "center") return AlignmentType.CENTER;
  if (align === "right") return AlignmentType.RIGHT;
  return AlignmentType.LEFT;
}

/**
 * Generate a Word OOXML `.docx` document (returned as base64 string) lazily loading `docx`.
 */
export async function buildExportDocxBase64(
  article: ExportArticleInput,
  options: DocxExportOptions = {},
): Promise<string> {
  const docx = await import("docx");
  const {
    AlignmentType,
    BorderStyle,
    Document,
    Footer,
    HeadingLevel,
    ImageRun,
    Packer,
    PageNumber,
    Paragraph,
    ShadingType,
    Table,
    TableCell,
    TableRow,
    TextRun,
    WidthType,
  } = docx;

  const theme = resolveThemeTokens(options.theme);
  const fontFamily =
    theme.id === "academic" || theme.id === "warm"
      ? "Songti SC"
      : "PingFang SC";
  const body = stripLeadingFrontmatter(String(article.body ?? "")).replace(
    /\r\n?/g,
    "\n",
  );

  const bib = String(article.bibliography ?? "").trim();
  const clusterRaws = extractMarkdownCitationClusters(body);
  const citationLabels = new Map<string, string>();
  let referencePlains: string[] = [];
  if (bib && clusterRaws.length > 0) {
    const formatted = formatStudioCitations(
      clusterRaws,
      bib,
      article.citationStyle,
    );
    clusterRaws.forEach((raw, idx) => {
      const label = formatted.labels[idx];
      if (label) citationLabels.set(raw, label);
    });
    referencePlains = formatted.referenceHtmls
      .map((r) => referenceEntryHtmlToPlainText(flattenReferenceEntryHtml(r.html)).trim())
      .filter(Boolean);
  }

  const ctx: DocxBuildCtx = {
    docx,
    theme,
    article,
    citationLabels,
    fontFamily,
  };

  const docChildren: Array<DocxParagraph | DocxTable> = [];
  const accentHex = hexColor(theme.accent);
  const textHex = hexColor(theme.text);
  const mutedHex = hexColor(theme.muted);
  const borderHex = hexColor(theme.border);
  const softBgHex = hexColor(theme.softBg, "F6FDF9");
  const quoteBgHex = hexColor(theme.quoteBg, "F5F7F6");
  const codeBgHex = hexColor(theme.codeBg, "1E222A");
  const codeTextHex = hexColor(theme.codeText, "ABB2BF");

  // Header metadata
  if (options.includeTitle !== false && article.title?.trim()) {
    docChildren.push(
      new Paragraph({
        heading: HeadingLevel.TITLE,
        spacing: { after: 140 },
        children: [
          new TextRun({
            text: article.title.trim(),
            font: fontFamily,
            bold: true,
            size: 40,
            color: textHex,
          }),
        ],
      }),
    );
  }

  const dateLabel = formatExportDateLabel(
    article.publishedAt ?? article.updatedAt,
  );
  const tags = (article.tags ?? []).map((t) => t.trim()).filter(Boolean);
  if (options.includeMeta !== false && (dateLabel || tags.length > 0)) {
    const metaText = [dateLabel, ...tags.map((t) => `#${t}`)]
      .filter(Boolean)
      .join("   ");
    docChildren.push(
      new Paragraph({
        spacing: { after: 180 },
        children: [
          new TextRun({
            text: metaText,
            font: fontFamily,
            size: 18,
            color: mutedHex,
          }),
        ],
      }),
    );
  }

  if (options.includeSummary !== false && article.summary?.trim()) {
    docChildren.push(
      new Paragraph({
        spacing: { after: 220 },
        indent: { left: 160, right: 120 },
        shading: { type: ShadingType.CLEAR, fill: quoteBgHex },
        border: {
          left: { color: accentHex, style: BorderStyle.SINGLE, size: 18, space: 10 },
        },
        children: [
          new TextRun({
            text: article.summary.trim(),
            font: fontFamily,
            italics: true,
            color: mutedHex,
            size: 21,
          }),
        ],
      }),
    );
  }

  const headingLevels = [
    HeadingLevel.HEADING_1,
    HeadingLevel.HEADING_2,
    HeadingLevel.HEADING_3,
    HeadingLevel.HEADING_4,
    HeadingLevel.HEADING_5,
    HeadingLevel.HEADING_6,
  ];
  const headingSizes = [34, 28, 25, 23, 22, 21];

  const lines = body.split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code / Mermaid / LaTeX
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const fence = fenceMatch[1] ?? "```";
      const fenceChar = fence[0] ?? "`";
      const lang = (fenceMatch[2] ?? "").trim().split(/\s+/)[0] ?? "";
      const blockLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const cur = lines[i] ?? "";
        if (new RegExp(`^ {0,3}${fenceChar}{${fence.length},}\\s*$`).test(cur)) {
          i += 1;
          break;
        }
        blockLines.push(cur);
        i += 1;
      }
      const rawCode = blockLines.join("\n");
      const lowerLang = lang.toLowerCase();
      if (lowerLang === "mermaid") {
        const visual = await rasterizeMermaidToPng(rawCode.trim());
        if (visual) {
          const dims = clampImageWidth(visual.width, visual.height, 540);
          docChildren.push(
            new Paragraph({
              alignment: AlignmentType.CENTER,
              spacing: { before: 140, after: 140 },
              children: [
                new ImageRun({
                  type: "png",
                  data: base64ToBytes(visual.pngBase64),
                  transformation: dims,
                }),
              ],
            }),
          );
          continue;
        }
      } else if (lowerLang === "latex" || lowerLang === "math") {
        const visual = await rasterizeBlockLatexToPng(rawCode.trim());
        if (visual) {
          const dims = clampImageWidth(visual.width, visual.height, 540);
          docChildren.push(
            new Paragraph({
              alignment: AlignmentType.CENTER,
              spacing: { before: 140, after: 140 },
              children: [
                new ImageRun({
                  type: "png",
                  data: base64ToBytes(visual.pngBase64),
                  transformation: dims,
                }),
              ],
            }),
          );
          continue;
        }
      }
      if (lang) {
        docChildren.push(
          new Paragraph({
            spacing: { before: 120, after: 0 },
            shading: { type: ShadingType.CLEAR, fill: hexColor(theme.codeHeaderBg, "282C34") },
            children: [
              new TextRun({
                text: ` ${lang}`,
                font: "Consolas",
                size: 16,
                color: "CBD5E1",
              }),
            ],
          }),
        );
      }
      const codeRuns: ParagraphChild[] = [];
      blockLines.forEach((codeLine, idx) => {
        codeRuns.push(
          new TextRun({
            text: codeLine || " ",
            font: "Consolas",
            size: 18,
            color: codeTextHex,
            break: idx > 0 ? 1 : undefined,
          }),
        );
      });
      docChildren.push(
        new Paragraph({
          spacing: { before: lang ? 0 : 120, after: 140 },
          shading: { type: ShadingType.CLEAR, fill: codeBgHex },
          indent: { left: 100, right: 100 },
          children: codeRuns,
        }),
      );
      continue;
    }

    // Block math `$$...$$`
    const trimmed = line.trim();
    if (trimmed.startsWith("$$")) {
      let tex = "";
      const single = /^\$\$(.+?)\$\$\s*$/.exec(trimmed);
      if (single?.[1]?.trim()) {
        tex = single[1].trim();
        i += 1;
      } else if (trimmed === "$$") {
        const mathLines: string[] = [];
        let j = i + 1;
        while (j < lines.length) {
          if ((lines[j] ?? "").trim() === "$$") {
            tex = mathLines.join("\n").trim();
            i = j + 1;
            break;
          }
          mathLines.push(lines[j] ?? "");
          j += 1;
        }
      }
      if (tex) {
        const visual = await rasterizeBlockLatexToPng(tex);
        if (visual) {
          const dims = clampImageWidth(visual.width, visual.height, 540);
          docChildren.push(
            new Paragraph({
              alignment: AlignmentType.CENTER,
              spacing: { before: 140, after: 140 },
              children: [
                new ImageRun({
                  type: "png",
                  data: base64ToBytes(visual.pngBase64),
                  transformation: dims,
                }),
              ],
            }),
          );
        } else {
          docChildren.push(
            new Paragraph({
              alignment: AlignmentType.CENTER,
              spacing: { before: 120, after: 120 },
              shading: { type: ShadingType.CLEAR, fill: softBgHex },
              children: [
                new TextRun({
                  text: tex,
                  font: "Cambria Math",
                  size: 21,
                  color: textHex,
                }),
              ],
            }),
          );
        }
        continue;
      }
    }

    // Horizontal rule
    if (/^ {0,3}(?:(\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/.test(line)) {
      docChildren.push(
        new Paragraph({
          spacing: { before: 120, after: 120 },
          border: {
            bottom: { color: borderHex, style: BorderStyle.SINGLE, size: 6, space: 1 },
          },
          children: [],
        }),
      );
      i += 1;
      continue;
    }

    // Heading
    const headingMatch = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/.exec(line);
    if (headingMatch) {
      const level = Math.min(6, Math.max(1, (headingMatch[1] ?? "#").length));
      const raw = (headingMatch[2] ?? "").replace(/(?:^|[ \t]+)#+[ \t]*$/, "").trim();
      const children = await buildInlineChildren(raw, ctx, {
        bold: true,
        color: level === 2 ? accentHex : textHex,
      });
      docChildren.push(
        new Paragraph({
          heading: headingLevels[level - 1],
          spacing: { before: level <= 2 ? 260 : 180, after: 110 },
          keepNext: true,
          children:
            children.length > 0
              ? children
              : [
                  new TextRun({
                    text: raw,
                    font: fontFamily,
                    bold: true,
                    size: headingSizes[level - 1],
                    color: level === 2 ? accentHex : textHex,
                  }),
                ],
        }),
      );
      i += 1;
      continue;
    }

    // Blockquote
    if (/^ {0,3}>/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i] ?? "")) {
        quoteLines.push((lines[i] ?? "").replace(/^ {0,3}> ?/, ""));
        i += 1;
      }
      const text = quoteLines.join(" ").trim();
      docChildren.push(
        new Paragraph({
          spacing: { before: 100, after: 120 },
          indent: { left: 160, right: 120 },
          shading: { type: ShadingType.CLEAR, fill: quoteBgHex },
          border: {
            left: {
              color: hexColor(theme.quoteBorder),
              style: BorderStyle.SINGLE,
              size: 16,
              space: 10,
            },
          },
          children: await buildInlineChildren(text, ctx, { color: mutedHex }),
        }),
      );
      continue;
    }

    // GFM Table
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      parseTableSeparatorLine(lines[i + 1] ?? "")
    ) {
      const headerCells = splitTableRow(line);
      const aligns = parseTableSeparatorLine(lines[i + 1] ?? "") ?? [];
      const bodyRows: string[][] = [];
      i += 2;
      while (i < lines.length && (lines[i] ?? "").includes("|") && (lines[i] ?? "").trim()) {
        bodyRows.push(splitTableRow(lines[i] ?? ""));
        i += 1;
      }
      const tableHeaderBg = hexColor(theme.tableHeaderBg, "F3F6F4");
      const stripeBg = hexColor(theme.tableStripeBg, "FAFCFB");
      const rows = [
        new TableRow({
          tableHeader: true,
          children: await Promise.all(
            headerCells.map(async (cell, colIdx) => {
              return new TableCell({
                shading: { type: ShadingType.CLEAR, fill: tableHeaderBg },
                children: [
                  new Paragraph({
                    alignment: mapTableAlign(aligns[colIdx] ?? "left", AlignmentType),
                    children: await buildInlineChildren(cell, ctx, { bold: true }),
                  }),
                ],
              });
            }),
          ),
        }),
        ...(await Promise.all(
          bodyRows.map(async (row, rowIdx) => {
            return new TableRow({
              children: await Promise.all(
                headerCells.map(async (_, colIdx) => {
                  return new TableCell({
                    shading:
                      rowIdx % 2 === 1
                        ? { type: ShadingType.CLEAR, fill: stripeBg }
                        : undefined,
                    children: [
                      new Paragraph({
                        alignment: mapTableAlign(
                          aligns[colIdx] ?? "left",
                          AlignmentType,
                        ),
                        children: await buildInlineChildren(
                          row[colIdx] ?? "",
                          ctx,
                        ),
                      }),
                    ],
                  });
                }),
              ),
            });
          }),
        )),
      ];
      docChildren.push(
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows,
        }),
      );
      docChildren.push(new Paragraph({ spacing: { after: 120 }, children: [] }));
      continue;
    }

    // List item (bullet / ordered / task)
    const bulletMatch = /^([ \t]*)[-*+][ \t]+(.*)$/.exec(line);
    const orderedMatch = /^([ \t]*)\d+[.)][ \t]+(.*)$/.exec(line);
    if (bulletMatch || orderedMatch) {
      const rawItem = (bulletMatch ? bulletMatch[2] : orderedMatch?.[2]) ?? "";
      const taskMatch = /^\[( |x|X)\][ \t]+(.*)$/.exec(rawItem);
      const itemText = taskMatch ? taskMatch[2] ?? "" : rawItem;
      const prefix = taskMatch
        ? taskMatch[1]?.toLowerCase() === "x"
          ? "☑ "
          : "☐ "
        : "";
      const children = await buildInlineChildren(`${prefix}${itemText}`, ctx);
      if (orderedMatch) {
        docChildren.push(
          new Paragraph({
            numbering: { reference: "ordered-list", level: 0 },
            spacing: { after: 60 },
            children,
          }),
        );
      } else {
        docChildren.push(
          new Paragraph({
            bullet: { level: 0 },
            spacing: { after: 60 },
            children,
          }),
        );
      }
      i += 1;
      continue;
    }

    // Standalone image paragraph
    const standaloneImg = /^!\[((?:\\.|[^\]])*)\]\(\s*<?([^\s)>]+)>?(?:\s+"((?:\\.|[^"])*)")?\s*\)\s*$/.exec(
      line.trim(),
    );
    if (standaloneImg) {
      const alt = stripMilkdownImageRatio(
        unescapeMarkdownText(standaloneImg[1] ?? ""),
      );
      const dest = standaloneImg[2] ?? "";
      const title = unescapeMarkdownText(standaloneImg[3] ?? "").trim();
      const caption = title || alt;
      const img = dest ? await loadImageForDocx(dest, article, 540) : null;
      if (img) {
        docChildren.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 120, after: caption ? 40 : 140 },
            children: [
              new ImageRun({
                type: img.type,
                data: img.bytes,
                transformation: { width: img.width, height: img.height },
                altText: caption
                  ? { title: caption, description: caption, name: caption }
                  : undefined,
              }),
            ],
          }),
        );
        if (caption) {
          docChildren.push(
            new Paragraph({
              alignment: AlignmentType.CENTER,
              spacing: { after: 140 },
              children: [
                new TextRun({
                  text: caption,
                  font: fontFamily,
                  size: 18,
                  color: mutedHex,
                }),
              ],
            }),
          );
        }
        i += 1;
        continue;
      }
    }

    // Standard paragraph
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i] ?? "";
      if (!cur.trim()) break;
      if (
        paraLines.length > 0 &&
        /^(?: {0,3}(?:`{3,}|~{3,}|#{1,6}[ \t]|>|[-*+][ \t]|\d+[.)][ \t])|\$\$)/.test(
          cur,
        )
      ) {
        break;
      }
      paraLines.push(cur.trimEnd());
      i += 1;
    }
    const paraText = paraLines.join(" ").trim();
    if (paraText) {
      docChildren.push(
        new Paragraph({
          spacing: { after: 140, line: 340 },
          children: await buildInlineChildren(paraText, ctx),
        }),
      );
    }
  }

  // References section
  if (options.includeReferences !== false && referencePlains.length > 0) {
    const refHeading =
      article.citationStyle === "gb-t-7714" || /[\u3400-\u9fff]/.test(body)
        ? "参考文献"
        : "References";
    docChildren.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 280, after: 120 },
        border: {
          top: { color: borderHex, style: BorderStyle.SINGLE, size: 6, space: 10 },
        },
        children: [
          new TextRun({
            text: refHeading,
            font: fontFamily,
            bold: true,
            size: 26,
            color: accentHex,
          }),
        ],
      }),
    );
    for (const refText of referencePlains) {
      docChildren.push(
        new Paragraph({
          spacing: { after: 80, line: 280 },
          children: [
            new TextRun({
              text: refText,
              font: fontFamily,
              size: 19,
              color: mutedHex,
            }),
          ],
        }),
      );
    }
  }

  const pageSize =
    options.pageSize === "Letter"
      ? { width: 12240, height: 15840 }
      : { width: 11906, height: 16838 };
  const footerText = String(options.footerText ?? "").trim();
  const includeFooter = Boolean(options.showPageNumbers !== false || footerText);

  const doc = new Document({
    numbering: {
      config: [
        {
          reference: "ordered-list",
          levels: [
            {
              level: 0,
              format: "decimal",
              text: "%1.",
              alignment: AlignmentType.START,
            },
          ],
        },
      ],
    },
    styles: {
      default: {
        document: {
          run: {
            font: fontFamily,
            size: 22,
            color: textHex,
          },
        },
      },
    },
    sections: [
      {
        properties: {
          page: {
            size: pageSize,
            margin: { top: 1080, bottom: 1080, left: 1080, right: 1080 },
          },
        },
        ...(includeFooter
          ? {
              footers: {
                default: new Footer({
                  children: [
                    new Paragraph({
                      alignment: AlignmentType.CENTER,
                      children: [
                        ...(footerText
                          ? [
                              new TextRun({
                                text: options.showPageNumbers !== false ? `${footerText}   ·   ` : footerText,
                                font: fontFamily,
                                size: 17,
                                color: mutedHex,
                              }),
                            ]
                          : []),
                        ...(options.showPageNumbers !== false
                          ? [
                              new TextRun({
                                children: [PageNumber.CURRENT, " / ", PageNumber.TOTAL_PAGES],
                                font: fontFamily,
                                size: 17,
                                color: mutedHex,
                              }),
                            ]
                          : []),
                      ],
                    }),
                  ],
                }),
              },
            }
          : {}),
        children: docChildren,
      },
    ],
  });

  return await Packer.toBase64String(doc);
}
