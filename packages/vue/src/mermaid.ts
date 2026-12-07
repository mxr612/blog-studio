import type { Mermaid, MermaidConfig } from "mermaid";

const FONT_FAMILY =
  'Inter, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", ui-sans-serif, system-ui, sans-serif';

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

let mermaidPromise: Promise<Mermaid> | null = null;
let configuredDark: boolean | null = null;
let renderCounter = 0;
let renderQueue: Promise<unknown> = Promise.resolve();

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

async function renderMermaidSvg(source: string, isDark: boolean) {
  const task = renderQueue.then(async () => {
    const mermaid = await loadMermaid();
    if (configuredDark !== isDark) {
      mermaid.initialize(getMermaidThemeConfig(isDark));
      configuredDark = isDark;
    }
    const id = `mmd-site-${++renderCounter}-x`;
    try {
      return await mermaid.render(id, source);
    } finally {
      cleanupMermaidTempNodes(id);
    }
  });
  renderQueue = task.catch(() => {});
  return task;
}

export async function renderMermaidBlocks(
  container: HTMLElement | null,
  isDark: boolean,
  isCancelled?: () => boolean,
): Promise<void> {
  if (!container) return;
  const blocks = [...container.querySelectorAll<HTMLElement>(".mermaid-block")];
  if (blocks.length === 0) return;

  const themeKey = isDark ? "dark" : "light";

  for (const block of blocks) {
    if (isCancelled?.()) return;

    const source =
      block.querySelector("code.language-mermaid")?.textContent ?? "";
    if (!source.trim()) continue;

    if (
      block.dataset.mermaidState === "rendered" &&
      block.dataset.mermaidTheme === themeKey &&
      block.querySelector(".mermaid-diagram svg")
    ) {
      continue;
    }

    try {
      const { svg, bindFunctions } = await renderMermaidSvg(source, isDark);
      if (isCancelled?.() || !block.isConnected) return;

      block.querySelector(".mermaid-error")?.remove();
      let diagram = block.querySelector<HTMLElement>(".mermaid-diagram");
      if (!diagram) {
        diagram = block.ownerDocument.createElement("div");
        diagram.className = "mermaid-diagram";
        block.prepend(diagram);
      }
      diagram.innerHTML = svg;
      bindFunctions?.(diagram);
      block.dataset.mermaidState = "rendered";
      block.dataset.mermaidTheme = themeKey;
    } catch (error) {
      if (isCancelled?.() || !block.isConnected) return;

      block.querySelector(".mermaid-diagram")?.remove();
      let errEl = block.querySelector<HTMLElement>(".mermaid-error");
      if (!errEl) {
        errEl = block.ownerDocument.createElement("p");
        errEl.className = "mermaid-error";
        errEl.setAttribute("role", "alert");
        block.prepend(errEl);
      }
      errEl.textContent = formatErrorLine(error);
      block.dataset.mermaidState = "error";
      delete block.dataset.mermaidTheme;
    }
  }
}
