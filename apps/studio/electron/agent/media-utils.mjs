import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { open, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectImageMime, MAX_IMAGE_BYTES } from "@mxr612/blog-cli/frontmatter";
import { resolveStudioAssetPath } from "../local-assets.mjs";
import { extractMarkdownImageRefs } from "./document-utils.mjs";
import { assertSafePublicUrl } from "./reference-fetch.mjs";

export { extractMarkdownImageRefs };

export const MAX_AGENT_IMAGE_BYTES = MAX_IMAGE_BYTES;
export const MAX_ATTACHMENTS_PER_MESSAGE = 6;
export const MAX_INLINE_TEXT_ATTACHMENT_BYTES = 64 * 1024;
export const MAX_INLINE_TEXT_ATTACHMENT_CHARS = 24_000;

const DEFAULT_IMAGE_TIMEOUT_MS = 12_000;
const MAX_IMAGE_REDIRECTS = 5;
const USER_AGENT = "BlogStudio/2.2 (+https://github.com/mxr612/blog-studio)";

/**
 * Format byte length as a human-readable size string.
 * @param {number} bytes
 * @returns {string}
 */
export function formatByteSize(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function escapeXmlAttr(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function buildCandidateDirs(options = {}) {
  /** @type {string[]} */
  const dirs = [];
  const seen = new Set();
  const pushDir = (dir) => {
    if (!dir || typeof dir !== "string") return;
    const trimmed = dir.trim();
    if (!trimmed) return;
    const resolved = path.resolve(trimmed);
    if (seen.has(resolved)) return;
    seen.add(resolved);
    dirs.push(resolved);
  };

  if (options.localFilePath && String(options.localFilePath).trim()) {
    pushDir(path.dirname(path.resolve(String(options.localFilePath).trim())));
  }
  if (options.workspaceDir) {
    pushDir(options.workspaceDir);
  }
  if (Array.isArray(options.candidateDirs)) {
    for (const dir of options.candidateDirs) {
      pushDir(dir);
    }
  }
  return dirs;
}

function createLinkedAbortController(timeoutMs, externalSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`图片请求超时（>${timeoutMs}ms）`));
  }, timeoutMs);

  const onAbort = () => {
    controller.abort(externalSignal?.reason ?? new Error("请求已取消"));
  };
  if (externalSignal) {
    if (externalSignal.aborted) onAbort();
    else externalSignal.addEventListener("abort", onAbort, { once: true });
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onAbort);
    },
  };
}

async function readBoundedBinaryResponse(response, maxBytes) {
  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`图片大小超过 ${formatByteSize(maxBytes)} 限制`);
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock?.();
    }
    return Buffer.concat(chunks);
  }

  const ab = await response.arrayBuffer();
  const buf = Buffer.from(ab);
  if (buf.length > maxBytes) {
    throw new Error(`图片大小超过 ${formatByteSize(maxBytes)} 限制`);
  }
  return buf;
}

async function readLocalImageFile(filePath, isSensitivePath) {
  if (isSensitivePath?.(filePath)) {
    return {
      ok: false,
      error: `安全策略禁止读取凭据或私钥路径：${filePath}`,
    };
  }
  let info;
  try {
    info = await stat(filePath);
  } catch (err) {
    return {
      ok: false,
      error: `无法访问图片文件：${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!info.isFile()) {
    return { ok: false, error: `路径不是有效文件：${filePath}` };
  }
  if (info.size === 0) {
    return { ok: false, error: `图片文件为空：${filePath}` };
  }
  if (info.size > MAX_AGENT_IMAGE_BYTES) {
    return {
      ok: false,
      error: `图片大小超过 ${formatByteSize(MAX_AGENT_IMAGE_BYTES)} 限制：${filePath}`,
    };
  }
  const buffer = await readFile(filePath);
  return { ok: true, buffer };
}

async function finalizeImageBuffer(rawBuf, label, resolvedSource, options = {}) {
  if (!rawBuf || rawBuf.length === 0) {
    return { ok: false, error: "图片内容为空" };
  }
  if (rawBuf.length > MAX_AGENT_IMAGE_BYTES) {
    return {
      ok: false,
      error: `图片大小超过 ${formatByteSize(MAX_AGENT_IMAGE_BYTES)} 限制`,
    };
  }
  const mime = detectImageMime(rawBuf);
  if (!mime) {
    return {
      ok: false,
      error: "文件不是受支持的图片格式（仅支持 PNG、JPEG、GIF、WebP）",
    };
  }

  let finalBuf = rawBuf;
  let finalMime = mime;
  let width;
  let height;
  if (typeof options.resizeImage === "function") {
    const resized = await options.resizeImage(rawBuf, mime);
    if (resized?.buffer) {
      finalBuf = Buffer.isBuffer(resized.buffer)
        ? resized.buffer
        : Buffer.from(resized.buffer);
      finalMime = resized.mime || mime;
      width = resized.width;
      height = resized.height;
    }
  }

  return {
    ok: true,
    data: finalBuf.toString("base64"),
    mimeType: finalMime,
    bytes: finalBuf.length,
    ...(typeof width === "number" && typeof height === "number"
      ? { width, height }
      : {}),
    label,
    resolvedSource,
  };
}

/**
 * Load and validate an image from Markdown/chat references (data URL, studio-asset,
 * relative workspace asset path, site-relative `/uploads/...`, file URL, local path,
 * or public http/https URL).
 *
 * @param {string} rawSource
 * @param {{
 *   localFilePath?: string | null,
 *   siteUrl?: string | null,
 *   workspaceDir?: string,
 *   candidateDirs?: string[],
 *   homeDir?: string,
 *   fetchImpl?: typeof fetch,
 *   lookupImpl?: (hostname: string, opts: { all: true }) => Promise<Array<{ address: string }>> | { address: string },
 *   skipDns?: boolean,
 *   resizeImage?: (buffer: Buffer, mime: string) => Promise<{ buffer: Buffer, mime: string, width?: number, height?: number }> | { buffer: Buffer, mime: string, width?: number, height?: number },
 *   isSensitivePath?: (targetPath: string) => boolean,
 *   signal?: AbortSignal,
 *   timeoutMs?: number,
 * }} [options]
 */
export async function loadAgentImage(rawSource, options = {}) {
  const source = String(rawSource ?? "").trim();
  if (!source) {
    return { ok: false, error: "图片路径或链接不能为空" };
  }

  const candidateDirs = buildCandidateDirs(options);
  const homeDir = path.resolve(options.homeDir ?? os.homedir());

  // 1. Inline data URL
  const dataMatch = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(
    source,
  );
  if (dataMatch?.[2]) {
    const rawBuf = Buffer.from(dataMatch[2].replace(/\s+/g, ""), "base64");
    return finalizeImageBuffer(rawBuf, "内联图片", source, options);
  }

  // 2. studio-asset://local/...
  if (source.startsWith("studio-asset://")) {
    for (const dir of candidateDirs) {
      const resolvedPath = resolveStudioAssetPath(dir, source);
      if (!resolvedPath || !existsSync(resolvedPath)) continue;
      const fileRes = await readLocalImageFile(
        resolvedPath,
        options.isSensitivePath,
      );
      if (!fileRes.ok) return fileRes;
      return finalizeImageBuffer(
        fileRes.buffer,
        path.basename(resolvedPath),
        resolvedPath,
        options,
      );
    }
    return { ok: false, error: `未找到本地资源图片：${source}` };
  }

  // 3. Determine whether source is remote HTTP(S) (explicit or site-relative)
  let remoteUrl = "";
  let siteOrigin = null;
  if (options.siteUrl && String(options.siteUrl).trim()) {
    try {
      siteOrigin = new URL(String(options.siteUrl).trim()).origin;
    } catch {
      siteOrigin = null;
    }
  }

  const looksLikePosixFile =
    source.startsWith("/") &&
    !source.startsWith("//") &&
    !source.startsWith("/uploads/") &&
    existsSync(source);

  if (source.startsWith("//")) {
    const proto =
      options.siteUrl && String(options.siteUrl).startsWith("http://")
        ? "http:"
        : "https:";
    remoteUrl = `${proto}${source}`;
  } else if (/^https?:\/\//i.test(source)) {
    remoteUrl = source;
  } else if (source.startsWith("/") && !looksLikePosixFile) {
    if (!options.siteUrl || !String(options.siteUrl).trim()) {
      return {
        ok: false,
        error: `站点相对路径 ${source} 需要关联站点地址才能读取`,
      };
    }
    try {
      remoteUrl = new URL(source, String(options.siteUrl).trim()).toString();
    } catch {
      return { ok: false, error: `无法拼接站点图片地址：${source}` };
    }
  }

  if (remoteUrl) {
    const fetchFn = options.fetchImpl ?? globalThis.fetch;
    if (typeof fetchFn !== "function") {
      return { ok: false, error: "当前运行环境不支持网络请求" };
    }
    const { signal, cleanup } = createLinkedAbortController(
      options.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS,
      options.signal,
    );
    try {
      let currentUrl = remoteUrl;
      /** @type {Response | null} */
      let response = null;
      for (let hop = 0; hop <= MAX_IMAGE_REDIRECTS; hop += 1) {
        let parsed;
        try {
          parsed = new URL(currentUrl);
        } catch {
          return { ok: false, error: `无效的图片 URL：${currentUrl}` };
        }
        const sameOrigin = Boolean(siteOrigin && parsed.origin === siteOrigin);
        if (!sameOrigin) {
          await assertSafePublicUrl(currentUrl, {
            lookupImpl: options.lookupImpl,
            skipDns: options.skipDns,
          });
        }
        const res = await fetchFn(currentUrl, {
          method: "GET",
          redirect: "manual",
          headers: {
            "User-Agent": USER_AGENT,
            Accept: "image/*,*/*;q=0.8",
          },
          signal,
        });
        if (
          res.status >= 300 &&
          res.status < 400 &&
          res.headers.get("location")
        ) {
          if (hop >= MAX_IMAGE_REDIRECTS) {
            return { ok: false, error: "图片重定向次数过多" };
          }
          currentUrl = new URL(
            res.headers.get("location") ?? "",
            currentUrl,
          ).toString();
          continue;
        }
        response = res;
        break;
      }

      if (!response || !response.ok) {
        return {
          ok: false,
          error: `请求图片失败（HTTP ${response?.status ?? "unknown"}）：${currentUrl}`,
        };
      }
      const rawBuf = await readBoundedBinaryResponse(
        response,
        MAX_AGENT_IMAGE_BYTES,
      );
      return await finalizeImageBuffer(rawBuf, currentUrl, currentUrl, options);
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      cleanup();
    }
  }

  // 4. Local file path: file://, ~/, absolute path, or relative path
  let targetFilePath = "";
  if (/^file:\/\//i.test(source)) {
    try {
      targetFilePath = fileURLToPath(source);
    } catch {
      return { ok: false, error: `无效的 file:// 图片路径：${source}` };
    }
  } else if (source === "~" || source.startsWith("~/") || source.startsWith("~\\")) {
    targetFilePath =
      source === "~" ? homeDir : path.join(homeDir, source.slice(2));
  } else if (path.isAbsolute(source)) {
    targetFilePath = path.resolve(source);
  } else {
    const cleanRel = decodeSafeUriSegmentPath(source);
    for (const dir of candidateDirs) {
      const candidate = path.resolve(dir, cleanRel);
      if (existsSync(candidate)) {
        targetFilePath = candidate;
        break;
      }
    }
    if (!targetFilePath && candidateDirs.length > 0) {
      targetFilePath = path.resolve(candidateDirs[0], cleanRel);
    }
  }

  if (!targetFilePath || !existsSync(targetFilePath)) {
    return { ok: false, error: `未找到图片文件：${source}` };
  }

  const fileRes = await readLocalImageFile(
    targetFilePath,
    options.isSensitivePath,
  );
  if (!fileRes.ok) return fileRes;

  return finalizeImageBuffer(
    fileRes.buffer,
    path.basename(targetFilePath),
    targetFilePath,
    options,
  );
}

function decodeSafeUriSegmentPath(rel) {
  return String(rel ?? "")
    .split("/")
    .map((seg) => {
      try {
        return decodeURIComponent(seg);
      } catch {
        return seg;
      }
    })
    .join(path.sep);
}

async function readBoundedLocalFilePrefix(filePath, maxBytes) {
  const handle = await open(filePath, "r");
  try {
    const info = await handle.stat();
    const buf = Buffer.alloc(Math.min(info.size, maxBytes));
    let bytesRead = 0;
    while (bytesRead < buf.length) {
      const res = await handle.read(
        buf,
        bytesRead,
        buf.length - bytesRead,
        bytesRead,
      );
      if (res.bytesRead === 0) break;
      bytesRead += res.bytesRead;
    }
    return {
      totalBytes: info.size,
      prefixBuffer: buf.subarray(0, bytesRead),
      truncatedByBytes: info.size > maxBytes,
    };
  } finally {
    await handle.close();
  }
}

/**
 * Convert user composer attachments into Pi agent content blocks, persisted
 * lightweight attachment metadata, and optimistic display attachment entries.
 *
 * @param {any[] | undefined | null} rawAttachments
 * @param {{
 *   resizeImage?: (buffer: Buffer, mime: string) => Promise<{ buffer: Buffer, mime: string, width?: number, height?: number }> | { buffer: Buffer, mime: string, width?: number, height?: number },
 *   isSensitivePath?: (targetPath: string) => boolean,
 * }} [options]
 */
export async function prepareUserAttachments(rawAttachments, options = {}) {
  const items = Array.isArray(rawAttachments)
    ? rawAttachments.slice(0, MAX_ATTACHMENTS_PER_MESSAGE)
    : [];

  /** @type {Array<{ type: "text", text: string } | { type: "image", data: string, mimeType: string }>} */
  const contentBlocks = [];
  /** @type {Array<{ id: string, kind: "image" | "file", name: string, mimeType: string, size: number, localPath?: string }>} */
  const displayMeta = [];
  /** @type {Array<{ id: string, kind: "image" | "file", name: string, mimeType: string, size: number, localPath?: string, previewUrl?: string }>} */
  const previewAttachments = [];
  let imageCount = 0;
  let fileCount = 0;

  for (const item of items) {
    if (!item || typeof item !== "object") continue;

    const id =
      typeof item.id === "string" && item.id.trim()
        ? item.id.trim()
        : `att_${randomUUID().slice(0, 8)}`;
    const localPath =
      typeof item.localPath === "string" && item.localPath.trim()
        ? path.resolve(item.localPath.trim())
        : "";
    if (localPath && options.isSensitivePath?.(localPath)) {
      throw new Error(`安全策略禁止附带凭据或私钥文件：${localPath}`);
    }

    const fallbackName =
      localPath ? path.basename(localPath) : item.kind === "image" ? "image.png" : "attachment.txt";
    const name =
      typeof item.name === "string" && item.name.trim()
        ? item.name.trim()
        : fallbackName;

    // Resolve image payload either from explicit dataBase64 or local disk path
    let imageBuffer = null;
    if (typeof item.dataBase64 === "string" && item.dataBase64.trim()) {
      const stripped = item.dataBase64
        .trim()
        .replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "");
      imageBuffer = Buffer.from(stripped, "base64");
    } else if (item.kind === "image" && localPath && existsSync(localPath)) {
      const info = await stat(localPath);
      if (info.size > MAX_AGENT_IMAGE_BYTES) {
        throw new Error(
          `图片「${name}」超过 ${formatByteSize(MAX_AGENT_IMAGE_BYTES)} 限制`,
        );
      }
      imageBuffer = await readFile(localPath);
    }

    // Also auto-detect image files dragged with kind === "file"
    let detectedMime = imageBuffer ? detectImageMime(imageBuffer) : null;
    if (!imageBuffer && localPath && existsSync(localPath)) {
      const info = await stat(localPath);
      if (info.isFile() && info.size > 0 && info.size <= MAX_AGENT_IMAGE_BYTES) {
        const head = await readBoundedLocalFilePrefix(localPath, 32);
        const headMime = detectImageMime(head.prefixBuffer);
        if (headMime) {
          imageBuffer = await readFile(localPath);
          detectedMime = detectImageMime(imageBuffer) ?? headMime;
        }
      }
    }

    if (imageBuffer || item.kind === "image") {
      if (!imageBuffer || imageBuffer.length === 0) {
        throw new Error(`图片「${name}」内容为空或无法读取`);
      }
      if (imageBuffer.length > MAX_AGENT_IMAGE_BYTES) {
        throw new Error(
          `图片「${name}」超过 ${formatByteSize(MAX_AGENT_IMAGE_BYTES)} 限制`,
        );
      }
      const mime = detectedMime || detectImageMime(imageBuffer);
      if (!mime) {
        throw new Error(
          `文件「${name}」不是受支持的图片格式（仅支持 PNG、JPEG、GIF、WebP）`,
        );
      }
      let finalBuf = imageBuffer;
      let finalMime = mime;
      if (typeof options.resizeImage === "function") {
        const resized = await options.resizeImage(imageBuffer, mime);
        if (resized?.buffer) {
          finalBuf = Buffer.isBuffer(resized.buffer)
            ? resized.buffer
            : Buffer.from(resized.buffer);
          finalMime = resized.mime || mime;
        }
      }

      const dataBase64 = finalBuf.toString("base64");
      contentBlocks.push({
        type: "text",
        text: `[附件图片：${name}（${finalMime}，${formatByteSize(finalBuf.length)}）]`,
      });
      contentBlocks.push({
        type: "image",
        data: dataBase64,
        mimeType: finalMime,
      });

      const meta = {
        id,
        kind: /** @type {const} */ ("image"),
        name,
        mimeType: finalMime,
        size: finalBuf.length,
        ...(localPath ? { localPath } : {}),
      };
      displayMeta.push(meta);
      previewAttachments.push({
        ...meta,
        previewUrl: `data:${finalMime};base64,${dataBase64}`,
      });
      imageCount += 1;
      continue;
    }

    // Non-image file attachment
    const rawMime =
      typeof item.mimeType === "string" && item.mimeType.trim()
        ? item.mimeType.trim()
        : "application/octet-stream";
    let declaredSize = Math.max(0, Number(item.size ?? 0) || 0);
    let inlineText =
      typeof item.textContent === "string" ? item.textContent : null;
    let isBinary = false;
    let truncated = false;

    if (inlineText !== null) {
      if (inlineText.length > MAX_INLINE_TEXT_ATTACHMENT_CHARS) {
        inlineText = inlineText.slice(0, MAX_INLINE_TEXT_ATTACHMENT_CHARS);
        truncated = true;
      }
      if (!declaredSize) {
        declaredSize = Buffer.byteLength(inlineText, "utf8");
      }
    } else if (localPath && existsSync(localPath)) {
      const info = await stat(localPath);
      if (info.isDirectory()) {
        contentBlocks.push({
          type: "text",
          text: `<attached_file name="${escapeXmlAttr(name)}" path="${escapeXmlAttr(localPath)}" type="directory">（目录引用；可使用 read_file 查看目录内容）</attached_file>`,
        });
        const meta = {
          id,
          kind: /** @type {const} */ ("file"),
          name,
          mimeType: "inode/directory",
          size: 0,
          localPath,
        };
        displayMeta.push(meta);
        previewAttachments.push(meta);
        fileCount += 1;
        continue;
      }
      declaredSize = info.size;
      const prefix = await readBoundedLocalFilePrefix(
        localPath,
        MAX_INLINE_TEXT_ATTACHMENT_BYTES + 1,
      );
      const probeLen = Math.min(prefix.prefixBuffer.length, 4096);
      for (let k = 0; k < probeLen; k += 1) {
        if (prefix.prefixBuffer[k] === 0) {
          isBinary = true;
          break;
        }
      }
      if (!isBinary) {
        const slicedBuf =
          prefix.prefixBuffer.length > MAX_INLINE_TEXT_ATTACHMENT_BYTES
            ? prefix.prefixBuffer.subarray(0, MAX_INLINE_TEXT_ATTACHMENT_BYTES)
            : prefix.prefixBuffer;
        inlineText = slicedBuf.toString("utf8");
        truncated =
          prefix.totalBytes > MAX_INLINE_TEXT_ATTACHMENT_BYTES ||
          inlineText.length > MAX_INLINE_TEXT_ATTACHMENT_CHARS;
        if (inlineText.length > MAX_INLINE_TEXT_ATTACHMENT_CHARS) {
          inlineText = inlineText.slice(0, MAX_INLINE_TEXT_ATTACHMENT_CHARS);
        }
      }
    } else {
      isBinary = true;
    }

    const sizeLabel = formatByteSize(declaredSize);
    if (inlineText !== null && !isBinary) {
      const truncateNotice =
        truncated && localPath
          ? "\n…（已截断，可调用 read_file 继续读取完整文件）"
          : truncated
            ? "\n…（内容已截断）"
            : "";
      contentBlocks.push({
        type: "text",
        text: `<attached_file name="${escapeXmlAttr(name)}"${localPath ? ` path="${escapeXmlAttr(localPath)}"` : ""} size="${escapeXmlAttr(sizeLabel)}"${truncated ? ' truncated="true"' : ""}>\n${inlineText}${truncateNotice}\n</attached_file>`,
      });
    } else {
      contentBlocks.push({
        type: "text",
        text: `<attached_file name="${escapeXmlAttr(name)}"${localPath ? ` path="${escapeXmlAttr(localPath)}"` : ""} mime="${escapeXmlAttr(rawMime)}" size="${escapeXmlAttr(sizeLabel)}">（二进制文件，未内联文本内容${localPath ? "；如需进一步处理可结合本地路径与已安装 Skill / bash 工具" : ""}）</attached_file>`,
      });
    }

    const meta = {
      id,
      kind: /** @type {const} */ ("file"),
      name,
      mimeType: rawMime,
      size: declaredSize,
      ...(localPath ? { localPath } : {}),
    };
    displayMeta.push(meta);
    previewAttachments.push(meta);
    fileCount += 1;
  }

  return {
    contentBlocks,
    displayMeta,
    previewAttachments,
    imageCount,
    fileCount,
  };
}
