import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  embedCitationFrontmatter,
  encodePostId,
  extractCitationFrontmatter,
  publicPostPath,
  type PublicBlogPost,
} from "../src/protocol/index.js";
import {
  ApiHttpError,
  API_KEY_TOKEN_PREFIX,
  authenticateAdminRequest,
  authenticateBearerApiKey,
  contentHash,
  createApiKeyToken,
  createBlogServer,
  createSessionToken,
  normalizePostSlugInput,
  renderMarkdownWithCitations,
  resolvePostSlug,
  SESSION_LIFETIME_MS,
  SESSION_REFRESH_THRESHOLD_MS,
  sessionIssuedAt,
  sessionNeedsRefresh,
  verifyApiKeyToken,
} from "../src/server/index.js";
import {
  createStoreOnlyUploadAdapter,
  MemoryBlogStore,
  MemoryUploadStore,
  testRenderMarkdown,
} from "./fixtures/memory-store.js";

const PNG_1X1 = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

const SAMPLE_BIB = [
  "@article{smith2024,",
  "  author = {Smith, Alice},",
  "  title = {Test Paper},",
  "  journal = {J},",
  "  year = {2024}",
  "}",
].join("\n");

describe("Protocol v3 server E2E (MemoryBlogStore)", () => {
  it("handles auth, citation frontmatter, staged drafts, client translations, SHA-256 uploads, comment hooks, spam cascade, and links", async () => {
    const store = new MemoryBlogStore();
    const uploads = new MemoryUploadStore();
    const rateHits = new Map<string, number>();

    const server = createBlogServer({
      store,
      uploads,
      auth: {
        username: "admin",
        password: "secret-password",
        apiToken: "bearer-secret-123",
      },
      renderPostBody: (body, { locale }) =>
        renderMarkdownWithCitations(body, {
          locale,
          renderMarkdown: testRenderMarkdown,
        }),
      verifyCommentSubmission: ({ body }) => {
        if (body.guard !== "allow") {
          throw new ApiHttpError(400, "guard failed", { code: "GUARD_FAILED" });
        }
      },
      checkRateLimit: (bucket, _windowMs, max) => {
        const count = (rateHits.get(bucket) ?? 0) + 1;
        rateHits.set(bucket, count);
        return count <= max;
      },
      clearRateLimit: (bucket) => {
        rateHits.delete(bucket);
      },
      domains: ["example.com"],
    });

    const req = (
      method: string,
      urlPath: string,
      opts: {
        body?: unknown;
        headers?: Record<string, string>;
        ip?: string;
        formData?: FormData;
      } = {},
    ) => {
      const headers: Record<string, string> = { ...(opts.headers ?? {}) };
      if (opts.ip) headers["x-forwarded-for"] = opts.ip;
      let body: RequestInit["body"] | undefined;
      if (opts.formData) {
        body = opts.formData;
      } else if (opts.body !== undefined) {
        headers["content-type"] = "application/json";
        body = JSON.stringify(opts.body);
      }
      return server.handle(
        new Request(`https://example.com${urlPath}`, {
          method,
          headers,
          body,
        }),
      );
    };

    const readJson = async <T = Record<string, any>>(
      res: Response,
    ): Promise<T> => (await res.json()) as T;

    // 1. Unauthorized & v3.5.0 protocol headers
    const unauth = await req("GET", "/api/admin/posts");
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("x-blog-studio-cli-version")).toBe("3.5.0");
    expect(unauth.headers.get("x-blog-studio-min-cli-version")).toBe("3.0.0");
    expect(unauth.headers.get("x-blog-studio-protocol-version")).toBe("3");
    expect(unauth.headers.get("x-mxr612-cli-version")).toBe("3.5.0");

    // /api/comments/challenge is not part of the slimmed SDK
    expect((await req("GET", "/api/comments/challenge?slug=demo")).status).toBe(
      404,
    );

    // 2. Login rate limiting + cookie login
    for (let i = 0; i < 10; i++) {
      const bad = await req("POST", "/api/admin/login", {
        ip: "10.0.0.1",
        body: { username: "admin", password: "wrong" },
      });
      expect(bad.status).toBe(401);
    }
    const limited = await req("POST", "/api/admin/login", {
      ip: "10.0.0.1",
      body: { username: "admin", password: "secret-password" },
    });
    expect(limited.status).toBe(429);

    const loginRes = await req("POST", "/api/admin/login", {
      ip: "10.0.0.2",
      body: { username: "admin", password: "secret-password" },
    });
    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers.get("set-cookie") ?? "";
    const cookieMatch = /admin_session=([^;]+)/.exec(setCookie);
    expect(cookieMatch?.[1]).toBeTruthy();
    const cookieHeader = { cookie: `admin_session=${cookieMatch![1]}` };
    const bearerHeader = { authorization: "Bearer bearer-secret-123" };

    // 3. Manifest & unhosted bundle
    const manifestRes = await req("GET", "/api/admin/cli/manifest", {
      headers: bearerHeader,
    });
    expect(manifestRes.status).toBe(200);
    const manifest = await readJson(manifestRes);
    expect(manifest.version).toBe("3.5.0");
    expect(manifest.protocolVersion).toBe(3);
    expect(manifest.minCliVersion).toBe("3.0.0");
    expect(manifest.capabilities).toContain("posts.clientTranslations");
    expect(manifest.capabilities).toContain("posts.excludeFromRss");
    expect(manifest.capabilities).not.toContain("posts.aiSummary");
    expect(manifest.capabilities).not.toContain("posts.aiTranslate");
    expect(manifest.features).toEqual({
      posts: true,
      comments: true,
      links: true,
    });

    // 4. Create draft -> empty stripped body rejected on live post -> publish with citation frontmatter -> staged draft
    const draftRes = await req("POST", "/api/admin/posts", {
      headers: cookieHeader,
      body: { status: "draft", title: "Temp", body: "Initial" },
    });
    expect(draftRes.status).toBe(200);
    const draftPost = await readJson(draftRes);
    expect(draftPost.slug.startsWith("draft-")).toBe(true);

    // Live post with ONLY frontmatter and empty Markdown body must be rejected
    const frontmatterOnlyRes = await req("POST", "/api/admin/posts", {
      headers: bearerHeader,
      body: {
        status: "published",
        title: "Empty Body",
        body: embedCitationFrontmatter("", {
          bibliography: SAMPLE_BIB,
          citationStyle: "apa",
        }),
      },
    });
    expect(frontmatterOnlyRes.status).toBe(400);

    // Publishing with legacy top-level bibliography folds into body YAML frontmatter
    const pubRes = await req("PUT", `/api/admin/posts/${draftPost.id}`, {
      headers: bearerHeader,
      body: {
        status: "published",
        title: "Agentic Blogs",
        body: "Hello [@smith2024].",
        tags: ["ai", "blog"],
        publishedAt: "2026-12-01T10:00:00.000Z",
        bibliography: SAMPLE_BIB,
        citationStyle: "apa",
      },
    });
    expect(pubRes.status).toBe(200);
    const published = await readJson(pubRes);
    expect(published.slug.startsWith("agentic-blogs-")).toBe(true);
    expect(published.bibliography).toBeUndefined();
    expect(extractCitationFrontmatter(published.body).bibliography).toBe(
      SAMPLE_BIB,
    );

    // Stage identical draft using frontmatter body -> clears draft to null
    const noopDraftRes = await req(
      "PUT",
      `/api/admin/posts/${published.id}/draft`,
      {
        headers: bearerHeader,
        body: {
          title: "Agentic Blogs",
          body: embedCitationFrontmatter("Hello [@smith2024].\r\n", {
            bibliography: SAMPLE_BIB,
            citationStyle: "apa",
          }),
          tags: ["ai", "blog"],
        },
      },
    );
    expect(noopDraftRes.status).toBe(200);
    expect((await readJson(noopDraftRes)).draft).toBeNull();

    // Stage actual draft -> persists without touching live body
    const stagedRes = await req(
      "PUT",
      `/api/admin/posts/${published.id}/draft`,
      {
        headers: bearerHeader,
        body: {
          title: "Agentic Blogs (2nd Ed)",
          body: "Staged body",
          tags: ["ai"],
        },
      },
    );
    expect(stagedRes.status).toBe(200);
    const withDraft = await readJson(stagedRes);
    expect(withDraft.draft.title).toBe("Agentic Blogs (2nd Ed)");
    expect(withDraft.title).toBe("Agentic Blogs");

    // 5. Legacy server AI endpoints removed (404); client writes translations via PUT /translations while preserving staged draft & citations
    const legacySumRes = await req(
      "POST",
      `/api/admin/posts/${published.id}/summary`,
      { headers: bearerHeader },
    );
    expect(legacySumRes.status).toBe(404);
    const legacyTransRes = await req(
      "POST",
      `/api/admin/posts/${published.id}/translate`,
      { headers: bearerHeader },
    );
    expect(legacyTransRes.status).toBe(404);

    const baseHash = contentHash(published.title, published.summary, published.body);
    const transRes = await req(
      "PUT",
      `/api/admin/posts/${published.id}/translations`,
      {
        headers: bearerHeader,
        body: {
          expectedContentHash: baseHash,
          sourceLocale: "en",
          summary: "English summary",
          summarySource: "ai",
          translations: {
            zh: {
              title: "Translated Title",
              summary: "Translated Summary",
              summarySource: "ai",
              body: "Translated Body with [@smith2024].",
            },
          },
        },
      },
    );
    expect(transRes.status).toBe(200);
    const translated = await readJson(transRes);
    expect(translated.summary).toBe("English summary");
    expect(translated.draft?.title).toBe("Agentic Blogs (2nd Ed)");
    expect(translated.translations.zh.title).toBe("Translated Title");
    expect(
      extractCitationFrontmatter(translated.translations.zh.body).bibliography,
    ).toBe(SAMPLE_BIB);

    // 6. Public listing & rendered single post
    const publicList = await req("GET", "/api/posts?page=1&locale=zh");
    expect(publicList.status).toBe(200);
    const pageJson = await readJson(publicList);
    expect(pageJson.items).toHaveLength(1);
    expect(pageJson.items[0].title).toBe("Translated Title");
    expect(pageJson.items[0].translations).toBeUndefined();

    const base58Slug = `${encodePostId(published.id)}-agentic-blogs`;
    expect(pageJson.items[0].publicSlug).toBe(base58Slug);
    expect(publicPostPath(pageJson.items[0])).toBe(`/blog/${base58Slug}`);
    const publicGet = await req("GET", `/api/posts/${base58Slug}?locale=en`);
    expect(publicGet.status).toBe(200);
    const publicPost = await readJson(publicGet);
    expect(publicPost.body).toContain("Smith, 2024");
    expect(publicPost.body).toContain("references-hanging");

    // 7. Image upload & download (deterministic SHA-256 filename)
    const expectedSha = createHash("sha256").update(PNG_1X1).digest("hex");
    const form = new FormData();
    form.append("file", new Blob([PNG_1X1], { type: "image/png" }), "dot.png");
    const uploadRes = await req("POST", "/api/admin/upload", {
      headers: bearerHeader,
      formData: form,
    });
    expect(uploadRes.status).toBe(200);
    const { url: uploadUrl } = await readJson<{ url: string }>(uploadRes);
    expect(uploadUrl).toBe(`/uploads/${expectedSha}.png`);

    const formDup = new FormData();
    formDup.append("file", new Blob([PNG_1X1], { type: "image/png" }), "other.png");
    const uploadDup = await req("POST", "/api/admin/upload", {
      headers: bearerHeader,
      formData: formDup,
    });
    expect(uploadDup.status).toBe(200);
    expect((await readJson<{ url: string }>(uploadDup)).url).toBe(uploadUrl);

    const imgGet = await req("GET", uploadUrl);
    expect(imgGet.status).toBe(200);
    expect(imgGet.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await imgGet.arrayBuffer()).equals(PNG_1X1)).toBe(true);

    // 8. Comment verification hook + honeypot + moderation + spam rule cascade
    const rejectedComment = await req(
      "POST",
      `/api/posts/${base58Slug}/comments`,
      {
        ip: "10.0.0.8",
        body: {
          author: "Bot",
          body: "Blocked by host guard",
        },
      },
    );
    expect(rejectedComment.status).toBe(400);
    expect((await readJson(rejectedComment)).data.code).toBe("GUARD_FAILED");

    const commentRes = await req("POST", `/api/posts/${base58Slug}/comments`, {
      ip: "10.0.0.9",
      body: {
        author: "Bob",
        email: "bob@spammy.org",
        url: "https://spammy.org/promo",
        body: "Hello from Bob",
        guard: "allow",
      },
    });
    expect(commentRes.status).toBe(200);

    // Admin comments list & approve with reply
    const adminCommentsRes = await req("GET", "/api/admin/comments", {
      headers: bearerHeader,
    });
    expect(adminCommentsRes.status).toBe(200);
    const adminComments = await readJson(adminCommentsRes);
    expect(adminComments.items).toHaveLength(1);
    const cid = adminComments.items[0].id;

    const approveRes = await req("PATCH", `/api/admin/comments/${cid}`, {
      headers: bearerHeader,
      body: { status: "approved", reply: "Welcome!" },
    });
    expect(approveRes.status).toBe(200);
    expect((await readJson(approveRes)).replied).toBe(true);

    const publicComments = await req(
      "GET",
      `/api/posts/${base58Slug}/comments`,
    );
    expect((await readJson<unknown[]>(publicComments)).length).toBe(2);

    // Mark as spam -> creates rules
    const spamRes = await req("PATCH", `/api/admin/comments/${cid}`, {
      headers: bearerHeader,
      body: { status: "spam" },
    });
    expect(spamRes.status).toBe(200);
    expect((await readJson(spamRes)).addedRules.length).toBeGreaterThanOrEqual(
      2,
    );

    // 9. Friend links CRUD
    const linkCreate = await req("POST", "/api/admin/links", {
      headers: bearerHeader,
      body: { name: "Alice", url: "https://alice.dev", isActive: true },
    });
    expect(linkCreate.status).toBe(200);
    const linkObj = await readJson(linkCreate);
    const publicLinks = await req("GET", "/api/links");
    expect((await readJson<unknown[]>(publicLinks)).length).toBe(1);
    const linkDel = await req("DELETE", `/api/admin/links/${linkObj.id}`, {
      headers: bearerHeader,
    });
    expect(linkDel.status).toBe(200);
  });

  it("returns 501 when uploads adapter is omitted and skips /uploads serving for store-only adapters", async () => {
    const store = new MemoryBlogStore();
    const unconfigured = createBlogServer({
      store,
      auth: { apiToken: "tok" },
    });

    const form = new FormData();
    form.append("file", new Blob([PNG_1X1], { type: "image/png" }), "dot.png");
    const errRes = await unconfigured.handle(
      new Request("https://example.com/api/admin/upload", {
        method: "POST",
        headers: { authorization: "Bearer tok" },
        body: form,
      }),
    );
    expect(errRes.status).toBe(501);
    expect(unconfigured.isHandledPath("/uploads/foo.png")).toBe(false);

    const s3Only = createBlogServer({
      store,
      uploads: createStoreOnlyUploadAdapter("https://cdn.example.test/assets"),
      auth: { apiToken: "tok" },
    });
    expect(s3Only.isHandledPath("/uploads/foo.png")).toBe(false);

    const form2 = new FormData();
    form2.append("file", new Blob([PNG_1X1], { type: "image/png" }), "dot.png");
    const okRes = await s3Only.handle(
      new Request("https://example.com/api/admin/upload", {
        method: "POST",
        headers: { authorization: "Bearer tok" },
        body: form2,
      }),
    );
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as { url: string };
    expect(okJson.url.startsWith("https://cdn.example.test/assets/")).toBe(true);

    const notServed = await s3Only.handle(
      new Request("https://example.com/uploads/anything.png"),
    );
    expect(notServed.status).toBe(404);
  });

  it("enforces feature flags on admin endpoints", async () => {
    const store = new MemoryBlogStore();
    const server = createBlogServer({
      store,
      auth: { apiToken: "tok" },
      features: { links: false },
    });
    const res = await server.handle(
      new Request("https://example.com/api/admin/links", {
        headers: { authorization: "Bearer tok" },
      }),
    );
    expect(res.status).toBe(404);
    expect(((await res.json()) as { data: unknown }).data).toEqual({
      code: "FEATURE_DISABLED",
      feature: "links",
    });
  });

  it("validates and resolves client-requested shared slugs across servers", async () => {
    expect(normalizePostSlugInput(undefined)).toBeUndefined();
    expect(normalizePostSlugInput("  My-Shared-Slug-123  ")).toBe(
      "my-shared-slug-123",
    );
    expect(() => normalizePostSlugInput("bad slug!")).toThrow(/invalid post slug/);
    expect(() => normalizePostSlugInput(123)).toThrow(/invalid post slug/);

    expect(
      resolvePostSlug({
        requestedSlug: "shared-post-abcdef01",
        status: "draft",
        title: "Title",
      }),
    ).toBe("shared-post-abcdef01");
    const upgraded = resolvePostSlug({
      requestedSlug: "draft-12345678-1234-4234-8234-123456789abc",
      status: "published",
      title: "Upgraded Title",
      uuid: "12345678-1234-4234-8234-123456789abc",
    });
    expect(upgraded).toBe("upgraded-title-12345678");
    expect(
      resolvePostSlug({
        currentSlug: "draft-12345678-1234-4234-8234-123456789abc",
        status: "published",
        title: "纯中文标题",
        uuid: "12345678-1234-4234-8234-123456789abc",
        translations: {
          en: {
            title: "English Title From Translation",
            summary: "",
            body: "Body",
            source: "ai",
            status: "ready",
            contentHash: "h",
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
        },
      }),
    ).toBe("english-title-from-translation-12345678");

    const storeA = new MemoryBlogStore();
    const storeB = new MemoryBlogStore();
    const serverA = createBlogServer({ store: storeA, auth: { apiToken: "tokA" } });
    const serverB = createBlogServer({ store: storeB, auth: { apiToken: "tokB" } });

    const createdNoRss = await serverA.handle(
      new Request("https://site-a.example/api/admin/posts", {
        method: "POST",
        headers: {
          authorization: "Bearer tokA",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          title: "No RSS Post",
          body: "Still public in listings",
          status: "published",
          excludeFromRss: true,
        }),
      }),
    );
    expect(createdNoRss.status).toBe(200);
    const noRssPost = (await createdNoRss.json()) as {
      id: string;
      slug: string;
      excludeFromRss: boolean;
      contentUpdatedAt: string;
    };
    expect(noRssPost.excludeFromRss).toBe(true);

    const publicListNoRss = await serverA.handle(
      new Request("https://site-a.example/api/posts"),
    );
    expect(publicListNoRss.status).toBe(200);
    const listData = (await publicListNoRss.json()) as {
      items: Array<{ id: string; excludeFromRss?: boolean }>;
    };
    expect(listData.items.some((item) => item.id === noRssPost.id && item.excludeFromRss === true)).toBe(true);

    // Omitting excludeFromRss preserves true
    const keepNoRssRes = await serverA.handle(
      new Request(`https://site-a.example/api/admin/posts/${noRssPost.id}`, {
        method: "PUT",
        headers: {
          authorization: "Bearer tokA",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          title: "No RSS Post",
          body: "Still public in listings",
          status: "published",
        }),
      }),
    );
    expect(keepNoRssRes.status).toBe(200);
    const keptNoRss = (await keepNoRssRes.json()) as {
      excludeFromRss: boolean;
      contentUpdatedAt: string;
    };
    expect(keptNoRss.excludeFromRss).toBe(true);
    expect(keptNoRss.contentUpdatedAt).toBe(noRssPost.contentUpdatedAt);

    // Explicit false clears excludeFromRss without bumping contentUpdatedAt
    const clearNoRssRes = await serverA.handle(
      new Request(`https://site-a.example/api/admin/posts/${noRssPost.id}`, {
        method: "PUT",
        headers: {
          authorization: "Bearer tokA",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          title: "No RSS Post",
          body: "Still public in listings",
          status: "published",
          excludeFromRss: false,
        }),
      }),
    );
    expect(clearNoRssRes.status).toBe(200);
    const clearedNoRss = (await clearNoRssRes.json()) as {
      excludeFromRss: boolean;
      contentUpdatedAt: string;
    };
    expect(clearedNoRss.excludeFromRss).toBe(false);
    expect(clearedNoRss.contentUpdatedAt).toBe(noRssPost.contentUpdatedAt);

    // Non-boolean excludeFromRss is rejected with 400
    const badNoRssRes = await serverA.handle(
      new Request("https://site-a.example/api/admin/posts", {
        method: "POST",
        headers: {
          authorization: "Bearer tokA",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          title: "Bad No RSS",
          body: "Body",
          status: "published",
          excludeFromRss: "yes",
        }),
      }),
    );
    expect(badNoRssRes.status).toBe(400);

    // Server A creates a hidden post with a client-supplied shared slug
    const createARes = await serverA.handle(
      new Request("https://site-a.example/api/admin/posts", {
        method: "POST",
        headers: {
          authorization: "Bearer tokA",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          title: "Taste in AI",
          body: "Shared body content",
          status: "hidden",
          slug: "taste-in-ai-aabbccdd",
        }),
      }),
    );
    expect(createARes.status).toBe(200);
    const postA = (await createARes.json()) as { id: string; slug: string };
    expect(postA.slug).toBe("taste-in-ai-aabbccdd");

    // Server B creates a draft with the same slug -> matches Server A's slug immediately
    const createBRes = await serverB.handle(
      new Request("https://site-b.example/api/admin/posts", {
        method: "POST",
        headers: {
          authorization: "Bearer tokB",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          title: "Taste in AI",
          body: "Shared body content",
          status: "draft",
          slug: postA.slug,
        }),
      }),
    );
    expect(createBRes.status).toBe(200);
    const postB = (await createBRes.json()) as { id: string; slug: string };
    expect(postB.slug).toBe("taste-in-ai-aabbccdd");

    // Updating a draft-* post on Server B to match Server A's published slug upgrades Server B's slug
    const draftB2Res = await serverB.handle(
      new Request("https://site-b.example/api/admin/posts", {
        method: "POST",
        headers: {
          authorization: "Bearer tokB",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          title: "Another draft",
          body: "Draft body",
          status: "draft",
        }),
      }),
    );
    expect(draftB2Res.status).toBe(200);
    const draftB2 = (await draftB2Res.json()) as { id: string; slug: string };
    expect(draftB2.slug.startsWith("draft-")).toBe(true);

    const alignB2Res = await serverB.handle(
      new Request(`https://site-b.example/api/admin/posts/${draftB2.id}`, {
        method: "PUT",
        headers: {
          authorization: "Bearer tokB",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          title: "Another draft",
          body: "Draft body",
          status: "draft",
          slug: "another-post-11223344",
        }),
      }),
    );
    expect(alignB2Res.status).toBe(200);
    expect(((await alignB2Res.json()) as { slug: string }).slug).toBe(
      "another-post-11223344",
    );

    // Invalid slug is rejected with 400
    const badRes = await serverA.handle(
      new Request("https://site-a.example/api/admin/posts", {
        method: "POST",
        headers: {
          authorization: "Bearer tokA",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          title: "Bad",
          body: "Body",
          status: "draft",
          slug: "bad slug!",
        }),
      }),
    );
    expect(badRes.status).toBe(400);

    // Duplicate slug on create or update is rejected with 409
    const dupCreateRes = await serverA.handle(
      new Request("https://site-a.example/api/admin/posts", {
        method: "POST",
        headers: {
          authorization: "Bearer tokA",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          title: "Dup Create",
          body: "Body",
          status: "draft",
          slug: postA.slug,
        }),
      }),
    );
    expect(dupCreateRes.status).toBe(409);

    const dupUpdateRes = await serverB.handle(
      new Request(`https://site-b.example/api/admin/posts/${draftB2.id}`, {
        method: "PUT",
        headers: {
          authorization: "Bearer tokB",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          title: "Another draft",
          body: "Draft body",
          status: "draft",
          slug: postB.slug,
        }),
      }),
    );
    expect(dupUpdateRes.status).toBe(409);
  });

  it("emits English-translation-first publicSlug across localized public endpoints", async () => {
    const store = new MemoryBlogStore();
    const server = createBlogServer({
      store,
      auth: { apiToken: "tok-en-slug" },
    });

    const headers = {
      authorization: "Bearer tok-en-slug",
      "content-type": "application/json",
    };

    const createRes = await server.handle(
      new Request("https://example.com/api/admin/posts", {
        method: "POST",
        headers,
        body: JSON.stringify({
          status: "published",
          title: "中文文章标题",
          summary: "中文摘要",
          body: "这是一段足够长的中文正文，用来让语言检测准确识别为中文内容。",
          publishedAt: "2026-12-01T10:00:00.000Z",
          sourceLocale: "zh",
          translations: {
            en: {
              title: "English Semantic Title",
              summary: "English summary",
              body: "Translated English body content.",
            },
          },
        }),
      }),
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { id: string; slug: string };

    const expectedPublicSlug = `${encodePostId(created.id)}-english-semantic-title`;
    expect(created.slug.startsWith("english-semantic-title-")).toBe(true);

    const listZhRes = await server.handle(
      new Request("https://example.com/api/posts?page=1&locale=zh"),
    );
    expect(listZhRes.status).toBe(200);
    const listZh = (await listZhRes.json()) as {
      items: PublicBlogPost[];
    };
    expect(listZh.items).toHaveLength(1);
    const zhItem = listZh.items[0]!;
    expect(zhItem.title).toBe("中文文章标题");
    expect(
      (zhItem as unknown as Record<string, unknown>).translations,
    ).toBeUndefined();
    expect(zhItem.publicSlug).toBe(expectedPublicSlug);
    expect(publicPostPath(zhItem)).toBe(`/blog/${expectedPublicSlug}`);

    const getZhRes = await server.handle(
      new Request(
        `https://example.com/api/posts/${expectedPublicSlug}?locale=zh`,
      ),
    );
    expect(getZhRes.status).toBe(200);
    const getZh = (await getZhRes.json()) as PublicBlogPost;
    expect(getZh.title).toBe("中文文章标题");
    expect(
      (getZh as unknown as Record<string, unknown>).translations,
    ).toBeUndefined();
    expect(getZh.publicSlug).toBe(expectedPublicSlug);
    expect(publicPostPath(getZh)).toBe(`/blog/${expectedPublicSlug}`);
  });

  it("persists summary in staged drafts and allows clearing summary on update", async () => {
    const store = new MemoryBlogStore();
    const server = createBlogServer({
      store,
      auth: { apiToken: "tok-summary-e2e" },
    });
    const headers = {
      authorization: "Bearer tok-summary-e2e",
      "content-type": "application/json",
    };

    const createRes = await server.handle(
      new Request("https://example.com/api/admin/posts", {
        method: "POST",
        headers,
        body: JSON.stringify({
          status: "published",
          title: "Summary Draft Target",
          summary: "Initial summary",
          body: "Initial body content.",
          tags: ["notes"],
        }),
      }),
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { id: string; summary: string };
    expect(created.summary).toBe("Initial summary");

    // Same summary on staged draft leaves draft null
    const noopDraftRes = await server.handle(
      new Request(`https://example.com/api/admin/posts/${created.id}/draft`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          title: "Summary Draft Target",
          summary: "Initial summary",
          body: "Initial body content.",
          tags: ["notes"],
        }),
      }),
    );
    expect(noopDraftRes.status).toBe(200);
    expect((await noopDraftRes.json()).draft).toBeNull();

    // Edited summary on staged draft persists without changing live summary
    const stageSummaryRes = await server.handle(
      new Request(`https://example.com/api/admin/posts/${created.id}/draft`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          title: "Summary Draft Target",
          summary: "Staged summary",
          body: "Initial body content.",
          tags: ["notes"],
        }),
      }),
    );
    expect(stageSummaryRes.status).toBe(200);
    const staged = (await stageSummaryRes.json()) as {
      summary: string;
      draft: { summary?: string } | null;
    };
    expect(staged.summary).toBe("Initial summary");
    expect(staged.draft?.summary).toBe("Staged summary");

    // Reverting staged summary back to live clears draft
    const revertDraftRes = await server.handle(
      new Request(`https://example.com/api/admin/posts/${created.id}/draft`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          title: "Summary Draft Target",
          summary: "Initial summary",
          body: "Initial body content.",
          tags: ["notes"],
        }),
      }),
    );
    expect(revertDraftRes.status).toBe(200);
    expect((await revertDraftRes.json()).draft).toBeNull();

    // Explicit empty summary on PUT clears summary rather than keeping previous one
    const clearUpdateRes = await server.handle(
      new Request(`https://example.com/api/admin/posts/${created.id}`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          status: "published",
          title: "Summary Draft Target",
          summary: "",
          body: "Initial body content.",
          tags: ["notes"],
        }),
      }),
    );
    expect(clearUpdateRes.status).toBe(200);
    expect((await clearUpdateRes.json()).summary).toBe("");
  });

  it("protects author-written summary in PUT /translations, enforces 409 expectedContentHash, and supports idempotent AI retry", async () => {
    const store = new MemoryBlogStore();
    const server = createBlogServer({
      store,
      auth: { apiToken: "tok-summary-source" },
    });
    const headers = {
      authorization: "Bearer tok-summary-source",
      "content-type": "application/json",
    };

    // 1. Create published post with blank summary
    const bodyV1 = "这是一段包含足够多汉字的中文初始正文，确保语种识别稳定。";
    const createRes = await server.handle(
      new Request("https://example.com/api/admin/posts", {
        method: "POST",
        headers,
        body: JSON.stringify({
          status: "published",
          title: "中文文章标题",
          summary: "",
          body: bodyV1,
          tags: ["notes"],
        }),
      }),
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { id: string; body: string; title: string };
    const blankHash = contentHash(created.title, "", created.body);

    // 2. Client writes AI summary + translations -> backfills summary and allows idempotent retry with blankHash
    const aiPayload = {
      expectedContentHash: blankHash,
      sourceLocale: "zh",
      summary: "AI 中文摘要 #1",
      summarySource: "ai",
      translations: {
        en: {
          title: "Translated Title #1",
          summary: "AI English summary #1",
          summarySource: "ai",
          body: "Translated body #1",
        },
      },
    };
    const firstSync = await server.handle(
      new Request(`https://example.com/api/admin/posts/${created.id}/translations`, {
        method: "PUT",
        headers,
        body: JSON.stringify(aiPayload),
      }),
    );
    expect(firstSync.status).toBe(200);
    const afterFirst = (await firstSync.json()) as {
      summary: string;
      translations: { zh: { summarySource?: string }; en: { title: string } };
    };
    expect(afterFirst.summary).toBe("AI 中文摘要 #1");
    expect(afterFirst.translations.zh.summarySource).toBe("ai");
    expect(afterFirst.translations.en.title).toBe("Translated Title #1");

    // Crash-retry with original blankHash stays 200
    const retrySync = await server.handle(
      new Request(`https://example.com/api/admin/posts/${created.id}/translations`, {
        method: "PUT",
        headers,
        body: JSON.stringify(aiPayload),
      }),
    );
    expect(retrySync.status).toBe(200);

    // 3. Author edits summary manually -> promoted to author and protected from AI summary overwrite
    const bodyV2 = "这是第二次更新后的中文正文，包含足够多汉字依然识别为中文。";
    const authorEditRes = await server.handle(
      new Request(`https://example.com/api/admin/posts/${created.id}`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          status: "published",
          title: "中文文章标题",
          summary: "作者亲手撰写的摘要",
          body: bodyV2,
          tags: ["notes"],
        }),
      }),
    );
    expect(authorEditRes.status).toBe(200);
    const authorPost = (await authorEditRes.json()) as {
      summary: string;
      body: string;
      translations: { zh: { summarySource?: string } };
    };
    expect(authorPost.translations.zh.summarySource).toBe("author");

    // Stale hash from v1 returns 409 Conflict
    const staleSync = await server.handle(
      new Request(`https://example.com/api/admin/posts/${created.id}/translations`, {
        method: "PUT",
        headers,
        body: JSON.stringify(aiPayload),
      }),
    );
    expect(staleSync.status).toBe(409);

    // Matching hash with incoming summarySource: "ai" keeps author summary verbatim while saving translation
    const authorHash = contentHash("中文文章标题", "作者亲手撰写的摘要", authorPost.body);
    const protectRes = await server.handle(
      new Request(`https://example.com/api/admin/posts/${created.id}/translations`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          expectedContentHash: authorHash,
          sourceLocale: "zh",
          summary: "不应该覆盖的 AI 摘要",
          summarySource: "ai",
          translations: {
            en: {
              title: "Translated Title #2",
              summary: "Translated Author Summary",
              summarySource: "ai",
              body: "Translated body #2",
            },
          },
        }),
      }),
    );
    expect(protectRes.status).toBe(200);
    const protectedPost = (await protectRes.json()) as {
      summary: string;
      translations: {
        zh: { summary: string; summarySource?: string };
        en: { summary: string; title: string };
      };
    };
    expect(protectedPost.summary).toBe("作者亲手撰写的摘要");
    expect(protectedPost.translations.zh.summary).toBe("作者亲手撰写的摘要");
    expect(protectedPost.translations.zh.summarySource).toBe("author");
    expect(protectedPost.translations.en.title).toBe("Translated Title #2");
    expect(protectedPost.translations.en.summary).toBe("Translated Author Summary");
  });

  it("supports sliding session refresh after 24h without emitting Set-Cookie on fresh, public, or bearer requests", async () => {
    const store = new MemoryBlogStore();
    const secret = "sliding-refresh-secret-value";
    const now = Date.UTC(2026, 11, 16, 12, 0, 0);

    // 1. Unit assertions for sessionIssuedAt, sessionNeedsRefresh, and authenticateAdminRequest
    const freshToken = createSessionToken("admin", secret, now - 60 * 60 * 1000); // 1h ago
    const thresholdToken = createSessionToken(
      "admin",
      secret,
      now - SESSION_REFRESH_THRESHOLD_MS,
    ); // exactly 24h ago
    const expiredToken = createSessionToken(
      "admin",
      secret,
      now - SESSION_LIFETIME_MS - 1000,
    );

    expect(sessionIssuedAt(freshToken)).toBe(now - 60 * 60 * 1000);
    expect(sessionIssuedAt("admin:12345")).toBe(12345);
    expect(sessionIssuedAt("invalid")).toBeNull();

    expect(sessionNeedsRefresh(freshToken, now)).toBe(false);
    expect(sessionNeedsRefresh(thresholdToken, now)).toBe(true);
    expect(sessionNeedsRefresh(expiredToken, now)).toBe(false);

    const authConfig = {
      username: "admin",
      password: "secret-password",
      apiToken: "bearer-secret-123",
      sessionSecret: secret,
    };

    expect(
      authenticateAdminRequest(
        new Request("https://example.com/api/admin/posts", {
          headers: { cookie: `admin_session=${encodeURIComponent(freshToken)}` },
        }),
        authConfig,
        secret,
        now,
      ),
    ).toEqual({
      username: "admin",
      authType: "cookie",
      issuedAt: now - 60 * 60 * 1000,
      needsRefresh: false,
    });

    expect(
      authenticateAdminRequest(
        new Request("https://example.com/api/admin/posts", {
          headers: { cookie: `admin_session=${encodeURIComponent(thresholdToken)}` },
        }),
        authConfig,
        secret,
        now,
      ),
    ).toEqual({
      username: "admin",
      authType: "cookie",
      issuedAt: now - SESSION_REFRESH_THRESHOLD_MS,
      needsRefresh: true,
    });

    expect(
      authenticateAdminRequest(
        new Request("https://example.com/api/admin/posts", {
          headers: { cookie: `admin_session=${encodeURIComponent(expiredToken)}` },
        }),
        authConfig,
        secret,
        now,
      ),
    ).toBeNull();

    expect(
      authenticateAdminRequest(
        new Request("https://example.com/api/admin/posts", {
          headers: { authorization: "Bearer bearer-secret-123" },
        }),
        authConfig,
        secret,
        now,
      ),
    ).toEqual({
      username: "admin",
      authType: "bearer",
      needsRefresh: false,
    });

    // 2. Router E2E assertions
    const server = createBlogServer({
      store,
      auth: authConfig,
    });

    // Fresh cookie -> no Set-Cookie on admin route
    const currentNow = Date.now();
    const liveFresh = createSessionToken("admin", secret, currentNow - 3600_000);
    const freshAdminRes = await server.handle(
      new Request("https://example.com/api/admin/posts", {
        method: "GET",
        headers: { cookie: `admin_session=${encodeURIComponent(liveFresh)}` },
      }),
    );
    expect(freshAdminRes.status).toBe(200);
    expect(freshAdminRes.headers.get("set-cookie")).toBeNull();

    // Aged (>=24h, <7d) cookie on admin route -> emits refreshed Set-Cookie + Cache-Control: no-store
    const liveAged = createSessionToken(
      "admin",
      secret,
      currentNow - 2 * SESSION_REFRESH_THRESHOLD_MS,
    );
    const agedAdminRes = await server.handle(
      new Request("https://example.com/api/admin/posts", {
        method: "GET",
        headers: { cookie: `admin_session=${encodeURIComponent(liveAged)}` },
      }),
    );
    expect(agedAdminRes.status).toBe(200);
    expect(agedAdminRes.headers.get("cache-control")).toBe("no-store");
    const refreshedSetCookie = agedAdminRes.headers.get("set-cookie") ?? "";
    const match = /admin_session=([^;]+)/.exec(refreshedSetCookie);
    expect(match?.[1]).toBeTruthy();
    const refreshedToken = decodeURIComponent(match![1]!);
    expect(refreshedToken).not.toBe(liveAged);
    expect(sessionIssuedAt(refreshedToken)!).toBeGreaterThanOrEqual(currentNow);

    // Refreshed cookie authenticates cleanly and does not immediately trigger another refresh
    const followupRes = await server.handle(
      new Request("https://example.com/api/admin/posts", {
        method: "GET",
        headers: { cookie: `admin_session=${encodeURIComponent(refreshedToken)}` },
      }),
    );
    expect(followupRes.status).toBe(200);
    expect(followupRes.headers.get("set-cookie")).toBeNull();

    // Aged cookie on public route -> must NOT emit Set-Cookie
    const agedPublicRes = await server.handle(
      new Request("https://example.com/api/posts", {
        method: "GET",
        headers: { cookie: `admin_session=${encodeURIComponent(liveAged)}` },
      }),
    );
    expect(agedPublicRes.status).toBe(200);
    expect(agedPublicRes.headers.get("set-cookie")).toBeNull();

    // Bearer auth on admin route -> must NOT emit Set-Cookie
    const bearerRes = await server.handle(
      new Request("https://example.com/api/admin/posts", {
        method: "GET",
        headers: { authorization: "Bearer bearer-secret-123" },
      }),
    );
    expect(bearerRes.status).toBe(200);
    expect(bearerRes.headers.get("set-cookie")).toBeNull();
  });

  it("issues and verifies stateless non-expiring bsk1 Bearer keys on password login", async () => {
    const golden = createApiKeyToken("admin", "shared-test-secret", {
      nowSeconds: 1700000000,
      nonce: "0123456789abcdef",
    });
    expect(API_KEY_TOKEN_PREFIX).toBe("bsk1");
    expect(golden).toBe(
      "bsk1.YWRtaW4.1700000000.0123456789abcdef.808b76e68f76ce9a920611913a58c33cd653a875f6effba556d2de056df65617",
    );
    expect(verifyApiKeyToken(golden, "shared-test-secret")).toEqual({
      username: "admin",
      issuedAt: 1700000000,
    });

    // Non-expiring even if issued 10+ years ago
    const oldTs = Math.floor(Date.now() / 1000) - 10 * 365 * 24 * 60 * 60;
    const oldKey = createApiKeyToken("my:管理员", "shared-test-secret", {
      nowSeconds: oldTs,
      nonce: "fedcba9876543210",
    });
    expect(verifyApiKeyToken(oldKey, "shared-test-secret")).toEqual({
      username: "my:管理员",
      issuedAt: oldTs,
    });

    // Rejects tampering, non-canonical base64url, cookie replay, empty/rotated secret
    expect(verifyApiKeyToken(golden, "rotated-secret")).toBeNull();
    expect(verifyApiKeyToken(golden, "")).toBeNull();
    expect(verifyApiKeyToken(golden, "   ")).toBeNull();
    expect(verifyApiKeyToken(`${golden.slice(0, -1)}0`, "shared-test-secret")).toBeNull();
    expect(
      verifyApiKeyToken(
        golden.replace("YWRtaW4", "YWRtaW5"),
        "shared-test-secret",
      ),
    ).toBeNull();
    const cookieToken = createSessionToken("admin", "shared-test-secret");
    expect(verifyApiKeyToken(cookieToken, "shared-test-secret")).toBeNull();
    expect(
      authenticateBearerApiKey(`Bearer ${cookieToken}`, "shared-test-secret"),
    ).toBeNull();
    expect(
      authenticateAdminRequest(
        new Request("https://example.com/api/admin/posts", {
          headers: { authorization: `Bearer ${cookieToken}` },
        }),
        { username: "admin" },
        "shared-test-secret",
      ),
    ).toBeNull();

    // Full router login returns bsk1 key + Cache-Control: no-store + legacy Set-Cookie
    const store = new MemoryBlogStore();
    const secret = "router-key-secret";
    const server = createBlogServer({
      store,
      auth: {
        username: "admin",
        password: "secret-password",
        sessionSecret: secret,
      },
    });
    const loginRes = await server.handle(
      new Request("https://example.com/api/admin/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "secret-password" }),
      }),
    );
    expect(loginRes.status).toBe(200);
    expect(loginRes.headers.get("cache-control")).toBe("no-store");
    expect(loginRes.headers.get("set-cookie")).toContain("admin_session=");
    const body = (await loginRes.json()) as {
      ok: boolean;
      token: string;
      tokenType: string;
      username: string;
      expiresAt: null;
    };
    expect(body.ok).toBe(true);
    expect(body.token.startsWith("bsk1.")).toBe(true);
    expect(body.tokenType).toBe("Bearer");
    expect(body.username).toBe("admin");
    expect(body.expiresAt).toBeNull();

    // Signed key authenticates /api/admin/posts without emitting Set-Cookie
    const postsRes = await server.handle(
      new Request("https://example.com/api/admin/posts", {
        headers: { authorization: `Bearer ${body.token}` },
      }),
    );
    expect(postsRes.status).toBe(200);
    expect(postsRes.headers.get("set-cookie")).toBeNull();

    // Rotating sessionSecret immediately invalidates the signed key
    const rotatedServer = createBlogServer({
      store,
      auth: {
        username: "admin",
        password: "secret-password",
        sessionSecret: "rotated-router-secret",
      },
    });
    const afterRotate = await rotatedServer.handle(
      new Request("https://example.com/api/admin/posts", {
        headers: { authorization: `Bearer ${body.token}` },
      }),
    );
    expect(afterRotate.status).toBe(401);
  });

  it("exposes manifest.postCount, lightweight ?fields=summary, and ETag/304 conditional responses", async () => {
    const store = new MemoryBlogStore();
    const countedCalls = { value: 0 };
    const countedStore = Object.create(store) as MemoryBlogStore & {
      countAdminPosts: () => Promise<number>;
    };
    countedStore.countAdminPosts = async () => {
      countedCalls.value += 1;
      return (await store.listAdminPosts()).length;
    };

    const server = createBlogServer({
      store: countedStore,
      auth: {
        username: "admin",
        apiToken: "bearer-summary-token",
        sessionSecret: "summary-secret",
      },
    });

    const createRes = await server.handle(
      new Request("https://example.com/api/admin/posts", {
        method: "POST",
        headers: {
          authorization: "Bearer bearer-summary-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          title: "中文标题",
          summary: "简洁摘要",
          body: "# 中文正文",
          status: "published",
          tags: ["ops"],
          sourceLocale: "zh",
          translations: {
            en: {
              title: "English Summary Title",
              summary: "English summary",
              body: "# English body",
              source: "ai",
              status: "ready",
              contentHash: "old-hash",
              updatedAt: "2026-12-20T00:00:00.000Z",
            },
            zh: {
              title: "中文标题",
              summary: "简洁摘要",
              body: "# 中文正文",
              source: "author",
              status: "ready",
              contentHash: "new-hash",
              updatedAt: "2026-12-21T00:00:00.000Z",
            },
          },
        }),
      }),
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { id: string };

    // Update source content without updating the English translation so it becomes out of date
    const updateRes = await server.handle(
      new Request(`https://example.com/api/admin/posts/${created.id}`, {
        method: "PUT",
        headers: {
          authorization: "Bearer bearer-summary-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          title: "中文标题（已改）",
          summary: "简洁摘要",
          body: "# 中文正文（更新）",
          status: "published",
          tags: ["ops"],
        }),
      }),
    );
    expect(updateRes.status).toBe(200);

    const draftRes = await server.handle(
      new Request(`https://example.com/api/admin/posts/${created.id}/draft`, {
        method: "PUT",
        headers: {
          authorization: "Bearer bearer-summary-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          title: "中文标题（修订）",
          body: "# 修订正文",
          tags: ["ops"],
        }),
      }),
    );
    expect(draftRes.status).toBe(200);

    // manifest.postCount uses countAdminPosts() when provided
    const manifestRes = await server.handle(
      new Request("https://example.com/api/admin/cli/manifest", {
        headers: { authorization: "Bearer bearer-summary-token" },
      }),
    );
    expect(manifestRes.status).toBe(200);
    const manifest = (await manifestRes.json()) as { postCount?: number };
    expect(manifest.postCount).toBe(1);
    expect(countedCalls.value).toBe(1);

    // Fallback to listAdminPosts().length when countAdminPosts is absent
    const fallbackServer = createBlogServer({
      store,
      auth: {
        username: "admin",
        apiToken: "bearer-summary-token",
        sessionSecret: "summary-secret",
      },
    });
    const fallbackManifest = (await (
      await fallbackServer.handle(
        new Request("https://example.com/api/admin/cli/manifest", {
          headers: { authorization: "Bearer bearer-summary-token" },
        }),
      )
    ).json()) as { postCount?: number };
    expect(fallbackManifest.postCount).toBe(1);

    // Omitted when posts feature disabled
    const disabledServer = createBlogServer({
      store,
      features: { posts: false, comments: true, links: true },
      auth: {
        username: "admin",
        apiToken: "bearer-summary-token",
        sessionSecret: "summary-secret",
      },
    });
    const disabledManifest = (await (
      await disabledServer.handle(
        new Request("https://example.com/api/admin/cli/manifest", {
          headers: { authorization: "Bearer bearer-summary-token" },
        }),
      )
    ).json()) as Record<string, unknown>;
    expect("postCount" in disabledManifest).toBe(false);

    // ?fields=summary strips body/translations/draft and includes computed metadata
    const summaryRes = await server.handle(
      new Request("https://example.com/api/admin/posts?fields=summary", {
        headers: { authorization: "Bearer bearer-summary-token" },
      }),
    );
    expect(summaryRes.status).toBe(200);
    const etag = summaryRes.headers.get("etag");
    expect(etag?.startsWith('W/"')).toBe(true);
    const summaries = (await summaryRes.json()) as Array<Record<string, unknown>>;
    expect(summaries).toHaveLength(1);
    const item = summaries[0]!;
    expect(item.metadataOnly).toBe(true);
    expect(item.hasDraft).toBe(true);
    expect(typeof item.draftUpdatedAt).toBe("string");
    expect(item.translationStatus).toBe("ready (out of date)");
    expect(String(item.publicPath)).toContain("english-summary-title");
    expect("body" in item).toBe(false);
    expect("translations" in item).toBe(false);
    expect("draft" in item).toBe(false);

    // Matching If-None-Match returns 304 empty body + protocol headers + sliding Set-Cookie
    const agedTs = Date.now() - 25 * 60 * 60 * 1000;
    const agedCookie = createSessionToken("admin", "summary-secret", agedTs);
    const notModRes = await server.handle(
      new Request("https://example.com/api/admin/posts?fields=summary", {
        headers: {
          cookie: `admin_session=${encodeURIComponent(agedCookie)}`,
          "if-none-match": etag!,
        },
      }),
    );
    expect(notModRes.status).toBe(304);
    expect(await notModRes.text()).toBe("");
    expect(notModRes.headers.get("etag")).toBe(etag);
    expect(notModRes.headers.get("cache-control")).toBe("no-store");
    expect(notModRes.headers.get("x-blog-studio-protocol-version")).toBe("3");
    expect(notModRes.headers.get("set-cookie")).toContain("admin_session=");

    // Mutating the post changes ETag and returns 200
    await server.handle(
      new Request(`https://example.com/api/admin/posts/${created.id}/draft`, {
        method: "DELETE",
        headers: { authorization: "Bearer bearer-summary-token" },
      }),
    );
    const afterRes = await server.handle(
      new Request("https://example.com/api/admin/posts?fields=summary", {
        headers: {
          authorization: "Bearer bearer-summary-token",
          "if-none-match": etag!,
        },
      }),
    );
    expect(afterRes.status).toBe(200);
    expect(afterRes.headers.get("etag")).not.toBe(etag);
    const afterItems = (await afterRes.json()) as Array<{ hasDraft: boolean }>;
    expect(afterItems[0]?.hasDraft).toBe(false);
  });
});
