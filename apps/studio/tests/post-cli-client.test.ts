import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  ApiError,
  applySiteCookieUpdate,
  buildCreatePayload,
  buildDraftPayload,
  buildUpdatePayload,
  createPostsClient,
  errorExitCode,
  extractAdminSessionCookie,
  extractSessionCookieIssuedAt,
  isNewerSessionCookie,
  probeSite,
  verifyAdminConnection,
} from "@mxr612/blog-cli/client";
import {
  accountWorkspaceKey,
  assertUniqueAlias,
  defaultBridgeFilePath,
  defaultConfigPath,
  defaultPreferencesPath,
  defaultWorkspaceDir,
  findSiteByAlias,
  isLoopbackUrl,
  listSavedSites,
  normalizeBaseUrl,
  normalizePartialSiteFeatures,
  normalizeSiteAlias,
  normalizeThemePreference,
  parseDotEnv,
  parseSiteFeatureList,
  readConfig,
  readStudioPreferences,
  removeSiteConfig,
  renameSiteAlias,
  resolveAccountWorkspaceDir,
  resolveConnection,
  resolveEffectiveSiteFeatures,
  resolveSiteRef,
  resolveWorkspaceDir,
  siteDisplayName,
  siteHostLabel,
  THEME_PREFERENCES,
  updateSiteFeatures,
  upsertSiteConfig,
  writeConfig,
  writeStudioPreferences,
} from "@mxr612/blog-cli/config";
import { encodePostId, MAX_IMAGE_BYTES } from "@mxr612/blog-cli/frontmatter";
import type { StoredCliConfig } from "@mxr612/blog-cli/site-utils";

const tempDirs: string[] = [];

async function makeTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mxr612-client-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("config & credential resolution", () => {
  it("normalizes URLs and distinguishes loopback from remote hosts", () => {
    expect(normalizeBaseUrl("https://www.mxr612.io///")).toBe(
      "https://www.mxr612.io",
    );
    expect(normalizeBaseUrl("http://127.0.0.1:3000/sub/")).toBe(
      "http://127.0.0.1:3000/sub",
    );
    expect(() => normalizeBaseUrl("")).toThrow(/cannot be empty/);
    expect(() => normalizeBaseUrl("ftp://example.com")).toThrow(
      /Unsupported URL protocol/,
    );
    expect(() => normalizeBaseUrl("not a url")).toThrow(/Invalid site URL/);

    expect(isLoopbackUrl("http://localhost:3000")).toBe(true);
    expect(isLoopbackUrl("http://127.0.0.1:8080")).toBe(true);
    expect(isLoopbackUrl("http://[::1]:3000")).toBe(true);
    expect(isLoopbackUrl("https://www.mxr612.io")).toBe(false);
    expect(isLoopbackUrl("http://192.168.1.2:3000")).toBe(false);
    expect(isLoopbackUrl("bad")).toBe(false);
  });

  it("parses .env files without mutating process.env", () => {
    const parsed = parseDotEnv(`
      # comment
      APP_PORT=4100 # inline comment
      export NUXT_ADMIN_USERNAME="admin"
      NUXT_ADMIN_PASSWORD='p@ss#word'
      NUXT_ADMIN_API_TOKEN=tok_123
      EMPTY=
    `);
    expect(parsed).toEqual({
      APP_PORT: "4100",
      NUXT_ADMIN_USERNAME: "admin",
      NUXT_ADMIN_PASSWORD: "p@ss#word",
      NUXT_ADMIN_API_TOKEN: "tok_123",
      EMPTY: "",
    });
  });

  it("reads and writes config with 0600 permissions", async () => {
    const dir = await makeTempDir();
    const cfgPath = path.join(dir, "sub", "config.json");
    expect(await readConfig(cfgPath)).toEqual({ sites: {} });

    await writeConfig(cfgPath, {
      sites: {
        "https://www.mxr612.io": { cookie: "abc", username: "admin" },
      },
    });

    const info = await stat(cfgPath);
    expect(info.mode & 0o777).toBe(0o600);
    expect(await readConfig(cfgPath)).toEqual({
      sites: {
        "https://www.mxr612.io": { cookie: "abc", username: "admin" },
      },
    });

    // Legacy config.json containing defaultUrl ignores it on read
    await writeFile(
      cfgPath,
      JSON.stringify({
        defaultUrl: "https://legacy.example.com",
        sites: {
          "https://www.mxr612.io": { cookie: "abc", username: "admin" },
        },
      }),
      "utf8",
    );
    expect(await readConfig(cfgPath)).toEqual({
      sites: {
        "https://www.mxr612.io": { cookie: "abc", username: "admin" },
      },
    });

    await writeFile(cfgPath, "{bad json", "utf8");
    await expect(readConfig(cfgPath)).rejects.toThrow(/Invalid JSON/);
  });

  it("applies credential precedence and blocks .env leakage to remote URLs", async () => {
    const dir = await makeTempDir();
    const cfgPath = path.join(dir, "config.json");
    await writeFile(
      path.join(dir, ".env"),
      [
        "APP_PORT=3123",
        "NUXT_ADMIN_USERNAME=localuser",
        "NUXT_ADMIN_PASSWORD=localpass",
        "NUXT_ADMIN_API_TOKEN=localtoken",
      ].join("\n"),
      "utf8",
    );
    await writeConfig(cfgPath, {
      sites: {},
    });

    // Loopback uses .env token and APP_PORT when no flag/env/config is present and 0 sites are saved
    const localConn = await resolveConnection({
      options: { config: cfgPath },
      env: {},
      cwd: dir,
    });
    expect(localConn.baseUrl).toBe("http://127.0.0.1:3123");
    expect(localConn.token).toBe("localtoken");
    expect(localConn.authSource).toBe("dotenv");

    await writeConfig(cfgPath, {
      sites: {
        "https://www.mxr612.io": { cookie: "saved-cookie", username: "mxr" },
      },
    });

    // Remote URL never reads .env secrets
    const remoteNoConfig = await resolveConnection({
      options: { url: "https://other.example.com", config: cfgPath },
      env: {},
      cwd: dir,
    });
    expect(remoteNoConfig.authSource).toBe("none");
    expect(remoteNoConfig.token).toBeUndefined();
    expect(remoteNoConfig.password).toBeUndefined();

    // Remote URL with saved cookie
    const remoteSaved = await resolveConnection({
      options: { url: "https://www.mxr612.io", config: cfgPath },
      env: {},
      cwd: dir,
    });
    expect(remoteSaved.cookie).toBe("saved-cookie");
    expect(remoteSaved.authSource).toBe("config");

    // Env token beats config, flag token beats env
    const envConn = await resolveConnection({
      options: { url: "https://www.mxr612.io", config: cfgPath },
      env: { POST_CLI_TOKEN: "env-tok" },
      cwd: dir,
    });
    expect(envConn.token).toBe("env-tok");
    expect(envConn.authSource).toBe("env");

    const flagConn = await resolveConnection({
      options: {
        url: "https://www.mxr612.io",
        token: "flag-tok",
        config: cfgPath,
      },
      env: { POST_CLI_TOKEN: "env-tok" },
      cwd: dir,
    });
    expect(flagConn.token).toBe("flag-tok");
    expect(flagConn.authSource).toBe("flag");

    // Disabled `.env` and env auth flags allow clean logged-out resolution
    const noDotEnvConn = await resolveConnection({
      options: { url: "http://127.0.0.1:3123", config: cfgPath },
      env: {},
      cwd: dir,
      allowDotEnv: false,
    });
    expect(noDotEnvConn.authSource).toBe("none");
    expect(noDotEnvConn.token).toBeUndefined();
    expect(noDotEnvConn.password).toBeUndefined();

    const noEnvAuthConn = await resolveConnection({
      options: { url: "http://127.0.0.1:3123", config: cfgPath },
      env: {
        POST_CLI_TOKEN: "env-tok",
        POST_CLI_USERNAME: "envuser",
        POST_CLI_PASSWORD: "envpass",
      },
      cwd: dir,
      allowDotEnv: false,
      allowEnvAuth: false,
    });
    expect(noEnvAuthConn.authSource).toBe("none");
    expect(noEnvAuthConn.token).toBeUndefined();
    expect(noEnvAuthConn.password).toBeUndefined();

    expect(defaultConfigPath({ POST_CLI_CONFIG: cfgPath })).toBe(cfgPath);
  });
});

describe("payload builders & error mapping", () => {
  it("preserves publishedAt on partial updates and clears when appropriate", () => {
    const existing = {
      id: "68c2e1f4a0b1c2d3e4f50001",
      slug: "demo-1",
      title: "Original",
      summary: "Summary",
      body: "Body",
      status: "published",
      tags: ["a", "b"],
      publishedAt: "2026-09-11T06:30:00.000Z",
    };

    const tagUpdate = buildUpdatePayload(existing, {
      addTags: ["b", "c"],
      removeTags: ["a"],
    });
    expect(tagUpdate.tags).toEqual(["b", "c"]);
    expect(tagUpdate.publishedAt).toBe("2026-09-11T06:30:00.000Z");

    const overridden = buildUpdatePayload(existing, {
      hasPublishedAt: true,
      publishedAt: "2026-10-01T12:00",
    });
    expect(overridden.publishedAt).toBe("2026-10-01T12:00:00.000Z");

    const cleared = buildUpdatePayload(existing, { clearPublishedAt: true });
    expect(cleared.publishedAt).toBeNull();

    const drafted = buildUpdatePayload(existing, { status: "draft" });
    expect(drafted.publishedAt).toBeNull();

    const emptiedDraft = buildUpdatePayload(existing, {
      title: "",
      body: "",
      status: "draft",
    });
    expect(emptiedDraft).toEqual({
      title: "",
      summary: "Summary",
      body: "",
      status: "draft",
      tags: ["a", "b"],
      publishedAt: null,
    });

    expect(() => buildUpdatePayload(existing, { title: "   " })).toThrow(
      /title is required/,
    );
    expect(() => buildUpdatePayload(existing, { body: "   " })).toThrow(
      /body is required/,
    );
    expect(() => buildUpdatePayload(existing, { status: "unknown" })).toThrow(
      /invalid post status/,
    );
    expect(() =>
      buildUpdatePayload(existing, {
        hasPublishedAt: true,
        publishedAt: "bad",
      }),
    ).toThrow(/invalid publishedAt/);

    const slugUpdated = buildUpdatePayload(existing, {
      slug: "  Shared-Slug-123  ",
    });
    expect(slugUpdated.slug).toBe("shared-slug-123");
    expect(() =>
      buildUpdatePayload(existing, { slug: "bad slug!" }),
    ).toThrow(/invalid slug/);
  });

  it("merges staged draft payloads incrementally without losing previous draft edits", () => {
    const publishedPost = {
      id: "68c2e1f4a0b1c2d3e4f50009",
      slug: "live-post-09",
      title: "Live Title",
      summary: "Live Summary",
      body: "Live body",
      status: "published" as const,
      tags: ["live", "notes"],
      publishedAt: "2026-06-01T00:00:00.000Z",
      draft: {
        title: "Previously Staged Title",
        body: "Previously staged body",
        tags: ["staged", "notes"],
        publishedAt: "2026-07-01T08:00:00.000Z",
        updatedAt: "2026-12-05T10:00:00.000Z",
      },
    };

    const incremental = buildDraftPayload(publishedPost, {
      addTags: ["extra"],
      removeTags: ["notes"],
    });
    expect(incremental).toEqual({
      title: "Previously Staged Title",
      body: "Previously staged body",
      tags: ["staged", "extra"],
      publishedAt: "2026-07-01T08:00:00.000Z",
    });

    const firstStage = buildDraftPayload(
      { ...publishedPost, draft: null },
      {
        title: "  New Staged Title  ",
        hasPublishedAt: true,
        publishedAt: "2026-10-15T14:30",
      },
    );
    expect(firstStage).toEqual({
      title: "New Staged Title",
      body: "Live body",
      tags: ["live", "notes"],
      publishedAt: "2026-10-15T14:30:00.000Z",
    });

    const clearedDate = buildDraftPayload(publishedPost, {
      clearPublishedAt: true,
      tags: ["only-one"],
    });
    expect(clearedDate).toEqual({
      title: "Previously Staged Title",
      body: "Previously staged body",
      tags: ["only-one"],
      publishedAt: null,
    });

    expect(() =>
      buildDraftPayload(publishedPost, {
        hasPublishedAt: true,
        publishedAt: "not-a-date",
      }),
    ).toThrow(/invalid publishedAt/);
  });

  it("validates create payloads and maps exit codes", () => {
    expect(
      buildCreatePayload({
        title: " New ",
        body: "Body",
        status: "published",
        tags: [" x ", "x", "y"],
        publishedAt: "2026-12-05T08:00",
      }),
    ).toEqual({
      title: "New",
      summary: "",
      body: "Body",
      status: "published",
      tags: ["x", "y"],
      publishedAt: "2026-12-05T08:00:00.000Z",
    });

    expect(errorExitCode(new ApiError("AUTH_REQUIRED", "no", 401))).toBe(3);
    expect(errorExitCode(new ApiError("NOT_FOUND", "missing", 404))).toBe(4);
    expect(errorExitCode(new ApiError("CONFLICT", "stale", 409))).toBe(2);
    expect(errorExitCode(new ApiError("SERVER_ERROR", "boom", 500))).toBe(1);
    expect(errorExitCode(new Error("other"))).toBe(1);
  });
});

describe("HTTP client", () => {
  it("extracts admin_session from Set-Cookie headers", () => {
    const res = new Response("{}", {
      headers: {
        "set-cookie":
          "admin_session=admin:123.abcdef; Path=/; HttpOnly; SameSite=Strict",
      },
    });
    expect(extractAdminSessionCookie(res)).toBe("admin:123.abcdef");
  });

  it("supports Bearer auth, lazy cookie login, and 401 auto-relogin once", async () => {
    const calls: { url: string; auth?: string; cookie?: string }[] = [];
    let listAttempt = 0;

    const fetchMock: typeof globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({
        url,
        auth: headers.Authorization,
        cookie: headers.Cookie,
      });

      if (url.endsWith("/api/admin/login")) {
        return new Response('{"ok":true}', {
          status: 200,
          headers: { "set-cookie": "admin_session=fresh-cookie; Path=/" },
        });
      }

      if (url.endsWith("/api/admin/posts")) {
        listAttempt += 1;
        if (
          listAttempt === 1 &&
          headers.Cookie === "admin_session=stale-cookie"
        ) {
          return new Response('{"statusMessage":"Unauthorized"}', {
            status: 401,
          });
        }
        return new Response("[]", { status: 200 });
      }
      return new Response("{}", { status: 404 });
    });

    const onCookieUpdate = vi.fn();
    const cookieClient = createPostsClient({
      baseUrl: "http://127.0.0.1:3000",
      cookie: "stale-cookie",
      username: "admin",
      password: "secret",
      fetchImpl: fetchMock,
      onCookieUpdate,
    });

    expect(await cookieClient.listPosts()).toEqual([]);
    expect(onCookieUpdate).toHaveBeenCalledWith("fresh-cookie");
    expect(calls.map((c) => c.url)).toEqual([
      "http://127.0.0.1:3000/api/admin/posts",
      "http://127.0.0.1:3000/api/admin/login",
      "http://127.0.0.1:3000/api/admin/posts",
    ]);

    const bearerClient = createPostsClient({
      baseUrl: "https://www.mxr612.io",
      token: "api-token",
      fetchImpl: fetchMock,
    });
    expect(bearerClient.authType()).toBe("bearer");
    await bearerClient.listPosts();
    expect(calls[calls.length - 1]?.auth).toBe("Bearer api-token");
  });

  it("resolves posts by id, Base58 URL, slug, unique prefix, and flags ambiguity", async () => {
    const id1 = "68c2e1f4a0b1c2d3e4f50001";
    const id2 = "68c2e1f4a0b1c2d3e4f50002";
    const posts = [
      {
        id: id1,
        slug: "alpha-first",
        title: "A1",
        body: "b1",
        status: "draft",
      },
      {
        id: id2,
        slug: "alpha-second",
        title: "A2",
        body: "b2",
        status: "draft",
      },
    ];

    /** @type {typeof globalThis.fetch} */
    const fetchMock = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/admin/posts")) {
        return new Response(JSON.stringify(posts), { status: 200 });
      }
      if (url.endsWith(`/api/admin/posts/${id1}`)) {
        return new Response(JSON.stringify(posts[0]), { status: 200 });
      }
      return new Response('{"statusMessage":"post not found"}', {
        status: 404,
      });
    });

    const client = createPostsClient({
      baseUrl: "http://127.0.0.1:3000",
      token: "tok",
      fetchImpl: fetchMock,
    });

    expect((await client.resolvePost(id1)).id).toBe(id1);
    expect(
      (
        await client.resolvePost(
          `https://www.mxr612.io/en/blog/${encodePostId(id1)}-a1`,
        )
      ).id,
    ).toBe(id1);
    expect((await client.resolvePost("alpha-second")).id).toBe(id2);
    expect((await client.resolvePost("alpha-f")).id).toBe(id1);
    await expect(client.resolvePost("alpha-")).rejects.toMatchObject({
      code: "AMBIGUOUS_REF",
    });
    await expect(client.resolvePost("does-not-exist")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("validates image size and magic bytes before uploading", async () => {
    const dir = await makeTempDir();
    const validPng = path.join(dir, "ok.png");
    const badFile = path.join(dir, "evil.png");
    const hugeFile = path.join(dir, "huge.png");

    await writeFile(
      validPng,
      Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
    );
    await writeFile(badFile, "<html>not png</html>", "utf8");
    await writeFile(hugeFile, Buffer.alloc(MAX_IMAGE_BYTES + 1));

    /** @type {typeof globalThis.fetch} */
    const fetchMock = vi.fn(async (_input, init) => {
      expect(init?.body).toBeInstanceOf(FormData);
      return new Response(JSON.stringify({ url: "/uploads/123.png" }), {
        status: 200,
      });
    });

    const client = createPostsClient({
      baseUrl: "http://127.0.0.1:3000",
      token: "tok",
      fetchImpl: fetchMock,
    });

    expect(await client.uploadImage(validPng)).toEqual({
      url: "/uploads/123.png",
    });
    await expect(client.uploadImage(badFile)).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      status: 415,
    });
    await expect(client.uploadImage(hugeFile)).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      status: 413,
    });
    await expect(
      client.uploadImage(path.join(dir, "missing.png")),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });

    const emptyFile = path.join(dir, "empty.png");
    await writeFile(emptyFile, Buffer.alloc(0));
    await expect(client.uploadImage(emptyFile)).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
  });

  it("maps HTTP errors, network failures, lazy login, logout, and create validation errors", async () => {
    expect(
      buildCreatePayload({ title: "", body: "", status: "draft" }),
    ).toEqual({
      title: "",
      summary: "",
      body: "",
      status: "draft",
      tags: [],
      publishedAt: null,
    });
    expect(
      buildCreatePayload({
        title: "Shared",
        body: "Body",
        status: "draft",
        slug: "  Taste-In-AI-1234abcd ",
      }),
    ).toEqual({
      title: "Shared",
      summary: "",
      body: "Body",
      status: "draft",
      tags: [],
      slug: "taste-in-ai-1234abcd",
      publishedAt: null,
    });
    expect(() =>
      buildCreatePayload({
        title: "Shared",
        body: "Body",
        status: "draft",
        slug: "not valid!",
      }),
    ).toThrow(/invalid slug/);

    expect(() =>
      buildCreatePayload({ title: "", body: "b", status: "published" }),
    ).toThrow(/title is required/);
    expect(() =>
      buildCreatePayload({ title: "t", body: "", status: "published" }),
    ).toThrow(/body is required/);
    expect(() =>
      buildCreatePayload({ title: "t", body: "b", status: "bad" }),
    ).toThrow(/invalid post status/);
    expect(() =>
      buildCreatePayload({
        title: "t",
        body: "b",
        status: "published",
        publishedAt: "bad",
      }),
    ).toThrow(/invalid publishedAt/);

    const updatedNullDate = buildUpdatePayload(
      {
        title: "T",
        body: "B",
        status: "published",
        publishedAt: "2026-01-01T00:00:00.000Z",
      },
      { hasPublishedAt: true, publishedAt: "" },
    );
    expect(updatedNullDate.publishedAt).toBeNull();

    expect(() =>
      buildCreatePayload({ title: "", body: "b", status: "hidden" }),
    ).toThrow(/title is required/);
    expect(
      buildCreatePayload({
        title: "Unlisted",
        body: "Secret notes",
        status: "hidden",
        publishedAt: "2026-12-06T01:00:00.000Z",
      }),
    ).toEqual({
      title: "Unlisted",
      summary: "",
      body: "Secret notes",
      status: "hidden",
      tags: [],
      publishedAt: "2026-12-06T01:00:00.000Z",
    });
    expect(
      buildUpdatePayload(
        {
          title: "Pub",
          body: "Body",
          status: "published",
          publishedAt: "2026-11-01T00:00:00.000Z",
        },
        { status: "hidden" },
      ),
    ).toMatchObject({
      status: "hidden",
      publishedAt: "2026-11-01T00:00:00.000Z",
    });

    // excludeFromRss handling: omit when unset, preserve true on partial update, allow explicit false, reject non-bool
    expect(
      buildCreatePayload({
        title: "No RSS",
        body: "Still in lists",
        status: "published",
        excludeFromRss: true,
        publishedAt: "2026-12-06T01:00:00.000Z",
      }),
    ).toEqual({
      title: "No RSS",
      summary: "",
      body: "Still in lists",
      status: "published",
      excludeFromRss: true,
      tags: [],
      publishedAt: "2026-12-06T01:00:00.000Z",
    });
    expect(
      buildUpdatePayload(
        {
          title: "No RSS",
          body: "Still in lists",
          status: "published",
          excludeFromRss: true,
          publishedAt: "2026-11-01T00:00:00.000Z",
        },
        { title: "Renamed" },
      ),
    ).toMatchObject({
      title: "Renamed",
      excludeFromRss: true,
    });
    expect(
      buildUpdatePayload(
        {
          title: "No RSS",
          body: "Still in lists",
          status: "published",
          excludeFromRss: true,
          publishedAt: "2026-11-01T00:00:00.000Z",
        },
        { excludeFromRss: false },
      ),
    ).toMatchObject({
      excludeFromRss: false,
    });
    expect(() =>
      buildCreatePayload({
        title: "Bad",
        body: "Body",
        status: "published",
        excludeFromRss: "yes",
      }),
    ).toThrow(/invalid excludeFromRss/);

    const noCredClient = createPostsClient({
      baseUrl: "http://127.0.0.1:3000",
      fetchImpl: vi.fn(),
    });
    expect(noCredClient.authType()).toBe("none");
    await expect(noCredClient.listPosts()).rejects.toMatchObject({
      code: "AUTH_REQUIRED",
    });
    await expect(noCredClient.login("admin", "")).rejects.toMatchObject({
      code: "AUTH_REQUIRED",
    });

    const missingCookieClient = createPostsClient({
      baseUrl: "http://127.0.0.1:3000",
      username: "admin",
      password: "pw",
      fetchImpl: vi.fn(
        async () => new Response('{"ok":true}', { status: 200 }),
      ),
    });
    await expect(missingCookieClient.listPosts()).rejects.toMatchObject({
      code: "SERVER_ERROR",
    });

    const rateLimited = createPostsClient({
      baseUrl: "http://127.0.0.1:3000",
      token: "t",
      fetchImpl: vi.fn(
        async () =>
          new Response('{"statusMessage":"slow down"}', { status: 429 }),
      ),
    });
    await expect(rateLimited.listPosts()).rejects.toMatchObject({
      code: "RATE_LIMITED",
      status: 429,
    });

    const serverErr = createPostsClient({
      baseUrl: "http://127.0.0.1:3000",
      token: "t",
      fetchImpl: vi.fn(async () => new Response("not json", { status: 502 })),
    });
    await expect(serverErr.listPosts()).rejects.toMatchObject({
      code: "SERVER_ERROR",
      status: 502,
    });

    const networkErr = createPostsClient({
      baseUrl: "http://127.0.0.1:3000",
      token: "t",
      fetchImpl: vi.fn(async () => {
        throw new Error("ECONNREFUSED");
      }),
    });
    await expect(networkErr.listPosts()).rejects.toMatchObject({
      code: "NETWORK_ERROR",
    });

    const lazyClient = createPostsClient({
      baseUrl: "http://127.0.0.1:3000",
      username: "admin",
      password: "pw",
      fetchImpl: vi.fn(async (input) => {
        const u = String(input);
        if (u.endsWith("/login")) {
          return new Response('{"ok":true}', {
            status: 200,
            headers: { "set-cookie": "admin_session=c1; Path=/" },
          });
        }
        return new Response('{"ok":true}', { status: 200 });
      }),
    });
    await lazyClient.listPosts();
    expect(lazyClient.authType()).toBe("cookie");
    await lazyClient.logout();
    expect(lazyClient.authType()).toBe("credentials");
  });

  it("supports comments and links admin endpoints plus default config posts dir", async () => {
    const dir = await makeTempDir();
    const cfgPath = path.join(dir, "config.json");

    await writeConfig(cfgPath, {
      sites: {},
    });

    const loaded = await readConfig(cfgPath);
    expect(loaded).toEqual({ sites: {} });

    expect(defaultWorkspaceDir({ POST_CLI_CONFIG: cfgPath })).toBe(
      path.join(dir, "posts"),
    );
    expect(
      defaultWorkspaceDir({ POST_CLI_WORKSPACE: path.join(dir, "env-posts") }),
    ).toBe(path.join(dir, "env-posts"));
    expect(
      await resolveWorkspaceDir({
        options: { config: cfgPath },
        env: {},
        cwd: dir,
      }),
    ).toBe(path.join(dir, "posts"));
    expect(
      await resolveWorkspaceDir({
        options: { dir: "override" },
        env: {},
        cwd: dir,
      }),
    ).toBe(path.join(dir, "override"));
    expect(
      defaultBridgeFilePath({ POST_CLI_BRIDGE_FILE: path.join(dir, "b.json") }),
    ).toBe(path.join(dir, "b.json"));

    const calls: { method: string; url: string }[] = [];
    const client = createPostsClient({
      baseUrl: "https://www.mxr612.io",
      token: "tok",
      fetchImpl: vi.fn(async (input, init) => {
        const u = new URL(String(input));
        calls.push({
          method: init?.method ?? "GET",
          url: u.pathname + u.search,
        });
        return new Response(JSON.stringify({ ok: true, items: [] }), {
          status: 200,
        });
      }),
    });

    await client.savePostDraft("p1", { title: "Draft T", body: "Draft B" });
    await client.discardPostDraft("p1");
    await client.listComments();
    await client.listComments({ page: 2, status: "pending" });
    await client.listComments({ status: "all" });
    await client.listComments({ status: "pending,rejected" });
    await client.moderateComment("c1", { status: "approved", reply: "hi" });
    await client.listCommentSpamRules();
    await client.createCommentSpamRule({
      kind: "domain",
      value: "cmy.homes",
      applyExisting: true,
    });
    await client.deleteCommentSpamRule("r1");
    await client.listLinks();
    await client.createLink({ name: "L", url: "https://l.test" });
    await client.updateLink("l1", { name: "L2" });
    await client.deleteLink("l1");

    expect(calls).toEqual([
      { method: "PUT", url: "/api/admin/posts/p1/draft" },
      { method: "DELETE", url: "/api/admin/posts/p1/draft" },
      { method: "GET", url: "/api/admin/comments?page=1" },
      { method: "GET", url: "/api/admin/comments?page=2&status=pending" },
      { method: "GET", url: "/api/admin/comments?page=1&status=all" },
      {
        method: "GET",
        url: "/api/admin/comments?page=1&status=pending%2Crejected",
      },
      { method: "PATCH", url: "/api/admin/comments/c1" },
      { method: "GET", url: "/api/admin/comment-spam-rules" },
      { method: "POST", url: "/api/admin/comment-spam-rules" },
      { method: "DELETE", url: "/api/admin/comment-spam-rules/r1" },
      { method: "GET", url: "/api/admin/links" },
      { method: "POST", url: "/api/admin/links" },
      { method: "PUT", url: "/api/admin/links/l1" },
      { method: "DELETE", url: "/api/admin/links/l1" },
    ]);
  });

  it("isolates plaintext workspace directories deterministically per site and username", async () => {
    const dir = await makeTempDir();
    const cfgPath = path.join(dir, "config.json");

    expect(accountWorkspaceKey("https://www.mxr612.io/", "Admin")).toBe(
      accountWorkspaceKey("https://www.mxr612.io", "admin"),
    );
    expect(accountWorkspaceKey("https://www.mxr612.io", "alice")).not.toBe(
      accountWorkspaceKey("https://www.mxr612.io", "bob"),
    );
    expect(accountWorkspaceKey("https://www.mxr612.io", "admin")).not.toBe(
      accountWorkspaceKey("http://127.0.0.1:3000", "admin"),
    );

    const rootDir = await resolveWorkspaceDir({
      options: { config: cfgPath },
      env: {},
      cwd: dir,
    });
    const adminDir = await resolveAccountWorkspaceDir({
      baseUrl: "https://www.mxr612.io/",
      username: "Admin",
      options: { config: cfgPath },
      env: {},
      cwd: dir,
    });
    const sameAdminDir = await resolveAccountWorkspaceDir({
      baseUrl: "https://www.mxr612.io",
      username: "admin",
      options: { config: cfgPath },
      env: {},
      cwd: dir,
    });
    const bobDir = await resolveAccountWorkspaceDir({
      baseUrl: "https://www.mxr612.io",
      username: "bob",
      options: { config: cfgPath },
      env: {},
      cwd: dir,
    });
    const localAdminDir = await resolveAccountWorkspaceDir({
      baseUrl: "http://127.0.0.1:3000",
      username: "admin",
      options: { config: cfgPath },
      env: {},
      cwd: dir,
    });

    expect(adminDir).toBe(sameAdminDir);
    expect(path.dirname(adminDir)).toBe(rootDir);
    expect(new Set([adminDir, bobDir, localAdminDir]).size).toBe(3);
  });

  it("probes target site availability without consuming login attempts", async () => {
    await expect(
      probeSite(
        "http://127.0.0.1:3000/",
        vi.fn(async () => new Response(null, { status: 401 })),
      ),
    ).resolves.toEqual({ ok: true, baseUrl: "http://127.0.0.1:3000" });

    await expect(
      probeSite(
        "https://www.mxr612.io",
        vi.fn(async () => new Response("{}", { status: 200 })),
      ),
    ).resolves.toEqual({ ok: true, baseUrl: "https://www.mxr612.io" });

    await expect(
      probeSite(
        "https://www.mxr612.io",
        vi.fn(async () => new Response("not found", { status: 404 })),
      ),
    ).rejects.toMatchObject({ code: "SERVER_ERROR", status: 404 });

    await expect(
      probeSite(
        "https://www.mxr612.io",
        vi.fn(async () => {
          throw new Error("ECONNREFUSED");
        }),
      ),
    ).rejects.toMatchObject({ code: "NETWORK_ERROR" });

    await expect(probeSite("ftp://invalid.example.com")).rejects.toThrow(
      /Unsupported URL protocol/,
    );
  });

  it("tracks X-Mxr612 version headers and requests CLI manifest & bundle endpoints", async () => {
    const manifestData = {
      version: "1.2.0",
      protocolVersion: 2,
      minCliVersion: "1.0.0",
      capabilities: ["cli.bundle"],
      bundleSha256: "a".repeat(64),
      skillSha256: "b".repeat(64),
      files: [],
    };
    const bundleData = {
      ...manifestData,
      files: [
        {
          path: "bin/mxr612.mjs",
          sha256: "c".repeat(64),
          size: 4,
          executable: true,
          contentBase64: "abcd",
        },
      ],
    };

    const calls: string[] = [];
    const fetchMock: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
      expect((init?.headers as Record<string, string>)?.Authorization).toBe(
        "Bearer tok-123",
      );
      const headers = {
        "Content-Type": "application/json",
        "X-Mxr612-Cli-Version": "1.2.0",
        "X-Mxr612-Min-Cli-Version": "1.0.0",
        "X-Mxr612-Protocol-Version": "2",
      };
      if (url.pathname === "/api/admin/cli/manifest") {
        return new Response(JSON.stringify(manifestData), {
          status: 200,
          headers,
        });
      }
      if (url.pathname === "/api/admin/cli/bundle") {
        return new Response(JSON.stringify(bundleData), {
          status: 200,
          headers,
        });
      }
      return new Response(JSON.stringify([]), { status: 200, headers });
    };

    const client = createPostsClient({
      baseUrl: "https://www.mxr612.io",
      token: "tok-123",
      fetchImpl: fetchMock,
    });
    expect(client.serverVersionInfo()).toBeNull();

    await client.listPosts();
    expect(client.serverVersionInfo()).toEqual({
      cliVersion: "1.2.0",
      minCliVersion: "1.0.0",
      protocolVersion: 2,
    });

    await expect(client.getCliManifest()).resolves.toEqual(manifestData);
    await expect(client.getCliBundle()).resolves.toEqual(bundleData);
    expect(calls).toEqual([
      "GET /api/admin/posts",
      "GET /api/admin/cli/manifest",
      "GET /api/admin/cli/bundle",
    ]);
  });

  it("normalizes and persists Desktop Studio theme preferences with system default", async () => {
    expect(THEME_PREFERENCES).toEqual(["system", "light", "dark"]);
    expect(normalizeThemePreference(undefined)).toBe("system");
    expect(normalizeThemePreference("sepia")).toBe("system");
    expect(normalizeThemePreference(" DARK ")).toBe("dark");
    expect(normalizeThemePreference("light")).toBe("light");

    const dir = await makeTempDir();
    const cfgPath = path.join(dir, "config.json");
    const prefsPath = defaultPreferencesPath({ POST_CLI_CONFIG: cfgPath });
    expect(prefsPath).toBe(path.join(dir, "studio-preferences.json"));

    // Missing file defaults to "system"
    expect(await readStudioPreferences(prefsPath)).toEqual({ theme: "system" });

    // Persist "dark", preserve extra keys, and allow subsequent updates
    await writeFile(
      prefsPath,
      JSON.stringify({ customFlag: 42, theme: "bogus" }),
      "utf8",
    );
    expect(await readStudioPreferences(prefsPath)).toEqual({
      customFlag: 42,
      theme: "system",
    });

    await writeStudioPreferences(prefsPath, { theme: "dark" });
    expect(await readStudioPreferences(prefsPath)).toEqual({
      customFlag: 42,
      theme: "dark",
    });

    await writeStudioPreferences(prefsPath, { theme: "light" });
    expect(await readStudioPreferences(prefsPath)).toEqual({
      customFlag: 42,
      theme: "light",
    });

    await writeStudioPreferences(prefsPath, { theme: "system" });
    expect(await readStudioPreferences(prefsPath)).toEqual({
      customFlag: 42,
      theme: "system",
    });

    // Corrupt JSON falls back cleanly to "system"
    await writeFile(prefsPath, "{not-valid-json", "utf8");
    expect(await readStudioPreferences(prefsPath)).toEqual({ theme: "system" });
  });

  it("supports backup admin endpoints including binary download and 401 cookie retry", async () => {
    const calls: string[] = [];
    let cookieRefreshCount = 0;
    const payloadBytes = Buffer.from("gzip-binary-payload", "utf8");

    const client = createPostsClient({
      baseUrl: "https://www.mxr612.io",
      username: "admin",
      password: "pw",
      cookie: "stale-cookie",
      fetchImpl: vi.fn(async (input, init) => {
        const u = new URL(String(input));
        const method = init?.method ?? "GET";
        const headers = (init?.headers ?? {}) as Record<string, string>;
        calls.push(`${method} ${u.pathname}`);

        if (u.pathname === "/api/admin/login" && method === "POST") {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: {
              "set-cookie": "admin_session=fresh-cookie; Path=/; HttpOnly",
            },
          });
        }

        if (headers.Cookie !== "admin_session=fresh-cookie") {
          return new Response(
            JSON.stringify({ statusMessage: "Unauthorized" }),
            {
              status: 401,
            },
          );
        }

        if (u.pathname === "/api/admin/backups" && method === "GET") {
          return new Response(JSON.stringify({ configured: true, items: [] }), {
            status: 200,
          });
        }
        if (u.pathname === "/api/admin/backups" && method === "POST") {
          return new Response(
            JSON.stringify({ ok: true, backup: { name: "b1.json.gz" } }),
            { status: 200 },
          );
        }
        if (
          u.pathname ===
            "/api/admin/backups/mxr612-backup-2026-12-06T03-00-00-000Z.json.gz" &&
          method === "GET"
        ) {
          expect(headers.Accept).toContain("application/gzip");
          return new Response(payloadBytes, {
            status: 200,
            headers: { "content-type": "application/gzip" },
          });
        }
        if (
          u.pathname ===
            "/api/admin/backups/mxr612-backup-2026-12-06T03-00-00-000Z.json.gz" &&
          method === "DELETE"
        ) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (
          u.pathname ===
            "/api/admin/backups/mxr612-backup-2026-12-06T03-00-00-000Z.json.gz/restore" &&
          method === "POST"
        ) {
          return new Response(JSON.stringify({ ok: true, dryRun: true }), {
            status: 200,
          });
        }
        return new Response("not found", { status: 404 });
      }),
      onCookieUpdate: () => {
        cookieRefreshCount += 1;
      },
    });

    const archiveName = "mxr612-backup-2026-12-06T03-00-00-000Z.json.gz";
    const downloaded = await client.downloadBackup(archiveName);
    expect(cookieRefreshCount).toBe(1);
    expect(downloaded.contentType).toBe("application/gzip");
    expect(Buffer.compare(downloaded.buffer, payloadBytes)).toBe(0);

    await expect(client.listBackups()).resolves.toMatchObject({
      configured: true,
    });
    await expect(client.createBackup()).resolves.toMatchObject({ ok: true });
    await expect(
      client.restoreBackup(archiveName, { dryRun: true }),
    ).resolves.toMatchObject({ ok: true, dryRun: true });
    await expect(client.deleteBackup(archiveName)).resolves.toMatchObject({
      ok: true,
    });

    expect(calls).toEqual([
      `GET /api/admin/backups/${archiveName}`,
      "POST /api/admin/login",
      `GET /api/admin/backups/${archiveName}`,
      "GET /api/admin/backups",
      "POST /api/admin/backups",
      `POST /api/admin/backups/${archiveName}/restore`,
      `DELETE /api/admin/backups/${archiveName}`,
    ]);
  });

  it("supports multi-site aliases (including Chinese/Unicode), ref resolution, immutable config updates, and connection targeting", async () => {
    expect(normalizeSiteAlias(undefined)).toBeUndefined();
    expect(normalizeSiteAlias("   ")).toBeUndefined();
    expect(normalizeSiteAlias(" prod-1.uk ")).toBe("prod-1.uk");
    expect(normalizeSiteAlias("  心尺官网  ")).toBe("心尺官网");
    expect(normalizeSiteAlias("个人   博客")).toBe("个人 博客");
    expect(normalizeSiteAlias("文枢·测试 (正式)")).toBe("文枢·测试 (正式)");
    expect(normalizeSiteAlias("e\u0301")).toBe("\u00e9");
    expect(() => normalizeSiteAlias("-bad")).toThrow(/cannot start with "-"/);
    expect(() => normalizeSiteAlias("https://a.com")).toThrow(
      /cannot contain ":\/\/"/,
    );
    expect(() => normalizeSiteAlias("line1\nline2")).toThrow(
      /control characters/,
    );
    expect(() => normalizeSiteAlias("中".repeat(41))).toThrow(/at most 40/);

    expect(siteHostLabel("https://www.mxr612.io")).toBe("mxr612.io");
    expect(siteHostLabel("http://127.0.0.1:3000")).toBe("127.0.0.1:3000");
    expect(siteHostLabel("https://example.com/blog/")).toBe("example.com/blog");
    expect(siteDisplayName("https://www.mxr612.io", "prod")).toBe("prod");
    expect(siteDisplayName("https://www.mxr612.io", "个人博客")).toBe("个人博客");
    expect(siteDisplayName("https://www.mxr612.io", null)).toBe("mxr612.io");

    let config: StoredCliConfig = { sites: {} };
    const addProd = upsertSiteConfig(
      config,
      "https://www.mxr612.io/",
      { token: "tok-prod", updatedAt: "2026-12-06T00:00:00Z" },
      { alias: "prod" },
    );
    config = addProd.config;
    expect(addProd.url).toBe("https://www.mxr612.io");
    expect(addProd.alias).toBe("prod");
    expect(Object.keys(config.sites)).toEqual(["https://www.mxr612.io"]);

    // Single saved site auto-resolves without --site or POST_CLI_SITE
    const singleDir = await makeTempDir();
    const singleCfgPath = path.join(singleDir, "single.json");
    await writeConfig(singleCfgPath, config);
    const autoSingle = await resolveConnection({
      options: { config: singleCfgPath },
      env: {},
      cwd: singleDir,
    });
    expect(autoSingle.baseUrl).toBe("https://www.mxr612.io");
    expect(autoSingle.siteAlias).toBe("prod");
    expect(autoSingle.token).toBe("tok-prod");

    // Adding a second site leaves only explicit target sites in config (no defaultUrl)
    const addLocal = upsertSiteConfig(
      config,
      "http://127.0.0.1:3000",
      {
        cookie: "sess-1",
        username: "admin",
        updatedAt: "2026-12-06T01:00:00Z",
      },
      { alias: "local" },
    );
    config = addLocal.config;
    expect("defaultUrl" in config).toBe(false);

    // Re-login without alias preserves existing alias and clears stale cookie on token save
    const reloginLocal = upsertSiteConfig(
      config,
      "http://127.0.0.1:3000",
      { token: "tok-local", updatedAt: "2026-12-06T02:00:00Z" },
    );
    config = reloginLocal.config;
    expect(config.sites["http://127.0.0.1:3000"]).toEqual({
      alias: "local",
      token: "tok-local",
      updatedAt: "2026-12-06T02:00:00Z",
    });

    // Duplicate alias fails (case-insensitive)
    expect(() =>
      assertUniqueAlias(config.sites, "PROD", "http://127.0.0.1:3000"),
    ).toThrow(/already assigned/);

    // Reference resolution by alias, URL, host, and ambiguity
    expect(resolveSiteRef("PROD", config)).toMatchObject({
      url: "https://www.mxr612.io",
      matchedBy: "alias",
    });
    expect(resolveSiteRef("mxr612.io", config)).toMatchObject({
      url: "https://www.mxr612.io",
      matchedBy: "host",
    });
    expect(resolveSiteRef("127.0.0.1:3000", config)).toMatchObject({
      url: "http://127.0.0.1:3000",
      matchedBy: "host",
    });
    expect(
      resolveSiteRef("https://new.example.com/", config, {
        requireSaved: false,
      }),
    ).toMatchObject({
      url: "https://new.example.com",
      creds: undefined,
      matchedBy: "url",
    });
    expect(() =>
      resolveSiteRef("https://new.example.com", config, { requireSaved: true }),
    ).toThrow(/not saved in config/);
    expect(() => resolveSiteRef("missing", config)).toThrow(/Unknown site/);

    const addSecondLocal = upsertSiteConfig(
      config,
      "http://127.0.0.1:4000",
      { token: "tok-4000" },
      { alias: "local4000" },
    );
    config = addSecondLocal.config;
    expect(() => resolveSiteRef("127.0.0.1", config)).toThrow(/Ambiguous site/);

    expect(listSavedSites(config)).toHaveLength(3);

    // Rename & clear alias (including Chinese/Unicode) and remove site
    const renamedCn = renameSiteAlias(config, "local4000", "心尺 测试站");
    expect(renamedCn.alias).toBe("心尺 测试站");
    expect(findSiteByAlias(renamedCn.config.sites, "心尺 测试站")?.url).toBe(
      "http://127.0.0.1:4000",
    );
    expect(resolveSiteRef("心尺 测试站", renamedCn.config)).toMatchObject({
      url: "http://127.0.0.1:4000",
      matchedBy: "alias",
    });
    expect(() =>
      assertUniqueAlias(renamedCn.config.sites, "心尺  测试站", "https://www.mxr612.io"),
    ).toThrow(/already assigned/);

    const renamed = renameSiteAlias(renamedCn.config, "心尺 测试站", "dev");
    expect(renamed.alias).toBe("dev");
    expect(renamed.previousAlias).toBe("心尺 测试站");
    config = renamed.config;

    const removedDev = removeSiteConfig(config, "dev");
    expect(removedDev.removedUrl).toBe("http://127.0.0.1:4000");
    expect(removedDev.removedAlias).toBe("dev");
    config = removedDev.config;

    // Multi-site config requires explicit --site/--url/POST_CLI_SITE when omitted
    const dir = await makeTempDir();
    const cfgPath = path.join(dir, "config.json");
    await writeConfig(cfgPath, config);

    await expect(
      resolveConnection({
        options: { config: cfgPath },
        env: {},
        cwd: dir,
      }),
    ).rejects.toMatchObject({
      code: "USAGE_ERROR",
      status: 400,
      message: expect.stringContaining("Multiple sites are configured"),
    });

    const byFlag = await resolveConnection({
      options: { site: "local", config: cfgPath },
      env: { POST_CLI_SITE: "prod" },
      cwd: dir,
    });
    expect(byFlag.baseUrl).toBe("http://127.0.0.1:3000");
    expect(byFlag.siteAlias).toBe("local");
    expect(byFlag.token).toBe("tok-local");

    const byEnv = await resolveConnection({
      options: { config: cfgPath },
      env: { POST_CLI_SITE: "prod" },
      cwd: dir,
    });
    expect(byEnv.baseUrl).toBe("https://www.mxr612.io");
    expect(byEnv.siteAlias).toBe("prod");
    expect(byEnv.token).toBe("tok-prod");

    await expect(
      resolveConnection({
        options: {
          site: "prod",
          url: "http://127.0.0.1:3000",
          config: cfgPath,
        },
        env: {},
        cwd: dir,
      }),
    ).rejects.toMatchObject({ code: "USAGE_ERROR" });
  });

  it("resolves, persists, and verifies per-site module features cleanly", async () => {
    expect(
      normalizePartialSiteFeatures({
        posts: false,
        comments: "nope",
        unknown: true,
      }),
    ).toEqual({ posts: false });
    expect(normalizePartialSiteFeatures({ unknown: true })).toBeUndefined();

    expect(parseSiteFeatureList("posts, Links ,posts")).toEqual([
      "posts",
      "links",
    ]);
    expect(() => parseSiteFeatureList("posts,bogus")).toThrow(
      /Unknown feature/,
    );

    expect(
      resolveEffectiveSiteFeatures(
        { posts: false, comments: true, links: false },
        { links: true },
      ),
    ).toEqual({ posts: false, comments: true, links: true });

    let config: StoredCliConfig = {
      sites: {},
    };
    config = upsertSiteConfig(
      config,
      "https://links-only.example.com",
      { token: "tok", detectedFeatures: { posts: false, comments: false } },
      { alias: "links" },
    ).config;

    // Login/token refresh preserves detectedFeatures & local overrides
    const overridden = updateSiteFeatures(config, "links", { comments: true });
    expect(overridden.features).toEqual({
      posts: false,
      comments: true,
      links: true,
    });
    config = overridden.config;

    const refreshed = upsertSiteConfig(
      config,
      "https://links-only.example.com",
      {
        token: "tok-2",
      },
    ).config;
    expect(refreshed.sites["https://links-only.example.com"]?.features).toEqual(
      {
        comments: true,
      },
    );
    expect(
      refreshed.sites["https://links-only.example.com"]?.detectedFeatures,
    ).toEqual({ posts: false, comments: false });

    const reset = updateSiteFeatures(refreshed, "links", null, {
      mode: "override",
    });
    expect(reset.featureOverrides).toBeNull();
    expect(reset.features).toEqual({
      posts: false,
      comments: false,
      links: true,
    });

    const dir = await makeTempDir();
    const cfgPath = path.join(dir, "config.json");
    await writeConfig(cfgPath, reset.config);
    const reread = await readConfig(cfgPath);
    expect(
      reread.sites["https://links-only.example.com"]?.detectedFeatures,
    ).toEqual({ posts: false, comments: false });

    // verifyAdminConnection skips /api/admin/posts when manifest declares posts: false
    const seenPaths: string[] = [];
    const manifestNoPostsClient = createPostsClient({
      baseUrl: "https://links-only.example.com",
      token: "tok-2",
      fetchImpl: async (input) => {
        const u = new URL(String(input));
        seenPaths.push(u.pathname);
        if (u.pathname === "/api/admin/cli/manifest") {
          return new Response(
            JSON.stringify({
              version: "1.2.0",
              protocolVersion: 2,
              minCliVersion: "1.0.0",
              capabilities: ["cli.siteFeatures"],
              features: { posts: false, comments: false, links: true },
              bundleSha256: "a".repeat(64),
              skillSha256: "b".repeat(64),
              files: [],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ statusMessage: "unexpected" }), {
          status: 500,
        });
      },
    });
    const verifiedNoPosts = await verifyAdminConnection(manifestNoPostsClient);
    expect(verifiedNoPosts.postCount).toBeNull();
    expect(verifiedNoPosts.features).toEqual({
      posts: false,
      comments: false,
      links: true,
    });
    expect(seenPaths).toEqual(["/api/admin/cli/manifest"]);

    // Older 404 manifest falls back cleanly to enabled endpoint
    const fallbackPaths: string[] = [];
    const legacyLinksOnlyClient = createPostsClient({
      baseUrl: "https://legacy.example.com",
      token: "tok-legacy",
      fetchImpl: async (input) => {
        const u = new URL(String(input));
        fallbackPaths.push(u.pathname);
        if (u.pathname === "/api/admin/cli/manifest") {
          return new Response("Not found", { status: 404 });
        }
        if (u.pathname === "/api/admin/links") {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response("Not found", { status: 404 });
      },
    });
    const legacyVerified = await verifyAdminConnection(legacyLinksOnlyClient, {
      featureOverrides: { posts: false, comments: false, links: true },
    });
    expect(legacyVerified.manifest).toBeNull();
    expect(legacyVerified.postCount).toBeNull();
    expect(fallbackPaths).toEqual([
      "/api/admin/cli/manifest",
      "/api/admin/links",
    ]);
  });

  it("captures sliding session cookie refresh cleanly and guards config updates", async () => {
    // 1. extractAdminSessionCookie ignores Max-Age=0 / negative / empty cookies
    expect(
      extractAdminSessionCookie(
        new Response(null, {
          headers: {
            "set-cookie":
              "admin_session=cleared-token; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0",
          },
        }),
      ),
    ).toBeNull();
    expect(
      extractAdminSessionCookie(
        new Response(null, {
          headers: {
            "set-cookie":
              "admin_session=old; Max-Age=-1; Path=/, admin_session=admin:2000.abcdef; Path=/; Max-Age=604800",
          },
        }),
      ),
    ).toBe("admin:2000.abcdef");

    // 2. extractSessionCookieIssuedAt & isNewerSessionCookie
    const hexSig = "a".repeat(64);
    expect(extractSessionCookieIssuedAt(`admin:1797000000.${hexSig}`)).toBe(
      1797000000,
    );
    expect(
      extractSessionCookieIssuedAt(encodeURIComponent(`admin:1797000000123.${hexSig}`)),
    ).toBe(1797000000123);
    expect(extractSessionCookieIssuedAt("invalid-token")).toBeNull();

    expect(
      isNewerSessionCookie(`admin:2000.${hexSig}`, `admin:1000.${hexSig}`),
    ).toBe(true);
    expect(
      isNewerSessionCookie(`admin:1000.${hexSig}`, `admin:2000.${hexSig}`),
    ).toBe(false);
    expect(
      isNewerSessionCookie(`admin:1000.${hexSig}`, `admin:1000.${hexSig}`),
    ).toBe(false);
    // Scale change (seconds -> ms) is allowed
    expect(
      isNewerSessionCookie(
        `admin:1797000000000.${hexSig}`,
        `admin:1797000000.${hexSig}`,
      ),
    ).toBe(true);

    // 3. applySiteCookieUpdate guards on reason === "refresh"
    const siteUrl = "https://example.com";
    const baseCfg = {
      sites: {
        [siteUrl]: {
          alias: "prod",
          cookie: `admin:1000.${hexSig}`,
          username: "admin",
          updatedAt: "2026-12-01T00:00:00.000Z",
          features: { posts: true, comments: true, links: false },
        },
        "https://token-site.com": {
          token: "tok-123",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
        "https://cleared-site.com": {
          username: "admin",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      },
    };

    expect(
      applySiteCookieUpdate(baseCfg, "https://removed.com", `admin:2000.${hexSig}`, {
        reason: "refresh",
      }).changed,
    ).toBe(false);
    expect(
      applySiteCookieUpdate(baseCfg, "https://token-site.com", `admin:2000.${hexSig}`, {
        reason: "refresh",
      }).changed,
    ).toBe(false);
    expect(
      applySiteCookieUpdate(baseCfg, "https://cleared-site.com", `admin:2000.${hexSig}`, {
        reason: "refresh",
      }).changed,
    ).toBe(false);
    expect(
      applySiteCookieUpdate(baseCfg, siteUrl, `admin:900.${hexSig}`, {
        reason: "refresh",
      }).changed,
    ).toBe(false);

    const refreshedCfg = applySiteCookieUpdate(
      baseCfg,
      siteUrl,
      `admin:2000.${hexSig}`,
      { reason: "refresh", username: "admin", nowIso: "2026-12-16T00:00:00.000Z" },
    );
    expect(refreshedCfg.changed).toBe(true);
    expect(refreshedCfg.config.sites[siteUrl]).toEqual({
      alias: "prod",
      cookie: `admin:2000.${hexSig}`,
      username: "admin",
      updatedAt: "2026-12-16T00:00:00.000Z",
      features: { posts: true, comments: true, links: false },
    });

    // 4. createPostsClient updates in-memory cookie, calls onCookieRefresh, ignores stale, and swallows persistence errors
    const seenCookies: string[] = [];
    let callCount = 0;
    const onCookieRefresh = vi
      .fn()
      .mockRejectedValueOnce(new Error("disk write failed"))
      .mockResolvedValue(undefined);
    const onCookieUpdate = vi.fn();

    const refreshClient = createPostsClient({
      baseUrl: siteUrl,
      cookie: `admin:1000.${hexSig}`,
      onCookieUpdate,
      onCookieRefresh,
      fetchImpl: async (_input, init) => {
        callCount += 1;
        const headers = (init?.headers ?? {}) as Record<string, string>;
        seenCookies.push(headers.Cookie ?? "");
        if (callCount === 1) {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: {
              "content-type": "application/json",
              "set-cookie": `admin_session=admin:2000.${hexSig}; Path=/; HttpOnly`,
            },
          });
        }
        if (callCount === 2) {
          // Out-of-order older cookie must be ignored
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: {
              "content-type": "application/json",
              "set-cookie": `admin_session=admin:1500.${hexSig}; Path=/; HttpOnly`,
            },
          });
        }
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });

    await expect(refreshClient.listPosts()).resolves.toEqual([]);
    await expect(refreshClient.listPosts()).resolves.toEqual([]);
    await expect(refreshClient.listPosts()).resolves.toEqual([]);
    expect(seenCookies).toEqual([
      `admin_session=admin:1000.${hexSig}`,
      `admin_session=admin:2000.${hexSig}`,
      `admin_session=admin:2000.${hexSig}`,
    ]);
    expect(onCookieRefresh).toHaveBeenCalledTimes(1);
    expect(onCookieRefresh).toHaveBeenCalledWith(`admin:2000.${hexSig}`);
    expect(onCookieUpdate).not.toHaveBeenCalled();

    // 5. Fallback to onCookieUpdate when onCookieRefresh is omitted; Bearer skips refresh callbacks
    const fallbackUpdate = vi.fn();
    const fallbackClient = createPostsClient({
      baseUrl: siteUrl,
      cookie: `admin:1000.${hexSig}`,
      onCookieUpdate: fallbackUpdate,
      fetchImpl: async () =>
        new Response(JSON.stringify([]), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "set-cookie": `admin_session=admin:3000.${hexSig}; Path=/`,
          },
        }),
    });
    await fallbackClient.listPosts();
    expect(fallbackUpdate).toHaveBeenCalledWith(`admin:3000.${hexSig}`);

    const bearerUpdate = vi.fn();
    const bearerClient = createPostsClient({
      baseUrl: siteUrl,
      token: "bearer-123",
      onCookieUpdate: bearerUpdate,
      onCookieRefresh: bearerUpdate,
      fetchImpl: async () =>
        new Response(JSON.stringify([]), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "set-cookie": `admin_session=admin:4000.${hexSig}; Path=/`,
          },
        }),
    });
    await bearerClient.listPosts();
    expect(bearerUpdate).not.toHaveBeenCalled();
  });

  it("prefers JSON bsk1 token over Set-Cookie, handles lazy login and 401 retry, falls back to cookie, and preserves username/workspace key", async () => {
    const siteUrl = "https://blog.example.com";
    const issuedKey =
      "bsk1.YWRtaW4.1700000000.0123456789abcdef.808b76e68f76ce9a920611913a58c33cd653a875f6effba556d2de056df65617";
    const rotatedKey =
      "bsk1.YWRtaW4.1700000001.fedcba9876543210.0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    // 1. Direct login prefers JSON token over Set-Cookie and invokes onTokenUpdate
    let loginCount = 0;
    const onTokenUpdate = vi.fn();
    const onCookieUpdate = vi.fn();
    const seenAuth: Array<string | undefined> = [];
    const seenCookie: Array<string | undefined> = [];
    let postsAttempt = 0;
    const tokenClient = createPostsClient({
      baseUrl: siteUrl,
      username: "admin",
      password: "secret",
      onTokenUpdate,
      onCookieUpdate,
      fetchImpl: async (input, init = {}) => {
        const u = new URL(String(input));
        const headers = (init.headers ?? {}) as Record<string, string>;
        if (u.pathname === "/api/admin/login") {
          loginCount += 1;
          const nextTok = loginCount === 1 ? issuedKey : rotatedKey;
          return new Response(
            JSON.stringify({
              ok: true,
              token: nextTok,
              tokenType: "Bearer",
              username: "admin",
              expiresAt: null,
            }),
            {
              status: 200,
              headers: {
                "content-type": "application/json",
                "set-cookie": "admin_session=legacy:1.sig; Path=/; HttpOnly",
              },
            },
          );
        }
        seenAuth.push(headers.Authorization);
        seenCookie.push(headers.Cookie);
        postsAttempt += 1;
        if (postsAttempt === 2) {
          return new Response('{"statusMessage":"Unauthorized"}', {
            status: 401,
          });
        }
        return new Response("[]", { status: 200 });
      },
    });

    // Lazy login -> uses Bearer token, not Cookie
    expect(await tokenClient.listPosts()).toEqual([]);
    expect(tokenClient.authType()).toBe("bearer");
    expect(onTokenUpdate).toHaveBeenCalledWith(issuedKey, "admin");
    expect(onCookieUpdate).not.toHaveBeenCalled();

    // 401 retry when token came from password login (no explicit initial token)
    expect(await tokenClient.listPosts()).toEqual([]);
    expect(onTokenUpdate).toHaveBeenCalledWith(rotatedKey, "admin");
    expect(seenAuth).toEqual([
      `Bearer ${issuedKey}`,
      `Bearer ${issuedKey}`,
      `Bearer ${rotatedKey}`,
    ]);
    expect(seenCookie).toEqual([undefined, undefined, undefined]);

    // 2. Explicit token never triggers password relogin on 401
    let explicitLoginCalls = 0;
    const explicitTokenClient = createPostsClient({
      baseUrl: siteUrl,
      token: "static-tok",
      username: "admin",
      password: "secret",
      fetchImpl: async (input) => {
        if (new URL(String(input)).pathname === "/api/admin/login") {
          explicitLoginCalls += 1;
        }
        return new Response('{"statusMessage":"Unauthorized"}', {
          status: 401,
        });
      },
    });
    await expect(explicitTokenClient.listPosts()).rejects.toMatchObject({
      status: 401,
    });
    expect(explicitLoginCalls).toBe(0);

    // 3. Legacy server without JSON token falls back to Set-Cookie
    const legacyCookieUpdate = vi.fn();
    const legacyTokenUpdate = vi.fn();
    const legacyClient = createPostsClient({
      baseUrl: siteUrl,
      onTokenUpdate: legacyTokenUpdate,
      onCookieUpdate: legacyCookieUpdate,
      fetchImpl: async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "set-cookie": "admin_session=legacy:2.sig; Path=/; HttpOnly",
          },
        }),
    });
    const legacyRes = await legacyClient.login("admin", "secret");
    expect(legacyRes).toMatchObject({
      authType: "cookie",
      cookie: "legacy:2.sig",
      username: "admin",
    });
    expect(legacyTokenUpdate).not.toHaveBeenCalled();
    expect(legacyCookieUpdate).toHaveBeenCalledWith("legacy:2.sig");

    // 4. upsertSiteConfig + resolveConnection preserve username and workspace key when upgrading cookie -> token
    const cookieCfg: StoredCliConfig = {
      sites: {
        [siteUrl]: {
          cookie: "admin:1.sig",
          username: "editor",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      },
    };
    const beforeKey = accountWorkspaceKey(siteUrl, "editor");
    const upgraded = upsertSiteConfig(cookieCfg, siteUrl, {
      token: issuedKey,
      username: "editor",
      updatedAt: "2026-12-02T00:00:00.000Z",
    });
    expect(upgraded.config.sites[siteUrl]).toEqual({
      token: issuedKey,
      username: "editor",
      updatedAt: "2026-12-02T00:00:00.000Z",
    });

    const dir = await makeTempDir();
    const cfgPath = path.join(dir, "config.json");
    await writeConfig(cfgPath, upgraded.config);
    const resolved = await resolveConnection({
      options: { config: cfgPath },
      env: {},
      cwd: dir,
    });
    expect(resolved.authSource).toBe("config");
    expect(resolved.token).toBe(issuedKey);
    expect(resolved.cookie).toBeUndefined();
    expect(resolved.username).toBe("editor");
    expect(accountWorkspaceKey(resolved.baseUrl, resolved.username)).toBe(
      beforeKey,
    );

    // Static token login without username keeps username omitted
    const staticUpserted = upsertSiteConfig(upgraded.config, siteUrl, {
      token: "static-only-token",
      updatedAt: "2026-12-03T00:00:00.000Z",
    });
    expect(staticUpserted.config.sites[siteUrl]?.username).toBeUndefined();
  });

  it("supports ?fields=summary, ETag/304 conditional responses, request timeouts, and manifest.postCount fast-path", async () => {
    const seenUrls: string[] = [];
    const seenSignals: Array<boolean> = [];
    const seenIfNoneMatch: Array<string | undefined> = [];
    let manifestReturnsCount = true;

    const client = createPostsClient({
      baseUrl: "https://blog.example.com",
      token: "tok",
      fetchImpl: async (input, init = {}) => {
        const u = new URL(String(input));
        seenUrls.push(`${u.pathname}${u.search}`);
        seenSignals.push(Boolean(init.signal));
        const headers = (init.headers ?? {}) as Record<string, string>;
        seenIfNoneMatch.push(headers["If-None-Match"]);

        if (u.pathname === "/api/admin/cli/manifest") {
          return new Response(
            JSON.stringify({
              version: "3.5.1",
              protocolVersion: 3,
              minCliVersion: "3.0.0",
              features: { posts: true, comments: false, links: false },
              capabilities: ["posts.read"],
              bundleSha256: "",
              skillSha256: "",
              files: [],
              ...(manifestReturnsCount ? { postCount: 149 } : {}),
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (u.pathname === "/api/admin/posts") {
          if (headers["If-None-Match"] === 'W/"abc123"') {
            return new Response(null, {
              status: 304,
              headers: {
                etag: 'W/"abc123"',
                "x-blog-studio-cli-version": "3.5.1",
                "x-blog-studio-protocol-version": "3",
              },
            });
          }
          return new Response(
            JSON.stringify([
              {
                id: "65f1a2b3c4d5e6f708192021",
                slug: "hello",
                title: "Hello",
                summary: "Sum",
                status: "published",
                excludeFromRss: false,
                tags: [],
                publishedAt: "2026-12-01T00:00:00.000Z",
                updatedAt: "2026-12-01T00:00:00.000Z",
                publicPath: "/blog/hello",
                translationStatus: "missing",
                hasDraft: false,
                draftUpdatedAt: null,
                metadataOnly: true,
              },
            ]),
            {
              status: 200,
              headers: {
                "content-type": "application/json",
                etag: 'W/"abc123"',
              },
            },
          );
        }
        return new Response("Not found", { status: 404 });
      },
    });

    // Fast path: manifest.postCount avoids calling /api/admin/posts entirely (even with includePostCount: false)
    const fast = await verifyAdminConnection(client, { includePostCount: false });
    expect(fast.postCount).toBe(149);
    expect(seenUrls).toEqual(["/api/admin/cli/manifest"]);
    expect(seenSignals.every(Boolean)).toBe(true);

    // Fallback when manifest lacks postCount uses ?fields=summary
    seenUrls.length = 0;
    manifestReturnsCount = false;
    const fallback = await verifyAdminConnection(client);
    expect(fallback.postCount).toBe(1);
    expect(seenUrls).toEqual([
      "/api/admin/cli/manifest",
      "/api/admin/posts?fields=summary",
    ]);

    // listPostsWithMeta supports 200 + ETag and 304 Not Modified
    const first = await client.listPostsWithMeta({ summary: true });
    expect(first.notModified).toBe(false);
    expect(first.etag).toBe('W/"abc123"');
    expect(first.posts).toHaveLength(1);

    const second = await client.listPostsWithMeta({
      summary: true,
      ifNoneMatch: first.etag,
    });
    expect(second.notModified).toBe(true);
    expect(second.etag).toBe('W/"abc123"');
    expect(second.posts).toBeNull();
    expect(seenIfNoneMatch.at(-1)).toBe('W/"abc123"');
    expect(client.serverVersionInfo()?.cliVersion).toBe("3.5.1");
  });
});
