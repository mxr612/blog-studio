import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildCliBundleFromFiles,
  createBlogServer,
  DEFAULT_CLI_VERSION_META as CLI_VERSION_META,
  filterCapabilitiesForFeatures,
  isSafeCliBundlePath,
  parseFeatureFlag,
  resolveSiteFeatures,
} from "@mxr612/blog-sdk/server";
import { MemoryBlogStore } from "../../../packages/sdk/tests/fixtures/memory-store";
import {
  CLI_NAME,
  INSTALL_DIR_ENV,
  MANAGED_INSTALL_DIR_NAME,
  PRODUCT_NAME,
  SKILL_META_FILENAME,
} from "@mxr612/blog-cli/brand";
import {
  compareSemver,
  computeAggregateBundleSha256,
  computeLocalBundleSummary,
  defaultManagedInstallRoot,
  detectInstallMode,
  FALLBACK_VERSION_INFO,
  normalizeVersionInfo,
  parseSemver,
  readBundleVersionInfo,
  readBundleVersionInfoSync,
  sha256Hex,
  validateBundleRelativePath,
  verifyBundlePayload,
} from "@mxr612/blog-cli/version";

const tempDirs: string[] = [];

async function makeTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mxr612-bundle-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function readLocalStudioBundleFiles(
  studioRoot = path.resolve("packages/cli"),
): Promise<Array<{ path: string; content: Buffer }>> {
  const out: Array<{ path: string; content: Buffer }> = [];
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
        out.push({
          path: rel,
          content: await readFile(path.join(studioRoot, rel)),
        });
      }
    }
  }
  for (const top of ["bin", "core", "skill"]) {
    await walk(top);
  }
  return out;
}

function buildSampleBundle() {
  return buildCliBundleFromFiles(
    [
      {
        path: `bin/${CLI_NAME}.mjs`,
        content: Buffer.from(
          "#!/usr/bin/env node\nconsole.log('ok');\n",
          "utf8",
        ),
      },
      {
        path: "core/cli.mjs",
        content: Buffer.from(
          "export function runCli() { return 0; }\n",
          "utf8",
        ),
      },
      {
        path: "core/version.json",
        content: Buffer.from(
          JSON.stringify({
            version: "1.2.3",
            protocolVersion: 3,
            minCliVersion: "1.0.0",
            capabilities: ["cli.bundle"],
          }),
          "utf8",
        ),
      },
      {
        path: "skill/SKILL.md",
        content: Buffer.from("---\nname: blog-studio\n---\n", "utf8"),
      },
    ],
    {
      version: "1.2.3",
      protocolVersion: 3,
      minCliVersion: "1.0.0",
      capabilities: ["cli.bundle"],
    },
  );
}

describe("CLI version metadata & integrity helpers", () => {
  it("keeps workspace package versions synchronized with packages/cli/core/version.json", async () => {
    const versionJson = JSON.parse(
      await readFile(path.resolve("packages/cli/core/version.json"), "utf8"),
    ) as { version: string };
    for (const pkgPath of [
      "apps/studio/package.json",
      "packages/cli/package.json",
      "packages/sdk/package.json",
      "sdks/php/package.json",
    ]) {
      const pkg = JSON.parse(await readFile(path.resolve(pkgPath), "utf8")) as {
        version: string;
      };
      expect(pkg.version).toBe(versionJson.version);
    }
    expect(CLI_VERSION_META.version).toBe(versionJson.version);
    expect(FALLBACK_VERSION_INFO.version).toBe(versionJson.version);
    expect(parseSemver(versionJson.version)).not.toBeNull();
    expect(parseSemver(CLI_VERSION_META.minCliVersion)).not.toBeNull();
    expect(
      compareSemver(CLI_VERSION_META.minCliVersion, versionJson.version),
    ).toBeLessThanOrEqual(0);
  });

  it("parses and compares semantic versions including strict SemVer 2.0.0 pre-release tags", () => {
    expect(parseSemver("v1.2.3-beta.1+build4")).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: "beta.1",
    });
    expect(parseSemver("not-semver")).toBeNull();
    expect(parseSemver(123)).toBeNull();
    // Strict SemVer 2.0.0 rejects leading zeros and empty pre-release / build segments
    expect(parseSemver("01.2.3")).toBeNull();
    expect(parseSemver("1.02.3")).toBeNull();
    expect(parseSemver("1.2.03")).toBeNull();
    expect(parseSemver("1.2.3-01")).toBeNull();
    expect(parseSemver("1.2.3-")).toBeNull();
    expect(parseSemver("1.2.3+")).toBeNull();
    expect(parseSemver("1.2.3-beta..1")).toBeNull();
    expect(parseSemver("1.2.3-01a")).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: "01a",
    });

    expect(compareSemver("1.1.0", "1.1.0")).toBe(0);
    expect(compareSemver("1.2.0", "1.1.9")).toBe(1);
    expect(compareSemver("1.0.9", "1.1.0")).toBe(-1);
    expect(compareSemver("1.1.0-rc.1", "1.1.0")).toBe(-1);
    expect(compareSemver("1.1.0", "1.1.0-rc.1")).toBe(1);
    expect(compareSemver("1.1.0-alpha", "1.1.0-beta")).toBe(-1);
    expect(compareSemver("1.2.0-beta.2", "1.2.0-beta.10")).toBe(-1);
    expect(compareSemver("1.0.0-1", "1.0.0-alpha")).toBe(-1);
    expect(compareSemver("1.0.0-alpha", "1.0.0-alpha.1")).toBe(-1);
    expect(compareSemver("1.2.0+build.1", "1.2.0+build.2")).toBe(0);
    expect(compareSemver("invalid", "1.0.0")).toBe(-1);
    expect(compareSemver("1.0.0", "invalid")).toBe(1);
    expect(compareSemver("a", "b")).toBe(-1);
  });

  it("validates safe relative paths identically on client and server", () => {
    const valid = [
      `bin/${CLI_NAME}.mjs`,
      "core/cli.mjs",
      "core/nested/helper.mjs",
      "skill/SKILL.md",
    ];
    for (const p of valid) {
      expect(validateBundleRelativePath(p)).toBe(true);
      expect(isSafeCliBundlePath(p)).toBe(true);
    }

    const invalid = [
      "",
      "../etc/passwd",
      "core/../secret.js",
      "core/.hidden",
      `skill/${SKILL_META_FILENAME}`,
      `/bin/${CLI_NAME}.mjs`,
      `bin\\${CLI_NAME}.mjs`,
      "bin/",
      "electron/main.mjs",
      "src/App.vue",
    ];
    for (const p of invalid) {
      expect(validateBundleRelativePath(p)).toBe(false);
      expect(isSafeCliBundlePath(p)).toBe(false);
    }
    expect(validateBundleRelativePath(null)).toBe(false);
  });

  it("normalizes and reads version.json safely with fallbacks", async () => {
    expect(normalizeVersionInfo(null).version).toBe(CLI_VERSION_META.version);
    expect(
      normalizeVersionInfo({
        version: "bad",
        protocolVersion: 0,
        minCliVersion: "bad",
        capabilities: [" a ", "", 42, "a"],
      }),
    ).toEqual({
      version: CLI_VERSION_META.version,
      protocolVersion: CLI_VERSION_META.protocolVersion,
      minCliVersion: CLI_VERSION_META.minCliVersion,
      capabilities: ["a"],
    });

    const repoStudio = path.resolve("packages/cli");
    expect(readBundleVersionInfoSync(repoStudio).version).toBe(
      CLI_VERSION_META.version,
    );
    expect((await readBundleVersionInfo(repoStudio)).version).toBe(
      CLI_VERSION_META.version,
    );

    const missing = await makeTempDir();
    expect(readBundleVersionInfoSync(missing).version).toBe(
      CLI_VERSION_META.version,
    );
    expect((await readBundleVersionInfo(missing)).version).toBe(
      CLI_VERSION_META.version,
    );
    expect(await computeLocalBundleSummary(missing)).toMatchObject({
      bundleSha256: "",
      skillSha256: "",
      files: [],
    });
  });

  it("detects repo, app, managed, and custom install modes", async () => {
    const tmp = await makeTempDir();
    const home = path.join(tmp, "home");
    const customManaged = path.join(tmp, "custom-managed");
    expect(defaultManagedInstallRoot({ homeDir: home, env: {} })).toBe(
      path.join(home, ".local", "share", MANAGED_INSTALL_DIR_NAME),
    );
    expect(
      defaultManagedInstallRoot({
        homeDir: home,
        env: { [INSTALL_DIR_ENV]: customManaged },
      }),
    ).toBe(customManaged);

    expect(
      detectInstallMode(path.resolve("packages/cli"), { homeDir: home }),
    ).toBe("repo");
    expect(
      detectInstallMode(`/Applications/${PRODUCT_NAME}.app/Contents/Resources`, {
        homeDir: home,
      }),
    ).toBe("app");
    expect(
      detectInstallMode(
        path.join(
          home,
          ".local",
          "share",
          MANAGED_INSTALL_DIR_NAME,
          "current",
        ),
        {
          homeDir: home,
        },
      ),
    ).toBe("managed");

    const arbitrary = path.join(tmp, "arbitrary-dir");
    await mkdir(arbitrary, { recursive: true });
    expect(detectInstallMode(arbitrary, { homeDir: home })).toBe("custom");
  });

  it("serves verified server CLI/Skill manifest and bundle via createBlogServer", async () => {
    const files = await readLocalStudioBundleFiles();
    const server = createBlogServer({
      store: new MemoryBlogStore(),
      auth: { apiToken: "secret-token" },
      cliBundle: {
        ...CLI_VERSION_META,
        files,
      },
    });
    const authHeaders = { authorization: "Bearer secret-token" };
    const manifestRes = await server.handle(
      new Request("https://example.test/api/admin/cli/manifest", {
        headers: authHeaders,
      }),
    );
    expect(manifestRes.status).toBe(200);
    const manifest = (await manifestRes.json()) as {
      version: string;
      bundleSha256: string;
      skillSha256: string;
    };

    const bundleRes = await server.handle(
      new Request("https://example.test/api/admin/cli/bundle", {
        headers: authHeaders,
      }),
    );
    expect(bundleRes.status).toBe(200);
    const bundle = await bundleRes.json();
    const verified = verifyBundlePayload(bundle);
    const localSummary = await computeLocalBundleSummary(
      path.resolve("packages/cli"),
    );

    expect(manifest.version).toBe(CLI_VERSION_META.version);
    expect(manifest.bundleSha256).toBe(localSummary.bundleSha256);
    expect(manifest.skillSha256).toBe(localSummary.skillSha256);
    expect(verified.bundleSha256).toBe(manifest.bundleSha256);
    expect(
      verified.decodedFiles.find((file) => file.path === `bin/${CLI_NAME}.mjs`)
        ?.executable,
    ).toBe(true);

    // Non-executable helper and dotfiles are filtered or normalized cleanly
    const built = buildCliBundleFromFiles([
      {
        path: `bin/${CLI_NAME}.mjs`,
        content: Buffer.from("#!/usr/bin/env node\n", "utf8"),
      },
      {
        path: "core/cli.mjs",
        content: Buffer.from("export {};\n", "utf8"),
      },
      {
        path: "core/nested/version.json",
        content: Buffer.from(
          JSON.stringify({ version: "1.1.0", protocolVersion: 2 }),
          "utf8",
        ),
      },
      {
        path: "core/.ignored",
        content: Buffer.from("skip", "utf8"),
      },
      {
        path: "skill/SKILL.md",
        content: Buffer.from("# Skill\n", "utf8"),
      },
    ]);
    expect(
      built.bundle.files.some((f) => f.path === "core/nested/version.json"),
    ).toBe(true);
    expect(built.bundle.files.some((f) => f.path.includes(".ignored"))).toBe(
      false,
    );
  });

  it("rejects empty, malformed, path-traversal, and tampered bundle payloads", () => {
    expect(() => buildCliBundleFromFiles([])).toThrow(/no valid files/);
    expect(() =>
      buildCliBundleFromFiles([
        { path: "../evil.js", content: Buffer.from("x", "utf8") },
      ]),
    ).toThrow(/no valid files/);

    expect(() => verifyBundlePayload(null)).toThrow(/expected an object/);
    expect(() => verifyBundlePayload({ version: "bad" })).toThrow(
      /Invalid CLI bundle version/,
    );
    expect(() =>
      verifyBundlePayload({ version: "1.0.0", minCliVersion: "bad" }),
    ).toThrow(/minCliVersion/);
    expect(() =>
      verifyBundlePayload({
        version: "1.0.0",
        minCliVersion: "1.0.0",
        protocolVersion: 0,
      }),
    ).toThrow(/protocolVersion/);
    expect(() =>
      verifyBundlePayload({
        version: "1.0.0",
        minCliVersion: "1.0.0",
        protocolVersion: 1,
        files: [],
      }),
    ).toThrow(/empty/);

    const { bundle } = buildSampleBundle();

    const withUnsafePath = structuredClone(bundle);
    withUnsafePath.files[0]!.path = "../escape.mjs";
    expect(() => verifyBundlePayload(withUnsafePath)).toThrow(
      /Unsafe CLI bundle/,
    );

    const withDupPath = structuredClone(bundle);
    withDupPath.files.push({ ...withDupPath.files[0]! });
    expect(() => verifyBundlePayload(withDupPath)).toThrow(/Duplicate/);

    const withMissingContent = structuredClone(bundle);
    // @ts-expect-error deliberate test mutation
    withMissingContent.files[0]!.contentBase64 = 123;
    expect(() => verifyBundlePayload(withMissingContent)).toThrow(
      /contentBase64/,
    );

    const withBadSize = structuredClone(bundle);
    withBadSize.files[0]!.size = 999999;
    expect(() => verifyBundlePayload(withBadSize)).toThrow(/Size mismatch/);

    const withBadSha = structuredClone(bundle);
    withBadSha.files[0]!.sha256 = "0".repeat(64);
    expect(() => verifyBundlePayload(withBadSha)).toThrow(/Checksum mismatch/);

    const missingRequired = structuredClone(bundle);
    missingRequired.files = missingRequired.files.filter(
      (f) => f.path !== "skill/SKILL.md",
    );
    expect(() => verifyBundlePayload(missingRequired)).toThrow(
      /missing required file/,
    );

    const badAggregate = structuredClone(bundle);
    badAggregate.bundleSha256 = "f".repeat(64);
    expect(() => verifyBundlePayload(badAggregate)).toThrow(
      /Aggregate bundleSha256/,
    );

    const badSkillSha = structuredClone(bundle);
    badSkillSha.skillSha256 = "f".repeat(64);
    expect(() => verifyBundlePayload(badSkillSha)).toThrow(/skillSha256/);

    // Verify helper ordering directly
    const digestA = computeAggregateBundleSha256([
      { path: "skill/SKILL.md", sha256: sha256Hex("b") },
      { path: `bin/${CLI_NAME}.mjs`, sha256: sha256Hex("a") },
    ]);
    const digestB = computeAggregateBundleSha256([
      { path: `bin/${CLI_NAME}.mjs`, sha256: sha256Hex("a") },
      { path: "skill/SKILL.md", sha256: sha256Hex("b") },
    ]);
    expect(digestA).toBe(digestB);
  });

  it("ignores dot-directories when computing local bundle summary", async () => {
    const dir = await makeTempDir();
    await mkdir(path.join(dir, "core", ".hidden"), { recursive: true });
    await writeFile(path.join(dir, "core", ".hidden", "ignored.js"), "x");
    await mkdir(path.join(dir, "bin"), { recursive: true });
    await writeFile(
      path.join(dir, "bin", `${CLI_NAME}.mjs`),
      "#!/usr/bin/env node\n",
    );
    const summary = await computeLocalBundleSummary(dir);
    expect(summary.files.map((f) => f.path)).toEqual([`bin/${CLI_NAME}.mjs`]);
  });

  it("parses server site feature flags, filters manifest capabilities without changing bundleSha256, and guards disabled routes", async () => {
    expect(parseFeatureFlag(undefined, true)).toBe(true);
    expect(parseFeatureFlag("", true)).toBe(true);
    expect(parseFeatureFlag(false, true)).toBe(false);
    expect(parseFeatureFlag("false")).toBe(false);
    expect(parseFeatureFlag("0")).toBe(false);
    expect(parseFeatureFlag("off")).toBe(false);
    expect(parseFeatureFlag("YES")).toBe(true);

    expect(resolveSiteFeatures({})).toEqual({
      posts: true,
      comments: true,
      links: true,
    });
    expect(
      resolveSiteFeatures({
        posts: false,
        comments: false,
        links: true,
      }),
    ).toEqual({
      posts: false,
      comments: false,
      links: true,
    });

    const filteredCaps = filterCapabilitiesForFeatures(
      CLI_VERSION_META.capabilities,
      { posts: true, comments: false, links: false },
    );
    expect(filteredCaps).toContain("posts.stagedDraft");
    expect(filteredCaps).toContain("cli.siteFeatures");
    expect(filteredCaps).not.toContain("comments.multiStatus");
    expect(filteredCaps).not.toContain("comments.spamRules");
    expect(filteredCaps).not.toContain("links.crud");

    const files = await readLocalStudioBundleFiles();
    const fullServer = createBlogServer({
      store: new MemoryBlogStore(),
      auth: { apiToken: "secret-token" },
      features: { posts: true, comments: true, links: true },
      cliBundle: { ...CLI_VERSION_META, files },
    });
    const partialServer = createBlogServer({
      store: new MemoryBlogStore(),
      auth: { apiToken: "secret-token" },
      features: { posts: false, comments: false, links: true },
      cliBundle: { ...CLI_VERSION_META, files },
    });
    const authHeaders = { authorization: "Bearer secret-token" };
    const fullManifest = (await (
      await fullServer.handle(
        new Request("https://example.test/api/admin/cli/manifest", {
          headers: authHeaders,
        }),
      )
    ).json()) as {
      bundleSha256: string;
      skillSha256: string;
      capabilities: string[];
      features: Record<string, boolean>;
    };
    const partialManifest = (await (
      await partialServer.handle(
        new Request("https://example.test/api/admin/cli/manifest", {
          headers: authHeaders,
        }),
      )
    ).json()) as typeof fullManifest;
    expect(partialManifest.features).toEqual({
      posts: false,
      comments: false,
      links: true,
    });
    expect(partialManifest.bundleSha256).toBe(fullManifest.bundleSha256);
    expect(partialManifest.skillSha256).toBe(fullManifest.skillSha256);
    expect(
      partialManifest.capabilities.some((cap) => cap.startsWith("posts.")),
    ).toBe(false);
    expect(
      partialManifest.capabilities.some((cap) => cap.startsWith("comments.")),
    ).toBe(false);

    const disabledPosts = await partialServer.handle(
      new Request("https://example.test/api/posts"),
    );
    expect(disabledPosts.status).toBe(404);
    const disabledComments = await partialServer.handle(
      new Request("https://example.test/api/admin/comments", {
        headers: authHeaders,
      }),
    );
    expect(disabledComments.status).toBe(404);
  });
});
