import { describe, expect, it } from "vitest";
import { renderWechatArticleHtml } from "@mxr612/blog-cli/wechat-render";
import {
  buildExportHtmlDocument,
  pdfMarginInches,
  renderExportArticleBody,
} from "../src/utils/export-document";

describe("wechat-render { html } visualMap support", () => {
  it("renders html entries for block math, inline math, and mermaid while preserving src entries", () => {
    const md = [
      "Inline $E=mc^2$ math.",
      "",
      "$$",
      "x^2 + 1 = 0",
      "$$",
      "",
      "```mermaid",
      "graph TD; A-->B;",
      "```",
    ].join("\n");

    const htmlVisualMap = new Map([
      ["latex-inline:E=mc^2", { html: '<span class="vec-inline">EMC2</span>' }],
      ["latex:x^2 + 1 = 0", { html: '<div class="vec-block">QUAD</div>' }],
      ["mermaid:graph TD; A-->B;", { html: '<svg class="vec-mermaid"></svg>' }],
    ]);
    const vecOut = renderWechatArticleHtml(md, { visualMap: htmlVisualMap });
    expect(vecOut.html).toContain('<span class="vec-inline">EMC2</span>');
    expect(vecOut.html).toContain('<div class="vec-block">QUAD</div>');
    expect(vecOut.html).toContain('<svg class="vec-mermaid"></svg>');

    const srcVisualMap = new Map([
      [
        "latex:x^2 + 1 = 0",
        { src: "data:image/png;base64,AAAA", width: 120, height: 32 },
      ],
    ]);
    const imgOut = renderWechatArticleHtml(md, { visualMap: srcVisualMap });
    expect(imgOut.html).toContain('src="data:image/png;base64,AAAA"');
  });
});

describe("export-document", () => {
  it("omits KaTeX CSS when article has no math and includes it when math is present", async () => {
    const plainArticle = {
      title: "Plain Post",
      summary: "No formulas here.",
      body: "Just **bold** text and a [link](https://example.com).",
      tags: ["essay"],
      publishedAt: "2026-10-12T00:00:00.000Z",
    };

    const plainRendered = await renderExportArticleBody(plainArticle, {
      theme: "classic",
      inlineImages: false,
    });
    expect(plainRendered.hasMath).toBe(false);
    const plainHtml = buildExportHtmlDocument(plainRendered, plainArticle, {
      target: "html",
      theme: "classic",
      includeTitle: true,
      includeMeta: true,
      includeSummary: true,
      footerText: "Author · example.com",
    });
    expect(plainHtml).not.toContain("KaTeX_Main");
    expect(plainHtml).toContain("Plain Post");
    expect(plainHtml).toContain("No formulas here.");
    expect(plainHtml).toContain("2026-10-12");
    expect(plainHtml).toContain("# essay");
    expect(plainHtml).toContain("Author · example.com");
    expect(plainHtml).not.toContain("@media print");

    const mathArticle = {
      title: "Math Post",
      body: "Equation:\n\n$$\n\\frac{a}{b} = c\n$$",
    };
    const mathRendered = await renderExportArticleBody(mathArticle, {
      theme: "academic",
      inlineImages: false,
    });
    expect(mathRendered.hasMath).toBe(true);
    const pdfHtml = buildExportHtmlDocument(mathRendered, mathArticle, {
      target: "pdf",
      theme: "academic",
      pageSize: "Letter",
      marginPreset: "wide",
      includeTitle: false,
      includeMeta: false,
      includeSummary: false,
    });
    expect(pdfHtml).toContain("katex");
    expect(pdfHtml).toContain("@media print");
    expect(pdfHtml).toContain("size: letter;");
    expect(pdfHtml).not.toContain('<h1 class="export-article-title"');

    const longHtml = buildExportHtmlDocument(plainRendered, plainArticle, {
      target: "long-image",
      theme: "classic",
      width: 420,
      cardFrame: true,
    });
    expect(longHtml).toContain("export-capture-root");
    expect(longHtml).toContain("width:420px;");
    expect(longHtml).not.toContain("width:476px;");
    expect(longHtml).toContain("font-size: 16.5px !important;");
    expect(longHtml).toContain(
      "word-break: normal !important; overflow-wrap: break-word !important;",
    );
    expect(longHtml).toMatch(/body\s*\{\s*padding:\s*0;/);

    const pdfPreviewHtml = buildExportHtmlDocument(
      mathRendered,
      mathArticle,
      {
        target: "pdf",
        theme: "academic",
        pageSize: "Letter",
        marginPreset: "wide",
        previewMode: true,
      },
    );
    expect(pdfPreviewHtml).toContain("width:816px;");
    expect(pdfPreviewHtml).toContain("padding:86px 86px 91px 86px;");
  });

  it("maps pdf margin presets to inch tuples", () => {
    expect(pdfMarginInches("compact").left).toBeLessThan(
      pdfMarginInches("normal").left,
    );
    expect(pdfMarginInches("wide").left).toBeGreaterThan(
      pdfMarginInches("normal").left,
    );
  });

  it("toggles trailing references section while keeping inline citation labels", async () => {
    const bib = `@book{caillois1961,
      title = {Man, Play and Games},
      author = {Caillois, Roger},
      publisher = {Free Press},
      year = {1961}
    }`;
    const article = {
      title: "Play Theory",
      body: "See [@caillois1961] for categories of play.",
      bibliography: bib,
      citationStyle: "ieee" as const,
    };

    const withRefs = await renderExportArticleBody(article, {
      theme: "classic",
      inlineImages: false,
      includeReferences: true,
    });
    expect(withRefs.bodyHtml).toContain('data-blog-studio-references="1"');
    expect(withRefs.bodyHtml).toContain("Man, Play and Games");
    expect(withRefs.bodyHtml).toContain("[1]");

    const withoutRefs = await renderExportArticleBody(article, {
      theme: "classic",
      inlineImages: false,
      includeReferences: false,
    });
    expect(withoutRefs.bodyHtml).not.toContain('data-blog-studio-references="1"');
    expect(withoutRefs.bodyHtml).not.toContain("Man, Play and Games");
    expect(withoutRefs.bodyHtml).toContain("[1]");
  });
});
