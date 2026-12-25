import type { WechatThemeId } from "./site-utils.mjs";

export interface WechatThemeTokens {
  id: WechatThemeId;
  name: string;
  accent: string;
  text: string;
  muted: string;
  border: string;
  softBg: string;
  quoteBg: string;
  quoteBorder: string;
  inlineCodeBg: string;
  inlineCodeText: string;
  codeBg: string;
  codeHeaderBg: string;
  codeText: string;
  codeKeyword: string;
  codeString: string;
  codeComment: string;
  codeNumber: string;
  tableHeaderBg: string;
  tableStripeBg: string;
  h2Variant: "bar" | "border" | "pill" | "underline";
}

export const WECHAT_THEME_STYLES: Readonly<Record<WechatThemeId, WechatThemeTokens>>;

export function stripLeadingFrontmatter(markdown: string): string;

export function unescapeMarkdownText(text: string): string;

export function stripMilkdownImageRatio(rawAlt: string | null | undefined): string;

export function canRenderInlineLatexAsHtml(expr: string): boolean;

export function extractWechatRenderAssets(markdown: string): {
  images: Array<{ rawSrc: string; alt: string }>;
  blockLatex: string[];
  inlineLatex: string[];
  mermaidBlocks: string[];
};

export interface WechatRenderOptions {
  theme?: WechatThemeId | string;
  footnoteLinks?: boolean;
  imageUrlMap?: Record<string, string> | Map<string, string>;
  visualMap?:
    | Record<
        string,
        | { src: string; width?: number; height?: number; baselineOffset?: number }
        | { html: string }
      >
    | Map<
        string,
        | { src: string; width?: number; height?: number; baselineOffset?: number }
        | { html: string }
      >;
  citationLabels?: Map<string, string> | ((raw: string) => string);
  referencesHtml?: string[];
  referencesHeading?: string;
  title?: string;
  includeTitleHeading?: boolean;
}

export interface WechatRenderResult {
  html: string;
  plainText: string;
  footnotes: Array<{ index: number; label: string; url: string }>;
  imageUrls: string[];
  theme: WechatThemeId;
}

export function renderWechatArticleHtml(
  markdown: string,
  options?: WechatRenderOptions,
): WechatRenderResult;
