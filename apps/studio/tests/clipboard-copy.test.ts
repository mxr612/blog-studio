// @vitest-environment happy-dom
import { Schema, Slice } from "@milkdown/kit/prose/model";
import { EditorState, NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  rasterizeLatexMock,
  rasterizeMermaidMock,
  inlineLocalImageMock,
} = vi.hoisted(() => ({
  rasterizeLatexMock: vi.fn(),
  rasterizeMermaidMock: vi.fn(),
  inlineLocalImageMock: vi.fn(),
}));

vi.mock("../src/utils/clipboard-visuals", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/utils/clipboard-visuals")>();
  return {
    ...actual,
    rasterizeBlockLatexToPng: rasterizeLatexMock,
    rasterizeMermaidToPng: rasterizeMermaidMock,
    inlineLocalImageToDataUrl: inlineLocalImageMock,
  };
});

import {
  clearInternalCopyStore,
  createClipboardFeature,
  lookupInternalCopy,
  recordInternalCopy,
} from "../src/editor/clipboard-feature";
import {
  flattenReferenceEntryHtml,
  formatStudioCitations,
  referenceEntryHtmlToPlainText,
} from "../src/utils/citations";
import {
  embedCopyMarker,
  extractCopyMarker,
  serializeSliceForExternalClipboard,
  STUDIO_CLIPBOARD_MIME,
} from "../src/utils/clipboard-serializer";
import { visualCacheKey } from "../src/utils/clipboard-visuals";

const testBib = `
@inproceedings{vaswani2017,
  title={Attention Is All You Need},
  author={Vaswani, Ashish and Shazeer, Noam and Parmar, Niki},
  booktitle={Advances in Neural Information Processing Systems},
  year={2017},
  doi={10.5555/3295222.3295349}
}

@article{zhang2024,
  title={人机交互研究综述},
  author={张三 and 李四},
  journal={计算机学报},
  year={2024},
  doi={10.1000/hci.2024}
}

@book{norman2013,
  title={The Design of Everyday Things},
  author={Norman, Donald A.},
  publisher={Basic Books},
  year={2013},
  url={https://example.com/norman}
}
`;

const testSchema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: {
      content: "inline*",
      group: "block",
      toDOM: () => ["p", 0],
    },
    heading: {
      attrs: { level: { default: 1 } },
      content: "inline*",
      group: "block",
      toDOM: (node) => [`h${node.attrs.level}`, 0],
    },
    blockquote: {
      content: "block+",
      group: "block",
      toDOM: () => ["blockquote", 0],
    },
    bullet_list: {
      content: "list_item+",
      group: "block",
      toDOM: () => ["ul", 0],
    },
    ordered_list: {
      attrs: { order: { default: 1 } },
      content: "list_item+",
      group: "block",
      toDOM: (node) => ["ol", { start: node.attrs.order }, 0],
    },
    list_item: {
      attrs: { checked: { default: null } },
      content: "block+",
      toDOM: () => ["li", 0],
    },
    code_block: {
      attrs: { language: { default: "" } },
      content: "text*",
      group: "block",
      code: true,
      marks: "",
      toDOM: (node) => [
        "pre",
        { "data-language": node.attrs.language },
        ["code", 0],
      ],
    },
    hr: {
      group: "block",
      toDOM: () => ["hr"],
    },
    "image-block": {
      group: "block",
      atom: true,
      selectable: true,
      attrs: {
        src: { default: "" },
        alt: { default: null },
        caption: { default: "" },
        ratio: { default: 1 },
      },
      toDOM: (node) => ["img", { "data-type": "image-block", ...node.attrs }],
    },
    table: {
      content: "table_header_row table_row+",
      group: "block",
      toDOM: () => ["table", ["tbody", 0]],
    },
    table_header_row: {
      content: "table_header+",
      toDOM: () => ["tr", { "data-is-header": "true" }, 0],
    },
    table_row: {
      content: "table_cell+",
      toDOM: () => ["tr", 0],
    },
    table_header: {
      attrs: { alignment: { default: null } },
      content: "block+",
      toDOM: () => ["th", 0],
    },
    table_cell: {
      attrs: { alignment: { default: null } },
      content: "block+",
      toDOM: () => ["td", 0],
    },
    footnote_definition: {
      attrs: { label: { default: "" } },
      content: "block+",
      group: "block",
      toDOM: () => ["div", 0],
    },
    html: {
      attrs: { value: { default: "" } },
      group: "block",
      atom: true,
      toDOM: (node) => ["div", String(node.attrs.value ?? "")],
    },
    text: { group: "inline" },
    hardbreak: {
      inline: true,
      group: "inline",
      selectable: false,
      toDOM: () => ["br"],
    },
    image: {
      inline: true,
      group: "inline",
      atom: true,
      attrs: {
        src: { default: "" },
        alt: { default: "" },
        title: { default: "" },
      },
      toDOM: (node) => ["img", { src: node.attrs.src, alt: node.attrs.alt }],
    },
    citation: {
      inline: true,
      group: "inline",
      atom: true,
      selectable: true,
      attrs: { raw: { default: "" } },
      toDOM: (node) => [
        "span",
        {
          class: "studio-citation-chip",
          "data-type": "citation",
          "data-raw": String(node.attrs.raw ?? ""),
        },
        `[${String(node.attrs.raw ?? "")}]`,
      ],
    },
    math_inline: {
      inline: true,
      group: "inline",
      atom: true,
      selectable: true,
      attrs: { value: { default: "" } },
      toDOM: (node) => [
        "span",
        {
          "data-type": "math_inline",
          "data-value": String(node.attrs.value ?? ""),
        },
        String(node.attrs.value ?? ""),
      ],
    },
    footnote_reference: {
      inline: true,
      group: "inline",
      atom: true,
      attrs: { label: { default: "" } },
      toDOM: (node) => ["sup", `[${String(node.attrs.label ?? "")}]`],
    },
  },
  marks: {
    strong: { toDOM: () => ["strong", 0] },
    emphasis: { toDOM: () => ["em", 0] },
    strike_through: { toDOM: () => ["del", 0] },
    inlineCode: { toDOM: () => ["code", 0] },
    link: {
      attrs: { href: { default: "" }, title: { default: null } },
      toDOM: (mark) => ["a", { href: mark.attrs.href }, 0],
    },
  },
});

function n(typeName: string, attrs?: Record<string, unknown>, ...children: any[]) {
  const type = testSchema.nodes[typeName];
  if (!type) throw new Error(`Unknown node ${typeName}`);
  return type.create(attrs, children);
}

function t(text: string, markSpecs?: Array<{ name: string; attrs?: Record<string, unknown> }>) {
  const marks = (markSpecs ?? []).map((spec) => {
    const markType = testSchema.marks[spec.name];
    if (!markType) throw new Error(`Unknown mark ${spec.name}`);
    return markType.create(spec.attrs);
  });
  return testSchema.text(text, marks);
}

function createMockClipboardData(initial: Record<string, string> = {}, files: File[] = []) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    store,
    files,
    clearData: () => store.clear(),
    setData: (type: string, value: string) => {
      store.set(type, value);
    },
    getData: (type: string) => store.get(type) ?? "",
  };
}

function extractClipboardPlugin(
  controller: Parameters<typeof createClipboardFeature>[0],
) {
  let capturedPlugin: any = null;
  const mockEditor = {
    use: (plugin: any) => {
      capturedPlugin = plugin;
      return mockEditor;
    },
  };
  createClipboardFeature(controller)(mockEditor as any);
  const mockCtx = {
    wait: async () => {},
    update: () => {},
  };
  return capturedPlugin(mockCtx)().then(() => capturedPlugin.plugin());
}

describe("citations clipboard helpers", () => {
  it("produces labelHtmls per style and flattens numeric reference entries cleanly", () => {
    const apa = formatStudioCitations(["@vaswani2017", "@missing"], testBib, "apa");
    expect(apa.labelHtmls[0]).toBe("(Vaswani et al., 2017)");
    expect(apa.labelHtmls[1]).toBe("[@missing]");

    const ieee = formatStudioCitations(["@vaswani2017"], testBib, "ieee");
    expect(ieee.labelHtmls[0]).toBe("[1]");
    const ieeeFlat = flattenReferenceEntryHtml(ieee.referenceHtmls[0]!.html);
    expect(ieeeFlat).not.toContain("<div");
    expect(ieeeFlat).not.toContain('class="');
    expect(ieeeFlat).toContain("<span>[1]</span> <span>");
    expect(referenceEntryHtmlToPlainText(ieee.referenceHtmls[0]!.html)).toMatch(
      /^\[1\] A\. Vaswani/,
    );

    const gbt = formatStudioCitations(["@zhang2024"], testBib, "gb-t-7714");
    expect(gbt.labelHtmls[0]).toBe("<sup>[1]</sup>");
    const gbtFlat = flattenReferenceEntryHtml(gbt.referenceHtmls[0]!.html);
    expect(gbtFlat).toContain("<span>[1]</span> <span>");
    expect(referenceEntryHtmlToPlainText(gbt.referenceHtmls[0]!.html)).toMatch(
      /^\[1\] 张三/,
    );
  });
});

describe("external clipboard serializer", () => {
  beforeEach(() => {
    rasterizeLatexMock.mockReset();
    rasterizeMermaidMock.mockReset();
    inlineLocalImageMock.mockReset();
  });

  afterEach(() => {
    clearInternalCopyStore();
  });

  it("serializes rich marks to semantic HTML and readable plain text without Markdown syntax", () => {
    const doc = n(
      "doc",
      undefined,
      n(
        "paragraph",
        undefined,
        t("Hello "),
        t("bold", [{ name: "strong" }]),
        t(" "),
        t("italic", [{ name: "emphasis" }]),
        t(" "),
        t("struck", [{ name: "strike_through" }]),
        t(" "),
        t("code()", [{ name: "inlineCode" }]),
        t(" and "),
        t("Site", [{ name: "link", attrs: { href: "https://example.com" } }]),
      ),
    );

    const slice = doc.slice(0, doc.content.size);
    const res = serializeSliceForExternalClipboard(slice, {
      bibliography: "",
      citationStyle: "apa",
    });

    expect(res.html).toBe(
      '<p>Hello <strong>bold</strong> <em>italic</em> <del>struck</del> <code>code()</code> and <a href="https://example.com">Site</a></p>',
    );
    expect(res.plainText).toBe("Hello bold italic struck code() and Site");
    expect(res.plainText).not.toContain("**");
    expect(res.plainText).not.toContain("~~");
  });

  it("unwraps paragraph wrapper only on partial single-paragraph selection without citations", () => {
    const doc = n(
      "doc",
      undefined,
      n("paragraph", undefined, t("alpha "), t("beta", [{ name: "strong" }]), t(" gamma")),
    );
    const partialSlice = doc.slice(7, 11);
    const res = serializeSliceForExternalClipboard(partialSlice, {
      bibliography: "",
      citationStyle: "apa",
    });
    expect(res.html).toBe("<strong>beta</strong>");
    expect(res.plainText).toBe("beta");
  });

  it("renumbers selection-scoped citations and appends only cited references", () => {
    const doc = n(
      "doc",
      undefined,
      n("paragraph", undefined, t("First: "), n("citation", { raw: "@vaswani2017" })),
      n("paragraph", undefined, t("Second: "), n("citation", { raw: "@norman2013" })),
    );

    // Select only the second paragraph (citing @norman2013)
    const secondStart = doc.child(0).nodeSize;
    const secondSlice = doc.slice(secondStart, doc.content.size);

    const ieee = serializeSliceForExternalClipboard(secondSlice, {
      bibliography: testBib,
      citationStyle: "ieee",
    });
    expect(ieee.html).toContain("<p>Second: [1]</p>");
    expect(ieee.html).toContain("<h3>References</h3>");
    expect(ieee.html).toContain("Norman");
    expect(ieee.html).not.toContain("Vaswani");
    expect(ieee.plainText).toContain("Second: [1]");
    expect(ieee.plainText).toContain("\n\nReferences\n[1] D. A. Norman");

    const gbt = serializeSliceForExternalClipboard(secondSlice, {
      bibliography: testBib,
      citationStyle: "gb-t-7714",
    });
    expect(gbt.html).toContain("<p>Second: <sup>[1]</sup></p>");
    expect(gbt.html).toContain("<h3>参考文献</h3>");
    expect(gbt.plainText).toContain("参考文献\n[1] NORMAN");

    const apa = serializeSliceForExternalClipboard(secondSlice, {
      bibliography: testBib,
      citationStyle: "apa",
      referencesHeading: "参考资料",
    });
    expect(apa.html).toContain("(Norman, 2013)");
    expect(apa.html).toContain("<h3>参考资料</h3>");
    expect(apa.html).toContain("padding-left:2em;text-indent:-2em");
  });

  it("serializes Scheme B inline math cleanly and handles block LaTeX & Mermaid visuals", () => {
    const doc = n(
      "doc",
      undefined,
      n(
        "paragraph",
        undefined,
        t("Energy "),
        n("math_inline", { value: "E=mc^2" }),
      ),
      n("code_block", { language: "latex" }, testSchema.text("\\frac{a}{b}")),
      n("code_block", { language: "mermaid" }, testSchema.text("graph TD\n  A-->B")),
    );

    const slice = doc.slice(0, doc.content.size);
    const uncached = serializeSliceForExternalClipboard(slice, {
      bibliography: "",
      citationStyle: "apa",
    });

    expect(uncached.html).toContain("<p>Energy $E=mc^2$</p>");
    expect(uncached.html).not.toContain("<math");
    expect(uncached.html).not.toContain("katex");
    expect(uncached.plainText).toContain("Energy $E=mc^2$");
    expect(uncached.plainText).toContain("$$\n\\frac{a}{b}\n$$");
    expect(uncached.plainText).toContain("graph TD\n  A-->B");
    expect(uncached.pendingVisuals).toHaveLength(2);
    expect(uncached.singleVisual).toBeNull();

    const visualMap = new Map([
      [
        visualCacheKey("latex", "\\frac{a}{b}"),
        {
          dataUrl: "data:image/png;base64,LATEXPNG",
          pngBase64: "LATEXPNG",
          width: 120,
          height: 48,
        },
      ],
      [
        visualCacheKey("mermaid", "graph TD\n  A-->B"),
        {
          dataUrl: "data:image/png;base64,MERMAIDPNG",
          pngBase64: "MERMAIDPNG",
          width: 300,
          height: 180,
        },
      ],
    ]);

    const cached = serializeSliceForExternalClipboard(slice, {
      bibliography: "",
      citationStyle: "apa",
      visualImages: visualMap,
    });
    expect(cached.pendingVisuals).toHaveLength(0);
    expect(cached.html).toContain(
      '<img src="data:image/png;base64,LATEXPNG" alt="\\frac{a}{b}" width="120" height="48"',
    );
    expect(cached.html).toContain(
      '<img src="data:image/png;base64,MERMAIDPNG" alt="Mermaid diagram" width="300" height="180"',
    );

    // Single block visual triggers singleVisual detection
    const latexOnlyDoc = n(
      "doc",
      undefined,
      n("code_block", { language: "latex" }, testSchema.text("x^2")),
    );
    const single = serializeSliceForExternalClipboard(
      latexOnlyDoc.slice(0, latexOnlyDoc.content.size),
      { bibliography: "", citationStyle: "apa" },
    );
    expect(single.singleVisual).toEqual({
      kind: "latex",
      source: "x^2",
      key: visualCacheKey("latex", "x^2"),
    });
  });

  it("resolves /uploads and local relative images, tables, lists, blockquotes, and code blocks", () => {
    const doc = n(
      "doc",
      undefined,
      n(
        "heading",
        { level: 2 },
        t("Title"),
        n("hardbreak"),
        t("Sub"),
      ),
      n(
        "paragraph",
        undefined,
        n("image", { src: "/uploads/a.png", alt: "Remote" }),
      ),
      n("image-block", {
        src: "./.assets/local.png",
        alt: "Local",
        caption: "Figure 1",
      }),
      n(
        "bullet_list",
        undefined,
        n(
          "list_item",
          { checked: false },
          n("paragraph", undefined, t("Todo")),
          n(
            "ordered_list",
            { order: 3 },
            n("list_item", undefined, n("paragraph", undefined, t("Step 3"))),
          ),
        ),
        n("list_item", { checked: true }, n("paragraph", undefined, t("Done"))),
      ),
      n("blockquote", undefined, n("paragraph", undefined, t("Quoted text"))),
      n(
        "table",
        undefined,
        n(
          "table_header_row",
          undefined,
          n("table_header", { alignment: "left" }, n("paragraph", undefined, t("Col1"))),
          n("table_header", { alignment: "right" }, n("paragraph", undefined, t("Col2"))),
        ),
        n(
          "table_row",
          undefined,
          n("table_cell", { alignment: "left" }, n("paragraph", undefined, t("v1"))),
          n("table_cell", { alignment: "right" }, n("paragraph", undefined, t("v2"))),
        ),
      ),
      n("code_block", { language: "ts" }, testSchema.text("const x = 1;")),
      n("hr"),
    );

    const resolveLocal = (u: string) =>
      u.startsWith("./.assets/")
        ? `studio-asset://local/${u.slice(2)}`
        : u;

    const first = serializeSliceForExternalClipboard(
      doc.slice(0, doc.content.size),
      {
        bibliography: "",
        citationStyle: "apa",
        baseUrl: "https://blog.example.com/",
        resolveLocalImageUrl: resolveLocal,
      },
    );

    expect(first.html).toContain("<h2>Title<br>Sub</h2>");
    expect(first.html).toContain('src="https://blog.example.com/uploads/a.png"');
    expect(first.pendingLocalImages).toEqual([
      {
        rawSrc: "./.assets/local.png",
        assetUrl: "studio-asset://local/.assets/local.png",
      },
    ]);
    expect(first.html).toContain("<li>☐ Todo<ol start=\"3\"><li>Step 3</li></ol></li>");
    expect(first.html).toContain("<li>☑ Done</li>");
    expect(first.html).toContain("<blockquote");
    expect(first.html).toContain("<table");
    expect(first.html).toContain("text-align:right;");
    expect(first.html).toContain("<pre");
    expect(first.html).toContain("<hr>");

    expect(first.plainText).toContain("Title\nSub");
    expect(first.plainText).toContain("Remote");
    expect(first.plainText).toContain("Figure 1");
    expect(first.plainText).toContain("[ ] Todo\n  3. Step 3\n[x] Done");
    expect(first.plainText).toContain("  Quoted text");
    expect(first.plainText).not.toContain("> Quoted");
    expect(first.plainText).toContain("Col1\tCol2\nv1\tv2");
    expect(first.plainText).toContain("const x = 1;");
    expect(first.plainText).toContain("---");

    const second = serializeSliceForExternalClipboard(
      doc.slice(0, doc.content.size),
      {
        bibliography: "",
        citationStyle: "apa",
        baseUrl: "https://blog.example.com",
        resolveLocalImageUrl: resolveLocal,
        localImages: new Map([
          ["studio-asset://local/.assets/local.png", "data:image/png;base64,LOC"],
        ]),
      },
    );
    expect(second.pendingLocalImages).toHaveLength(0);
    expect(second.html).toContain(
      '<figure style="margin:12px 0;text-align:center;"><img src="data:image/png;base64,LOC" alt="Local" style="max-width:100%;height:auto;"><figcaption style="font-size:0.9em;color:#666;margin-top:4px;">Figure 1</figcaption></figure>',
    );
  });
});

describe("internal copy marker and LRU store", () => {
  afterEach(() => {
    clearInternalCopyStore();
  });

  it("embeds/extracts copy markers and enforces 16-entry LRU eviction", () => {
    const marked = embedCopyMarker("<p>Hi</p>", "abc-123");
    expect(extractCopyMarker(marked)).toBe("abc-123");
    expect(extractCopyMarker("<p>Plain</p>")).toBeNull();

    const ids: string[] = [];
    for (let i = 0; i < 16; i += 1) {
      ids.push(recordInternalCopy(`item-${i}`));
    }
    // Touch item-0 so item-1 becomes least recently used
    expect(lookupInternalCopy(ids[0]!)).toBe("item-0");
    const extraId = recordInternalCopy("item-16");
    expect(lookupInternalCopy(ids[1]!)).toBeNull();
    expect(lookupInternalCopy(ids[0]!)).toBe("item-0");
    expect(lookupInternalCopy(extraId)).toBe("item-16");
  });
});

describe("createClipboardFeature ProseMirror handlers", () => {
  beforeEach(() => {
    clearInternalCopyStore();
    rasterizeLatexMock.mockReset();
    rasterizeMermaidMock.mockReset();
    inlineLocalImageMock.mockReset();
  });

  it("handles copy, cut, paste (both custom MIME and marker fallback), and async visual upgrade", async () => {
    const writeRichMock = vi.fn().mockResolvedValue({ ok: true });
    const plugin = await extractClipboardPlugin({
      getBibliography: () => testBib,
      getCitationStyle: () => "ieee",
      getBaseUrl: () => "https://example.com",
      resolveLocalImageUrl: (u) => `studio-asset://local/${u.replace(/^\.\//, "")}`,
      writeRichClipboard: writeRichMock,
    });

    const doc = n(
      "doc",
      undefined,
      n(
        "paragraph",
        undefined,
        t("Bold ", [{ name: "strong" }]),
        n("citation", { raw: "@vaswani2017" }),
      ),
      n("code_block", { language: "latex" }, testSchema.text("a^2+b^2=c^2")),
    );

    const state = EditorState.create({
      schema: testSchema,
      doc,
      selection: TextSelection.create(doc, 1, doc.child(0).nodeSize - 1),
    });

    const pastedHtmls: string[] = [];
    const dispatchedTrs: any[] = [];
    const view = {
      state,
      editable: true,
      serializeForClipboard: (slice: Slice) => {
        const div = document.createElement("div");
        div.innerHTML = `<p data-pm-slice="1 1 []"><strong>Bold </strong><span data-type="citation" data-raw="@vaswani2017">[@vaswani2017]</span></p>`;
        return { dom: div, text: "Bold [@vaswani2017]", slice };
      },
      pasteHTML: (html: string) => {
        pastedHtmls.push(html);
        return true;
      },
      dispatch: (tr: any) => {
        dispatchedTrs.push(tr);
      },
    } as unknown as EditorView;

    // 1. Copy writes external HTML + plainText + STUDIO_CLIPBOARD_MIME
    const copyData = createMockClipboardData();
    const copyEvent = {
      target: document.createElement("p"),
      clipboardData: copyData,
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent;
    expect(plugin.spec.props.handleDOMEvents.copy(view, copyEvent)).toBe(true);
    expect(copyEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(copyData.getData("text/plain")).toContain("Bold [1]");
    expect(copyData.getData("text/plain")).toContain("References\n[1] A. Vaswani");
    expect(copyData.getData("text/html")).toContain("<strong>Bold </strong>[1]");
    expect(copyData.getData("text/html")).toContain("<!--blog-studio-copy:");
    expect(copyData.getData(STUDIO_CLIPBOARD_MIME)).toContain('data-type="citation"');

    // 2. Ignored inside CodeMirror / citation inline input
    const cmWrap = document.createElement("div");
    cmWrap.className = "cm-editor";
    const cmChild = document.createElement("span");
    cmWrap.appendChild(cmChild);
    expect(
      plugin.spec.props.handleDOMEvents.copy(view, {
        ...copyEvent,
        target: cmChild,
      }),
    ).toBe(false);

    // 3. Paste with STUDIO_CLIPBOARD_MIME restores lossless internal HTML
    const pasteMimeEvent = {
      target: document.createElement("p"),
      clipboardData: createMockClipboardData({
        [STUDIO_CLIPBOARD_MIME]: copyData.getData(STUDIO_CLIPBOARD_MIME),
      }),
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent;
    expect(plugin.spec.props.handleDOMEvents.paste(view, pasteMimeEvent)).toBe(
      true,
    );
    expect(pastedHtmls[0]).toContain('data-raw="@vaswani2017"');

    // 4. Paste with only marker in text/html (even if image/png file present) restores internal HTML
    const fakePngFile = new File(["png"], "eq.png", { type: "image/png" });
    const pasteMarkerEvent = {
      target: document.createElement("p"),
      clipboardData: createMockClipboardData(
        { "text/html": copyData.getData("text/html") },
        [fakePngFile],
      ),
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent;
    expect(plugin.spec.props.handleDOMEvents.paste(view, pasteMarkerEvent)).toBe(
      true,
    );
    expect(pastedHtmls[1]).toContain('data-raw="@vaswani2017"');

    // 5. External HTML without copy marker delegates to default Milkdown paste
    const externalPaste = {
      target: document.createElement("p"),
      clipboardData: createMockClipboardData({
        "text/html": "<p>From Word</p>",
        "text/plain": "From Word",
      }),
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent;
    expect(plugin.spec.props.handleDOMEvents.paste(view, externalPaste)).toBe(
      false,
    );
    expect(externalPaste.preventDefault).not.toHaveBeenCalled();

    // 6. Cut copies and deletes selection when editable, skipped when readonly
    const cutData = createMockClipboardData();
    const cutEvent = {
      target: document.createElement("p"),
      clipboardData: cutData,
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent;
    expect(plugin.spec.props.handleDOMEvents.cut(view, cutEvent)).toBe(true);
    expect(dispatchedTrs).toHaveLength(1);
    expect(dispatchedTrs[0].docChanged).toBe(true);

    (view as any).editable = false;
    expect(plugin.spec.props.handleDOMEvents.cut(view, cutEvent)).toBe(false);
    (view as any).editable = true;

    // 7. Single LaTeX block selection triggers async visual rasterization + writeRichClipboard with PNG
    rasterizeLatexMock.mockResolvedValue({
      dataUrl: "data:image/png;base64,EQPNGDATA",
      pngBase64: "EQPNGDATA",
      width: 200,
      height: 60,
    });
    const latexPos = doc.child(0).nodeSize;
    const latexState = EditorState.create({
      schema: testSchema,
      doc,
      selection: NodeSelection.create(doc, latexPos),
    });
    (view as any).state = latexState;
    const latexCopyData = createMockClipboardData();
    const latexCopyEvent = {
      target: document.createElement("div"),
      clipboardData: latexCopyData,
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent;

    expect(plugin.spec.props.handleDOMEvents.copy(view, latexCopyEvent)).toBe(
      true,
    );
    expect(latexCopyData.getData("text/plain")).toBe("$$\na^2+b^2=c^2\n$$");

    await vi.waitFor(() => {
      expect(writeRichMock).toHaveBeenCalledTimes(1);
    });
    const upgradeArg = writeRichMock.mock.calls[0]![0];
    expect(upgradeArg.pngBase64).toBe("EQPNGDATA");
    expect(upgradeArg.expectedPlainText).toBe("$$\na^2+b^2=c^2\n$$");
    expect(upgradeArg.html).toContain('src="data:image/png;base64,EQPNGDATA"');
    expect(upgradeArg.html).toContain("<!--blog-studio-copy:");
  });
});
