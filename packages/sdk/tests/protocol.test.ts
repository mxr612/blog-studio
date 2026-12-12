import { describe, expect, it } from "vitest";
import {
  buildProtocolHeaders,
  createPublicBlogClient,
  decodePostId,
  draftMatchesPublished,
  embedCitationFrontmatter,
  encodePostId,
  extractCitationFrontmatter,
  generateObjectId,
  isObjectId,
  paginateBlogPosts,
  parseDateTime,
  plainText,
  postTitleSlug,
  PublicBlogError,
  publicPostPath,
  publicPostSlug,
  readProtocolHeaders,
  resolvePostTitleSlug,
  stripCitationFrontmatter,
  translationLabel,
  translationOutOfDate,
} from "../src/protocol/index.js";

describe("@mxr612/blog-sdk/protocol", () => {
  it("encodes and decodes 24-hex ObjectIds to 17-char Base58 slugs", () => {
    const id = "6753f0a1b2c3d4e5f6071829";
    expect(isObjectId(id)).toBe(true);
    const encoded = encodePostId(id);
    expect(encoded).toHaveLength(17);
    expect(decodePostId(encoded)).toBe(id);
    expect(decodePostId(id)).toBe(id);
    expect(decodePostId("invalid")).toBeNull();

    const generated = generateObjectId();
    expect(isObjectId(generated)).toBe(true);
    expect(decodePostId(encodePostId(generated))).toBe(generated);

    expect(postTitleSlug("Hello, Café & World!")).toBe("hello-cafe-world");
    expect(postTitleSlug("纯中文标题")).toBe("post");
    expect(postTitleSlug(`${"a".repeat(59)}-word`)).toBe("a".repeat(59));
    expect(
      publicPostPath({ id, slug: "legacy", title: "Hello World" }),
    ).toBe(`/blog/${encoded}-hello-world`);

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
          en: { title: "Missing Translation", status: "missing" },
        },
      }),
    ).toBe("2026-ai");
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
        id,
        slug: "post-12345678",
        title: "纯中文标题",
        translations: {
          en: { title: "English Semantic Slug", status: "ready" },
        },
      }),
    ).toBe(`${encoded}-english-semantic-slug`);
    expect(
      publicPostPath({
        id,
        slug: "post-12345678",
        title: "纯中文标题",
        publicSlug: `${encoded}-english-semantic-slug`,
      }),
    ).toBe(`/blog/${encoded}-english-semantic-slug`);
    expect(
      publicPostPath({
        id,
        slug: "post-12345678",
        title: "Hello ASCII Fallback",
        publicSlug: `${encodePostId("000000000000000000000001")}-wrong-id`,
      }),
    ).toBe(`/blog/${encoded}-hello-ascii-fallback`);
    expect(
      publicPostPath({
        id,
        slug: "post-12345678",
        title: "Hello ASCII Fallback",
        publicSlug: `${encoded}-post`,
      }),
    ).toBe(`/blog/${encoded}-hello-ascii-fallback`);
    expect(publicPostPath({ slug: "fallback", title: "纯中文" })).toBe(
      "/blog/fallback",
    );
  });

  it("paginates posts and computes YY/MM labels in UTC", () => {
    const posts = Array.from({ length: 12 }, (_, idx) => ({
      id: `${idx}`.padStart(24, "0"),
      publishedAt:
        idx < 10 ? "2026-12-01T12:00:00.000Z" : "2026-11-15T12:00:00.000Z",
      updatedAt: "2026-12-01T12:00:00.000Z",
    }));
    const page1 = paginateBlogPosts(posts, 1, 10);
    expect(page1.pageCount).toBe(2);
    expect(page1.items).toHaveLength(10);
    expect(page1.label).toBe("26/12");
    expect(page1.pages).toEqual([
      { page: 1, label: "26/12" },
      { page: 2, label: "26/11" },
    ]);
    const page2 = paginateBlogPosts(posts, 2, 10);
    expect(page2.items).toHaveLength(2);
    expect(page2.label).toBe("26/11");
  });

  it("parses naive dates as UTC and strips HTML cleanly", () => {
    expect(parseDateTime("2026-12-05").toISOString()).toBe(
      "2026-12-05T00:00:00.000Z",
    );
    expect(parseDateTime("2026-12-05 08:30").toISOString()).toBe(
      "2026-12-05T08:30:00.000Z",
    );
    expect(
      plainText("<p>Hello <strong>world</strong>!</p> &amp; more", 50),
    ).toBe("Hello world! & more");
  });

  it("embeds, extracts, and strips citation YAML frontmatter while sparing horizontal rules", () => {
    const bib = "@article{smith2024,\n  author = {Smith, Alice},\n  year = {2024}\n}";
    const embedded = embedCitationFrontmatter("Hello [@smith2024].", {
      bibliography: bib,
      citationStyle: "ieee",
    });
    expect(embedded).toContain("citationStyle: ieee");
    expect(embedded).toContain("bibliography: |-");
    expect(embedded).toContain("Hello [@smith2024].");

    const extracted = extractCitationFrontmatter(embedded);
    expect(extracted.citationStyle).toBe("ieee");
    expect(extracted.bibliography).toBe(bib);
    expect(extracted.body).toBe("Hello [@smith2024].");
    expect(extracted.frontmatter).toBeTruthy();
    expect(stripCitationFrontmatter(embedded)).toBe("Hello [@smith2024].");

    // Empty bibliography with default APA style omits frontmatter
    expect(
      embedCitationFrontmatter("Plain body", {
        bibliography: null,
        citationStyle: "apa",
      }),
    ).toBe("Plain body");

    // Empty bibliography with non-default style emits style-only frontmatter
    const gbOnly = embedCitationFrontmatter("Plain body", {
      bibliography: "",
      citationStyle: "gb-t-7714",
    });
    expect(gbOnly).toContain("citationStyle: gb-t-7714");
    expect(extractCitationFrontmatter(gbOnly)).toEqual({
      body: "Plain body",
      bibliography: null,
      citationStyle: "gb-t-7714",
      frontmatter: "---\ncitationStyle: gb-t-7714\n---",
    });

    // Leading Markdown horizontal rule --- is NOT misparsed as citation frontmatter
    const hrDoc = "---\n\nFirst section\n\n---\n\nSecond section";
    expect(extractCitationFrontmatter(hrDoc)).toEqual({
      body: hrDoc,
      bibliography: null,
      citationStyle: null,
      frontmatter: null,
    });

    // Unrecognized YAML keys leave the text untouched
    const customYaml = "---\ntitle: Custom\n---\n\nBody";
    expect(extractCitationFrontmatter(customYaml).frontmatter).toBeNull();
  });

  it("compares staged drafts and tracks translation staleness", () => {
    const bib = "@book{a,\n  title = {A}\n}";
    expect(
      draftMatchesPublished(
        {
          title: "Title",
          body: embedCitationFrontmatter("Line 1\r\nLine 2  \r\n", {
            bibliography: bib,
            citationStyle: "apa",
          }),
          tags: ["b", "a", "a"],
        },
        {
          title: " Title ",
          body: "Line 1\nLine 2",
          bibliography: bib,
          citationStyle: "apa",
          tags: ["b", "a"],
        },
      ),
    ).toBe(true);

    const item = {
      sourceLocale: "zh" as const,
      translations: {
        zh: {
          title: "中文",
          summary: "",
          body: "正文",
          source: "author" as const,
          status: "ready" as const,
          contentHash: "hash-new",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
        en: {
          title: "EN",
          summary: "",
          body: "Body",
          source: "ai" as const,
          status: "ready" as const,
          contentHash: "hash-old",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      },
    };
    expect(translationOutOfDate(item)).toBe(true);
    expect(translationLabel(item)).toBe("ready (out of date)");
  });

  it("builds and parses primary and legacy protocol headers", () => {
    const built = buildProtocolHeaders({
      version: "2.0.0",
      minCliVersion: "1.0.0",
      protocolVersion: 2,
    });
    expect(built["X-Blog-Studio-Cli-Version"]).toBe("2.0.0");
    expect(built["X-Mxr612-Cli-Version"]).toBe("2.0.0");
    expect(readProtocolHeaders(new Headers(built))).toEqual({
      cliVersion: "2.0.0",
      minCliVersion: "1.0.0",
      protocolVersion: 2,
    });
    expect(
      readProtocolHeaders({
        "x-mxr612-cli-version": "2.0.0",
        "x-mxr612-min-cli-version": "1.0.0",
        "x-mxr612-protocol-version": "2",
      }),
    ).toEqual({
      cliVersion: "2.0.0",
      minCliVersion: "1.0.0",
      protocolVersion: 2,
    });
  });

  it("handles public endpoints and error decoding in createPublicBlogClient", async () => {
    const client = createPublicBlogClient({
      baseUrl: "https://blog.example.com",
      fetch: async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === "/api/posts/demo-post/comments") {
          if (init?.method === "POST") {
            const payload = JSON.parse(String(init.body));
            expect(payload.author).toBe("Alice");
            return new Response(
              JSON.stringify({ ok: true, status: "pending" }),
              { status: 200 },
            );
          }
          return new Response(JSON.stringify([]), { status: 200 });
        }
        if (url.pathname === "/api/posts/demo-post") {
          return new Response(
            JSON.stringify({
              id: "6753f0a1b2c3d4e5f6071829",
              slug: "demo-post",
              title: "Demo",
              summary: "Summary",
              body: "<p>Hello</p>",
              status: "published",
              tags: [],
              publishedAt: "2026-12-01T00:00:00.000Z",
              updatedAt: "2026-12-01T00:00:00.000Z",
            }),
            { status: 200 },
          );
        }
        if (url.pathname === "/api/posts") {
          return new Response(
            JSON.stringify({
              items: [],
              page: 1,
              pageSize: 10,
              pageCount: 1,
              label: null,
              pages: [{ page: 1, label: null }],
            }),
            { status: 200 },
          );
        }
        if (url.pathname === "/api/links") {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        return new Response(
          JSON.stringify({ statusCode: 404, statusMessage: "Not found" }),
          { status: 404 },
        );
      },
    });

    const page = await client.listPosts({ page: 1, locale: "en" });
    expect(page.pageCount).toBe(1);

    const post = await client.getPost("demo-post", { locale: "en" });
    expect(post.title).toBe("Demo");

    expect(await client.listComments("demo-post")).toEqual([]);
    const result = await client.submitComment("demo-post", {
      author: "Alice",
      body: "Great writeup!",
    });
    expect(result).toEqual({ ok: true, status: "pending" });
    expect(await client.listLinks()).toEqual([]);

    await expect(client.getPost("missing")).rejects.toBeInstanceOf(
      PublicBlogError,
    );
  });
});
