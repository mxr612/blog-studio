import { afterEach, describe, expect, it } from "vitest";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildCliBundleFromFiles } from "@mxr612/blog-sdk/server";
import {
  callStudioBridge,
  createStudioBridge,
  readBridgeInfo,
} from "@mxr612/blog-cli/bridge";
import {
  CLI_NAME,
  MANAGED_INSTALL_DIR_NAME,
  SKILL_NAME,
} from "@mxr612/blog-cli/brand";
import { resolveSiteRef } from "@mxr612/blog-cli/site-utils";
import {
  defaultAssetsRoot,
  detectDefaultSkillDirs,
  getInstallStatus,
  installCliBinary,
  installManagedBundle,
  installSkill,
  isDirInPath,
  resolveBundledAssets,
  SKILL_META_FILENAME,
  syncLocalBundleInstall,
} from "@mxr612/blog-cli/install";

const tempDirs: string[] = [];

async function makeTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mxr612-bridge-install-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("Local Studio Bridge", () => {
  it("authenticates requests, serves state, patches drafts, triggers refresh/focus, and cleans up", async () => {
    const dir = await makeTempDir();
    const bridgeFile = path.join(dir, "studio-bridge.json");
    let draft = { title: "Initial", body: "Hello", status: "draft" };
    let refreshed = 0;
    let focused = 0;

    const bridge = createStudioBridge({
      bridgeFilePath: bridgeFile,
      getState: () => ({
        baseUrl: "http://127.0.0.1:3000",
        workspaceDir: dir,
        activeDraft: draft,
      }),
      applyDraftPatch: (patch) => {
        draft = {
          ...draft,
          ...(typeof patch.title === "string" ? { title: patch.title } : {}),
          ...(typeof patch.body === "string"
            ? {
                body:
                  patch.mode === "append"
                    ? `${draft.body}\n\n${patch.body}`
                    : patch.body,
              }
            : {}),
        };
        return draft;
      },
      triggerRefresh: () => {
        refreshed += 1;
      },
      focusWindow: () => {
        focused += 1;
      },
    });

    const info = await bridge.start();
    try {
      const fileStat = await stat(bridgeFile);
      expect(fileStat.mode & 0o777).toBe(0o600);
      expect(await readBridgeInfo(bridgeFile)).toMatchObject({
        port: info.port,
        token: info.token,
      });

      const unauth = await fetch(`http://127.0.0.1:${info.port}/health`);
      expect(unauth.status).toBe(401);

      const health = await callStudioBridge<{ ok: boolean; port: number }>(
        "/health",
        { bridgeFilePath: bridgeFile },
      );
      expect(health.ok).toBe(true);

      const state = await callStudioBridge<{ activeDraft: typeof draft }>(
        "/state",
        { bridgeFilePath: bridgeFile },
      );
      expect(state.activeDraft.title).toBe("Initial");

      const patched = await callStudioBridge<{ activeDraft: typeof draft }>(
        "/draft/patch",
        {
          method: "POST",
          body: { title: "Patched", body: "World", mode: "append" },
          bridgeFilePath: bridgeFile,
        },
      );
      expect(patched.activeDraft).toEqual({
        title: "Patched",
        body: "Hello\n\nWorld",
        status: "draft",
      });

      await callStudioBridge("/refresh", {
        method: "POST",
        bridgeFilePath: bridgeFile,
      });
      await callStudioBridge("/focus", {
        method: "POST",
        bridgeFilePath: bridgeFile,
      });
      expect(refreshed).toBe(1);
      expect(focused).toBe(1);
    } finally {
      await bridge.close();
    }

    await expect(readFile(bridgeFile, "utf8")).rejects.toThrow();
    await expect(
      callStudioBridge("/health", { bridgeFilePath: bridgeFile }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("handles POST /site/switch when configured and returns 404 when omitted", async () => {
    const dir = await makeTempDir();
    const bridgeNoSwitch = createStudioBridge({
      bridgeFilePath: path.join(dir, "no-switch.json"),
      getState: () => ({}),
      applyDraftPatch: () => ({}),
      triggerRefresh: () => {},
    });
    await bridgeNoSwitch.start();
    try {
      await expect(
        callStudioBridge("/site/switch", {
          method: "POST",
          body: { site: "prod" },
          bridgeFilePath: bridgeNoSwitch.bridgeFilePath,
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
    } finally {
      await bridgeNoSwitch.close();
    }

    let currentUrl = "https://site-a.example.com";
    const bridgeWithSwitch = createStudioBridge({
      bridgeFilePath: path.join(dir, "with-switch.json"),
      getState: () => ({ baseUrl: currentUrl }),
      applyDraftPatch: () => ({}),
      triggerRefresh: () => {},
      switchSite: (payload) => {
        currentUrl = String(payload.url ?? payload.site ?? "");
        return { baseUrl: currentUrl, siteAlias: "staging" };
      },
    });
    await bridgeWithSwitch.start();
    try {
      const switched = await callStudioBridge<{
        ok: boolean;
        baseUrl: string;
        siteAlias: string;
      }>("/site/switch", {
        method: "POST",
        body: { url: "https://site-b.example.com", site: "staging" },
        bridgeFilePath: bridgeWithSwitch.bridgeFilePath,
      });
      expect(switched).toEqual({
        ok: true,
        baseUrl: "https://site-b.example.com",
        siteAlias: "staging",
      });
      const state = await callStudioBridge<{ baseUrl: string }>("/state", {
        bridgeFilePath: bridgeWithSwitch.bridgeFilePath,
      });
      expect(state.baseUrl).toBe("https://site-b.example.com");
    } finally {
      await bridgeWithSwitch.close();
    }
  });

  it("preserves tagged error status and code on POST /site/switch (e.g. resolveSiteRef NOT_FOUND)", async () => {
    const dir = await makeTempDir();
    const bridge = createStudioBridge({
      bridgeFilePath: path.join(dir, "switch-err.json"),
      getState: () => ({ baseUrl: "https://site-a.example.com" }),
      applyDraftPatch: () => ({}),
      triggerRefresh: () => {},
      switchSite: (payload) => {
        const ref = String(payload?.site ?? payload?.url ?? "");
        return resolveSiteRef(
          ref,
          {
            defaultUrl: "https://site-a.example.com",
            sites: {
              "https://site-a.example.com": { alias: "a", token: "tok" },
            },
          },
          { requireSaved: true },
        );
      },
    });
    const info = await bridge.start();
    try {
      const rawRes = await fetch(`http://127.0.0.1:${info.port}/site/switch`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${info.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ site: "missing-site" }),
      });
      expect(rawRes.status).toBe(404);
      const rawBody = (await rawRes.json()) as {
        ok: boolean;
        code?: string;
        error?: string;
      };
      expect(rawBody.ok).toBe(false);
      expect(rawBody.code).toBe("NOT_FOUND");

      await expect(
        callStudioBridge("/site/switch", {
          method: "POST",
          body: { site: "missing-site" },
          bridgeFilePath: bridge.bridgeFilePath,
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
    } finally {
      await bridge.close();
    }
  });
});

describe("Studio CLI & Skill installer", () => {
  it("resolves bundled assets from packages/cli/ root", async () => {
    const root = defaultAssetsRoot();
    const assets = resolveBundledAssets(root);
    expect(assets.assetsRoot).toBe(path.resolve("packages/cli"));
    expect((await stat(assets.binEntry)).isFile()).toBe(true);
    expect((await stat(assets.skillFile)).isFile()).toBe(true);
    expect((await stat(path.join(assets.coreDir, "cli.mjs"))).isFile()).toBe(
      true,
    );
  });

  it("detects default skill dirs, installs SKILL.md, and symlinks blog-studio binary in isolated temp dirs", async () => {
    const tempHome = await makeTempDir();
    const binDir = path.join(tempHome, ".local", "bin");

    // Initially ~/.claude does not exist
    expect(await detectDefaultSkillDirs({ homeDir: tempHome })).toEqual([
      path.join(tempHome, ".agents", "skills"),
    ]);

    // When ~/.claude exists, includes ~/.claude/skills as well
    await mkdir(path.join(tempHome, ".claude"), { recursive: true });
    expect(await detectDefaultSkillDirs({ homeDir: tempHome })).toEqual([
      path.join(tempHome, ".agents", "skills"),
      path.join(tempHome, ".claude", "skills"),
    ]);

    expect(isDirInPath(binDir, { PATH: `/usr/bin:${binDir}` })).toBe(true);
    expect(isDirInPath(binDir, { PATH: "/usr/bin" })).toBe(false);

    const before = await getInstallStatus({
      homeDir: tempHome,
      env: { PATH: binDir },
    });
    expect(before.cli.installed).toBe(false);
    expect(before.cli.inPath).toBe(true);
    expect(before.skill.targets.every((t) => !t.installed && !t.upToDate)).toBe(
      true,
    );

    const cliRes = await installCliBinary({
      homeDir: tempHome,
      env: { PATH: binDir },
    });
    expect(cliRes.installed).toBe(true);
    expect(cliRes.inPath).toBe(true);
    expect((await lstat(cliRes.targetPath)).isSymbolicLink()).toBe(true);

    const skillRes = await installSkill({ homeDir: tempHome });
    expect(skillRes.installedFiles).toHaveLength(2);
    expect(skillRes.sha256).toMatch(/^[a-f0-9]{64}$/);
    const skillMeta = JSON.parse(
      await readFile(
        path.join(skillRes.installedDirs[0]!, SKILL_META_FILENAME),
        "utf8",
      ),
    ) as { version: string; sha256: string };
    expect(skillMeta.sha256).toBe(skillRes.sha256);
    expect(skillMeta.version).toBe(skillRes.version);

    const after = await getInstallStatus({
      homeDir: tempHome,
      env: { PATH: binDir },
    });
    expect(after.version).toBe(skillRes.version);
    expect(after.installMode).toBe("repo");
    expect(after.cli.installed).toBe(true);
    expect(after.cli.pointsToBundled).toBe(true);
    expect(after.cli.installedVersion).toBe(skillRes.version);
    expect(after.cli.isNewerThanBundled).toBe(false);
    expect(after.skill.targets.every((t) => t.installed && t.upToDate)).toBe(
      true,
    );
    expect(
      after.skill.targets.every(
        (t) =>
          t.installedVersion === skillRes.version &&
          t.installedSha256 === skillRes.sha256,
      ),
    ).toBe(true);

    // Modifying an installed SKILL.md marks it outdated
    const firstSkillFile = skillRes.installedFiles[0]!;
    await writeFile(firstSkillFile, "outdated content", "utf8");
    const outdated = await getInstallStatus({ homeDir: tempHome, env: {} });
    expect(outdated.skill.targets[0]?.installed).toBe(true);
    expect(outdated.skill.targets[0]?.upToDate).toBe(false);
    expect(outdated.cli.inPath).toBe(false);

    // Refuses overwriting non-symlink file unless force=true
    const customBin = await makeTempDir();
    const blockingFile = path.join(customBin, CLI_NAME);
    await writeFile(blockingFile, "custom binary", "utf8");
    await expect(installCliBinary({ binDir: customBin })).rejects.toThrow(
      /--force/,
    );
    await installCliBinary({ binDir: customBin, force: true });
    expect((await lstat(blockingFile)).isSymbolicLink()).toBe(true);

    // Detects broken symlink
    const brokenBin = await makeTempDir();
    const brokenLink = path.join(brokenBin, CLI_NAME);
    await symlink(path.join(brokenBin, "non-existent"), brokenLink);
    const brokenStatus = await getInstallStatus({ binDir: brokenBin });
    expect(brokenStatus.cli.installed).toBe(false);
    expect(brokenStatus.cli.broken).toBe(true);
    await installCliBinary({ binDir: brokenBin });
    const repairedStatus = await getInstallStatus({ binDir: brokenBin });
    expect(repairedStatus.cli.pointsToBundled).toBe(true);
  });

  it("auto-syncs CLI symlink and skill safely without overwriting regular files or newer versions", async () => {
    const tempHome = await makeTempDir();
    const binDir = path.join(tempHome, ".local", "bin");

    // 1. Fresh environment auto-syncs both CLI symlink and Skill
    const firstSync = await syncLocalBundleInstall({
      homeDir: tempHome,
      binDir,
      env: { PATH: binDir },
    });
    expect(firstSync.cliAction).toBe("synced");
    expect(firstSync.skillAction).toBe("synced");
    expect(firstSync.status.cli.pointsToBundled).toBe(true);
    expect(firstSync.status.skill.targets.every((t) => t.upToDate)).toBe(true);

    // 2. Second pass is idempotent
    const secondSync = await syncLocalBundleInstall({
      homeDir: tempHome,
      binDir,
      env: { PATH: binDir },
    });
    expect(secondSync.cliAction).toBe("up-to-date");
    expect(secondSync.skillAction).toBe("up-to-date");

    // 3. Regular non-symlink file causes a non-destructive conflict
    const blockingHome = await makeTempDir();
    const blockingBin = path.join(blockingHome, ".local", "bin");
    await mkdir(blockingBin, { recursive: true });
    await writeFile(path.join(blockingBin, CLI_NAME), "manual script", "utf8");
    const conflictSync = await syncLocalBundleInstall({
      homeDir: blockingHome,
      binDir: blockingBin,
    });
    expect(conflictSync.cliAction).toBe("conflict");
    expect(conflictSync.skillAction).toBe("synced");
    expect(await readFile(path.join(blockingBin, CLI_NAME), "utf8")).toBe(
      "manual script",
    );

    // 4. Newer installed managed CLI is never downgraded by Studio startup sync
    const newerHome = await makeTempDir();
    const newerBin = path.join(newerHome, ".local", "bin");
    const newerBundleDir = path.join(newerHome, "newer-cli");
    await mkdir(path.join(newerBundleDir, "bin"), { recursive: true });
    await mkdir(path.join(newerBundleDir, "core"), { recursive: true });
    await writeFile(
      path.join(newerBundleDir, "bin", `${CLI_NAME}.mjs`),
      "#!/usr/bin/env node\n",
    );
    await writeFile(
      path.join(newerBundleDir, "core", "version.json"),
      JSON.stringify({
        version: "9.9.9",
        protocolVersion: 9,
        minCliVersion: "1.0.0",
      }),
    );
    await mkdir(newerBin, { recursive: true });
    await symlink(
      path.join(newerBundleDir, "bin", `${CLI_NAME}.mjs`),
      path.join(newerBin, CLI_NAME),
    );
    const newerSync = await syncLocalBundleInstall({
      homeDir: newerHome,
      binDir: newerBin,
    });
    expect(newerSync.cliAction).toBe("skipped-newer");
    expect(newerSync.skillAction).toBe("skipped-newer");
    expect(newerSync.status.cli.isNewerThanBundled).toBe(true);
    expect(newerSync.status.cli.installedVersion).toBe("9.9.9");
  });

  it("atomically installs verified managed bundles, swaps current symlink, syncs skill, and prunes old versions", async () => {
    const tempHome = await makeTempDir();
    const installRoot = path.join(
      tempHome,
      ".local",
      "share",
      MANAGED_INSTALL_DIR_NAME,
    );
    const binDir = path.join(tempHome, ".local", "bin");

    const makeVersionBundle = (ver: string, note: string) =>
      buildCliBundleFromFiles(
        [
          {
            path: `bin/${CLI_NAME}.mjs`,
            content: Buffer.from(`#!/usr/bin/env node\n// ${ver}\n`, "utf8"),
          },
          {
            path: "core/cli.mjs",
            content: Buffer.from(`export const tag = "${note}";\n`, "utf8"),
          },
          {
            path: "core/version.json",
            content: Buffer.from(
              JSON.stringify({
                version: ver,
                protocolVersion: 2,
                minCliVersion: "1.0.0",
              }),
              "utf8",
            ),
          },
          {
            path: "skill/SKILL.md",
            content: Buffer.from(
              `---\nname: ${SKILL_NAME}\n---\n# ${ver}\n`,
              "utf8",
            ),
          },
        ],
        {
          version: ver,
          protocolVersion: 2,
          minCliVersion: "1.0.0",
          capabilities: ["cli.bundle"],
        },
      ).bundle;

    for (const ver of ["2.0.0", "2.0.1", "2.0.2", "2.0.3"]) {
      const res = await installManagedBundle({
        bundle: makeVersionBundle(ver, `note-${ver}`),
        installRoot,
        binDir,
        homeDir: tempHome,
      });
      expect(res.version).toBe(ver);
      expect(res.cli.installed).toBe(true);
      expect(
        (await stat(path.join(res.versionDir, "bin", `${CLI_NAME}.mjs`)))
          .mode & 0o111,
      ).toBeGreaterThan(0);
      expect(await readlink(res.currentDir)).toBe(res.versionDir);
      expect(await readlink(res.cli.targetPath)).toBe(
        path.join(res.currentDir, "bin", `${CLI_NAME}.mjs`),
      );
      expect(await readFile(res.skill!.installedFiles[0]!, "utf8")).toContain(
        `# ${ver}`,
      );
    }

    // Retention keeps at most 3 versions
    const versionDirs = await readdir(path.join(installRoot, "versions"));
    expect(versionDirs.filter((d) => !d.startsWith("."))).toHaveLength(3);

    // Re-installing the exact same version replaces cleanly
    const reinstall = await installManagedBundle({
      bundle: makeVersionBundle("2.0.3", "note-2.0.3"),
      installRoot,
      binDir,
      homeDir: tempHome,
      syncSkill: false,
    });
    expect(reinstall.skill).toBeNull();

    // Tampered bundle is rejected without touching `current`
    const currentBefore = await readlink(path.join(installRoot, "current"));
    const tampered = structuredClone(makeVersionBundle("2.0.4", "bad"));
    tampered.files[0]!.contentBase64 = Buffer.from("evil", "utf8").toString(
      "base64",
    );
    await expect(
      installManagedBundle({
        bundle: tampered,
        installRoot,
        binDir,
        homeDir: tempHome,
      }),
    ).rejects.toThrow(/Size mismatch|Checksum mismatch/);
    expect(await readlink(path.join(installRoot, "current"))).toBe(
      currentBefore,
    );
  });
});
