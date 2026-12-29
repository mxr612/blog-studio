import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import {
  buildCliBundleFromFiles,
  DEFAULT_CLI_VERSION_META as CLI_VERSION_META,
  type CliBundlePayload,
} from "@mxr612/blog-sdk/server";
import {
  CLI_NAME,
  MANAGED_INSTALL_DIR_NAME,
  PRODUCT_NAME,
  SKILL_NAME,
} from "@mxr612/blog-cli/brand";
import {
  parseCliArgs,
  runCli,
  splitEditorCommand,
} from "@mxr612/blog-cli/cli";
import { resolveAccountWorkspaceDir } from "@mxr612/blog-cli/config";
import { extractCitationFrontmatter } from "@mxr612/blog-cli/bibtex";
import {
  computePostSyncHash,
  extractPostFromMarkdown,
  formatPostMarkdown,
  type PostRecord,
} from "@mxr612/blog-cli/frontmatter";

async function getLocalCliBundle(): Promise<CliBundlePayload> {
  const studioRoot = path.resolve("packages/cli");
  const files: Array<{ path: string; content: Buffer }> = [];
  async function walk(dirName: string) {
    const entries = await readdir(path.join(studioRoot, dirName), {
      withFileTypes: true,
    });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const rel = `${dirName}/${entry.name}`;
      if (entry.isDirectory()) {
        await walk(rel);
      } else if (entry.isFile()) {
        files.push({
          path: rel,
          content: await readFile(path.join(studioRoot, rel)),
        });
      }
    }
  }
  for (const top of ["bin", "core", "skill"]) {
    await walk(top);
  }
  return buildCliBundleFromFiles(files, CLI_VERSION_META).bundle;
}

function computeCollectionsChecksum(collections: Record<string, unknown>): string {
  return createHash("sha256")
    .update(JSON.stringify(collections))
    .digest("hex");
}

function encodeBackupArchive(snapshot: Record<string, unknown>): Buffer {
  return gzipSync(Buffer.from(JSON.stringify(snapshot), "utf8"));
}

const tempDirs: string[] = [];

async function makeTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mxr612-cli-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

function createMockAdminApi(
  opts: {
    initialPosts?: PostRecord[];
    apiToken?: string;
    password?: string;
    serverCliVersion?: string;
    minCliVersion?: string;
    protocolVersion?: number;
    manifestStatus?: number;
    remoteBundle?: CliBundlePayload;
  } = {},
) {
  const apiToken = opts.apiToken ?? "secret-api-token";
  const password = opts.password ?? "admin-pass";
  const serverCliVersion = opts.serverCliVersion ?? CLI_VERSION_META.version;
  const minCliVersion = opts.minCliVersion ?? CLI_VERSION_META.minCliVersion;
  const protocolVersion =
    opts.protocolVersion ?? CLI_VERSION_META.protocolVersion;
  let seq = 10;
  let uploadSeq = 1;
  const posts: PostRecord[] = (opts.initialPosts ?? []).map((p) => ({ ...p }));
  const requests: { method: string; path: string }[] = [];

  const versionHeaders = {
    "X-Blog-Studio-Cli-Version": serverCliVersion,
    "X-Blog-Studio-Min-Cli-Version": minCliVersion,
    "X-Blog-Studio-Protocol-Version": String(protocolVersion),
  };

  const json = (
    data: unknown,
    status = 200,
    headers: Record<string, string> = {},
    includeVersionHeaders = false,
  ) =>
    new Response(JSON.stringify(data), {
      status,
      headers: {
        "content-type": "application/json",
        ...(includeVersionHeaders ? versionHeaders : {}),
        ...headers,
      },
    });

  const fetchImpl: typeof globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? "GET").toUpperCase();
    requests.push({ method, path: url.pathname });
    const headers = (init.headers ?? {}) as Record<string, string>;

    if (url.pathname === "/api/admin/login" && method === "POST") {
      const body = JSON.parse(String(init.body ?? "{}"));
      if (body.username === "admin" && body.password === password) {
        return json({ ok: true }, 200, {
          "set-cookie": "admin_session=admin:1.mock; Path=/; HttpOnly",
        });
      }
      return json({ statusMessage: "Invalid credentials" }, 401);
    }

    if (url.pathname === "/api/admin/logout" && method === "POST") {
      return json({ ok: true }, 200);
    }

    const authOk =
      headers.Authorization === `Bearer ${apiToken}` ||
      headers.Cookie === "admin_session=admin:1.mock";
    if (!authOk) {
      return json({ statusMessage: "Unauthorized" }, 401);
    }

    if (url.pathname === "/api/admin/cli/manifest" && method === "GET") {
      if (opts.manifestStatus && opts.manifestStatus !== 200) {
        return json(
          { statusMessage: "Manifest unavailable" },
          opts.manifestStatus,
          {},
          true,
        );
      }
      const bundle = opts.remoteBundle ?? (await getLocalCliBundle());
      const manifest = {
        version: opts.serverCliVersion ?? bundle.version,
        protocolVersion: opts.protocolVersion ?? bundle.protocolVersion,
        minCliVersion: opts.minCliVersion ?? bundle.minCliVersion,
        capabilities: bundle.capabilities,
        bundleSha256: bundle.bundleSha256,
        skillSha256: bundle.skillSha256,
        files: bundle.files.map(({ path: p, sha256, size, executable }) => ({
          path: p,
          sha256,
          size,
          executable,
        })),
      };
      return json(manifest, 200, {}, true);
    }

    if (url.pathname === "/api/admin/cli/bundle" && method === "GET") {
      const bundle = opts.remoteBundle ?? (await getLocalCliBundle());
      return json(bundle, 200, {}, true);
    }

    if (url.pathname === "/api/admin/posts" && method === "GET") {
      return json(posts, 200, {}, true);
    }

    if (url.pathname === "/api/admin/posts" && method === "POST") {
      const inputBody = JSON.parse(String(init.body ?? "{}"));
      seq += 1;
      const now = `2026-12-05T12:${String(seq).padStart(2, "0")}:00.000Z`;
      const id = `68c2e1f4a0b1c2d3e4f500${String(seq).padStart(2, "0")}`;
      const slug = `${
        inputBody.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "") || "post"
      }-${seq}`;
      const created: PostRecord = {
        id,
        slug,
        title: inputBody.title,
        summary: inputBody.summary ?? "",
        body: inputBody.body,
        status: inputBody.status,
        excludeFromRss: Boolean(inputBody.excludeFromRss),
        tags: inputBody.tags ?? [],
        ...(inputBody.bibliography !== undefined
          ? { bibliography: inputBody.bibliography }
          : {}),
        ...(inputBody.citationStyle !== undefined
          ? { citationStyle: inputBody.citationStyle }
          : {}),
        sourceLocale: "en",
        translations: {
          en: {
            title: inputBody.title,
            summary: inputBody.summary ?? "",
            body: inputBody.body,
            source: "author",
            status: "ready",
            contentHash: "h1",
            updatedAt: now,
          },
        },
        publishedAt:
          inputBody.status === "published" || inputBody.status === "hidden"
            ? (inputBody.publishedAt ?? now)
            : null,
        createdAt: now,
        updatedAt: now,
      };
      posts.unshift(created);
      return json(created);
    }

    if (url.pathname === "/api/admin/upload" && method === "POST") {
      const urlPath = `/uploads/img-${uploadSeq++}.png`;
      return json({ url: urlPath });
    }

    const postMatch =
      /^\/api\/admin\/posts\/([^/]+)(?:\/(draft|translations))?$/.exec(
        url.pathname,
      );
    if (postMatch) {
      const id = decodeURIComponent(postMatch[1] ?? "");
      const action = postMatch[2];
      const idx = posts.findIndex((p) => p.id === id);
      const current = idx >= 0 ? posts[idx] : undefined;
      if (!current) return json({ statusMessage: "post not found" }, 404);

      if (!action && method === "GET") return json(current);

      if (!action && method === "PUT") {
        const inputBody = JSON.parse(String(init.body ?? "{}"));
        seq += 1;
        const now = `2026-12-05T13:${String(seq).padStart(2, "0")}:00.000Z`;
        const updated: PostRecord = {
          ...current,
          title: inputBody.title,
          summary: inputBody.summary ?? "",
          body: inputBody.body,
          status: inputBody.status,
          excludeFromRss:
            inputBody.excludeFromRss !== undefined
              ? Boolean(inputBody.excludeFromRss)
              : Boolean(current.excludeFromRss),
          tags: inputBody.tags ?? [],
          ...(inputBody.bibliography !== undefined
            ? { bibliography: inputBody.bibliography }
            : {}),
          ...(inputBody.citationStyle !== undefined
            ? { citationStyle: inputBody.citationStyle }
            : {}),
          draft: null,
          publishedAt:
            inputBody.status === "published" || inputBody.status === "hidden"
              ? (inputBody.publishedAt ?? now)
              : null,
          updatedAt: now,
        };
        posts[idx] = updated;
        return json(updated);
      }

      if (!action && method === "DELETE") {
        const updatedAt = "2026-12-05T14:00:00.000Z";
        posts[idx] = {
          ...current,
          status: "archived",
          draft: null,
          publishedAt: null,
          updatedAt,
        };
        return json({ ok: true, id, status: "archived", updatedAt });
      }

      if (action === "draft" && method === "PUT") {
        if (current.status !== "published" && current.status !== "hidden") {
          return json(
            {
              statusMessage:
                "staged drafts are only supported on published or hidden posts",
            },
            400,
          );
        }
        const inputBody = JSON.parse(String(init.body ?? "{}"));
        seq += 1;
        const now = `2026-12-05T13:${String(seq).padStart(2, "0")}:00.000Z`;
        const nextTitle =
          typeof inputBody.title === "string" ? inputBody.title.trim() : "";
        const nextBody =
          typeof inputBody.body === "string" ? inputBody.body : "";
        const nextTags = Array.isArray(inputBody.tags) ? inputBody.tags : [];
        const nextPublished =
          inputBody.publishedAt !== undefined
            ? inputBody.publishedAt
            : (current.publishedAt ?? null);
        const nextBib =
          inputBody.bibliography !== undefined
            ? inputBody.bibliography
            : current.bibliography;
        const nextStyle =
          inputBody.citationStyle !== undefined
            ? inputBody.citationStyle
            : current.citationStyle;
        const matchesLive =
          nextTitle === current.title.trim() &&
          nextBody.trimEnd() === current.body.trimEnd() &&
          JSON.stringify(nextTags) === JSON.stringify(current.tags ?? []) &&
          (nextPublished ?? null) === (current.publishedAt ?? null) &&
          (nextBib ?? "") === (current.bibliography ?? "") &&
          (nextStyle ?? "apa") === (current.citationStyle ?? "apa");
        const updated: PostRecord = {
          ...current,
          draft: matchesLive
            ? null
            : {
                title: nextTitle,
                body: nextBody,
                tags: nextTags,
                publishedAt: nextPublished,
                ...(nextBib !== undefined ? { bibliography: nextBib } : {}),
                ...(nextStyle !== undefined
                  ? { citationStyle: nextStyle }
                  : {}),
                updatedAt: now,
              },
        };
        posts[idx] = updated;
        return json(updated);
      }

      if (action === "draft" && method === "DELETE") {
        const updated: PostRecord = {
          ...current,
          draft: null,
        };
        posts[idx] = updated;
        return json(updated);
      }

      if (action === "translations" && method === "PUT") {
        const inputBody = JSON.parse(String(init.body ?? "{}"));
        const updated: PostRecord = {
          ...current,
          ...(typeof inputBody.sourceLocale === "string"
            ? { sourceLocale: inputBody.sourceLocale }
            : {}),
          ...(typeof inputBody.summary === "string"
            ? { summary: inputBody.summary }
            : {}),
          translations:
            inputBody.translations && typeof inputBody.translations === "object"
              ? {
                  ...(current.translations ?? {}),
                  ...inputBody.translations,
                }
              : current.translations,
        };
        posts[idx] = updated;
        return json(updated);
      }
    }

    return json({ statusMessage: "not found" }, 404);
  };

  return { fetchImpl, posts, requests };
}

async function execCli(argv: string[], io: Parameters<typeof runCli>[1] = {}) {
  let out = "";
  let err = "";
  const code = await runCli(argv, {
    stdout: (chunk) => {
      out += chunk;
    },
    stderr: (chunk) => {
      err += chunk;
    },
    isTTY: false,
    ...io,
  });
  return { code, out, err };
}

describe("CLI arg parser", () => {
  it("parses global flags, get --body boolean, and create --body value", () => {
    const getArgs = parseCliArgs([
      "get",
      "my-slug",
      "--body",
      "--json",
      "--locale=zh",
    ]);
    expect(getArgs.command).toBe("get");
    expect(getArgs.positionals).toEqual(["my-slug"]);
    expect(getArgs.flags.body).toBe(true);
    expect(getArgs.flags.json).toBe(true);
    expect(getArgs.flags.locale).toBe("zh");

    const createArgs = parseCliArgs([
      "create",
      "--title",
      "Hello",
      "--body",
      "Markdown text",
      "--add-tag",
      "a",
      "--add-tag",
      "b",
    ]);
    expect(createArgs.command).toBe("create");
    expect(createArgs.flags.body).toBe("Markdown text");
    expect(createArgs.flags["add-tag"]).toEqual(["a", "b"]);

    const doubleDash = parseCliArgs([
      "upload",
      "-h",
      "--json=false",
      "--",
      "--literal-file.png",
    ]);
    expect(doubleDash.flags.help).toBe(true);
    expect(doubleDash.flags.json).toBe(false);
    expect(doubleDash.positionals).toEqual(["--literal-file.png"]);

    const draftShowArgs = parseCliArgs([
      "draft",
      "show",
      "my-slug",
      "--body",
      "--json",
    ]);
    expect(draftShowArgs.command).toBe("draft");
    expect(draftShowArgs.positionals).toEqual(["show", "my-slug"]);
    expect(draftShowArgs.flags.body).toBe(true);
    expect(draftShowArgs.flags.json).toBe(true);

    const draftSaveArgs = parseCliArgs([
      "draft",
      "save",
      "my-slug",
      "--body",
      "Updated markdown",
    ]);
    expect(draftSaveArgs.command).toBe("draft");
    expect(draftSaveArgs.positionals).toEqual(["save", "my-slug"]);
    expect(draftSaveArgs.flags.body).toBe("Updated markdown");

    expect(() => parseCliArgs(["list", "--json=maybe"])).toThrow(
      /does not take value/,
    );
    expect(() => parseCliArgs(["create", "--title"])).toThrow(
      /requires a value/,
    );

    expect(splitEditorCommand('code --wait "my file"')).toEqual([
      "code",
      "--wait",
      "my file",
    ]);
    expect(splitEditorCommand("vim -n 'arg'")).toEqual(["vim", "-n", "arg"]);
    expect(() => splitEditorCommand('code "unclosed')).toThrow(
      /Unterminated quote/,
    );
  });
});

describe("CLI commands integration", () => {
  const samplePost: PostRecord & { id: string; slug: string } = {
    id: "68c2e1f4a0b1c2d3e4f50001",
    slug: "first-post-01",
    title: "First Post",
    summary: "Initial summary",
    body: "# Hello\n\nInitial body.",
    status: "published",
    tags: ["systems", "notes"],
    sourceLocale: "en",
    translations: {
      en: {
        title: "First Post",
        summary: "Initial summary",
        body: "# Hello\n\nInitial body.",
        source: "author",
        status: "ready",
        contentHash: "h1",
        updatedAt: "2026-12-01T10:00:00.000Z",
      },
      zh: {
        title: "第一篇文章",
        summary: "初始摘要",
        body: "# 你好\n\n初始正文。",
        source: "ai",
        status: "ready",
        contentHash: "h1",
        updatedAt: "2026-12-01T10:01:00.000Z",
      },
    },
    publishedAt: "2026-12-01T09:00:00.000Z",
    createdAt: "2026-12-01T08:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
  };

  it("outputs help and valid JSON schema", async () => {
    const help = await execCli(["--help"]);
    expect(help.code).toBe(0);
    expect(help.out).toContain("Usage:");

    const schema = await execCli(["schema"]);
    expect(schema.code).toBe(0);
    const parsed = JSON.parse(schema.out);
    expect(parsed.commands.push.supportsDryRun).toBe(true);
    expect(parsed.commands.draft.supportsDryRun).toBe(true);
    expect(parsed.commands.publish.supportsDryRun).toBe(true);
    expect(parsed.commands.unpublish.supportsDryRun).toBe(true);
    expect(parsed.commands.backup.supportsDryRun).toBe(true);
    expect(parsed.httpApi.endpoints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: "PUT",
          path: "/api/admin/posts/:id/draft",
        }),
        expect.objectContaining({
          method: "DELETE",
          path: "/api/admin/posts/:id/draft",
        }),
        expect.objectContaining({
          method: "GET",
          path: "/api/admin/backups",
        }),
        expect.objectContaining({
          method: "POST",
          path: "/api/admin/backups/:name/restore",
        }),
      ]),
    );
    expect(parsed.auth.bearerAuth.serverEnvVar).toBe("BLOG_ADMIN_API_TOKEN");
  });

  it("handles login, whoami, and logout with token and cookie auth", async () => {
    const dir = await makeTempDir();
    const cfg = path.join(dir, "config.json");
    const mock = createMockAdminApi({ initialPosts: [samplePost] });

    const tokLogin = await execCli(
      [
        "auth",
        "login",
        "--url",
        "https://www.mxr612.io",
        "--token",
        "secret-api-token",
        "--config",
        cfg,
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: mock.fetchImpl },
    );
    expect(tokLogin.code).toBe(0);
    expect(JSON.parse(tokLogin.out)).toMatchObject({
      ok: true,
      authType: "bearer",
      verified: true,
      postCount: 1,
    });
    expect(tokLogin.out).not.toContain("secret-api-token");

    const whoami = await execCli(["whoami", "--config", cfg, "--json"], {
      cwd: dir,
      env: {},
      fetchImpl: mock.fetchImpl,
    });
    expect(whoami.code).toBe(0);
    expect(JSON.parse(whoami.out)).toMatchObject({
      ok: true,
      baseUrl: "https://www.mxr612.io",
      authSource: "config",
      authType: "bearer",
      postCount: 1,
    });

    const cookieLogin = await execCli(
      [
        "login",
        "--url",
        "http://127.0.0.1:3000",
        "--username",
        "admin",
        "--password-stdin",
        "--config",
        cfg,
        "--json",
      ],
      {
        cwd: dir,
        env: {},
        fetchImpl: mock.fetchImpl,
        readStdin: async () => "admin-pass\n",
      },
    );
    expect(cookieLogin.code).toBe(0);
    expect(JSON.parse(cookieLogin.out)).toMatchObject({
      ok: true,
      authType: "cookie",
      username: "admin",
    });

    const logout = await execCli(
      ["logout", "--all", "--config", cfg, "--json"],
      { cwd: dir, env: {}, fetchImpl: mock.fetchImpl },
    );
    expect(logout.code).toBe(0);
    expect(JSON.parse(logout.out).clearedAll).toBe(true);
  });

  it("lists, filters, and inspects posts in raw, body, localized, and json modes", async () => {
    const dir = await makeTempDir();
    const mock = createMockAdminApi({
      initialPosts: [
        samplePost,
        {
          id: "68c2e1f4a0b1c2d3e4f50002",
          slug: "second-draft-02",
          title: "Second Draft",
          summary: "",
          body: "Draft text",
          status: "draft",
          tags: ["ai"],
          publishedAt: null,
          updatedAt: "2026-12-02T10:00:00.000Z",
        },
      ],
    });
    const env = {
      POST_CLI_URL: "https://www.mxr612.io",
      POST_CLI_TOKEN: "secret-api-token",
    };

    const listRes = await execCli(
      [
        "ls",
        "--status",
        "published",
        "--tag",
        "SYSTEMS",
        "--search",
        "initial",
        "--limit",
        "1",
        "--json",
      ],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(listRes.code).toBe(0);
    const listJson = JSON.parse(listRes.out);
    expect(listJson.total).toBe(1);
    expect(listJson.posts[0].slug).toBe("first-post-01");

    const getZh = await execCli(
      ["get", "first-post-01", "--locale", "zh", "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(getZh.code).toBe(0);
    expect(JSON.parse(getZh.out).post.title).toBe("第一篇文章");

    const getBody = await execCli(["get", "first-post-01", "--body"], {
      cwd: dir,
      env,
      fetchImpl: mock.fetchImpl,
    });
    expect(getBody.code).toBe(0);
    expect(getBody.out).toBe("# Hello\n\nInitial body.\n");

    const getRaw = await execCli(["get", "first-post-01", "--raw"], {
      cwd: dir,
      env,
      fetchImpl: mock.fetchImpl,
    });
    expect(getRaw.code).toBe(0);
    expect(getRaw.out).toContain("id: 68c2e1f4a0b1c2d3e4f50001");
  });

  it("supports create, update (preserving publishedAt), archive, translate, summary, and upload", async () => {
    const dir = await makeTempDir();
    const imgPath = path.join(dir, "diagram.png");
    await writeFile(
      imgPath,
      Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
    );

    const mock = createMockAdminApi({ initialPosts: [samplePost] });
    const env = {
      POST_CLI_URL: "https://www.mxr612.io",
      POST_CLI_TOKEN: "secret-api-token",
    };

    // Dry-run create from stdin-json
    const dryCreate = await execCli(
      ["create", "--stdin-json", "--dry-run", "--json"],
      {
        cwd: dir,
        env,
        fetchImpl: mock.fetchImpl,
        readStdin: async () =>
          JSON.stringify({
            title: "Agent Post",
            body: "![d](./diagram.png)",
            status: "draft",
          }),
      },
    );
    expect(dryCreate.code).toBe(0);
    expect(JSON.parse(dryCreate.out).dryRun).toBe(true);
    expect(mock.posts).toHaveLength(1);

    // Real create with --upload-images (CLI stays declarative with zero server AI flags)
    const created = await execCli(
      [
        "create",
        "--title",
        "Agent Post",
        "--body",
        "![d](./diagram.png)",
        "--tags",
        "ai,cli",
        "--upload-images",
        "--json",
      ],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(created.code).toBe(0);
    const createdJson = JSON.parse(created.out);
    expect(createdJson.post.body).toBe("![d](/uploads/img-1.png)");

    // Partial update on published post preserves publishedAt
    const updated = await execCli(
      [
        "update",
        samplePost.id,
        "--add-tag",
        "updated",
        "--remove-tag",
        "notes",
        "--json",
      ],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(updated.code).toBe(0);
    const updatedJson = JSON.parse(updated.out);
    expect(updatedJson.post.publishedAt).toBe(samplePost.publishedAt);
    expect(updatedJson.post.tags).toEqual(["systems", "updated"]);

    // Standalone translations get/set, upload, archive
    const transGetRes = await execCli(["translations", "get", samplePost.id, "--json"], {
      cwd: dir,
      env,
      fetchImpl: mock.fetchImpl,
    });
    expect(transGetRes.code).toBe(0);
    expect(JSON.parse(transGetRes.out).id).toBe(samplePost.id);

    const transSetRes = await execCli(
      ["translations", "set", samplePost.id, "--stdin-json", "--json"],
      {
        cwd: dir,
        env,
        fetchImpl: mock.fetchImpl,
        readStdin: async () =>
          JSON.stringify({
            sourceLocale: "en",
            summary: "Agent excerpt",
            summarySource: "ai",
            translations: {
              zh: {
                title: "中文标题",
                summary: "中文摘要",
                summarySource: "ai",
                body: "中文正文",
              },
            },
          }),
      },
    );
    expect(transSetRes.code).toBe(0);
    expect(JSON.parse(transSetRes.out).post.translations.zh.title).toBe("中文标题");
    const uploaded = await execCli(["upload", imgPath, "--json"], {
      cwd: dir,
      env,
      fetchImpl: mock.fetchImpl,
    });
    expect(uploaded.code).toBe(0);
    expect(JSON.parse(uploaded.out).uploads[0].url).toBe("/uploads/img-2.png");

    const archived = await execCli(["archive", samplePost.id, "--json"], {
      cwd: dir,
      env,
      fetchImpl: mock.fetchImpl,
    });
    expect(archived.code).toBe(0);
    expect(JSON.parse(archived.out).status).toBe("archived");
  });

  it("supports pull, push (create, conflict detection, force, upload-images writeback), new, and edit", async () => {
    const dir = await makeTempDir();
    const cfgPath = path.join(dir, "cfg", "config.json");
    const postsDir = path.join(dir, "cfg", "posts");
    const mock = createMockAdminApi({ initialPosts: [samplePost] });
    const env = {
      POST_CLI_URL: "https://www.mxr612.io",
      POST_CLI_TOKEN: "secret-api-token",
      POST_CLI_CONFIG: cfgPath,
    };

    // Pull all
    const pulled = await execCli(["pull", "--all", "--json"], {
      cwd: dir,
      env,
      fetchImpl: mock.fetchImpl,
    });
    expect(pulled.code).toBe(0);
    const pulledJson = JSON.parse(pulled.out);
    expect(pulledJson.written).toHaveLength(1);
    const pulledFile = pulledJson.written[0].file;
    const sitePostsDir = path.dirname(pulledFile);
    expect(path.dirname(sitePostsDir)).toBe(postsDir);

    // Second pull skips without --force
    const skipped = await execCli(["pull", "--all", "--json"], {
      cwd: dir,
      env,
      fetchImpl: mock.fetchImpl,
    });
    expect(JSON.parse(skipped.out).skipped).toHaveLength(1);

    // Push a new scaffolded draft with local image
    const picPath = path.join(sitePostsDir, "pic.png");
    await writeFile(
      picPath,
      Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
    );
    const scaffold = await execCli(
      [
        "new",
        "fresh.md",
        "--title",
        "Fresh Post",
        "--body",
        "See ![p](./pic.png)",
        "--json",
      ],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(scaffold.code).toBe(0);
    const freshFile = JSON.parse(scaffold.out).file;

    const pushed = await execCli(
      ["push", freshFile, "--upload-images", "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(pushed.code).toBe(0);
    const pushedJson = JSON.parse(pushed.out);
    expect(pushedJson.results[0].action).toBe("create");
    const freshAfterWriteback = await readFile(freshFile, "utf8");
    expect(freshAfterWriteback).toContain("id: ");
    expect(freshAfterWriteback).toContain("![p](/uploads/img-1.png)");

    // Simulate local unsynced edit followed by remote update causing conflict on pulledFile
    const pulledRaw = await readFile(pulledFile, "utf8");
    await writeFile(
      pulledFile,
      pulledRaw.replace("Initial body.", "Local conflicting body."),
      "utf8",
    );
    await execCli(
      ["update", samplePost.id, "--title", "Remote Changed Title"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    const conflictPush = await execCli(["push", pulledFile, "--json"], {
      cwd: dir,
      env,
      fetchImpl: mock.fetchImpl,
    });
    expect(conflictPush.code).toBe(2);
    expect(JSON.parse(conflictPush.err).error.code).toBe("CONFLICT");

    const forcedPush = await execCli(
      ["push", pulledFile, "--force", "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(forcedPush.code).toBe(0);

    // `edit` unchanged vs changed vs invalid frontmatter preserving temp file
    const unchangedEdit = await execCli(["edit", samplePost.id, "--json"], {
      cwd: dir,
      env,
      fetchImpl: mock.fetchImpl,
      openEditor: async () => {},
    });
    expect(unchangedEdit.code).toBe(0);
    expect(JSON.parse(unchangedEdit.out).changed).toBe(false);

    const changedEdit = await execCli(["edit", samplePost.id, "--json"], {
      cwd: dir,
      env,
      fetchImpl: mock.fetchImpl,
      openEditor: async (_cmd, filePath) => {
        const text = await readFile(filePath, "utf8");
        await writeFile(
          filePath,
          text.replace("First Post", "Edited in Editor"),
          "utf8",
        );
      },
    });
    expect(changedEdit.code).toBe(0);
    expect(JSON.parse(changedEdit.out).post.title).toBe("Edited in Editor");

    let keptTmpPath = "";
    const badEdit = await execCli(["edit", samplePost.id, "--json"], {
      cwd: dir,
      env,
      fetchImpl: mock.fetchImpl,
      openEditor: async (_cmd, filePath) => {
        keptTmpPath = filePath;
        await writeFile(
          filePath,
          formatPostMarkdown({
            ...samplePost,
            status: "invalid-status",
          }),
          "utf8",
        );
      },
    });
    expect(badEdit.code).toBe(2);
    expect(JSON.parse(badEdit.err).error.message).toContain(keptTmpPath);
    expect(await readFile(keptTmpPath, "utf8")).toContain("invalid-status");
    await rm(keptTmpPath, { force: true });
  });

  it("pulls sidecar .bib alongside clean .md and prunes/strips on push", async () => {
    const dir = await makeTempDir();
    const cfgPath = path.join(dir, "cfg", "config.json");
    const citedPost: PostRecord = {
      ...samplePost,
      id: "68c2e1f4a0b1c2d3e4f50077",
      slug: "cited-sidecar",
      title: "Cited Sidecar Post",
      body: "See [@cited2024].\n",
      citationStyle: "ieee",
      bibliography:
        "@article{cited2024,\n  title = {Cited Title},\n  year = {2024}\n}\n",
    };
    const mock = createMockAdminApi({ initialPosts: [citedPost] });
    const env = {
      POST_CLI_URL: "https://www.mxr612.io",
      POST_CLI_TOKEN: "secret-api-token",
      POST_CLI_CONFIG: cfgPath,
    };

    const pulled = await execCli(["pull", citedPost.id!, "--json"], {
      cwd: dir,
      env,
      fetchImpl: mock.fetchImpl,
    });
    expect(pulled.code).toBe(0);
    const pulledInfo = JSON.parse(pulled.out).written[0];
    const mdText = await readFile(pulledInfo.file, "utf8");
    const bibText = await readFile(pulledInfo.bibFile, "utf8");
    expect(mdText).toContain("citationStyle: ieee");
    expect(mdText).not.toContain("bibliography:");
    expect(bibText).toContain("cited2024");

    // Add uncited entry and private Zotero fields to sidecar .bib, then push
    await writeFile(
      pulledInfo.bibFile,
      [
        "@article{cited2024,",
        "  title = {Cited Title},",
        "  year = {2024},",
        "  abstract = {Should be stripped},",
        "  file = {/Users/miu/Zotero/secret.pdf}",
        "}",
        "@book{uncited9999,",
        "  title = {Unused Book},",
        "  year = {2020}",
        "}",
      ].join("\n"),
      "utf8",
    );

    const pushed = await execCli(["push", pulledInfo.file, "--json"], {
      cwd: dir,
      env,
      fetchImpl: mock.fetchImpl,
    });
    expect(pushed.code).toBe(0);
    const pushedPost = JSON.parse(pushed.out).results[0].post;
    expect(pushedPost.bibliography).toContain("cited2024");
    expect(pushedPost.bibliography).not.toContain("uncited9999");
    expect(pushedPost.bibliography).not.toContain("Should be stripped");
    expect(pushedPost.bibliography).not.toContain("/Users/miu");
    expect(extractCitationFrontmatter(pushedPost.body).frontmatter).toBeNull();

    const writtenBackBib = await readFile(pulledInfo.bibFile, "utf8");
    expect(writtenBackBib).toContain("cited2024");
    expect(writtenBackBib).not.toContain("uncited9999");
    expect(writtenBackBib).not.toContain("/Users/miu");
  });

  it("keeps the staged draft's sidecar .bib on push --draft writeback", async () => {
    const dir = await makeTempDir();
    const cfgPath = path.join(dir, "cfg", "config.json");
    const livePost: PostRecord = {
      ...samplePost,
      id: "68c2e1f4a0b1c2d3e4f50078",
      slug: "draft-sidecar",
      title: "Draft Sidecar Post",
      body: "No citations yet.\n",
    };
    const mock = createMockAdminApi({ initialPosts: [livePost] });
    const env = {
      POST_CLI_URL: "https://www.mxr612.io",
      POST_CLI_TOKEN: "secret-api-token",
      POST_CLI_CONFIG: cfgPath,
    };

    const pulled = await execCli(["pull", livePost.id!, "--json"], {
      cwd: dir,
      env,
      fetchImpl: mock.fetchImpl,
    });
    expect(pulled.code).toBe(0);
    const mdPath: string = JSON.parse(pulled.out).written[0].file;
    const bibPath = mdPath.replace(/\.md$/, ".bib");
    const md = await readFile(mdPath, "utf8");
    await writeFile(
      mdPath,
      md.replace("No citations yet.", "Now cited [@staged2025]."),
      "utf8",
    );
    await writeFile(
      bibPath,
      "@article{staged2025,\n  title = {Staged Title},\n  year = {2025}\n}\n",
      "utf8",
    );

    const pushed = await execCli(["push", mdPath, "--draft", "--json"], {
      cwd: dir,
      env,
      fetchImpl: mock.fetchImpl,
    });
    expect(pushed.code).toBe(0);
    const result = JSON.parse(pushed.out).results[0];
    expect(result.action).toBe("stage-draft");
    expect(extractCitationFrontmatter(result.post.body).bibliography ?? "").toBe("");
    expect(extractCitationFrontmatter(result.post.draft.body).bibliography).toContain("staged2025");

    // The live post has no bibliography; writeback must use the draft's.
    expect(await readFile(bibPath, "utf8")).toContain("staged2025");
    expect(await readFile(mdPath, "utf8")).toContain("[@staged2025]");
  });

  it("returns structured JSON error exit codes for missing auth, unknown flags, and 404", async () => {
    const dir = await makeTempDir();
    const mock = createMockAdminApi({ initialPosts: [] });

    const missingCfg = path.join(dir, "missing-config.json");
    const noAuth = await execCli(
      ["list", "--url", "https://www.mxr612.io", "--json"],
      {
        cwd: dir,
        env: { POST_CLI_CONFIG: missingCfg },
        fetchImpl: mock.fetchImpl,
      },
    );
    expect(noAuth.code).toBe(3);
    expect(JSON.parse(noAuth.err).error.code).toBe("AUTH_REQUIRED");

    const notFound = await execCli(["get", "missing-slug", "--json"], {
      cwd: dir,
      env: {
        POST_CLI_URL: "https://www.mxr612.io",
        POST_CLI_TOKEN: "secret-api-token",
        POST_CLI_CONFIG: missingCfg,
      },
      fetchImpl: mock.fetchImpl,
    });
    expect(notFound.code).toBe(4);
    expect(JSON.parse(notFound.err).error.code).toBe("NOT_FOUND");

    const badFlag = await execCli(["list", "--bogus", "--json"], {
      cwd: dir,
      env: { POST_CLI_CONFIG: missingCfg },
      fetchImpl: mock.fetchImpl,
    });
    expect(badFlag.code).toBe(2);
    expect(JSON.parse(badFlag.err).error.code).toBe("USAGE_ERROR");
  });

  it("handles human output modes, file inputs, dry-runs, and remaining edge branches", async () => {
    const dir = await makeTempDir();
    const cfg = path.join(dir, "config.json");
    const mock = createMockAdminApi({ initialPosts: [samplePost] });
    const imgPath = path.join(dir, "pic.png");
    await writeFile(
      imgPath,
      Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
    );

    // Interactive prompt login + human output + single-site logout
    const promptLogin = await execCli(
      ["login", "--url", "https://www.mxr612.io", "--config", cfg],
      {
        cwd: dir,
        env: {},
        fetchImpl: mock.fetchImpl,
        prompt: async () => "admin-pass",
      },
    );
    expect(promptLogin.code).toBe(0);
    expect(promptLogin.out).toContain("Signed in");

    const whoamiText = await execCli(["whoami", "--config", cfg], {
      cwd: dir,
      env: {},
      fetchImpl: mock.fetchImpl,
    });
    expect(whoamiText.code).toBe(0);
    expect(whoamiText.out).toContain("Auth: cookie");

    const listText = await execCli(["list", "--config", cfg], {
      cwd: dir,
      env: {},
      fetchImpl: mock.fetchImpl,
    });
    expect(listText.code).toBe(0);
    expect(listText.out).toContain("first-post-01");

    const getText = await execCli(["get", samplePost.id, "--config", cfg], {
      cwd: dir,
      env: {},
      fetchImpl: mock.fetchImpl,
    });
    expect(getText.code).toBe(0);
    expect(getText.out).toContain("Title:       First Post");

    // --from, --json-file, and --body-file -
    const mdSource = path.join(dir, "source.md");
    await writeFile(
      mdSource,
      "---\ntitle: From File\nsummary: Sum\nstatus: draft\ntags: [t1]\n---\nBody ![i](./pic.png)\n",
      "utf8",
    );
    const createdFrom = await execCli(
      ["create", "--from", mdSource, "--upload-images", "--config", cfg],
      { cwd: dir, env: {}, fetchImpl: mock.fetchImpl },
    );
    expect(createdFrom.code).toBe(0);
    expect(createdFrom.out).toContain("Created draft post");

    const jsonSource = path.join(dir, "input.json");
    await writeFile(
      jsonSource,
      JSON.stringify({ title: "From Json", status: "draft", tags: ["j"] }),
      "utf8",
    );
    const createdJsonFile = await execCli(
      [
        "create",
        "--json-file",
        jsonSource,
        "--body-file",
        "-",
        "--config",
        cfg,
      ],
      {
        cwd: dir,
        env: {},
        fetchImpl: mock.fetchImpl,
        readStdin: async () => "Body from stdin",
      },
    );
    expect(createdJsonFile.code).toBe(0);

    // Dry-run variants and human output for update, translate, summary, upload, pull, push, edit, new, archive
    expect(
      (
        await execCli(
          [
            "update",
            samplePost.id,
            "--status",
            "published",
            "--clear-published-at",
            "--dry-run",
            "--config",
            cfg,
          ],
          { cwd: dir, env: {}, fetchImpl: mock.fetchImpl },
        )
      ).out,
    ).toContain("[dry-run]");
    expect(
      (
        await execCli(
          [
            "translations",
            "set",
            samplePost.id,
            "--stdin-json",
            "--dry-run",
            "--config",
            cfg,
          ],
          {
            cwd: dir,
            env: {},
            fetchImpl: mock.fetchImpl,
            readStdin: async () =>
              JSON.stringify({
                sourceLocale: "en",
                translations: {
                  zh: { title: "Dry", summary: "Dry", body: "Dry" },
                },
              }),
          },
        )
      ).out,
    ).toContain("[dry-run]");
    expect(
      (
        await execCli(["upload", imgPath, "--dry-run", "--config", cfg], {
          cwd: dir,
          env: {},
          fetchImpl: mock.fetchImpl,
        })
      ).out,
    ).toContain("<pending-upload:pic.png>");
    expect(
      (
        await execCli(["pull", samplePost.id, "--dry-run", "--config", cfg], {
          cwd: dir,
          env: {},
          fetchImpl: mock.fetchImpl,
        })
      ).out,
    ).toContain("[dry-run]");
    expect(
      (
        await execCli(["push", mdSource, "--dry-run", "--config", cfg], {
          cwd: dir,
          env: {},
          fetchImpl: mock.fetchImpl,
        })
      ).out,
    ).toContain("[dry-run]");
    expect(
      (
        await execCli(
          ["archive", samplePost.id, "--dry-run", "--config", cfg],
          { cwd: dir, env: {}, fetchImpl: mock.fetchImpl },
        )
      ).out,
    ).toContain("[dry-run]");

    // `new` with --edit and --push and conflict
    const newPush = await execCli(
      [
        "new",
        "draft-one.md",
        "--title",
        "Draft One",
        "--edit",
        "--push",
        "--config",
        cfg,
      ],
      {
        cwd: dir,
        env: {},
        fetchImpl: mock.fetchImpl,
        openEditor: async (_c, filePath) => {
          const prev = await readFile(filePath, "utf8");
          await writeFile(filePath, `${prev}\nAdded line.\n`, "utf8");
        },
      },
    );
    expect(newPush.code).toBe(0);
    expect(newPush.out).toContain("and pushed as");

    const newConflict = await execCli(
      ["new", "draft-one.md", "--config", cfg],
      { cwd: dir, env: {}, fetchImpl: mock.fetchImpl },
    );
    expect(newConflict.code).toBe(2);
    expect(newConflict.err).toContain("File already exists");

    // `edit --dry-run` human output
    const editDry = await execCli(
      ["edit", samplePost.id, "--dry-run", "--config", cfg],
      {
        cwd: dir,
        env: {},
        fetchImpl: mock.fetchImpl,
        openEditor: async (_c, filePath) => {
          const prev = await readFile(filePath, "utf8");
          await writeFile(filePath, `${prev}\nExtra`, "utf8");
        },
      },
    );
    expect(editDry.code).toBe(0);
    expect(editDry.out).toContain("[dry-run]");

    // Logout single site
    const singleLogout = await execCli(["logout", "--config", cfg], {
      cwd: dir,
      env: {},
      fetchImpl: mock.fetchImpl,
    });
    expect(singleLogout.code).toBe(0);
    expect(singleLogout.out).toContain("Signed out of https://www.mxr612.io");

    // Usage errors for missing required arguments & unknown command
    for (const cmd of [
      ["get"],
      ["update"],
      ["archive"],
      ["translations"],
      ["translations", "get"],
      ["upload"],
      ["pull"],
      ["push"],
      ["edit"],
      ["studio"],
      ["skill"],
      ["cli", "bogus"],
      ["comments"],
      ["links"],
      ["unknown-cmd"],
    ]) {
      const res = await execCli(cmd, {
        cwd: dir,
        env: { POST_CLI_TOKEN: "secret-api-token", POST_CLI_CONFIG: cfg },
        fetchImpl: mock.fetchImpl,
      });
      expect(res.code).toBe(2);
    }
  });

  it("runs studio, skill, and cli management commands cleanly in temp dirs", async () => {
    const dir = await makeTempDir();
    const tempHome = await makeTempDir();
    const customSkillDir = path.join(dir, "skills");
    const customBinDir = path.join(dir, "bin");
    const bridgeFile = path.join(dir, "bridge.json");
    let focusedCount = 0;
    let bridgeAlive = true;

    const studioFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.startsWith("http://127.0.0.1:45555")) {
        const u = new URL(url);
        if (!bridgeAlive) {
          throw new Error("ECONNREFUSED");
        }
        if (u.pathname === "/state") {
          return new Response(
            JSON.stringify({
              ok: true,
              activeDraft: { title: "Open Draft", status: "draft" },
            }),
            { status: 200 },
          );
        }
        if (u.pathname === "/draft/patch") {
          return new Response(
            JSON.stringify({
              ok: true,
              activeDraft: JSON.parse(String(init?.body ?? "{}")),
            }),
            { status: 200 },
          );
        }
        if (u.pathname === "/focus") {
          focusedCount += 1;
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    await writeFile(
      bridgeFile,
      JSON.stringify({ port: 45555, token: "bridge-tok" }),
      "utf8",
    );

    const studioCur = await execCli(
      ["studio", "current", "--bridge-file", bridgeFile, "--json"],
      { cwd: dir, homeDir: tempHome, env: {}, fetchImpl: studioFetch },
    );
    expect(studioCur.code).toBe(0);
    expect(JSON.parse(studioCur.out).activeDraft.title).toBe("Open Draft");

    const studioPatch = await execCli(
      [
        "studio",
        "patch",
        "--bridge-file",
        bridgeFile,
        "--title",
        "AI Updated",
        "--append",
        "--body",
        "More text",
        "--json",
      ],
      { cwd: dir, homeDir: tempHome, env: {}, fetchImpl: studioFetch },
    );
    expect(studioPatch.code).toBe(0);
    expect(JSON.parse(studioPatch.out).activeDraft.mode).toBe("append");

    const studioRefresh = await execCli(
      ["studio", "refresh", "--bridge-file", bridgeFile, "--json"],
      { cwd: dir, homeDir: tempHome, env: {}, fetchImpl: studioFetch },
    );
    expect(studioRefresh.code).toBe(0);

    // `studio open` focuses when bridge is live
    const studioFocus = await execCli(
      ["studio", "open", "--bridge-file", bridgeFile, "--json"],
      { cwd: dir, homeDir: tempHome, env: {}, fetchImpl: studioFetch },
    );
    expect(studioFocus.code).toBe(0);
    expect(JSON.parse(studioFocus.out)).toMatchObject({
      ok: true,
      action: "focused",
      running: true,
    });
    expect(focusedCount).toBe(1);

    // `studio open` falls back to launchStudio when bridge is offline
    bridgeAlive = false;
    const studioLaunch = await execCli(
      ["studio", "open", "--bridge-file", bridgeFile, "--json"],
      {
        cwd: dir,
        homeDir: tempHome,
        env: {},
        fetchImpl: studioFetch,
        launchStudio: async () => ({
          target: `/Applications/${PRODUCT_NAME}.app`,
          mode: "app",
        }),
      },
    );
    expect(studioLaunch.code).toBe(0);
    expect(JSON.parse(studioLaunch.out)).toMatchObject({
      ok: true,
      action: "launched",
      running: false,
      mode: "app",
    });

    // `skill path|print|install`
    const skillPathRes = await execCli(["skill", "path", "--json"], {
      cwd: dir,
      homeDir: tempHome,
      env: {},
    });
    expect(skillPathRes.code).toBe(0);
    expect(JSON.parse(skillPathRes.out).skillName).toBe(SKILL_NAME);

    const skillPrintRes = await execCli(["skill", "print"], {
      cwd: dir,
      homeDir: tempHome,
      env: {},
    });
    expect(skillPrintRes.code).toBe(0);
    expect(skillPrintRes.out).toContain(`name: ${SKILL_NAME}`);

    const skillDry = await execCli(
      ["skill", "install", "--dir", customSkillDir, "--dry-run", "--json"],
      { cwd: dir, homeDir: tempHome, env: {} },
    );
    expect(skillDry.code).toBe(0);
    expect(JSON.parse(skillDry.out).dryRun).toBe(true);

    const skillInstallRes = await execCli(
      ["skill", "install", "--dir", customSkillDir, "--json"],
      { cwd: dir, homeDir: tempHome, env: {} },
    );
    expect(skillInstallRes.code).toBe(0);
    const copiedSkill = path.join(customSkillDir, SKILL_NAME, "SKILL.md");
    expect(await readFile(copiedSkill, "utf8")).toContain(`${CLI_NAME} whoami`);

    // `cli status|install`
    const cliStatusBefore = await execCli(
      ["cli", "status", "--bin-dir", customBinDir, "--json"],
      { cwd: dir, homeDir: tempHome, env: { PATH: customBinDir } },
    );
    expect(cliStatusBefore.code).toBe(0);
    expect(JSON.parse(cliStatusBefore.out).cli.installed).toBe(false);

    const cliDry = await execCli(
      ["cli", "install", "--bin-dir", customBinDir, "--dry-run", "--json"],
      { cwd: dir, homeDir: tempHome, env: { PATH: customBinDir } },
    );
    expect(cliDry.code).toBe(0);
    expect(JSON.parse(cliDry.out).dryRun).toBe(true);

    const cliInstallRes = await execCli(
      ["cli", "install", "--bin-dir", customBinDir, "--json"],
      { cwd: dir, homeDir: tempHome, env: { PATH: customBinDir } },
    );
    expect(cliInstallRes.code).toBe(0);
    expect(
      (await lstat(path.join(customBinDir, CLI_NAME))).isSymbolicLink(),
    ).toBe(true);

    const cliStatusAfter = await execCli(
      ["cli", "status", "--bin-dir", customBinDir, "--json"],
      { cwd: dir, homeDir: tempHome, env: { PATH: customBinDir } },
    );
    expect(JSON.parse(cliStatusAfter.out).cli.pointsToBundled).toBe(true);
  });

  it("manages comments and links administration actions", async () => {
    const dir = await makeTempDir();
    const commentsStore = [
      {
        id: "c1",
        author: "Alice",
        body: "Nice writeup",
        status: "pending",
        post: { id: "p1", title: "First", slug: "first" },
      },
    ];
    const linksStore = [
      {
        id: "l1",
        name: "Friend One",
        url: "https://one.example",
        description: "First link",
        image: null,
        sort: 5,
        isActive: true,
      },
    ];

    const rulesStore: {
      id: string;
      key: string;
      kind: string;
      value: string;
    }[] = [];
    const adminFetch: typeof globalThis.fetch = async (input, init = {}) => {
      const u = new URL(String(input));
      const method = (init.method ?? "GET").toUpperCase();
      const jsonResp = (data: unknown, status = 200) =>
        new Response(JSON.stringify(data), {
          status,
          headers: { "Content-Type": "application/json" },
        });
      if (u.pathname === "/api/admin/comments" && method === "GET") {
        return jsonResp({
          items: commentsStore,
          mode: "pending",
          pendingCount: commentsStore.filter((c) => c.status === "pending")
            .length,
          page: 1,
          pageSize: 20,
          total: commentsStore.length,
          totalPages: 1,
          labels: [null],
        });
      }
      if (u.pathname.startsWith("/api/admin/comments/") && method === "PATCH") {
        const id = u.pathname.split("/").pop() ?? "";
        const body = JSON.parse(String(init.body ?? "{}"));
        const item = commentsStore.find((c) => c.id === id);
        if (!item) return jsonResp({ statusMessage: "not found" }, 404);
        item.status = body.status;
        return jsonResp({
          ok: true,
          status: body.status,
          replied: Boolean(body.reply),
          cascadedCount: body.status === "spam" ? 2 : 0,
          addedRules:
            body.status === "spam"
              ? [{ kind: "domain", value: "cmy.homes" }]
              : [],
        });
      }
      if (u.pathname === "/api/admin/comment-spam-rules" && method === "GET") {
        return jsonResp(rulesStore);
      }
      if (u.pathname === "/api/admin/comment-spam-rules" && method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}"));
        const rule = {
          id: `r${rulesStore.length + 1}`,
          key: `${body.kind}:${body.value}`,
          kind: body.kind,
          value: body.value,
        };
        rulesStore.push(rule);
        return jsonResp({
          ok: true,
          rule,
          cascadedCount: body.applyExisting ? 3 : 0,
        });
      }
      if (
        u.pathname.startsWith("/api/admin/comment-spam-rules/") &&
        method === "DELETE"
      ) {
        const id = u.pathname.split("/").pop() ?? "";
        return jsonResp({ ok: true, id });
      }
      if (u.pathname === "/api/admin/links" && method === "GET") {
        return jsonResp(linksStore);
      }
      if (u.pathname === "/api/admin/links" && method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}"));
        const created = { id: "l2", ...body };
        linksStore.push(created);
        return jsonResp(created);
      }
      if (u.pathname.startsWith("/api/admin/links/") && method === "PUT") {
        const id = u.pathname.split("/").pop() ?? "";
        const body = JSON.parse(String(init.body ?? "{}"));
        const idx = linksStore.findIndex((l) => l.id === id);
        if (idx < 0) return jsonResp({ statusMessage: "not found" }, 404);
        linksStore[idx] = { id, ...body };
        return jsonResp(linksStore[idx]);
      }
      if (u.pathname.startsWith("/api/admin/links/") && method === "DELETE") {
        return jsonResp({ ok: true });
      }
      return jsonResp({ statusMessage: "not found" }, 404);
    };

    const env = {
      POST_CLI_TOKEN: "tok",
      POST_CLI_URL: "https://www.mxr612.io",
    };

    // Comments
    const cList = await execCli(
      ["comments", "list", "--status", "pending", "--json"],
      { cwd: dir, env, fetchImpl: adminFetch },
    );
    expect(cList.code).toBe(0);
    expect(JSON.parse(cList.out).items[0].id).toBe("c1");

    const cApprove = await execCli(
      ["comments", "approve", "c1", "--reply", "Thanks!", "--json"],
      { cwd: dir, env, fetchImpl: adminFetch },
    );
    expect(cApprove.code).toBe(0);
    expect(JSON.parse(cApprove.out)).toMatchObject({
      ok: true,
      status: "approved",
      replied: true,
    });

    const cSpam = await execCli(["comments", "spam", "c1"], {
      cwd: dir,
      env,
      fetchImpl: adminFetch,
    });
    expect(cSpam.code).toBe(0);
    expect(cSpam.out).toContain("cascaded 2 matching comment(s)");
    expect(cSpam.out).toContain("saved 1 spam rule(s)");

    const rAdd = await execCli(
      [
        "comments",
        "rules",
        "add",
        "--kind",
        "domain",
        "--value",
        "cmy.homes",
        "--apply",
        "--json",
      ],
      { cwd: dir, env, fetchImpl: adminFetch },
    );
    expect(rAdd.code).toBe(0);
    expect(JSON.parse(rAdd.out)).toMatchObject({
      ok: true,
      rule: { key: "domain:cmy.homes" },
      cascadedCount: 3,
    });

    const rList = await execCli(["comments", "rules", "list", "--json"], {
      cwd: dir,
      env,
      fetchImpl: adminFetch,
    });
    expect(rList.code).toBe(0);
    expect(JSON.parse(rList.out).items).toHaveLength(1);

    const rDel = await execCli(
      ["comments", "rules", "delete", "r1", "--json"],
      {
        cwd: dir,
        env,
        fetchImpl: adminFetch,
      },
    );
    expect(rDel.code).toBe(0);
    expect(JSON.parse(rDel.out)).toEqual({ ok: true, id: "r1" });

    // Links
    const lCreate = await execCli(
      [
        "links",
        "create",
        "--name",
        "Friend Two",
        "--link-url",
        "https://two.example",
        "--sort",
        "10",
        "--json",
      ],
      { cwd: dir, env, fetchImpl: adminFetch },
    );
    expect(lCreate.code).toBe(0);
    expect(JSON.parse(lCreate.out).link.id).toBe("l2");

    const lUpdate = await execCli(
      ["links", "update", "l1", "--inactive", "--json"],
      { cwd: dir, env, fetchImpl: adminFetch },
    );
    expect(lUpdate.code).toBe(0);
    expect(JSON.parse(lUpdate.out).link).toMatchObject({
      id: "l1",
      name: "Friend One",
      url: "https://one.example",
      description: "First link",
      isActive: false,
    });

    const lDelete = await execCli(["links", "delete", "l2", "--json"], {
      cwd: dir,
      env,
      fetchImpl: adminFetch,
    });
    expect(lDelete.code).toBe(0);
  });

  it("supports staged drafts, publish/unpublish transitions, empty drafts, and multi-status filters", async () => {
    const dir = await makeTempDir();
    const imgPath = path.join(dir, "diagram.png");
    await writeFile(
      imgPath,
      Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
    );

    const mock = createMockAdminApi({
      initialPosts: [
        samplePost,
        {
          id: "68c2e1f4a0b1c2d3e4f50002",
          slug: "draft-00000000-0000-0000-0000-000000000002",
          title: "Unpublished Draft",
          summary: "",
          body: "Draft body.",
          status: "draft",
          tags: ["drafts"],
          publishedAt: null,
          updatedAt: "2026-12-02T10:00:00.000Z",
        },
        {
          id: "68c2e1f4a0b1c2d3e4f50003",
          slug: "archived-post-03",
          title: "Archived Post",
          summary: "",
          body: "Old content.",
          status: "archived",
          tags: [],
          publishedAt: null,
          updatedAt: "2026-12-03T10:00:00.000Z",
        },
      ],
    });
    const env = {
      POST_CLI_URL: "https://www.mxr612.io",
      POST_CLI_TOKEN: "secret-api-token",
    };

    // Creating an empty draft without title/body succeeds and has empty publicPath
    const emptyDraft = await execCli(["create", "--json"], {
      cwd: dir,
      env,
      fetchImpl: mock.fetchImpl,
    });
    expect(emptyDraft.code).toBe(0);
    const emptyJson = JSON.parse(emptyDraft.out);
    expect(emptyJson.post.status).toBe("draft");
    expect(emptyJson.post.publicPath).toBe("");

    // Stage changes onto published samplePost via `draft save`
    const staged1 = await execCli(
      [
        "draft",
        "save",
        samplePost.id,
        "--title",
        "First Post (V2 Draft)",
        "--json",
      ],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(staged1.code).toBe(0);
    const staged1Json = JSON.parse(staged1.out);
    expect(staged1Json.staged).toBe(true);
    expect(staged1Json.post.title).toBe("First Post");
    expect(staged1Json.post.hasDraft).toBe(true);
    expect(staged1Json.post.draft.title).toBe("First Post (V2 Draft)");

    // Incremental `update --draft` preserves previous staged title while updating tags & body
    const staged2 = await execCli(
      [
        "update",
        samplePost.id,
        "--draft",
        "--add-tag",
        "v2",
        "--body",
        "See ![d](./diagram.png)",
        "--upload-images",
        "--json",
      ],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(staged2.code).toBe(0);
    const staged2Json = JSON.parse(staged2.out);
    expect(staged2Json.post.draft.title).toBe("First Post (V2 Draft)");
    expect(staged2Json.post.draft.tags).toEqual(["systems", "notes", "v2"]);
    expect(staged2Json.post.draft.body).toBe("See ![d](/uploads/img-1.png)");

    // Reject incompatible `--status` when `--draft` is given
    const badUpdateDraft = await execCli(
      ["update", samplePost.id, "--draft", "--status", "published", "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(badUpdateDraft.code).toBe(2);

    // Reject staging onto archived post
    const archivedDraft = await execCli(
      ["draft", "save", "68c2e1f4a0b1c2d3e4f50003", "--title", "No", "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(archivedDraft.code).toBe(2);

    // `draft show` (--json and --body) & `get --draft`
    const draftShow = await execCli(
      ["draft", "show", samplePost.id, "--json"],
      {
        cwd: dir,
        env,
        fetchImpl: mock.fetchImpl,
      },
    );
    expect(draftShow.code).toBe(0);
    expect(JSON.parse(draftShow.out)).toMatchObject({
      ok: true,
      hasDraft: true,
      post: { title: "First Post (V2 Draft)" },
    });

    const draftShowBody = await execCli(
      ["draft", "show", samplePost.id, "--body"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(draftShowBody.code).toBe(0);
    expect(draftShowBody.out).toBe("See ![d](/uploads/img-1.png)\n");

    const getWithDraft = await execCli(
      ["get", samplePost.id, "--draft", "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(getWithDraft.code).toBe(0);
    expect(JSON.parse(getWithDraft.out)).toMatchObject({
      ok: true,
      showingDraft: true,
      post: { title: "First Post (V2 Draft)" },
    });

    // Multi-status `--status` & `--has-draft` filtering
    const listFiltered = await execCli(
      ["list", "--status", "draft,published", "--has-draft", "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(listFiltered.code).toBe(0);
    const listJson = JSON.parse(listFiltered.out);
    expect(listJson.total).toBe(1);
    expect(listJson.posts[0].id).toBe(samplePost.id);
    expect(listJson.posts[0].hasDraft).toBe(true);

    // Pull `--draft`, edit locally, and push `--draft` keeping staged edits on writeback
    const pullDir = path.join(dir, "pulled");
    const pulled = await execCli(
      ["pull", samplePost.id, "--draft", "--dir", pullDir, "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(pulled.code).toBe(0);
    const pulledFile = JSON.parse(pulled.out).written[0].file;
    const pulledText = await readFile(pulledFile, "utf8");
    expect(pulledText).toContain("First Post (V2 Draft)");

    await writeFile(
      pulledFile,
      pulledText.replace("First Post (V2 Draft)", "First Post (Pushed Staged)"),
      "utf8",
    );
    const pushedDraft = await execCli(
      ["push", pulledFile, "--draft", "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(pushedDraft.code).toBe(0);
    const pushedDraftJson = JSON.parse(pushedDraft.out);
    expect(pushedDraftJson.results[0].action).toBe("stage-draft");
    expect(pushedDraftJson.results[0].post.title).toBe("First Post");
    expect(pushedDraftJson.results[0].post.draft.title).toBe(
      "First Post (Pushed Staged)",
    );
    // Writeback retains staged edits rather than overwriting with live content
    expect(await readFile(pulledFile, "utf8")).toContain(
      "First Post (Pushed Staged)",
    );

    // `draft discard --dry-run` + real discard
    const discardDry = await execCli(
      ["draft", "discard", samplePost.id, "--dry-run", "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(discardDry.code).toBe(0);
    expect(JSON.parse(discardDry.out).hadDraft).toBe(true);

    const discarded = await execCli(
      ["draft", "discard", samplePost.id, "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(discarded.code).toBe(0);
    expect(JSON.parse(discarded.out).post.hasDraft).toBe(false);

    // Stage again then promote via `draft publish`
    await execCli(
      [
        "draft",
        "save",
        samplePost.id,
        "--title",
        "First Post Promoted",
        "--json",
      ],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    const promoted = await execCli(
      ["draft", "publish", samplePost.id, "--add-tag", "final", "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(promoted.code).toBe(0);
    const promotedJson = JSON.parse(promoted.out);
    expect(promotedJson.appliedStagedDraft).toBe(true);
    expect(promotedJson.post.title).toBe("First Post Promoted");
    expect(promotedJson.post.tags).toEqual(["systems", "notes", "final"]);
    expect(promotedJson.post.hasDraft).toBe(false);

    // Stage again then `unpublish` keeps the staged draft's edits when reverting to draft
    await execCli(
      [
        "draft",
        "save",
        samplePost.id,
        "--title",
        "Reverted Draft Title",
        "--json",
      ],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    const unpublished = await execCli(["unpublish", samplePost.id, "--json"], {
      cwd: dir,
      env,
      fetchImpl: mock.fetchImpl,
    });
    expect(unpublished.code).toBe(0);
    const unpublishedJson = JSON.parse(unpublished.out);
    expect(unpublishedJson.appliedStagedDraft).toBe(true);
    expect(unpublishedJson.post.status).toBe("draft");
    expect(unpublishedJson.post.title).toBe("Reverted Draft Title");
    expect(unpublishedJson.post.publishedAt).toBeNull();

    // `publish` on a draft post publishes it
    const publishedDraft = await execCli(
      ["publish", "68c2e1f4a0b1c2d3e4f50002", "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(publishedDraft.code).toBe(0);
    const publishedDraftJson = JSON.parse(publishedDraft.out);
    expect(publishedDraftJson.post.status).toBe("published");
    expect(publishedDraftJson.post.publicPath).toContain("/blog/");

    // `hide` transitions a published/draft post to `hidden`, preserves direct publicPath, and supports staged drafts
    const hideDry = await execCli(
      ["hide", "68c2e1f4a0b1c2d3e4f50002", "--dry-run", "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(hideDry.code).toBe(0);
    expect(JSON.parse(hideDry.out)).toMatchObject({
      ok: true,
      dryRun: true,
      action: "hide",
      payload: { status: "hidden" },
    });

    const hiddenPost = await execCli(
      ["hide", "68c2e1f4a0b1c2d3e4f50002", "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(hiddenPost.code).toBe(0);
    const hiddenJson = JSON.parse(hiddenPost.out);
    expect(hiddenJson.post.status).toBe("hidden");
    expect(hiddenJson.post.publicPath).toContain("/blog/");

    const listedHidden = await execCli(
      ["list", "--status", "hidden", "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(listedHidden.code).toBe(0);
    expect(JSON.parse(listedHidden.out).posts).toHaveLength(1);

    const hiddenDraft = await execCli(
      [
        "draft",
        "save",
        "68c2e1f4a0b1c2d3e4f50002",
        "--title",
        "Hidden V2 Draft",
        "--json",
      ],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(hiddenDraft.code).toBe(0);
    expect(JSON.parse(hiddenDraft.out)).toMatchObject({
      ok: true,
      staged: true,
      post: { status: "hidden", hasDraft: true },
    });

    // CLI continues to list, read, and restore archived (soft-deleted) posts
    const listedArchived = await execCli(
      ["list", "--status", "archived", "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(listedArchived.code).toBe(0);
    expect(JSON.parse(listedArchived.out).posts[0]).toMatchObject({
      id: "68c2e1f4a0b1c2d3e4f50003",
      status: "archived",
      publicPath: "",
    });
    const archivedGet = await execCli(
      ["get", "68c2e1f4a0b1c2d3e4f50003", "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(archivedGet.code).toBe(0);
    expect(JSON.parse(archivedGet.out).post.status).toBe("archived");
    const restoredArchived = await execCli(
      ["unpublish", "68c2e1f4a0b1c2d3e4f50003", "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(restoredArchived.code).toBe(0);
    expect(JSON.parse(restoredArchived.out).post.status).toBe("draft");

    // Comments multi-status & `all`
    let lastCommentStatusParam: string | null = null;
    const commentsFetch: typeof globalThis.fetch = async (input) => {
      const u = new URL(String(input));
      lastCommentStatusParam = u.searchParams.get("status");
      return new Response(
        JSON.stringify({
          items: [],
          mode: "all",
          page: 1,
          pageSize: 20,
          total: 0,
          totalPages: 1,
          labels: [null],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const cAll = await execCli(
      ["comments", "list", "--status", "all", "--json"],
      { cwd: dir, env, fetchImpl: commentsFetch },
    );
    expect(cAll.code).toBe(0);
    expect(lastCommentStatusParam).toBe("all");

    const cMulti = await execCli(
      ["comments", "list", "--status", "pending, approved", "--json"],
      { cwd: dir, env, fetchImpl: commentsFetch },
    );
    expect(cMulti.code).toBe(0);
    expect(lastCommentStatusParam).toBe("pending,approved");

    const cBad = await execCli(
      ["comments", "list", "--status", "pending,bogus", "--json"],
      { cwd: dir, env, fetchImpl: commentsFetch },
    );
    expect(cBad.code).toBe(2);
  });

  it("supports --version, server version headers in whoami, cli check, and atomic upgrade", async () => {
    const dir = await makeTempDir();
    const homeDir = path.join(dir, "home");
    const installRoot = path.join(
      homeDir,
      ".local",
      "share",
      MANAGED_INSTALL_DIR_NAME,
    );
    const binDir = path.join(homeDir, ".local", "bin");
    const skillParent = path.join(homeDir, ".agents", "skills");
    await mkdir(skillParent, { recursive: true });
    const cfgPath = path.join(dir, "config.json");
    const env = {
      POST_CLI_URL: "https://www.mxr612.io",
      POST_CLI_TOKEN: "secret-api-token",
      POST_CLI_CONFIG: cfgPath,
      PATH: binDir,
    };

    // 1. --version / -v / version --json
    const verPlain = await execCli(["-v"], { cwd: dir, homeDir, env });
    expect(verPlain.code).toBe(0);
    expect(verPlain.out).toContain(`${CLI_NAME} ${CLI_VERSION_META.version}`);
    expect(verPlain.out).toContain("repo");

    const verJson = await execCli(["version", "--json"], {
      cwd: dir,
      homeDir,
      env,
    });
    expect(verJson.code).toBe(0);
    expect(JSON.parse(verJson.out)).toMatchObject({
      ok: true,
      version: CLI_VERSION_META.version,
      protocolVersion: CLI_VERSION_META.protocolVersion,
      installMode: "repo",
    });

    // 2. whoami --json surfaces X-Mxr612 server version headers
    const sameMock = createMockAdminApi();
    const whoamiSame = await execCli(["whoami", "--json"], {
      cwd: dir,
      homeDir,
      env,
      fetchImpl: sameMock.fetchImpl,
    });
    expect(whoamiSame.code).toBe(0);
    expect(JSON.parse(whoamiSame.out)).toMatchObject({
      ok: true,
      cliVersion: CLI_VERSION_META.version,
      compatible: true,
      updateAvailable: false,
      serverVersion: {
        cliVersion: CLI_VERSION_META.version,
        minCliVersion: CLI_VERSION_META.minCliVersion,
        protocolVersion: CLI_VERSION_META.protocolVersion,
      },
    });

    // 3. cli check --offline and online (matching, unsupported 404, update-available, incompatible)
    const checkOffline = await execCli(
      ["cli", "check", "--offline", "--bin-dir", binDir, "--json"],
      { cwd: dir, homeDir, env },
    );
    expect(checkOffline.code).toBe(0);
    expect(JSON.parse(checkOffline.out)).toMatchObject({
      ok: true,
      offline: true,
      remoteSupported: false,
      compatible: true,
      recommendedAction: "install-skill",
    });

    // Install skill + cli symlink first so local matches bundled cleanly
    await execCli(["skill", "install", "--dir", skillParent, "--json"], {
      cwd: dir,
      homeDir,
      env,
    });
    await execCli(["cli", "install", "--bin-dir", binDir, "--json"], {
      cwd: dir,
      homeDir,
      env,
    });

    const checkMatched = await execCli(
      ["cli", "check", "--bin-dir", binDir, "--json"],
      { cwd: dir, homeDir, env, fetchImpl: sameMock.fetchImpl },
    );
    expect(checkMatched.code).toBe(0);
    expect(JSON.parse(checkMatched.out)).toMatchObject({
      ok: true,
      remoteSupported: true,
      compatible: true,
      updateAvailable: false,
      skillUpToDate: true,
      recommendedAction: "none",
    });

    const oldServerMock = createMockAdminApi({ manifestStatus: 404 });
    const check404 = await execCli(
      ["cli", "check", "--bin-dir", binDir, "--json"],
      { cwd: dir, homeDir, env, fetchImpl: oldServerMock.fetchImpl },
    );
    expect(check404.code).toBe(0);
    expect(JSON.parse(check404.out)).toMatchObject({
      ok: true,
      remoteSupported: false,
      remoteVersion: null,
      compatible: true,
      recommendedAction: "none",
    });

    const incompatibleMock = createMockAdminApi({
      serverCliVersion: "9.0.0",
      minCliVersion: "8.0.0",
    });
    const checkIncompat = await execCli(
      ["cli", "check", "--bin-dir", binDir, "--json"],
      { cwd: dir, homeDir, env, fetchImpl: incompatibleMock.fetchImpl },
    );
    expect(checkIncompat.code).toBe(0);
    expect(JSON.parse(checkIncompat.out)).toMatchObject({
      compatible: false,
      updateAvailable: true,
      recommendedAction: "git-pull",
    });

    // 4. upgrade inside repo checkout warns in --dry-run and blocks without --force/--install-dir
    const dryRepoUpgrade = await execCli(["upgrade", "--dry-run", "--json"], {
      cwd: dir,
      homeDir,
      env,
      fetchImpl: incompatibleMock.fetchImpl,
    });
    expect(dryRepoUpgrade.code).toBe(0);
    expect(JSON.parse(dryRepoUpgrade.out).blockedByRepoCheckout).toBe(true);

    const blockedRepoUpgrade = await execCli(["upgrade", "--json"], {
      cwd: dir,
      homeDir,
      env,
      fetchImpl: incompatibleMock.fetchImpl,
    });
    expect(blockedRepoUpgrade.code).toBe(2);
    expect(JSON.parse(blockedRepoUpgrade.err)).toMatchObject({
      error: { code: "CONFLICT" },
    });

    // 5. Real upgrade with explicit --install-dir and --bin-dir from remote 9.0.0 bundle
    const realBundle = await getLocalCliBundle();
    const remoteFiles = realBundle.files.map((item) => {
      if (item.path === "core/version.json") {
        const content = Buffer.from(
          JSON.stringify(
            {
              version: "9.0.0",
              protocolVersion: 3,
              minCliVersion: "1.0.0",
              capabilities: [...CLI_VERSION_META.capabilities, "future.cap"],
            },
            null,
            2,
          ),
          "utf8",
        );
        return { path: item.path, content };
      }
      if (item.path === "skill/SKILL.md") {
        return {
          path: item.path,
          content: Buffer.from(
            `---\nname: ${SKILL_NAME}\n---\n# ${CLI_NAME} 9.0.0\n`,
            "utf8",
          ),
        };
      }
      return {
        path: item.path,
        content: Buffer.from(item.contentBase64, "base64"),
      };
    });
    const upgradeBundle9 = buildCliBundleFromFiles(remoteFiles, {
      version: "9.0.0",
      protocolVersion: 3,
      minCliVersion: "1.0.0",
      capabilities: [...CLI_VERSION_META.capabilities, "future.cap"],
    }).bundle;
    const upgradeMock = createMockAdminApi({
      serverCliVersion: "9.0.0",
      minCliVersion: "1.0.0",
      protocolVersion: 3,
      remoteBundle: upgradeBundle9,
    });

    const dryManagedUpgrade = await execCli(
      [
        "upgrade",
        "--install-dir",
        installRoot,
        "--bin-dir",
        binDir,
        "--dry-run",
        "--json",
      ],
      { cwd: dir, homeDir, env, fetchImpl: upgradeMock.fetchImpl },
    );
    expect(dryManagedUpgrade.code).toBe(0);
    expect(JSON.parse(dryManagedUpgrade.out)).toMatchObject({
      ok: true,
      dryRun: true,
      remoteVersion: "9.0.0",
      alreadyUpToDate: false,
    });

    const upgraded = await execCli(
      ["upgrade", "--install-dir", installRoot, "--bin-dir", binDir, "--json"],
      { cwd: dir, homeDir, env, fetchImpl: upgradeMock.fetchImpl },
    );
    expect(upgraded.code).toBe(0);
    const upgradedJson = JSON.parse(upgraded.out);
    expect(upgradedJson).toMatchObject({
      ok: true,
      upgraded: true,
      version: "9.0.0",
      protocolVersion: 3,
      installRoot,
    });
    const currentLink = path.join(installRoot, "current");
    expect(await readlink(path.join(binDir, CLI_NAME))).toBe(
      path.join(currentLink, "bin", `${CLI_NAME}.mjs`),
    );

    // Inspect from the upgraded managed `current` dir directly
    const managedVer = await execCli(["--version", "--json"], {
      cwd: dir,
      homeDir,
      env,
      assetsRoot: currentLink,
    });
    expect(managedVer.code).toBe(0);
    expect(JSON.parse(managedVer.out)).toMatchObject({
      version: "9.0.0",
      installMode: "managed",
    });

    const checkAfterUpgrade = await execCli(
      [
        "cli",
        "check",
        "--install-dir",
        installRoot,
        "--bin-dir",
        binDir,
        "--json",
      ],
      {
        cwd: dir,
        homeDir,
        env,
        assetsRoot: currentLink,
        fetchImpl: upgradeMock.fetchImpl,
      },
    );
    expect(checkAfterUpgrade.code).toBe(0);
    expect(JSON.parse(checkAfterUpgrade.out)).toMatchObject({
      localVersion: "9.0.0",
      remoteVersion: "9.0.0",
      updateAvailable: false,
      skillUpToDate: true,
      recommendedAction: "none",
    });

    const noopUpgrade = await execCli(
      [
        "cli",
        "upgrade",
        "--install-dir",
        installRoot,
        "--bin-dir",
        binDir,
        "--json",
      ],
      {
        cwd: dir,
        homeDir,
        env,
        assetsRoot: currentLink,
        fetchImpl: upgradeMock.fetchImpl,
      },
    );
    expect(noopUpgrade.code).toBe(0);
    expect(JSON.parse(noopUpgrade.out)).toMatchObject({
      ok: true,
      upgraded: false,
      alreadyUpToDate: true,
      version: "9.0.0",
    });

    // Tampered skill triggers light skill-only sync when binary already matches
    await writeFile(
      path.join(skillParent, SKILL_NAME, "SKILL.md"),
      "stale",
      "utf8",
    );
    const skillSyncUpgrade = await execCli(
      [
        "cli",
        "upgrade",
        "--install-dir",
        installRoot,
        "--bin-dir",
        binDir,
        "--json",
      ],
      {
        cwd: dir,
        homeDir,
        env,
        assetsRoot: currentLink,
        fetchImpl: upgradeMock.fetchImpl,
      },
    );
    expect(skillSyncUpgrade.code).toBe(0);
    expect(JSON.parse(skillSyncUpgrade.out)).toMatchObject({
      ok: true,
      upgraded: false,
      alreadyUpToDate: true,
      skillSynced: true,
    });

    // 6. Downgrade protection when pointing an upgraded CLI (v9.0.0) at an older site (realBundle)
    const olderSiteMock = createMockAdminApi({
      remoteBundle: realBundle,
    });

    const olderCheck = await execCli(
      [
        "cli",
        "check",
        "--install-dir",
        installRoot,
        "--bin-dir",
        binDir,
        "--json",
      ],
      {
        cwd: dir,
        homeDir,
        env,
        assetsRoot: currentLink,
        fetchImpl: olderSiteMock.fetchImpl,
      },
    );
    expect(olderCheck.code).toBe(0);
    expect(JSON.parse(olderCheck.out)).toMatchObject({
      localVersion: "9.0.0",
      remoteVersion: CLI_VERSION_META.version,
      compatible: true,
      localAhead: true,
      updateAvailable: false,
    });

    const dryDowngrade = await execCli(
      [
        "upgrade",
        "--install-dir",
        installRoot,
        "--bin-dir",
        binDir,
        "--dry-run",
        "--json",
      ],
      {
        cwd: dir,
        homeDir,
        env,
        assetsRoot: currentLink,
        fetchImpl: olderSiteMock.fetchImpl,
      },
    );
    expect(dryDowngrade.code).toBe(0);
    expect(JSON.parse(dryDowngrade.out)).toMatchObject({
      ok: true,
      dryRun: true,
      blockedByDowngrade: true,
      currentVersion: "9.0.0",
      remoteVersion: CLI_VERSION_META.version,
    });

    const blockedDowngrade = await execCli(
      ["upgrade", "--install-dir", installRoot, "--bin-dir", binDir, "--json"],
      {
        cwd: dir,
        homeDir,
        env,
        assetsRoot: currentLink,
        fetchImpl: olderSiteMock.fetchImpl,
      },
    );
    expect(blockedDowngrade.code).toBe(2);
    expect(JSON.parse(blockedDowngrade.err)).toMatchObject({
      error: { code: "CONFLICT" },
    });

    const forcedDowngrade = await execCli(
      [
        "upgrade",
        "--install-dir",
        installRoot,
        "--bin-dir",
        binDir,
        "--force",
        "--json",
      ],
      {
        cwd: dir,
        homeDir,
        env,
        assetsRoot: currentLink,
        fetchImpl: olderSiteMock.fetchImpl,
      },
    );
    expect(forcedDowngrade.code).toBe(0);
    expect(JSON.parse(forcedDowngrade.out)).toMatchObject({
      ok: true,
      upgraded: true,
      previousVersion: "9.0.0",
      version: CLI_VERSION_META.version,
    });
  });

  it("manages scheduled S3 backups via backup subcommands", async () => {
    const dir = await makeTempDir();
    const cfg = path.join(dir, "config.json");
    const collections = {
      posts: [{ id: "68c2e1f4a0b1c2d3e4f50001", title: "Hello" }],
      comments: [],
      friendLinks: [],
      taxonomyTerms: [],
      commentSpamRules: [],
    };
    const checksum = computeCollectionsChecksum(collections);
    const snapshot = {
      version: 1,
      app: "www.mxr612.io",
      createdAt: "2026-12-06T03:00:00.000Z",
      trigger: "scheduled" as const,
      checksum,
      counts: {
        posts: 1,
        comments: 0,
        friendLinks: 0,
        taxonomyTerms: 0,
        commentSpamRules: 0,
      },
      collections,
    };
    const validArchive = encodeBackupArchive(snapshot);
    const archiveName = "mxr612-backup-2026-12-06T03-00-00-000Z.json.gz";
    const olderName = "mxr612-backup-2026-12-05T03-00-00-000Z.json.gz";

    const store = new Map<string, Buffer>([
      [archiveName, validArchive],
      [olderName, Buffer.from("corrupted-gzip")],
    ]);

    const fetchImpl: typeof globalThis.fetch = async (input, init = {}) => {
      const url = new URL(String(input));
      const method = (init.method ?? "GET").toUpperCase();
      const headers = (init.headers ?? {}) as Record<string, string>;
      if (headers.Authorization !== "Bearer secret-api-token") {
        return new Response(JSON.stringify({ statusMessage: "Unauthorized" }), {
          status: 401,
        });
      }

      if (url.pathname === "/api/admin/backups" && method === "GET") {
        const items = [...store.entries()]
          .sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0))
          .map(([name, buf]) => ({
            name,
            key: `backups/${name}`,
            size: buf.length,
            lastModified: "2026-12-06T03:00:00.000Z",
            etag: "etag",
          }));
        return new Response(
          JSON.stringify({
            configured: true,
            enabled: true,
            bucket: "media-bucket",
            prefix: "backups",
            cron: "0 3 * * *",
            retentionCount: 30,
            scheduler: {
              active: true,
              reason: "active",
              inFlight: null,
              nextRunAt: "2026-12-07T03:00:00.000Z",
              configError: null,
              lastRunAt: "2026-12-06T03:00:00.000Z",
              lastRunTrigger: "scheduled",
              lastRunStatus: "success",
              lastRunName: archiveName,
              lastRunError: null,
            },
            items,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.pathname === "/api/admin/backups" && method === "POST") {
        const manualName = "mxr612-backup-2026-12-06T04-00-00-000Z.json.gz";
        store.set(manualName, validArchive);
        return new Response(
          JSON.stringify({
            ok: true,
            backup: {
              name: manualName,
              key: `backups/${manualName}`,
              bucket: "media-bucket",
              size: validArchive.length,
              createdAt: "2026-12-06T04:00:00.000Z",
              trigger: "manual",
              checksum,
              counts: snapshot.counts,
              pruned: [],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      const itemMatch = /^\/api\/admin\/backups\/([^/]+)$/.exec(url.pathname);
      if (itemMatch) {
        const name = decodeURIComponent(itemMatch[1] ?? "");
        if (method === "GET") {
          const buf = store.get(name);
          if (!buf) return new Response("not found", { status: 404 });
          return new Response(new Uint8Array(buf), {
            status: 200,
            headers: { "content-type": "application/gzip" },
          });
        }
        if (method === "DELETE") {
          if (!store.delete(name)) {
            return new Response("not found", { status: 404 });
          }
          return new Response(
            JSON.stringify({ ok: true, name, key: `backups/${name}` }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
      }

      const restoreMatch = /^\/api\/admin\/backups\/([^/]+)\/restore$/.exec(
        url.pathname,
      );
      if (restoreMatch && method === "POST") {
        const name = decodeURIComponent(restoreMatch[1] ?? "");
        const body = JSON.parse(String(init.body ?? "{}")) as {
          dryRun?: boolean;
          confirm?: boolean;
        };
        if (!store.has(name)) {
          return new Response("not found", { status: 404 });
        }
        return new Response(
          JSON.stringify({
            ok: true,
            dryRun: Boolean(body.dryRun),
            name,
            key: `backups/${name}`,
            createdAt: snapshot.createdAt,
            checksum,
            counts: snapshot.counts,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      return new Response("not found", { status: 404 });
    };

    const env = {
      POST_CLI_URL: "https://www.mxr612.io",
      POST_CLI_TOKEN: "secret-api-token",
    };

    const statusRes = await execCli(
      ["backup", "status", "--config", cfg, "--json"],
      { cwd: dir, env, fetchImpl },
    );
    expect(statusRes.code).toBe(0);
    expect(JSON.parse(statusRes.out)).toMatchObject({
      ok: true,
      configured: true,
      latest: { name: archiveName },
    });

    const listRes = await execCli(
      ["backup", "list", "--limit", "1", "--config", cfg, "--json"],
      { cwd: dir, env, fetchImpl },
    );
    expect(listRes.code).toBe(0);
    const parsedList = JSON.parse(listRes.out);
    expect(parsedList.items).toHaveLength(1);
    expect(parsedList.total).toBe(2);

    const runDry = await execCli(
      ["backup", "run", "--dry-run", "--config", cfg, "--json"],
      { cwd: dir, env, fetchImpl },
    );
    expect(runDry.code).toBe(0);
    expect(JSON.parse(runDry.out)).toMatchObject({
      ok: true,
      dryRun: true,
      action: "backup-run",
    });

    const runRes = await execCli(["backup", "run", "--config", cfg, "--json"], {
      cwd: dir,
      env,
      fetchImpl,
    });
    expect(runRes.code).toBe(0);
    expect(JSON.parse(runRes.out)).toMatchObject({
      ok: true,
      backup: { name: "mxr612-backup-2026-12-06T04-00-00-000Z.json.gz" },
    });

    // Download --latest verifies checksum and saves file with mode 0600
    const dlDir = path.join(dir, "dl");
    const dlRes = await execCli(
      [
        "backup",
        "download",
        "--latest",
        "--dir",
        dlDir,
        "--config",
        cfg,
        "--json",
      ],
      { cwd: dir, env, fetchImpl },
    );
    expect(dlRes.code).toBe(0);
    const dlParsed = JSON.parse(dlRes.out);
    expect(dlParsed.checksum).toBe(checksum);
    expect(dlParsed.counts.posts).toBe(1);
    const savedStat = await lstat(dlParsed.path);
    expect(savedStat.mode & 0o777).toBe(0o600);

    // Refuses overwrite without --force, succeeds with --force
    const conflictDl = await execCli(
      [
        "backup",
        "download",
        dlParsed.name,
        "--dir",
        dlDir,
        "--config",
        cfg,
        "--json",
      ],
      { cwd: dir, env, fetchImpl },
    );
    expect(conflictDl.code).toBe(2);

    const forceDl = await execCli(
      [
        "backup",
        "download",
        dlParsed.name,
        "--dir",
        dlDir,
        "--force",
        "--config",
        cfg,
        "--json",
      ],
      { cwd: dir, env, fetchImpl },
    );
    expect(forceDl.code).toBe(0);

    // Corrupted download fails verification
    const corruptDl = await execCli(
      [
        "backup",
        "download",
        olderName,
        "--dir",
        dlDir,
        "--config",
        cfg,
        "--json",
      ],
      { cwd: dir, env, fetchImpl },
    );
    expect(corruptDl.code).toBe(1);

    // Restore requires --confirm or --dry-run
    const restoreRefused = await execCli(
      ["backup", "restore", archiveName, "--config", cfg, "--json"],
      { cwd: dir, env, fetchImpl },
    );
    expect(restoreRefused.code).toBe(2);

    const restoreDry = await execCli(
      [
        "backup",
        "restore",
        archiveName,
        "--dry-run",
        "--config",
        cfg,
        "--json",
      ],
      { cwd: dir, env, fetchImpl },
    );
    expect(restoreDry.code).toBe(0);
    expect(JSON.parse(restoreDry.out)).toMatchObject({
      ok: true,
      dryRun: true,
      checksum,
    });

    const restoreReal = await execCli(
      [
        "backup",
        "restore",
        archiveName,
        "--confirm",
        "--config",
        cfg,
        "--json",
      ],
      { cwd: dir, env, fetchImpl },
    );
    expect(restoreReal.code).toBe(0);
    expect(JSON.parse(restoreReal.out)).toMatchObject({
      ok: true,
      dryRun: false,
    });

    const delRes = await execCli(
      ["backup", "delete", olderName, "--config", cfg, "--json"],
      { cwd: dir, env, fetchImpl },
    );
    expect(delRes.code).toBe(0);
    expect(JSON.parse(delRes.out)).toMatchObject({
      ok: true,
      name: olderName,
    });

    // Human-readable text output & validation branches
    const statusText = await execCli(["backup", "status", "--config", cfg], {
      cwd: dir,
      env,
      fetchImpl,
    });
    expect(statusText.code).toBe(0);
    expect(statusText.out).toContain("Bucket:");

    const listText = await execCli(["backup", "list", "--config", cfg], {
      cwd: dir,
      env,
      fetchImpl,
    });
    expect(listText.code).toBe(0);
    expect(listText.out).toContain(archiveName);

    const runText = await execCli(["backup", "run", "--config", cfg], {
      cwd: dir,
      env,
      fetchImpl,
    });
    expect(runText.code).toBe(0);
    expect(runText.out).toContain("Created backup");

    const outPath = path.join(dir, "custom-out.json.gz");
    const dlText = await execCli(
      ["backup", "download", archiveName, "--out", outPath, "--config", cfg],
      { cwd: dir, env, fetchImpl },
    );
    expect(dlText.code).toBe(0);
    expect(dlText.out).toContain(outPath);

    const restoreText = await execCli(
      ["backup", "restore", archiveName, "--dry-run", "--config", cfg],
      { cwd: dir, env, fetchImpl },
    );
    expect(restoreText.code).toBe(0);
    expect(restoreText.out).toContain("[dry-run] Verified");

    const delText = await execCli(
      ["backup", "delete", archiveName, "--config", cfg],
      { cwd: dir, env, fetchImpl },
    );
    expect(delText.code).toBe(0);
    expect(delText.out).toContain(`Deleted backup ${archiveName}`);

    expect(
      (
        await execCli(["backup", "bogus", "--config", cfg], {
          cwd: dir,
          env,
          fetchImpl,
        })
      ).code,
    ).toBe(2);
    expect(
      (
        await execCli(["backup", "list", "--limit", "0", "--config", cfg], {
          cwd: dir,
          env,
          fetchImpl,
        })
      ).code,
    ).toBe(2);

    store.clear();
    expect(
      (
        await execCli(["backup", "download", "--latest", "--config", cfg], {
          cwd: dir,
          env,
          fetchImpl,
        })
      ).code,
    ).toBe(4);
  });

  it("manages multiple saved sites, aliases, per-site workspaces, --site/-s targeting, and multi-site guards", async () => {
    const dir = await makeTempDir();
    const cfg = path.join(dir, "config.json");
    const bridgeFile = path.join(dir, "studio-bridge.json");

    const siteAUrl = "https://site-a.example.com";
    const siteBUrl = "https://site-b.example.com";
    const siteAToken = "tok-site-a";
    const siteBToken = "tok-site-b";

    const mockA = createMockAdminApi({
      apiToken: siteAToken,
      initialPosts: [
        {
          ...samplePost,
          id: "68c2e1f4a0b1c2d3e4f50101",
          slug: "shared-slug",
          title: "Site A Article",
        },
      ],
    });
    const mockB = createMockAdminApi({
      apiToken: siteBToken,
      initialPosts: [
        {
          ...samplePost,
          id: "68c2e1f4a0b1c2d3e4f50202",
          slug: "shared-slug",
          title: "Site B Article",
        },
      ],
    });

    let activeDraftSite = siteAUrl;
    let bridgeAlive = true;
    let studioFocused = 0;

    const multiFetch: typeof globalThis.fetch = async (input, init = {}) => {
      const u = new URL(String(input));
      if (u.origin === siteAUrl) return mockA.fetchImpl(input, init);
      if (u.origin === siteBUrl) return mockB.fetchImpl(input, init);
      if (u.origin === "https://offline.example.com") {
        throw new Error("ECONNREFUSED");
      }
      if (u.hostname === "127.0.0.1" && u.port === "46666") {
        if (!bridgeAlive) throw new Error("ECONNREFUSED");
        if (u.pathname === "/state") {
          return new Response(
            JSON.stringify({
              ok: true,
              sites: [
                { url: siteAUrl, alias: "prod" },
                { url: siteBUrl, alias: "staging" },
              ],
              activeDraft: {
                title: "Draft",
                status: "draft",
                siteUrl: activeDraftSite,
              },
            }),
            { status: 200 },
          );
        }
        if (u.pathname === "/draft/patch") {
          const body = JSON.parse(String(init.body ?? "{}"));
          return new Response(JSON.stringify({ ok: true, activeDraft: body }), {
            status: 200,
          });
        }
        if (u.pathname === "/refresh") {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (u.pathname === "/focus") {
          studioFocused += 1;
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
      }
      return new Response("not found", { status: 404 });
    };

    // 1. Login site A as prod (sole site -> auto-targets), then add site B as staging (equal peer)
    const loginA = await execCli(
      [
        "login",
        "--url",
        siteAUrl,
        "--alias",
        "prod",
        "--token",
        siteAToken,
        "--config",
        cfg,
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    expect(loginA.code).toBe(0);
    expect(JSON.parse(loginA.out)).toMatchObject({
      ok: true,
      baseUrl: siteAUrl,
      alias: "prod",
    });

    // Duplicate alias fails before calling network login
    const dupAlias = await execCli(
      [
        "login",
        "--url",
        siteBUrl,
        "--alias",
        "PROD",
        "--token",
        siteBToken,
        "--config",
        cfg,
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    expect(dupAlias.code).toBe(2);
    expect(JSON.parse(dupAlias.err).error.code).toBe("CONFLICT");

    const loginB = await execCli(
      [
        "login",
        "--url",
        siteBUrl,
        "--alias",
        "staging",
        "--token",
        siteBToken,
        "--config",
        cfg,
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    expect(loginB.code).toBe(0);
    expect(JSON.parse(loginB.out)).toMatchObject({
      ok: true,
      baseUrl: siteBUrl,
      alias: "staging",
    });

    // Omitting --site when 2+ sites are configured must fail cleanly instead of guessing a default site
    const omittedList = await execCli(["list", "--config", cfg, "--json"], {
      cwd: dir,
      env: {},
      fetchImpl: multiFetch,
    });
    expect(omittedList.code).toBe(2);
    expect(JSON.parse(omittedList.err).error).toMatchObject({
      code: "USAGE_ERROR",
      message: expect.stringContaining("Multiple sites are configured"),
    });

    const omittedWhoami = await execCli(["whoami", "--config", cfg, "--json"], {
      cwd: dir,
      env: {},
      fetchImpl: multiFetch,
    });
    expect(omittedWhoami.code).toBe(2);
    expect(JSON.parse(omittedWhoami.err).error.code).toBe("USAGE_ERROR");

    // 2. sites list succeeds without --site even when 2+ sites exist
    const listRes = await execCli(
      ["sites", "list", "--config", cfg, "--json"],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    expect(listRes.code).toBe(0);
    const listJson = JSON.parse(listRes.out);
    expect("defaultUrl" in listJson).toBe(false);
    expect(listJson.sites).toHaveLength(2);
    expect(listJson.sites[0]).toMatchObject({
      url: siteAUrl,
      alias: "prod",
    });
    expect("isDefault" in listJson.sites[0]).toBe(false);
    expect(listJson.sites[1]).toMatchObject({
      url: siteBUrl,
      alias: "staging",
    });

    // Add an unreachable third site and verify `sites list --verify` reports per-site status
    await execCli(
      [
        "sites",
        "add",
        "https://offline.example.com",
        "--alias",
        "offline",
        "--no-verify",
        "--token",
        "tok-off",
        "--config",
        cfg,
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    const verifyRes = await execCli(
      ["sites", "list", "--verify", "--config", cfg, "--json"],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    expect(verifyRes.code).toBe(0);
    const verifyJson = JSON.parse(verifyRes.out);
    expect(
      verifyJson.sites.find((s: { alias: string }) => s.alias === "prod"),
    ).toMatchObject({
      reachable: true,
      authenticated: true,
      postCount: 1,
    });
    expect(
      verifyJson.sites.find((s: { alias: string }) => s.alias === "offline"),
    ).toMatchObject({
      reachable: false,
      authenticated: false,
      postCount: null,
    });

    // Remove the unreachable test site
    const rmOffline = await execCli(
      ["sites", "remove", "offline", "--config", cfg, "--json"],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    expect(rmOffline.code).toBe(0);
    expect(JSON.parse(rmOffline.out).removedUrl).toBe(
      "https://offline.example.com",
    );

    // 3. Target site B via --site, -s, and POST_CLI_SITE
    const listB = await execCli(
      ["list", "--site", "staging", "--config", cfg, "--json"],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    expect(listB.code).toBe(0);
    expect(JSON.parse(listB.out).posts[0].title).toBe("Site B Article");

    const whoamiShort = await execCli(
      ["whoami", "-s", "staging", "--config", cfg, "--json"],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    expect(whoamiShort.code).toBe(0);
    expect(JSON.parse(whoamiShort.out)).toMatchObject({
      baseUrl: siteBUrl,
      siteAlias: "staging",
      savedSiteCount: 2,
    });

    const currentEnv = await execCli(
      ["sites", "current", "--config", cfg, "--json"],
      { cwd: dir, env: { POST_CLI_SITE: "staging" }, fetchImpl: multiFetch },
    );
    expect(currentEnv.code).toBe(0);
    expect(JSON.parse(currentEnv.out)).toMatchObject({
      baseUrl: siteBUrl,
      alias: "staging",
    });
    expect("isDefault" in JSON.parse(currentEnv.out)).toBe(false);

    // 4. Multi-site pull isolates files with identical slugs into separate site folders
    const pullA = await execCli(
      ["pull", "--all", "--site", "prod", "--config", cfg, "--json"],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    const pullB = await execCli(
      ["pull", "--all", "--site", "staging", "--config", cfg, "--json"],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    expect(pullA.code).toBe(0);
    expect(pullB.code).toBe(0);
    const fileA = JSON.parse(pullA.out).written[0].file;
    const fileB = JSON.parse(pullB.out).written[0].file;
    expect(path.dirname(fileA)).not.toBe(path.dirname(fileB));
    expect(await readFile(fileA, "utf8")).toContain("Site A Article");
    expect(await readFile(fileB, "utf8")).toContain("Site B Article");

    // 5. sites alias & --clear (and `sites use` removed)
    const removedUse = await execCli(
      ["sites", "use", "staging", "--config", cfg, "--json"],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    expect(removedUse.code).toBe(2);

    const renameCn = await execCli(
      ["sites", "alias", "staging", "心尺官网", "--config", cfg, "--json"],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    expect(renameCn.code).toBe(0);
    expect(JSON.parse(renameCn.out)).toMatchObject({
      alias: "心尺官网",
      previousAlias: "staging",
    });

    const listByCn = await execCli(
      ["list", "--site", "心尺官网", "--config", cfg, "--json"],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    expect(listByCn.code).toBe(0);
    expect(JSON.parse(listByCn.out).posts[0].title).toBe("Site B Article");

    const renameB = await execCli(
      ["sites", "alias", "心尺官网", "dev", "--config", cfg, "--json"],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    expect(renameB.code).toBe(0);
    expect(JSON.parse(renameB.out)).toMatchObject({
      alias: "dev",
      previousAlias: "心尺官网",
    });

    const clearAlias = await execCli(
      ["sites", "alias", "dev", "--clear", "--config", cfg, "--json"],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    expect(clearAlias.code).toBe(0);
    expect(JSON.parse(clearAlias.out).alias).toBeNull();

    await execCli(
      ["sites", "alias", siteBUrl, "staging", "--config", cfg, "--json"],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );

    // 6. Studio bridge active-draft site guards and focus/open
    await writeFile(
      bridgeFile,
      JSON.stringify({ port: 46666, token: "bridge-tok" }),
      "utf8",
    );

    // activeDraft belongs to siteA; patching with --site staging must fail with CONFLICT (exit 2)
    const mismatchPatch = await execCli(
      [
        "studio",
        "patch",
        "--site",
        "staging",
        "--config",
        cfg,
        "--bridge-file",
        bridgeFile,
        "--title",
        "Wrong Site",
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    expect(mismatchPatch.code).toBe(2);
    expect(JSON.parse(mismatchPatch.err).error.code).toBe("CONFLICT");

    // Once activeDraft belongs to siteB, patching with --site staging succeeds
    activeDraftSite = siteBUrl;
    const matchPatch = await execCli(
      [
        "studio",
        "patch",
        "--site",
        "staging",
        "--config",
        cfg,
        "--bridge-file",
        bridgeFile,
        "--title",
        "Right Site",
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    expect(matchPatch.code).toBe(0);

    // `studio open` focuses live bridge without switching site
    const focusLive = await execCli(
      [
        "studio",
        "open",
        "--config",
        cfg,
        "--bridge-file",
        bridgeFile,
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    expect(focusLive.code).toBe(0);
    expect(JSON.parse(focusLive.out)).toEqual({
      ok: true,
      action: "focused",
      running: true,
    });
    expect(studioFocused).toBe(1);

    // Offline `studio open` launches Studio cleanly without writing defaultUrl to config.json
    bridgeAlive = false;
    const cfgBeforeOpen = await readFile(cfg, "utf8");
    const offlineOpen = await execCli(
      [
        "studio",
        "open",
        "--config",
        cfg,
        "--bridge-file",
        bridgeFile,
        "--json",
      ],
      {
        cwd: dir,
        env: {},
        fetchImpl: multiFetch,
        launchStudio: async () => ({
          target: `/Applications/${PRODUCT_NAME}.app`,
          mode: "app",
        }),
      },
    );
    expect(offlineOpen.code).toBe(0);
    expect(JSON.parse(offlineOpen.out)).toMatchObject({
      ok: true,
      action: "launched",
      running: false,
    });
    expect(await readFile(cfg, "utf8")).toBe(cfgBeforeOpen);

    // 7. Positional logout removes staging, leaving sole site prod which then auto-targets
    const logoutStaging = await execCli(
      ["logout", "staging", "--config", cfg, "--json"],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    expect(logoutStaging.code).toBe(0);
    expect(JSON.parse(logoutStaging.out)).toMatchObject({
      ok: true,
      baseUrl: siteBUrl,
      alias: "staging",
      clearedAll: false,
    });
    const soleWhoami = await execCli(["whoami", "--config", cfg, "--json"], {
      cwd: dir,
      env: {},
      fetchImpl: multiFetch,
    });
    expect(soleWhoami.code).toBe(0);
    expect(JSON.parse(soleWhoami.out).baseUrl).toBe(siteAUrl);

    // Re-add staging then test `logout --all` works directly with 2 sites
    await execCli(
      [
        "login",
        "--url",
        siteBUrl,
        "--alias",
        "staging",
        "--token",
        siteBToken,
        "--config",
        cfg,
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    const logoutAll = await execCli(
      ["logout", "--all", "--config", cfg, "--json"],
      { cwd: dir, env: {}, fetchImpl: multiFetch },
    );
    expect(logoutAll.code).toBe(0);
    expect(JSON.parse(logoutAll.out)).toMatchObject({
      ok: true,
      clearedAll: true,
      removedCount: 2,
    });
    expect(JSON.parse(await readFile(cfg, "utf8"))).toEqual({ sites: {} });
  });

  it("auto-detects manifest.features, guards disabled modules, and manages local overrides via sites features", async () => {
    const dir = await makeTempDir();
    const cfg = path.join(dir, "config.json");
    const linksOnlyUrl = "https://links.example.com";
    const blogNoCommentsUrl = "https://blog.example.com";

    const linksOnlyRequests: string[] = [];
    const customFetch: typeof globalThis.fetch = async (input) => {
      const url = new URL(String(input));
      if (url.origin === linksOnlyUrl) {
        linksOnlyRequests.push(url.pathname);
        if (url.pathname === "/api/admin/cli/manifest") {
          return new Response(
            JSON.stringify({
              version: CLI_VERSION_META.version,
              protocolVersion: 3,
              minCliVersion: "3.0.0",
              capabilities: ["cli.siteFeatures"],
              features: { posts: false, comments: false, links: true },
              bundleSha256: "a".repeat(64),
              skillSha256: "b".repeat(64),
              files: [],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.pathname === "/api/admin/links") {
          return new Response(
            JSON.stringify([
              {
                id: "link1",
                name: "Friend",
                url: "https://friend.dev",
                description: null,
                image: null,
                sort: 1,
                isActive: true,
              },
            ]),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({ statusMessage: "Feature disabled" }),
          { status: 404, headers: { "content-type": "application/json" } },
        );
      }

      if (url.origin === blogNoCommentsUrl) {
        if (url.pathname === "/api/admin/cli/manifest") {
          return new Response(
            JSON.stringify({
              version: CLI_VERSION_META.version,
              protocolVersion: 3,
              minCliVersion: "3.0.0",
              capabilities: ["posts.stagedDraft", "cli.siteFeatures"],
              features: { posts: true, comments: false, links: true },
              bundleSha256: "a".repeat(64),
              skillSha256: "b".repeat(64),
              files: [],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.pathname === "/api/admin/posts") {
          return new Response(JSON.stringify([samplePost]), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.pathname === "/api/admin/comments") {
          return new Response(
            JSON.stringify({
              items: [],
              mode: "all",
              page: 1,
              pageSize: 20,
              total: 0,
              totalPages: 1,
              labels: [],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
      }
      return new Response("Not found", { status: 404 });
    };

    // 1. Login to links-only site succeeds without calling /api/admin/posts
    const loginLinks = await execCli(
      [
        "login",
        "--url",
        linksOnlyUrl,
        "--alias",
        "links-site",
        "--token",
        "tok-links",
        "--config",
        cfg,
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: customFetch },
    );
    expect(loginLinks.code).toBe(0);
    expect(JSON.parse(loginLinks.out)).toMatchObject({
      ok: true,
      postCount: null,
      features: { posts: false, comments: false, links: true },
    });
    expect(linksOnlyRequests).not.toContain("/api/admin/posts");

    // whoami & links list work while posts list is cleanly blocked with exit code 4
    const whoamiLinks = await execCli(["whoami", "--config", cfg, "--json"], {
      cwd: dir,
      env: {},
      fetchImpl: customFetch,
    });
    expect(whoamiLinks.code).toBe(0);
    expect(JSON.parse(whoamiLinks.out)).toMatchObject({
      ok: true,
      postCount: null,
      features: { posts: false, comments: false, links: true },
    });

    const linksList = await execCli(
      ["links", "list", "--config", cfg, "--json"],
      { cwd: dir, env: {}, fetchImpl: customFetch },
    );
    expect(linksList.code).toBe(0);
    expect(JSON.parse(linksList.out).items).toHaveLength(1);

    const blockedPosts = await execCli(["list", "--config", cfg, "--json"], {
      cwd: dir,
      env: {},
      fetchImpl: customFetch,
    });
    expect(blockedPosts.code).toBe(4);
    expect(JSON.parse(blockedPosts.err)).toMatchObject({
      error: { code: "NOT_FOUND" },
    });

    // 2. Add second site where comments are disabled on server
    const loginBlog = await execCli(
      [
        "login",
        "--url",
        blogNoCommentsUrl,
        "--alias",
        "blog",
        "--token",
        "tok-blog",
        "--config",
        cfg,
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: customFetch },
    );
    expect(loginBlog.code).toBe(0);
    expect(JSON.parse(loginBlog.out)).toMatchObject({
      ok: true,
      postCount: 1,
      features: { posts: true, comments: false, links: true },
    });

    // Now that 2 sites are saved, pass --site blog explicitly
    const blockedComments = await execCli(
      ["comments", "list", "--site", "blog", "--config", cfg, "--json"],
      { cwd: dir, env: {}, fetchImpl: customFetch },
    );
    expect(blockedComments.code).toBe(4);

    // Inspect, dry-run, override locally (--enable comments), then --reset
    const inspectFeat = await execCli(
      ["sites", "features", "blog", "--config", cfg, "--json"],
      { cwd: dir, env: {}, fetchImpl: customFetch },
    );
    expect(inspectFeat.code).toBe(0);
    expect(JSON.parse(inspectFeat.out)).toMatchObject({
      baseUrl: blogNoCommentsUrl,
      features: { posts: true, comments: false, links: true },
      featureOverrides: null,
      detectedFeatures: { posts: true, comments: false, links: true },
    });

    const invalidFeat = await execCli(
      [
        "sites",
        "features",
        "blog",
        "--disable",
        "unknown_mod",
        "--config",
        cfg,
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: customFetch },
    );
    expect(invalidFeat.code).toBe(2);

    const dryFeat = await execCli(
      [
        "sites",
        "features",
        "blog",
        "--enable",
        "comments",
        "--dry-run",
        "--config",
        cfg,
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: customFetch },
    );
    expect(dryFeat.code).toBe(0);
    expect(JSON.parse(dryFeat.out)).toMatchObject({
      dryRun: true,
      features: { posts: true, comments: true, links: true },
    });

    const enableComments = await execCli(
      [
        "sites",
        "features",
        "blog",
        "--enable",
        "comments",
        "--config",
        cfg,
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: customFetch },
    );
    expect(enableComments.code).toBe(0);
    expect(JSON.parse(enableComments.out)).toMatchObject({
      features: { posts: true, comments: true, links: true },
      featureOverrides: { comments: true },
    });

    const commentsAllowed = await execCli(
      ["comments", "list", "--site", "blog", "--config", cfg, "--json"],
      { cwd: dir, env: {}, fetchImpl: customFetch },
    );
    expect(commentsAllowed.code).toBe(0);

    const setOnlyLinks = await execCli(
      [
        "sites",
        "features",
        "blog",
        "--set",
        "links",
        "--config",
        cfg,
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: customFetch },
    );
    expect(setOnlyLinks.code).toBe(0);
    expect(JSON.parse(setOnlyLinks.out)).toMatchObject({
      features: { posts: false, comments: false, links: true },
    });

    const resetFeat = await execCli(
      ["sites", "features", "blog", "--reset", "--config", cfg, "--json"],
      { cwd: dir, env: {}, fetchImpl: customFetch },
    );
    expect(resetFeat.code).toBe(0);
    expect(JSON.parse(resetFeat.out)).toMatchObject({
      features: { posts: true, comments: false, links: true },
      featureOverrides: null,
      detectedFeatures: { posts: true, comments: false, links: true },
    });
  });

  it("pull honors post-links.json localFilePath and reuses existing same-id files after slug changes", async () => {
    const dir = await makeTempDir();
    const cfgPath = path.join(dir, "cfg", "config.json");
    const localPostsDir = path.join(dir, "cfg", "posts", "local");
    await mkdir(localPostsDir, { recursive: true });

    const linkedPost: PostRecord = {
      id: "6b1c752177ea116ef09cce45",
      slug: "post-2",
      title: "Linked Local Post",
      summary: "Updated remote summary",
      body: "Updated remote body [@ref2025].\n",
      status: "published",
      tags: ["notes"],
      citationStyle: "apa",
      bibliography: "@article{ref2025,\n  title = {Ref Title},\n  year = {2025}\n}\n",
      publishedAt: "2026-12-12T10:00:00.000Z",
      createdAt: "2026-12-12T09:00:00.000Z",
      updatedAt: "2026-12-15T16:42:00.000Z",
    };

    const renamedPost: PostRecord = {
      id: "6b15e3a72b2143ec232a1454",
      slug: "renamed-published-slug",
      title: "Renamed Post",
      summary: "Renamed summary",
      body: "Updated renamed body.\n",
      status: "published",
      tags: ["stats"],
      publishedAt: "2026-12-14T10:00:00.000Z",
      createdAt: "2026-12-09T09:00:00.000Z",
      updatedAt: "2026-12-15T16:48:00.000Z",
    };

    const siteUrl = "https://www.mxr612.io";
    const env = {
      POST_CLI_URL: siteUrl,
      POST_CLI_TOKEN: "secret-api-token",
      POST_CLI_CONFIG: cfgPath,
    };

    const linkedLocalPath = path.join(localPostsDir, "custom-local-name.md");
    await writeFile(
      linkedLocalPath,
      formatPostMarkdown({
        ...linkedPost,
        body: "Old local body.\n",
      }),
      "utf8",
    );
    await writeFile(
      path.join(localPostsDir, "custom-local-name.bib"),
      "@article{old2024,\n  title = {Old},\n  year = {2024}\n}\n",
      "utf8",
    );

    const postLinksPath = path.join(dir, "cfg", "post-links.json");
    await writeFile(
      postLinksPath,
      JSON.stringify(
        {
          version: 1,
          records: {
            doc_linked: {
              docId: "doc_linked",
              slug: linkedPost.slug,
              localFilePath: linkedLocalPath,
              targetSites: [siteUrl],
              bindings: {
                [siteUrl]: {
                  postId: linkedPost.id,
                  slug: linkedPost.slug,
                  status: "published",
                },
              },
              updatedAt: "2026-12-15T01:00:00.000Z",
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const siteWsDir = await resolveAccountWorkspaceDir({
      baseUrl: siteUrl,
      env,
    });
    await mkdir(siteWsDir, { recursive: true });
    const legacyDraftPath = path.join(
      siteWsDir,
      "draft-85ee3c5e-8226-4fa0-a1af-f6546a72af26.md",
    );
    await writeFile(
      legacyDraftPath,
      formatPostMarkdown({
        ...renamedPost,
        slug: "draft-85ee3c5e-8226-4fa0-a1af-f6546a72af26",
        status: "draft",
        body: "Old draft body.\n",
      }),
      "utf8",
    );

    const mock = createMockAdminApi({
      initialPosts: [linkedPost, renamedPost],
    });

    // Without --force: skips both existing files and creates zero duplicates in siteWsDir
    const firstPull = await execCli(["pull", "--all", "--json"], {
      cwd: dir,
      env,
      fetchImpl: mock.fetchImpl,
    });
    expect(firstPull.code).toBe(0);
    const firstJson = JSON.parse(firstPull.out);
    expect(firstJson.written).toHaveLength(0);
    expect(firstJson.skipped.map((s: { file: string }) => s.file).sort()).toEqual(
      [legacyDraftPath, linkedLocalPath].sort(),
    );
    expect(await readdir(siteWsDir)).toEqual([
      "draft-85ee3c5e-8226-4fa0-a1af-f6546a72af26.md",
    ]);

    // With --force: updates both files in place (including sidecar .bib) and still creates zero duplicates
    const forcedPull = await execCli(["pull", "--all", "--force", "--json"], {
      cwd: dir,
      env,
      fetchImpl: mock.fetchImpl,
    });
    expect(forcedPull.code).toBe(0);
    const forcedJson = JSON.parse(forcedPull.out);
    expect(forcedJson.written.map((w: { file: string }) => w.file).sort()).toEqual(
      [legacyDraftPath, linkedLocalPath].sort(),
    );
    expect(await readdir(siteWsDir)).toEqual([
      "draft-85ee3c5e-8226-4fa0-a1af-f6546a72af26.md",
    ]);
    expect(await readFile(linkedLocalPath, "utf8")).toContain(
      "Updated remote body",
    );
    expect(
      await readFile(path.join(localPostsDir, "custom-local-name.bib"), "utf8"),
    ).toContain("Ref Title");
    expect(await readFile(legacyDraftPath, "utf8")).toContain(
      "Updated renamed body",
    );
  });

  it("pull --dir stays inside the target dir and pull --force never clobbers unrelated local drafts", async () => {
    const dir = await makeTempDir();
    const cfgPath = path.join(dir, "cfg", "config.json");
    const linkedOutsidePath = path.join(dir, "cfg", "posts", "local", "post-2.md");
    await mkdir(path.dirname(linkedOutsidePath), { recursive: true });
    await writeFile(linkedOutsidePath, "# Keep local untouched\n", "utf8");

    const siteUrl = "https://www.mxr612.io";
    const postA: PostRecord = {
      id: "6b1c752177ea116ef09cce45",
      slug: "post-2",
      title: "Linked Post",
      summary: "",
      body: "Remote post-2 body.\n",
      status: "published",
      tags: [],
      publishedAt: "2026-12-12T10:00:00.000Z",
      createdAt: "2026-12-12T09:00:00.000Z",
      updatedAt: "2026-12-15T16:42:00.000Z",
    };
    const postB: PostRecord = {
      id: "6b1d675e972354cfa3c91950",
      slug: "my-local-draft",
      title: "Remote Collision",
      summary: "",
      body: "Remote postB body.\n",
      status: "published",
      tags: [],
      publishedAt: "2026-12-12T10:00:00.000Z",
      createdAt: "2026-12-12T09:00:00.000Z",
      updatedAt: "2026-12-15T16:45:00.000Z",
    };

    await writeFile(
      path.join(dir, "cfg", "post-links.json"),
      JSON.stringify({
        version: 1,
        records: {
          doc_a: {
            docId: "doc_a",
            slug: postA.slug,
            localFilePath: linkedOutsidePath,
            targetSites: [siteUrl],
            bindings: { [siteUrl]: { postId: postA.id } },
          },
        },
      }),
      "utf8",
    );

    const customDir = path.join(dir, "custom-pull");
    await mkdir(customDir, { recursive: true });
    const existingPostAPath = path.join(customDir, "old-name-a.md");
    await writeFile(
      existingPostAPath,
      formatPostMarkdown({ ...postA, slug: "old-name-a", body: "Old custom body.\n" }),
      "utf8",
    );
    const unpushedDraftPath = path.join(customDir, "my-local-draft.md");
    const unpushedDraftText = formatPostMarkdown({
      title: "Unpushed Draft",
      body: "Do not clobber my local draft.\n",
      status: "draft",
      tags: [],
    });
    await writeFile(unpushedDraftPath, unpushedDraftText, "utf8");

    const mock = createMockAdminApi({ initialPosts: [postA, postB] });
    const env = {
      POST_CLI_URL: siteUrl,
      POST_CLI_TOKEN: "secret-api-token",
      POST_CLI_CONFIG: cfgPath,
    };

    const res = await execCli(
      ["pull", "--all", "--force", "--dir", customDir, "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(res.code).toBe(0);
    const parsed = JSON.parse(res.out);
    const writtenFiles = parsed.written.map((w: { file: string }) => w.file);

    // Did not follow post-links.json outside --dir; reused old-name-a.md inside --dir
    expect(await readFile(linkedOutsidePath, "utf8")).toBe("# Keep local untouched\n");
    expect(writtenFiles).toContain(existingPostAPath);
    expect(await readFile(existingPostAPath, "utf8")).toContain("Remote post-2 body.");

    // Did not clobber unpushedDraftPath (id: null) sharing slug my-local-draft; wrote suffix file
    expect(await readFile(unpushedDraftPath, "utf8")).toBe(unpushedDraftText);
    const postBFile = writtenFiles.find((f: string) => f !== existingPostAPath);
    expect(postBFile).toBe(path.join(customDir, `my-local-draft-${postB.id!.slice(-6)}.md`));
    expect(await readFile(postBFile!, "utf8")).toContain("Remote postB body.");
  });

  it("persists refreshed session cookie to config.json on sliding refresh", async () => {
    const dir = await makeTempDir();
    const cfgPath = path.join(dir, "cfg", "config.json");
    const siteUrl = "https://www.psychoscales.com";
    const hexSig = "b".repeat(64);
    const oldCookie = `admin:1796000000.${hexSig}`;
    const freshCookie = `admin:1797380000.${hexSig}`;
    const oldUpdatedAt = "2026-12-08T20:12:19.091Z";

    await mkdir(path.dirname(cfgPath), { recursive: true });
    // Read legacy config containing defaultUrl; sliding cookie refresh works and drops defaultUrl on writeback
    await writeFile(
      cfgPath,
      JSON.stringify(
        {
          defaultUrl: siteUrl,
          sites: {
            [siteUrl]: {
              alias: "php",
              cookie: oldCookie,
              username: "admin",
              updatedAt: oldUpdatedAt,
              detectedFeatures: { posts: true, comments: true, links: false },
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const fetchImpl: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (
        url.pathname === "/api/admin/posts" &&
        headers.Cookie === `admin_session=${oldCookie}`
      ) {
        return new Response(JSON.stringify([samplePost]), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "cache-control": "no-store",
            "set-cookie": `admin_session=${freshCookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`,
          },
        });
      }
      return new Response(JSON.stringify({ statusMessage: "Unauthorized" }), {
        status: 401,
      });
    };

    const res = await execCli(["list", "--config", cfgPath, "--json"], {
      cwd: dir,
      env: {},
      fetchImpl,
    });
    expect(res.code).toBe(0);
    const saved = JSON.parse(await readFile(cfgPath, "utf8"));
    expect(saved.sites[siteUrl].cookie).toBe(freshCookie);
    expect(saved.sites[siteUrl].alias).toBe("php");
    expect(saved.sites[siteUrl].detectedFeatures).toEqual({
      posts: true,
      comments: true,
      links: false,
    });
    expect("defaultUrl" in saved).toBe(false);
    expect(saved.sites[siteUrl].updatedAt).not.toBe(oldUpdatedAt);
  });

  it("mirrors remote post mutations to clean local workspace files, stamps syncedHash, and notifies Studio /refresh", async () => {
    const dir = await makeTempDir();
    const cfgDir = path.join(dir, "cfg");
    const cfgPath = path.join(cfgDir, "config.json");
    const bridgePath = path.join(cfgDir, "studio-bridge.json");
    const siteUrl = "https://www.mxr612.io";
    const apiToken = "secret-api-token";

    const mock = createMockAdminApi({
      apiToken,
      initialPosts: [{ ...samplePost }],
    });
    let refreshCount = 0;
    const fetchImpl: typeof globalThis.fetch = async (input, init = {}) => {
      const u = new URL(String(input));
      if (u.hostname === "127.0.0.1" && u.port === "47777") {
        if (u.pathname === "/refresh") {
          refreshCount += 1;
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true, baseUrl: siteUrl }), {
          status: 200,
        });
      }
      return mock.fetchImpl(input, init);
    };

    await mkdir(cfgDir, { recursive: true });
    await writeFile(
      cfgPath,
      JSON.stringify(
        {
          sites: {
            [siteUrl]: {
              token: apiToken,
              alias: "mxr",
              updatedAt: "2026-12-01T10:00:00.000Z",
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );
    await writeFile(
      bridgePath,
      JSON.stringify({ port: 47777, token: "bridge-tok" }),
      "utf8",
    );

    // 1. `pull` stamps syncedHash on disk
    const pulled = await execCli(
      ["pull", samplePost.id, "--config", cfgPath, "--json"],
      { cwd: dir, env: {}, fetchImpl },
    );
    expect(pulled.code).toBe(0);
    const localFile = JSON.parse(pulled.out).written[0].file as string;
    const pulledDoc = extractPostFromMarkdown(await readFile(localFile, "utf8"));
    expect(pulledDoc.syncedHash).toMatch(/^[0-9a-f]{64}$/);
    expect(refreshCount).toBe(1);

    // 2. `update` updates clean mirror and refreshes syncedHash + triggers /refresh
    const upd = await execCli(
      [
        "update",
        samplePost.id,
        "--config",
        cfgPath,
        "--body",
        "Updated remote body ![img](/uploads/new.webp)\n",
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl },
    );
    expect(upd.code).toBe(0);
    expect(refreshCount).toBe(2);
    const afterUpdateDoc = extractPostFromMarkdown(
      await readFile(localFile, "utf8"),
    );
    expect(afterUpdateDoc.body).toContain("![img](/uploads/new.webp)");
    expect(afterUpdateDoc.syncedHash).toBe(computePostSyncHash(afterUpdateDoc));
    expect(afterUpdateDoc.syncedHash).not.toBe(pulledDoc.syncedHash);

    // 3. `draft save` on live post mirrors staged working content, then `draft discard` restores live content
    const draftSave = await execCli(
      [
        "draft",
        "save",
        samplePost.id,
        "--config",
        cfgPath,
        "--title",
        "Staged CLI Title",
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl },
    );
    expect(draftSave.code).toBe(0);
    expect(refreshCount).toBe(3);
    const afterStaged = extractPostFromMarkdown(
      await readFile(localFile, "utf8"),
    );
    expect(afterStaged.title).toBe("Staged CLI Title");
    expect(afterStaged.syncedHash).toBe(computePostSyncHash(afterStaged));

    const draftDiscard = await execCli(
      ["draft", "discard", samplePost.id, "--config", cfgPath, "--json"],
      { cwd: dir, env: {}, fetchImpl },
    );
    expect(draftDiscard.code).toBe(0);
    expect(refreshCount).toBe(4);
    const afterDiscard = extractPostFromMarkdown(
      await readFile(localFile, "utf8"),
    );
    expect(afterDiscard.title).toBe("First Post");

    // 4. `hide` / `publish` mirror updated status
    const hiddenRes = await execCli(
      ["hide", samplePost.id, "--config", cfgPath, "--json"],
      { cwd: dir, env: {}, fetchImpl },
    );
    expect(hiddenRes.code).toBe(0);
    expect(extractPostFromMarkdown(await readFile(localFile, "utf8")).status).toBe(
      "hidden",
    );

    // 5. Dirty local mirror protection: edits away from syncedHash are NOT overwritten
    const dirtyContent = formatPostMarkdown({
      ...samplePost,
      status: "hidden",
      title: "Locally Edited Offline Title",
      body: "Local unsynced work.\n",
      syncedHash: extractPostFromMarkdown(await readFile(localFile, "utf8"))
        .syncedHash,
    });
    await writeFile(localFile, dirtyContent, "utf8");

    const updWhileDirty = await execCli(
      [
        "update",
        samplePost.id,
        "--config",
        cfgPath,
        "--title",
        "CLI Overwrite Attempt",
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl },
    );
    expect(updWhileDirty.code).toBe(0);
    const stillDirty = extractPostFromMarkdown(
      await readFile(localFile, "utf8"),
    );
    expect(stillDirty.title).toBe("Locally Edited Offline Title");
    expect(stillDirty.body).toContain("Local unsynced work.");
    expect(refreshCount).toBe(6);

    // 6. `push --force` stamps syncedHash back on pushed file
    const pushRes = await execCli(
      ["push", localFile, "--config", cfgPath, "--force", "--json"],
      { cwd: dir, env: {}, fetchImpl },
    );
    expect(pushRes.code).toBe(0);
    const afterPushDoc = extractPostFromMarkdown(
      await readFile(localFile, "utf8"),
    );
    expect(afterPushDoc.title).toBe("Locally Edited Offline Title");
    expect(afterPushDoc.syncedHash).toBe(computePostSyncHash(afterPushDoc));
  });

  it("updates post-links.json bindings cleanly and protects shared multi-site local files", async () => {
    const dir = await makeTempDir();
    const cfgDir = path.join(dir, "cfg");
    const cfgPath = path.join(cfgDir, "config.json");
    const linksPath = path.join(cfgDir, "post-links.json");
    const localSinglePath = path.join(dir, "posts", "local", "single.md");
    const localMultiPath = path.join(dir, "posts", "local", "multi.md");
    const siteA = "https://site-a.example.com";
    const siteB = "https://site-b.example.com";

    const singlePost: PostRecord = {
      ...samplePost,
      id: "68c2e1f4a0b1c2d3e4f50111",
      slug: "single-linked",
      title: "Single Linked",
      body: "Old single body.\n",
      status: "published",
      updatedAt: "2026-12-01T10:00:00.000Z",
    };
    const multiPost: PostRecord = {
      ...samplePost,
      id: "68c2e1f4a0b1c2d3e4f50222",
      slug: "multi-linked",
      title: "Multi Linked",
      body: "Shared body.\n",
      status: "published",
      updatedAt: "2026-12-01T10:00:00.000Z",
    };
    const mockA = createMockAdminApi({
      apiToken: "tok-a",
      initialPosts: [singlePost, multiPost],
    });

    await mkdir(path.dirname(localSinglePath), { recursive: true });
    await writeFile(
      localSinglePath,
      formatPostMarkdown({
        ...singlePost,
        syncedHash: computePostSyncHash(singlePost),
      }),
      "utf8",
    );
    await writeFile(
      localMultiPath,
      formatPostMarkdown({
        ...multiPost,
        syncedHash: computePostSyncHash(multiPost),
      }),
      "utf8",
    );
    await mkdir(cfgDir, { recursive: true });
    await writeFile(
      cfgPath,
      JSON.stringify(
        {
          sites: {
            [siteA]: { token: "tok-a", alias: "a" },
            [siteB]: { token: "tok-b", alias: "b" },
          },
        },
        null,
        2,
      ),
      "utf8",
    );
    await writeFile(
      linksPath,
      JSON.stringify(
        {
          version: 1,
          records: {
            doc_single: {
              docId: "doc_single",
              localFilePath: localSinglePath,
              slug: "single-linked",
              targetSites: [siteA],
              bindings: {
                [siteA]: {
                  postId: singlePost.id,
                  slug: singlePost.slug,
                  status: "published",
                  updatedAt: singlePost.updatedAt,
                },
              },
            },
            doc_multi: {
              docId: "doc_multi",
              localFilePath: localMultiPath,
              slug: "multi-linked",
              targetSites: [siteA, siteB],
              bindings: {
                [siteA]: {
                  postId: multiPost.id,
                  slug: multiPost.slug,
                  status: "published",
                  updatedAt: multiPost.updatedAt,
                },
                [siteB]: {
                  postId: "68c2e1f4a0b1c2d3e4f50333",
                  slug: multiPost.slug,
                  status: "draft",
                  updatedAt: multiPost.updatedAt,
                },
              },
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    // Single-site linked post: CLI update mirrors to local/ and refreshes post-links binding
    const updSingle = await execCli(
      [
        "update",
        singlePost.id!,
        "--site",
        "a",
        "--config",
        cfgPath,
        "--body",
        "Updated single via CLI.\n",
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: mockA.fetchImpl },
    );
    expect(updSingle.code).toBe(0);
    const updatedSingleLocal = extractPostFromMarkdown(
      await readFile(localSinglePath, "utf8"),
    );
    expect(updatedSingleLocal.body).toContain("Updated single via CLI.");
    const linksAfterSingle = JSON.parse(await readFile(linksPath, "utf8"));
    expect(linksAfterSingle.records.doc_single.bindings[siteA].updatedAt).not.toBe(
      "2026-12-01T10:00:00.000Z",
    );

    // Multi-site linked post: CLI update updates binding metadata without overwriting shared local/ file
    const updMulti = await execCli(
      [
        "hide",
        multiPost.id!,
        "--site",
        "a",
        "--config",
        cfgPath,
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: mockA.fetchImpl },
    );
    expect(updMulti.code).toBe(0);
    const multiLocalAfter = extractPostFromMarkdown(
      await readFile(localMultiPath, "utf8"),
    );
    expect(multiLocalAfter.status).toBe("published");
    const linksAfterMulti = JSON.parse(await readFile(linksPath, "utf8"));
    expect(linksAfterMulti.records.doc_multi.bindings[siteA].status).toBe(
      "hidden",
    );
  });

  it("allows unified-workspace studio refresh --site and site-aware studio patch --site", async () => {
    const dir = await makeTempDir();
    const cfgPath = path.join(dir, "config.json");
    const bridgeFile = path.join(dir, "studio-bridge.json");
    const siteAUrl = "https://primary.example.com";
    const siteBUrl = "https://secondary.example.com";
    let activeDraftSite = siteBUrl;
    let refreshed = 0;

    await writeFile(
      cfgPath,
      JSON.stringify(
        {
          sites: {
            [siteAUrl]: { token: "tok-a", alias: "primary" },
            [siteBUrl]: { token: "tok-b", alias: "secondary" },
          },
        },
        null,
        2,
      ),
      "utf8",
    );
    await writeFile(
      bridgeFile,
      JSON.stringify({ port: 48888, token: "tok" }),
      "utf8",
    );

    const fetchImpl: typeof globalThis.fetch = async (input, init = {}) => {
      const u = new URL(String(input));
      if (u.pathname === "/state") {
        return new Response(
          JSON.stringify({
            ok: true,
            sites: [{ url: siteAUrl }, { url: siteBUrl }],
            activeDraft: {
              title: "Unified Doc",
              status: "draft",
              siteUrl: activeDraftSite,
            },
          }),
          { status: 200 },
        );
      }
      if (u.pathname === "/refresh") {
        refreshed += 1;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (u.pathname === "/draft/patch") {
        const body = JSON.parse(String(init.body ?? "{}"));
        return new Response(JSON.stringify({ ok: true, activeDraft: body }), {
          status: 200,
        });
      }
      return new Response("not found", { status: 404 });
    };

    const refreshSecondary = await execCli(
      [
        "studio",
        "refresh",
        "--site",
        "secondary",
        "--config",
        cfgPath,
        "--bridge-file",
        bridgeFile,
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl },
    );
    expect(refreshSecondary.code).toBe(0);
    expect(refreshed).toBe(1);

    const patchSecondaryOk = await execCli(
      [
        "studio",
        "patch",
        "--site",
        "secondary",
        "--title",
        "Patched Secondary",
        "--config",
        cfgPath,
        "--bridge-file",
        bridgeFile,
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl },
    );
    expect(patchSecondaryOk.code).toBe(0);

    activeDraftSite = siteAUrl;
    const patchSecondaryConflict = await execCli(
      [
        "studio",
        "patch",
        "--site",
        "secondary",
        "--title",
        "Wrong Draft Site",
        "--config",
        cfgPath,
        "--bridge-file",
        bridgeFile,
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl },
    );
    expect(patchSecondaryConflict.code).toBe(2);
    expect(JSON.parse(patchSecondaryConflict.err).error.code).toBe("CONFLICT");
  });

  it("exchanges password login for a long-lived Bearer key, clears legacy cookie, preserves username, and hides raw secrets", async () => {
    const dir = await makeTempDir();
    const cfgPath = path.join(dir, "config.json");
    const siteUrl = "https://blog.example.com";
    const issuedKey =
      "bsk1.YWRtaW4.1700000000.0123456789abcdef.808b76e68f76ce9a920611913a58c33cd653a875f6effba556d2de056df65617";

    await writeFile(
      cfgPath,
      JSON.stringify(
        {
          sites: {
            [siteUrl]: {
              alias: "prod",
              cookie: "admin:100.legacy",
              username: "admin",
              updatedAt: "2026-12-01T00:00:00.000Z",
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const seenAuthHeaders: Array<string | undefined> = [];
    const fetchImpl: typeof globalThis.fetch = async (input, init = {}) => {
      const url = new URL(String(input));
      const headers = (init.headers ?? {}) as Record<string, string>;
      if (url.pathname === "/api/admin/login" && init.method === "POST") {
        return new Response(
          JSON.stringify({
            ok: true,
            token: issuedKey,
            tokenType: "Bearer",
            username: "admin",
            expiresAt: null,
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              "cache-control": "no-store",
              "set-cookie": "admin_session=admin:1.mock; Path=/; HttpOnly",
            },
          },
        );
      }
      seenAuthHeaders.push(headers.Authorization);
      if (headers.Authorization !== `Bearer ${issuedKey}`) {
        return new Response(JSON.stringify({ statusMessage: "Unauthorized" }), {
          status: 401,
        });
      }
      if (url.pathname === "/api/admin/cli/manifest") {
        return new Response(
          JSON.stringify({
            version: "3.5.0",
            protocolVersion: 3,
            minCliVersion: "3.0.0",
            features: { posts: true, comments: true, links: true },
            capabilities: [],
            bundleSha256: "",
            skillSha256: "",
            files: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.pathname === "/api/admin/posts") {
        return new Response(JSON.stringify([samplePost]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("{}", { status: 404 });
    };

    const loginRes = await execCli(
      [
        "login",
        "--url",
        siteUrl,
        "--username",
        "admin",
        "--password-stdin",
        "--config",
        cfgPath,
        "--json",
      ],
      {
        cwd: dir,
        env: {},
        fetchImpl,
        readStdin: async () => "secret-pass\n",
      },
    );
    expect(loginRes.code).toBe(0);
    expect(loginRes.out).not.toContain(issuedKey);
    expect(JSON.parse(loginRes.out)).toMatchObject({
      ok: true,
      baseUrl: siteUrl,
      alias: "prod",
      authType: "bearer",
      username: "admin",
      saved: true,
    });

    const saved = JSON.parse(await readFile(cfgPath, "utf8"));
    expect(saved.sites[siteUrl].token).toBe(issuedKey);
    expect(saved.sites[siteUrl].cookie).toBeUndefined();
    expect(saved.sites[siteUrl].username).toBe("admin");
    expect(saved.sites[siteUrl].alias).toBe("prod");

    const whoamiRes = await execCli(["whoami", "--config", cfgPath, "--json"], {
      cwd: dir,
      env: {},
      fetchImpl,
    });
    expect(whoamiRes.code).toBe(0);
    expect(whoamiRes.out).not.toContain(issuedKey);
    expect(JSON.parse(whoamiRes.out)).toMatchObject({
      ok: true,
      authSource: "config",
      authType: "bearer",
      username: "admin",
      postCount: 1,
    });

    const listRes = await execCli(["list", "--config", cfgPath, "--json"], {
      cwd: dir,
      env: {},
      fetchImpl,
    });
    expect(listRes.code).toBe(0);
    expect(seenAuthHeaders.every((h) => h === `Bearer ${issuedKey}`)).toBe(true);

    const sitesRes = await execCli(["sites", "list", "--config", cfgPath], {
      cwd: dir,
      env: {},
      fetchImpl,
    });
    expect(sitesRes.code).toBe(0);
    expect(sitesRes.out).toContain("bearer (admin)");
    expect(sitesRes.out).not.toContain(issuedKey);
  });

  it("supports excludeFromRss flags, list filtering, frontmatter round-trip, and sync hash stability", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "post-cli-norss-"));
    tempDirs.push(dir);
    const mock = createMockAdminApi({ initialPosts: [] });
    const env = {
      POST_CLI_URL: "https://example.test",
      POST_CLI_TOKEN: "secret-api-token",
    };

    const created = await execCli(
      [
        "create",
        "--title",
        "Quiet Post",
        "--body",
        "Visible on web, omitted from RSS.",
        "--status",
        "published",
        "--exclude-from-rss",
        "--json",
      ],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(created.code).toBe(0);
    const createdJson = JSON.parse(created.out);
    expect(createdJson.post).toMatchObject({
      status: "published",
      excludeFromRss: true,
    });
    const postId = createdJson.post.id as string;

    const normal = await execCli(
      [
        "create",
        "--title",
        "Normal Post",
        "--body",
        "Included in RSS.",
        "--status",
        "published",
        "--json",
      ],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(normal.code).toBe(0);

    const listExcluded = await execCli(
      ["list", "--exclude-from-rss", "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(listExcluded.code).toBe(0);
    expect(JSON.parse(listExcluded.out).posts.map((p: { id: string }) => p.id)).toEqual([postId]);

    const listExcludedText = await execCli(["list", "--exclude-from-rss"], {
      cwd: dir,
      env,
      fetchImpl: mock.fetchImpl,
    });
    expect(listExcludedText.code).toBe(0);
    expect(listExcludedText.out).toContain("[no-rss]");

    const listConflict = await execCli(
      ["list", "--exclude-from-rss", "--no-exclude-from-rss", "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(listConflict.code).toBe(2);

    const pullDir = path.join(dir, "pulled");
    const pulled = await execCli(
      ["pull", postId, "--dir", pullDir, "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(pulled.code).toBe(0);
    const pulledFile = JSON.parse(pulled.out).written[0].file as string;
    const pulledRaw = await readFile(pulledFile, "utf8");
    expect(pulledRaw).toContain("excludeFromRss: true");

    // Verify normal post omits excludeFromRss from frontmatter and sync hash stays identical
    const normalId = JSON.parse(normal.out).post.id as string;
    const pulledNormal = await execCli(
      ["pull", normalId, "--dir", pullDir, "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(pulledNormal.code).toBe(0);
    const normalRaw = await readFile(
      JSON.parse(pulledNormal.out).written[0].file as string,
      "utf8",
    );
    expect(normalRaw).not.toContain("excludeFromRss");

    const extractedNoRss = extractPostFromMarkdown(pulledRaw);
    expect(extractedNoRss.excludeFromRss).toBe(true);
    expect(
      computePostSyncHash({ title: "A", body: "B", status: "published", tags: [] }),
    ).toBe(
      computePostSyncHash({
        title: "A",
        body: "B",
        status: "published",
        excludeFromRss: false,
        tags: [],
      }),
    );
    expect(
      computePostSyncHash({
        title: "A",
        body: "B",
        status: "published",
        excludeFromRss: true,
        tags: [],
      }),
    ).not.toBe(
      computePostSyncHash({ title: "A", body: "B", status: "published", tags: [] }),
    );
    expect(() =>
      extractPostFromMarkdown("---\nexcludeFromRss: maybe\n---\n\nBody\n"),
    ).toThrow(/excludeFromRss/);

    // Clear via --no-exclude-from-rss
    const cleared = await execCli(
      ["update", postId, "--no-exclude-from-rss", "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(cleared.code).toBe(0);
    expect(JSON.parse(cleared.out).post.excludeFromRss).toBe(false);

    // Re-enable by pushing pulled frontmatter back with --force
    const pushed = await execCli(["push", pulledFile, "--force", "--json"], {
      cwd: dir,
      env,
      fetchImpl: mock.fetchImpl,
    });
    expect(pushed.code).toBe(0);
    expect(JSON.parse(pushed.out).results[0].post.excludeFromRss).toBe(true);

    // Also verify publish <ref> --exclude-from-rss
    const normalClearedToNoRss = await execCli(
      ["publish", normalId, "--exclude-from-rss", "--json"],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(normalClearedToNoRss.code).toBe(0);
    expect(JSON.parse(normalClearedToNoRss.out).post.excludeFromRss).toBe(true);
  });

  it("fast-forwards clean local mirror for 1 blog + WeChat bindings and skips unilateral overwrite for 2 blog bindings", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "post-cli-wx-mirror-"));
    tempDirs.push(dir);
    const blogUrl = "https://example.test";
    const cfgPath = path.join(dir, "config.json");
    const postLinksPath = path.join(dir, "post-links.json");
    const mock = createMockAdminApi({ initialPosts: [] });

    await writeFile(
      cfgPath,
      JSON.stringify({
        sites: {
          [blogUrl]: {
            authType: "bearer",
            token: "secret-api-token",
            alias: "main",
          },
        },
      }),
      "utf8",
    );

    const created = await execCli(
      [
        "create",
        "--config",
        cfgPath,
        "--title",
        "Linked Draft",
        "--body",
        "Initial body [@k1].",
        "--status",
        "draft",
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: mock.fetchImpl },
    );
    expect(created.code).toBe(0);
    const postId = JSON.parse(created.out).post.id as string;

    // Put initial mirror file + bib sidecar on disk with matching syncedHash
    const mirrorDir = path.join(dir, "mirrors");
    await mkdir(mirrorDir, { recursive: true });
    const pulled = await execCli(
      ["pull", postId, "--config", cfgPath, "--dir", mirrorDir, "--json"],
      { cwd: dir, env: {}, fetchImpl: mock.fetchImpl },
    );
    expect(pulled.code).toBe(0);
    const mirrorFile = JSON.parse(pulled.out).written[0].file as string;
    const mirrorBib = mirrorFile.replace(/\.md$/, ".bib");
    const initialBib = "@book{k1,\n  title={One},\n  year={2020}\n}\n";
    await writeFile(mirrorBib, initialBib, "utf8");
    const syncedAtInit = await execCli(
      [
        "update",
        postId,
        "--config",
        cfgPath,
        "--body",
        `---\ncitationStyle: ieee\nbibliography: |-\n  @book{k1,\n    title={One},\n    year={2020}\n  }\n---\n\nInitial body [@k1].`,
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: mock.fetchImpl },
    );
    expect(syncedAtInit.code).toBe(0);
    const repulled = await execCli(
      [
        "pull",
        postId,
        "--config",
        cfgPath,
        "--dir",
        mirrorDir,
        "--force",
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: mock.fetchImpl },
    );
    expect(repulled.code).toBe(0);

    // Link 1 blog + 1 WeChat binding in post-links.json
    await writeFile(
      postLinksPath,
      JSON.stringify({
        version: 1,
        records: {
          doc1: {
            docId: "doc1",
            localFilePath: mirrorFile,
            bindings: {
              [blogUrl]: { postId, status: "draft" },
              "wechat://wx123": { postId: "wx_media_1", status: "draft" },
            },
          },
        },
      }),
      "utf8",
    );

    const updated1 = await execCli(
      [
        "update",
        postId,
        "--config",
        cfgPath,
        "--body",
        `---\ncitationStyle: ieee\nbibliography: |-\n  @book{k1,\n    title={One},\n    year={2020}\n  }\n  @book{k2,\n    title={Two},\n    year={2021}\n  }\n---\n\nUpdated body [@k1; @k2].`,
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: mock.fetchImpl },
    );
    expect(updated1.code).toBe(0);
    const afterBlogWechatMd = await readFile(mirrorFile, "utf8");
    const afterBlogWechatBib = await readFile(mirrorBib, "utf8");
    expect(afterBlogWechatMd).toContain("Updated body [@k1; @k2].");
    expect(afterBlogWechatBib).toContain("k2");

    // Add a 2nd blog binding: unilateral fast-forward must stop
    await writeFile(
      postLinksPath,
      JSON.stringify({
        version: 1,
        records: {
          doc1: {
            docId: "doc1",
            localFilePath: mirrorFile,
            bindings: {
              [blogUrl]: { postId, status: "draft" },
              "https://other-blog.example.com": {
                postId: "other-1",
                status: "draft",
              },
              "wechat://wx123": { postId: "wx_media_1", status: "draft" },
            },
          },
        },
      }),
      "utf8",
    );

    const updated2 = await execCli(
      [
        "update",
        postId,
        "--config",
        cfgPath,
        "--body",
        "Third body should not overwrite mirror.",
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: mock.fetchImpl },
    );
    expect(updated2.code).toBe(0);
    const afterTwoBlogsMd = await readFile(mirrorFile, "utf8");
    expect(afterTwoBlogsMd).toContain("Updated body [@k1; @k2].");
    expect(afterTwoBlogsMd).not.toContain("Third body should not overwrite");
  });

  it("guards update and push when Desktop Studio reports target activeDraft dirty, unless clean or --force", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "post-cli-dirty-guard-"));
    tempDirs.push(dir);
    const blogUrl = "https://example.test";
    const cfgPath = path.join(dir, "config.json");
    const bridgeFile = path.join(dir, "studio-bridge.json");
    const mock = createMockAdminApi({ initialPosts: [] });

    await writeFile(
      cfgPath,
      JSON.stringify({
        sites: {
          [blogUrl]: { authType: "bearer", token: "secret-api-token" },
        },
      }),
      "utf8",
    );
    await writeFile(
      bridgeFile,
      JSON.stringify({ port: 45556, token: "bridge-tok" }),
      "utf8",
    );

    let studioDirty = false;
    let activePostId = "";
    const guardedFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.startsWith("http://127.0.0.1:45556")) {
        const u = new URL(url);
        if (u.pathname === "/state") {
          return new Response(
            JSON.stringify({
              ok: true,
              activeDraft: {
                id: activePostId,
                siteUrl: blogUrl,
                dirty: studioDirty,
              },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return mock.fetchImpl(input, init);
    };

    const created = await execCli(
      [
        "create",
        "--config",
        cfgPath,
        "--bridge-file",
        bridgeFile,
        "--title",
        "Guarded Post",
        "--body",
        "Original.",
        "--status",
        "draft",
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: guardedFetch },
    );
    expect(created.code).toBe(0);
    activePostId = JSON.parse(created.out).post.id as string;

    const pullDir = path.join(dir, "pulled");
    const pulled = await execCli(
      [
        "pull",
        activePostId,
        "--config",
        cfgPath,
        "--dir",
        pullDir,
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: guardedFetch },
    );
    expect(pulled.code).toBe(0);
    const pulledFile = JSON.parse(pulled.out).written[0].file as string;

    // Dirty Studio blocks update and push with exit 2 (CONFLICT)
    studioDirty = true;
    const blockedUpdate = await execCli(
      [
        "update",
        activePostId,
        "--config",
        cfgPath,
        "--bridge-file",
        bridgeFile,
        "--body",
        "From CLI.",
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: guardedFetch },
    );
    expect(blockedUpdate.code).toBe(2);
    expect(JSON.parse(blockedUpdate.err).error.code).toBe("CONFLICT");

    const blockedPush = await execCli(
      [
        "push",
        pulledFile,
        "--config",
        cfgPath,
        "--bridge-file",
        bridgeFile,
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: guardedFetch },
    );
    expect(blockedPush.code).toBe(2);
    expect(JSON.parse(blockedPush.err).error.code).toBe("CONFLICT");

    // Clean Studio allows update
    studioDirty = false;
    const cleanUpdate = await execCli(
      [
        "update",
        activePostId,
        "--config",
        cfgPath,
        "--bridge-file",
        bridgeFile,
        "--body",
        "Clean update.",
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: guardedFetch },
    );
    expect(cleanUpdate.code).toBe(0);

    // Dirty Studio allows update with --force
    studioDirty = true;
    const forcedUpdate = await execCli(
      [
        "update",
        activePostId,
        "--config",
        cfgPath,
        "--bridge-file",
        bridgeFile,
        "--body",
        "Forced update.",
        "--force",
        "--json",
      ],
      { cwd: dir, env: {}, fetchImpl: guardedFetch },
    );
    expect(forcedUpdate.code).toBe(0);
  });

  it("enforces --if-unmodified-since optimistic concurrency on update", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "post-cli-ius-"));
    tempDirs.push(dir);
    const mock = createMockAdminApi({ initialPosts: [] });
    const env = {
      POST_CLI_URL: "https://example.test",
      POST_CLI_TOKEN: "secret-api-token",
    };

    const created = await execCli(
      [
        "create",
        "--title",
        "Concurrent Post",
        "--body",
        "v1",
        "--status",
        "draft",
        "--json",
      ],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(created.code).toBe(0);
    const post = JSON.parse(created.out).post as { id: string; updatedAt: string };
    const staleIso = new Date(Date.parse(post.updatedAt) - 60_000).toISOString();

    const invalidTs = await execCli(
      [
        "update",
        post.id,
        "--if-unmodified-since",
        "not-a-date",
        "--body",
        "v2",
        "--json",
      ],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(invalidTs.code).toBe(2);
    expect(JSON.parse(invalidTs.err).error.code).toBe("USAGE_ERROR");

    const stale = await execCli(
      [
        "update",
        post.id,
        "--if-unmodified-since",
        staleIso,
        "--body",
        "v2",
        "--json",
      ],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(stale.code).toBe(2);
    expect(JSON.parse(stale.err).error.code).toBe("CONFLICT");

    const matching = await execCli(
      [
        "update",
        post.id,
        "--if-unmodified-since",
        post.updatedAt,
        "--body",
        "v2",
        "--json",
      ],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(matching.code).toBe(0);
    expect(JSON.parse(matching.out).post.body).toBe("v2");

    const forced = await execCli(
      [
        "update",
        post.id,
        "--if-unmodified-since",
        staleIso,
        "--body",
        "v3",
        "--force",
        "--json",
      ],
      { cwd: dir, env, fetchImpl: mock.fetchImpl },
    );
    expect(forced.code).toBe(0);
    expect(JSON.parse(forced.out).post.body).toBe("v3");
  });

  it("list uses ?fields=summary by default and full list only when --search is passed", async () => {
    const dir = await makeTempDir();
    const cfgPath = path.join(dir, "config.json");
    const env = { HOME: dir };
    await writeFile(
      cfgPath,
      JSON.stringify({
        sites: {
          "https://blog.example.com": {
            token: "tok",
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
        },
      }),
      "utf8",
    );

    const seenQueries: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const u = new URL(String(input));
      if (u.pathname === "/api/admin/posts") {
        seenQueries.push(u.search);
        const isSummary = u.searchParams.get("fields") === "summary";
        return new Response(
          JSON.stringify([
            isSummary
              ? {
                  id: "65f1a2b3c4d5e6f708192021",
                  slug: "summary-one",
                  title: "Summary One",
                  summary: "Short",
                  status: "published",
                  excludeFromRss: false,
                  tags: ["ops"],
                  publishedAt: "2026-12-01T00:00:00.000Z",
                  updatedAt: "2026-12-01T00:00:00.000Z",
                  publicPath: "/blog/summary-one",
                  translationStatus: "ready",
                  hasDraft: true,
                  draftUpdatedAt: "2026-12-02T00:00:00.000Z",
                  metadataOnly: true,
                }
              : {
                  id: "65f1a2b3c4d5e6f708192021",
                  slug: "summary-one",
                  title: "Summary One",
                  summary: "Short",
                  body: "needle-in-body",
                  status: "published",
                  excludeFromRss: false,
                  tags: ["ops"],
                  publishedAt: "2026-12-01T00:00:00.000Z",
                  updatedAt: "2026-12-01T00:00:00.000Z",
                },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not found", { status: 404 });
    };

    const resSummary = await execCli(["list", "--config", cfgPath, "--json"], {
      cwd: dir,
      env,
      fetchImpl,
    });
    expect(resSummary.code).toBe(0);
    const parsed = JSON.parse(resSummary.out);
    expect(parsed.posts[0].hasDraft).toBe(true);
    expect(parsed.posts[0].draftUpdatedAt).toBe("2026-12-02T00:00:00.000Z");
    expect(parsed.posts[0].translationStatus).toBe("ready");
    expect(parsed.posts[0].publicPath).toBe("/blog/summary-one");

    const resSearch = await execCli(
      ["list", "--search", "needle-in-body", "--config", cfgPath, "--json"],
      { cwd: dir, env, fetchImpl },
    );
    expect(resSearch.code).toBe(0);
    expect(JSON.parse(resSearch.out).count).toBe(1);
    expect(seenQueries).toEqual(["?fields=summary", ""]);
  });
});
