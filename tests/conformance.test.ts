import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createPublicBlogClient,
  embedCitationFrontmatter,
  encodePostId,
  extractCitationFrontmatter,
} from "@mxr612/blog-sdk";
import {
  contentHash,
  createBlogServer,
  renderMarkdownWithCitations,
} from "@mxr612/blog-sdk/server";
import { createPostsClient } from "@mxr612/blog-cli/client";
import {
  MemoryBlogStore,
  MemoryUploadStore,
  testRenderMarkdown,
} from "../packages/sdk/tests/fixtures/memory-store.js";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn().catch(() => {});
  }
});

async function allocatePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = createNetServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Failed to resolve ephemeral port")));
        return;
      }
      const port = addr.port;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForHttpReady(url: string, proc: ChildProcess): Promise<void> {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`PHP server exited prematurely with code ${proc.exitCode}`);
    }
    try {
      const res = await fetch(url);
      if (res.status > 0) return;
    } catch {
      // Server still binding
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for PHP server at ${url}`);
}

async function runConformanceSuite(baseUrl: string, token: string) {
  const admin = createPostsClient({ baseUrl, token });
  const pub = createPublicBlogClient({ baseUrl });

  // 0. Password login exchanges credentials for a stateless non-expiring bsk1 Bearer key
  const loginClient = createPostsClient({ baseUrl });
  const loginResult = await loginClient.login("admin", "pw");
  expect(loginResult.authType).toBe("bearer");
  expect(loginResult.token?.startsWith("bsk1.")).toBe(true);
  expect(loginResult.expiresAt).toBeNull();
  expect(loginClient.authType()).toBe("bearer");
  await expect(loginClient.listPosts()).resolves.toEqual([]);

  // 1. Manifest + protocol version headers
  const manifest = await admin.getCliManifest();
  expect(manifest.version).toBe("3.4.0");
  expect(manifest.protocolVersion).toBe(3);
  expect(manifest.minCliVersion).toBe("3.0.0");
  expect(manifest.capabilities).toContain("posts.clientTranslations");
  expect(manifest.capabilities).toContain("posts.excludeFromRss");
  expect(manifest.features).toEqual({
    posts: true,
    comments: true,
    links: true,
  });
  expect(admin.serverVersionInfo()?.protocolVersion).toBe(3);
  expect(admin.serverVersionInfo()?.cliVersion).toBe("3.4.0");

  // 2. Create draft -> deferred draft slug -> publish with citation frontmatter -> stage draft -> discard -> update
  const draft = await admin.createPost({
    status: "draft",
    title: "Conformance Temp",
    summary: "",
    body: "# Draft",
    tags: ["interop"],
  });
  expect(draft.id).toBeTruthy();
  expect(draft.slug.startsWith("draft-")).toBe(true);

  const bib = [
    "@article{hopper1952,",
    "  author = {Hopper, Grace},",
    "  title = {The Education of a Computer},",
    "  journal = {ACM Proceedings},",
    "  year = {1952}",
    "}",
  ].join("\n");

  const bodyWithFrontmatter = embedCitationFrontmatter(
    "# Heading One\n\nEvidence in [@hopper1952, p. 4].",
    { bibliography: bib, citationStyle: "apa" },
  );

  const published = await admin.updatePost(draft.id!, {
    status: "published",
    title: "Cross Stack Interop",
    summary: "Conformance check across Studio, TS, and PHP",
    body: bodyWithFrontmatter,
    tags: ["ts", "php"],
    publishedAt: "2026-12-01T10:00:00.000Z",
  });
  expect(published.status).toBe("published");
  expect(published.slug.startsWith("cross-stack-interop-")).toBe(true);
  expect(extractCitationFrontmatter(published.body).bibliography).toBe(bib);

  const staged = await admin.savePostDraft(published.id!, {
    title: "Cross Stack Interop (Staged)",
    body: "Staged body",
    tags: ["ts"],
  });
  expect(staged.draft?.title).toBe("Cross Stack Interop (Staged)");

  const discarded = await admin.discardPostDraft(published.id!);
  expect(discarded.draft ?? null).toBeNull();

  // 2a. excludeFromRss: create true, preserve on omitted update, clear with false, reject invalid
  const noRssCreated = await admin.createPost({
    status: "published",
    title: "No RSS Conformance",
    summary: "",
    body: "# No RSS",
    tags: ["rss"],
    excludeFromRss: true,
  });
  expect((noRssCreated as { excludeFromRss?: boolean }).excludeFromRss).toBe(true);
  const noRssPreserved = await admin.updatePost(noRssCreated.id!, {
    status: "published",
    title: "No RSS Conformance",
    summary: "",
    body: "# No RSS",
    tags: ["rss"],
  });
  expect((noRssPreserved as { excludeFromRss?: boolean }).excludeFromRss).toBe(true);
  const noRssCleared = await admin.updatePost(noRssCreated.id!, {
    status: "published",
    title: "No RSS Conformance",
    summary: "",
    body: "# No RSS",
    tags: ["rss"],
    excludeFromRss: false,
  });
  expect((noRssCleared as { excludeFromRss?: boolean }).excludeFromRss).toBe(false);
  const badNoRssRes = await fetch(`${baseUrl}/api/admin/posts`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      status: "published",
      title: "Bad No RSS",
      body: "Body",
      excludeFromRss: "yes",
    }),
  });
  expect(badNoRssRes.status).toBe(400);
  await admin.archivePost(noRssCreated.id!);

  // 2b. Protocol v3 client-owned translations sync & legacy AI endpoints 404
  const sum404 = await fetch(`${baseUrl}/api/admin/posts/${published.id!}/summary`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  expect(sum404.status).toBe(404);
  const trans404 = await fetch(
    `${baseUrl}/api/admin/posts/${published.id!}/translate`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    },
  );
  expect(trans404.status).toBe(404);

  const hash = contentHash(published.title, published.summary, published.body);
  const syncedTrans = await admin.updatePostTranslations(published.id!, {
    expectedContentHash: hash,
    sourceLocale: "en",
    summary: "Should not overwrite author summary",
    summarySource: "ai",
    translations: {
      zh: {
        title: "跨栈互通测试",
        summary: "一致摘要",
        summarySource: "ai",
        body: "# 中文正文\n\n参见 [@hopper1952, p. 4]。",
      },
    },
  });
  expect(syncedTrans.summary).toBe("Conformance check across Studio, TS, and PHP");
  expect(syncedTrans.translations?.en?.summarySource).toBe("author");
  expect(syncedTrans.translations?.zh?.title).toBe("跨栈互通测试");

  await expect(
    admin.updatePostTranslations(published.id!, {
      expectedContentHash: "0".repeat(64),
      sourceLocale: "en",
      translations: {
        zh: { title: "Stale", summary: "Stale", body: "Stale" },
      },
    }),
  ).rejects.toMatchObject({ status: 409 });

  // 3. Public listing & single post rendering
  const listPage = await pub.listPosts({ page: 1, locale: "en" });
  expect(listPage.items).toHaveLength(1);
  expect((listPage.items[0] as unknown as Record<string, unknown>).translations).toBeUndefined();

  const publicSlug = `${encodePostId(published.id!)}-cross-stack-interop`;
  const publicPost = await pub.getPost(publicSlug, { locale: "en" });
  expect(publicPost.body).toContain("Heading One");
  expect(publicPost.body).toContain("citation-link");
  expect(publicPost.body).toContain("references-list");
  expect(publicPost.body).toContain("Hopper");

  // 4. Image upload & download (deterministic SHA-256 filename)
  const expectedSha = createHash("sha256").update(PNG_1X1).digest("hex");
  const uploaded = await admin.uploadImage("pixel.png", {
    buffer: PNG_1X1,
    filename: "pixel.png",
  });
  expect(uploaded.url).toBe(`/uploads/${expectedSha}.png`);
  const imgRes = await fetch(`${baseUrl}${uploaded.url}`);
  expect(imgRes.status).toBe(200);
  expect(imgRes.headers.get("content-type")).toBe("image/png");
  expect(Buffer.from(await imgRes.arrayBuffer()).equals(PNG_1X1)).toBe(true);

  // 5. Comment submit + approve with reply + public fetch + spam cascade
  const submitted = await pub.submitComment(publicSlug, {
    author: "Alice",
    email: "alice@spammy.test",
    url: "https://spammy.test/deal",
    body: "Checking https://spammy.test/deal",
  });
  expect(submitted.ok).toBe(true);

  const adminComments = await admin.listComments({ page: 1 });
  expect(adminComments.items).toHaveLength(1);
  const commentId = String(adminComments.items[0]!.id);

  const modOk = await admin.moderateComment(commentId, {
    status: "approved",
    reply: "Thanks!",
  });
  expect(modOk.replied).toBe(true);

  const publicComments = await pub.listComments(publicSlug);
  expect(publicComments).toHaveLength(2);

  const spamRes = await admin.moderateComment(commentId, { status: "spam" });
  expect(spamRes.addedRules?.map((r) => r.value)).toContain("alice@spammy.test");
  expect(spamRes.addedRules?.map((r) => r.value)).toContain("spammy.test");
  expect((await admin.listCommentSpamRules()).length).toBeGreaterThanOrEqual(2);

  // 6. Friend links CRUD
  const createdLink = await admin.createLink({
    name: "Docs",
    url: "https://docs.example.test",
    description: "Reference",
    sort: 1,
    isActive: true,
  });
  expect((await admin.listLinks())).toHaveLength(1);
  expect((await pub.listLinks())).toHaveLength(1);

  await admin.updateLink(String(createdLink.id), {
    name: "Docs Inactive",
    url: "https://docs.example.test",
    isActive: false,
  });
  expect((await pub.listLinks())).toHaveLength(0);

  await admin.deleteLink(String(createdLink.id));
  expect((await admin.listLinks())).toHaveLength(0);

  // 7. Archive post
  const archived = await admin.archivePost(published.id!);
  expect(archived.status).toBe("archived");
  expect((await pub.listPosts({ page: 1 })).items).toHaveLength(0);
}

describe("Cross-stack Protocol v3 conformance", () => {
  it("interoperates end-to-end with @mxr612/blog-sdk/server + MemoryBlogStore", async () => {
    const store = new MemoryBlogStore();
    const uploads = new MemoryUploadStore();
    const blogServer = createBlogServer({
      store,
      uploads,
      renderPostBody: (markdown, { locale }) =>
        renderMarkdownWithCitations(markdown, {
          locale,
          renderMarkdown: testRenderMarkdown,
        }),
      auth: {
        username: "admin",
        password: "pw",
        apiToken: "conf-token-node",
      },
    });

    const httpServer: Server = createServer(blogServer.toNodeHandler());
    await new Promise<void>((resolve) =>
      httpServer.listen(0, "127.0.0.1", () => resolve()),
    );
    const addr = httpServer.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Unexpected HTTP server address");
    }
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    cleanups.push(async () => {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    });

    await runConformanceSuite(baseUrl, "conf-token-node");
  });

  it("interoperates end-to-end with zero-PDO sdks/php live built-in HTTP server", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "bs-conf-php-"));
    const stateFile = path.join(tmpDir, "store.json");
    const uploadDir = path.join(tmpDir, "uploads");
    const routerScript = path.join(tmpDir, "router.php");
    const autoloadPath = path.resolve("sdks/php/vendor/autoload.php");

    await writeFile(
      routerScript,
      `<?php
require ${JSON.stringify(autoloadPath)};
use BlogStudio\\Blog\\BibtexCitations;
use BlogStudio\\Blog\\BlogApiRouter;
use BlogStudio\\Blog\\BlogConfig;
use BlogStudio\\Blog\\Tests\\Fixtures\\JsonFileBlogStore;
use BlogStudio\\Blog\\Tests\\Fixtures\\LocalTestUploadStorage;
use BlogStudio\\Blog\\Tests\\Fixtures\\SimpleMarkdown;

$store = new JsonFileBlogStore(${JSON.stringify(stateFile)});
$uploads = new LocalTestUploadStorage(${JSON.stringify(uploadDir)}, '/uploads');
$config = new BlogConfig(
    uploadUrlPrefix: '/uploads',
    siteUrl: 'http://127.0.0.1',
    apiToken: 'conf-token-php',
    adminUsername: 'admin',
    adminPassword: 'pw',
);
$router = new BlogApiRouter(
    config: $config,
    store: $store,
    uploads: $uploads,
    renderPostBody: static fn(string $md, array $ctx): string => BibtexCitations::renderMarkdownWithCitations($md, [
        'renderMarkdown' => [SimpleMarkdown::class, 'render'],
        'locale' => (string) ($ctx['locale'] ?? 'en'),
    ]),
);
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
if ($router->isHandledPath($path)) {
    $router->handleFromGlobals()->emit();
    return true;
}
http_response_code(404);
echo 'Not found';
return true;
`,
      "utf8",
    );

    const port = await allocatePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const phpProc = spawn(
      "php",
      ["-S", `127.0.0.1:${port}`, routerScript],
      {
        stdio: "ignore",
      },
    );

    cleanups.push(async () => {
      if (phpProc.exitCode === null) {
        phpProc.kill("SIGTERM");
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            if (phpProc.exitCode === null) phpProc.kill("SIGKILL");
            resolve();
          }, 2000);
          phpProc.once("exit", () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      await rm(tmpDir, { recursive: true, force: true });
    });

    await waitForHttpReady(`${baseUrl}/api/posts`, phpProc);
    await runConformanceSuite(baseUrl, "conf-token-php");
  }, 20_000);
});
