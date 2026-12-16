import {
  canRenderInlineLatexAsHtml,
  extractWechatRenderAssets,
  renderWechatArticleHtml,
  stripLeadingFrontmatter,
  type WechatRenderResult,
} from "@mxr612/blog-cli/wechat-render";
import type { WechatThemeId } from "../types/studio";
import { flattenReferenceEntryHtml, formatStudioCitations } from "./citations";
import { isLocalRelativeImageUrl } from "./clipboard-serializer";
import {
  inlineLocalImageToDataUrl,
  rasterizeBlockLatexToPng,
  rasterizeInlineLatexToPng,
  rasterizeMermaidToPng,
} from "./clipboard-visuals";

export interface RenderStudioWechatOptions {
  title?: string;
  body: string;
  bibliography?: string | null;
  citationStyle?: string | null;
  referencesHeading?: string;
  baseUrl?: string | null;
  theme?: WechatThemeId;
  footnoteLinks?: boolean;
  includeTitleHeading?: boolean;
  inlineLocalImages?: boolean;
}

function decodeSegmentSafe(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function toStudioAssetUrl(rawPath: string): string | null {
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

function extractCitationClusterRaws(markdown: string): string[] {
  const body = stripLeadingFrontmatter(markdown);
  const clusters: string[] = [];
  let fence: { char: string; count: number } | null = null;
  for (const line of body.split("\n")) {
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
        continue;
      }
      if (fence.char === char && count >= fence.count && tail === "") {
        fence = null;
      }
      continue;
    }
    if (fence) continue;
    const withoutCode = line.replace(/`+[^`]*`+/g, "");
    const re = /\[(@[^\]\n]+)\](?!\()/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(withoutCode)) !== null) {
      if (m[1]) {
        clusters.push(m[1]);
      }
    }
  }
  return clusters;
}

/**
 * Render a Studio post into WeChat inline-CSS HTML, rasterizing block LaTeX &
 * Mermaid diagrams via Canvas PNGs and formatting BibTeX citations.
 */
export async function renderStudioPostForWechat(
  options: RenderStudioWechatOptions,
): Promise<WechatRenderResult> {
  const body = String(options.body ?? "");
  const assets = extractWechatRenderAssets(body);

  const visualMap = new Map<
    string,
    { src: string; width?: number; height?: number; baselineOffset?: number }
  >();
  const complexInlineLatex = assets.inlineLatex.filter(
    (tex) => !canRenderInlineLatexAsHtml(tex),
  );
  await Promise.all([
    ...assets.blockLatex.map(async (tex) => {
      const png = await rasterizeBlockLatexToPng(tex);
      if (png) {
        visualMap.set(`latex:${tex}`, {
          src: png.dataUrl,
          width: png.width,
          height: png.height,
        });
      }
    }),
    ...complexInlineLatex.map(async (tex) => {
      const png = await rasterizeInlineLatexToPng(tex);
      if (png) {
        visualMap.set(`latex-inline:${tex}`, {
          src: png.dataUrl,
          width: png.width,
          height: png.height,
          baselineOffset: png.baselineOffset,
        });
      }
    }),
    ...assets.mermaidBlocks.map(async (diagram) => {
      const png = await rasterizeMermaidToPng(diagram);
      if (png) {
        visualMap.set(`mermaid:${diagram}`, {
          src: png.dataUrl,
          width: png.width,
          height: png.height,
        });
      }
    }),
  ]);

  const imageUrlMap = new Map<string, string>();
  const baseUrl = options.baseUrl?.trim() || "";
  await Promise.all(
    assets.images.map(async ({ rawSrc }) => {
      const trimmed = rawSrc.trim();
      if (!trimmed) return;
      if (trimmed.startsWith("/uploads/") && baseUrl) {
        imageUrlMap.set(trimmed, `${baseUrl.replace(/\/+$/, "")}${trimmed}`);
        return;
      }
      if (options.inlineLocalImages !== false) {
        const assetUrl = toStudioAssetUrl(trimmed);
        if (assetUrl) {
          const dataUrl = await inlineLocalImageToDataUrl(assetUrl);
          imageUrlMap.set(trimmed, dataUrl || assetUrl);
        }
      }
    }),
  );

  let citationLabels: Map<string, string> | undefined;
  let referencesHtml: string[] | undefined;
  const bib = String(options.bibliography ?? "").trim();
  const clusterRaws = extractCitationClusterRaws(body);
  if (bib && clusterRaws.length > 0) {
    const formatted = formatStudioCitations(
      clusterRaws,
      bib,
      options.citationStyle,
    );
    citationLabels = new Map<string, string>();
    clusterRaws.forEach((raw, idx) => {
      const label = formatted.labels[idx];
      if (label) {
        citationLabels!.set(raw, label);
      }
    });
    if (formatted.referenceHtmls.length > 0) {
      referencesHtml = formatted.referenceHtmls
        .map((r) => flattenReferenceEntryHtml(r.html))
        .filter(Boolean);
    }
  }

  return renderWechatArticleHtml(body, {
    theme: options.theme ?? "classic",
    footnoteLinks: options.footnoteLinks ?? true,
    imageUrlMap,
    visualMap,
    citationLabels,
    referencesHtml,
    referencesHeading: options.referencesHeading ?? "参考文献",
    title: options.title,
    includeTitleHeading: options.includeTitleHeading ?? false,
  });
}
