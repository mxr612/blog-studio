import type { Mermaid, MermaidConfig } from "mermaid";

export const MERMAID_LANGUAGE = "mermaid";

const FONT_FAMILY =
  'Inter, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", ui-sans-serif, system-ui, sans-serif';
const MAX_CACHE_ENTRIES = 64;

interface CachedDiagram {
  id: string;
  svg: string;
}

export function isMermaidLanguage(language: string): boolean {
  return language.trim().toLowerCase() === MERMAID_LANGUAGE;
}

export function isStudioDark(): boolean {
  return (
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("dark")
  );
}

export function getMermaidThemeConfig(isDark: boolean): MermaidConfig {
  return {
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    theme: "base",
    themeVariables: isDark
      ? {
          darkMode: true,
          fontFamily: FONT_FAMILY,
          background: "#141614",
          primaryColor: "#223029",
          primaryTextColor: "#ecece8",
          primaryBorderColor: "#8fc0a4",
          secondaryColor: "#212420",
          secondaryTextColor: "#ecece8",
          secondaryBorderColor: "#4a524c",
          tertiaryColor: "#1b1e1b",
          tertiaryTextColor: "#ecece8",
          tertiaryBorderColor: "#3a3f3a",
          lineColor: "#8fa899",
          textColor: "#ecece8",
          mainBkg: "#223029",
          nodeBorder: "#8fc0a4",
          clusterBkg: "#1b1e1b",
          clusterBorder: "#3a403b",
          edgeLabelBackground: "#1b1e1b",
        }
      : {
          darkMode: false,
          fontFamily: FONT_FAMILY,
          background: "#f7f7f5",
          primaryColor: "#edf3ef",
          primaryTextColor: "#181818",
          primaryBorderColor: "#315c4b",
          secondaryColor: "#f0f0ec",
          secondaryTextColor: "#181818",
          secondaryBorderColor: "#b8bdb7",
          tertiaryColor: "#ffffff",
          tertiaryTextColor: "#181818",
          tertiaryBorderColor: "#deded9",
          lineColor: "#4e6358",
          textColor: "#181818",
          mainBkg: "#edf3ef",
          nodeBorder: "#315c4b",
          clusterBkg: "#f7f7f5",
          clusterBorder: "#c9cdc8",
          edgeLabelBackground: "#f7f7f5",
        },
  };
}

export function encodeMermaidSource(source: string): string {
  return encodeURIComponent(source);
}

export function decodeMermaidSource(encoded: string): string {
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatErrorLine(error: unknown): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Mermaid diagram syntax error";
  const firstLine =
    raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "Mermaid diagram syntax error";
  return `Mermaid error: ${firstLine}`;
}

export function formatMermaidPreviewHtml(source: string, svg: string): string {
  return `<div class="mermaid-preview" data-mermaid-source="${encodeMermaidSource(source)}">${svg}</div>`;
}

export function formatMermaidErrorHtml(source: string, error: unknown): string {
  return `<div class="mermaid-preview-error" data-mermaid-source="${encodeMermaidSource(source)}">${escapeHtml(formatErrorLine(error))}</div>`;
}

let mermaidPromise: Promise<Mermaid> | null = null;
let configuredDark: boolean | null = null;
let renderCounter = 0;
let renderQueue: Promise<unknown> = Promise.resolve();
const diagramCache = new Map<string, CachedDiagram>();

function nextRenderId(): string {
  return `mmd-studio-${++renderCounter}-x`;
}

function cacheKey(source: string, isDark: boolean): string {
  return `${isDark ? "dark" : "light"}:${source}`;
}

function readCachedSvg(source: string, isDark: boolean): string | null {
  const key = cacheKey(source, isDark);
  const entry = diagramCache.get(key);
  if (!entry) return null;
  diagramCache.delete(key);
  diagramCache.set(key, entry);
  return entry.svg.replaceAll(entry.id, nextRenderId());
}

function writeCachedSvg(
  source: string,
  isDark: boolean,
  id: string,
  svg: string,
) {
  const key = cacheKey(source, isDark);
  if (diagramCache.has(key)) {
    diagramCache.delete(key);
  } else if (diagramCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = diagramCache.keys().next().value;
    if (oldest !== undefined) diagramCache.delete(oldest);
  }
  diagramCache.set(key, { id, svg });
}

export function getCachedMermaidPreviewHtml(
  source: string,
  isDark: boolean,
): string | null {
  const svg = readCachedSvg(source, isDark);
  return svg ? formatMermaidPreviewHtml(source, svg) : null;
}

function loadMermaid(): Promise<Mermaid> {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid")
      .then((mod) => mod.default)
      .catch((error) => {
        mermaidPromise = null;
        throw error;
      });
  }
  return mermaidPromise;
}

function cleanupMermaidTempNodes(id: string) {
  if (typeof document === "undefined") return;
  document.getElementById(id)?.remove();
  document.getElementById(`d${id}`)?.remove();
}

export async function renderMermaidSvg(
  source: string,
  isDark: boolean,
): Promise<string> {
  const cached = readCachedSvg(source, isDark);
  if (cached) return cached;

  const task = renderQueue.then(async () => {
    const rechecked = readCachedSvg(source, isDark);
    if (rechecked) return rechecked;

    const mermaid = await loadMermaid();
    if (configuredDark !== isDark) {
      mermaid.initialize(getMermaidThemeConfig(isDark));
      configuredDark = isDark;
    }
    const id = nextRenderId();
    try {
      const { svg } = await mermaid.render(id, source);
      writeCachedSvg(source, isDark, id, svg);
      return svg;
    } finally {
      cleanupMermaidTempNodes(id);
    }
  });
  renderQueue = task.catch(() => {});
  return task;
}

export async function refreshMermaidPreviewsIn(
  container: HTMLElement | null,
  isDark: boolean,
  isCancelled?: () => boolean,
): Promise<void> {
  if (!container) return;
  const previews = [
    ...container.querySelectorAll<HTMLElement>(
      ".mermaid-preview[data-mermaid-source], .mermaid-preview-error[data-mermaid-source]",
    ),
  ];
  for (const el of previews) {
    if (isCancelled?.()) return;
    const encoded = el.getAttribute("data-mermaid-source");
    if (!encoded) continue;
    const source = decodeMermaidSource(encoded);
    if (!source.trim()) continue;
    try {
      const svg = await renderMermaidSvg(source, isDark);
      if (isCancelled?.() || !el.isConnected) return;
      if (el.classList.contains("mermaid-preview-error")) {
        el.className = "mermaid-preview";
      }
      el.innerHTML = svg;
    } catch (error) {
      if (isCancelled?.() || !el.isConnected) return;
      el.className = "mermaid-preview-error";
      el.textContent = formatErrorLine(error);
    }
  }
}
