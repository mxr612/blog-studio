import { describe, expect, it } from "vitest";
import {
  parseBibtex,
  parseCitationCluster,
  renderMarkdownWithCitations,
} from "../src/server/index.js";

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

describe("@mxr612/blog-sdk/server citations", () => {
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

  it("renders inline citations, backlinks, and bibliography across CSL styles", () => {
    const md =
      "Claim [@smith2024, p. 12; @wang2023]. Suppress [-@smith2024]. Missing [@unknown].";
    const apa = renderMarkdownWithCitations(md, {
      bibliography: SAMPLE_BIB,
      citationStyle: "apa",
      locale: "en",
    });
    expect(apa).toContain("Smith &amp; Doe, 2024, p. 12");
    expect(apa).toContain("citation-missing");
    expect(apa).toContain("References");
    expect(apa).toContain("https://doi.org/10.1000/test.1");
    expect(apa).toContain("reference-backlink");

    const gb = renderMarkdownWithCitations(md, {
      bibliography: SAMPLE_BIB,
      citationStyle: "gb-t-7714",
      locale: "zh",
    });
    expect(gb).toContain("参考文献");
    expect(gb).toContain("references-numeric");
  });
});
