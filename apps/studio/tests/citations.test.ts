import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  normalizeCitationStyle,
  parseBibtex,
  parseCitationCluster,
  renderMarkdownWithCitations as sdkRenderMarkdownWithCitations,
  type RenderCitationsOptions,
} from "@mxr612/blog-sdk/server";

function testMarkdownToHtml(markdown: string): string {
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const blocks = markdown.replace(/\r\n?/g, "\n").trim().split(/\n{2,}/);
  const out = blocks
    .filter((b) => b.trim().length > 0)
    .map((block) => {
      const codeBlock = /^```[^\n]*\n([\s\S]*?)\n```$/.exec(block.trim());
      if (codeBlock) {
        return `<pre><code>${esc(codeBlock[1]!)}</code></pre>`;
      }
      const inline = esc(block.trim()).replace(
        /`([^`]+)`/g,
        (_m, code: string) => `<code>${code}</code>`,
      );
      return `<p>${inline}</p>`;
    })
    .join("\n");
  return out ? `${out}\n` : "";
}

function renderMarkdownWithCitations(
  markdown: string,
  options: Omit<RenderCitationsOptions, "renderMarkdown"> = {},
): string {
  return sdkRenderMarkdownWithCitations(markdown, {
    ...options,
    renderMarkdown: testMarkdownToHtml,
  });
}
import {
  applyInlineCitationAutocomplete,
  formatStudioCitations,
  matchInlineCitationAutocomplete,
  parseBibtexEntries,
  resolveInlineCitationCommit,
  serializeCitationCluster,
} from "../src/utils/citations";

const sampleBib = `
@inproceedings{vaswani2017,
  title={Attention Is All You Need},
  author={Vaswani, Ashish and Shazeer, Noam and Parmar, Niki},
  booktitle={Advances in Neural Information Processing Systems},
  year={2017}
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

@misc{unused2020,
  title={Never Cited Entry},
  author={Nobody, A.},
  year={2020}
}
`;

describe("citation parsing & CSL rendering", () => {
  it("keeps server and Studio CSL data bundles identical", async () => {
    const serverBundle = await readFile(
      path.resolve("packages/sdk/src/server/csl-data.json"),
      "utf8",
    );
    const studioBundle = await readFile(
      path.resolve("apps/studio/src/utils/csl-data.json"),
      "utf8",
    );
    expect(serverBundle).toBe(studioBundle);
    const parsed = JSON.parse(serverBundle) as {
      styles: Record<string, string>;
      locales: Record<string, string>;
    };
    expect(Object.keys(parsed.styles).sort()).toEqual([
      "apa",
      "chicago",
      "gb-t-7714",
      "ieee",
    ]);
    expect(Object.keys(parsed.locales).sort()).toEqual(["en-US", "zh-CN"]);
  });

  it("parses BibTeX entries and degrades gracefully on malformed input", () => {
    const entries = parseBibtex(sampleBib);
    expect(entries.map((e) => e.id)).toEqual([
      "vaswani2017",
      "zhang2024",
      "norman2013",
      "unused2020",
    ]);
    expect(parseBibtex("not valid bibtex {{{")).toEqual([]);
    expect(normalizeCitationStyle("IEEE")).toBe("ieee");
    expect(normalizeCitationStyle("unknown")).toBe("apa");
  });

  it("parses valid Pandoc citation clusters and rejects non-citations", () => {
    expect(parseCitationCluster("@vaswani2017")).toEqual([
      { key: "vaswani2017", suppressAuthor: false },
    ]);
    expect(
      parseCitationCluster("see @vaswani2017, p. 42; -@norman2013, ch. 3"),
    ).toEqual([
      {
        key: "vaswani2017",
        suppressAuthor: false,
        prefix: "see ",
        locator: "42",
        label: "page",
      },
      {
        key: "norman2013",
        suppressAuthor: true,
        locator: "3",
        label: "chapter",
      },
    ]);
    expect(parseCitationCluster("@norman2013, 12-15")).toEqual([
      {
        key: "norman2013",
        suppressAuthor: false,
        locator: "12-15",
        label: "page",
      },
    ]);

    expect(parseCitationCluster("")).toBeNull();
    expect(parseCitationCluster("x")).toBeNull();
    expect(parseCitationCluster("^fn1")).toBeNull();
    expect(parseCitationCluster("contact user@example.com")).toBeNull();
    expect(parseCitationCluster("plain text without key")).toBeNull();
  });

  it("renders APA (default) citations and hanging bibliography with backlinks", () => {
    const md =
      "First [@vaswani2017], second [@zhang2024, p. 42], and again [@vaswani2017; @norman2013].";

    const apaHtml = renderMarkdownWithCitations(md, {
      bibliography: sampleBib,
      locale: "en",
    });
    expect(apaHtml).toContain("Vaswani et al., 2017");
    expect(apaHtml).toContain("p. 42");
    expect(apaHtml).toContain('<h2 class="references-heading">References</h2>');
    expect(apaHtml).toContain("references-hanging");
    expect(apaHtml).not.toContain("Never Cited Entry");
    expect(apaHtml).toContain("↩<sup>1</sup>");
    expect(apaHtml).toContain("↩<sup>2</sup>");
    expect(apaHtml).toContain('href="https://doi.org/10.1000/hci.2024"');
    expect(apaHtml).toContain('href="https://example.com/norman"');
  }, 15_000);

  it("renders IEEE numeric citations and bibliography", () => {
    const md =
      "First [@vaswani2017], second [@zhang2024, p. 42], and again [@vaswani2017; @norman2013].";
    const ieeeHtml = renderMarkdownWithCitations(md, {
      bibliography: sampleBib,
      citationStyle: "ieee",
      locale: "en",
    });
    expect(ieeeHtml).toContain("[1]");
    expect(ieeeHtml).toContain("[2, p. 42]");
    expect(ieeeHtml).toContain("references-numeric");
  }, 15_000);

  it("renders GB/T 7714 Chinese numeric citations and bibliography", () => {
    const md =
      "First [@vaswani2017], second [@zhang2024, p. 42], and again [@vaswani2017; @norman2013].";
    const gbtHtml = renderMarkdownWithCitations(md, {
      bibliography: sampleBib,
      citationStyle: "gb-t-7714",
      locale: "zh",
    });
    expect(gbtHtml).toContain("<sup>[1]</sup>");
    expect(gbtHtml).toContain('<h2 class="references-heading">参考文献</h2>');
    expect(gbtHtml).toContain("references-numeric");
  }, 15_000);

  it("renders Chicago author-date citations and bibliography", () => {
    const md =
      "First [@vaswani2017], second [@zhang2024, p. 42], and again [@vaswani2017; @norman2013].";
    const chicagoHtml = renderMarkdownWithCitations(md, {
      bibliography: sampleBib,
      citationStyle: "chicago",
      locale: "en",
    });
    expect(chicagoHtml).toContain("(Vaswani et al. 2017)");
    expect(chicagoHtml).toContain("references-hanging");
  }, 15_000);

  it("skips citations inside code blocks, inline code, math, and links", () => {
    const md = [
      "Real cite [@vaswani2017].",
      "",
      "Inline `[@norman2013]` and link [see @norman2013](https://example.com).",
      "",
      "Inline math $x + [@norman2013]$ and display $$y = [@norman2013]$$.",
      "",
      "```markdown",
      "[@norman2013]",
      "```",
    ].join("\n");

    const html = renderMarkdownWithCitations(md, {
      bibliography: sampleBib,
      citationStyle: "apa",
    });
    expect(html).toContain("Vaswani et al., 2017");
    expect(html).toContain("<code>[@norman2013]</code>");
    expect(html).not.toContain("The Design of Everyday Things");
  });

  it("treats a mid-sentence `[@key]:` as a citation, not a link definition", () => {
    const md = [
      "Three patterns exist [@vaswani2017]: change the behaviour.",
      "",
      "[@norman2013]: https://example.com",
    ].join("\n");
    const html = renderMarkdownWithCitations(md, {
      bibliography: sampleBib,
      citationStyle: "apa",
    });
    expect(html).toContain("Vaswani et al., 2017");
    expect(html).not.toContain("The Design of Everyday Things");
  });

  it("renders unresolved keys safely without crashing and delegates when bibliography is empty", () => {
    expect(
      renderMarkdownWithCitations("Plain [@missing2025]", { bibliography: "" }),
    ).toBe("<p>Plain [@missing2025]</p>\n");

    const missingHtml = renderMarkdownWithCitations(
      "Missing [@unknownKey] and known [@vaswani2017].",
      { bibliography: sampleBib },
    );
    expect(missingHtml).toContain('class="citation citation-missing"');
    expect(missingHtml).toContain("[@unknownKey]");
    expect(missingHtml).toContain("Vaswani et al., 2017");
    expect(missingHtml).not.toContain("unknownKey</li>");
  });

  it("neutralizes XSS payloads in BibTeX metadata", () => {
    const evilBib = `
@article{evil2024,
  title={<script>alert(1)</script><img src=x onerror=alert(2)>Safe Title},
  author={Doe, <b onclick="alert(3)">Jane</b>},
  year={2024},
  url={javascript:alert(4)}
}
`;
    const html = renderMarkdownWithCitations("Test [@evil2024].", {
      bibliography: evilBib,
      citationStyle: "apa",
    });
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).not.toMatch(/<[^>]*\bon\w+\s*=/i);
    expect(html).not.toMatch(/href="javascript:/i);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("Safe Title");
  });

  it("formats Studio citations and round-trips parsed clusters", () => {
    const parsed = parseBibtexEntries(sampleBib);
    expect(parsed.error).toBeNull();
    expect(parsed.entries).toHaveLength(4);

    const serialized = serializeCitationCluster([
      {
        key: "vaswani2017",
        suppressAuthor: false,
        prefix: "see",
        locator: "12",
        label: "page",
      },
      { key: "norman2013", suppressAuthor: true },
    ]);
    expect(serialized).toBe("see @vaswani2017, p. 12; -@norman2013");

    const formatted = formatStudioCitations(
      ["@vaswani2017", "@missingKey"],
      sampleBib,
      "ieee",
    );
    expect(formatted.labels[0]).toBe("[1]");
    expect(formatted.resolved).toEqual([true, false]);
    expect(formatted.missingKeys).toEqual(["missingKey"]);
    expect(formatted.citedCounts.get("vaswani2017")).toBe(1);
    expect(formatted.referenceHtmls).toHaveLength(1);
    expect(formatted.referenceLayout).toBe("numeric");

    const apaFormatted = formatStudioCitations(
      ["@zhang2024", "@norman2013"],
      sampleBib,
      "apa",
    );
    expect(apaFormatted.referenceLayout).toBe("hanging");
    const joinedRefs = apaFormatted.referenceHtmls
      .map((r) => r.html)
      .join("\n");
    expect(joinedRefs).toContain('href="https://doi.org/10.1000/hci.2024"');
    expect(joinedRefs).toContain('href="https://example.com/norman"');
    expect(joinedRefs).toContain('target="_blank"');
  });

  it("isolates cached CSL engine state across posts, numbering, disambiguation, and same-key updates", () => {
    const bibOne = `
@article{p1,
  title={First Paper},
  author={Smith, Alice},
  journal={Nature},
  year={2020}
}
@article{p2,
  title={Second Paper},
  author={Smith, Alice},
  journal={Science},
  year={2020}
}
`;
    const apaDoc1 = renderMarkdownWithCitations("Both [@p1] and [@p2].", {
      bibliography: bibOne,
      citationStyle: "apa",
    });
    expect(apaDoc1).toContain("2020a");
    expect(apaDoc1).toContain("2020b");

    const ieeeDoc1 = renderMarkdownWithCitations("One [@p1] and two [@p2].", {
      bibliography: bibOne,
      citationStyle: "ieee",
    });
    expect(ieeeDoc1).toContain("[1]");
    expect(ieeeDoc1).toContain("[2]");

    const bibTwo = `
@article{p2,
  title={Replaced Title},
  author={Brown, Bob},
  journal={Cell},
  year={2025}
}
`;
    const apaDoc2 = renderMarkdownWithCitations("Only [@p2].", {
      bibliography: bibTwo,
      citationStyle: "apa",
    });
    expect(apaDoc2).toContain("(Brown, 2025)");
    expect(apaDoc2).not.toContain("2025a");
    expect(apaDoc2).not.toContain("2025b");
    expect(apaDoc2).toContain("Replaced Title");
    expect(apaDoc2).not.toContain("Second Paper");

    const ieeeDoc2 = renderMarkdownWithCitations("Single [@p2].", {
      bibliography: bibTwo,
      citationStyle: "ieee",
    });
    expect(ieeeDoc2).toContain("[1]");
    expect(ieeeDoc2).not.toContain("[2]");
    expect(ieeeDoc2).toContain("Replaced Title");

    // Verify Studio engine cache isolation with the same key updated
    formatStudioCitations(["@p1", "@p2"], bibOne, "ieee");
    const studioDoc2 = formatStudioCitations(["@p2"], bibTwo, "ieee");
    expect(studioDoc2.labels).toEqual(["[1]"]);
    expect(studioDoc2.referenceHtmls[0]?.html).toContain("Replaced Title");
  });

  it("resolves inline citation commit actions cleanly and losslessly", () => {
    expect(
      resolveInlineCitationCommit("Hu, 2023, cited in @norman2013"),
    ).toEqual({
      action: "update",
      raw: "Hu, 2023, cited in @norman2013",
    });
    expect(
      resolveInlineCitationCommit(" [Hu, 2023, cited in @norman2013]\n"),
    ).toEqual({
      action: "update",
      raw: "Hu, 2023, cited in @norman2013",
    });
    expect(resolveInlineCitationCommit("@vaswani2017;\n@norman2013")).toEqual({
      action: "update",
      raw: "@vaswani2017; @norman2013",
    });
    expect(resolveInlineCitationCommit("   ")).toEqual({ action: "delete" });
    expect(resolveInlineCitationCommit("[]")).toEqual({ action: "delete" });
    expect(resolveInlineCitationCommit("plain text only")).toEqual({
      action: "plain",
      text: "[plain text only]",
    });
  });

  it("matches and applies inline citation @ autocomplete at arbitrary carets", () => {
    expect(matchInlineCitationAutocomplete("@vas", 4)).toEqual({
      startOffset: 0,
      endOffset: 4,
      query: "vas",
    });
    expect(matchInlineCitationAutocomplete("cited in @ch", 12)).toEqual({
      startOffset: 9,
      endOffset: 12,
      query: "ch",
    });
    expect(matchInlineCitationAutocomplete("-@norm", 6)).toEqual({
      startOffset: 1,
      endOffset: 6,
      query: "norm",
    });
    expect(matchInlineCitationAutocomplete("@a; @", 5)).toEqual({
      startOffset: 4,
      endOffset: 5,
      query: "",
    });
    expect(matchInlineCitationAutocomplete("user@ex", 7)).toBeNull();

    const applied = applyInlineCitationAutocomplete(
      "Hu, 2023, cited in @nor, p. 10",
      19,
      23,
      "norman2013",
    );
    expect(applied).toEqual({
      nextText: "Hu, 2023, cited in @norman2013, p. 10",
      nextCaret: 30,
    });
  });

  it("renders secondary citations with prefix in Studio APA formatter", () => {
    const res = formatStudioCitations(
      ["Hu, 2023, cited in @norman2013"],
      sampleBib,
      "apa",
    );
    expect(res.resolved).toEqual([true]);
    expect(res.labels).toEqual(["(Hu, 2023, cited in Norman, 2013)"]);
  });
});
