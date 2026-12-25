import { createHash } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import {
  detectImageMime,
  extractPostFromMarkdown,
  findLocalImages,
  imageExtensionForMime,
  MAX_IMAGE_BYTES,
  rewriteMarkdownImages,
} from "@mxr612/blog-cli/frontmatter";

export const LOCAL_ASSETS_DIR = ".assets";

const NON_NETWORK_ERROR_CODES = new Set([
  "AUTH_REQUIRED",
  "UNAUTHORIZED",
  "VALIDATION_ERROR",
  "USAGE_ERROR",
  "NOT_FOUND",
  "CONFLICT",
  "AMBIGUOUS_REF",
  "RATE_LIMITED",
]);

const NETWORK_ERROR_RE =
  /NETWORK_ERROR|Request to .+ failed|fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|ERR_NETWORK/i;

/**
 * Determine whether an upload error represents an offline / transport failure
 * (never auth, validation, or 4xx client/server rejection).
 * @param {unknown} error
 * @returns {boolean}
 */
export function isNetworkFailure(error) {
  if (!error) return false;
  if (typeof error === "object") {
    const record = /** @type {{ code?: unknown, status?: unknown }} */ (error);
    if (
      typeof record.code === "string" &&
      NON_NETWORK_ERROR_CODES.has(record.code)
    ) {
      return false;
    }
    if (
      typeof record.status === "number" &&
      record.status >= 400 &&
      record.status < 500
    ) {
      return false;
    }
    if (record.code === "NETWORK_ERROR") {
      return true;
    }
  }
  const message = error instanceof Error ? error.message : String(error);
  return NETWORK_ERROR_RE.test(message);
}

/**
 * Validate raw image bytes for size and magic-byte image MIME type.
 * @param {Uint8Array | Buffer | ArrayBuffer | ArrayBufferView} bytes
 * @returns {{ buffer: Buffer, mime: "image/png" | "image/jpeg" | "image/gif" | "image/webp", ext: ".png" | ".jpg" | ".gif" | ".webp" }}
 */
export function validateImageBytes(bytes) {
  let buffer;
  if (Buffer.isBuffer(bytes)) {
    buffer = bytes;
  } else if (bytes instanceof Uint8Array) {
    buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  } else if (ArrayBuffer.isView(bytes)) {
    buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  } else if (bytes instanceof ArrayBuffer) {
    buffer = Buffer.from(bytes);
  } else {
    buffer = Buffer.alloc(0);
  }

  if (buffer.length === 0) {
    throw new Error("图片文件为空");
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new Error("图片大小超过 5 MB 限制");
  }
  const mime = detectImageMime(buffer);
  const ext = imageExtensionForMime(mime);
  if (!mime || !ext) {
    throw new Error("仅支持 PNG、JPEG、GIF 或 WebP 格式的图片");
  }
  return { buffer, mime, ext };
}

/**
 * Save validated image bytes into `<workspaceDir>/.assets/<uuid><ext>` for offline drafting.
 * @param {string} workspaceDir
 * @param {Uint8Array | Buffer | ArrayBuffer | ArrayBufferView} bytes
 * @param {string} [_filename]
 * @returns {Promise<{ url: string, filePath: string, mime: string }>}
 */
export async function stageOfflineImage(workspaceDir, bytes, _filename) {
  const { buffer, mime, ext } = validateImageBytes(bytes);
  const assetsDir = path.join(path.resolve(workspaceDir), LOCAL_ASSETS_DIR);
  await mkdir(assetsDir, { recursive: true });
  const assetName = `${createHash("sha256").update(buffer).digest("hex")}${ext}`;
  const filePath = path.join(assetsDir, assetName);
  await writeFile(filePath, buffer);
  return {
    url: `./${LOCAL_ASSETS_DIR}/${assetName}`,
    filePath,
    mime,
  };
}

/**
 * Check whether `targetPath` is strictly inside `baseDir`.
 * @param {string} baseDir
 * @param {string} targetPath
 * @returns {boolean}
 */
export function isPathInsideDir(baseDir, targetPath) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(String(targetPath));
  const rel = path.relative(resolvedBase, resolvedTarget);
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Resolve a `studio-asset://local/...` URL strictly inside `workspaceDir`.
 * Returns `null` for malformed URLs, wrong scheme/host, or path traversal.
 * @param {string} workspaceDir
 * @param {string} requestUrl
 * @returns {string | null}
 */
export function resolveStudioAssetPath(workspaceDir, requestUrl) {
  if (!workspaceDir) return null;
  const rawUrl = String(requestUrl);
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "studio-asset:" || parsed.hostname !== "local") {
    return null;
  }

  // Reject explicit traversal or backslash segments before WHATWG URL dot-clamping
  const rawMatch = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\/[^/?#]*(\/[^?#]*)?/.exec(
    rawUrl,
  );
  if (rawMatch?.[1]) {
    for (const rawSeg of rawMatch[1].split("/")) {
      if (!rawSeg) continue;
      let decodedSeg;
      try {
        decodedSeg = decodeURIComponent(rawSeg);
      } catch {
        return null;
      }
      if (
        decodedSeg === ".." ||
        decodedSeg.includes("\\") ||
        decodedSeg.includes("\0")
      ) {
        return null;
      }
    }
  }

  let decodedRel;
  try {
    decodedRel = decodeURIComponent(parsed.pathname).replace(/^\/+/, "");
  } catch {
    return null;
  }
  if (!decodedRel || decodedRel.includes("\0")) {
    return null;
  }
  const candidate = path.resolve(workspaceDir, decodedRel);
  if (!isPathInsideDir(workspaceDir, candidate)) {
    return null;
  }
  return candidate;
}

/**
 * Check whether Markdown references at least one local relative image file that
 * actually exists on disk (or is already cached as an uploaded staged asset).
 * Broken historical relative links (e.g. imported `files/foo.jpg`) return false
 * so they do not trigger endless background sync retries.
 * @param {unknown} body
 * @param {string} baseDir
 * @param {Map<string, string>} [uploadedUrlCache]
 * @returns {Promise<boolean>}
 */
export async function hasExistingLocalImages(body, baseDir, uploadedUrlCache) {
  if (typeof body !== "string" || !body.includes("![")) return false;
  const localRefs = findLocalImages(body);
  if (localRefs.length === 0) return false;

  const seen = new Set();
  for (const ref of localRefs) {
    const absImg = path.resolve(baseDir, ref.rawPath);
    if (seen.has(absImg)) continue;
    seen.add(absImg);
    if (uploadedUrlCache?.has(absImg)) return true;
    try {
      const info = await stat(absImg);
      if (info.isFile()) return true;
    } catch {
      // Missing or unreadable historical relative links do not count as pending assets
    }
  }
  return false;
}

/**
 * Upload local relative Markdown images and track any managed `.assets/` files uploaded.
 * @param {string} body
 * @param {string} baseDir
 * @param {{ uploadImage: (filePath: string) => Promise<{ url: string }> }} client
 * @param {{ workspaceDir?: string, uploadedUrlCache?: Map<string, string>, skipMissing?: boolean }} [options]
 * @returns {Promise<{ body: string, rewrittenCount: number, uploadedAssetPaths: string[], uploadedEntries: Array<{ rawPath: string, absPath: string, remoteUrl: string }> }>}
 */
export async function uploadRelativeImagesWithTracking(
  body,
  baseDir,
  client,
  options = {},
) {
  const localRefs = findLocalImages(body);
  if (localRefs.length === 0) {
    return {
      body,
      rewrittenCount: 0,
      uploadedAssetPaths: [],
      uploadedEntries: [],
    };
  }

  const managedAssetDirs = [];
  const seenAssetDirs = new Set();
  for (const dirCandidate of [baseDir, options.workspaceDir]) {
    if (!dirCandidate) continue;
    const assetDir = path.resolve(dirCandidate, LOCAL_ASSETS_DIR);
    if (!seenAssetDirs.has(assetDir)) {
      seenAssetDirs.add(assetDir);
      managedAssetDirs.push(assetDir);
    }
  }
  const urlMap = new Map();
  /** @type {string[]} */
  const uploadedAssetPaths = [];
  /** @type {Array<{ rawPath: string, absPath: string, remoteUrl: string }>} */
  const uploadedEntries = [];
  const seenAssets = new Set();

  for (const ref of localRefs) {
    if (urlMap.has(ref.rawPath)) continue;
    const absImg = path.resolve(baseDir, ref.rawPath);
    const isManagedAsset = managedAssetDirs.some((dir) =>
      isPathInsideDir(dir, absImg),
    );
    let remoteUrl = options.uploadedUrlCache?.get(absImg);
    if (!remoteUrl) {
      if (options.skipMissing && !isManagedAsset) {
        let missing = false;
        try {
          const info = await stat(absImg);
          missing = !info.isFile();
        } catch (error) {
          const code =
            error && typeof error === "object" && "code" in error
              ? error.code
              : null;
          if (code === "ENOENT" || code === "ENOTDIR") {
            missing = true;
          } else {
            throw error;
          }
        }
        if (missing) continue;
      }
      const uploaded = await client.uploadImage(absImg);
      remoteUrl = uploaded.url;
      if (isManagedAsset) {
        options.uploadedUrlCache?.set(absImg, remoteUrl);
      }
    }
    urlMap.set(ref.rawPath, remoteUrl);
    uploadedEntries.push({
      rawPath: ref.rawPath,
      absPath: absImg,
      remoteUrl,
    });
    if (isManagedAsset && !seenAssets.has(absImg)) {
      seenAssets.add(absImg);
      uploadedAssetPaths.push(absImg);
    }
  }

  if (urlMap.size === 0) {
    return {
      body,
      rewrittenCount: 0,
      uploadedAssetPaths: [],
      uploadedEntries: [],
    };
  }

  const rewritten = rewriteMarkdownImages(body, urlMap);
  return {
    body: rewritten.body,
    rewrittenCount: rewritten.rewrittenCount,
    uploadedAssetPaths,
    uploadedEntries,
  };
}

/**
 * Unlink uploaded temporary files inside `<workspaceDir>/.assets/` that are no longer
 * referenced by any workspace Markdown file or active in-memory draft body.
 * @param {string} workspaceDir
 * @param {Iterable<string>} candidateAssetPaths
 * @param {string[]} [extraReferencedBodies]
 * @returns {Promise<string[]>}
 */
export async function cleanupUploadedLocalAssets(
  workspaceDir,
  candidateAssetPaths,
  extraReferencedBodies = [],
) {
  if (!workspaceDir) return [];
  const candidates = Array.from(candidateAssetPaths ?? []);
  if (candidates.length === 0) return [];

  const resolvedWorkspace = path.resolve(workspaceDir);
  const assetsDir = path.resolve(resolvedWorkspace, LOCAL_ASSETS_DIR);
  const stillReferenced = new Set();

  /** @param {string} mdBody */
  const addReferencedFromBody = (mdBody) => {
    for (const ref of findLocalImages(mdBody)) {
      stillReferenced.add(path.resolve(resolvedWorkspace, ref.rawPath));
    }
  };

  const entries = await readdir(resolvedWorkspace, {
    withFileTypes: true,
  }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const filePath = path.join(resolvedWorkspace, entry.name);
    try {
      const raw = await readFile(filePath, "utf8");
      let body = raw;
      try {
        body = extractPostFromMarkdown(raw).body;
      } catch {
        // Fall back to raw text if frontmatter cannot be parsed
      }
      addReferencedFromBody(body);
    } catch {
      // Ignore unreadable files when scanning references
    }
  }

  for (const extra of extraReferencedBodies) {
    if (typeof extra === "string" && extra) {
      addReferencedFromBody(extra);
    }
  }

  /** @type {string[]} */
  const removed = [];
  for (const candidate of candidates) {
    const resolved = path.resolve(String(candidate));
    if (!isPathInsideDir(assetsDir, resolved)) continue;
    if (stillReferenced.has(resolved)) continue;
    try {
      await unlink(resolved);
      removed.push(resolved);
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        removed.push(resolved);
      }
    }
  }
  return removed;
}
