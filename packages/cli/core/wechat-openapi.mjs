import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ApiError } from "./client.mjs";
import {
  detectImageMime,
  imageExtensionForMime,
  postTitleSlug,
} from "./frontmatter.mjs";
import {
  normalizeBaseUrl,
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
  if (errcode === 53500 || errcode === 53501) {
    return new ApiError(
      errcode === 53501 ? "RATE_LIMITED" : "VALIDATION_ERROR",
      `微信公众号发表功能受限或请求过于频繁（${errcode}）${detail}`,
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
   * @param {any} item
   * @returns {boolean}
   */
  function isNewspicWechatItem(item) {
    const news =
      item?.content?.news_item?.[0] ?? item?.news_item?.[0] ?? item ?? {};
    return String(news?.article_type ?? "").trim().toLowerCase() === "newspic";
  }

  /**
   * @param {any} item
   * @param {"draft" | "published"} kind
   * @param {boolean} [includeBody]
   */
  function normalizeRemotePost(item, kind, includeBody = false) {
    const news =
      item?.content?.news_item?.[0] ?? item?.news_item?.[0] ?? item ?? {};
    const title = String(news.title ?? "").trim() || "(无标题草稿)";
    const rawHtml = String(news.content ?? "");
    const id =
      kind === "published"
        ? `pub:${String(item.article_id ?? "")}`
        : String(item.media_id ?? "");
    const updatedAt = unixSecondsToIso(item.update_time);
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
      },
    };
  }

  /**
   * @param {any} payload
   */
  async function resolveArticleInput(payload) {
    if (payload?.wechatArticle) {
      return payload.wechatArticle;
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
          if (isNewspicWechatItem(entry)) continue;
          items.push(normalizeRemotePost(entry, "draft", true));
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
            if (isNewspicWechatItem(entry)) continue;
            items.push(normalizeRemotePost(entry, "published", true));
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
      if (target.startsWith("pub:")) {
        const articleId = target.slice(4);
        const res = await wechatRequest("/cgi-bin/freepublish/getarticle", {
          method: "POST",
          body: { article_id: articleId },
        });
        return normalizeRemotePost(
          { article_id: articleId, news_item: res?.news_item ?? [] },
          "published",
          true,
        );
      }
      const res = await wechatRequest("/cgi-bin/draft/get", {
        method: "POST",
        body: { media_id: target },
      });
      return normalizeRemotePost(
        { media_id: target, news_item: res?.news_item ?? [] },
        "draft",
        true,
      );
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
      const art = await resolveArticleInput(payload);
      const res = await wechatRequest("/cgi-bin/draft/add", {
        method: "POST",
        body: {
          articles: [
            {
              title: art.title,
              author: art.author,
              digest: art.digest,
              content: art.content,
              content_source_url: art.contentSourceUrl,
              thumb_media_id: art.thumbMediaId,
              need_open_comment: art.needOpenComment,
              only_fans_can_comment: art.onlyFansCanComment,
            },
          ],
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
          remoteKind: "draft",
        },
      };
    },
    /**
     * @param {string} id
     * @param {any} payload
     */
    async updatePost(id, payload) {
      const target = String(id ?? "").trim();
      if (!target || isNonDraftWechatId(target)) {
        return api.createPost(payload);
      }
      const art = await resolveArticleInput(payload);
      await wechatRequest("/cgi-bin/draft/update", {
        method: "POST",
        body: {
          media_id: target,
          index: 0,
          articles: {
            title: art.title,
            author: art.author,
            digest: art.digest,
            content: art.content,
            content_source_url: art.contentSourceUrl,
            thumb_media_id: art.thumbMediaId,
            need_open_comment: art.needOpenComment,
            only_fans_can_comment: art.onlyFansCanComment,
          },
        },
      });
      const now = new Date().toISOString();
      return {
        id: target,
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
          remoteKind: "draft",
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
      await wechatRequest("/cgi-bin/draft/delete", {
        method: "POST",
        body: { media_id: target },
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
      if (publishStatus === 0) {
        const firstItem = Array.isArray(res?.article_detail?.item)
          ? res.article_detail.item[0]
          : null;
        return {
          ok: true,
          publishId: String(res?.publish_id ?? target),
          publishStatus: 0,
          publishState: /** @type {const} */ ("published"),
          articleId: String(res?.article_id ?? ""),
          articleUrl: String(firstItem?.article_url ?? ""),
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
        };
      }
      const failureReason =
        PUBLISH_FAILURE_REASONS[publishStatus] ||
        `发布状态异常 (${Number.isFinite(publishStatus) ? publishStatus : "unknown"})`;
      return {
        ok: true,
        publishId: String(res?.publish_id ?? target),
        publishStatus,
        publishState: /** @type {const} */ ("failed"),
        articleId: "",
        articleUrl: "",
        failureReason,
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
      const res = await wechatRequest("/cgi-bin/freepublish/submit", {
        method: "POST",
        body: { media_id: mediaId },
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
      };
    },
    /**
     * Mass-send an existing draft (`mpnews`) to followers (consumes quota & sends push notification).
     * @param {string} mediaId
     * @param {{ isToAll?: boolean, tagId?: number | string, sendIgnoreReprint?: boolean }} [options]
     */
    async massSendDraft(
      mediaId,
      { isToAll = true, tagId, sendIgnoreReprint = false } = {},
    ) {
      const res = await wechatRequest("/cgi-bin/message/mass/sendall", {
        method: "POST",
        body: {
          filter:
            !isToAll && tagId != null
              ? { is_to_all: false, tag_id: tagId }
              : { is_to_all: true },
          mpnews: { media_id: mediaId },
          msgtype: "mpnews",
          send_ignore_reprint: sendIgnoreReprint ? 1 : 0,
        },
      });
      return {
        ok: true,
        mode: /** @type {const} */ ("mass"),
        msgId: String(res?.msg_id ?? ""),
        msgDataId: String(res?.msg_data_id ?? ""),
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
