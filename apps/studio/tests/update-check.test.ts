import { afterEach, describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
} from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  compareVersions,
  createUpdateController,
  LATEST_RELEASE_API,
  parseChecksums,
  pickReleaseAsset,
  safeFileName,
} from "../electron/update-check.mjs";
import {
  detectInPlaceTarget,
  readMacBundleShortVersion,
  resolveMacAppBundlePath,
  spawnInPlaceSwap,
} from "../electron/update-installer.mjs";

const ASSET_NAMES = [
  "Blog.Studio-2.2.0-amd64.deb",
  "Blog.Studio-2.2.0-arm64.AppImage",
  "Blog.Studio-2.2.0-arm64.deb",
  "Blog.Studio-2.2.0-arm64.dmg",
  "Blog.Studio-2.2.0-arm64.zip",
  "Blog.Studio-2.2.0-x64-portable.exe",
  "Blog.Studio-2.2.0-x64-setup.exe",
  "Blog.Studio-2.2.0-x64.dmg",
  "Blog.Studio-2.2.0-x64.zip",
  "Blog.Studio-2.2.0-x86_64.AppImage",
  "SHA256SUMS.txt",
];
const assets = ASSET_NAMES.map((name) => ({ name }));

describe("compareVersions", () => {
  it("orders numerically and handles v prefix", () => {
    expect(compareVersions("v2.10.0", "2.9.9")).toBeGreaterThan(0);
    expect(compareVersions("2.1.0", "v2.1.0")).toBe(0);
    expect(compareVersions("2.0.9", "2.1.0")).toBeLessThan(0);
  });
  it("ranks a final release above its prerelease", () => {
    expect(compareVersions("2.1.0", "2.1.0-beta.1")).toBeGreaterThan(0);
    expect(compareVersions("2.1.0-beta.1", "2.1.0")).toBeLessThan(0);
  });
  it("treats unparseable input as equal (never nags)", () => {
    expect(compareVersions("latest", "2.1.0")).toBe(0);
  });
});

describe("pickReleaseAsset", () => {
  const pick = (env: Parameters<typeof pickReleaseAsset>[1]) =>
    pickReleaseAsset(assets, env)?.name;

  it("picks per-arch dmg on macOS by default and zip when in-place updates are supported", () => {
    expect(pick({ platform: "darwin", arch: "arm64" })).toBe(
      "Blog.Studio-2.2.0-arm64.dmg",
    );
    expect(pick({ platform: "darwin", arch: "x64" })).toBe(
      "Blog.Studio-2.2.0-x64.dmg",
    );
    expect(
      pick({ platform: "darwin", arch: "arm64", inPlaceSupported: true }),
    ).toBe("Blog.Studio-2.2.0-arm64.zip");
    expect(
      pick({ platform: "darwin", arch: "x64", inPlaceSupported: true }),
    ).toBe("Blog.Studio-2.2.0-x64.zip");
    expect(
      pick({ platform: "darwin", arch: "arm64", inPlaceSupported: false }),
    ).toBe("Blog.Studio-2.2.0-arm64.dmg");
  });
  it("picks setup vs portable on Windows", () => {
    expect(pick({ platform: "win32", arch: "x64" })).toBe(
      "Blog.Studio-2.2.0-x64-setup.exe",
    );
    expect(pick({ platform: "win32", arch: "x64", portable: true })).toBe(
      "Blog.Studio-2.2.0-x64-portable.exe",
    );
  });
  it("picks AppImage when running from one, otherwise deb", () => {
    expect(pick({ platform: "linux", arch: "x64", appImage: true })).toBe(
      "Blog.Studio-2.2.0-x86_64.AppImage",
    );
    expect(pick({ platform: "linux", arch: "x64" })).toBe(
      "Blog.Studio-2.2.0-amd64.deb",
    );
    expect(pick({ platform: "linux", arch: "arm64" })).toBe(
      "Blog.Studio-2.2.0-arm64.deb",
    );
  });
  it("returns null for unknown platforms", () => {
    expect(pick({ platform: "freebsd", arch: "x64" })).toBeUndefined();
  });
});

describe("helpers", () => {
  it("parses sha256sum output", () => {
    const hex = "a".repeat(64);
    const map = parseChecksums(`${hex}  Blog Studio-2.2.0-x64.dmg\n${"b".repeat(64)} *dist/x.zip\n`);
    expect(map.get("Blog Studio-2.2.0-x64.dmg")).toBe(hex);
    expect(map.get("x.zip")).toBe("b".repeat(64));
  });
  it("sanitizes file names", () => {
    expect(safeFileName("../../evil.dmg")).toBe("evil.dmg");
    expect(safeFileName("..")).toBe("blog-studio-update");
  });
});

describe("createUpdateController", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(
      dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })),
    );
  });

  function setup(opts: { latest: string; payload?: Uint8Array; checksum?: string }) {
    const payload = opts.payload ?? new TextEncoder().encode("installer-bytes");
    const sum =
      opts.checksum ?? createHash("sha256").update(payload).digest("hex");
    const release = {
      tag_name: `v${opts.latest}`,
      name: `Blog Studio v${opts.latest}`,
      html_url: "https://github.com/mxr612/blog-studio/releases/tag/x",
      published_at: "2026-12-09T00:00:00Z",
      body: "notes",
      assets: [
        {
          name: "Blog.Studio-2.2.0-arm64.dmg",
          size: payload.byteLength,
          browser_download_url: "https://example.test/dmg",
        },
        {
          name: "SHA256SUMS.txt",
          browser_download_url: "https://example.test/sums",
        },
      ],
    };
    const fetch = vi.fn(async (url: string) => {
      if (url === LATEST_RELEASE_API) return Response.json(release);
      if (url === "https://example.test/sums") {
        return new Response(`${sum}  Blog Studio-2.2.0-arm64.dmg\n`);
      }
      if (url === "https://example.test/dmg") {
        return new Response(payload, {
          headers: { "content-length": String(payload.byteLength) },
        });
      }
      return new Response("nope", { status: 404 });
    });
    return { fetch, payload };
  }

  async function makeController(fetch: typeof globalThis.fetch) {
    const dir = await mkdtemp(path.join(os.tmpdir(), "blog-studio-update-"));
    dirs.push(dir);
    const openPath = vi.fn(async () => "");
    const showItemInFolder = vi.fn();
    const states: string[] = [];
    const controller = createUpdateController({
      currentVersion: "2.1.0",
      platform: "darwin",
      arch: "arm64",
      fetch,
      downloadsDir: () => dir,
      openPath,
      showItemInFolder,
      broadcast: (s) => states.push(s.status),
    });
    return { controller, dir, openPath, showItemInFolder, states };
  }

  it("reports an available update and downloads + opens it", async () => {
    const { fetch, payload } = setup({ latest: "2.2.0" });
    const { controller, dir, openPath } = await makeController(fetch as never);
    const checked = await controller.check();
    expect(checked.status).toBe("available");
    expect(checked.latestVersion).toBe("2.2.0");
    expect(checked.asset?.name).toBe("Blog.Studio-2.2.0-arm64.dmg");

    const done = await controller.download();
    expect(done.status).toBe("downloaded");
    const file = path.join(dir, "Blog.Studio-2.2.0-arm64.dmg");
    expect(done.filePath).toBe(file);
    expect(new Uint8Array(await readFile(file))).toEqual(payload);
    expect(openPath).toHaveBeenCalledWith(file);
  });

  it("reports up-to-date when the release is not newer", async () => {
    const { fetch } = setup({ latest: "2.1.0" });
    const { controller } = await makeController(fetch as never);
    expect((await controller.check()).status).toBe("up-to-date");
  });

  it("rejects a download whose checksum mismatches and leaves no file", async () => {
    const { fetch } = setup({ latest: "2.2.0", checksum: "0".repeat(64) });
    const { controller, dir, openPath } = await makeController(fetch as never);
    await controller.check();
    await expect(controller.download()).rejects.toThrow(/SHA256/);
    expect(controller.getState().status).toBe("error");
    expect(await readdir(dir)).toEqual([]);
    expect(openPath).not.toHaveBeenCalled();
  });

  it("surfaces network errors as error state", async () => {
    const fetch = vi.fn(async () => new Response("rate limited", { status: 403 }));
    const { controller } = await makeController(fetch as never);
    const s = await controller.check();
    expect(s.status).toBe("error");
    expect(s.error).toMatch(/403/);
  });

  it("supports background silent staging, restart-to-update, silent apply-on-quit, and stale cleanup", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "blog-studio-inplace-"));
    dirs.push(root);
    const updatesDir = path.join(root, "updates");
    const downloadsDir = path.join(root, "downloads");
    const targetApp = path.join(root, "Blog Studio.app");
    await mkdir(path.join(updatesDir, "v2.0.0"), { recursive: true });
    await mkdir(targetApp, { recursive: true });

    const payload = new TextEncoder().encode("fake-zip-bytes");
    const sum = createHash("sha256").update(payload).digest("hex");
    let latestVersion = "2.2.0";
    let includeChecksum = true;
    const makeFetch = () =>
      vi.fn(async (url: string) => {
        if (url === LATEST_RELEASE_API) {
          return Response.json({
            tag_name: `v${latestVersion}`,
            name: `Blog Studio v${latestVersion}`,
            html_url: "https://github.com/mxr612/blog-studio/releases/tag/x",
            published_at: "2026-12-23T00:00:00Z",
            body: "notes",
            assets: [
              {
                name: `Blog.Studio-${latestVersion}-arm64.zip`,
                size: payload.byteLength,
                browser_download_url: "https://example.test/zip",
              },
              {
                name: `Blog.Studio-${latestVersion}-arm64.dmg`,
                size: payload.byteLength,
                browser_download_url: "https://example.test/dmg",
              },
              ...(includeChecksum
                ? [
                    {
                      name: "SHA256SUMS.txt",
                      browser_download_url: "https://example.test/sums",
                    },
                  ]
                : []),
            ],
          });
        }
        if (url === "https://example.test/sums") {
          return new Response(`${sum}  Blog Studio-${latestVersion}-arm64.zip\n`);
        }
        if (url === "https://example.test/zip") {
          return new Response(payload, {
            headers: { "content-length": String(payload.byteLength) },
          });
        }
        return new Response("nope", { status: 404 });
      });

    const spawnSwap = vi.fn();
    const quitApp = vi.fn();
    const states: Array<{ status: string; background: boolean }> = [];
    const stagedBundle = path.join(updatesDir, "v2.2.0", "extracted", "Blog Studio.app");
    const stageUpdate = vi.fn(async () => {
      await mkdir(stagedBundle, { recursive: true });
      return { stagedPath: stagedBundle };
    });
    const resolveInPlaceTarget = vi.fn(async () => ({
      supported: true,
      kind: "mac-app" as const,
      targetPath: targetApp,
    }));

    const controller = createUpdateController({
      currentVersion: "2.1.0",
      platform: "darwin",
      arch: "arm64",
      resolveInPlaceTarget,
      updatesDir: () => updatesDir,
      stageUpdate,
      spawnSwap,
      quitApp,
      autoDownload: true,
      fetch: makeFetch() as never,
      downloadsDir: () => downloadsDir,
      openPath: vi.fn(async () => ""),
      showItemInFolder: vi.fn(),
      broadcast: (s) =>
        states.push({ status: s.status, background: s.background }),
    });

    // Background check silently downloads, verifies checksum, stages, and ends in ready
    const ready = await controller.check({ background: true });
    expect(ready.status).toBe("ready");
    expect(ready.canAutoInstall).toBe(true);
    expect(ready.background).toBe(false);
    expect(ready.asset?.name).toBe("Blog.Studio-2.2.0-arm64.zip");
    expect(existsSync(path.join(updatesDir, "v2.0.0"))).toBe(false);
    expect(states.find((s) => s.status === "downloading")?.background).toBe(true);
    expect(states.find((s) => s.status === "staging")?.background).toBe(true);
    expect(stageUpdate).toHaveBeenCalledTimes(1);

    // Normal quit without clicking Restart -> silent apply on exit (relaunch: false), idempotent
    expect(controller.applyOnQuit()).toBe(true);
    expect(controller.applyOnQuit()).toBe(false);
    expect(spawnSwap).toHaveBeenCalledTimes(1);
    expect(spawnSwap).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "mac-app",
        targetPath: targetApp,
        stagedPath: stagedBundle,
        stageRoot: path.join(updatesDir, "v2.2.0"),
        relaunch: false,
      }),
    );

    // Fresh controller: installAndRestart() triggers quitApp() and applyOnQuit() relaunches
    const spawnSwap2 = vi.fn();
    const quitApp2 = vi.fn();
    const c2 = createUpdateController({
      currentVersion: "2.1.0",
      platform: "darwin",
      arch: "arm64",
      resolveInPlaceTarget,
      updatesDir: () => updatesDir,
      stageUpdate,
      spawnSwap: spawnSwap2,
      quitApp: quitApp2,
      autoDownload: true,
      fetch: makeFetch() as never,
      downloadsDir: () => downloadsDir,
      openPath: vi.fn(async () => ""),
      showItemInFolder: vi.fn(),
      broadcast: () => {},
    });
    await c2.check({ background: true });
    await c2.installAndRestart();
    expect(quitApp2).toHaveBeenCalledTimes(1);
    expect(c2.applyOnQuit()).toBe(true);
    expect(spawnSwap2).toHaveBeenCalledWith(
      expect.objectContaining({ relaunch: true }),
    );

    // Missing checksum refuses in-place auto-update and stays silent in background
    includeChecksum = false;
    const c3 = createUpdateController({
      currentVersion: "2.1.0",
      platform: "darwin",
      arch: "arm64",
      resolveInPlaceTarget,
      updatesDir: () => updatesDir,
      stageUpdate,
      spawnSwap: vi.fn(),
      quitApp: vi.fn(),
      autoDownload: true,
      fetch: makeFetch() as never,
      downloadsDir: () => downloadsDir,
      openPath: vi.fn(async () => ""),
      showItemInFolder: vi.fn(),
      broadcast: () => {},
    });
    const bgNoSum = await c3.check({ background: true });
    expect(bgNoSum.status).toBe("available");
    expect(bgNoSum.error).toBeNull();
    await expect(c3.download({ background: false })).rejects.toThrow(/SHA256SUMS/);

    // Background check error stays silent (idle)
    const cErr = createUpdateController({
      currentVersion: "2.1.0",
      platform: "darwin",
      arch: "arm64",
      resolveInPlaceTarget,
      updatesDir: () => updatesDir,
      stageUpdate,
      spawnSwap: vi.fn(),
      quitApp: vi.fn(),
      autoDownload: true,
      fetch: vi.fn(async () => new Response("boom", { status: 500 })) as never,
      downloadsDir: () => downloadsDir,
      openPath: vi.fn(async () => ""),
      showItemInFolder: vi.fn(),
      broadcast: () => {},
    });
    expect((await cErr.check({ background: true })).status).toBe("idle");

    // up-to-date cleans up leftover v* directories in updatesDir
    latestVersion = "2.1.0";
    includeChecksum = true;
    await mkdir(path.join(updatesDir, "v2.0.9"), { recursive: true });
    const cUpToDate = createUpdateController({
      currentVersion: "2.1.0",
      platform: "darwin",
      arch: "arm64",
      resolveInPlaceTarget,
      updatesDir: () => updatesDir,
      stageUpdate,
      spawnSwap: vi.fn(),
      quitApp: vi.fn(),
      autoDownload: true,
      fetch: makeFetch() as never,
      downloadsDir: () => downloadsDir,
      openPath: vi.fn(async () => ""),
      showItemInFolder: vi.fn(),
      broadcast: () => {},
    });
    expect((await cUpToDate.check({ background: true })).status).toBe("up-to-date");
    expect(await readdir(updatesDir)).toEqual([]);
  });
});

describe("update-installer", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(
      dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })),
    );
  });

  it("resolves valid packaged macOS .app paths and rejects dev, DMG, and AppTranslocation paths", () => {
    expect(
      resolveMacAppBundlePath(
        "/Applications/Blog Studio.app/Contents/MacOS/Blog Studio",
      ),
    ).toBe("/Applications/Blog Studio.app");
    expect(
      resolveMacAppBundlePath(
        "/Users/alice/Applications/Blog Studio.app/Contents/MacOS/Blog Studio",
      ),
    ).toBe("/Users/alice/Applications/Blog Studio.app");
    expect(
      resolveMacAppBundlePath(
        "/Users/alice/git/blog-studio/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
      ),
    ).toBe(
      "/Users/alice/git/blog-studio/node_modules/electron/dist/Electron.app",
    );
    expect(
      resolveMacAppBundlePath(
        "/Volumes/Blog Studio 3.3.0/Blog Studio.app/Contents/MacOS/Blog Studio",
      ),
    ).toBeNull();
    expect(
      resolveMacAppBundlePath(
        "/private/var/folders/xx/AppTranslocation/ABC/d/Blog Studio.app/Contents/MacOS/Blog Studio",
      ),
    ).toBeNull();
    expect(resolveMacAppBundlePath("/usr/local/bin/node")).toBeNull();
  });

  it("detects writable vs unpackaged in-place targets and reads Info.plist version", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "bs-detect-"));
    dirs.push(dir);
    expect(
      await detectInPlaceTarget({
        platform: "darwin",
        isPackaged: false,
        execPath: "/Applications/Blog Studio.app/Contents/MacOS/Blog Studio",
      }),
    ).toEqual({ supported: false, kind: null, targetPath: null });

    const fakeApp = path.join(dir, "Blog Studio.app");
    await mkdir(path.join(fakeApp, "Contents", "MacOS"), { recursive: true });
    const plistPath = path.join(fakeApp, "Contents", "Info.plist");
    await writeFile(
      plistPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleShortVersionString</key>
  <string>3.3.0</string>
</dict></plist>`,
      "utf8",
    );
    expect(await readMacBundleShortVersion(plistPath)).toBe("3.3.0");
    expect(
      await detectInPlaceTarget({
        platform: "darwin",
        isPackaged: true,
        execPath: path.join(fakeApp, "Contents", "MacOS", "Blog Studio"),
      }),
    ).toEqual({ supported: true, kind: "mac-app", targetPath: fakeApp });
  });

  async function waitForLog(logFile: string, needle: string, timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const text = await readFile(logFile, "utf8");
        if (text.includes(needle)) return text;
      } catch {
        // Log not created yet
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    const last = await readFile(logFile, "utf8").catch(() => "(no log)");
    throw new Error(`Timed out waiting for "${needle}" in ${logFile}: ${last}`);
  }

  it.skipIf(process.platform !== "darwin")(
    "atomically swaps a macOS .app bundle after OLD_PID exits and preserves v1 when staged bundle is missing",
    async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), "bs-swap-mac-"));
      dirs.push(root);
      const targetApp = path.join(root, "Blog Studio.app");
      const stageRoot = path.join(root, "updates", "v2.0.0");
      const stagedApp = path.join(stageRoot, "extracted", "Blog Studio.app");
      const logFile = path.join(root, "updates", "last-update.log");

      await mkdir(path.join(targetApp, "Contents", "MacOS"), { recursive: true });
      await writeFile(
        path.join(targetApp, "Contents", "Info.plist"),
        "version-1.0.0",
        "utf8",
      );
      await mkdir(path.join(stagedApp, "Contents", "MacOS"), { recursive: true });
      await writeFile(
        path.join(stagedApp, "Contents", "Info.plist"),
        "version-2.0.0",
        "utf8",
      );

      // 1. Missing staged bundle fails safely without touching v1
      const failLog = path.join(root, "updates", "fail-update.log");
      spawnInPlaceSwap({
        kind: "mac-app",
        pid: 999999,
        targetPath: targetApp,
        stagedPath: path.join(root, "does-not-exist.app"),
        stageRoot,
        relaunch: false,
        logFile: failLog,
      });
      await waitForLog(failLog, "ERROR: staged app bundle missing");
      expect(
        await readFile(path.join(targetApp, "Contents", "Info.plist"), "utf8"),
      ).toBe("version-1.0.0");

      // 2. Real swap waits for dummy PID to exit, replaces target atomically, cleans up staging/backup
      const dummy = spawn(
        process.execPath,
        ["-e", "setTimeout(() => {}, 30000)"],
        { stdio: "ignore" },
      );
      spawnInPlaceSwap({
        kind: "mac-app",
        pid: dummy.pid!,
        targetPath: targetApp,
        stagedPath: stagedApp,
        stageRoot,
        relaunch: false,
        logFile,
      });
      await new Promise((r) => setTimeout(r, 250));
      // Target must still be v1 while OLD_PID is alive
      expect(
        await readFile(path.join(targetApp, "Contents", "Info.plist"), "utf8"),
      ).toBe("version-1.0.0");
      dummy.kill("SIGTERM");

      await waitForLog(logFile, "mac-app swap complete");
      expect(
        await readFile(path.join(targetApp, "Contents", "Info.plist"), "utf8"),
      ).toBe("version-2.0.0");
      expect(existsSync(stageRoot)).toBe(false);
      const remaining = await readdir(root);
      expect(remaining.filter((n) => n.includes(".bak.") || n.includes(".new."))).toEqual([]);
    },
    15_000,
  );
});
