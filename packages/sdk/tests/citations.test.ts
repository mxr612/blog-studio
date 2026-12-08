import { describe, expect, it } from "vitest";
import { embedCitationFrontmatter } from "../src/protocol/index.js";
import {
  parseBibtex,
  parseCitationCluster,
  renderMarkdownWithCitations,
} from "../src/server/citations.js";
import { testRenderMarkdown } from "./fixtures/memory-store.js";

const SAMPLE_BIB = `
@article{smith2024,
  author = {Smith, Alice and Doe, Bob},
  title = {Agent Systems at Scale},
  journal = {Journal of AI},
  year = {2024},
  volume = {12},
  pages = {10--25},
  doi = {10.1000/test.1}
}

@book{wang2023,
  author = {Wang, Wei},
  title = {Knowledge Indexing},
  publisher = {Science Press},
  year = {2023}
}
`;

describe("@mxr612/blog-sdk/citations", () => {
  it("parses BibTeX and citation clusters", () => {
    const entries = parseBibtex(SAMPLE_BIB);
    expect(entries.map((e) => e.id)).toEqual(["smith2024", "wang2023"]);
    expect(parseCitationCluster("see @smith2024, p. 12; -@wang2023")).toEqual([
      {
        key: "smith2024",
        suppressAuthor: false,
        prefix: "see ",
        locator: "12",
        label: "page",
      },
      {
        key: "wang2023",
        suppressAuthor: true,
      },
    ]);
  });

  it("requires options.renderMarkdown callback", () => {
    expect(() =>
      renderMarkdownWithCitations(
        "Claim [@smith2024].",
        {} as unknown as Parameters<typeof renderMarkdownWithCitations>[1],
      ),
    ).toThrow(TypeError);
  });

  it("renders inline citations from YAML frontmatter and explicit options across CSL styles", () => {
    const body =
      "Claim [@smith2024, p. 12; @wang2023]. Suppress [-@smith2024]. Missing [@unknown].";

    const mdWithFrontmatter = embedCitationFrontmatter(body, {
      bibliography: SAMPLE_BIB,
      citationStyle: "apa",
    });
    const apaFromFrontmatter = renderMarkdownWithCitations(mdWithFrontmatter, {
      locale: "en",
      renderMarkdown: testRenderMarkdown,
    });
    expect(apaFromFrontmatter).toContain("Smith &amp; Doe, 2024, p. 12");
    expect(apaFromFrontmatter).toContain("citation-missing");
    expect(apaFromFrontmatter).toContain("References");
    expect(apaFromFrontmatter).toContain("https://doi.org/10.1000/test.1");
    expect(apaFromFrontmatter).toContain("reference-backlink");
    expect(apaFromFrontmatter).not.toContain("citationStyle:");

    const gbFromOptions = renderMarkdownWithCitations(body, {
      bibliography: SAMPLE_BIB,
      citationStyle: "gb-t-7714",
      locale: "zh",
      renderMarkdown: testRenderMarkdown,
    });
    expect(gbFromOptions).toContain("参考文献");
    expect(gbFromOptions).toContain("references-numeric");
  });
});
