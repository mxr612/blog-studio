import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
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

  it("picks per-arch dmg on macOS", () => {
    expect(pick({ platform: "darwin", arch: "arm64" })).toBe(
      "Blog.Studio-2.2.0-arm64.dmg",
    );
    expect(pick({ platform: "darwin", arch: "x64" })).toBe(
      "Blog.Studio-2.2.0-x64.dmg",
    );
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
});
