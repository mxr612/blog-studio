import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../src/server/index.js";

describe("@mxr612/blog-sdk/server markdown", () => {
  it("renders GFM, math, mermaid, and html-embed while stripping unsafe markup", () => {
    const md = [
      "## Section One",
      "",
      "Inline math $E = mc^2$ and **bold** and `raw $not_math$`.",
      "",
      "$$",
      "\\int_0^1 x^2 \\, dx = \\frac{1}{3}",
      "$$",
      "",
      "```mermaid",
      "graph TD",
      "  A --> B",
      "```",
      "",
      "```html-embed",
      '<figure style="text-align:center"><img src="/uploads/demo.png" onclick="alert(1)"><script>evil()</script><a href="javascript:alert(2)">bad</a></figure>',
      "```",
    ].join("\n");

    const html = renderMarkdown(md);
    expect(html).toContain("<h2>Section One</h2>");
    expect(html).toContain('class="katex"');
    expect(html).toContain('class="mermaid-block"');
    expect(html).toContain('class="html-embed"');
    expect(html).toContain("$not_math$");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("onclick");
    expect(html).not.toContain("javascript:");
  });

  it("supports MathML output mode for RSS feeds", () => {
    const html = renderMarkdown("Formula $x^2 + y^2 = z^2$.", {
      math: "mathml",
    });
    expect(html).toContain("<math");
    expect(html).not.toContain('class="katex-html"');
  });
});
