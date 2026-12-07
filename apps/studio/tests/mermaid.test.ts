import { beforeEach, describe, expect, it, vi } from "vitest";

const { initializeMock, renderMock } = vi.hoisted(() => ({
  initializeMock: vi.fn(),
  renderMock:
    vi.fn<
      (
        id: string,
        source: string,
      ) => Promise<{ svg: string; bindFunctions?: (el: Element) => void }>
    >(),
}));

vi.mock("mermaid", () => ({
  default: {
    initialize: initializeMock,
    render: renderMock,
  },
}));

const { getMermaidThemeConfig: getSiteThemeConfig, renderMermaidBlocks } =
  await import("@blog-studio/vue");
const {
  decodeMermaidSource,
  encodeMermaidSource,
  formatMermaidErrorHtml,
  formatMermaidPreviewHtml,
  getCachedMermaidPreviewHtml,
  getMermaidThemeConfig: getStudioThemeConfig,
  isMermaidLanguage,
  isStudioDark,
  refreshMermaidPreviewsIn,
  renderMermaidSvg,
} = await import("../src/utils/mermaid");

class MockElement {
  tagName: string;
  className = "";
  attributes = new Map<string, string>();
  dataset: Record<string, string | undefined> = {};
  children: MockElement[] = [];
  parentNode: MockElement | null = null;
  ownerDocument: MockDocument;
  private _text = "";
  private _html = "";

  constructor(tagName: string, ownerDocument: MockDocument) {
    this.tagName = tagName.toLowerCase();
    this.ownerDocument = ownerDocument;
  }

  get isConnected() {
    return this.parentNode !== null;
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this.children.map((c) => c.textContent).join("");
  }

  set textContent(value: string) {
    this.children = [];
    this._html = "";
    this._text = value;
  }

  get innerHTML(): string {
    return this._html;
  }

  set innerHTML(value: string) {
    this._html = value;
    this.children = [];
    if (value.includes("<svg")) {
      const svgEl = this.ownerDocument.createElement("svg");
      this.append(svgEl);
    }
  }

  setAttribute(name: string, value: string) {
    if (name === "class") {
      this.className = value;
      return;
    }
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    if (name === "class") return this.className || null;
    return this.attributes.get(name) ?? null;
  }

  get classList() {
    return {
      contains: (cls: string) =>
        this.className.split(/\s+/).filter(Boolean).includes(cls),
    };
  }

  append(...nodes: MockElement[]) {
    for (const node of nodes) {
      node.parentNode = this;
      this.children.push(node);
    }
  }

  prepend(...nodes: MockElement[]) {
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const node = nodes[i]!;
      node.parentNode = this;
      this.children.unshift(node);
    }
  }

  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter(
      (child) => child !== this,
    );
    this.parentNode = null;
  }

  private matchesSelector(selector: string): boolean {
    if (selector === ".mermaid-block") {
      return this.classList.contains("mermaid-block");
    }
    if (selector === ".mermaid-diagram") {
      return this.classList.contains("mermaid-diagram");
    }
    if (selector === ".mermaid-error") {
      return this.classList.contains("mermaid-error");
    }
    if (selector === "code.language-mermaid") {
      return (
        this.tagName === "code" && this.classList.contains("language-mermaid")
      );
    }
    if (selector === ".mermaid-diagram svg") {
      return (
        this.tagName === "svg" &&
        Boolean(this.parentNode?.classList.contains("mermaid-diagram"))
      );
    }
    if (selector === ".mermaid-preview[data-mermaid-source]") {
      return (
        this.classList.contains("mermaid-preview") &&
        this.attributes.has("data-mermaid-source")
      );
    }
    if (selector === ".mermaid-preview-error[data-mermaid-source]") {
      return (
        this.classList.contains("mermaid-preview-error") &&
        this.attributes.has("data-mermaid-source")
      );
    }
    return false;
  }

  querySelectorAll(selectorList: string): MockElement[] {
    const selectors = selectorList.split(",").map((s) => s.trim());
    const results: MockElement[] = [];
    const visit = (node: MockElement) => {
      for (const child of node.children) {
        if (selectors.some((sel) => child.matchesSelector(sel))) {
          results.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return results;
  }

  querySelector(selectorList: string): MockElement | null {
    return this.querySelectorAll(selectorList)[0] ?? null;
  }
}

class MockDocument {
  createElement(tag: string) {
    return new MockElement(tag, this);
  }
}

function createMermaidBlock(doc: MockDocument, source: string): MockElement {
  const block = doc.createElement("div");
  block.className = "mermaid-block";
  const pre = doc.createElement("pre");
  pre.className = "mermaid-source";
  const code = doc.createElement("code");
  code.className = "language-mermaid";
  code.textContent = source;
  pre.append(code);
  block.append(pre);
  return block;
}

describe("mermaid theme config", () => {
  it("enforces strict security and concrete hex themeVariables without CSS vars", () => {
    for (const getConfig of [getSiteThemeConfig, getStudioThemeConfig]) {
      for (const isDark of [false, true]) {
        const config = getConfig(isDark);
        expect(config.startOnLoad).toBe(false);
        expect(config.securityLevel).toBe("strict");
        expect(config.suppressErrorRendering).toBe(true);
        expect(config.theme).toBe("base");
        expect(config.themeVariables.darkMode).toBe(isDark);
        const serialized = JSON.stringify(config.themeVariables);
        expect(serialized).not.toContain("var(--");
        expect(config.themeVariables.primaryBorderColor).toMatch(
          /^#[0-9a-f]{6}$/i,
        );
      }
    }
  });
});

describe("renderMermaidBlocks (main site)", () => {
  beforeEach(() => {
    initializeMock.mockReset();
    renderMock.mockReset();
  });

  it("does nothing when container is null or has no mermaid blocks", async () => {
    await renderMermaidBlocks(null, false);
    const doc = new MockDocument();
    const emptyRoot = doc.createElement("section");
    await renderMermaidBlocks(emptyRoot as unknown as HTMLElement, false);
    expect(initializeMock).not.toHaveBeenCalled();
    expect(renderMock).not.toHaveBeenCalled();
  });

  it("renders blocks, invokes bindFunctions, skips duplicate same-theme passes, and re-renders on theme change", async () => {
    const doc = new MockDocument();
    const root = doc.createElement("section");
    const block = createMermaidBlock(doc, "graph TD\n  A-->B");
    root.append(block);

    const bindFn = vi.fn();
    renderMock.mockImplementation(async (id) => ({
      svg: `<svg id="${id}"></svg>`,
      bindFunctions: bindFn,
    }));

    await renderMermaidBlocks(root as unknown as HTMLElement, false);
    expect(initializeMock).toHaveBeenCalledTimes(1);
    expect(renderMock).toHaveBeenCalledTimes(1);
    expect(bindFn).toHaveBeenCalledTimes(1);
    expect(block.dataset.mermaidState).toBe("rendered");
    expect(block.dataset.mermaidTheme).toBe("light");
    expect(block.querySelector(".mermaid-diagram")?.innerHTML).toContain(
      "<svg",
    );

    // Same theme and already rendered: skips redundant render.
    await renderMermaidBlocks(root as unknown as HTMLElement, false);
    expect(renderMock).toHaveBeenCalledTimes(1);

    // Theme changes to dark: re-initializes and re-renders.
    await renderMermaidBlocks(root as unknown as HTMLElement, true);
    expect(initializeMock).toHaveBeenCalledTimes(2);
    expect(renderMock).toHaveBeenCalledTimes(2);
    expect(block.dataset.mermaidTheme).toBe("dark");
  });

  it("shows escaped error text and preserves source on syntax errors without aborting remaining blocks", async () => {
    const doc = new MockDocument();
    const root = doc.createElement("section");
    const bad = createMermaidBlock(doc, "bad syntax");
    const good = createMermaidBlock(doc, "graph LR\n  X-->Y");
    root.append(bad, good);

    renderMock
      .mockRejectedValueOnce(new Error("Parse error <img onerror=1>\nline 2"))
      .mockResolvedValueOnce({ svg: '<svg id="ok"></svg>' });

    await renderMermaidBlocks(root as unknown as HTMLElement, true);

    expect(bad.dataset.mermaidState).toBe("error");
    expect(bad.dataset.mermaidTheme).toBeUndefined();
    const errEl = bad.querySelector(".mermaid-error");
    expect(errEl?.textContent).toBe(
      "Mermaid error: Parse error <img onerror=1>",
    );
    expect(errEl?.getAttribute("role")).toBe("alert");
    expect(bad.querySelector("code.language-mermaid")?.textContent).toBe(
      "bad syntax",
    );

    expect(good.dataset.mermaidState).toBe("rendered");
    expect(good.querySelector(".mermaid-diagram")?.innerHTML).toContain(
      '<svg id="ok">',
    );
  });

  it("stops early when cancelled", async () => {
    const doc = new MockDocument();
    const root = doc.createElement("section");
    const first = createMermaidBlock(doc, "graph TD\n  A-->B");
    const second = createMermaidBlock(doc, "graph TD\n  C-->D");
    root.append(first, second);

    let cancelled = false;
    renderMock.mockImplementation(async () => {
      cancelled = true;
      return { svg: "<svg></svg>" };
    });

    await renderMermaidBlocks(
      root as unknown as HTMLElement,
      false,
      () => cancelled,
    );
    expect(renderMock).toHaveBeenCalledTimes(1);
    expect(first.dataset.mermaidState).toBeUndefined();
    expect(second.dataset.mermaidState).toBeUndefined();
  });
});

describe("studio mermaid helpers", () => {
  beforeEach(() => {
    initializeMock.mockReset();
    renderMock.mockReset();
  });

  it("detects mermaid language case-insensitively and checks studio dark class", () => {
    expect(isMermaidLanguage("mermaid")).toBe(true);
    expect(isMermaidLanguage("  Mermaid  ")).toBe(true);
    expect(isMermaidLanguage("typescript")).toBe(false);
    expect(isStudioDark()).toBe(false);
  });

  it("round-trips encoded source with quotes, newlines, Unicode, and HTML", () => {
    const raw = "graph TD\n  A[\"中文 & <tag> 'q'\"] --> B";
    const encoded = encodeMermaidSource(raw);
    expect(encoded).not.toContain('"');
    expect(encoded).not.toContain("<");
    expect(decodeMermaidSource(encoded)).toBe(raw);
    expect(decodeMermaidSource("%E0%A4%A")).toBe("%E0%A4%A");
  });

  it("escapes error HTML and formats preview HTML with source metadata", () => {
    const errHtml = formatMermaidErrorHtml(
      "a-->b",
      new Error('Bad "<script>"\ndetail'),
    );
    expect(errHtml).toContain('class="mermaid-preview-error"');
    expect(errHtml).toContain("Mermaid error: Bad &quot;&lt;script&gt;&quot;");
    expect(errHtml).not.toContain("<script>");

    const okHtml = formatMermaidPreviewHtml("a-->b", "<svg></svg>");
    expect(okHtml).toBe(
      '<div class="mermaid-preview" data-mermaid-source="a--%3Eb"><svg></svg></div>',
    );
  });

  it("rewrites cached SVG IDs so duplicate diagrams receive distinct IDs", async () => {
    const source = "graph LR\n  CacheA --> CacheB";
    renderMock.mockImplementation(async (id) => ({
      svg: `<svg id="${id}"><marker id="${id}-arrow"></marker></svg>`,
    }));

    const firstSvg = await renderMermaidSvg(source, false);
    const hit1 = getCachedMermaidPreviewHtml(source, false);
    const hit2 = getCachedMermaidPreviewHtml(source, false);

    expect(renderMock).toHaveBeenCalledTimes(1);
    expect(firstSvg).toContain("mmd-studio-");
    expect(hit1).not.toBeNull();
    expect(hit2).not.toBeNull();

    const extractId = (html: string) =>
      /id="(mmd-studio-\d+-x)"/.exec(html)?.[1];
    const id0 = extractId(firstSvg);
    const id1 = extractId(hit1!);
    const id2 = extractId(hit2!);
    expect(id0).toBeTruthy();
    expect(id1).toBeTruthy();
    expect(id2).toBeTruthy();
    expect(id1).not.toBe(id0);
    expect(id2).not.toBe(id1);
    expect(hit1).toContain(`${id1}-arrow`);
    expect(hit2).toContain(`${id2}-arrow`);
  });

  it("refreshes existing previews in container on theme change", async () => {
    const doc = new MockDocument();
    const container = doc.createElement("div");
    const preview = doc.createElement("div");
    preview.className = "mermaid-preview";
    preview.setAttribute(
      "data-mermaid-source",
      encodeMermaidSource("graph TD\n  Theme1 --> Theme2"),
    );
    preview.innerHTML = '<svg id="old"></svg>';
    container.append(preview);

    renderMock.mockImplementation(async (id) => ({
      svg: `<svg id="${id}" data-theme="dark"></svg>`,
    }));

    await refreshMermaidPreviewsIn(container as unknown as HTMLElement, true);
    expect(preview.innerHTML).toContain('data-theme="dark"');
  });
});
