import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  encodePostId,
  solvePowChallenge,
  type PowChallenge,
} from "../src/protocol/index.js";
import {
  buildRssXml,
  createBlogServer,
  createLocalFileUploadStore,
  MemoryBlogStore,
  SqliteBlogStore,
  type BlogStorageAdapter,
} from "../src/server/index.js";

const PNG_1X1 = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

const tempDirs: string[] = [];
const closeCallbacks: Array<() => void> = [];

afterEach(() => {
  while (closeCallbacks.length > 0) {
    closeCallbacks.pop()?.();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe.each([
  {
    name: "MemoryBlogStore",
    create: (): { store: BlogStorageAdapter; uploadDir: string } => {
      const dir = mkdtempSync(path.join(os.tmpdir(), "bs-mem-"));
      tempDirs.push(dir);
      return { store: new MemoryBlogStore(), uploadDir: dir };
    },
  },
  {
    name: "SqliteBlogStore",
    create: (): { store: BlogStorageAdapter; uploadDir: string } => {
      const dir = mkdtempSync(path.join(os.tmpdir(), "bs-sql-"));
      tempDirs.push(dir);
      const store = new SqliteBlogStore(path.join(dir, "blog.sqlite"));
      closeCallbacks.push(() => store.close());
      return { store, uploadDir: path.join(dir, "uploads") };
    },
  },
])("Protocol v2 server E2E ($name)", ({ create }) => {
  it("handles auth, posts lifecycle, staged drafts, AI, uploads, PoW comments, spam cascade, links, and RSS", async () => {
    const { store, uploadDir } = create();

    const aiFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      expect(url).toBe("https://ai.example.test/v1/chat/completions");
      const reqBody = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: string }>;
      };
      const sys = reqBody.messages[0]?.content ?? "";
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
      uploads: createLocalFileUploadStore(uploadDir),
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
      pow: { maxNumber: 1000, ttlMs: 60_000 },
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

    // 1. Unauthorized & protocol headers
    const unauth = await req("GET", "/api/admin/posts");
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("x-blog-studio-cli-version")).toBe("1.2.0");
    expect(unauth.headers.get("x-mxr612-cli-version")).toBe("1.2.0");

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
    expect(manifest.features).toEqual({
      posts: true,
      comments: true,
      links: true,
    });

    // 4. Create draft -> publish -> staged draft -> discard -> update
    const draftRes = await req("POST", "/api/admin/posts", {
      headers: cookieHeader,
      body: { status: "draft", title: "Temp", body: "Initial" },
    });
    expect(draftRes.status).toBe(200);
    const draftPost = await readJson(draftRes);
    expect(draftPost.slug.startsWith("draft-")).toBe(true);

    const pubRes = await req("PUT", `/api/admin/posts/${draftPost.id}`, {
      headers: bearerHeader,
      body: {
        status: "published",
        title: "Agentic Blogs",
        body: "Hello $x^2$ and [@smith2024].",
        tags: ["ai", "blog"],
        publishedAt: "2026-12-01T10:00:00.000Z",
        bibliography:
          "@article{smith2024,\n author={Smith, Alice},\n title={Test},\n journal={J},\n year={2024}\n}",
        citationStyle: "apa",
      },
    });
    expect(pubRes.status).toBe(200);
    const published = await readJson(pubRes);
    expect(published.slug.startsWith("agentic-blogs-")).toBe(true);

    // Stage identical draft -> clears draft to null
    const noopDraftRes = await req(
      "PUT",
      `/api/admin/posts/${published.id}/draft`,
      {
        headers: bearerHeader,
        body: {
          title: "Agentic Blogs",
          body: "Hello $x^2$ and [@smith2024].\r\n",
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

    // 5. AI summary & translate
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

    // 6. Public listing & rendered single post
    const publicList = await req("GET", "/api/posts?page=1&locale=zh");
    expect(publicList.status).toBe(200);
    const pageJson = await readJson(publicList);
    expect(pageJson.items).toHaveLength(1);
    expect(pageJson.items[0].title).toBe("Translated Title");
    expect(pageJson.items[0].translations).toBeUndefined();

    const base58Slug = `${encodePostId(published.id)}-agentic-blogs`;
    const publicGet = await req("GET", `/api/posts/${base58Slug}?locale=en`);
    expect(publicGet.status).toBe(200);
    const publicPost = await readJson(publicGet);
    expect(publicPost.body).toContain("katex");
    expect(publicPost.body).toContain("Smith, 2024");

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

    // 8. Comment PoW + honeypot + moderation + spam rule cascade
    const chRes = await req(
      "GET",
      `/api/comments/challenge?slug=${encodeURIComponent(base58Slug)}`,
      { ip: "10.0.0.9" },
    );
    expect(chRes.status).toBe(200);
    const challenge = (await chRes.json()) as PowChallenge;
    const sol = await solvePowChallenge(challenge);
    expect(sol).not.toBeNull();

    const commentRes = await req("POST", `/api/posts/${base58Slug}/comments`, {
      ip: "10.0.0.9",
      body: {
        author: "Bob",
        email: "bob@spammy.org",
        url: "https://spammy.org/promo",
        body: "Hello from Bob",
        pow: sol,
      },
    });
    expect(commentRes.status).toBe(200);

    // Replay rejected
    const replayRes = await req("POST", `/api/posts/${base58Slug}/comments`, {
      ip: "10.0.0.10",
      body: {
        author: "Bob2",
        body: "Replay attempt",
        pow: sol,
      },
    });
    expect(replayRes.status).toBe(400);
    expect((await readJson(replayRes)).data.code).toBe("POW_INVALID");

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

    // 10. RSS XML
    const rss = buildRssXml({
      title: "Demo Blog",
      description: "Test feed",
      origin: "https://example.com",
      feedLink: "https://example.com/en/rss.xml",
      locale: "en",
      posts: await store.listPublishedPosts({ locale: "en" }),
    });
    expect(rss).toContain("<rss version=\"2.0\"");
    expect(rss).toContain("Agentic Blogs");
  });

  it("enforces feature flags on admin endpoints", async () => {
    const { store } = create();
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
});
