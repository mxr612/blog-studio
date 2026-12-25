import { describe, expect, it } from "vitest";
import {
  absolutizeMarkdownUploads,
  buildExportMarkdown,
  expandMarkdownCitations,
  sanitizeExportFilename,
} from "../src/utils/export-markdown";

const SAMPLE_BIB = `@article{smith2024,
  title = {Clear Writing in Practice},
  author = {Smith, Alice and Jones, Bob},
  journal = {Journal of Clarity},
  year = {2024},
  volume = {12},
  pages = {1--18}
}`;

describe("export-markdown", () => {
  it("sanitizes filenames safely and falls back to slug or default", () => {
    expect(sanitizeExportFilename('A/B:C*D?"<E>|F', "slug-a")).toBe(
      "A-B-C-D-E-F",
    );
    expect(sanitizeExportFilename("   ...   ", "my-post_1")).toBe("my-post_1");
    expect(sanitizeExportFilename("", "", "fallback-name")).toBe(
      "fallback-name",
    );
    expect(sanitizeExportFilename("a".repeat(120), "slug")).toHaveLength(80);
  });

  it("absolutizes /uploads/ links outside fenced and inline code only", () => {
    const md = [
      "![cover](/uploads/cover.png)",
      "See [file](/uploads/doc.pdf) and `![code](/uploads/inline.png)`.",
      "```md",
      "![fenced](/uploads/fenced.png)",
      "```",
      "~~~md",
      "[tilde](/uploads/tilde.pdf)",
      "~~~",
      "![ok](https://cdn.example.com/a.png)",
    ].join("\n");

    const out = absolutizeMarkdownUploads(md, "https://blog.example.com///");
    expect(out).toContain("![cover](https://blog.example.com/uploads/cover.png)");
    expect(out).toContain(
      "See [file](https://blog.example.com/uploads/doc.pdf)",
    );
    expect(out).toContain("`![code](/uploads/inline.png)`");
    expect(out).toContain("![fenced](/uploads/fenced.png)");
    expect(out).toContain("[tilde](/uploads/tilde.pdf)");
    expect(out).toContain("![ok](https://cdn.example.com/a.png)");
  });

  it("expands Pandoc citations and appends References outside code", () => {
    const md =
      "As shown earlier [@smith2024], clarity matters. Literal `[@smith2024]` stays.";
    const out = expandMarkdownCitations(md, SAMPLE_BIB, "apa");
    expect(out).not.toMatch(/As shown earlier \[@smith2024\]/);
    expect(out).toContain("Smith");
    expect(out).toContain("2024");
    expect(out).toContain("Literal `[@smith2024]` stays.");
    expect(out).toContain("## References");
    expect(out).toContain("Clear Writing in Practice");
  });

  it("builds clean body Markdown vs full Blog Studio frontmatter", () => {
    const article = {
      title: "Hello Export",
      summary: "Short summary line",
      body: "Body with ![img](/uploads/a.png) and [@smith2024].",
      tags: ["notes", "writing"],
      status: "published" as const,
      slug: "hello-export",
      publishedAt: "2026-10-01T00:00:00.000Z",
      bibliography: SAMPLE_BIB,
      citationStyle: "apa" as const,
      baseUrl: "https://example.test",
      excludeFromRss: true,
    };

    const clean = buildExportMarkdown(article, {
      mode: "clean",
      citationMode: "expand",
      absolutizeUploads: true,
      includeTitle: true,
      includeSummary: true,
    });
    expect(clean.startsWith("# Hello Export\n\n> Short summary line\n\n")).toBe(
      true,
    );
    expect(clean).toContain("https://example.test/uploads/a.png");
    expect(clean).toContain("## References");
    expect(clean).not.toMatch(/^---\n/);

    const withFm = buildExportMarkdown(article, {
      mode: "frontmatter",
      citationMode: "keep-pandoc",
      absolutizeUploads: false,
      includeTitle: true,
      includeSummary: true,
    });
    expect(withFm.startsWith("---\n")).toBe(true);
    expect(withFm).toContain("slug: hello-export");
    expect(withFm).toContain("excludeFromRss: true");
    expect(withFm).toContain("[@smith2024]");
    expect(withFm).toContain("@article{smith2024");
    expect(withFm).toContain("/uploads/a.png");
  });

  it("strips Milkdown resize ratios in clean mode outside code while preserving them in frontmatter mode", () => {
    const article = {
      title: "Image Ratio",
      body: [
        "![1.00](/uploads/a.jpg)",
        "![campus|0.75](/uploads/b.jpg)",
        "`![1.00](/uploads/inline.jpg)`",
      ].join("\n\n"),
      status: "published" as const,
      slug: "image-ratio",
    };

    const clean = buildExportMarkdown(article, {
      mode: "clean",
      citationMode: "expand",
      absolutizeUploads: false,
      includeTitle: false,
      includeSummary: false,
    });
    expect(clean).toContain("![](/uploads/a.jpg)");
    expect(clean).toContain("![campus](/uploads/b.jpg)");
    expect(clean).toContain("`![1.00](/uploads/inline.jpg)`");

    const withFm = buildExportMarkdown(article, {
      mode: "frontmatter",
      citationMode: "keep-pandoc",
      absolutizeUploads: false,
      includeTitle: false,
      includeSummary: false,
    });
    expect(withFm).toContain("![1.00](/uploads/a.jpg)");
    expect(withFm).toContain("![campus|0.75](/uploads/b.jpg)");
  });
});
