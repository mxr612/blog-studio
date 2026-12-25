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
import {
  decodeHtmlEntities,
  wechatHtmlToMarkdown,
} from "./wechat-html-to-md.mjs";
import {
  prepareWechatArticleForUpload,
  WECHAT_MAX_IMAGE_BYTES,
} from "./wechat-shared.mjs";

const MP_ORIGIN = "https://mp.weixin.qq.com";
const MP_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const EXPIRED_RETS = new Set([200003, 200040, 200002, -6]);

/**
 * Parse `wx.commonData` / `window.wx` fields from mp.weixin.qq.com HTML pages.
 * @param {string} html
 */
export function parseMpCommonDataFromHtml(html) {
  const source = String(html ?? "");
  const readQuoted = (/** @type {RegExp} */ re) => {
    const m = re.exec(source);
    return m?.[1] ? decodeHtmlEntities(m[1]).trim() : "";
  };
  const userName = readQuoted(
    /(?:user_name|userName)\s*[:=]\s*["']([^"']+)["']/,
  );
  const nickName = readQuoted(
    /(?:nick_name|nickName)\s*[:=]\s*["']([^"']+)["']/,
  );
  const ticket = readQuoted(/ticket\s*[:=]\s*["']([^"']+)["']/);
  const uin = readQuoted(/\buin\s*[:=]\s*["']([^"']+)["']/);
  const headImg = readQuoted(/(?:head_img|headImg)\s*[:=]\s*["']([^"']+)["']/);
  return { userName, nickName, ticket, uin, headImg };
}

/**
 * Parse `wx.cgiData` JSON or inline fields from `appmsg_edit` HTML fallback.
 * @param {string} html
 */
function parseEditCgiDataFromHtml(html) {
  const source = String(html ?? "");
  const titleMatch = /title\s*:\s*['"]([^'"]*)['"]/i.exec(source);
  const authorMatch = /author\s*:\s*['"]([^'"]*)['"]/i.exec(source);
  const digestMatch = /digest\s*:\s*['"]([^'"]*)['"]/i.exec(source);
  const contentMatch =
    /<textarea[^>]*id=["']?js_content["']?[^>]*>([\s\S]*?)<\/textarea>/i.exec(
      source,
    ) ||
    /content\s*:\s*`([\s\S]*?)`/.exec(source);
  return {
    title: titleMatch?.[1] ? decodeHtmlEntities(titleMatch[1]) : "",
    author: authorMatch?.[1] ? decodeHtmlEntities(authorMatch[1]) : "",
    digest: digestMatch?.[1] ? decodeHtmlEntities(digestMatch[1]) : "",
    content: contentMatch?.[1] ? decodeHtmlEntities(contentMatch[1]) : "",
  };
}

/**
 * Extract `#js_content` inner HTML from a published `mp.weixin.qq.com/s/...` page.
 * @param {string} html
 * @returns {string}
 */
function extractPublishedJsContent(html) {
  const source = String(html ?? "");
  const startMatch = /<div\b[^>]*id=["']js_content["'][^>]*>/i.exec(source);
  if (!startMatch) return "";
  const startIdx = startMatch.index + startMatch[0].length;
  const endMarker = source.indexOf("<script", startIdx);
  const slice =
    endMarker > startIdx ? source.slice(startIdx, endMarker) : source.slice(startIdx);
  return slice.replace(/<\/div>\s*$/i, "");
}

/**
 * @param {number | undefined} unixSeconds
 * @returns {string}
 */
function unixSecondsToIso(unixSeconds) {
  if (
    typeof unixSeconds === "number" &&
    Number.isFinite(unixSeconds) &&
    unixSeconds > 0
  ) {
    return new Date(unixSeconds * 1000).toISOString();
  }
  return new Date().toISOString();
}

/**
 * Create a WeChat Official Account Web Session client (`mp.weixin.qq.com` QR-login cookie + token).
 * Works for both personal uncertified subscription accounts and company accounts.
 * @param {{
 *   baseUrl: string,
 *   webToken?: string,
 *   webCookie?: string,
 *   accountId?: string,
 *   accountName?: string,
 *   defaultAuthor?: string,
 *   defaultTheme?: string,
 *   defaultCoverImage?: string,
 *   needOpenComment?: boolean,
 *   onlyFansCanComment?: boolean,
 *   fetchImpl?: typeof globalThis.fetch,
 * }} options
 */
export function createWechatWebClient({
  baseUrl,
  webToken = "",
  webCookie = "",
  accountId = "",
  accountName = "",
  defaultAuthor = "",
  defaultTheme = "classic",
  defaultCoverImage = "",
  needOpenComment = false,
  onlyFansCanComment = false,
  fetchImpl = globalThis.fetch,
}) {
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl);
  const token = String(webToken ?? "").trim();
  const cookie = String(webCookie ?? "").trim();

  /** @type {{ userName: string, nickName: string, ticket: string, uin: string, headImg: string } | null} */
  let sessionCtx = null;

  /**
   * @param {string} pathname
   * @param {{
   *   method?: "GET" | "POST",
   *   query?: Record<string, string>,
   *   headers?: Record<string, string>,
   *   body?: BodyInit,
   * }} [opts]
   */
  async function mpFetch(pathname, opts = {}) {
    if (!token || !cookie) {
      throw new ApiError(
        "AUTH_REQUIRED",
        "微信公众号网页登录状态缺失，请重新扫码登录",
        401,
      );
    }
    const qs = new URLSearchParams(opts.query ?? {});
    const url = `${MP_ORIGIN}${pathname}${qs.toString() ? `?${qs.toString()}` : ""}`;
    let response;
    try {
      response = await fetchImpl(url, {
        method: opts.method ?? "GET",
        headers: {
          Cookie: cookie,
          Origin: MP_ORIGIN,
          Referer: `${MP_ORIGIN}/cgi-bin/home?t=home/index&lang=zh_CN&token=${encodeURIComponent(token)}`,
          "User-Agent": MP_USER_AGENT,
          ...(opts.headers ?? {}),
        },
        body: opts.body,
        redirect: "manual",
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new ApiError(
        "NETWORK_ERROR",
        `无法连接到微信公众平台 (${pathname}): ${detail}`,
      );
    }

    if (response.status >= 300 && response.status < 400) {
      const loc = response.headers?.get?.("location") ?? "";
      if (!loc || /login|cgi-bin\/loginpage/i.test(loc) || loc === "/") {
        throw new ApiError(
          "UNAUTHORIZED",
          "微信公众号网页登录已失效，请重新扫码登录",
          401,
        );
      }
    }
    if (response.status === 401 || response.status === 403) {
      throw new ApiError(
        "UNAUTHORIZED",
        "微信公众号网页登录已失效，请重新扫码登录",
        401,
      );
    }

    const text = await response.text();
    const contentType = response.headers?.get?.("content-type") ?? "";
    const looksJson =
      contentType.includes("json") ||
      opts.query?.f === "json" ||
      text.trim().startsWith("{");

    if (looksJson) {
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        if (/请重新登录|登录超时|微信公众平台/.test(text) && text.includes("qrcode")) {
          throw new ApiError(
            "UNAUTHORIZED",
            "微信公众号网页登录已失效，请重新扫码登录",
            401,
          );
        }
        throw new ApiError(
          "SERVER_ERROR",
          `微信公众平台返回异常响应 (${response.status})`,
          response.status,
        );
      }

      const ret = Number(data?.base_resp?.ret ?? data?.ret ?? 0);
      if (EXPIRED_RETS.has(ret)) {
        throw new ApiError(
          "UNAUTHORIZED",
          "微信公众号网页登录已失效，请重新扫码登录",
          401,
          { ret },
        );
      }
      return { kind: "json", data };
    }

    if (
      /登录超时|请重新登录|verify_login/i.test(text) &&
      !/wx\.commonData/i.test(text)
    ) {
      throw new ApiError(
        "UNAUTHORIZED",
        "微信公众号网页登录已失效，请重新扫码登录",
        401,
      );
    }

    return { kind: "html", text };
  }

  /**
   * @param {boolean} [force]
   */
  async function fetchSessionContext(force = false) {
    if (!force && sessionCtx && sessionCtx.ticket) {
      return sessionCtx;
    }
    const res = await mpFetch("/cgi-bin/home", {
      method: "GET",
      query: { t: "home/index", lang: "zh_CN", token },
    });
    const html = res.kind === "html" ? res.text : JSON.stringify(res.data);
    const parsed = parseMpCommonDataFromHtml(html);
    if (!parsed.ticket && !parsed.userName && !parsed.nickName) {
      throw new ApiError(
        "UNAUTHORIZED",
        "微信公众号网页登录已失效，请重新扫码登录",
        401,
      );
    }
    sessionCtx = {
      userName: parsed.userName || accountId,
      nickName: parsed.nickName || accountName,
      ticket: parsed.ticket,
      uin: parsed.uin,
      headImg: parsed.headImg,
    };
    return sessionCtx;
  }

  /**
   * @param {number} [begin]
   * @param {number} [count]
   */
  async function listDraftCards(begin = 0, count = 20) {
    const res = await mpFetch("/cgi-bin/appmsg", {
      method: "GET",
      query: {
        action: "list_card",
        begin: String(begin),
        count: String(count),
        type: "77",
        f: "json",
        token,
        lang: "zh_CN",
      },
    });
    if (res.kind !== "json") {
      throw new ApiError("SERVER_ERROR", "草稿箱列表接口返回非 JSON 数据", 502);
    }
    const baseRet = Number(res.data?.base_resp?.ret ?? 0);
    if (baseRet === 0) {
      const list = Array.isArray(res.data?.app_msg_info?.item)
        ? res.data.app_msg_info.item
        : Array.isArray(res.data?.app_msg_list)
          ? res.data.app_msg_list
          : [];
      const total = Number(
        res.data?.app_msg_info?.file_cnt?.draft_count ??
          res.data?.app_msg_info?.total_count ??
          res.data?.file_cnt?.app_msg_cnt ??
          list.length,
      );
      return { list, total: Number.isFinite(total) ? total : list.length };
    }

    // Fallback to list_ex&type=10 when list_card is rejected
    const fb = await mpFetch("/cgi-bin/appmsg", {
      method: "GET",
      query: {
        action: "list_ex",
        begin: String(begin),
        count: String(count),
        type: "10",
        f: "json",
        token,
        lang: "zh_CN",
      },
    });
    const fbRet = Number(fb.data?.base_resp?.ret ?? 0);
    if (fbRet !== 0) {
      throw new ApiError(
        "SERVER_ERROR",
        `获取微信公众号草稿箱失败 (${fbRet}): ${fb.data?.base_resp?.err_msg ?? ""}`,
        502,
      );
    }
    const list = Array.isArray(fb.data?.app_msg_list)
      ? fb.data.app_msg_list
      : [];
    const total = Number(fb.data?.app_msg_cnt ?? list.length);
    return { list, total: Number.isFinite(total) ? total : list.length };
  }

  /**
   * @param {any} item
   * @param {any} first
   * @returns {boolean}
   */
  function isNewspicWebItem(item, first) {
    const articleType = String(first?.article_type ?? item?.article_type ?? "")
      .trim()
      .toLowerCase();
    if (articleType === "newspic") return true;
    return Number(first?.item_show_type ?? item?.item_show_type) === 8;
  }

  /**
   * @param {number} [begin]
   * @param {number} [count]
   */
  async function listPublishedItems(begin = 0, count = 20) {
    const res = await mpFetch("/cgi-bin/appmsgpublish", {
      method: "GET",
      query: {
        sub: "list",
        begin: String(begin),
        count: String(count),
        f: "json",
        token,
        lang: "zh_CN",
      },
    });
    if (res.kind !== "json" || Number(res.data?.base_resp?.ret ?? 0) !== 0) {
      return [];
    }
    let publishPage = res.data?.publish_page;
    if (typeof publishPage === "string") {
      try {
        publishPage = JSON.parse(publishPage);
      } catch {
        return [];
      }
    }
    const publishList = Array.isArray(publishPage?.publish_list)
      ? publishPage.publish_list
      : [];
    const out = [];
    for (const row of publishList) {
      let info = row?.publish_info;
      if (typeof info === "string") {
        try {
          info = JSON.parse(info);
        } catch {
          continue;
        }
      }
      const exList = Array.isArray(info?.appmsgex)
        ? info.appmsgex
        : Array.isArray(info?.appmsg_info)
          ? info.appmsg_info
          : [];
      const first = exList[0];
      if (!first) continue;
      if (isNewspicWebItem(info, first) || isNewspicWebItem(row, first)) {
        continue;
      }
      const title = String(first.title ?? "").trim() || "(无标题文章)";
      const updatedAt = unixSecondsToIso(
        first.update_time ?? first.create_time ?? info?.sent_info?.time,
      );
      const id = `pub:${String(first.aid ?? first.appmsgid ?? info?.msgid ?? row?.msgid ?? "")}`;
      const articleUrl = String(first.link ?? first.content_url ?? "");
      out.push({
        id,
        slug: postTitleSlug(title),
        title,
        summary: String(first.digest ?? ""),
        body: "",
        metadataOnly: true,
        status: "published",
        tags: [],
        publishedAt: updatedAt,
        createdAt: updatedAt,
        updatedAt,
        publicPath: articleUrl,
        wechatMeta: {
          author: String(first.author_name ?? ""),
          coverImage: String(first.cover ?? ""),
          contentSourceUrl: articleUrl,
          remoteKind: "published",
        },
      });
    }
    return out;
  }

  /**
   * @param {string} filePath
   * @param {{ buffer?: Buffer | Uint8Array, filename?: string }} [override]
   */
  async function readAndValidateImage(filePath, override = {}) {
    let buf;
    if (override.buffer !== undefined) {
      buf = Buffer.isBuffer(override.buffer)
        ? override.buffer
        : Buffer.from(override.buffer);
    } else {
      buf = await readFile(filePath);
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
    authMode: /** @type {const} */ ("web"),
    baseUrl: normalizedBaseUrl,
    authType() {
      return token && cookie ? "wechat-web" : "none";
    },
    serverVersionInfo() {
      return null;
    },
    async verifyConnection() {
      const ctx = await fetchSessionContext(true);
      const drafts = await listDraftCards(0, 1);
      return {
        ok: true,
        manifest: null,
        detectedFeatures: { ...WECHAT_SITE_FEATURES },
        features: { ...WECHAT_SITE_FEATURES },
        postCount: drafts.total,
        accountId: ctx.userName || accountId,
        accountName: ctx.nickName || accountName,
      };
    },
    /**
     * @param {string} filePath
     * @param {{ buffer?: Buffer | Uint8Array, filename?: string }} [override]
     * @returns {Promise<{ url: string, mediaId: string, fileId: string }>}
     */
    async uploadImage(filePath, override = {}) {
      const { buffer, filename, mime } = await readAndValidateImage(
        filePath,
        override,
      );
      const ctx = await fetchSessionContext(false);
      const form = new FormData();
      form.append("id", "WU_FILE_0");
      form.append("name", filename);
      form.append("type", mime);
      form.append("size", String(buffer.length));
      form.append(
        "file",
        new Blob([new Uint8Array(buffer)], { type: mime }),
        filename,
      );

      const res = await mpFetch("/cgi-bin/filetransfer", {
        method: "POST",
        query: {
          action: "upload_material",
          f: "json",
          scene: "1",
          writetype: "doublewrite",
          groupid: "1",
          ticket_id: ctx.userName || accountId || "",
          ticket: ctx.ticket || "",
          svr_time: String(Math.floor(Date.now() / 1000)),
          token,
          lang: "zh_CN",
        },
        body: form,
      });

      const ret = Number(res.data?.base_resp?.ret ?? -1);
      if (ret !== 0) {
        throw new ApiError(
          "SERVER_ERROR",
          `微信图片上传失败 (${ret}): ${res.data?.base_resp?.err_msg ?? ""}`,
          502,
        );
      }
      const fileId = String(res.data?.content ?? res.data?.file_id ?? "");
      const rawCdnUrl = String(res.data?.cdn_url ?? res.data?.url ?? "");
      const cdnUrl = rawCdnUrl.startsWith("//")
        ? `https:${rawCdnUrl}`
        : rawCdnUrl;
      if (!cdnUrl) {
        throw new ApiError("SERVER_ERROR", "微信图片上传未返回 cdn_url", 502);
      }
      return { url: cdnUrl, mediaId: fileId, fileId };
    },
    /**
     * @param {string} filePath
     * @param {{ buffer?: Buffer | Uint8Array, filename?: string }} [override]
     * @returns {Promise<{ mediaId: string, url: string }>}
     */
    async uploadThumbImage(filePath, override = {}) {
      const uploaded = await api.uploadImage(filePath, override);
      return {
        mediaId: uploaded.mediaId || uploaded.fileId,
        url: uploaded.url,
      };
    },
    async listPosts() {
      const drafts = await listDraftCards(0, 20);
      const mappedDrafts = drafts.list
        .filter((/** @type {any} */ item) => {
          const multi = Array.isArray(item.multi_item)
            ? item.multi_item[0]
            : null;
          return !isNewspicWebItem(item, multi ?? item);
        })
        .map((/** @type {any} */ item) => {
        const multi = Array.isArray(item.multi_item) ? item.multi_item[0] : null;
        const first = multi ?? item;
        const title = String(first.title ?? item.title ?? "").trim() || "(无标题草稿)";
        const id = String(item.app_id ?? item.appmsgid ?? first.app_id ?? "");
        const updatedAt = unixSecondsToIso(item.update_time ?? first.update_time);
        const cover = String(first.cover ?? item.cover ?? "");
        const rawHtml = String(first.content ?? item.content ?? "");
        return {
          id,
          slug: postTitleSlug(title),
          title,
          summary: String(first.digest ?? item.digest ?? ""),
          body: rawHtml ? wechatHtmlToMarkdown(rawHtml) : "",
          ...(rawHtml ? { wechatHtml: rawHtml } : {}),
          metadataOnly: !rawHtml,
          status: "draft",
          tags: [],
          publishedAt: null,
          createdAt: updatedAt,
          updatedAt,
          publicPath: "",
          wechatMeta: {
            author: String(first.author ?? item.author ?? ""),
            coverImage: cover,
            thumbMediaId: String(first.file_id ?? item.file_id ?? ""),
            contentSourceUrl: String(first.source_url ?? item.source_url ?? ""),
            remoteKind: "draft",
          },
        };
      });

      let published = [];
      try {
        published = await listPublishedItems(0, 20);
      } catch (error) {
        if (
          error instanceof ApiError &&
          (error.code === "UNAUTHORIZED" || error.status === 401)
        ) {
          throw error;
        }
      }
      return [...mappedDrafts, ...published];
    },
    /**
     * @param {string} id
     */
    async getPost(id) {
      const target = String(id ?? "").trim();
      if (target.startsWith("pub:")) {
        const pubItems = await listPublishedItems(0, 40);
        const hit = pubItems.find((p) => p.id === target);
        if (!hit) {
          throw new ApiError("NOT_FOUND", `Published WeChat post "${target}" not found`, 404);
        }
        if (hit.publicPath && /^https?:\/\//i.test(hit.publicPath)) {
          try {
            const pageRes = await fetchImpl(hit.publicPath, {
              headers: { "User-Agent": MP_USER_AGENT },
              signal: AbortSignal.timeout(15000),
            });
            if (pageRes.ok) {
              const pageHtml = await pageRes.text();
              const jsContent = extractPublishedJsContent(pageHtml);
              if (jsContent) {
                return {
                  ...hit,
                  body: wechatHtmlToMarkdown(jsContent),
                  wechatHtml: jsContent,
                  metadataOnly: false,
                };
              }
            }
          } catch {
            // Fall back to summary if public page cannot be fetched
          }
        }
        return { ...hit, body: hit.summary || "", metadataOnly: false };
      }

      const res = await mpFetch("/cgi-bin/appmsg", {
        method: "GET",
        query: {
          t: "media/appmsg_edit",
          action: "edit",
          type: "77",
          appmsgid: target,
          isMul: "1",
          replaceScene: "0",
          isSend: "0",
          isFreePublish: "0",
          token,
          lang: "zh_CN",
          f: "json",
        },
      });

      let first = null;
      if (res.kind === "json") {
        const infoItem = res.data?.app_msg_info?.item?.[0];
        const multi = infoItem?.multi_item?.[0];
        first = multi ?? infoItem ?? res.data?.app_msg_info ?? null;
      } else {
        first = parseEditCgiDataFromHtml(res.text);
      }

      if (!first || (!first.title && !first.content)) {
        throw new ApiError("NOT_FOUND", `WeChat draft "${target}" not found`, 404);
      }
      const rawHtml = String(first.content ?? "");
      const title = String(first.title ?? "").trim() || "(无标题草稿)";
      const updatedAt = unixSecondsToIso(first.update_time);
      return {
        id: target,
        slug: postTitleSlug(title),
        title,
        summary: String(first.digest ?? ""),
        body: rawHtml ? wechatHtmlToMarkdown(rawHtml) : "",
        ...(rawHtml ? { wechatHtml: rawHtml } : {}),
        metadataOnly: false,
        status: "draft",
        tags: [],
        publishedAt: null,
        updatedAt,
        publicPath: "",
        wechatMeta: {
          author: String(first.author ?? ""),
          coverImage: String(first.cover ?? first.cdn_url ?? ""),
          thumbMediaId: String(first.file_id ?? ""),
          contentSourceUrl: String(first.source_url ?? ""),
          needOpenComment: Boolean(first.need_open_comment),
          onlyFansCanComment: Boolean(first.only_fans_can_comment),
          remoteKind: "draft",
        },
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
      if (exactId) return api.getPost(exactId.id);
      const matches = posts.filter(
        (p) =>
          p.id.startsWith(target) ||
          p.slug === target ||
          p.title.toLowerCase() === target.toLowerCase(),
      );
      if (matches.length === 1 && matches[0]) {
        return api.getPost(matches[0].id);
      }
      if (matches.length > 1) {
        throw new ApiError(
          "AMBIGUOUS_REF",
          `Reference "${ref}" matched ${matches.length} WeChat posts`,
          409,
        );
      }
      throw new ApiError("NOT_FOUND", `WeChat post "${ref}" not found`, 404);
    },
    /**
     * @param {any} payload
     */
    async createPost(payload) {
      return api.updatePost("", payload);
    },
    /**
     * @param {string} id
     * @param {any} payload
     */
    async updatePost(id, payload) {
      const existingId =
        id && !String(id).startsWith("pub:") ? String(id).trim() : "";
      const isUpdate = Boolean(existingId);
      const art = await resolveArticleInput(payload);

      const form = new URLSearchParams({
        token,
        lang: "zh_CN",
        f: "json",
        ajax: "1",
        random: String(Math.random()),
        AppMsgId: isUpdate ? existingId : "",
        count: "1",
        data_seq: "0",
        operate_from: "Chrome",
        isnew: isUpdate ? "0" : "1",
        autosave_log: "true",
        articlenum: "1",
        pre_timesend_set: "0",
        title0: art.title,
        author0: art.author,
        writerid0: "0",
        fileid0: String(art.thumbMediaId ?? ""),
        digest0: art.digest,
        auto_gen_digest0: art.digest ? "0" : "1",
        content0: art.content,
        sourceurl0: art.contentSourceUrl,
        cdn_url0: String(art.thumbUrl ?? ""),
        cdn_235_1_url0: String(art.thumbUrl ?? ""),
        cdn_1_1_url0: String(art.thumbUrl ?? ""),
        need_open_comment0: String(art.needOpenComment ? 1 : 0),
        only_fans_can_comment0: String(art.onlyFansCanComment ? 1 : 0),
        only_fans_days_can_comment0: "0",
        reply_flag0: "2",
        not_pay_can_comment0: "0",
        is_auto_type_setting0: "3",
        save_type: "1",
        isneedsave: "0",
      });

      const res = await mpFetch("/cgi-bin/operate_appmsg", {
        method: "POST",
        query: {
          t: "ajax-response",
          sub: isUpdate ? "update" : "create",
          type: "77",
          token,
          lang: "zh_CN",
        },
        headers: {
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        },
        body: form.toString(),
      });

      const ret = Number(res.data?.base_resp?.ret ?? res.data?.ret ?? -1);
      if (ret !== 0) {
        throw new ApiError(
          "SERVER_ERROR",
          `保存微信公众号草稿失败 (${ret}): ${res.data?.base_resp?.err_msg ?? res.data?.msg ?? ""}`,
          502,
          { ret },
        );
      }

      const savedId = String(res.data?.appMsgId || existingId || "");
      if (!savedId) {
        throw new ApiError(
          "SERVER_ERROR",
          "微信公众平台保存草稿后未返回 appMsgId",
          502,
        );
      }

      const now = new Date().toISOString();
      return {
        id: savedId,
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
     */
    async archivePost(id) {
      const target = String(id ?? "").trim();
      if (target.startsWith("pub:")) {
        return {
          ok: true,
          id: target,
          status: "archived",
          skippedRemoteDelete: true,
          updatedAt: new Date().toISOString(),
        };
      }
      const form = new URLSearchParams({
        AppMsgId: target,
        f: "json",
        ajax: "1",
        token,
        lang: "zh_CN",
      });
      const res = await mpFetch("/cgi-bin/operate_appmsg", {
        method: "POST",
        query: {
          sub: "del",
          t: "ajax-response",
          token,
          lang: "zh_CN",
        },
        headers: {
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        },
        body: form.toString(),
      });
      const ret = Number(res.data?.base_resp?.ret ?? res.data?.ret ?? 0);
      if (ret !== 0) {
        throw new ApiError(
          "SERVER_ERROR",
          `删除微信公众号草稿失败 (${ret}): ${res.data?.base_resp?.err_msg ?? ""}`,
          502,
        );
      }
      return {
        ok: true,
        id: target,
        status: "archived",
        updatedAt: new Date().toISOString(),
      };
    },
  };

  return api;
}
