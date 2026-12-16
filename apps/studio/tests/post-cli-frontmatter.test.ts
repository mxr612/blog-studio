import { describe, expect, it } from "vitest";
import {
  computePostSyncHash,
  decodePostId,
  detectImageMime,
  encodePostId,
  extractPostFromMarkdown,
  findLocalImages,
  formatPostMarkdown,
  formatYamlScalar,
  imageExtensionForMime,
  isLocalImageTarget,
  isObjectId,
  parseDateTimeInput,
  parseFrontmatter,
  postTitleSlug,
  publicPostPath,
  publicPostSlug,
  resolvePostTitleSlug,
  rewriteMarkdownImages,
  translationStatusOf,
} from "@mxr612/blog-cli/frontmatter";

describe("ID, slug, date, and translation helpers", () => {
  it("encodes and decodes 24-hex ObjectIds consistently", () => {
    const id = "68c2e1f4a0b1c2d3e4f50001";
    expect(isObjectId(id)).toBe(true);
    expect(isObjectId("not-an-id")).toBe(false);
    const encoded = encodePostId(id);
    expect(encoded).toHaveLength(17);
    expect(decodePostId(encoded)).toBe(id);
    expect(decodePostId(id.toUpperCase())).toBe(id);
    expect(decodePostId("short")).toBeNull();
    expect(encodePostId("invalid")).toBe("invalid");
  });

  it("builds slugs and public paths", () => {
    expect(postTitleSlug("Hello, Nuxt 4 & TypeScript!")).toBe(
      "hello-nuxt-4-typescript",
    );
    expect(postTitleSlug("中文标题")).toBe("post");
    expect(postTitleSlug(`${"a".repeat(59)}-word`)).toBe("a".repeat(59));
    expect(
      publicPostPath({
        id: "68c2e1f4a0b1c2d3e4f50001",
        slug: "ignored",
        title: "Hello World",
      }),
    ).toBe(`/blog/${encodePostId("68c2e1f4a0b1c2d3e4f50001")}-hello-world`);
    expect(
      resolvePostTitleSlug({
        title: "纯中文标题",
        translations: {
          en: { title: "Pure Chinese Title", status: "ready" },
        },
      }),
    ).toBe("pure-chinese-title");
    expect(
      resolvePostTitleSlug({
        title: "2026年聊聊 AI 写作",
        translations: {
          en: { title: "Talking About AI Writing in 2026", status: "ready" },
        },
      }),
    ).toBe("talking-about-ai-writing-in-2026");
    expect(
      resolvePostTitleSlug({
        title: "纯中文标题",
        translations: {
          en: { title: "Failed Translation", status: "failed" },
        },
      }),
    ).toBe("post");
    expect(
      resolvePostTitleSlug({
        title: "2026年聊聊 AI 写作",
        translations: {
          en: { title: "还是纯中文", status: "ready" },
        },
      }),
    ).toBe("2026-ai");
    expect(
      publicPostSlug({
        id: "68c2e1f4a0b1c2d3e4f50001",
        slug: "post-12345678",
        title: "纯中文标题",
        translations: {
          en: { title: "English Semantic Slug", status: "ready" },
        },
      }),
    ).toBe(
      `${encodePostId("68c2e1f4a0b1c2d3e4f50001")}-english-semantic-slug`,
    );
    expect(
      publicPostPath({
        id: "68c2e1f4a0b1c2d3e4f50001",
        slug: "post-12345678",
        title: "纯中文标题",
        publicSlug: `${encodePostId("68c2e1f4a0b1c2d3e4f50001")}-english-semantic-slug`,
      }),
    ).toBe(
      `/blog/${encodePostId("68c2e1f4a0b1c2d3e4f50001")}-english-semantic-slug`,
    );
    expect(
      publicPostPath({
        id: "68c2e1f4a0b1c2d3e4f50001",
        slug: "post-12345678",
        title: "Hello ASCII Fallback",
        publicSlug: `${encodePostId("000000000000000000000001")}-wrong-id`,
      }),
    ).toBe(
      `/blog/${encodePostId("68c2e1f4a0b1c2d3e4f50001")}-hello-ascii-fallback`,
    );
    expect(
      publicPostPath({
        id: "68c2e1f4a0b1c2d3e4f50001",
        slug: "post-12345678",
        title: "Hello ASCII Fallback",
        publicSlug: `${encodePostId("68c2e1f4a0b1c2d3e4f50001")}-post`,
      }),
    ).toBe(
      `/blog/${encodePostId("68c2e1f4a0b1c2d3e4f50001")}-hello-ascii-fallback`,
    );
    expect(publicPostPath({ slug: "fallback", title: "Hello" })).toBe(
      "/blog/fallback",
    );
  });

  it("computes translation status including stale translations", () => {
    expect(translationStatusOf(null)).toBe("missing");
    expect(
      translationStatusOf({
        sourceLocale: "en",
        translations: {
          en: {
            title: "T",
            summary: "S",
            body: "B",
            source: "author",
            status: "ready",
            contentHash: "hash-new",
            updatedAt: "2026-12-05T00:00:00.000Z",
          },
          zh: {
            title: "译",
            summary: "摘",
            body: "正",
            source: "ai",
            status: "ready",
            contentHash: "hash-old",
            updatedAt: "2026-12-04T00:00:00.000Z",
          },
        },
      }),
    ).toBe("ready (out of date)");
    expect(
      translationStatusOf({
        sourceLocale: "zh",
        translations: {
          zh: {
            title: "标题",
            summary: "",
            body: "内容",
            source: "author",
            status: "ready",
            contentHash: "same",
            updatedAt: "2026-12-05T00:00:00.000Z",
          },
          en: {
            title: "Title",
            summary: "",
            body: "Body",
            source: "ai",
            status: "ready",
            contentHash: "same",
            updatedAt: "2026-12-05T00:00:00.000Z",
          },
        },
      }),
    ).toBe("ready");
  });

  it("detects allowed image magic bytes and rejects others", () => {
    expect(
      detectImageMime(Buffer.from("89504e470d0a1a0a0000000d", "hex")),
    ).toBe("image/png");
    expect(detectImageMime(Buffer.from("ffd8ffe00010", "hex"))).toBe(
      "image/jpeg",
    );
    expect(detectImageMime(Buffer.from("474946383961", "hex"))).toBe(
      "image/gif",
    );
    expect(
      detectImageMime(Buffer.from("524946460000000057454250", "hex")),
    ).toBe("image/webp");
    expect(
      detectImageMime(Buffer.from("524946460000000057415645", "hex")),
    ).toBeNull();
    expect(detectImageMime(Buffer.from("<html>nope</html>"))).toBeNull();
    expect(imageExtensionForMime("image/png")).toBe(".png");
    expect(imageExtensionForMime("image/jpeg")).toBe(".jpg");
    expect(imageExtensionForMime("image/gif")).toBe(".gif");
    expect(imageExtensionForMime("image/webp")).toBe(".webp");
    expect(imageExtensionForMime("image/svg+xml")).toBeNull();
    expect(imageExtensionForMime(null)).toBeNull();
  });

  it("classifies local relative targets vs URL schemes and root-relative paths", () => {
    expect(isLocalImageTarget("./.assets/1234.png")).toBe(true);
    expect(isLocalImageTarget("assets/cover.webp")).toBe(true);
    expect(isLocalImageTarget("")).toBe(false);
    expect(isLocalImageTarget("/uploads/a.png")).toBe(false);
    expect(isLocalImageTarget("#anchor")).toBe(false);
    expect(isLocalImageTarget("https://example.com/a.png")).toBe(false);
    expect(isLocalImageTarget("http://example.com/a.png")).toBe(false);
    expect(isLocalImageTarget("//cdn.example.com/a.png")).toBe(false);
    expect(isLocalImageTarget("data:image/png;base64,AA==")).toBe(false);
    expect(isLocalImageTarget("blob:http://localhost:5173/123")).toBe(false);
    expect(isLocalImageTarget("file:///tmp/a.png")).toBe(false);
    expect(isLocalImageTarget("studio-asset://local/.assets/123.png")).toBe(
      false,
    );
  });

  it("reads naive dates as UTC", () => {
    expect(parseDateTimeInput("2026-12-05T09:30").toISOString()).toBe(
      "2026-12-05T09:30:00.000Z",
    );
    expect(parseDateTimeInput("2026-12-05T09:30:00+08:00").toISOString()).toBe(
      "2026-12-05T01:30:00.000Z",
    );
    expect(Number.isNaN(parseDateTimeInput("not-a-date").getTime())).toBe(true);
  });
});

describe("YAML frontmatter codec", () => {
  it("round-trips posts with CJK text, colons, quotes, tags, and metadata", () => {
    const post = {
      id: "68c2e1f4a0b1c2d3e4f50001",
      slug: "notes-1234",
      title: "笔记: true & 'quote' #1",
      summary: "Line 1\nLine 2: details",
      status: "published",
      tags: ["systems", "a: b", "true", "中文标签"],
      publishedAt: "2026-12-05T10:00:00.000Z",
      sourceLocale: "zh",
      translationStatus: "ready",
      updatedAt: "2026-12-05T10:05:00.000Z",
      body: "# 标题\n\n正文内容。\n",
    };

    const markdown = formatPostMarkdown(post);
    const extracted = extractPostFromMarkdown(markdown);

    expect(extracted.hasFrontmatter).toBe(true);
    expect(extracted.id).toBe(post.id);
    expect(extracted.slug).toBe(post.slug);
    expect(extracted.title).toBe(post.title);
    expect(extracted.summary).toBe(post.summary);
    expect(extracted.status).toBe("published");
    expect(extracted.tags).toEqual(post.tags);
    expect(extracted.publishedAt).toBe("2026-12-05T10:00:00.000Z");
    expect(extracted.updatedAt).toBe(post.updatedAt);
    expect(extracted.body).toBe("# 标题\n\n正文内容。\n");
  });

  it("formats special YAML scalars safely", () => {
    expect(formatYamlScalar(null)).toBe("null");
    expect(formatYamlScalar("")).toBe('""');
    expect(formatYamlScalar("plain-slug")).toBe("plain-slug");
    expect(formatYamlScalar("true")).toBe('"true"');
    expect(formatYamlScalar("42")).toBe('"42"');
    expect(formatYamlScalar("foo: bar")).toBe('"foo: bar"');
    expect(formatYamlScalar("- dash")).toBe('"- dash"');
    expect(formatYamlScalar("trailing:")).toBe('"trailing:"');
  });

  it("parses BOM, CRLF, comments, inline arrays, block scalars, and single quotes", () => {
    const doc = [
      "\uFEFF---",
      "# Leading comment",
      "title: 'It''s a ''test''' # inline comment",
      "summary: >-",
      "  First line",
      "  second line",
      "",
      "  New paragraph",
      "notes: |-",
      "  raw line 1",
      "  raw line 2",
      "status: draft",
      "tags: [alpha, \"beta, gamma\", 'delta''s']",
      "publishedAt: ~",
      "emptyField:",
      "---",
      "",
      "Body starts here.",
    ].join("\r\n");

    const parsed = parseFrontmatter(doc);
    expect(parsed.hasFrontmatter).toBe(true);
    expect(parsed.attributes.title).toBe("It's a 'test'");
    expect(parsed.attributes.summary).toBe(
      "First line second line\n\nNew paragraph",
    );
    expect(parsed.attributes.notes).toBe("raw line 1\nraw line 2");
    expect(parsed.attributes.tags).toEqual(["alpha", "beta, gamma", "delta's"]);
    expect(parsed.attributes.publishedAt).toBeNull();
    expect(parsed.attributes.emptyField).toBeNull();
    expect(parsed.body).toBe("Body starts here.");
  });

  it("handles plain markdown without frontmatter and empty frontmatter", () => {
    expect(parseFrontmatter("# Plain\n\nText")).toEqual({
      hasFrontmatter: false,
      attributes: {},
      body: "# Plain\n\nText",
    });
    expect(parseFrontmatter("---\n---\n\nBody")).toEqual({
      hasFrontmatter: true,
      attributes: {},
      body: "Body",
    });
  });

  it("rejects malformed YAML frontmatter and invalid fields", () => {
    expect(() => parseFrontmatter("---\ntitle: unclosed")).toThrow(
      /Unterminated YAML frontmatter/,
    );
    expect(() => parseFrontmatter("---")).toThrow(
      /Unterminated YAML frontmatter/,
    );
    expect(() => parseFrontmatter("---\nnot a key value\n---")).toThrow(
      /Invalid YAML frontmatter/,
    );
    expect(() => parseFrontmatter('---\ntitle: "unclosed\n---')).toThrow(
      /Unterminated double-quoted/,
    );
    expect(() => parseFrontmatter("---\ntitle: 'unclosed\n---")).toThrow(
      /Unterminated single-quoted/,
    );
    expect(() => parseFrontmatter('---\ntags: ["unclosed]\n---')).toThrow(
      /Unterminated quoted item/,
    );
    expect(() =>
      extractPostFromMarkdown("---\nstatus: bogus\n---\nHi"),
    ).toThrow(/Invalid frontmatter status/);
    expect(() =>
      extractPostFromMarkdown("---\npublishedAt: bad-date\n---\nHi"),
    ).toThrow(/Invalid frontmatter publishedAt/);
  });

  it("normalizes comma-separated tags and null tags in extractPostFromMarkdown", () => {
    const extracted = extractPostFromMarkdown(
      "---\ntitle: Demo\nsummary:\ntags: one, two\npublishedAt:\n---\nBody",
    );
    expect(extracted.summary).toBe("");
    expect(extracted.tags).toEqual(["one", "two"]);
    expect(extracted.hasPublishedAt).toBe(true);
    expect(extracted.publishedAt).toBeNull();
    expect(extracted.bibliography).toBeUndefined();
    expect(extracted.citationStyle).toBeUndefined();
  });

  it("uses sidecar defaults in formatPostMarkdown while round-tripping legacy inline bibliography", () => {
    const bib = "@article{a2024,\n  title={Demo},\n  year={2024}\n}";
    const post = {
      id: "68c2e1f4a0b1c2d3e4f50002",
      slug: "cite-post",
      title: "Cited Post",
      summary: "",
      status: "draft" as const,
      tags: [],
      publishedAt: null,
      citationStyle: "ieee" as const,
      bibliography: bib,
      body: "See [@a2024].\n",
    };

    const sidecarMd = formatPostMarkdown(post);
    expect(sidecarMd).toContain("citationStyle: ieee");
    expect(sidecarMd).not.toContain("bibliography:");

    const inlineMd = formatPostMarkdown(post, { inlineBibliography: true });
    expect(inlineMd).toContain("citationStyle: ieee");
    expect(inlineMd).toContain("bibliography: |-");

    const extracted = extractPostFromMarkdown(inlineMd);
    expect(extracted.citationStyle).toBe("ieee");
    expect(extracted.bibliography).toBe(bib);
    expect(extracted.body).toBe("See [@a2024].\n");

    expect(() =>
      extractPostFromMarkdown("---\ncitationStyle: bogus\n---\nBody"),
    ).toThrow(/Invalid frontmatter citationStyle/);
  });

  it("unpacks legacy double citation frontmatter while leaving non-citation blocks untouched", () => {
    const innerBib = "@book{coolican_2017,\n  title={Research Methods},\n  year={2017}\n}";
    const doubleFrontmatterDoc = [
      "---",
      "id: 6aa49ddb18d105bdc3715d9d",
      'slug: "89"',
      "title: 变量：定义与测量",
      "status: draft",
      "---",
      "",
      "---",
      "citationStyle: apa",
      "bibliography: |-",
      "  @book{coolican_2017,",
      "    title={Research Methods},",
      "    year={2017}",
      "  }",
      "---",
      "",
      "See [@coolican_2017].",
    ].join("\n");

    const unpacked = extractPostFromMarkdown(doubleFrontmatterDoc);
    expect(unpacked.id).toBe("6aa49ddb18d105bdc3715d9d");
    expect(unpacked.citationStyle).toBe("apa");
    expect(unpacked.bibliography).toBe(innerBib);
    expect(unpacked.body).toBe("See [@coolican_2017].");

    const outerBib = "@article{override_2025,\n  title={Outer},\n  year={2025}\n}";
    const outerWinsDoc = [
      "---",
      "title: Override",
      "citationStyle: ieee",
      "bibliography: |-",
      "  @article{override_2025,",
      "    title={Outer},",
      "    year={2025}",
      "  }",
      "---",
      "",
      "---",
      "citationStyle: apa",
      "bibliography: |-",
      "  @book{coolican_2017,",
      "    title={Research Methods},",
      "    year={2017}",
      "  }",
      "---",
      "",
      "Body text.",
    ].join("\n");

    const outerWins = extractPostFromMarkdown(outerWinsDoc);
    expect(outerWins.citationStyle).toBe("ieee");
    expect(outerWins.bibliography).toBe(outerBib);
    expect(outerWins.body).toBe("Body text.");

    const wordpressMetaDoc = [
      "---",
      "title: Legacy WP Post",
      "status: published",
      "---",
      "",
      "---",
      "ID: 132",
      "post_title: Demo",
      "---",
      "",
      "Body after metadata.",
    ].join("\n");

    const wpParsed = extractPostFromMarkdown(wordpressMetaDoc);
    expect(wpParsed.citationStyle).toBeUndefined();
    expect(wpParsed.bibliography).toBeUndefined();
    expect(wpParsed.body).toBe(
      "---\nID: 132\npost_title: Demo\n---\n\nBody after metadata.",
    );

    const horizontalRuleDoc = [
      "---",
      "title: Horizontal Rule",
      "status: draft",
      "---",
      "",
      "---",
      "",
      "Paragraph below rule.",
    ].join("\n");

    const hrParsed = extractPostFromMarkdown(horizontalRuleDoc);
    expect(hrParsed.citationStyle).toBeUndefined();
    expect(hrParsed.bibliography).toBeUndefined();
    expect(hrParsed.body).toBe("---\n\nParagraph below rule.");
  });
});

describe("Local image scanner and rewriter", () => {
  it("finds local relative images while skipping code and remote URLs", () => {
    const body = [
      'Intro ![first](./img/a.png) and ![second](<./with space/b.webp> "B")',
      "",
      "Inline `![skip-inline](./ignored.png)` and escaped \\![esc](./skip.png)",
      "",
      "```markdown",
      "![skip-fenced](./in-fence.png)",
      "```",
      "",
      "~~~md",
      "![skip-tilde](./in-tilde.jpg)",
      "~~~",
      "",
      "Remote ![ok](https://example.com/a.png) ![up](/uploads/u.png) ![data](data:image/png;base64,AA==)",
      "Relative without dot ![third](assets/c.gif)",
    ].join("\n");

    const refs = findLocalImages(body);
    expect(refs.map((r) => r.rawPath)).toEqual([
      "./img/a.png",
      "./with space/b.webp",
      "assets/c.gif",
    ]);

    const rewritten = rewriteMarkdownImages(body, {
      "./img/a.png": "/uploads/111.png",
      "./with space/b.webp": "/uploads/222.webp",
      "assets/c.gif": "/uploads/333.gif",
    });

    expect(rewritten.rewrittenCount).toBe(3);
    expect(rewritten.body).toContain("![first](/uploads/111.png)");
    expect(rewritten.body).toContain('![second](/uploads/222.webp "B")');
    expect(rewritten.body).toContain("![third](/uploads/333.gif)");
    expect(rewritten.body).toContain("`![skip-inline](./ignored.png)`");
    expect(rewritten.body).toContain("![skip-fenced](./in-fence.png)");
    expect(rewritten.body).toContain("![ok](https://example.com/a.png)");
  });
});

describe("computePostSyncHash and syncedHash frontmatter round-trip", () => {
  it("computes deterministic sync hashes across CRLF/trailing whitespace and preserves syncedHash", () => {
    const base = {
      id: "68c2e1f4a0b1c2d3e4f50001",
      slug: "hello-world",
      title: "Hello World",
      summary: "Short summary",
      status: "published" as const,
      tags: ["notes", "dev"],
      publishedAt: "2026-12-10T08:00:00.000Z",
      citationStyle: "apa" as const,
      bibliography: "@article{k,title={T}}",
      body: "# Heading\n\nBody paragraph.\n",
      updatedAt: "2026-12-10T09:00:00.000Z",
    };

    const h1 = computePostSyncHash(base);
    const h2 = computePostSyncHash({
      ...base,
      body: "# Heading\r\n\r\nBody paragraph.   \r\n\r\n",
      bibliography: "@article{k,title={T}}\r\n\r\n",
    });
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);

    const hChanged = computePostSyncHash({ ...base, title: "Edited Title" });
    expect(hChanged).not.toBe(h1);

    const mdWithoutHash = formatPostMarkdown(base);
    expect(mdWithoutHash).not.toContain("syncedHash:");
    expect(extractPostFromMarkdown(mdWithoutHash).syncedHash).toBeUndefined();

    const mdWithHash = formatPostMarkdown({ ...base, syncedHash: h1 });
    expect(mdWithHash).toContain(`syncedHash: ${h1}`);
    const parsed = extractPostFromMarkdown(mdWithHash);
    expect(parsed.syncedHash).toBe(h1);
    expect(
      computePostSyncHash({ ...parsed, bibliography: base.bibliography }),
    ).toBe(h1);
  });
});
