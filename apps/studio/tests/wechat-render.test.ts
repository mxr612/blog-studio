import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  canRenderInlineLatexAsHtml,
  extractWechatRenderAssets,
  renderWechatArticleHtml,
  stripLeadingFrontmatter,
  unescapeMarkdownText,
  WECHAT_THEME_STYLES,
} from "@mxr612/blog-cli/wechat-render";
import {
  decodeHtmlEntities,
  wechatHtmlToMarkdown,
} from "@mxr612/blog-cli/wechat-html-to-md";
import {
  isWechatCdnUrl,
  prepareWechatArticleForUpload,
} from "@mxr612/blog-cli/wechat-shared";
import {
  accountWorkspaceKey,
  isWechatSiteUrl,
  listSavedSites,
  normalizeBaseUrl,
  normalizeWechatSiteUrl,
  resolveConnection,
  siteHostLabel,
  WECHAT_THEMES,
  WECHAT_THEME_IDS,
} from "@mxr612/blog-cli/config";

describe("wechat-render", () => {
  it("supports all 5 curated inline-CSS themes with distinct accent tokens", () => {
    expect(WECHAT_THEMES).toHaveLength(5);
    const md = "## 标题\n\n一段包含 **加粗** 和 `code()` 的正文。";

    const accents = new Set<string>();
    for (const themeId of WECHAT_THEME_IDS) {
      const tokens = WECHAT_THEME_STYLES[themeId];
      accents.add(tokens.accent);
      const rendered = renderWechatArticleHtml(md, { theme: themeId });
      expect(rendered.theme).toBe(themeId);
      expect(rendered.html).toContain(`data-blog-studio-theme="${themeId}"`);
      expect(rendered.html).toContain("<h2");
      expect(rendered.html).toContain("<strong");
      expect(rendered.html).toContain("<code");
      expect(rendered.html).toContain("一段包含");
    }
    expect(accents.size).toBe(5);
  });

  it("converts external links into numbered footnotes while keeping mp.weixin.qq.com links inline", () => {
    const md = [
      "参考 [Blog Studio](https://example.com/studio \"主页\") 和",
      "[微信文章](https://mp.weixin.qq.com/s/abc123) 以及",
      "[重复外链](https://example.com/studio)。",
    ].join("\n\n");

    const withFootnotes = renderWechatArticleHtml(md, {
      theme: "lapis",
      footnoteLinks: true,
    });
    expect(withFootnotes.footnotes).toEqual([
      {
        index: 1,
        label: "Blog Studio",
        url: "https://example.com/studio",
      },
    ]);
    expect(withFootnotes.html).toContain("[1]");
    expect(withFootnotes.html).toContain("参考链接");
    expect(withFootnotes.html).toContain(
      'href="https://mp.weixin.qq.com/s/abc123"',
    );
    expect(withFootnotes.html).not.toContain('href="https://example.com/studio"');

    const withoutFootnotes = renderWechatArticleHtml(md, {
      footnoteLinks: false,
    });
    expect(withoutFootnotes.footnotes).toEqual([]);
    expect(withoutFootnotes.html).not.toContain("参考链接");
    expect(withoutFootnotes.html).toContain('href="https://example.com/studio"');
  });

  it("preserves whitespace indentation via &nbsp;, syntax highlights code, and renders tables & task lists", () => {
    const md = [
      "---",
      "title: 测试 Frontmatter",
      "status: draft",
      "---",
      "",
      "```ts",
      "export function greet(name: string) {",
      "  return `hi ${name}`;",
      "}",
      "```",
      "",
      "| 列A | 列B |",
      "| :--- | ---: |",
      "| 左对齐 | 42 |",
      "",
      "- [x] 已完成",
      "- [ ] 待办",
      "  - 子项",
      "",
      "> 引用块 **重点**",
      "> 第二行",
    ].join("\n");

    expect(stripLeadingFrontmatter(md)).not.toContain("测试 Frontmatter");

    const rendered = renderWechatArticleHtml(md, { theme: "academic" });
    expect(rendered.html).not.toContain("测试 Frontmatter");
    expect(rendered.html).toContain("&nbsp;&nbsp;");
    expect(rendered.html).toContain("export");
    expect(rendered.html).toContain("<table");
    expect(rendered.html).toContain("text-align:right");
    expect(rendered.html).toContain("☑");
    expect(rendered.html).toContain("☐");
    expect(rendered.html).toContain("<blockquote");
  });

  it("extracts & substitutes visualMap assets (LaTeX/Mermaid), citations, and escapes XSS", () => {
    const md = [
      "# 安全测试",
      "",
      "<script>alert(1)</script>",
      "",
      "[坏链接](javascript:alert(1))",
      "",
      "引文 [@vaswani2017]。",
      "",
      "$$",
      "E = mc^2",
      "$$",
      "",
      "```mermaid",
      "graph TD",
      "  A --> B",
      "```",
    ].join("\n");

    const assets = extractWechatRenderAssets(md);
    expect(assets.blockLatex).toEqual(["E = mc^2"]);
    expect(assets.mermaidBlocks).toEqual(["graph TD\n  A --> B"]);

    const rendered = renderWechatArticleHtml(md, {
      theme: "warm",
      visualMap: new Map([
        ["latex:E = mc^2", { src: "data:image/png;base64,AAA", width: 200, height: 60 }],
        ["mermaid:graph TD\n  A --> B", { src: "https://mmbiz.qpic.cn/mmbiz_png/mermaid/0" }],
      ]),
      citationLabels: new Map([["@vaswani2017", "(Vaswani et al., 2017)"]]),
      referencesHtml: ["Vaswani et al. (2017). <i>Attention Is All You Need</i>."],
      referencesHeading: "参考文献",
    });

    expect(rendered.html).not.toContain("<script>alert(1)</script>");
    expect(rendered.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(rendered.html).not.toContain("javascript:alert");
    expect(rendered.html).toContain('src="data:image/png;base64,AAA"');
    expect(rendered.html).toContain(
      'src="https://mmbiz.qpic.cn/mmbiz_png/mermaid/0"',
    );
    expect(rendered.html).toContain("(Vaswani et al., 2017)");
    expect(rendered.html).toContain("参考文献");
    expect(rendered.imageUrls).toEqual([
      "data:image/png;base64,AAA",
      "https://mmbiz.qpic.cn/mmbiz_png/mermaid/0",
    ]);
  });

  it("converts WeChat HTML back to clean Markdown (data-src, nested sections, spans, tables, code)", () => {
    expect(decodeHtmlEntities("A &amp; B &nbsp; &lt;tag&gt;")).toBe(
      "A & B   <tag>",
    );

    const wxHtml = `
      <section data-role="outer">
        <section>
          <h2>二级标题</h2>
          <p><span style="font-weight: bold;">重要说明</span>与<span style="font-style: italic">斜体</span>以及<a href="https://example.com">链接</a></p>
          <p><img data-src="//mmbiz.qpic.cn/mmbiz_png/test/640" alt="封面图" /></p>
          <blockquote><p>引用段落</p></blockquote>
          <ul><li>第一项</li><li>第二项</li></ul>
          <pre><code class="language-js">const&nbsp;x&nbsp;=&nbsp;1;<br/>console.log(x);</code></pre>
          <table><thead><tr><th>名称</th><th>值</th></tr></thead><tbody><tr><td>Foo</td><td>Bar</td></tr></tbody></table>
        </section>
      </section>
    `;

    const md = wechatHtmlToMarkdown(wxHtml);
    expect(md).toContain("## 二级标题");
    expect(md).toContain("**重要说明**");
    expect(md).toContain("*斜体*");
    expect(md).toContain("[链接](https://example.com)");
    expect(md).toContain("![封面图](https://mmbiz.qpic.cn/mmbiz_png/test/640)");
    expect(md).toContain("> 引用段落");
    expect(md).toContain("- 第一项");
    expect(md).toContain("- 第二项");
    expect(md).toContain("```js");
    expect(md).toContain("const x = 1;");
    expect(md).toContain("| 名称 | 值 |");
    expect(md).toContain("| Foo | Bar |");
  });

  it("renders WeChat-compatible section figures (not <figure>), detects mmecoa/mmbiz CDNs, and strips Mac code-header dots on pull", () => {
    expect(isWechatCdnUrl("http://mmecoa.qpic.cn/sz_mmecoa_png/abc/0")).toBe(
      true,
    );
    expect(isWechatCdnUrl("https://mmbiz.qpic.cn/mmbiz_png/abc/0")).toBe(true);
    expect(isWechatCdnUrl("https://mmecoa.qlogo.cn/mmecoa_png/abc/0")).toBe(
      true,
    );
    expect(isWechatCdnUrl("https://example.com/image.png")).toBe(false);

    const rendered = renderWechatArticleHtml(
      "![示例图](https://mmecoa.qpic.cn/sz_mmecoa_png/abc/0)\n\n```ts\nconst x = 1;\n```\n",
      { theme: "classic" },
    );
    expect(rendered.html).toContain('<section data-blog-studio-figure="1"');
    expect(rendered.html).not.toContain("<figure");
    expect(rendered.html).not.toContain("<figcaption");

    const pulledClassic = wechatHtmlToMarkdown(rendered.html);
    expect(pulledClassic).toContain("```ts");
    expect(pulledClassic).toContain("const x = 1;");
    expect(pulledClassic).not.toContain("●");

    const renderedMinimal = renderWechatArticleHtml(
      "```python\nprint('ok')\n```\n",
      { theme: "minimal" },
    );
    const pulledMinimal = wechatHtmlToMarkdown(renderedMinimal.html);
    expect(pulledMinimal).toContain("```python");
    expect(pulledMinimal).toContain("print('ok')");
  });

  it("strips Milkdown image-block resize ratios from WeChat captions and alt text", () => {
    const bareRatio = renderWechatArticleHtml(
      "![1.00](https://example.com/a.jpg)",
      { theme: "classic" },
    );
    expect(bareRatio.html).not.toContain("1.00");
    expect(bareRatio.html).not.toContain("<p ");
    expect(bareRatio.plainText).not.toContain("1.00");

    const ratioWithTitle = renderWechatArticleHtml(
      '![0.75](https://example.com/b.jpg "教室一角")',
      { theme: "classic" },
    );
    expect(ratioWithTitle.html).not.toContain("0.75");
    expect(ratioWithTitle.html).toContain(">教室一角</p>");
    expect(ratioWithTitle.plainText).toContain("[图片: 教室一角]");

    const altWithRatio = renderWechatArticleHtml(
      "![校园|0.80](https://example.com/c.jpg)",
      { theme: "classic" },
    );
    expect(altWithRatio.html).not.toContain("|0.80");
    expect(altWithRatio.html).toContain('alt="校园"');
    expect(altWithRatio.html).toContain(">校园</p>");

    const plainAlt = renderWechatArticleHtml(
      "![示例图](https://example.com/d.jpg)",
      { theme: "classic" },
    );
    expect(plainAlt.html).toContain(">示例图</p>");
  });

  it("handles CommonMark escapes, HTML entities, autolinks, ATX hashes, emphasis edges, GFM tables, and code URLs", () => {
    expect(unescapeMarkdownText("Skill\\&Cli \\<tag\\>")).toBe("Skill&Cli <tag>");

    const md = [
      "## 文枢学术Skill\\&Cli上线",
      "",
      "## 学习 C#",
      "",
      "&#x20;",
      "",
      "类型 Array\\<string\\> &amp; 破折号&mdash;正文<br />第二行",
      "",
      "参考 <https://example.com/a?x=1&y=2>。",
      "",
      "***粗斜体***，foo__bar__baz，2 * 3 * 4，以及 `**code**` 里的 **加粗**。",
      "",
      "| 列1 | 列2 |",
      "| - | :-: |",
      "| a\\&b | 第一行<br>第二行 |",
      "",
      "```js",
      "const url = 'https://example.com/path'; // real comment",
      "```",
      "",
      "```text",
      "endpoint: https://example.com/bare // not a JS comment",
      "```",
    ].join("\n");

    const rendered = renderWechatArticleHtml(md, {
      theme: "classic",
      footnoteLinks: true,
    });

    expect(rendered.html).toContain("文枢学术Skill&amp;Cli上线");
    expect(rendered.html).not.toContain("\\&amp;");
    expect(rendered.plainText).toContain("文枢学术Skill&Cli上线");
    expect(rendered.html).toContain("学习 C#");
    expect(rendered.html).not.toContain("&amp;#x20;");
    expect(rendered.html).toContain("Array&lt;string&gt; &amp; 破折号—正文<br/>第二行");
    expect(rendered.footnotes).toEqual([
      {
        index: 1,
        label: "https://example.com/a?x=1&y=2",
        url: "https://example.com/a?x=1&y=2",
      },
    ]);
    expect(rendered.html).toContain("<strong");
    expect(rendered.html).toContain("粗斜体");
    expect(rendered.html).toContain("foo__bar__baz");
    expect(rendered.html).toContain("2 * 3 * 4");
    expect(rendered.html).toContain("<th");
    expect(rendered.html).toContain("text-align:center");
    expect(rendered.html).toContain("a&amp;b");
    expect(rendered.html).toContain("第一行<br/>第二行");
    expect(rendered.plainText).toContain("a&b\t第一行\n第二行");
    expect(rendered.html).toContain("// real comment");
    expect(rendered.html).toContain("&#39;https://example.com/path&#39;");
    expect(rendered.html).not.toContain("// not a JS comment</span>");
  });

  it("handles hybrid inline math, fenced latex blocks, currency guards, and exact image width hints", () => {
    expect(canRenderInlineLatexAsHtml("t")).toBe(true);
    expect(canRenderInlineLatexAsHtml("s_p")).toBe(true);
    expect(canRenderInlineLatexAsHtml("n_1 + n_2 - 2")).toBe(true);
    expect(canRenderInlineLatexAsHtml("\\alpha \\le 0.05")).toBe(true);
    expect(canRenderInlineLatexAsHtml("x_i^2")).toBe(false);
    expect(canRenderInlineLatexAsHtml("\\frac{1}{n}")).toBe(false);
    expect(canRenderInlineLatexAsHtml("\\bar{X}_1")).toBe(false);
    expect(canRenderInlineLatexAsHtml("\\sqrt{x}")).toBe(false);

    const md = [
      "价格 $100、折扣 $50，区间 $100和$50，但统计量 $t$ 与合并标准差 $s_p$ 和样本均值 $\\bar{X}_1$。",
      "",
      "$$",
      "s_p = \\sqrt{\\frac{(n_1-1)s_1^2}{n_1+n_2-2}}",
      "$$",
      "",
      "```latex",
      "df = n_1 + n_2 - 2",
      "```",
    ].join("\n");

    const assets = extractWechatRenderAssets(md);
    expect(assets.inlineLatex).toEqual(["t", "s_p", "\\bar{X}_1"]);
    expect(assets.blockLatex).toEqual([
      "s_p = \\sqrt{\\frac{(n_1-1)s_1^2}{n_1+n_2-2}}",
      "df = n_1 + n_2 - 2",
    ]);

    const rendered = renderWechatArticleHtml(md, {
      theme: "classic",
      visualMap: new Map([
        [
          "latex-inline:\\bar{X}_1",
          {
            src: "data:image/png;base64,BARX1",
            width: 24,
            height: 20,
            baselineOffset: 3.4,
          },
        ],
        [
          "latex:s_p = \\sqrt{\\frac{(n_1-1)s_1^2}{n_1+n_2-2}}",
          { src: "data:image/png;base64,SQRT", width: 218, height: 64 },
        ],
        [
          "latex:df = n_1 + n_2 - 2",
          { src: "data:image/png;base64,DF", width: 152, height: 28 },
        ],
      ]),
    });

    expect(rendered.html).toContain("价格 $100、折扣 $50");
    expect(rendered.html).toContain("$100和$50");
    expect(rendered.html).toContain('data-blog-studio-math="inline-html"');
    expect(rendered.html).toContain(">t</i>");
    expect(rendered.html).toContain(">s</i><sub");
    expect(rendered.html).toContain('data-blog-studio-math="inline"');
    expect(rendered.html).toContain('width="24"');
    expect(rendered.html).toContain("width:24px;");
    expect(rendered.html).toContain("vertical-align:-3.4px;");
    expect(rendered.html).toContain('data-blog-studio-math="block"');
    expect(rendered.html).toContain('width="218"');
    expect(rendered.html).toContain("width:218px;");
    expect(rendered.html).toContain('width="152"');
    expect(rendered.html).toContain("width:152px;");
  });

  it("skips math formula images for auto-cover fallback and unescapes digest fallback", async () => {
    const formulaPng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const realPhotoPng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mNk+M9QzwAEjAwMAAxIAQMBM7S1AAAAAElFTkSuQmCC";

    const uploads: string[] = [];
    const thumbs: Buffer[] = [];
    const mockClient = {
      uploadImage: async (filename: string, opts?: { buffer?: Buffer }) => {
        uploads.push(`${filename}:${opts?.buffer?.length ?? 0}`);
        return {
          url: `https://mmbiz.qpic.cn/mmbiz_png/${uploads.length}/0`,
        };
      },
      uploadThumbImage: async (_filename: string, opts?: { buffer?: Buffer }) => {
        if (opts?.buffer) thumbs.push(opts.buffer);
        return { mediaId: "thumb_media_1", url: "https://mmbiz.qpic.cn/thumb/0" };
      },
    };

    const html = [
      `<section data-blog-studio-theme="classic">`,
      `<section data-blog-studio-figure="1"><img data-blog-studio-math="block" src="${formulaPng}" alt="E=mc^2" width="120" /></section>`,
      `<section data-blog-studio-figure="1"><img src="${realPhotoPng}" alt="photo" /></section>`,
      `</section>`,
    ].join("");

    const prepared = await prepareWechatArticleForUpload({
      markdown: "## 文枢学术Skill\\&Cli上线",
      preRenderedHtml: html,
      preRenderedPlainText: "",
      title: "文枢学术Skill&Cli上线",
      client: mockClient,
    });

    expect(uploads).toHaveLength(2);
    expect(prepared.uploadedImageCount).toBe(2);
    expect(prepared.article.thumbMediaId).toBe("thumb_media_1");
    expect(prepared.article.digest).toContain("文枢学术Skill&Cli上线");
    expect(prepared.article.digest).not.toContain("\\&");
    expect(thumbs[0]).toEqual(
      Buffer.from(realPhotoPng.split(",")[1]!, "base64"),
    );

    // Formula-only article falls back to solid theme PNG cover, not the formula image
    const mathOnlyThumbs: Buffer[] = [];
    await prepareWechatArticleForUpload({
      markdown: "Only formula",
      preRenderedHtml: `<section><img data-blog-studio-math="inline" src="${formulaPng}" alt="x" width="12" /></section>`,
      title: "Formula only",
      client: {
        uploadImage: async () => ({ url: "https://mmbiz.qpic.cn/mmbiz_png/m/0" }),
        uploadThumbImage: async (_f: string, opts?: { buffer?: Buffer }) => {
          if (opts?.buffer) mathOnlyThumbs.push(opts.buffer);
          return { mediaId: "thumb_fallback" };
        },
      },
    });
    expect(mathOnlyThumbs[0]).not.toEqual(
      Buffer.from(formulaPng.split(",")[1]!, "base64"),
    );
  });

  it("renders pure-number inline math inside bold, handles nested emphasis, and preserves currency literals", () => {
    expect(canRenderInlineLatexAsHtml("0.5")).toBe(true);
    expect(canRenderInlineLatexAsHtml("0")).toBe(true);

    const md = [
      "严格来说，它检验的是**“从第一组随机抽一个值大于第二组随机抽一个值的概率是否不为 $0.5$”（随机优势 / Stochastic Dominance）**。",
      "",
      "嵌套与隔离：***粗体**加斜体*、***斜体*加粗体**、*斜体加**粗体***、**粗体加*斜体***、**外层 **内层** 继续**、*斜体 $a * b = 0.5$ 结束*、**链接 [docs](https://example.com/a__b*c) 说明**。",
      "",
      "货币护栏：价格 $100、折扣 $50，区间 $100和$50，$5-$10，10$20$，以及折扣$50，统计量$t$。",
    ].join("\n");

    const assets = extractWechatRenderAssets(md);
    expect(assets.inlineLatex).toContain("0.5");
    expect(assets.inlineLatex).toContain("a * b = 0.5");
    expect(assets.inlineLatex).toContain("t");
    expect(assets.inlineLatex).not.toContain("50，统计量");

    const rendered = renderWechatArticleHtml(md, {
      theme: "classic",
      footnoteLinks: true,
    });

    // $0.5$ inside bold is rendered natively as inline serif HTML, never literal "$0.5$"
    expect(rendered.html).not.toContain("$0.5$");
    expect(rendered.html).toMatch(
      /<strong[^>]*>[^<]*不为 <span data-blog-studio-math="inline-html"[^>]*><span style="font-style:normal;">0\.5<\/span><\/span>”/,
    );

    // Nested emphasis combinations
    expect(rendered.html).toMatch(
      /<em[^>]*><strong[^>]*>粗体<\/strong>加斜体<\/em>/,
    );
    expect(rendered.html).toMatch(
      /<strong[^>]*><em[^>]*>斜体<\/em>加粗体<\/strong>/,
    );
    expect(rendered.html).toMatch(
      /<em[^>]*>斜体加<strong[^>]*>粗体<\/strong><\/em>/,
    );
    expect(rendered.html).toMatch(
      /<strong[^>]*>粗体加<em[^>]*>斜体<\/em><\/strong>/,
    );
    expect(rendered.html).toMatch(
      /<strong[^>]*>外层 <strong[^>]*>内层<\/strong> 继续<\/strong>/,
    );
    // `*` inside inline math and `__` / `*` inside link URL do not break outer emphasis/bold
    expect(rendered.html).toMatch(
      /<em[^>]*>斜体 <span data-blog-studio-math="inline-html"[^>]*>.*<\/span> 结束<\/em>/,
    );
    expect(rendered.html).toMatch(
      /<strong[^>]*>链接 .*docs.* 说明<\/strong>/,
    );

    // Currency guards stay literal while trailing `$t$` still renders
    expect(rendered.html).toContain("价格 $100、折扣 $50");
    expect(rendered.html).toContain("$100和$50");
    expect(rendered.html).toContain("$5-$10");
    expect(rendered.html).toContain("10$20$");
    expect(rendered.html).toContain("折扣$50，统计量");
    expect(rendered.html).toContain(">t</i>");
  });

  it("supports suppress-author/prefixed Pandoc citations and mobile-safe inline math, code, and table wrapping", () => {
    const md = [
      "Braun 与 Clarke [-@braun_thematic_2021] 提出框架 [-@braun_using_2006; -@braun_thematic_2021]，参见 [see @braun_thematic_2021]。",
      "",
      "参数 $R_{b,t}$ 与 `car::leveneTest(score ~ group)`，以及普通方括号 [说明文字]。",
      "",
      "| 方法 | 特点 | 适用 | 说明 |",
      "| --- | --- | --- | --- |",
      "| Student's $t$ | 参数 | 正态 | 说明 |",
    ].join("\n");

    const rendered = renderWechatArticleHtml(md, {
      theme: "lapis",
      citationLabels: new Map([
        ["-@braun_thematic_2021", "(2021)"],
        ["-@braun_using_2006; -@braun_thematic_2021", "(2006, 2021)"],
        ["see @braun_thematic_2021", "(see Braun & Clarke, 2021)"],
      ]),
    });

    expect(rendered.html).toContain("(2021)");
    expect(rendered.html).toContain("(2006, 2021)");
    expect(rendered.html).toContain("(see Braun &amp; Clarke, 2021)");
    expect(rendered.html).toContain("[说明文字]");
    expect(rendered.html).toMatch(
      /<span data-blog-studio-math="inline-html"[^>]*white-space:nowrap;/,
    );
    expect(rendered.html).toMatch(
      /<code[^>]*word-break:normal;overflow-wrap:anywhere;/,
    );
    expect(rendered.html).toMatch(
      /<th[^>]*white-space:nowrap;word-break:normal;/,
    );
    expect(rendered.html).toMatch(
      /<td[^>]*min-width:84px;word-break:normal;overflow-wrap:break-word;/,
    );
  });
});

describe("multi-provider site-utils & config", () => {
  it("normalizes wechat:// URLs, redacts secrets, and keeps HTTP sites compatible", async () => {
    expect(isWechatSiteUrl("wechat://wx123456")).toBe(true);
    expect(isWechatSiteUrl("https://blog.example.com")).toBe(false);
    expect(normalizeWechatSiteUrl("WX_123456")).toBe("wechat://wx_123456");
    expect(normalizeBaseUrl("wechat://gh_abc123/")).toBe("wechat://gh_abc123");
    expect(normalizeBaseUrl("https://Blog.Example.com/")).toBe(
      "https://blog.example.com",
    );
    expect(siteHostLabel("wechat://wx123456")).toBe("wx123456");
    expect(accountWorkspaceKey("wechat://wx123456", "")).toMatch(
      /^wx123456_default-[0-9a-f]{12}$/,
    );

    const stored = {
      sites: {
        "https://blog.example.com": {
          token: "blog-secret-token",
          alias: "my-blog",
        },
        "wechat://wx123456": {
          provider: "wechat" as const,
          alias: "company-wx",
          wechat: {
            authMode: "openapi" as const,
            appId: "wx123456",
            appSecret: "super-secret-value",
            proxyUrl: "https://relay.example.com",
            defaultAuthor: "编辑部",
            defaultTheme: "lapis" as const,
          },
        },
        "wechat://gh_personal": {
          provider: "wechat" as const,
          alias: "personal-wx",
          wechat: {
            authMode: "web" as const,
            webToken: "987654321",
            webCookie: "slave_sid=secretcookie; bizuin=123",
            accountId: "gh_personal",
            accountName: "个人测试号",
          },
        },
      },
    };

    const listed = listSavedSites(stored);
    const jsonSerialized = JSON.stringify(listed);
    expect(jsonSerialized).not.toContain("super-secret-value");
    expect(jsonSerialized).not.toContain("secretcookie");
    expect(jsonSerialized).not.toContain("987654321");
    expect(jsonSerialized).not.toContain("blog-secret-token");

    const wxApiSite = listed.find((s) => s.url === "wechat://wx123456");
    expect(wxApiSite?.provider).toBe("wechat");
    expect(wxApiSite?.authType).toBe("wechat-openapi");
    expect(wxApiSite?.wechat?.hasSecret).toBe(true);
    expect(wxApiSite?.features).toEqual({
      posts: true,
      comments: false,
      links: false,
    });

    const wxWebSite = listed.find((s) => s.url === "wechat://gh_personal");
    expect(wxWebSite?.authType).toBe("wechat-web");
    expect(wxWebSite?.wechat?.hasWebSession).toBe(true);

    const conn = await resolveConnection({
      options: {},
      env: {
        POST_CLI_CONFIG: path.join(os.tmpdir(), "nonexistent-wechat-test-cfg.json"),
        WECHAT_APP_ID: "wx_env_test",
        WECHAT_APP_SECRET: "env_secret",
        WECHAT_PROXY_URL: "https://env-relay.example.com",
      },
      cwd: process.cwd(),
      allowDotEnv: false,
    });
    expect(conn.provider).toBe("wechat");
    expect(conn.baseUrl).toBe("wechat://wx_env_test");
    expect(conn.wechat?.appSecret).toBe("env_secret");
    expect(conn.wechat?.proxyUrl).toBe("https://env-relay.example.com");
  });

  it("keeps the first body image as auto-cover even when all or first body images are already cached", async () => {
    const { createHash } = await import("node:crypto");
    const img1 = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    const img2 = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    );
    const img1Hash = createHash("sha256").update(img1).digest("hex");
    const img1DataUrl = `data:image/png;base64,${img1.toString("base64")}`;
    const img2DataUrl = `data:image/png;base64,${img2.toString("base64")}`;
    const html = [
      `<section data-blog-studio-theme="minimal">`,
      `<section data-blog-studio-figure="1"><img src="${img1DataUrl}" alt="first" /></section>`,
      `<section data-blog-studio-figure="1"><img src="${img2DataUrl}" alt="second" /></section>`,
      `</section>`,
    ].join("");

    // Case 1: All body images already cached + matching existingBinding.coverHash -> reuses thumbMediaId, no solid black fallback
    const thumbsWhenAllCached: Buffer[] = [];
    const preparedCached = await prepareWechatArticleForUpload({
      markdown: "body",
      preRenderedHtml: html,
      title: "极简黑白测试",
      wechatMeta: { theme: "minimal" },
      uploadedAssetMap: {
        [img1DataUrl]: "https://mmbiz.qpic.cn/mmbiz_png/cached1/0",
        [img2DataUrl]: "https://mmbiz.qpic.cn/mmbiz_png/cached2/0",
      },
      existingBinding: {
        thumbMediaId: "existing_thumb_photo",
        thumbUrl: "https://mmbiz.qpic.cn/mmbiz_png/thumb1/0",
        coverHash: img1Hash,
      },
      client: {
        uploadImage: async () => {
          throw new Error("should not re-upload cached body images");
        },
        uploadThumbImage: async (_f: string, opts?: { buffer?: Buffer }) => {
          if (opts?.buffer) thumbsWhenAllCached.push(opts.buffer);
          return { mediaId: "unexpected_fallback" };
        },
      },
    });
    expect(thumbsWhenAllCached).toHaveLength(0);
    expect(preparedCached.article.thumbMediaId).toBe("existing_thumb_photo");
    expect(preparedCached.coverHash).toBe(img1Hash);

    // Case 2: All body images cached, no existingBinding -> uploads image #1, NOT solid black cover-minimal.png
    const thumbsNoBinding: Buffer[] = [];
    const preparedNoBinding = await prepareWechatArticleForUpload({
      markdown: "body",
      preRenderedHtml: html,
      title: "极简黑白测试",
      wechatMeta: { theme: "minimal" },
      uploadedAssetMap: {
        [img1DataUrl]: "https://mmbiz.qpic.cn/mmbiz_png/cached1/0",
        [img2DataUrl]: "https://mmbiz.qpic.cn/mmbiz_png/cached2/0",
      },
      client: {
        uploadImage: async () => {
          throw new Error("should not re-upload cached body images");
        },
        uploadThumbImage: async (_f: string, opts?: { buffer?: Buffer }) => {
          if (opts?.buffer) thumbsNoBinding.push(opts.buffer);
          return { mediaId: "thumb_from_first" };
        },
      },
    });
    expect(thumbsNoBinding).toHaveLength(1);
    expect(thumbsNoBinding[0]).toEqual(img1);
    expect(preparedNoBinding.article.thumbMediaId).toBe("thumb_from_first");

    // Case 3: Image #1 cached, image #2 newly added -> cover stays image #1, never hijacked by image #2
    const thumbsSecondNew: Buffer[] = [];
    await prepareWechatArticleForUpload({
      markdown: "body",
      preRenderedHtml: html,
      title: "极简黑白测试",
      wechatMeta: { theme: "minimal" },
      uploadedAssetMap: {
        [img1DataUrl]: "https://mmbiz.qpic.cn/mmbiz_png/cached1/0",
      },
      client: {
        uploadImage: async () => ({
          url: "https://mmbiz.qpic.cn/mmbiz_png/uploaded2/0",
        }),
        uploadThumbImage: async (_f: string, opts?: { buffer?: Buffer }) => {
          if (opts?.buffer) thumbsSecondNew.push(opts.buffer);
          return { mediaId: "thumb_still_first" };
        },
      },
    });
    expect(thumbsSecondNew).toHaveLength(1);
    expect(thumbsSecondNew[0]).toEqual(img1);
  });
});
