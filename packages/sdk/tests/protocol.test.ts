import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildProtocolHeaders,
  createPublicBlogClient,
  decodePostId,
  draftMatchesPublished,
  encodePostId,
  generateObjectId,
  isObjectId,
  paginateBlogPosts,
  parseDateTime,
  plainText,
  postTitleSlug,
  PublicBlogError,
  publicPostPath,
  readProtocolHeaders,
  sha256Hex,
  solvePowChallenge,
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
    expect(
      publicPostPath({ id, slug: "legacy", title: "Hello World" }),
    ).toBe(`/blog/${encoded}-hello-world`);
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

  it("computes FIPS 180-4 SHA-256 and solves PoW challenges", async () => {
    const sample = "salt-abc:42";
    const expected = createHash("sha256").update(sample).digest("hex");
    expect(sha256Hex(sample)).toBe(expected);

    const sol = await solvePowChallenge({
      algorithm: "SHA-256",
      challenge: expected,
      salt: "salt-abc",
      maxNumber: 100,
      expiresAt: Date.now() + 60_000,
      signature: "a".repeat(64),
    });
    expect(sol?.number).toBe(42);

    const controller = new AbortController();
    controller.abort();
    expect(
      await solvePowChallenge(
        {
          algorithm: "SHA-256",
          challenge: expected,
          salt: "salt-abc",
          maxNumber: 100,
          expiresAt: Date.now() + 60_000,
          signature: "a".repeat(64),
        },
        { signal: controller.signal },
      ),
    ).toBeNull();
  });

  it("compares staged drafts and tracks translation staleness", () => {
    expect(
      draftMatchesPublished(
        {
          title: "Title",
          body: "Line 1\r\nLine 2  \r\n",
          tags: ["b", "a", "a"],
        },
        {
          title: " Title ",
          body: "Line 1\nLine 2",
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
      version: "1.2.0",
      minCliVersion: "1.0.0",
      protocolVersion: 2,
    });
    expect(built["X-Blog-Studio-Cli-Version"]).toBe("1.2.0");
    expect(built["X-Mxr612-Cli-Version"]).toBe("1.2.0");
    expect(readProtocolHeaders(new Headers(built))).toEqual({
      cliVersion: "1.2.0",
      minCliVersion: "1.0.0",
      protocolVersion: 2,
    });
    expect(
      readProtocolHeaders({
        "x-mxr612-cli-version": "1.1.0",
        "x-mxr612-min-cli-version": "1.0.0",
        "x-mxr612-protocol-version": "2",
      }),
    ).toEqual({
      cliVersion: "1.1.0",
      minCliVersion: "1.0.0",
      protocolVersion: 2,
    });
  });

  it("solves PoW and retries once on POW_INVALID in public client", async () => {
    let challengeCalls = 0;
    let submitCalls = 0;
    const salt = "abcd1234abcd1234";
    const secretNum = 17;
    const challengeHash = sha256Hex(`${salt}:${secretNum}`);

    const client = createPublicBlogClient({
      baseUrl: "https://blog.example.com",
      fetch: async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === "/api/comments/challenge") {
          challengeCalls += 1;
          return new Response(
            JSON.stringify({
              algorithm: "SHA-256",
              challenge: challengeHash,
              salt,
              maxNumber: 100,
              expiresAt: Date.now() + 60_000,
              signature: "f".repeat(64),
            }),
            { status: 200 },
          );
        }
        if (
          url.pathname === "/api/posts/demo-post/comments" &&
          init?.method === "POST"
        ) {
          submitCalls += 1;
          const body = JSON.parse(String(init.body));
          expect(body.pow.number).toBe(secretNum);
          if (submitCalls === 1) {
            return new Response(
              JSON.stringify({
                statusCode: 400,
                statusMessage: "Expired",
                data: { code: "POW_INVALID" },
              }),
              { status: 400 },
            );
          }
          return new Response(
            JSON.stringify({ ok: true, status: "pending" }),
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
        return new Response(
          JSON.stringify({ statusCode: 404, statusMessage: "Not found" }),
          { status: 404 },
        );
      },
    });

    const result = await client.submitCommentWithPow("demo-post", {
      author: "Alice",
      body: "Great writeup!",
    });
    expect(result).toEqual({ ok: true, status: "pending" });
    expect(challengeCalls).toBe(2);
    expect(submitCalls).toBe(2);

    const page = await client.listPosts({ page: 1, locale: "en" });
    expect(page.pageCount).toBe(1);

    await expect(client.getPost("missing")).rejects.toBeInstanceOf(
      PublicBlogError,
    );
  });
});
