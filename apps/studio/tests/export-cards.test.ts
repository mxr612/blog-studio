// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  buildCardsExportHtmlDocument,
  CARD_ASPECT_DIMENSIONS,
  decomposeBlocksIntoUnits,
  mergeCardUnitsToHtml,
  paginateArticleIntoCards,
  paginateMeasuredBlocks,
  splitBodyIntoCardBlocks,
  tokenizeParagraphHtml,
} from "../src/utils/export-cards";
import { resolveThemeTokens } from "../src/utils/export-document";

describe("export-cards", () => {
  it("defines exact 1x dimensions for 3:4, 4:5, and 1:1 decks", () => {
    expect(CARD_ASPECT_DIMENSIONS["3:4"]).toMatchObject({
      width: 540,
      height: 720,
    });
    expect(CARD_ASPECT_DIMENSIONS["4:5"]).toMatchObject({
      width: 540,
      height: 675,
    });
    expect(CARD_ASPECT_DIMENSIONS["1:1"]).toMatchObject({
      width: 540,
      height: 540,
    });
  });

  it("splits measured blocks across pages, avoids orphan headings, and preserves oversized blocks", () => {
    const pages = paginateMeasuredBlocks(
      [
        { html: "<p>A</p>", height: 180, isHeading: false },
        { html: "<h2>Section</h2>", height: 50, isHeading: true },
        { html: "<p>Body under section</p>", height: 120, isHeading: false },
        { html: "<pre>Oversized</pre>", height: 900, isHeading: false },
        { html: "<p>Tail</p>", height: 80, isHeading: false },
      ],
      300,
    );
    // Heading + body (170) wouldn't fit after A (180), so heading moves with its body
    expect(pages).toEqual([
      ["<p>A</p>"],
      ["<h2>Section</h2>", "<p>Body under section</p>"],
      ["<pre>Oversized</pre>"],
      ["<p>Tail</p>"],
    ]);
  });

  it("builds numbered cover + body cards and standalone deck HTML", () => {
    const rendered = {
      bodyHtml:
        '<section data-blog-studio-theme="classic"><p>One</p><p>Two</p></section>',
      hasMath: false,
      hasMermaid: false,
      themeTokens: resolveThemeTokens("classic"),
      plainText: "One Two",
      referencesHeading: "References",
    };
    const article = {
      title: "Card Deck Title",
      summary: "Summary on cover",
      body: "One\n\nTwo",
      tags: ["design"],
      publishedAt: "2026-10-02T00:00:00.000Z",
    };

    const result = paginateArticleIntoCards(rendered, article, {
      aspect: "3:4",
      includeCoverCard: true,
      includeTitle: true,
      includeMeta: true,
      includeSummary: true,
      footerText: "Footer Note",
    });

    expect(result.pages.length).toBeGreaterThanOrEqual(2);
    expect(result.pages[0]?.kind).toBe("cover");
    expect(result.pages[0]?.html).toContain("Card Deck Title");
    expect(result.pages[0]?.html).toContain("1 / " + result.pages.length);
    const last = result.pages[result.pages.length - 1]!;
    expect(last.html).toContain(`${result.pages.length} / ${result.pages.length}`);

    const deckHtml = buildCardsExportHtmlDocument(result, rendered, article.title);
    expect(deckHtml).toContain('data-card-index="0"');
    expect(deckHtml).toContain(`data-card-index="${result.pages.length - 1}"`);
    expect(deckHtml).toContain("width:540px;height:720px;");
    expect(deckHtml).toContain("background: #ffffff;");
    expect(deckHtml).not.toContain("KaTeX_Main");

    const previewDeckHtml = buildCardsExportHtmlDocument(
      result,
      rendered,
      article.title,
      { previewMode: true },
    );
    expect(previewDeckHtml).toContain("background: transparent;");
    expect(previewDeckHtml).toContain("gap: 18px;");
  });

  it("splits multi-item ordered lists into units and re-merges consecutive slices with preserved start index", () => {
    const blocks = splitBodyIntoCardBlocks(
      '<section data-blog-studio-theme="classic"><ol><li>One</li><li>Two</li><li>Three</li><li>Four</li></ol></section>',
    );
    const units = decomposeBlocksIntoUnits(blocks);
    expect(units).toHaveLength(4);
    expect(units.every((u) => u.tagName === "LI")).toBe(true);

    const firstHtml = mergeCardUnitsToHtml(units.slice(0, 2));
    const secondHtml = mergeCardUnitsToHtml(units.slice(2));
    expect(firstHtml).toBe('<ol start="1"><li>One</li><li>Two</li></ol>');
    expect(secondHtml).toBe('<ol start="3"><li>Three</li><li>Four</li></ol>');
  });

  it("prepends inline article header on card 1 and hides running head when includeCoverCard is false", () => {
    const rendered = {
      bodyHtml:
        '<section data-blog-studio-theme="classic"><p>First paragraph.</p></section>',
      hasMath: false,
      hasMermaid: false,
      themeTokens: resolveThemeTokens("classic"),
      plainText: "First paragraph.",
      referencesHeading: "References",
    };
    const result = paginateArticleIntoCards(
      rendered,
      {
        title: "No Cover Title",
        summary: "No cover summary",
        body: "First paragraph.",
        tags: ["tag1"],
        publishedAt: "2026-10-02T00:00:00.000Z",
      },
      {
        aspect: "3:4",
        includeCoverCard: false,
        includeTitle: true,
        includeMeta: true,
        includeSummary: true,
      },
    );
    expect(result.pages[0]?.kind).toBe("body");
    expect(result.pages[0]?.hasRunningHead).toBe(false);
    expect(result.pages[0]?.html).toContain("export-article-header");
    expect(result.pages[0]?.html).toContain("No Cover Title");
    expect(result.pages[0]?.html).not.toContain("export-card-head");
  });

  it("tokenizes prose paragraphs into complete sentences while keeping inline tags intact", () => {
    const res = tokenizeParagraphHtml(
      '<p>第一句含 <code>excludeFromRss</code> 字段。第二句说明原因！第三句总结。</p>',
    );
    expect(res).not.toBeNull();
    expect(res!.tokens).toHaveLength(3);
    expect(res!.tokens[0]).toBe(
      "第一句含 <code>excludeFromRss</code> 字段。",
    );
    expect(res!.tokens[1]).toBe("第二句说明原因！");
    expect(res!.tokens[2]).toBe("第三句总结。");
  });

  it("never breaks inside parentheses, initials, or inline citations (Albert O. Hirschman regression)", () => {
    const res = tokenizeParagraphHtml(
      '<p>特征 <span>[4]</span>，凯约瓦视非强制的自愿性为前提 <span>[1]</span>，尤尔的“可协商后果”<span>[6]</span> 也预设了离场不危及生计。经济学家兼社会学家阿尔伯特·赫希曼（Albert O. Hirschman）在《退出、呼吁与忠诚》中指出，“退出”（exit）究竟是真实选项还是空洞形式，取决于离开一套制度或规则体系的代价高低 <span>[17]</span>。当游戏融入现实生产，退出成本便成为调节双母题权重的连接点。</p>',
    );
    expect(res).not.toBeNull();
    expect(res!.tokens).toHaveLength(3);
    expect(res!.tokens[0]?.endsWith("也预设了离场不危及生计。")).toBe(true);
    expect(res!.tokens[1]).toContain("（Albert O. Hirschman）");
    expect(res!.tokens[1]?.endsWith("<span>[17]</span>。")).toBe(true);
    expect(res!.tokens[2]).toBe(
      "当游戏融入现实生产，退出成本便成为调节双母题权重的连接点。",
    );
  });

  it("handles English abbreviations, initials, decimals, and quoted sentences cleanly", () => {
    const res = tokenizeParagraphHtml(
      '<p>Dr. Smith and J. P. Carse studied e.g. games in v1.2 (see Fig. 3). However, Prof. Suits disagreed! "Play is voluntary." Then he left.</p>',
    );
    expect(res).not.toBeNull();
    expect(res!.tokens).toEqual([
      "Dr. Smith and J. P. Carse studied e.g. games in v1.2 (see Fig. 3).",
      "However, Prof. Suits disagreed!",
      "&quot;Play is voluntary.&quot;",
      "Then he left.",
    ]);
  });

  it("decomposes references section into heading + per-entry units and paginates all 12 across multiple cards", () => {
    const refItems = Array.from(
      { length: 12 },
      (_, idx) =>
        `<p style="margin:6px 0;font-size:13px;">[${idx + 1}] Author ${idx + 1}, <em>Book Title Number ${idx + 1} About Play and Cultural Boundaries</em>. Academic Press, 19${60 + idx}, doi:10.1234/example.${idx + 1}.</p>`,
    ).join("");
    const bodyHtml = `<section data-blog-studio-theme="classic"><p>Intro text.</p><section data-blog-studio-references="1" style="margin:28px 0 12px;padding-top:16px;border-top:1px solid #e5e7eb;"><h3 style="margin:0 0 10px;">参考文献</h3>${refItems}</section></section>`;

    const blocks = splitBodyIntoCardBlocks(bodyHtml);
    const units = decomposeBlocksIntoUnits(blocks);
    expect(units[0]?.tagName).toBe("P");
    expect(units[1]).toMatchObject({ tagName: "H3", isHeading: true });
    expect(units.slice(2)).toHaveLength(12);
    expect(units.slice(2).every((u) => u.isRefItem === true)).toBe(true);

    const rendered = {
      bodyHtml,
      hasMath: false,
      hasMermaid: false,
      themeTokens: resolveThemeTokens("classic"),
      plainText: "Intro text.",
      referencesHeading: "参考文献",
    };
    const result = paginateArticleIntoCards(
      rendered,
      {
        title: "Refs Deck",
        body: "Intro text.",
      },
      {
        aspect: "3:4",
        includeCoverCard: false,
        includeTitle: true,
        includeMeta: false,
        includeSummary: false,
      },
    );
    expect(result.pages.length).toBeGreaterThanOrEqual(2);
    const combinedHtml = result.pages.map((p) => p.html).join("\n");
    for (let i = 1; i <= 12; i += 1) {
      expect(combinedHtml).toContain(`[${i}]`);
    }
    expect(combinedHtml).toContain("export-card-ref-heading");
    expect(combinedHtml).toContain("export-card-ref-item");
  });
});
