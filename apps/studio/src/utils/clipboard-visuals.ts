import { renderMermaidSvg } from "./mermaid";

export interface RasterizedVisual {
  dataUrl: string;
  pngBase64: string;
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
  kind: "latex" | "mermaid",
  source: string,
): string {
  return `${kind}:${source.replace(/\r\n?/g, "\n").trim()}`;
}

export function getCachedVisual(
  kind: "latex" | "mermaid",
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
  } = {},
): Promise<RasterizedVisual | null> {
  if (typeof document === "undefined" || typeof Image === "undefined") {
    return null;
  }
  const scale = options.scale ?? DEFAULT_RETINA_SCALE;
  const padX = options.padX ?? 0;
  const padY = options.padY ?? 0;
  const totalWidth = clampDim(width + padX * 2, 16, 1800);
  const totalHeight = clampDim(height + padY * 2, 16, 2600);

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

export async function rasterizeBlockLatexToPng(
  latex: string,
): Promise<RasterizedVisual | null> {
  const normalized = latex.replace(/\r\n?/g, "\n").trim();
  if (!normalized || typeof document === "undefined") return null;

  const key = visualCacheKey("latex", normalized);
  const cached = readLru(visualCache, key);
  if (cached) return cached;

  let container: HTMLDivElement | null = null;
  try {
    const [{ default: katex }, { getInlinedKatexCss }] = await Promise.all([
      import("katex"),
      import("./katex-inline-css"),
    ]);
    if (document.fonts?.ready) {
      await document.fonts.ready.catch(() => {});
    }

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
      "font-size:16px",
      "line-height:1.5",
      "padding:12px 16px",
      "display:inline-block",
      "width:max-content",
      "max-width:960px",
      "box-sizing:border-box",
    ].join(";");

    const inner = document.createElement("div");
    container.appendChild(inner);
    document.body.appendChild(container);

    katex.render(normalized, inner, {
      displayMode: true,
      output: "html",
      throwOnError: false,
    });

    const displayEl = inner.querySelector<HTMLElement>(".katex-display");
    if (displayEl) {
      displayEl.style.margin = "0";
    }

    const baseRect = container.getBoundingClientRect();
    let maxRight = baseRect.right;
    let maxBottom = baseRect.bottom;
    let minLeft = baseRect.left;
    let minTop = baseRect.top;
    for (const el of inner.querySelectorAll("*")) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 && r.height <= 0) continue;
      if (r.left < minLeft) minLeft = r.left;
      if (r.top < minTop) minTop = r.top;
      if (r.right > maxRight) maxRight = r.right;
      if (r.bottom > maxBottom) maxBottom = r.bottom;
    }

    const width = clampDim(
      Math.max(baseRect.width, maxRight - minLeft + 8),
      16,
      1600,
    );
    const height = clampDim(
      Math.max(baseRect.height, maxBottom - minTop + 8),
      16,
      2400,
    );

    const serializedInner = new XMLSerializer().serializeToString(inner);
    const css = `${getInlinedKatexCss()}
.katex-copy-root{margin:0;padding:12px 16px;background:#ffffff;color:#181818;font-family:Inter,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",ui-sans-serif,system-ui,sans-serif;font-size:16px;line-height:1.5;display:inline-block;box-sizing:border-box;width:100%;height:100%;}
.katex-copy-root .katex-display{margin:0 !important;}`;

    const svgXml = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
      `<style><![CDATA[${css.replaceAll("]]>", "]]&gt;")}]]></style>`,
      `<rect width="100%" height="100%" fill="#ffffff"/>`,
      `<foreignObject x="0" y="0" width="${width}" height="${height}">`,
      `<div xmlns="http://www.w3.org/1999/xhtml" class="katex-copy-root">${serializedInner}</div>`,
      `</foreignObject>`,
      `</svg>`,
    ].join("");

    const rendered = await svgTextToPng(svgXml, width, height, {
      background: "#ffffff",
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
