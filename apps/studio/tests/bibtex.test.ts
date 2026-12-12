import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  extractCitedKeysFromMarkdown,
  mergeBibtexPools,
  pruneBibtexForMarkdown,
  removeBibtexEntries,
  sidecarBibPathForMarkdown,
  stripBibtexFields,
  upsertBibtexEntries,
} from "@mxr612/blog-cli/bibtex";
import {
  clearPostBibPool,
  migratePostBibPool,
  readPostBibPool,
  writePostBibPool,
} from "../electron/bib-cache.mjs";

const tempDirs: string[] = [];

async function makeTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mxr612-bibtex-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("extractCitedKeysFromMarkdown", () => {
  it("extracts ordered unique citation keys while ignoring code, math, links, and images", () => {
    const md = [
      "Intro [@smith2020; -@jones2021, p. 42] and repeat [@smith2020].",
      "",
      "Email [contact@example.com](mailto:contact@example.com) and img ![alt @img2024](./a.png).",
      "",
      "Inline `@code2024` and math $@math2024$ and $$\\text{[@disp2024]}$$ and \\[\\text{[@brk2024]}\\].",
      "",
      "```bib",
      "[@fenced2024]",
      "```",
      "",
      "Final [@alpha_2025:1, see also sec. 2].",
      "",
      "[@refdef]: https://example.com",
    ].join("\n");

    expect(extractCitedKeysFromMarkdown(md)).toEqual([
      "smith2020",
      "jones2021",
      "alpha_2025:1",
    ]);
  });
});

describe("stripBibtexFields", () => {
  it("strips private/bloated Zotero fields while keeping scholarly metadata", () => {
    const raw = `@article{carlson_1983,
\ttitle = {A double-blind test of {Astrology}},
\tvolume = {318},
\tdoi = {10.1038/318419a0},
\tabstract = {Two double-blind {Tests} with nested braces "and quotes".},
\tnumber = {6045},
\tjournal = {Nature},
\tauthor = {Carlson, Shawn},
\tmonth = apr,
\tyear = {1983},
\tpages = {419--425},
\tkeywords = {astrology, personality},
\tannote = {Personal study notes},
\tbdsk-url-1 = {https://internal.local},
\tfile = {Carlson.pdf:/Users/miu/Zotero/storage/ABC123/Carlson.pdf:application/pdf},
}`;

    const stripped = stripBibtexFields(raw);
    expect(stripped).toContain("title = {A double-blind test of {Astrology}}");
    expect(stripped).toContain("doi = {10.1038/318419a0}");
    expect(stripped).toContain("author = {Carlson, Shawn}");
    expect(stripped).toContain("pages = {419--425}");
    expect(stripped).toContain("month = apr");
    expect(stripped).not.toContain("/Users/miu");
    expect(stripped).not.toContain("file =");
    expect(stripped).not.toContain("abstract =");
    expect(stripped).not.toContain("keywords =");
    expect(stripped).not.toContain("annote =");
    expect(stripped).not.toContain("bdsk-url-1");
  });
});

describe("pruneBibtexForMarkdown", () => {
  const pool = [
    "@string{nat = {Nature}}",
    "@string{unused = {Unused Journal}}",
    `@article{citedA,
  title = {Paper A},
  journal = nat,
  year = {2021},
  abstract = {Long abstract},
  file = {/Users/miu/Zotero/a.pdf}
}`,
    `@book{uncitedB,
  title = {Book B},
  year = {2022}
}`,
  ].join("\n\n");

  it("returns empty string when markdown cites nothing", () => {
    expect(pruneBibtexForMarkdown("Plain post without citations.", pool)).toBe(
      "",
    );
  });

  it("keeps only cited entries, strips bloated fields, preserves needed @string macros, and falls back", () => {
    const fallback = `@inproceedings{fallbackC,
  title = {Paper C},
  year = {2023},
  keywords = {dropme}
}`;
    const pruned = pruneBibtexForMarkdown(
      "See [@citedA] and [@fallbackC].",
      pool,
      fallback,
    );
    expect(pruned).toContain("@string{nat = {Nature}}");
    expect(pruned).not.toContain("unused");
    expect(pruned).toContain("citedA");
    expect(pruned).toContain("fallbackC");
    expect(pruned).not.toContain("uncitedB");
    expect(pruned).not.toContain("/Users/miu");
    expect(pruned).not.toContain("Long abstract");
    expect(pruned).not.toContain("dropme");
  });
});

describe("sidecarBibPathForMarkdown and mergeBibtexPools", () => {
  it("computes sidecar path and merges pools with earlier priority", () => {
    expect(sidecarBibPathForMarkdown("/tmp/posts/173.md")).toBe(
      "/tmp/posts/173.bib",
    );
    expect(sidecarBibPathForMarkdown("/tmp/posts/173.MD")).toBe(
      "/tmp/posts/173.bib",
    );
    const merged = mergeBibtexPools(
      "@article{k1, title={New}}",
      null,
      "@article{k1, title={Old}}\n@article{k2, title={Two}}",
    );
    expect(merged).toContain("title={New}");
    expect(merged).not.toContain("title={Old}");
    expect(merged).toContain("k2");
  });
});

describe("local bib-cache pool store", () => {
  it("writes, reads, migrates, and clears per-post candidate pools", async () => {
    const cacheDir = await makeTempDir();
    const accountKey = "site_admin";
    const localFilePath = path.join(cacheDir, "..", "draft.md");

    await writePostBibPool({
      cacheDir,
      accountKey,
      localFilePath,
      bibtex: "@article{a, title={Pool Entry}}\r\n",
    });
    expect(await readPostBibPool({ cacheDir, accountKey, localFilePath })).toBe(
      "@article{a, title={Pool Entry}}\n",
    );

    const migrated = await migratePostBibPool({
      cacheDir,
      accountKey,
      fromLocalFilePath: localFilePath,
      toPostId: "post-123",
    });
    expect(migrated).toBe(true);
    expect(
      await readPostBibPool({ cacheDir, accountKey, postId: "post-123" }),
    ).toBe("@article{a, title={Pool Entry}}\n");
    expect(await readPostBibPool({ cacheDir, accountKey, localFilePath })).toBe(
      "",
    );

    await clearPostBibPool({ cacheDir, accountKey, postId: "post-123" });
    expect(
      await readPostBibPool({ cacheDir, accountKey, postId: "post-123" }),
    ).toBe("");

    // Empty write acts as clear
    await writePostBibPool({
      cacheDir,
      accountKey,
      postId: "post-123",
      bibtex: "@article{b, title={B}}",
    });
    await writePostBibPool({
      cacheDir,
      accountKey,
      postId: "post-123",
      bibtex: "   ",
    });
    const modeStat = await stat(cacheDir);
    expect(modeStat.isDirectory()).toBe(true);
    expect(
      await readPostBibPool({ cacheDir, accountKey, postId: "post-123" }),
    ).toBe("");
  });
});

describe("upsertBibtexEntries and removeBibtexEntries", () => {
  it("upserts new entries, replaces colliding keys in place, deduplicates incoming entries, and preserves declarations", () => {
    const existing = [
      "@string{icml = {ICML}}",
      "@article{first2020,\n  title = {First Paper},\n  year = {2020}\n}",
      "@article{second2021,\n  title = {Second Paper Old},\n  year = {2021}\n}",
    ].join("\n\n");

    const incoming = [
      "@string{icml = {ICML}}",
      "@string{neurips = {NeurIPS}}",
      "@article{second2021,\n  title = {Second Paper Draft},\n  year = {2021}\n}",
      "@article{second2021,\n  title = {Second Paper Final},\n  year = {2022}\n}",
      "@inproceedings{third2024,\n  title = {Third Paper},\n  booktitle = neurips,\n  year = {2024}\n}",
    ].join("\n\n");

    const res = upsertBibtexEntries(existing, incoming);
    expect(res.addedKeys).toEqual(["third2024"]);
    expect(res.updatedKeys).toEqual(["second2021"]);
    expect(res.declarationsAdded).toBe(1);

    expect(res.bibtex).toContain("@string{icml = {ICML}}");
    expect(res.bibtex).toContain("@string{neurips = {NeurIPS}}");
    expect(res.bibtex).toContain("Second Paper Final");
    expect(res.bibtex).not.toContain("Second Paper Old");
    expect(res.bibtex).not.toContain("Second Paper Draft");

    const idxFirst = res.bibtex.indexOf("first2020");
    const idxSecond = res.bibtex.indexOf("second2021");
    const idxThird = res.bibtex.indexOf("third2024");
    expect(idxFirst).toBeLessThan(idxSecond);
    expect(idxSecond).toBeLessThan(idxThird);
  });

  it("removes entries by key (supporting optional leading @) while preserving declarations and remaining entries", () => {
    const existing = [
      "@string{nat = {Nature}}",
      "@article{keep2020,\n  title = {Keep},\n  journal = nat\n}",
      "@article{drop2021,\n  title = {Drop},\n  year = {2021}\n}",
    ].join("\n\n");

    const res = removeBibtexEntries(existing, ["@drop2021", "missing2025"]);
    expect(res.removedKeys).toEqual(["drop2021"]);
    expect(res.notFoundKeys).toEqual(["missing2025"]);
    expect(res.bibtex).toContain("@string{nat = {Nature}}");
    expect(res.bibtex).toContain("keep2020");
    expect(res.bibtex).not.toContain("drop2021");
  });
});
