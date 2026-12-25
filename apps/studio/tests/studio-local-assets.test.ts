import { mkdtemp, rm, stat, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_IMAGE_BYTES } from "@mxr612/blog-cli/frontmatter";
import {
  cleanupUploadedLocalAssets,
  hasExistingLocalImages,
  isNetworkFailure,
  LOCAL_ASSETS_DIR,
  resolveStudioAssetPath,
  stageOfflineImage,
  uploadRelativeImagesWithTracking,
  validateImageBytes,
} from "../electron/local-assets.mjs";

const PNG_BYTES = Buffer.from("89504e470d0a1a0a0000000d", "hex");
const JPEG_BYTES = Buffer.from("ffd8ffe00010", "hex");
const GIF_BYTES = Buffer.from("474946383961", "hex");
const WEBP_BYTES = Buffer.from("524946460000000057454250", "hex");

const tempDirs: string[] = [];

async function makeTempWorkspace() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mxr612-studio-assets-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("validateImageBytes and stageOfflineImage", () => {
  it("stages valid PNG, JPEG, GIF, and WebP images under .assets/", async () => {
    const workspace = await makeTempWorkspace();

    const cases = [
      { bytes: PNG_BYTES, ext: ".png", mime: "image/png" },
      { bytes: new Uint8Array(JPEG_BYTES), ext: ".jpg", mime: "image/jpeg" },
      {
        bytes: GIF_BYTES.buffer.slice(
          GIF_BYTES.byteOffset,
          GIF_BYTES.byteOffset + GIF_BYTES.byteLength,
        ),
        ext: ".gif",
        mime: "image/gif",
      },
      { bytes: WEBP_BYTES, ext: ".webp", mime: "image/webp" },
    ];

    for (const item of cases) {
      const staged = await stageOfflineImage(workspace, item.bytes, "photo");
      expect(staged.mime).toBe(item.mime);
      expect(staged.url).toMatch(
        new RegExp(`^\\./\\.assets/[0-9a-f]{64}\\${item.ext}$`),
      );
      const stagedAgain = await stageOfflineImage(
        workspace,
        item.bytes,
        "another-name",
      );
      expect(stagedAgain.url).toBe(staged.url);
      expect(stagedAgain.filePath).toBe(staged.filePath);
      const rel = staged.url.slice(2);
      expect(staged.filePath).toBe(path.join(workspace, rel));
      const info = await stat(staged.filePath);
      expect(info.isFile()).toBe(true);
    }
  });

  it("rejects empty, oversized, and non-image payloads without creating .assets/", async () => {
    const workspace = await makeTempWorkspace();

    expect(() => validateImageBytes(new Uint8Array(0))).toThrow("图片文件为空");

    const oversized = Buffer.alloc(MAX_IMAGE_BYTES + 1);
    PNG_BYTES.copy(oversized);
    expect(() => validateImageBytes(oversized)).toThrow(
      "图片大小超过 5 MB 限制",
    );

    await expect(
      stageOfflineImage(workspace, Buffer.from("not-an-image"), "bad.txt"),
    ).rejects.toThrow("仅支持 PNG、JPEG、GIF 或 WebP 格式的图片");

    await expect(
      stat(path.join(workspace, LOCAL_ASSETS_DIR)),
    ).rejects.toThrow();
  });
});

describe("isNetworkFailure", () => {
  it("returns true for transport failures and false for auth/validation/4xx errors", () => {
    expect(
      isNetworkFailure({ code: "NETWORK_ERROR", message: "offline" }),
    ).toBe(true);
    expect(
      isNetworkFailure(new Error("Request to https://x failed: ECONNREFUSED")),
    ).toBe(true);
    expect(isNetworkFailure(new Error("fetch failed"))).toBe(true);
    expect(isNetworkFailure(new Error("getaddrinfo ENOTFOUND mxr612.io"))).toBe(
      true,
    );

    expect(
      isNetworkFailure({ code: "UNAUTHORIZED", status: 401, message: "401" }),
    ).toBe(false);
    expect(
      isNetworkFailure({ code: "AUTH_REQUIRED", status: 401, message: "auth" }),
    ).toBe(false);
    expect(
      isNetworkFailure({
        code: "VALIDATION_ERROR",
        status: 413,
        message: "too big",
      }),
    ).toBe(false);
    expect(
      isNetworkFailure({ code: "RATE_LIMITED", status: 429, message: "slow" }),
    ).toBe(false);
    expect(isNetworkFailure({ status: 403, message: "WAF blocked" })).toBe(
      false,
    );
    expect(isNetworkFailure(new Error("invalid markdown"))).toBe(false);
    expect(isNetworkFailure(null)).toBe(false);
  });
});

describe("resolveStudioAssetPath", () => {
  it("resolves valid paths strictly inside workspaceDir and blocks traversal", async () => {
    const workspace = await makeTempWorkspace();

    expect(
      resolveStudioAssetPath(
        workspace,
        "studio-asset://local/.assets/test-img.png",
      ),
    ).toBe(path.join(workspace, ".assets", "test-img.png"));

    expect(
      resolveStudioAssetPath(
        workspace,
        "studio-asset://local/with%20space/%E4%B8%AD%E6%96%87.webp?v=1",
      ),
    ).toBe(path.join(workspace, "with space", "中文.webp"));

    expect(
      resolveStudioAssetPath(workspace, "studio-asset://local/../etc/passwd"),
    ).toBeNull();
    expect(
      resolveStudioAssetPath(
        workspace,
        "studio-asset://local/.assets/../../secret.png",
      ),
    ).toBeNull();
    expect(
      resolveStudioAssetPath(
        workspace,
        "studio-asset://local/%2e%2e/etc/passwd",
      ),
    ).toBeNull();
    expect(
      resolveStudioAssetPath(
        workspace,
        "studio-asset://local/.assets/%2e%2e/%2e%2e/secret.png",
      ),
    ).toBeNull();
    expect(
      resolveStudioAssetPath(
        workspace,
        "studio-asset://other-host/.assets/test.png",
      ),
    ).toBeNull();
    expect(
      resolveStudioAssetPath(workspace, "https://example.com/.assets/test.png"),
    ).toBeNull();
    expect(
      resolveStudioAssetPath(workspace, "studio-asset://local/%E0%A4%A"),
    ).toBeNull();
    expect(
      resolveStudioAssetPath("", "studio-asset://local/.assets/test.png"),
    ).toBeNull();
  });
});

describe("uploadRelativeImagesWithTracking and cleanupUploadedLocalAssets", () => {
  it("uploads deduplicated local assets, reuses cache on retries, and preserves user-owned files", async () => {
    const workspace = await makeTempWorkspace();
    const staged = await stageOfflineImage(workspace, PNG_BYTES, "staged.png");

    const userDir = path.join(workspace, "user-img");
    await mkdir(userDir, { recursive: true });
    const userOwnedFile = path.join(userDir, "custom.jpg");
    await writeFile(userOwnedFile, JPEG_BYTES);

    const body = [
      `![first](${staged.url})`,
      `![repeat](${staged.url})`,
      "![custom](./user-img/custom.jpg)",
      "```md",
      `![code-sample](${staged.url})`,
      "```",
    ].join("\n");

    const uploadImage = vi
      .fn()
      .mockResolvedValueOnce({ url: "/uploads/staged-remote.png" })
      .mockResolvedValueOnce({ url: "/uploads/custom-remote.jpg" });
    const uploadedUrlCache = new Map<string, string>();

    const result = await uploadRelativeImagesWithTracking(
      body,
      workspace,
      { uploadImage },
      { workspaceDir: workspace, uploadedUrlCache },
    );

    expect(uploadImage).toHaveBeenCalledTimes(2);
    expect(result.rewrittenCount).toBe(3);
    expect(result.body).toContain("![first](/uploads/staged-remote.png)");
    expect(result.body).toContain("![repeat](/uploads/staged-remote.png)");
    expect(result.body).toContain("![custom](/uploads/custom-remote.jpg)");
    expect(result.body).toContain(`![code-sample](${staged.url})`);
    expect(result.uploadedAssetPaths).toEqual([staged.filePath]);

    // Retrying with the same offline URL uses the cache without touching disk
    const retry = await uploadRelativeImagesWithTracking(
      `![again](${staged.url})`,
      workspace,
      { uploadImage },
      { workspaceDir: workspace, uploadedUrlCache },
    );
    expect(uploadImage).toHaveBeenCalledTimes(2);
    expect(retry.body).toBe("![again](/uploads/staged-remote.png)");
    expect(retry.uploadedAssetPaths).toEqual([staged.filePath]);

    // Retain asset while still referenced in another .md or active draft body
    const otherPostPath = path.join(workspace, "other.md");
    await writeFile(
      otherPostPath,
      `---\ntitle: Other\n---\n\n![keep](${staged.url})\n`,
    );

    const blockedByDisk = await cleanupUploadedLocalAssets(workspace, [
      staged.filePath,
      userOwnedFile,
    ]);
    expect(blockedByDisk).toEqual([]);
    expect((await stat(staged.filePath)).isFile()).toBe(true);

    // Replace disk reference, keep extra memory reference -> still retained
    await writeFile(
      otherPostPath,
      "---\ntitle: Other\n---\n\n![done](/uploads/staged-remote.png)\n",
    );
    const blockedByMemory = await cleanupUploadedLocalAssets(
      workspace,
      [staged.filePath, userOwnedFile],
      [`Still editing ![mem](${staged.url})`],
    );
    expect(blockedByMemory).toEqual([]);
    expect((await stat(staged.filePath)).isFile()).toBe(true);

    // Once unreferenced everywhere, removes staged .assets file but never user-owned files outside .assets/
    const removed = await cleanupUploadedLocalAssets(workspace, [
      staged.filePath,
      userOwnedFile,
    ]);
    expect(removed).toEqual([staged.filePath]);
    await expect(stat(staged.filePath)).rejects.toThrow();
    expect((await stat(userOwnedFile)).isFile()).toBe(true);
  });
});

describe("hasExistingLocalImages and skipMissing upload mode", () => {
  it("detects existing local assets and cached uploads while ignoring missing historical relative links", async () => {
    const workspace = await makeTempWorkspace();
    const staged = await stageOfflineImage(workspace, PNG_BYTES, "staged.png");

    const userDir = path.join(workspace, "img");
    await mkdir(userDir, { recursive: true });
    const userImg = path.join(userDir, "photo.jpg");
    await writeFile(userImg, JPEG_BYTES);

    expect(
      await hasExistingLocalImages(`![staged](${staged.url})`, workspace),
    ).toBe(true);
    expect(
      await hasExistingLocalImages("![user](./img/photo.jpg)", workspace),
    ).toBe(true);

    // Cached uploaded asset still counts even if the file on disk was already removed
    const cachedOnlyPath = path.join(workspace, ".assets", "cached.png");
    const cache = new Map<string, string>([
      [cachedOnlyPath, "/uploads/cached.png"],
    ]);
    expect(
      await hasExistingLocalImages(
        "![cached](./.assets/cached.png)",
        workspace,
        cache,
      ),
    ).toBe(true);

    // Broken historical relative paths, remote URLs, and fenced code blocks return false
    expect(
      await hasExistingLocalImages("![](files/OI生涯.JPG)", workspace),
    ).toBe(false);
    expect(
      await hasExistingLocalImages(
        "![remote](https://example.com/a.png)\n![root](/uploads/b.png)",
        workspace,
      ),
    ).toBe(false);
    expect(
      await hasExistingLocalImages(
        ["```md", `![code](${staged.url})`, "```"].join("\n"),
        workspace,
      ),
    ).toBe(false);
  });

  it("skips missing non-managed relative images when skipMissing is true, while still failing for missing .assets files", async () => {
    const workspace = await makeTempWorkspace();
    const userDir = path.join(workspace, "img");
    await mkdir(userDir, { recursive: true });
    await writeFile(path.join(userDir, "real.png"), PNG_BYTES);

    const uploadImage = vi
      .fn()
      .mockResolvedValueOnce({ url: "/uploads/real.png" });

    const body = [
      "![](files/OI生涯.JPG)",
      "![real](./img/real.png)",
      "![missing](./missing/other.png)",
    ].join("\n\n");

    const res = await uploadRelativeImagesWithTracking(
      body,
      workspace,
      { uploadImage },
      { workspaceDir: workspace, skipMissing: true },
    );

    expect(uploadImage).toHaveBeenCalledTimes(1);
    expect(uploadImage).toHaveBeenCalledWith(path.join(userDir, "real.png"));
    expect(res.rewrittenCount).toBe(1);
    expect(res.body).toContain("![](files/OI生涯.JPG)");
    expect(res.body).toContain("![real](/uploads/real.png)");
    expect(res.body).toContain("![missing](./missing/other.png)");

    const onlyBroken = await uploadRelativeImagesWithTracking(
      "![](files/OI生涯.JPG)",
      workspace,
      { uploadImage },
      { workspaceDir: workspace, skipMissing: true },
    );
    expect(uploadImage).toHaveBeenCalledTimes(1);
    expect(onlyBroken.rewrittenCount).toBe(0);
    expect(onlyBroken.body).toBe("![](files/OI生涯.JPG)");

    const failOnManaged = vi
      .fn()
      .mockRejectedValueOnce(new Error("missing staged asset"));
    await expect(
      uploadRelativeImagesWithTracking(
        "![staged](./.assets/missing.png)",
        workspace,
        { uploadImage: failOnManaged },
        { workspaceDir: workspace, skipMissing: true },
      ),
    ).rejects.toThrow("missing staged asset");
    expect(failOnManaged).toHaveBeenCalledTimes(1);
  });

  it("tracks and caches baseDir/.assets uploads during cross-site push when workspaceDir differs", async () => {
    const sourceWorkspace = await makeTempWorkspace();
    const targetWorkspace = await makeTempWorkspace();
    const staged = await stageOfflineImage(
      sourceWorkspace,
      JPEG_BYTES,
      "cross-site.jpg",
    );

    const uploadImage = vi
      .fn()
      .mockResolvedValueOnce({ url: "/uploads/target-uploaded.jpg" });
    const targetCache = new Map<string, string>();
    const body = `![hero](${staged.url})`;

    const first = await uploadRelativeImagesWithTracking(
      body,
      sourceWorkspace,
      { uploadImage },
      { workspaceDir: targetWorkspace, uploadedUrlCache: targetCache },
    );

    expect(uploadImage).toHaveBeenCalledTimes(1);
    expect(first.body).toBe("![hero](/uploads/target-uploaded.jpg)");
    expect(first.uploadedAssetPaths).toEqual([staged.filePath]);
    expect(first.uploadedEntries).toEqual([
      {
        rawPath: staged.url,
        absPath: staged.filePath,
        remoteUrl: "/uploads/target-uploaded.jpg",
      },
    ]);
    expect(targetCache.get(staged.filePath)).toBe(
      "/uploads/target-uploaded.jpg",
    );

    const retry = await uploadRelativeImagesWithTracking(
      body,
      sourceWorkspace,
      { uploadImage },
      { workspaceDir: targetWorkspace, uploadedUrlCache: targetCache },
    );
    expect(uploadImage).toHaveBeenCalledTimes(1);
    expect(retry.body).toBe("![hero](/uploads/target-uploaded.jpg)");
    expect(retry.uploadedAssetPaths).toEqual([staged.filePath]);
    expect(retry.uploadedEntries).toEqual([
      {
        rawPath: staged.url,
        absPath: staged.filePath,
        remoteUrl: "/uploads/target-uploaded.jpg",
      },
    ]);
  });
});
