import { createServer, type Server } from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createPublicBlogClient,
  encodePostId,
} from "@blog-studio/protocol";
import {
  createBlogServer,
  createLocalFileUploadStore,
  SqliteBlogStore,
} from "@blog-studio/server";
import { createPostsClient } from "../apps/studio/core/client.mjs";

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

  // 1. Manifest + protocol version headers
  const manifest = await admin.getCliManifest();
  expect(manifest.protocolVersion).toBe(2);
  expect(manifest.features).toEqual({
    posts: true,
    comments: true,
    links: true,
  });
  expect(admin.serverVersionInfo()?.protocolVersion).toBe(2);

  // 2. Create draft -> deferred draft slug -> publish -> stage draft -> discard -> update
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

  const published = await admin.updatePost(draft.id!, {
    status: "published",
    title: "Cross Stack Interop",
    summary: "Conformance check across Studio, TS, and PHP",
    body: "# Heading One\n\nEvidence in [@hopper1952, p. 4] with formula $E = mc^2$.",
    tags: ["ts", "php"],
    bibliography: bib,
    citationStyle: "apa",
    publishedAt: "2026-12-01T10:00:00.000Z",
  });
  expect(published.status).toBe("published");
  expect(published.slug.startsWith("cross-stack-interop-")).toBe(true);

  const staged = await admin.savePostDraft(published.id!, {
    title: "Cross Stack Interop (Staged)",
    body: "Staged body",
    tags: ["ts"],
  });
  expect(staged.draft?.title).toBe("Cross Stack Interop (Staged)");

  const discarded = await admin.discardPostDraft(published.id!);
  expect(discarded.draft ?? null).toBeNull();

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

  // 4. Image upload & download
  const uploaded = await admin.uploadImage("pixel.png", {
    buffer: PNG_1X1,
    filename: "pixel.png",
  });
  expect(uploaded.url.startsWith("/uploads/")).toBe(true);
  const imgRes = await fetch(`${baseUrl}${uploaded.url}`);
  expect(imgRes.status).toBe(200);
  expect(imgRes.headers.get("content-type")).toBe("image/png");
  expect(Buffer.from(await imgRes.arrayBuffer()).equals(PNG_1X1)).toBe(true);

  // 5. PoW comment submit + approve with reply + public fetch + spam cascade
  const submitted = await pub.submitCommentWithPow(publicSlug, {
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

describe("Cross-stack Protocol v2 conformance", () => {
  it("interoperates end-to-end with @blog-studio/server + SqliteBlogStore", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "bs-conf-node-"));
    const dbPath = path.join(tmpDir, "blog.sqlite");
    const uploadDir = path.join(tmpDir, "uploads");

    const store = new SqliteBlogStore(dbPath);
    const uploads = createLocalFileUploadStore(uploadDir);
    const blogServer = createBlogServer({
      store,
      uploads,
      auth: {
        username: "admin",
        password: "pw",
        apiToken: "conf-token-node",
      },
      pow: { maxNumber: 15_000 },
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
      store.close();
      await rm(tmpDir, { recursive: true, force: true });
    });

    await runConformanceSuite(baseUrl, "conf-token-node");
  });

  it("interoperates end-to-end with sdks/php live built-in HTTP server", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "bs-conf-php-"));
    const dbPath = path.join(tmpDir, "blog.sqlite");
    const uploadDir = path.join(tmpDir, "uploads");
    const routerScript = path.join(tmpDir, "router.php");
    const autoloadPath = path.resolve("sdks/php/vendor/autoload.php");

    await writeFile(
      routerScript,
      `<?php
require ${JSON.stringify(autoloadPath)};
use BlogStudio\\Blog\\BlogApiRouter;
use BlogStudio\\Blog\\BlogConfig;

$router = new BlogApiRouter(new BlogConfig(
    sqlitePath: ${JSON.stringify(dbPath)},
    uploadDir: ${JSON.stringify(uploadDir)},
    siteUrl: 'http://127.0.0.1',
    apiToken: 'conf-token-php',
    adminUsername: 'admin',
    adminPassword: 'pw',
    powMaxNumber: 15000,
));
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
