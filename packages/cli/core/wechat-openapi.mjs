import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ApiError } from "./client.mjs";
import {
  detectImageMime,
  imageExtensionForMime,
  postTitleSlug,
} from "./frontmatter.mjs";
import {
  extractCropSpecsFromCoverInfo,
  formatWechatDraftPostId,
  formatWechatPublishedPostId,
  normalizeBaseUrl,
  parseWechatCompositePostId,
  WECHAT_LIMITS,
  WECHAT_SITE_FEATURES,
} from "./site-utils.mjs";
import { wechatHtmlToMarkdown } from "./wechat-html-to-md.mjs";
import {
  prepareWechatArticleForUpload,
  WECHAT_MAX_IMAGE_BYTES,
} from "./wechat-shared.mjs";

const DEFAULT_WECHAT_API_ORIGIN = "https://api.weixin.qq.com";
/** @type {WeakMap<Function, Map<string, { token: string, expiresAt: number }>>} */
const accessTokenCachesByFetch = new WeakMap();
/** @type {WeakMap<Function, Map<string, number>>} */
const freepublishCooldownsByFetch = new WeakMap();

/**
 * @template T
 * @param {WeakMap<Function, Map<string, T>>} store
 * @param {unknown} fetchImpl
 * @returns {Map<string, T>}
 */
function getSharedMap(store, fetchImpl) {
  if (typeof fetchImpl !== "function") {
    return new Map();
  }
  let map = store.get(fetchImpl);
  if (!map) {
    map = new Map();
    store.set(fetchImpl, map);
  }
  return map;
}

export const WECHAT_QUOTA_ENDPOINTS = Object.freeze([
  Object.freeze({
    key: "draftAdd",
    label: "新建草稿",
    cgiPath: "/cgi-bin/draft/add",
  }),
  Object.freeze({
    key: "draftUpdate",
    label: "更新草稿",
    cgiPath: "/cgi-bin/draft/update",
  }),
  Object.freeze({
    key: "uploadImg",
    label: "正文图片",
    cgiPath: "/cgi-bin/media/uploadimg",
  }),
  Object.freeze({
    key: "addMaterial",
    label: "封面素材",
    cgiPath: "/cgi-bin/material/add_material",
  }),
  Object.freeze({
    key: "freepublish",
    label: "直接发表",
    cgiPath: "/cgi-bin/freepublish/submit",
  }),
  Object.freeze({
    key: "massSend",
    label: "群发接口",
    cgiPath: "/cgi-bin/message/mass/sendall",
  }),
]);

const PUBLISH_FAILURE_REASONS = /** @type {Record<number, string>} */ ({
  2: "原创校验不通过",
  3: "发布失败",
  4: "平台审核不通过",
  5: "发布成功后已被用户删除",
  6: "发布成功后已被系统封禁",
});

/**
 * True when an id represents a published, pending-publish, or mass-sent WeChat item rather than a mutable draft.
 * @param {string} id
 * @returns {boolean}
 */
function isNonDraftWechatId(id) {
  return (
    id.startsWith("pub:") ||
    id.startsWith("pub-pending:") ||
    id.startsWith("mass:")
  );
}

/**
 * Map WeChat OpenAPI `errcode` responses into structured `ApiError` instances.
 * NOTE: `48001` (API unauthorized for personal/uncertified accounts) uses
 * `code: "VALIDATION_ERROR"` with `details.permissionDenied = true` so callers
 * surface guidance without wiping saved AppID/AppSecret credentials.
 * @param {number} errcode
 * @param {string} [errmsg]
 * @returns {ApiError}
 */
export function mapWechatOpenApiError(errcode, errmsg = "") {
  const detail = errmsg ? ` (${errmsg})` : "";
  if (errcode === 40164) {
    return new ApiError(
      "VALIDATION_ERROR",
      `微信 API 拒绝了当前出口 IP（40164）：请将公网 IP 加入微信公众平台「IP 白名单」，或在公众号设置中填写中转代理 URL${detail}`,
      403,
      { errcode, ipWhitelistError: true },
    );
  }
  if (
    errcode === 40001 ||
    errcode === 40013 ||
    errcode === 40125 ||
    errcode === 40002 ||
    errcode === 41002 ||
    errcode === 41004
  ) {
    return new ApiError(
      "UNAUTHORIZED",
      `微信公众号 AppID 或 AppSecret 无效（${errcode}）${detail}`,
      401,
      { errcode },
    );
  }
  if (errcode === 48001) {
    return new ApiError(
      "VALIDATION_ERROR",
      `当前公众号无官方草稿箱、发表或群发接口权限（48001，常见于个人订阅号或未认证账号），建议改用「扫码登录」方式接入${detail}`,
      403,
      { errcode, permissionDenied: true },
    );
  }
  if (errcode === 45028) {
    return new ApiError(
      "RATE_LIMITED",
      `微信公众号群发配额已用完（45028）：服务号每月仅可群发 4 次，订阅号每日 1 次${detail}`,
      429,
      { errcode },
    );
  }
  if (errcode === 45002) {
    return new ApiError(
      "VALIDATION_ERROR",
      `微信公众号正文内容超出限制（45002）：须少于 ${WECHAT_LIMITS.contentMaxChars} 字符且小于 1 MB${detail}`,
      400,
      { errcode },
    );
  }
  if (errcode === 45003 || errcode === 45004) {
    return new ApiError(
      "VALIDATION_ERROR",
      `微信公众号标题或摘要超出长度限制（${errcode}）${detail}`,
      400,
      { errcode },
    );
  }
  if (errcode === 45065) {
    return new ApiError(
      "CONFLICT",
      `相同的 clientmsgid 在 24 小时内已提交过群发，已防重复拦截（45065）${detail}`,
      409,
      { errcode, duplicateClientMsgId: true },
    );
  }
  if (errcode === 40132) {
    return new ApiError(
      "VALIDATION_ERROR",
      `预览微信号无效（40132），请检查输入的微信号${detail}`,
      400,
      { errcode },
    );
  }
  if (errcode === 43004) {
    return new ApiError(
      "VALIDATION_ERROR",
      `预览接收人未关注当前公众号（43004），请先关注公众号后再发送预览${detail}`,
      400,
      { errcode },
    );
  }
  if (errcode === 53500 || errcode === 53501 || errcode === 53503 || errcode === 53504 || errcode === 53505) {
    return new ApiError(
      errcode === 53501 ? "RATE_LIMITED" : "VALIDATION_ERROR",
      `微信公众号发表校验失败或请求过于频繁（${errcode}）${detail}`,
      errcode === 53501 ? 429 : 400,
      { errcode },
    );
  }
  if (errcode === 45009) {
    return new ApiError(
      "RATE_LIMITED",
      `微信公众号 API 今日调用次数已达上限（45009）${detail}`,
      429,
      { errcode },
    );
  }
  if (errcode === 40007) {
    return new ApiError(
      "NOT_FOUND",
      `微信草稿或封面素材 ID 无效（40007）${detail}`,
      404,
      { errcode },
    );
  }
  return new ApiError(
    "SERVER_ERROR",
    `微信接口错误 (${errcode})${detail}`,
    502,
    { errcode },
  );
}

/**
 * @param {number | undefined} unixSeconds
 * @returns {string}
 */
function unixSecondsToIso(unixSeconds) {
  if (typeof unixSeconds === "number" && Number.isFinite(unixSeconds) && unixSeconds > 0) {
    return new Date(unixSeconds * 1000).toISOString();
  }
  return new Date().toISOString();
}

/**
 * Create a WeChat Official Account OpenAPI client (`api.weixin.qq.com` or relay proxy).
 * @param {{
 *   baseUrl: string,
 *   appId?: string,
 *   appSecret?: string,
 *   proxyUrl?: string,
 *   defaultAuthor?: string,
 *   defaultTheme?: string,
 *   defaultCoverImage?: string,
 *   needOpenComment?: boolean,
 *   onlyFansCanComment?: boolean,
 *   fetchImpl?: typeof globalThis.fetch,
 * }} options
 */
export function createWechatOpenApiClient({
  baseUrl,
  appId = "",
  appSecret = "",
  proxyUrl = "",
  defaultAuthor = "",
  defaultTheme = "classic",
  defaultCoverImage = "",
  needOpenComment = false,
  onlyFansCanComment = false,
  fetchImpl = globalThis.fetch,
}) {
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl);
  const apiOrigin = proxyUrl?.trim()
    ? normalizeBaseUrl(proxyUrl)
    : DEFAULT_WECHAT_API_ORIGIN;
  const trimmedAppId = String(appId ?? "").trim();
  const trimmedAppSecret = String(appSecret ?? "").trim();

  const tokenCache = getSharedMap(accessTokenCachesByFetch, fetchImpl);
  const cooldownCache = getSharedMap(freepublishCooldownsByFetch, fetchImpl);
  const secretHash = trimmedAppSecret
    ? createHash("sha256").update(trimmedAppSecret).digest("hex")
    : "";
  const tokenCacheKey = `${apiOrigin}\0${trimmedAppId}\0${secretHash}`;
  const cooldownCacheKey = `${apiOrigin}\0${trimmedAppId}`;

  /**
   * @param {boolean} [forceRefresh]
   * @returns {Promise<string>}
   */
  async function getAccessToken(forceRefresh = false) {
    if (!trimmedAppId || !trimmedAppSecret) {
      throw new ApiError(
        "AUTH_REQUIRED",
        "缺少微信公众号 AppID 或 AppSecret",
        401,
      );
    }
    const cachedToken = tokenCache.get(tokenCacheKey);
    if (!forceRefresh && cachedToken && Date.now() < cachedToken.expiresAt) {
      return cachedToken.token;
    }

    let response;
    try {
      response = await fetchImpl(`${apiOrigin}/cgi-bin/stable_token`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          grant_type: "client_credential",
          appid: trimmedAppId,
          secret: trimmedAppSecret,
          force_refresh: Boolean(forceRefresh),
        }),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new ApiError(
        "NETWORK_ERROR",
        `无法连接到微信接口 (${apiOrigin}): ${detail}`,
      );
    }

    let data;
    try {
      data = await response.json();
    } catch {
      throw new ApiError(
        "SERVER_ERROR",
        `微信 stable_token 返回非 JSON 响应 (${response.status})`,
        response.status,
      );
    }

    if (data && typeof data.errcode === "number" && data.errcode !== 0) {
      throw mapWechatOpenApiError(data.errcode, String(data.errmsg ?? ""));
    }
    if (!data || typeof data.access_token !== "string" || !data.access_token) {
      throw new ApiError(
        "SERVER_ERROR",
        "微信接口未返回有效的 access_token",
        502,
      );
    }

    const expiresInSec =
      typeof data.expires_in === "number" && data.expires_in > 360
        ? data.expires_in - 300
        : 6600;
    tokenCache.set(tokenCacheKey, {
      token: data.access_token,
      expiresAt: Date.now() + expiresInSec * 1000,
    });
    return data.access_token;
  }

  /**
   * @param {string} endpoint
   * @param {{
   *   method?: "GET" | "POST",
   *   body?: unknown,
   *   formData?: FormData,
   *   query?: Record<string, string>,
   * }} [opts]
   * @param {boolean} [retried]
   * @returns {Promise<any>}
   */
  async function wechatRequest(endpoint, opts = {}, retried = false) {
    const token = await getAccessToken(retried);
    const params = new URLSearchParams({
      access_token: token,
      ...(opts.query ?? {}),
    });
    const url = `${apiOrigin}${endpoint}?${params.toString()}`;
    /** @type {Record<string, string>} */
    const headers = { Accept: "application/json" };
    /** @type {BodyInit | undefined} */
    let body;
    if (opts.formData) {
      body = opts.formData;
    } else if (opts.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(opts.body);
    }

    let response;
    try {
      response = await fetchImpl(url, {
        method: opts.method ?? "POST",
        headers,
        body,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new ApiError(
        "NETWORK_ERROR",
        `请求微信接口 ${endpoint} 失败: ${detail}`,
      );
    }

    let data;
    try {
      data = await response.json();
    } catch {
      throw new ApiError(
        "SERVER_ERROR",
        `微信接口 ${endpoint} 返回非 JSON 响应 (${response.status})`,
        response.status,
      );
    }

    if (data && typeof data.errcode === "number" && data.errcode !== 0) {
      if (!retried && (data.errcode === 40001 || data.errcode === 42001)) {
        tokenCache.delete(tokenCacheKey);
        return wechatRequest(endpoint, opts, true);
      }
      throw mapWechatOpenApiError(data.errcode, String(data.errmsg ?? ""));
    }
    return data;
  }

  /**
   * @param {string} filePath
   * @param {{ buffer?: Buffer | Uint8Array, filename?: string }} [override]
   * @returns {Promise<{ buffer: Buffer, filename: string, mime: "image/png" | "image/jpeg" | "image/gif" | "image/webp" }>}
   */
  async function readAndValidateImage(filePath, override = {}) {
    let buf;
    if (override.buffer !== undefined) {
      buf = Buffer.isBuffer(override.buffer)
        ? override.buffer
        : Buffer.from(override.buffer);
    } else {
      try {
        buf = await readFile(filePath);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new ApiError(
          "VALIDATION_ERROR",
          `Cannot read image file "${filePath}": ${detail}`,
          400,
        );
      }
    }
    if (buf.length === 0) {
      throw new ApiError("VALIDATION_ERROR", `Image "${filePath}" is empty`, 400);
    }
    if (buf.length > WECHAT_MAX_IMAGE_BYTES) {
      throw new ApiError(
        "VALIDATION_ERROR",
        `Image "${filePath}" exceeds ${WECHAT_MAX_IMAGE_BYTES} bytes`,
        413,
      );
    }
    const mime = detectImageMime(buf);
    if (!mime) {
      throw new ApiError(
        "VALIDATION_ERROR",
        `Unsupported image format for "${filePath}"`,
        415,
      );
    }
    let filename = override.filename ?? path.basename(filePath || "image.png");
    const ext = imageExtensionForMime(mime) || ".png";
    if (!path.extname(filename)) {
      filename = `${filename}${ext}`;
    }
    return { buffer: buf, filename, mime };
  }

  /**
   * @param {any} news
   * @returns {boolean}
   */
  function isNewspicArticle(news) {
    return String(news?.article_type ?? "").trim().toLowerCase() === "newspic";
  }

  /**
   * Extract the array of `news_item` objects from a draft or published WeChat entry.
   * @param {any} item
   * @returns {any[]}
   */
  function extractNewsItems(item) {
    if (Array.isArray(item?.content?.news_item)) {
      return item.content.news_item;
    }
    if (Array.isArray(item?.news_item)) {
      return item.news_item;
    }
    return [item ?? {}];
  }

  /**
   * Serialize a prepared article into the payload shape expected by `draft/add` and `draft/update`.
   * @param {any} art
   * @returns {Record<string, any>}
   */
  function serializeWechatDraftArticle(art) {
    /** @type {Record<string, any>} */
    const body = {
      article_type: "news",
      title: art.title,
      author: art.author,
      digest: art.digest,
      content: art.content,
      content_source_url: art.contentSourceUrl,
      thumb_media_id: art.thumbMediaId,
      need_open_comment: art.needOpenComment,
      only_fans_can_comment: art.onlyFansCanComment,
    };
    if (art.picCrop235_1) {
      body.pic_crop_235_1 = art.picCrop235_1;
    }
    if (art.picCrop1_1) {
      body.pic_crop_1_1 = art.picCrop1_1;
    }
    return body;
  }

  /**
   * @param {any} item
   * @param {"draft" | "published"} kind
   * @param {boolean} [includeBody]
   * @param {number} [articleIndex]
   * @param {number} [articleCount]
   */
  function normalizeRemotePost(
    item,
    kind,
    includeBody = false,
    articleIndex = 0,
    articleCount = 1,
  ) {
    const newsList = extractNewsItems(item);
    const safeCount = Math.max(1, articleCount || newsList.length || 1);
    const safeIndex = Math.max(0, Math.min(articleIndex, newsList.length - 1));
    const news = newsList[safeIndex] ?? {};
    const title = String(news.title ?? "").trim() || "(无标题草稿)";
    const rawHtml = String(news.content ?? "");
    const rawMediaId = String(item?.media_id ?? "");
    const rawArticleId = String(item?.article_id ?? "");
    const id =
      kind === "published"
        ? formatWechatPublishedPostId(rawArticleId, safeIndex, safeCount)
        : formatWechatDraftPostId(rawMediaId, safeIndex, safeCount);
    const updatedAt = unixSecondsToIso(item.update_time);
    const crops = extractCropSpecsFromCoverInfo(news.cover_info);
    return {
      id,
      slug: postTitleSlug(title),
      title,
      summary: String(news.digest ?? ""),
      body: includeBody && rawHtml ? wechatHtmlToMarkdown(rawHtml) : "",
      ...(rawHtml ? { wechatHtml: rawHtml } : {}),
      metadataOnly: !includeBody && !rawHtml,
      status: kind === "published" ? "published" : "draft",
      tags: [],
      publishedAt: kind === "published" ? updatedAt : null,
      createdAt: updatedAt,
      updatedAt,
      publicPath: kind === "published" ? String(news.url ?? "") : "",
      wechatMeta: {
        author: String(news.author ?? ""),
        coverImage: String(news.thumb_url ?? ""),
        thumbMediaId: String(news.thumb_media_id ?? ""),
        contentSourceUrl: String(news.content_source_url ?? ""),
        needOpenComment: Boolean(news.need_open_comment),
        onlyFansCanComment: Boolean(news.only_fans_can_comment),
        remoteKind: kind,
        ...(kind === "draft" && rawMediaId ? { remoteMediaId: rawMediaId } : {}),
        ...(kind === "published" && rawArticleId ? { remoteArticleId: rawArticleId } : {}),
        articleIndex: safeIndex,
        articleCount: safeCount,
        ...(news.is_deleted ? { isDeleted: true } : {}),
        ...(crops.coverCrop235_1 ? { coverCrop235_1: crops.coverCrop235_1 } : {}),
        ...(crops.coverCrop1_1 ? { coverCrop1_1: crops.coverCrop1_1 } : {}),
      },
    };
  }

  /**
   * @param {any} payload
   * @param {{ isMultiArticle?: boolean }} [options]
   */
  async function resolveArticleInput(payload, { isMultiArticle = false } = {}) {
    if (payload?.wechatArticle) {
      return isMultiArticle
        ? { ...payload.wechatArticle, digest: "" }
        : payload.wechatArticle;
    }
    const prepared = await prepareWechatArticleForUpload({
      markdown: String(payload?.body ?? ""),
      preRenderedHtml:
        typeof payload?.wechatHtml === "string" ? payload.wechatHtml : "",
      title: String(payload?.title ?? ""),
      summary: String(payload?.summary ?? ""),
      wechatMeta: payload?.wechatMeta ?? null,
      siteDefaults: {
        defaultAuthor,
        defaultTheme,
        defaultCoverImage,
        needOpenComment,
        onlyFansCanComment,
      },
      baseDir: payload?.baseDir ?? process.cwd(),
      client: api,
      fetchImpl,
      footnoteLinks: payload?.footnoteLinks !== false,
      isMultiArticle,
    });
    return prepared.article;
  }

  const api = {
    provider: /** @type {const} */ ("wechat"),
    authMode: /** @type {const} */ ("openapi"),
    baseUrl: normalizedBaseUrl,
    authType() {
      return trimmedAppId && trimmedAppSecret ? "wechat-openapi" : "none";
    },
    serverVersionInfo() {
      return null;
    },
    async verifyConnection() {
      await getAccessToken(false);
      let postCount = null;
      try {
        const countRes = await wechatRequest("/cgi-bin/draft/count", {
          method: "POST",
          body: {},
        });
        if (typeof countRes?.total_count === "number") {
          postCount = countRes.total_count;
        }
      } catch (error) {
        // Personal/uncertified accounts return 48001 on draft/count; surface that cleanly
        throw error;
      }
      return {
        ok: true,
        manifest: null,
        detectedFeatures: { ...WECHAT_SITE_FEATURES },
        features: { ...WECHAT_SITE_FEATURES },
        postCount,
      };
    },
    /**
     * Upload an inline body image. GIFs use `add_material` so animated frames remain supported.
     * @param {string} filePath
     * @param {{ buffer?: Buffer | Uint8Array, filename?: string }} [override]
     * @returns {Promise<{ url: string, mediaId?: string }>}
     */
    async uploadImage(filePath, override = {}) {
      const { buffer, filename, mime } = await readAndValidateImage(
        filePath,
        override,
      );
      if (mime === "image/gif") {
        const thumb = await api.uploadThumbImage(filename, { buffer, filename });
        return { url: thumb.url, mediaId: thumb.mediaId };
      }
      const form = new FormData();
      form.append(
        "media",
        new Blob([new Uint8Array(buffer)], { type: mime }),
        filename,
      );
      const res = await wechatRequest("/cgi-bin/media/uploadimg", {
        method: "POST",
        formData: form,
      });
      if (!res?.url) {
        throw new ApiError("SERVER_ERROR", "微信 uploadimg 未返回图片 URL", 502);
      }
      return { url: String(res.url) };
    },
    /**
     * Upload a permanent image material suitable for article cover thumbnails (`thumb_media_id`).
     * @param {string} filePath
     * @param {{ buffer?: Buffer | Uint8Array, filename?: string }} [override]
     * @returns {Promise<{ mediaId: string, url: string }>}
     */
    async uploadThumbImage(filePath, override = {}) {
      const { buffer, filename, mime } = await readAndValidateImage(
        filePath,
        override,
      );
      const form = new FormData();
      form.append(
        "media",
        new Blob([new Uint8Array(buffer)], { type: mime }),
        filename,
      );
      const res = await wechatRequest("/cgi-bin/material/add_material", {
        method: "POST",
        query: { type: "image" },
        formData: form,
      });
      if (!res?.media_id) {
        throw new ApiError(
          "SERVER_ERROR",
          "微信 add_material 未返回 media_id",
          502,
        );
      }
      return {
        mediaId: String(res.media_id),
        url: String(res.url ?? ""),
      };
    },
    async listPosts() {
      const items = [];
      let offset = 0;
      const pageSize = 20;
      for (let page = 0; page < 5; page += 1) {
        const res = await wechatRequest("/cgi-bin/draft/batchget", {
          method: "POST",
          body: { offset, count: pageSize, no_content: 0 },
        });
        const list = Array.isArray(res?.item) ? res.item : [];
        for (const entry of list) {
          const newsItems = extractNewsItems(entry);
          for (let idx = 0; idx < newsItems.length; idx += 1) {
            const news = newsItems[idx];
            if (isNewspicArticle(news) || news?.is_deleted) continue;
            items.push(
              normalizeRemotePost(entry, "draft", true, idx, newsItems.length),
            );
          }
        }
        if (list.length < pageSize) break;
        offset += pageSize;
      }

      if (Date.now() >= (cooldownCache.get(cooldownCacheKey) ?? 0)) {
        try {
          const pubRes = await wechatRequest("/cgi-bin/freepublish/batchget", {
            method: "POST",
            body: { offset: 0, count: 20, no_content: 0 },
          });
          const pubList = Array.isArray(pubRes?.item) ? pubRes.item : [];
          for (const entry of pubList) {
            const newsItems = extractNewsItems(entry);
            for (let idx = 0; idx < newsItems.length; idx += 1) {
              const news = newsItems[idx];
              if (isNewspicArticle(news) || news?.is_deleted) continue;
              items.push(
                normalizeRemotePost(
                  entry,
                  "published",
                  true,
                  idx,
                  newsItems.length,
                ),
              );
            }
          }
        } catch (error) {
          if (
            error instanceof ApiError &&
            (error.code === "UNAUTHORIZED" || error.status === 401)
          ) {
            throw error;
          }
          if (
            error instanceof ApiError &&
            (error.code === "RATE_LIMITED" || error.details?.errcode === 45009)
          ) {
            cooldownCache.set(cooldownCacheKey, Date.now() + 10 * 60_000);
          }
          // Some accounts lack freepublish permission; ignore non-auth errors cleanly
        }
      }
      return items;
    },
    /**
     * @param {string} id
     */
    async getPost(id) {
      const target = String(id ?? "").trim();
      const parsed = parseWechatCompositePostId(target);
      if (parsed.kind === "published") {
        const res = await wechatRequest("/cgi-bin/freepublish/getarticle", {
          method: "POST",
          body: { article_id: parsed.baseId },
        });
        const newsItems = Array.isArray(res?.news_item) ? res.news_item : [];
        return normalizeRemotePost(
          { article_id: parsed.baseId, news_item: newsItems },
          "published",
          true,
          parsed.articleIndex,
          newsItems.length || 1,
        );
      }
      const res = await wechatRequest("/cgi-bin/draft/get", {
        method: "POST",
        body: { media_id: parsed.baseId },
      });
      const newsItems = Array.isArray(res?.news_item) ? res.news_item : [];
      return normalizeRemotePost(
        { media_id: parsed.baseId, news_item: newsItems },
        "draft",
        true,
        parsed.articleIndex,
        newsItems.length || 1,
      );
    },
    /**
     * Fetch every article in a WeChat draft bundle by `media_id` (or composite slot ID).
     * @param {string} mediaId
     */
    async getDraftBundle(mediaId) {
      const parsed = parseWechatCompositePostId(mediaId);
      const baseId = parsed.baseId;
      if (!baseId) {
        throw new ApiError("USAGE_ERROR", "draft media_id is required", 400);
      }
      const res = await wechatRequest("/cgi-bin/draft/get", {
        method: "POST",
        body: { media_id: baseId },
      });
      const newsItems = Array.isArray(res?.news_item) ? res.news_item : [];
      const articleCount = newsItems.length;
      const articles = newsItems.map((_, idx) =>
        normalizeRemotePost(
          { media_id: baseId, news_item: newsItems, update_time: res?.update_time },
          "draft",
          true,
          idx,
          articleCount,
        ),
      );
      return {
        ok: true,
        mediaId: baseId,
        articleCount,
        articles,
      };
    },
    /**
     * @param {string} ref
     */
    async resolvePost(ref) {
      const target = String(ref ?? "").trim();
      if (!target) {
        throw new ApiError("USAGE_ERROR", "Post reference is required", 400);
      }
      const posts = await api.listPosts();
      const exactId = posts.find((p) => p.id === target);
      if (exactId) return exactId;
      const prefixMatches = posts.filter(
        (p) =>
          p.id.startsWith(target) ||
          p.slug === target ||
          p.title.toLowerCase() === target.toLowerCase(),
      );
      if (prefixMatches.length === 1 && prefixMatches[0]) {
        return prefixMatches[0];
      }
      if (prefixMatches.length > 1) {
        throw new ApiError(
          "AMBIGUOUS_REF",
          `Reference "${ref}" matched ${prefixMatches.length} WeChat posts`,
          409,
        );
      }
      throw new ApiError("NOT_FOUND", `WeChat post "${ref}" not found`, 404);
    },
    /**
     * @param {any} payload
     */
    async createPost(payload) {
      const art = await resolveArticleInput(payload, { isMultiArticle: false });
      const res = await wechatRequest("/cgi-bin/draft/add", {
        method: "POST",
        body: {
          articles: [serializeWechatDraftArticle(art)],
        },
      });
      const mediaId = String(res?.media_id ?? "");
      if (!mediaId) {
        throw new ApiError("SERVER_ERROR", "微信 draft/add 未返回 media_id", 502);
      }
      const now = new Date().toISOString();
      return {
        id: mediaId,
        slug: postTitleSlug(art.title),
        title: art.title,
        summary: art.digest,
        body: String(payload?.body ?? ""),
        status: "draft",
        tags: [],
        publishedAt: null,
        createdAt: now,
        updatedAt: now,
        publicPath: "",
        wechatMeta: {
          author: art.author,
          coverImage: art.thumbUrl || "",
          thumbMediaId: art.thumbMediaId,
          contentSourceUrl: art.contentSourceUrl,
          needOpenComment: Boolean(art.needOpenComment),
          onlyFansCanComment: Boolean(art.onlyFansCanComment),
          ...(art.picCrop235_1 ? { coverCrop235_1: art.picCrop235_1 } : {}),
          ...(art.picCrop1_1 ? { coverCrop1_1: art.picCrop1_1 } : {}),
          remoteKind: "draft",
          remoteMediaId: mediaId,
          articleIndex: 0,
          articleCount: 1,
        },
      };
    },
    /**
     * Create a single- or multi-article draft (1-8 articles) in a single `draft/add` call.
     * @param {any[]} payloads
     */
    async createDraftBundle(payloads) {
      if (!Array.isArray(payloads) || payloads.length < 1) {
        throw new ApiError(
          "VALIDATION_ERROR",
          "多图文草稿至少需要包含 1 篇文章",
          400,
        );
      }
      if (payloads.length > WECHAT_LIMITS.maxArticlesPerBundle) {
        throw new ApiError(
          "VALIDATION_ERROR",
          `微信多图文草稿最多支持 ${WECHAT_LIMITS.maxArticlesPerBundle} 篇文章（当前 ${payloads.length} 篇）`,
          400,
        );
      }
      const isMulti = payloads.length > 1;
      const resolvedArticles = [];
      for (const p of payloads) {
        resolvedArticles.push(
          await resolveArticleInput(p, { isMultiArticle: isMulti }),
        );
      }
      const res = await wechatRequest("/cgi-bin/draft/add", {
        method: "POST",
        body: {
          articles: resolvedArticles.map(serializeWechatDraftArticle),
        },
      });
      const mediaId = String(res?.media_id ?? "");
      if (!mediaId) {
        throw new ApiError("SERVER_ERROR", "微信 draft/add 未返回 media_id", 502);
      }
      const now = new Date().toISOString();
      const articleCount = resolvedArticles.length;
      const articles = resolvedArticles.map((art, idx) => ({
        id: formatWechatDraftPostId(mediaId, idx, articleCount),
        slug: postTitleSlug(art.title),
        title: art.title,
        summary: art.digest,
        body: String(payloads[idx]?.body ?? ""),
        status: "draft",
        tags: [],
        publishedAt: null,
        createdAt: now,
        updatedAt: now,
        publicPath: "",
        wechatMeta: {
          author: art.author,
          coverImage: art.thumbUrl || "",
          thumbMediaId: art.thumbMediaId,
          contentSourceUrl: art.contentSourceUrl,
          needOpenComment: Boolean(art.needOpenComment),
          onlyFansCanComment: Boolean(art.onlyFansCanComment),
          ...(art.picCrop235_1 ? { coverCrop235_1: art.picCrop235_1 } : {}),
          ...(art.picCrop1_1 ? { coverCrop1_1: art.picCrop1_1 } : {}),
          remoteKind: "draft",
          remoteMediaId: mediaId,
          articleIndex: idx,
          articleCount,
        },
      }));
      return {
        ok: true,
        mediaId,
        articleCount,
        articles,
        updatedAt: now,
      };
    },
    /**
     * Update a single slot (`0..7`) in an existing draft bundle in place via `draft/update`.
     * @param {string} mediaId
     * @param {number} index
     * @param {any} payload
     */
    async updateDraftArticle(mediaId, index, payload) {
      const parsed = parseWechatCompositePostId(mediaId);
      const baseId = parsed.baseId;
      if (!baseId || parsed.kind !== "draft") {
        throw new ApiError("USAGE_ERROR", `Invalid draft media_id "${mediaId}"`, 400);
      }
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= WECHAT_LIMITS.maxArticlesPerBundle
      ) {
        throw new ApiError(
          "VALIDATION_ERROR",
          `Invalid draft article index ${index} (expected integer 0..${WECHAT_LIMITS.maxArticlesPerBundle - 1})`,
          400,
        );
      }
      const isMulti = Boolean(payload?.isMultiArticle || index > 0 || parsed.isComposite);
      const art = await resolveArticleInput(payload, { isMultiArticle: isMulti });
      await wechatRequest("/cgi-bin/draft/update", {
        method: "POST",
        body: {
          media_id: baseId,
          index,
          articles: serializeWechatDraftArticle(art),
        },
      });
      const now = new Date().toISOString();
      return {
        ok: true,
        mediaId: baseId,
        index,
        article: {
          id: isMulti ? formatWechatDraftPostId(baseId, index, Math.max(2, index + 1)) : baseId,
          slug: postTitleSlug(art.title),
          title: art.title,
          summary: art.digest,
          body: String(payload?.body ?? ""),
          status: "draft",
          tags: [],
          publishedAt: null,
          updatedAt: now,
          publicPath: "",
          wechatMeta: {
            author: art.author,
            coverImage: art.thumbUrl || "",
            thumbMediaId: art.thumbMediaId,
            contentSourceUrl: art.contentSourceUrl,
            needOpenComment: Boolean(art.needOpenComment),
            onlyFansCanComment: Boolean(art.onlyFansCanComment),
            ...(art.picCrop235_1 ? { coverCrop235_1: art.picCrop235_1 } : {}),
            ...(art.picCrop1_1 ? { coverCrop1_1: art.picCrop1_1 } : {}),
            remoteKind: "draft",
            remoteMediaId: baseId,
            articleIndex: index,
          },
        },
        updatedAt: now,
      };
    },
    /**
     * Safely replace a multi-article draft (when adding, removing, or reordering slots):
     * creates the new draft FIRST, and deletes the old draft only after creation succeeds.
     * @param {string} oldMediaId
     * @param {any[]} payloads
     */
    async replaceDraftBundle(oldMediaId, payloads) {
      const created = await api.createDraftBundle(payloads);
      const oldBaseId = parseWechatCompositePostId(oldMediaId).baseId;
      let oldDraftDeleted = false;
      let oldDraftDeleteError = "";
      if (oldBaseId && oldBaseId !== created.mediaId) {
        try {
          await wechatRequest("/cgi-bin/draft/delete", {
            method: "POST",
            body: { media_id: oldBaseId },
          });
          oldDraftDeleted = true;
        } catch (error) {
          oldDraftDeleteError =
            error instanceof Error ? error.message : String(error);
        }
      }
      return {
        ...created,
        replacedMediaId: oldBaseId || "",
        oldDraftDeleted,
        ...(oldDraftDeleteError ? { oldDraftDeleteError } : {}),
      };
    },
    /**
     * @param {string} id
     * @param {any} payload
     */
    async updatePost(id, payload) {
      const target = String(id ?? "").trim();
      const parsed = parseWechatCompositePostId(target);
      if (!target || isNonDraftWechatId(target) || parsed.kind !== "draft" || !parsed.baseId) {
        return api.createPost(payload);
      }
      const isMulti = parsed.isComposite || parsed.articleIndex > 0;
      const art = await resolveArticleInput(payload, { isMultiArticle: isMulti });
      await wechatRequest("/cgi-bin/draft/update", {
        method: "POST",
        body: {
          media_id: parsed.baseId,
          index: parsed.articleIndex,
          articles: serializeWechatDraftArticle(art),
        },
      });
      const now = new Date().toISOString();
      return {
        id: parsed.isComposite
          ? formatWechatDraftPostId(parsed.baseId, parsed.articleIndex, 2)
          : parsed.baseId,
        slug: postTitleSlug(art.title),
        title: art.title,
        summary: art.digest,
        body: String(payload?.body ?? ""),
        status: "draft",
        tags: [],
        publishedAt: null,
        updatedAt: now,
        publicPath: "",
        wechatMeta: {
          author: art.author,
          coverImage: art.thumbUrl || "",
          thumbMediaId: art.thumbMediaId,
          contentSourceUrl: art.contentSourceUrl,
          needOpenComment: Boolean(art.needOpenComment),
          onlyFansCanComment: Boolean(art.onlyFansCanComment),
          ...(art.picCrop235_1 ? { coverCrop235_1: art.picCrop235_1 } : {}),
          ...(art.picCrop1_1 ? { coverCrop1_1: art.picCrop1_1 } : {}),
          remoteKind: "draft",
          remoteMediaId: parsed.baseId,
          articleIndex: parsed.articleIndex,
        },
      };
    },
    /**
     * @param {string} id
     */
    async archivePost(id) {
      const target = String(id ?? "").trim();
      if (isNonDraftWechatId(target)) {
        return {
          ok: true,
          id: target,
          status: "archived",
          skippedRemoteDelete: true,
          updatedAt: new Date().toISOString(),
        };
      }
      const parsed = parseWechatCompositePostId(target);
      if (parsed.kind === "draft" && parsed.isComposite) {
        throw new ApiError(
          "VALIDATION_ERROR",
          "该文章属于微信多图文草稿，为避免误删整组草稿，请在多图文编排器中移除或替换该篇后再同步",
          400,
          { multiArticleDraft: true, mediaId: parsed.baseId },
        );
      }
      await wechatRequest("/cgi-bin/draft/delete", {
        method: "POST",
        body: { media_id: parsed.baseId },
      });
      return {
        ok: true,
        id: target,
        status: "archived",
        updatedAt: new Date().toISOString(),
      };
    },
    /**
     * Query the asynchronous status of a WeChat free-publish task.
     * Parses every item in `article_detail.item[]` and `fail_idx[]` (1-based → 0-based).
     * @param {string} publishId
     */
    async getPublishStatus(publishId) {
      const target = String(publishId ?? "").trim();
      if (!target) {
        throw new ApiError("USAGE_ERROR", "publish_id is required", 400);
      }
      const res = await wechatRequest("/cgi-bin/freepublish/get", {
        method: "POST",
        body: { publish_id: target },
      });
      const publishStatus = Number(res?.publish_status);
      const rawItems = Array.isArray(res?.article_detail?.item)
        ? res.article_detail.item
        : [];
      const articles = rawItems.map((entry, pos) => {
        const rawIdx = Number(entry?.idx);
        const idx = Number.isInteger(rawIdx) && rawIdx >= 1 ? rawIdx : pos + 1;
        return {
          idx,
          index: Math.max(0, idx - 1),
          articleUrl: String(entry?.article_url ?? ""),
        };
      });
      const rawFailIdx = Array.isArray(res?.fail_idx)
        ? res.fail_idx
            .map((v) => Number(v))
            .filter((n) => Number.isInteger(n) && n >= 1)
        : [];
      const failIndices = rawFailIdx.map((idx) => idx - 1);
      if (publishStatus === 0) {
        return {
          ok: true,
          publishId: String(res?.publish_id ?? target),
          publishStatus: 0,
          publishState: /** @type {const} */ ("published"),
          articleId: String(res?.article_id ?? ""),
          articleUrl: articles[0]?.articleUrl ?? "",
          articles,
          failIdx: rawFailIdx,
          failIndices,
        };
      }
      if (publishStatus === 1) {
        return {
          ok: true,
          publishId: String(res?.publish_id ?? target),
          publishStatus: 1,
          publishState: /** @type {const} */ ("pending"),
          articleId: "",
          articleUrl: "",
          articles: [],
          failIdx: [],
          failIndices: [],
        };
      }
      const baseReason =
        PUBLISH_FAILURE_REASONS[publishStatus] ||
        `发布状态异常 (${Number.isFinite(publishStatus) ? publishStatus : "unknown"})`;
      const failSuffix =
        rawFailIdx.length > 0 ? `（第 ${rawFailIdx.join("、")} 篇）` : "";
      return {
        ok: true,
        publishId: String(res?.publish_id ?? target),
        publishStatus,
        publishState: /** @type {const} */ ("failed"),
        articleId: "",
        articleUrl: "",
        articles,
        failIdx: rawFailIdx,
        failIndices,
        failureReason: `${baseReason}${failSuffix}`,
      };
    },
    /**
     * Submit an existing draft for Official Account free-publish (without pushing notifications to followers).
     * @param {string} mediaId
     * @param {{ poll?: boolean, maxPolls?: number, pollIntervalMs?: number }} [options]
     */
    async publishDraft(
      mediaId,
      { poll = true, maxPolls = 3, pollIntervalMs = 1500 } = {},
    ) {
      const baseId = parseWechatCompositePostId(mediaId).baseId;
      const res = await wechatRequest("/cgi-bin/freepublish/submit", {
        method: "POST",
        body: { media_id: baseId },
      });
      const publishId = String(res?.publish_id ?? "");
      const msgDataId = String(res?.msg_data_id ?? "");

      if (poll && publishId) {
        const attempts = Math.max(1, Number(maxPolls) || 1);
        for (let attempt = 0; attempt < attempts; attempt += 1) {
          if (attempt > 0 && pollIntervalMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
          }
          const statusRes = await api.getPublishStatus(publishId);
          if (statusRes.publishState === "published") {
            return {
              ok: true,
              mode: /** @type {const} */ ("freepublish"),
              publishId: statusRes.publishId || publishId,
              msgDataId,
              publishState: /** @type {const} */ ("published"),
              articleId: statusRes.articleId,
              articleUrl: statusRes.articleUrl,
              articles: statusRes.articles,
            };
          }
          if (statusRes.publishState === "failed") {
            throw new ApiError(
              "VALIDATION_ERROR",
              `微信公众号发表失败：${statusRes.failureReason || statusRes.publishStatus}`,
              400,
              {
                publishId: statusRes.publishId || publishId,
                publishStatus: statusRes.publishStatus,
                failIdx: statusRes.failIdx,
                failIndices: statusRes.failIndices,
              },
            );
          }
        }
      }

      return {
        ok: true,
        mode: /** @type {const} */ ("freepublish"),
        publishId,
        msgDataId,
        publishState: /** @type {const} */ ("pending"),
        articleId: "",
        articleUrl: "",
        articles: [],
      };
    },
    /**
     * Mass-send an existing draft (`mpnews`) to followers or a tag (consumes quota & sends push notification).
     * Automatically supplies a 24-hour idempotency `clientmsgid`.
     * @param {string} mediaId
     * @param {{ isToAll?: boolean, tagId?: number | string, sendIgnoreReprint?: boolean, clientMsgId?: string }} [options]
     */
    async massSendDraft(
      mediaId,
      { isToAll = true, tagId, sendIgnoreReprint = false, clientMsgId } = {},
    ) {
      const baseId = parseWechatCompositePostId(mediaId).baseId;
      const rawClientMsgId = String(clientMsgId ?? "").trim();
      const effectiveClientMsgId =
        rawClientMsgId.length >= 10 && rawClientMsgId.length <= 64
          ? rawClientMsgId
          : `bs_${createHash("sha256")
              .update(`${baseId}:${randomUUID()}`)
              .digest("hex")
              .slice(0, 24)}`;
      const hasTag =
        !isToAll && tagId != null && String(tagId).trim() !== "";
      const numericTagId = hasTag ? Number(tagId) : NaN;
      const filter =
        hasTag && Number.isInteger(numericTagId) && numericTagId >= 0
          ? { is_to_all: false, tag_id: numericTagId }
          : { is_to_all: true };
      const res = await wechatRequest("/cgi-bin/message/mass/sendall", {
        method: "POST",
        body: {
          filter,
          mpnews: { media_id: baseId },
          msgtype: "mpnews",
          send_ignore_reprint: sendIgnoreReprint ? 1 : 0,
          clientmsgid: effectiveClientMsgId,
        },
      });
      return {
        ok: true,
        mode: /** @type {const} */ ("mass"),
        msgId: String(res?.msg_id ?? ""),
        msgDataId: String(res?.msg_data_id ?? ""),
        clientMsgId: effectiveClientMsgId,
      };
    },
    /**
     * Send a draft preview (`mpnews`) to a single user by WeChat ID (`towxname`) or OpenID (`touser`).
     * @param {string} mediaId
     * @param {{ wxname?: string, openid?: string }} [options]
     */
    async previewDraft(mediaId, { wxname = "", openid = "" } = {}) {
      const baseId = parseWechatCompositePostId(mediaId).baseId;
      const cleanWx = String(wxname ?? "").trim();
      const cleanOpenId = String(openid ?? "").trim();
      if (!baseId) {
        throw new ApiError("USAGE_ERROR", "draft media_id is required", 400);
      }
      if (!cleanWx && !cleanOpenId) {
        throw new ApiError(
          "USAGE_ERROR",
          "请提供预览接收人的微信号 (wxname) 或 OpenID",
          400,
        );
      }
      const res = await wechatRequest("/cgi-bin/message/mass/preview", {
        method: "POST",
        body: {
          ...(cleanWx ? { towxname: cleanWx } : { touser: cleanOpenId }),
          mpnews: { media_id: baseId },
          msgtype: "mpnews",
        },
      });
      return {
        ok: true,
        msgId: String(res?.msg_id ?? ""),
        target: cleanWx || cleanOpenId,
      };
    },
    /**
     * Query delivery status of a mass-sent message (`/cgi-bin/message/mass/get`).
     * @param {string | number} msgId
     */
    async getMassSendStatus(msgId) {
      const target = String(msgId ?? "").trim();
      if (!target) {
        throw new ApiError("USAGE_ERROR", "msg_id is required", 400);
      }
      const res = await wechatRequest("/cgi-bin/message/mass/get", {
        method: "POST",
        body: { msg_id: target },
      });
      return {
        ok: true,
        msgId: String(res?.msg_id ?? target),
        msgStatus: String(res?.msg_status ?? ""),
      };
    },
    /**
     * Delete a mass-sent message or a single article inside it.
     * Accepts 0-based `articleIndex` (`null`/`undefined` deletes the entire message).
     * Converts to WeChat's 1-based `article_idx` (`0` = all).
     * @param {string | number} msgId
     * @param {{ articleIndex?: number | null, url?: string }} [options]
     */
    async deleteMassSend(msgId, { articleIndex = null, url = "" } = {}) {
      const cleanMsgId = String(msgId ?? "").trim();
      const cleanUrl = String(url ?? "").trim();
      if (!cleanMsgId && !cleanUrl) {
        throw new ApiError("USAGE_ERROR", "msg_id or url is required", 400);
      }
      let articleIdx = 0;
      if (articleIndex !== null && articleIndex !== undefined) {
        if (
          !Number.isInteger(articleIndex) ||
          articleIndex < 0 ||
          articleIndex >= WECHAT_LIMITS.maxArticlesPerBundle
        ) {
          throw new ApiError(
            "VALIDATION_ERROR",
            `Invalid article index ${articleIndex} (expected 0..${WECHAT_LIMITS.maxArticlesPerBundle - 1})`,
            400,
          );
        }
        articleIdx = articleIndex + 1;
      }
      await wechatRequest("/cgi-bin/message/mass/delete", {
        method: "POST",
        body: {
          ...(cleanMsgId ? { msg_id: cleanMsgId } : {}),
          article_idx: articleIdx,
          ...(cleanUrl ? { url: cleanUrl } : {}),
        },
      });
      return {
        ok: true,
        msgId: cleanMsgId,
        articleIndex: articleIndex ?? null,
        articleIdx,
      };
    },
    /**
     * Permanently delete a free-published article (or the whole group).
     * Accepts 0-based `articleIndex` (`null`/`undefined` deletes all articles).
     * Converts to WeChat's 1-based `index` (`0` = all).
     * @param {string} articleId
     * @param {{ articleIndex?: number | null }} [options]
     */
    async deletePublishedArticle(articleId, { articleIndex = null } = {}) {
      const parsed = parseWechatCompositePostId(articleId);
      const baseId = parsed.baseId;
      if (!baseId) {
        throw new ApiError("USAGE_ERROR", "article_id is required", 400);
      }
      const effectiveIndex =
        articleIndex !== null && articleIndex !== undefined
          ? articleIndex
          : parsed.isComposite
            ? parsed.articleIndex
            : null;
      let wechatIndex = 0;
      if (effectiveIndex !== null && effectiveIndex !== undefined) {
        if (
          !Number.isInteger(effectiveIndex) ||
          effectiveIndex < 0 ||
          effectiveIndex >= WECHAT_LIMITS.maxArticlesPerBundle
        ) {
          throw new ApiError(
            "VALIDATION_ERROR",
            `Invalid article index ${effectiveIndex} (expected 0..${WECHAT_LIMITS.maxArticlesPerBundle - 1})`,
            400,
          );
        }
        wechatIndex = effectiveIndex + 1;
      }
      await wechatRequest("/cgi-bin/freepublish/delete", {
        method: "POST",
        body: {
          article_id: baseId,
          index: wechatIndex,
        },
      });
      return {
        ok: true,
        articleId: baseId,
        articleIndex: effectiveIndex ?? null,
        index: wechatIndex,
      };
    },
    /**
     * Fetch user tags for targeted mass sending (`/cgi-bin/tags/get`).
     */
    async listUserTags() {
      const res = await wechatRequest("/cgi-bin/tags/get", {
        method: "GET",
      });
      const tags = Array.isArray(res?.tags)
        ? res.tags.map((t) => ({
            id: Number(t?.id ?? 0),
            name: String(t?.name ?? ""),
            count: Number(t?.count ?? 0),
          }))
        : [];
      return { ok: true, tags };
    },
    /**
     * List permanent image materials (`/cgi-bin/material/batchget_material`).
     * @param {{ offset?: number, count?: number }} [options]
     */
    async listImageMaterials({ offset = 0, count = 20 } = {}) {
      const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
      const safeCount = Math.min(20, Math.max(1, Math.floor(Number(count) || 20)));
      const res = await wechatRequest("/cgi-bin/material/batchget_material", {
        method: "POST",
        body: {
          type: "image",
          offset: safeOffset,
          count: safeCount,
        },
      });
      const rawItems = Array.isArray(res?.item) ? res.item : [];
      return {
        ok: true,
        totalCount: Number(res?.total_count ?? rawItems.length),
        itemCount: Number(res?.item_count ?? rawItems.length),
        items: rawItems.map((entry) => ({
          mediaId: String(entry?.media_id ?? ""),
          name: String(entry?.name ?? ""),
          url: String(entry?.url ?? ""),
          updatedAt: unixSecondsToIso(entry?.update_time),
        })),
      };
    },
    /**
     * Delete a permanent material by `media_id` (`/cgi-bin/material/del_material`).
     * @param {string} mediaId
     */
    async deleteMaterial(mediaId) {
      const target = String(mediaId ?? "").trim();
      if (!target) {
        throw new ApiError("USAGE_ERROR", "media_id is required", 400);
      }
      await wechatRequest("/cgi-bin/material/del_material", {
        method: "POST",
        body: { media_id: target },
      });
      return { ok: true, mediaId: target };
    },
    /**
     * Query WeChat DataCube article statistics.
     * @param {{ beginDate: string, endDate?: string, kind?: "total" | "summary" | "read" | "share" }} params
     */
    async getArticleStats({ beginDate, endDate, kind = "total" }) {
      const cleanBegin = String(beginDate ?? "").trim();
      const cleanEnd = String(endDate ?? cleanBegin).trim() || cleanBegin;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanBegin) || !/^\d{4}-\d{2}-\d{2}$/.test(cleanEnd)) {
        throw new ApiError(
          "VALIDATION_ERROR",
          "日期格式必须为 YYYY-MM-DD",
          400,
        );
      }
      const endpointMap = /** @type {Record<string, string>} */ ({
        total: "/datacube/getarticletotal",
        summary: "/datacube/getarticlesummary",
        read: "/datacube/getuserread",
        share: "/datacube/getusershare",
      });
      const endpoint = endpointMap[kind];
      if (!endpoint) {
        throw new ApiError(
          "USAGE_ERROR",
          `Unsupported stats kind "${kind}" (expected total|summary|read|share)`,
          400,
        );
      }
      const res = await wechatRequest(endpoint, {
        method: "POST",
        body: {
          begin_date: cleanBegin,
          end_date: cleanEnd,
        },
      });
      return {
        ok: true,
        kind,
        beginDate: cleanBegin,
        endDate: cleanEnd,
        list: Array.isArray(res?.list) ? res.list : [],
      };
    },
    /**
     * Query daily OpenAPI call quota & rate limit for a single WeChat API path (`/cgi-bin/...`).
     * @param {string} cgiPath
     */
    async getApiQuota(cgiPath) {
      const cleanPath = String(cgiPath ?? "").trim();
      if (!cleanPath || !cleanPath.startsWith("/") || /^https?:\/\//i.test(cleanPath)) {
        throw new ApiError(
          "USAGE_ERROR",
          `Invalid WeChat cgi_path "${cgiPath}"; expected path starting with "/" (e.g. "/cgi-bin/draft/update")`,
          400,
        );
      }
      const res = await wechatRequest("/cgi-bin/openapi/quota/get", {
        method: "POST",
        body: { cgi_path: cleanPath },
      });
      return {
        ok: true,
        cgiPath: cleanPath,
        dailyLimit: Number(res?.quota?.daily_limit ?? 0),
        used: Number(res?.quota?.used ?? 0),
        remain: Number(res?.quota?.remain ?? 0),
        rateLimit: res?.rate_limit
          ? {
              callCount: Number(res.rate_limit.call_count ?? 0),
              refreshSecond: Number(res.rate_limit.refresh_second ?? 0),
            }
          : null,
      };
    },
    /**
     * Query daily OpenAPI call quotas across core WeChat Official Account endpoints.
     * @param {readonly { key: string, label: string, cgiPath: string }[]} [endpoints]
     */
    async getWechatQuotas(endpoints = WECHAT_QUOTA_ENDPOINTS) {
      await getAccessToken();
      const items = await Promise.all(
        endpoints.map(async (ep) => {
          try {
            const q = await api.getApiQuota(ep.cgiPath);
            return {
              key: ep.key,
              label: ep.label,
              cgiPath: ep.cgiPath,
              ok: true,
              dailyLimit: q.dailyLimit,
              used: q.used,
              remain: q.remain,
              rateLimit: q.rateLimit,
            };
          } catch (error) {
            if (
              error instanceof ApiError &&
              (error.code === "UNAUTHORIZED" || error.status === 401)
            ) {
              throw error;
            }
            return {
              key: ep.key,
              label: ep.label,
              cgiPath: ep.cgiPath,
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            };
          }
        }),
      );
      return {
        ok: true,
        fetchedAt: new Date().toISOString(),
        items,
        note: "以上为微信 OpenAPI 接口每日调用额度；实际业务群发次数（认证服务号每月 4 次、订阅号每日 1 次）由微信后台规则控制，暂无独立查询接口。",
      };
    },
  };

  return api;
}
