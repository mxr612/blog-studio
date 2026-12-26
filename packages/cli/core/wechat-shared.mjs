import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { deflateSync } from "node:zlib";
import {
  detectImageMime,
  imageExtensionForMime,
} from "./frontmatter.mjs";
import {
  computeCenteredCropSpec,
  extractCropSpecsFromCoverInfo,
  formatWechatDraftPostId,
  formatWechatPublishedPostId,
  isPublishedWechatPostId,
  normalizeWechatCropSpec,
  normalizeWechatThemeId,
  parseWechatCompositePostId,
  parseWechatCropSpec,
  WECHAT_LIMITS,
  WECHAT_THEMES,
} from "./site-utils.mjs";
import {
  renderWechatArticleHtml,
  stripLeadingFrontmatter,
  unescapeMarkdownText,
} from "./wechat-render.mjs";
import { decodeHtmlEntities } from "./wechat-html-to-md.mjs";

export {
  computeCenteredCropSpec,
  extractCropSpecsFromCoverInfo,
  formatWechatDraftPostId,
  formatWechatPublishedPostId,
  isPublishedWechatPostId,
  normalizeWechatCropSpec,
  parseWechatCompositePostId,
  parseWechatCropSpec,
  WECHAT_LIMITS,
};

export const WECHAT_MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/**
 * Validate rendered WeChat HTML content against official OpenAPI size limits
 * (< 20,000 characters and < 1 MB UTF-8 bytes).
 * @param {string} html
 * @param {{ title?: string }} [options]
 * @returns {{
 *   ok: boolean,
 *   charCount: number,
 *   byteCount: number,
 *   maxChars: number,
 *   maxBytes: number,
 *   errors: string[],
 * }}
 */
export function validateWechatArticleContent(html, { title = "" } = {}) {
  const source = String(html ?? "");
  const charCount = [...source].length;
  const byteCount = Buffer.byteLength(source, "utf8");
  const maxChars = WECHAT_LIMITS.contentMaxChars;
  const maxBytes = WECHAT_LIMITS.contentMaxBytes;
  /** @type {string[]} */
  const errors = [];
  const label = String(title ?? "").trim() ? `「${String(title).trim()}」` : "文章";
  if (charCount >= maxChars) {
    errors.push(
      `${label}正文 HTML 长度为 ${charCount} 字符，超出微信接口上限（须少于 ${maxChars} 字符）`,
    );
  }
  if (byteCount >= maxBytes) {
    const mb = (byteCount / (1024 * 1024)).toFixed(2);
    errors.push(
      `${label}正文 HTML 体积为 ${mb} MB，超出微信接口上限（须小于 1 MB）`,
    );
  }
  return {
    ok: errors.length === 0,
    charCount,
    byteCount,
    maxChars,
    maxBytes,
    errors,
  };
}

/**
 * Truncate a string by Unicode code points without splitting surrogate pairs.
 * @param {string} raw
 * @param {number} maxChars
 * @returns {string}
 */
export function truncateWechatText(raw, maxChars) {
  const str = String(raw ?? "").trim();
  if (!str || maxChars <= 0) return "";
  const chars = [...str];
  if (chars.length <= maxChars) return str;
  return chars.slice(0, maxChars).join("");
}

/**
 * Check whether an image URL is already hosted on WeChat's official CDN.
 * @param {string} rawUrl
 * @returns {boolean}
 */
export function isWechatCdnUrl(rawUrl) {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed.startsWith("//") ? `https:${trimmed}` : trimmed);
    const host = parsed.hostname.toLowerCase();
    return (
      host === "mmbiz.qpic.cn" ||
      host.endsWith(".mmbiz.qpic.cn") ||
      host === "mmecoa.qpic.cn" ||
      host.endsWith(".mmecoa.qpic.cn") ||
      host === "mmbiz.qlogo.cn" ||
      host.endsWith(".mmbiz.qlogo.cn") ||
      host === "mmecoa.qlogo.cn" ||
      host.endsWith(".mmecoa.qlogo.cn")
    );
  } catch {
    return false;
  }
}

/**
 * Extract unique `src` attribute values from `<img>` tags in HTML.
 * @param {string} html
 * @returns {string[]}
 */
export function extractImageSrcsFromHtml(html) {
  const out = [];
  const seen = new Set();
  const re = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  let m;
  while ((m = re.exec(String(html ?? ""))) !== null) {
    const decoded = decodeHtmlEntities(m[1] ?? m[2] ?? m[3] ?? "").trim();
    if (!decoded || seen.has(decoded)) continue;
    seen.add(decoded);
    out.push(decoded);
  }
  return out;
}

/**
 * Collect unique `src` values of `<img data-blog-studio-math="...">` elements so
 * rendered formulas are never used as the fallback article cover thumbnail.
 * @param {string} html
 * @returns {Set<string>}
 */
function extractMathImageSrcsFromHtml(html) {
  const mathSrcs = new Set();
  const imgTagRe = /<img\b([^>]*)>/gi;
  let tagMatch;
  while ((tagMatch = imgTagRe.exec(String(html ?? ""))) !== null) {
    const attrs = tagMatch[1] ?? "";
    if (!/\bdata-blog-studio-math\s*=/i.test(attrs)) continue;
    const srcMatch = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(
      attrs,
    );
    if (!srcMatch) continue;
    const decoded = decodeHtmlEntities(
      srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? "",
    ).trim();
    if (decoded) mathSrcs.add(decoded);
  }
  return mathSrcs;
}

/**
 * Replace `src` attribute values in `<img ...>` tags using an exact `rawSrc -> remoteUrl` map.
 * @param {string} html
 * @param {Map<string, string> | Record<string, string>} urlMap
 * @returns {{ html: string, replacedCount: number }}
 */
export function replaceHtmlImageSrcs(html, urlMap) {
  let replacedCount = 0;
  const lookup = (/** @type {string} */ k) =>
    urlMap instanceof Map
      ? urlMap.get(k)
      : urlMap && typeof urlMap === "object" && Object.hasOwn(urlMap, k)
        ? urlMap[k]
        : undefined;

  const escapeAttr = (/** @type {string} */ v) =>
    v
      .replaceAll("&", "&amp;")
      .replaceAll('"', "&quot;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");

  const nextHtml = String(html ?? "").replace(
    /(<img\b[^>]*\bsrc\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (full, prefix, dq, sq, bare) => {
      const raw = decodeHtmlEntities(dq ?? sq ?? bare ?? "").trim();
      const mapped = lookup(raw);
      if (!mapped || mapped === raw) return full;
      replacedCount += 1;
      return `${prefix}"${escapeAttr(mapped)}"`;
    },
  );
  return { html: nextHtml, replacedCount };
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/**
 * @param {Buffer} buf
 * @returns {number}
 */
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = (CRC32_TABLE[(c ^ (buf[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * @param {string} type
 * @param {Buffer} data
 * @returns {Buffer}
 */
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/**
 * Parse a `#rrggbb` hex string into RGB bytes.
 * @param {string} hex
 * @returns {[number, number, number]}
 */
function parseHexRgb(hex) {
  const cleaned = String(hex ?? "")
    .trim()
    .replace(/^#/, "");
  if (/^[0-9a-f]{6}$/i.test(cleaned)) {
    return [
      Number.parseInt(cleaned.slice(0, 2), 16),
      Number.parseInt(cleaned.slice(2, 4), 16),
      Number.parseInt(cleaned.slice(4, 6), 16),
    ];
  }
  return [7, 193, 96];
}

/**
 * Generate a valid PNG cover banner buffer using Node's built-in zlib (zero external deps).
 * @param {string} [accentHex]
 * @param {{ width?: number, height?: number }} [dimensions]
 * @returns {Buffer}
 */
export function generateFallbackCoverPng(
  accentHex = "#07c160",
  { width = 360, height = 160 } = {},
) {
  const [r0, g0, b0] = parseHexRgb(accentHex);
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter None
    const tY = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x += 1) {
      const tX = x / Math.max(1, width - 1);
      const blend = 0.85 + 0.15 * (1 - 0.5 * (tX + tY));
      const px = rowStart + 1 + x * 3;
      raw[px] = Math.min(255, Math.max(0, Math.round(r0 * blend)));
      raw[px + 1] = Math.min(255, Math.max(0, Math.round(g0 * blend)));
      raw[px + 2] = Math.min(255, Math.max(0, Math.round(b0 * blend)));
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = deflateSync(raw, { level: 6 });
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Decode a `data:image/...;base64,...` URI into a raw Buffer.
 * @param {string} dataUrl
 * @returns {{ buffer: Buffer, ext: string } | null}
 */
function decodeDataImageUrl(dataUrl) {
  const m =
    /^data:image\/([a-z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(
      dataUrl.trim(),
    );
  if (!m) return null;
  const subtype = (m[1] ?? "").toLowerCase();
  const ext =
    subtype === "jpeg" || subtype === "jpg"
      ? ".jpg"
      : subtype === "gif"
        ? ".gif"
        : subtype === "webp"
          ? ".webp"
          : ".png";
  return {
    buffer: Buffer.from((m[2] ?? "").replace(/\s+/g, ""), "base64"),
    ext,
  };
}

/**
 * Resolve and read image bytes from a data URI, local path, `studio-asset://` URL, or HTTP(S) URL.
 * @param {string} rawSrc
 * @param {{
 *   baseDir?: string,
 *   originSiteUrl?: string | null,
 *   resolveLocalAssetPath?: (assetUrl: string) => string | null,
 *   fetchImpl?: typeof globalThis.fetch,
 * }} options
 * @returns {Promise<{ buffer: Buffer, filename: string, mime: string }>}
 */
export async function loadWechatImageBytes(
  rawSrc,
  {
    baseDir = process.cwd(),
    originSiteUrl = null,
    resolveLocalAssetPath,
    fetchImpl = globalThis.fetch,
  } = {},
) {
  const src = String(rawSrc ?? "").trim();
  if (!src) {
    throw new Error("Image source is empty");
  }

  /** @type {Buffer} */
  let buffer;
  let filename = "image.png";

  if (/^data:image\//i.test(src)) {
    const decoded = decodeDataImageUrl(src);
    if (!decoded) {
      throw new Error("Invalid data:image URI");
    }
    buffer = decoded.buffer;
    filename = `inline${decoded.ext}`;
  } else if (src.startsWith("studio-asset://")) {
    let localPath =
      typeof resolveLocalAssetPath === "function"
        ? resolveLocalAssetPath(src)
        : null;
    if (!localPath) {
      try {
        const parsed = new URL(src);
        const rel = decodeURIComponent(parsed.pathname).replace(/^\/+/, "");
        if (rel && !rel.includes("..")) {
          localPath = path.resolve(baseDir, rel);
        }
      } catch {
        localPath = null;
      }
    }
    if (!localPath) {
      throw new Error(`Cannot resolve local studio asset: ${src}`);
    }
    buffer = await readFile(localPath);
    filename = path.basename(localPath);
  } else if (/^https?:\/\//i.test(src) || src.startsWith("//")) {
    const targetUrl = src.startsWith("//") ? `https:${src}` : src;
    const response = await fetchImpl(targetUrl, {
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} fetching image ${targetUrl}`);
    }
    buffer = Buffer.from(await response.arrayBuffer());
    try {
      const parsed = new URL(targetUrl);
      filename = path.basename(parsed.pathname) || "remote-image.png";
    } catch {
      filename = "remote-image.png";
    }
  } else if (src.startsWith("/uploads/") && originSiteUrl) {
    const targetUrl = `${originSiteUrl.replace(/\/+$/, "")}${src}`;
    const response = await fetchImpl(targetUrl, {
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} fetching image ${targetUrl}`);
    }
    buffer = Buffer.from(await response.arrayBuffer());
    filename = path.basename(src.split("?")[0] || "") || "upload.png";
  } else {
    let cleanRel = src.split(/[?#]/)[0] || src;
    try {
      cleanRel = decodeURIComponent(cleanRel);
    } catch {
      // Keep raw relative path if percent decoding fails
    }
    const resolved = path.isAbsolute(cleanRel)
      ? cleanRel
      : path.resolve(baseDir, cleanRel);
    try {
      buffer = await readFile(resolved);
      filename = path.basename(resolved) || "image.png";
    } catch (err) {
      const normalizedRel = cleanRel.replace(/^(?:\.\/)+/, "");
      const studioAssetUrl =
        !path.isAbsolute(cleanRel) && normalizedRel
          ? `studio-asset://local/${normalizedRel.split("/").map(encodeURIComponent).join("/")}`
          : null;
      const fallbackPath =
        studioAssetUrl && typeof resolveLocalAssetPath === "function"
          ? resolveLocalAssetPath(studioAssetUrl)
          : null;
      if (!fallbackPath) throw err;
      buffer = await readFile(fallbackPath);
      filename = path.basename(fallbackPath) || "image.png";
    }
  }

  if (buffer.length === 0) {
    throw new Error(`Image "${src}" is empty`);
  }
  if (buffer.length > WECHAT_MAX_IMAGE_BYTES) {
    throw new Error(`Image "${src}" exceeds ${WECHAT_MAX_IMAGE_BYTES} bytes`);
  }

  const mime = detectImageMime(buffer);
  if (!mime) {
    throw new Error(
      `Unsupported image format for "${src}" (expected PNG, JPEG, GIF, or WebP)`,
    );
  }
  const canonicalExt = imageExtensionForMime(mime) || ".png";
  if (!path.extname(filename)) {
    filename = `${filename}${canonicalExt}`;
  }
  return { buffer, filename, mime };
}

/**
 * Prepare a rendered WeChat article payload, uploading body images and cover thumbnail as needed.
 * @param {{
 *   markdown?: string,
 *   preRenderedHtml?: string,
 *   preRenderedPlainText?: string,
 *   title?: string,
 *   summary?: string,
 *   wechatMeta?: Record<string, any> | null,
 *   siteDefaults?: Record<string, any> | null,
 *   baseDir?: string,
 *   originSiteUrl?: string | null,
 *   client: {
 *     uploadImage: (filePath: string, override?: { buffer?: Buffer, filename?: string }) => Promise<{ url: string, mediaId?: string }>,
 *     uploadThumbImage: (filePath: string, override?: { buffer?: Buffer, filename?: string }) => Promise<{ mediaId: string, url?: string }>,
 *   },
 *   uploadedAssetMap?: Record<string, string> | Map<string, string> | null,
 *   existingBinding?: Record<string, any> | null,
 *   resolveLocalAssetPath?: (assetUrl: string) => string | null,
 *   convertWebpToPng?: (buf: Buffer) => Promise<Buffer> | Buffer,
 *   fetchImpl?: typeof globalThis.fetch,
 *   footnoteLinks?: boolean,
 *   isMultiArticle?: boolean,
 *   skipContentSizeCheck?: boolean,
 * }} params
 */
export async function prepareWechatArticleForUpload({
  markdown = "",
  preRenderedHtml = "",
  preRenderedPlainText = "",
  title = "",
  summary = "",
  wechatMeta = null,
  siteDefaults = null,
  baseDir = process.cwd(),
  originSiteUrl = null,
  client,
  uploadedAssetMap = null,
  existingBinding = null,
  resolveLocalAssetPath,
  convertWebpToPng,
  fetchImpl = globalThis.fetch,
  footnoteLinks = true,
  isMultiArticle = false,
  skipContentSizeCheck = false,
}) {
  const themeId = normalizeWechatThemeId(
    wechatMeta?.theme ?? siteDefaults?.defaultTheme ?? "classic",
  );
  const themeMeta =
    WECHAT_THEMES.find((t) => t.id === themeId) ?? WECHAT_THEMES[0];

  const rawTitle = String(title ?? "").trim() || "无标题文章";
  const safeTitle = truncateWechatText(rawTitle, WECHAT_LIMITS.titleMaxChars);
  const safeAuthor = truncateWechatText(
    wechatMeta?.author ?? siteDefaults?.defaultAuthor ?? "",
    WECHAT_LIMITS.authorMaxChars,
  );

  let html = typeof preRenderedHtml === "string" ? preRenderedHtml.trim() : "";
  let renderedPlain =
    typeof preRenderedPlainText === "string" ? preRenderedPlainText.trim() : "";
  if (!html) {
    const rendered = renderWechatArticleHtml(markdown, {
      theme: themeId,
      footnoteLinks,
    });
    html = rendered.html;
    if (!renderedPlain) renderedPlain = rendered.plainText;
  }

  const fallbackPlain =
    renderedPlain ||
    unescapeMarkdownText(
      stripLeadingFrontmatter(markdown)
        .replace(/```[\s\S]*?```/g, " ")
        .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/[#>*`_~|-]+/g, " "),
    )
      .replace(/\s+/g, " ")
      .trim();

  const safeDigest = isMultiArticle
    ? ""
    : truncateWechatText(
        String(wechatMeta?.digest ?? "").trim() ||
          String(summary ?? "").trim() ||
          fallbackPlain,
        WECHAT_LIMITS.digestMaxChars,
      );

  const picCrop235_1 = normalizeWechatCropSpec(
    wechatMeta?.coverCrop235_1 ?? wechatMeta?.picCrop235_1 ?? "",
  );
  const picCrop1_1 = normalizeWechatCropSpec(
    wechatMeta?.coverCrop1_1 ?? wechatMeta?.picCrop1_1 ?? "",
  );

  const rawSourceUrl = String(wechatMeta?.contentSourceUrl ?? "").trim();
  const contentSourceUrl = /^https?:\/\//i.test(rawSourceUrl)
    ? rawSourceUrl
    : "";

  const needOpenComment =
    typeof wechatMeta?.needOpenComment === "boolean"
      ? wechatMeta.needOpenComment
      : Boolean(siteDefaults?.needOpenComment);
  const onlyFansCanComment =
    typeof wechatMeta?.onlyFansCanComment === "boolean"
      ? wechatMeta.onlyFansCanComment
      : Boolean(siteDefaults?.onlyFansCanComment);

  const normalizeBytesForWechat = async (
    /** @type {{ buffer: Buffer, filename: string, mime: string }} */ loaded,
  ) => {
    if (loaded.mime !== "image/webp") {
      return loaded;
    }
    if (typeof convertWebpToPng !== "function") {
      throw new Error(
        `WeChat does not support WebP images directly ("${loaded.filename}"). Please convert to PNG/JPEG or publish from Desktop Studio.`,
      );
    }
    const pngBuf = await convertWebpToPng(loaded.buffer);
    if (!Buffer.isBuffer(pngBuf) || pngBuf.length === 0) {
      throw new Error(`Failed to convert WebP image "${loaded.filename}" to PNG`);
    }
    const base = loaded.filename.replace(/\.webp$/i, "") || "image";
    return {
      buffer: pngBuf,
      filename: `${base}.png`,
      mime: "image/png",
    };
  };

  // Upload all inline body images not yet on WeChat CDN
  const lookupCachedUrl = (/** @type {string} */ key) => {
    if (!uploadedAssetMap) return "";
    if (uploadedAssetMap instanceof Map) {
      return uploadedAssetMap.get(key) ?? "";
    }
    return typeof uploadedAssetMap[key] === "string"
      ? uploadedAssetMap[key]
      : "";
  };

  const rawImageSrcs = extractImageSrcsFromHtml(html);
  const mathImageSrcs = extractMathImageSrcsFromHtml(html);
  const urlRewriteMap = new Map();
  /** @type {Array<{ rawKey: string, remoteUrl: string }>} */
  const uploadedAssets = [];
  let uploadedImageCount = 0;
  /** @type {{ buffer: Buffer, filename: string, sha256: string } | null} */
  let firstBodyImage = null;
  let firstBodyImageSrc = "";

  for (const rawSrc of rawImageSrcs) {
    if (!firstBodyImageSrc && !mathImageSrcs.has(rawSrc)) {
      firstBodyImageSrc = rawSrc;
    }
    if (isWechatCdnUrl(rawSrc)) {
      continue;
    }
    const cachedByRaw = lookupCachedUrl(rawSrc);
    if (cachedByRaw && isWechatCdnUrl(cachedByRaw)) {
      urlRewriteMap.set(rawSrc, cachedByRaw);
      continue;
    }

    const loaded = await normalizeBytesForWechat(
      await loadWechatImageBytes(rawSrc, {
        baseDir,
        originSiteUrl,
        resolveLocalAssetPath,
        fetchImpl,
      }),
    );
    const sha256 = createHash("sha256").update(loaded.buffer).digest("hex");
    if (!firstBodyImage && rawSrc === firstBodyImageSrc) {
      firstBodyImage = {
        buffer: loaded.buffer,
        filename: loaded.filename,
        sha256,
      };
    }

    const hashKey = `sha256:${sha256}`;
    const cachedByHash = lookupCachedUrl(hashKey);
    let remoteUrl =
      cachedByHash && isWechatCdnUrl(cachedByHash) ? cachedByHash : "";
    if (!remoteUrl) {
      const uploaded = await client.uploadImage(loaded.filename, {
        buffer: loaded.buffer,
        filename: loaded.filename,
      });
      remoteUrl = uploaded.url;
      uploadedImageCount += 1;
    }

    urlRewriteMap.set(rawSrc, remoteUrl);
    if (!/^data:/i.test(rawSrc)) {
      uploadedAssets.push({ rawKey: rawSrc, remoteUrl });
    }
    uploadedAssets.push({ rawKey: hashKey, remoteUrl });
  }

  if (urlRewriteMap.size > 0) {
    html = replaceHtmlImageSrcs(html, urlRewriteMap).html;
  }

  const contentValidation = validateWechatArticleContent(html, {
    title: safeTitle,
  });
  if (!skipContentSizeCheck && !contentValidation.ok) {
    throw Object.assign(new Error(contentValidation.errors.join("；")), {
      code: "VALIDATION_ERROR",
      status: 400,
      details: {
        charCount: contentValidation.charCount,
        byteCount: contentValidation.byteCount,
        maxChars: contentValidation.maxChars,
        maxBytes: contentValidation.maxBytes,
      },
    });
  }

  // Resolve cover thumbnail (`thumbMediaId` + `thumbUrl`)
  const explicitCover = String(
    wechatMeta?.coverImage ?? siteDefaults?.defaultCoverImage ?? "",
  ).trim();
  const isAutoCover = !explicitCover || explicitCover === "auto";

  let thumbMediaId = "";
  let thumbUrl = "";
  let coverHash = "";

  if (!isAutoCover && explicitCover.startsWith("wechat-media://")) {
    thumbMediaId = explicitCover.slice("wechat-media://".length).trim();
    thumbUrl =
      existingBinding?.thumbMediaId === thumbMediaId
        ? String(existingBinding.thumbUrl ?? "")
        : "";
    coverHash = `media:${thumbMediaId}`;
  } else {
    /** @type {{ buffer: Buffer, filename: string, sha256: string } | null} */
    let coverCandidate = null;
    if (!isAutoCover) {
      const loadedCover = await normalizeBytesForWechat(
        await loadWechatImageBytes(explicitCover, {
          baseDir,
          originSiteUrl,
          resolveLocalAssetPath,
          fetchImpl,
        }),
      );
      coverCandidate = {
        buffer: loadedCover.buffer,
        filename: loadedCover.filename,
        sha256: createHash("sha256").update(loadedCover.buffer).digest("hex"),
      };
    } else if (firstBodyImage) {
      coverCandidate = firstBodyImage;
    } else if (firstBodyImageSrc) {
      /** @type {{ buffer: Buffer, filename: string, mime: string } | null} */
      let loadedFirst = null;
      try {
        loadedFirst = await normalizeBytesForWechat(
          await loadWechatImageBytes(firstBodyImageSrc, {
            baseDir,
            originSiteUrl,
            resolveLocalAssetPath,
            fetchImpl,
          }),
        );
      } catch {
        const fallbackCachedUrl = lookupCachedUrl(firstBodyImageSrc);
        if (
          fallbackCachedUrl &&
          fallbackCachedUrl !== firstBodyImageSrc &&
          /^https?:\/\//i.test(fallbackCachedUrl)
        ) {
          try {
            loadedFirst = await normalizeBytesForWechat(
              await loadWechatImageBytes(fallbackCachedUrl, {
                baseDir,
                originSiteUrl,
                resolveLocalAssetPath,
                fetchImpl,
              }),
            );
          } catch {
            loadedFirst = null;
          }
        }
      }
      if (loadedFirst) {
        coverCandidate = {
          buffer: loadedFirst.buffer,
          filename: loadedFirst.filename,
          sha256: createHash("sha256").update(loadedFirst.buffer).digest("hex"),
        };
      }
    }
    if (!coverCandidate) {
      const fallbackBuf = generateFallbackCoverPng(
        themeMeta?.accentColor ?? "#07c160",
      );
      coverCandidate = {
        buffer: fallbackBuf,
        filename: `cover-${themeId}.png`,
        sha256: createHash("sha256").update(fallbackBuf).digest("hex"),
      };
    }

    coverHash = coverCandidate.sha256;
    if (
      existingBinding?.thumbMediaId &&
      existingBinding?.coverHash === coverHash
    ) {
      thumbMediaId = String(existingBinding.thumbMediaId);
      thumbUrl = String(existingBinding.thumbUrl ?? "");
    } else {
      const thumbRes = await client.uploadThumbImage(coverCandidate.filename, {
        buffer: coverCandidate.buffer,
        filename: coverCandidate.filename,
      });
      thumbMediaId = thumbRes.mediaId;
      thumbUrl = thumbRes.url ?? "";
    }
  }

  return {
    article: {
      title: safeTitle,
      author: safeAuthor,
      digest: safeDigest,
      content: html,
      contentSourceUrl,
      thumbMediaId,
      thumbUrl,
      needOpenComment: needOpenComment ? 1 : 0,
      onlyFansCanComment: onlyFansCanComment ? 1 : 0,
      ...(picCrop235_1 ? { picCrop235_1 } : {}),
      ...(picCrop1_1 ? { picCrop1_1 } : {}),
    },
    uploadedImageCount,
    uploadedAssets,
    coverHash,
    contentCharCount: contentValidation.charCount,
    contentByteCount: contentValidation.byteCount,
  };
}
