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
  createBlogServer,
  normalizePostSlugInput,
  renderMarkdownWithCitations,
  resolvePostSlug,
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

describe("Protocol v2 server E2E (MemoryBlogStore)", () => {
  it("handles auth, citation frontmatter, staged drafts, AI preservation, uploads, comment hooks, spam cascade, and links", async () => {
    const store = new MemoryBlogStore();
    const uploads = new MemoryUploadStore();
    const rateHits = new Map<string, number>();

    const aiFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      expect(url).toBe("https://ai.example.test/v1/chat/completions");
      const reqBody = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: string }>;
      };
      const sys = reqBody.messages[0]?.content ?? "";
      const userPayload = JSON.parse(reqBody.messages[1]?.content ?? "{}") as {
        body?: string;
      };
      // Citation YAML frontmatter must be stripped before reaching the LLM
      expect(userPayload.body ?? "").not.toContain("@article{smith2024");

      if (sys.includes("summaries")) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    zh: "中文摘要",
                    en: "English summary",
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  title: "Translated Title",
                  summary: "Translated Summary",
                  body: "Translated Body with [@smith2024].",
                }),
              },
            },
          ],
        }),
        { status: 200 },
      );
    };

    const server = createBlogServer({
      store,
      uploads,
      auth: {
        username: "admin",
        password: "secret-password",
        apiToken: "bearer-secret-123",
      },
      ai: {
        apiKey: "sk-test",
        baseUrl: "https://ai.example.test/v1",
        model: "test-model",
        fetch: aiFetch,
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

    // 1. Unauthorized & v2.2.5 protocol headers
    const unauth = await req("GET", "/api/admin/posts");
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("x-blog-studio-cli-version")).toBe("2.2.5");
    expect(unauth.headers.get("x-mxr612-cli-version")).toBe("2.2.5");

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
    expect(manifest.version).toBe("2.2.5");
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

    // 5. AI summary & translate (preserves citation frontmatter on translated body)
    const sumRes = await req(
      "POST",
      `/api/admin/posts/${published.id}/summary`,
      { headers: bearerHeader },
    );
    expect(sumRes.status).toBe(200);
    expect((await readJson(sumRes)).summary).toBe("English summary");

    const transRes = await req(
      "POST",
      `/api/admin/posts/${published.id}/translate`,
      { headers: bearerHeader },
    );
    expect(transRes.status).toBe(200);
    const translated = await readJson(transRes);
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

    // 7. Image upload & download
    const form = new FormData();
    form.append("file", new Blob([PNG_1X1], { type: "image/png" }), "dot.png");
    const uploadRes = await req("POST", "/api/admin/upload", {
      headers: bearerHeader,
      formData: form,
    });
    expect(uploadRes.status).toBe(200);
    const { url: uploadUrl } = await readJson<{ url: string }>(uploadRes);
    expect(uploadUrl.startsWith("/uploads/")).toBe(true);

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
      ai: {
        apiKey: "sk-test",
        baseUrl: "https://ai.example.test/v1",
        model: "test-model",
        fetch: async () =>
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      title: "English Semantic Title",
                      summary: "English summary",
                      body: "Translated English body content.",
                    }),
                  },
                },
              ],
            }),
            { status: 200 },
          ),
      },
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
        }),
      }),
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { id: string; slug: string };

    const transRes = await server.handle(
      new Request(
        `https://example.com/api/admin/posts/${created.id}/translate`,
        {
          method: "POST",
          headers: { authorization: "Bearer tok-en-slug" },
        },
      ),
    );
    expect(transRes.status).toBe(200);

    const expectedPublicSlug = `${encodePostId(created.id)}-english-semantic-title`;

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

  it("protects author-written summary from AI overwrite while refreshing AI-generated summary on updates", async () => {
    const store = new MemoryBlogStore();
    const pendingTasks: Promise<void>[] = [];
    let summaryCalls = 0;
    let translateCalls = 0;

    const aiFetch: typeof globalThis.fetch = async (_input, init) => {
      const reqBody = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: string }>;
      };
      const sys = reqBody.messages[0]?.content ?? "";
      const userJson = JSON.parse(reqBody.messages[1]?.content ?? "{}") as {
        summary?: string;
      };
      if (sys.includes("summaries")) {
        summaryCalls += 1;
        const n = summaryCalls;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    zh: `AI 中文摘要 #${n}`,
                    en: `AI English summary #${n}`,
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      translateCalls += 1;
      const t = translateCalls;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  title: `Translated Title #${t}`,
                  summary: `Translated: ${userJson.summary ?? ""}`,
                  body: `Translated body #${t}`,
                }),
              },
            },
          ],
        }),
        { status: 200 },
      );
    };

    const server = createBlogServer({
      store,
      auth: { apiToken: "tok-summary-source" },
      ai: {
        apiKey: "sk-test",
        baseUrl: "https://ai.example.test/v1",
        model: "test-model",
        fetch: aiFetch,
      },
      onBackgroundTask: (task) => {
        pendingTasks.push(task);
      },
    });
    const drainTasks = async () => {
      while (pendingTasks.length > 0) {
        await Promise.all(pendingTasks.splice(0));
      }
    };
    const headers = {
      authorization: "Bearer tok-summary-source",
      "content-type": "application/json",
    };

    // 1. Create draft with author-written summary -> summarySource = "author"
    const createRes = await server.handle(
      new Request("https://example.com/api/admin/posts", {
        method: "POST",
        headers,
        body: JSON.stringify({
          status: "draft",
          title: "中文文章标题",
          summary: "人工撰写的初始摘要",
          body: "这是一段包含足够多汉字的中文初始正文，确保语种识别稳定。",
          tags: ["notes"],
        }),
      }),
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as {
      id: string;
      translations?: Record<string, { summarySource?: string }>;
    };
    expect(created.translations?.zh?.summarySource).toBe("author");
    expect(summaryCalls).toBe(0);

    // 2. Publish with body edit while keeping author summary -> AI summary must NOT overwrite it
    const pubRes = await server.handle(
      new Request(`https://example.com/api/admin/posts/${created.id}`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          status: "published",
          title: "中文文章标题",
          summary: "人工撰写的初始摘要",
          body: "这是一段修改后的中文正文，包含足够多汉字确保依然识别为中文。",
          tags: ["notes"],
        }),
      }),
    );
    expect(pubRes.status).toBe(200);
    await drainTasks();
    expect(summaryCalls).toBe(0);
    expect(translateCalls).toBe(1);

    const afterPub = (await (
      await server.handle(
        new Request(`https://example.com/api/admin/posts/${created.id}`, {
          headers,
        }),
      )
    ).json()) as {
      summary: string;
      translations: {
        zh: { summarySource?: string };
        en: { summary: string; summarySource?: string; status: string };
      };
    };
    expect(afterPub.summary).toBe("人工撰写的初始摘要");
    expect(afterPub.translations.zh.summarySource).toBe("author");
    expect(afterPub.translations.en.status).toBe("ready");
    expect(afterPub.translations.en.summary).toBe("Translated: 人工撰写的初始摘要");
    expect(afterPub.translations.en.summarySource).toBe("ai");

    // 3. Clearing summary triggers AI summary generation and marks summarySource = "ai"
    const clearRes = await server.handle(
      new Request(`https://example.com/api/admin/posts/${created.id}`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          status: "published",
          title: "中文文章标题",
          summary: "",
          body: "这是一段修改后的中文正文，包含足够多汉字确保依然识别为中文。",
          tags: ["notes"],
        }),
      }),
    );
    expect(clearRes.status).toBe(200);
    await drainTasks();
    expect(summaryCalls).toBe(1);

    const afterAiSum = (await (
      await server.handle(
        new Request(`https://example.com/api/admin/posts/${created.id}`, {
          headers,
        }),
      )
    ).json()) as {
      summary: string;
      translations: { zh: { summarySource?: string } };
    };
    expect(afterAiSum.summary).toBe("AI 中文摘要 #1");
    expect(afterAiSum.translations.zh.summarySource).toBe("ai");

    // 4. Updating body while keeping AI summary refreshes AI summary
    const bodyUpdateRes = await server.handle(
      new Request(`https://example.com/api/admin/posts/${created.id}`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          status: "published",
          title: "中文文章标题",
          summary: "AI 中文摘要 #1",
          body: "这是第三次更新后的中文正文，包含足够多汉字继续作为中文文章。",
          tags: ["notes"],
        }),
      }),
    );
    expect(bodyUpdateRes.status).toBe(200);
    await drainTasks();
    expect(summaryCalls).toBe(2);

    const afterAiRefresh = (await (
      await server.handle(
        new Request(`https://example.com/api/admin/posts/${created.id}`, {
          headers,
        }),
      )
    ).json()) as {
      summary: string;
      translations: { zh: { summarySource?: string } };
    };
    expect(afterAiRefresh.summary).toBe("AI 中文摘要 #2");
    expect(afterAiRefresh.translations.zh.summarySource).toBe("ai");

    // 5. Manually editing the AI summary promotes it to "author" and protects future body updates
    const manualOverrideRes = await server.handle(
      new Request(`https://example.com/api/admin/posts/${created.id}`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          status: "published",
          title: "中文文章标题",
          summary: "作者接管后的摘要",
          body: "这是第三次更新后的中文正文，包含足够多汉字继续作为中文文章。",
          tags: ["notes"],
        }),
      }),
    );
    expect(manualOverrideRes.status).toBe(200);
    await drainTasks();
    expect(summaryCalls).toBe(2);

    const protectedBodyEditRes = await server.handle(
      new Request(`https://example.com/api/admin/posts/${created.id}`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          status: "published",
          title: "中文文章标题",
          summary: "作者接管后的摘要",
          body: "这是第四次更新后的中文正文，包含足够多汉字仍不应覆盖人工摘要。",
          tags: ["notes"],
        }),
      }),
    );
    expect(protectedBodyEditRes.status).toBe(200);
    await drainTasks();
    expect(summaryCalls).toBe(2);

    const finalPost = (await (
      await server.handle(
        new Request(`https://example.com/api/admin/posts/${created.id}`, {
          headers,
        }),
      )
    ).json()) as {
      summary: string;
      translations: { zh: { summarySource?: string } };
    };
    expect(finalPost.summary).toBe("作者接管后的摘要");
    expect(finalPost.translations.zh.summarySource).toBe("author");
  });
});
