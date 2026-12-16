import { renderMermaidSvg } from "./mermaid";

export interface RasterizedVisual {
  dataUrl: string;
  pngBase64: string;
  width: number;
  height: number;
  baselineOffset?: number;
}

export interface VisibleInkBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

const MAX_CACHE_ENTRIES = 64;
const MAX_INLINE_IMAGE_BYTES = 5 * 1024 * 1024;
const DEFAULT_RETINA_SCALE = 2;

const visualCache = new Map<string, RasterizedVisual>();
const localImageCache = new Map<string, string>();

function readLru<T>(cache: Map<string, T>, key: string): T | null {
  const value = cache.get(key);
  if (value === undefined) return null;
  cache.delete(key);
  cache.set(key, value);
  return value;
}

function writeLru<T>(cache: Map<string, T>, key: string, value: T) {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

export function visualCacheKey(
  kind: "latex" | "latex-inline" | "mermaid",
  source: string,
): string {
  return `${kind}:${source.replace(/\r\n?/g, "\n").trim()}`;
}

export function getCachedVisual(
  kind: "latex" | "latex-inline" | "mermaid",
  source: string,
): RasterizedVisual | null {
  return readLru(visualCache, visualCacheKey(kind, source));
}

export function getCachedLocalImage(assetUrl: string): string | null {
  return readLru(localImageCache, assetUrl);
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    parts.push(String.fromCharCode(...chunk));
  }
  return btoa(parts.join(""));
}

export function utf8ToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

function clampDim(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.ceil(value)));
}

function parseNumericAttr(raw: string | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.endsWith("%")) return null;
  const match = /^(\d+(?:\.\d+)?)(?:px)?$/i.exec(trimmed);
  if (!match?.[1]) return null;
  const num = Number(match[1]);
  return Number.isFinite(num) && num > 0 ? num : null;
}

async function svgTextToPng(
  svgXml: string,
  width: number,
  height: number,
  options: {
    background?: string;
    padX?: number;
    padY?: number;
    scale?: number;
    minWidth?: number;
    minHeight?: number;
  } = {},
): Promise<RasterizedVisual | null> {
  if (typeof document === "undefined" || typeof Image === "undefined") {
    return null;
  }
  const scale = options.scale ?? DEFAULT_RETINA_SCALE;
  const padX = options.padX ?? 0;
  const padY = options.padY ?? 0;
  const totalWidth = clampDim(width + padX * 2, options.minWidth ?? 16, 1800);
  const totalHeight = clampDim(
    height + padY * 2,
    options.minHeight ?? 16,
    2600,
  );

  try {
    const svgDataUrl = `data:image/svg+xml;base64,${utf8ToBase64(svgXml)}`;
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("SVG rasterization failed"));
      img.src = svgDataUrl;
    });

    const canvas = document.createElement("canvas");
    canvas.width = Math.round(totalWidth * scale);
    canvas.height = Math.round(totalHeight * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    ctx.scale(scale, scale);
    if (options.background) {
      ctx.fillStyle = options.background;
      ctx.fillRect(0, 0, totalWidth, totalHeight);
    }
    ctx.drawImage(img, padX, padY, width, height);

    const dataUrl = canvas.toDataURL("image/png");
    const prefix = "data:image/png;base64,";
    if (!dataUrl.startsWith(prefix)) return null;
    return {
      dataUrl,
      pngBase64: dataUrl.slice(prefix.length),
      width: totalWidth,
      height: totalHeight,
    };
  } catch {
    return null;
  }
}

const OVERFLOW_CLIP_VALUES = new Set(["hidden", "clip", "scroll", "auto"]);

function defaultGetComputedStyle(el: Element): {
  display?: string;
  visibility?: string;
  overflow?: string;
  overflowX?: string;
  overflowY?: string;
  borderTopWidth?: string;
  borderTopStyle?: string;
  borderRightWidth?: string;
  borderRightStyle?: string;
  borderBottomWidth?: string;
  borderBottomStyle?: string;
  borderLeftWidth?: string;
  borderLeftStyle?: string;
} {
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    return window.getComputedStyle(el);
  }
  return {};
}

function hasVisibleElementBorder(
  cs: ReturnType<typeof defaultGetComputedStyle>,
): boolean {
  const edges: Array<[string | undefined, string | undefined]> = [
    [cs.borderTopWidth, cs.borderTopStyle],
    [cs.borderRightWidth, cs.borderRightStyle],
    [cs.borderBottomWidth, cs.borderBottomStyle],
    [cs.borderLeftWidth, cs.borderLeftStyle],
  ];
  return edges.some(([w, s]) => {
    if (!s || s === "none" || s === "hidden") return false;
    const px = Number.parseFloat(w ?? "0");
    return Number.isFinite(px) && px > 0;
  });
}

function hasDirectTextContent(el: Element): boolean {
  for (let i = 0; i < el.childNodes.length; i += 1) {
    const node = el.childNodes[i];
    if (node && node.nodeType === 3 && (node.textContent ?? "").trim()) {
      return true;
    }
  }
  return false;
}

/**
 * Measure the visible bounding box of a DOM subtree while respecting ancestor
 * `overflow: hidden|clip|scroll|auto` containers (such as KaTeX `.hide-tail` around
 * wide `400em` stretcher `<svg>` elements inside `\sqrt{...}`).
 */
export function measureVisibleInkBounds(
  rootEl: Element,
  getStyle: (el: Element) => ReturnType<typeof defaultGetComputedStyle> = defaultGetComputedStyle,
): VisibleInkBounds {
  let minLeft = Infinity;
  let minTop = Infinity;
  let maxRight = -Infinity;
  let maxBottom = -Infinity;
  let hasInk = false;

  const addBox = (l: number, t: number, r: number, b: number) => {
    if (r > l && b > t) {
      if (l < minLeft) minLeft = l;
      if (t < minTop) minTop = t;
      if (r > maxRight) maxRight = r;
      if (b > maxBottom) maxBottom = b;
      hasInk = true;
    }
  };

  const visit = (
    el: Element,
    clip: { left: number; top: number; right: number; bottom: number },
  ) => {
    if (el.classList?.contains("katex-mathml")) return;
    const cs = getStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return;

    const r = el.getBoundingClientRect();
    const visLeft = Math.max(r.left, clip.left);
    const visTop = Math.max(r.top, clip.top);
    const visRight = Math.min(r.right, clip.right);
    let visBottom = Math.min(r.bottom, clip.bottom);

    const tag = el.tagName.toLowerCase();
    if (tag === "svg") {
      addBox(visLeft, visTop, visRight, visBottom);
      return;
    }

    const visibleBorder = hasVisibleElementBorder(cs);
    if (visibleBorder && r.width > 0 && r.height === 0) {
      visBottom = Math.min(r.top + 1, clip.bottom);
    }

    if (el.children.length === 0 || visibleBorder || hasDirectTextContent(el)) {
      addBox(visLeft, visTop, visRight, visBottom);
    }

    const clipX =
      OVERFLOW_CLIP_VALUES.has(cs.overflowX ?? "") ||
      OVERFLOW_CLIP_VALUES.has(cs.overflow ?? "");
    const clipY =
      OVERFLOW_CLIP_VALUES.has(cs.overflowY ?? "") ||
      OVERFLOW_CLIP_VALUES.has(cs.overflow ?? "");
    const nextClip =
      clipX || clipY
        ? {
            left: clipX ? Math.max(clip.left, r.left) : clip.left,
            top: clipY ? Math.max(clip.top, r.top) : clip.top,
            right: clipX ? Math.min(clip.right, r.right) : clip.right,
            bottom: clipY ? Math.min(clip.bottom, r.bottom) : clip.bottom,
          }
        : clip;

    if (nextClip.right <= nextClip.left || nextClip.bottom <= nextClip.top) {
      return;
    }

    for (let i = 0; i < el.children.length; i += 1) {
      const child = el.children[i];
      if (child) visit(child, nextClip);
    }
  };

  visit(rootEl, {
    left: -Infinity,
    top: -Infinity,
    right: Infinity,
    bottom: Infinity,
  });

  if (!hasInk) {
    const base = rootEl.getBoundingClientRect();
    return {
      left: base.left,
      top: base.top,
      right: base.right,
      bottom: base.bottom,
      width: Math.max(0, base.width),
      height: Math.max(0, base.height),
    };
  }

  return {
    left: minLeft,
    top: minTop,
    right: maxRight,
    bottom: maxBottom,
    width: Math.max(0, maxRight - minLeft),
    height: Math.max(0, maxBottom - minTop),
  };
}

let katexMeasureStyleChecked = false;

function ensureKatexMeasurementStyle(
  katexRoot: HTMLElement,
  inlinedCss: string,
): void {
  if (typeof document === "undefined" || katexMeasureStyleChecked) return;
  katexMeasureStyleChecked = true;
  if (document.querySelector('style[data-blog-studio-katex-measure="1"]')) {
    return;
  }
  const computed = window.getComputedStyle(katexRoot);
  if (/katex/i.test(computed.fontFamily ?? "")) return;
  const styleEl = document.createElement("style");
  styleEl.setAttribute("data-blog-studio-katex-measure", "1");
  styleEl.textContent = inlinedCss;
  document.head.appendChild(styleEl);
}

async function rasterizeLatexToPng(
  latex: string,
  options: { displayMode: boolean },
): Promise<RasterizedVisual | null> {
  const normalized = latex.replace(/\r\n?/g, "\n").trim();
  if (!normalized || typeof document === "undefined") return null;

  const displayMode = options.displayMode;
  const cacheKind = displayMode ? "latex" : "latex-inline";
  const key = visualCacheKey(cacheKind, normalized);
  const cached = readLru(visualCache, key);
  if (cached) return cached;

  const fontSize = displayMode ? 16 : 15.5;
  const padX = displayMode ? 12 : 2;
  const padY = displayMode ? 8 : 2;
  const minW = displayMode ? 24 : 10;
  const minH = displayMode ? 20 : 14;

  let container: HTMLDivElement | null = null;
  try {
    const [{ default: katex }, { getInlinedKatexCss }] = await Promise.all([
      import("katex"),
      import("./katex-inline-css"),
    ]);
    const inlinedKatexCss = getInlinedKatexCss();

    container = document.createElement("div");
    container.style.cssText = [
      "position:fixed",
      "left:-100000px",
      "top:0",
      "visibility:hidden",
      "pointer-events:none",
      "background:#ffffff",
      "color:#181818",
      'font-family:Inter,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",ui-sans-serif,system-ui,sans-serif',
      `font-size:${fontSize}px`,
      "line-height:1.5",
      "display:inline-block",
      "width:max-content",
      ...(displayMode ? ["max-width:960px"] : []),
      "box-sizing:border-box",
    ].join(";");

    let baselineProbe: HTMLSpanElement | null = null;
    const inner = document.createElement(displayMode ? "div" : "span");
    if (!displayMode) {
      inner.style.display = "inline-block";
      baselineProbe = document.createElement("span");
      baselineProbe.style.cssText =
        "display:inline-block;width:0;height:0;vertical-align:baseline;";
      container.appendChild(baselineProbe);
    }
    container.appendChild(inner);
    document.body.appendChild(container);

    katex.render(normalized, inner, {
      displayMode,
      output: "html",
      throwOnError: false,
    });

    const displayEl = inner.querySelector<HTMLElement>(".katex-display");
    if (displayEl) {
      displayEl.style.margin = "0";
    }

    const katexRoot = inner.querySelector<HTMLElement>(".katex") ?? inner;
    ensureKatexMeasurementStyle(katexRoot, inlinedKatexCss);
    void katexRoot.offsetWidth;
    if (document.fonts?.ready) {
      await document.fonts.ready.catch(() => {});
    }
    const katexRect = katexRoot.getBoundingClientRect();
    const ink = measureVisibleInkBounds(katexRoot);

    const contentW = Math.max(1, Math.ceil(ink.width) + 3);
    const contentH = Math.max(1, Math.ceil(ink.height) + 1);
    const width = clampDim(contentW + padX * 2, minW, 1600);
    const height = clampDim(contentH + padY * 2, minH, 2400);

    const offsetLeft = Math.round(padX + (katexRect.left - ink.left));
    const offsetTop = Math.round(padY + (katexRect.top - ink.top));
    const wrapW = Math.max(width, Math.ceil(katexRect.width) + 32);

    let baselineOffset: number | undefined;
    if (baselineProbe) {
      const probeRect = baselineProbe.getBoundingClientRect();
      baselineOffset = ink.bottom + padY - probeRect.bottom;
    }

    const serializedKatex = new XMLSerializer().serializeToString(katexRoot);
    const css = `${inlinedKatexCss}
.katex-copy-root{position:relative;margin:0;padding:0;background:#ffffff;color:#181818;font-family:Inter,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",ui-sans-serif,system-ui,sans-serif;font-size:${fontSize}px;line-height:1.5;box-sizing:border-box;width:${width}px;height:${height}px;overflow:hidden;}`;

    const svgXml = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
      `<style><![CDATA[${css.replaceAll("]]>", "]]&gt;")}]]></style>`,
      `<rect width="100%" height="100%" fill="#ffffff"/>`,
      `<foreignObject x="0" y="0" width="${width}" height="${height}">`,
      `<div xmlns="http://www.w3.org/1999/xhtml" class="katex-copy-root"><div style="position:absolute;left:${offsetLeft}px;top:${offsetTop}px;width:${wrapW}px;white-space:nowrap;">${serializedKatex}</div></div>`,
      `</foreignObject>`,
      `</svg>`,
    ].join("");

    const rendered = await svgTextToPng(svgXml, width, height, {
      background: "#ffffff",
      scale: DEFAULT_RETINA_SCALE,
      minWidth: minW,
      minHeight: minH,
    });
    if (rendered) {
      if (baselineOffset !== undefined) {
        rendered.baselineOffset = baselineOffset;
      }
      writeLru(visualCache, key, rendered);
    }
    return rendered;
  } catch {
    return null;
  } finally {
    container?.remove();
  }
}

export async function rasterizeBlockLatexToPng(
  latex: string,
): Promise<RasterizedVisual | null> {
  return rasterizeLatexToPng(latex, { displayMode: true });
}

export async function rasterizeInlineLatexToPng(
  latex: string,
): Promise<RasterizedVisual | null> {
  return rasterizeLatexToPng(latex, { displayMode: false });
}

export async function rasterizeMermaidToPng(
  source: string,
): Promise<RasterizedVisual | null> {
  const normalized = source.replace(/\r\n?/g, "\n").trim();
  if (!normalized || typeof document === "undefined") return null;

  const key = visualCacheKey("mermaid", normalized);
  const cached = readLru(visualCache, key);
  if (cached) return cached;

  let container: HTMLDivElement | null = null;
  try {
    const svgMarkup = await renderMermaidSvg(normalized, false);
    container = document.createElement("div");
    container.style.cssText =
      "position:fixed;left:-100000px;top:0;visibility:hidden;pointer-events:none;";
    container.innerHTML = svgMarkup;
    document.body.appendChild(container);

    const svgEl = container.querySelector("svg");
    if (!svgEl) return null;

    let rawWidth: number | null = null;
    let rawHeight: number | null = null;
    const viewBox = svgEl.getAttribute("viewBox");
    if (viewBox) {
      const parts = viewBox
        .trim()
        .split(/[\s,]+/)
        .map((n) => Number(n));
      if (
        parts.length === 4 &&
        Number.isFinite(parts[2]) &&
        Number.isFinite(parts[3]) &&
        (parts[2] ?? 0) > 0 &&
        (parts[3] ?? 0) > 0
      ) {
        rawWidth = parts[2]!;
        rawHeight = parts[3]!;
      }
    }
    if (rawWidth === null || rawHeight === null) {
      const attrW = parseNumericAttr(svgEl.getAttribute("width"));
      const attrH = parseNumericAttr(svgEl.getAttribute("height"));
      if (attrW && attrH) {
        rawWidth = attrW;
        rawHeight = attrH;
      }
    }
    if (rawWidth === null || rawHeight === null) {
      const rect = svgEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        rawWidth = rect.width;
        rawHeight = rect.height;
      }
    }

    const baseW = rawWidth ?? 480;
    const baseH = rawHeight ?? 320;
    const downscale = Math.min(1600 / baseW, 2400 / baseH, 1);
    const svgW = clampDim(baseW * downscale, 16, 1600);
    const svgH = clampDim(baseH * downscale, 16, 2400);

    svgEl.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    svgEl.setAttribute("width", String(svgW));
    svgEl.setAttribute("height", String(svgH));
    svgEl.style.width = "";
    svgEl.style.maxWidth = "";
    svgEl.style.height = "";

    const serializedSvg = new XMLSerializer().serializeToString(svgEl);
    const rendered = await svgTextToPng(serializedSvg, svgW, svgH, {
      background: "#f7f7f5",
      padX: 12,
      padY: 12,
      scale: DEFAULT_RETINA_SCALE,
    });
    if (rendered) {
      writeLru(visualCache, key, rendered);
    }
    return rendered;
  } catch {
    return null;
  } finally {
    container?.remove();
  }
}

export async function inlineLocalImageToDataUrl(
  assetUrl: string,
): Promise<string | null> {
  if (!assetUrl || !assetUrl.startsWith("studio-asset://")) return null;
  const cached = readLru(localImageCache, assetUrl);
  if (cached) return cached;
  if (typeof fetch === "undefined") return null;

  try {
    const res = await fetch(assetUrl);
    if (!res.ok) return null;
    const contentType =
      res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ??
      "";
    if (!contentType.startsWith("image/")) return null;
    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > MAX_INLINE_IMAGE_BYTES) {
      return null;
    }
    const dataUrl = `data:${contentType};base64,${bytesToBase64(new Uint8Array(buf))}`;
    writeLru(localImageCache, assetUrl, dataUrl);
    return dataUrl;
  } catch {
    return null;
  }
}
