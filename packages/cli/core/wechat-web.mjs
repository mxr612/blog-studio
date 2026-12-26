import { readFile } from "node:fs/promises";
import path from "node:path";
import { ApiError } from "./client.mjs";
import {
  detectImageMime,
  imageExtensionForMime,
  postTitleSlug,
} from "./frontmatter.mjs";
import {
  formatWechatDraftPostId,
  normalizeBaseUrl,
  parseWechatCompositePostId,
  WECHAT_LIMITS,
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
      const bundleKey = String(info?.msgid ?? row?.msgid ?? "");
      for (let idx = 0; idx < exList.length; idx += 1) {
        const entry = exList[idx];
        if (!entry) continue;
        if (isNewspicWebItem(info, entry) || isNewspicWebItem(row, entry)) {
          continue;
        }
        const title = String(entry.title ?? "").trim() || "(无标题文章)";
        const updatedAt = unixSecondsToIso(
          entry.update_time ?? entry.create_time ?? info?.sent_info?.time,
        );
        const rawAid = String(entry.aid ?? entry.appmsgid ?? "").trim();
        const fallbackId = bundleKey
          ? exList.length > 1
            ? `${bundleKey}#${idx}`
            : bundleKey
          : `${idx}`;
        const id = `pub:${rawAid || fallbackId}`;
        const articleUrl = String(entry.link ?? entry.content_url ?? "");
        out.push({
          id,
          slug: postTitleSlug(title),
          title,
          summary: String(entry.digest ?? ""),
          body: "",
          metadataOnly: true,
          status: "published",
          tags: [],
          publishedAt: updatedAt,
          createdAt: updatedAt,
          updatedAt,
          publicPath: articleUrl,
          wechatMeta: {
            author: String(entry.author_name ?? ""),
            coverImage: String(entry.cover ?? ""),
            contentSourceUrl: articleUrl,
            remoteKind: "published",
            ...(bundleKey ? { bundleKey } : {}),
            articleIndex: idx,
            articleCount: exList.length,
          },
        });
      }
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

  /**
   * Normalize one Web draft item slot into a Studio post record.
   * @param {string} appId
   * @param {any} item
   * @param {any} slot
   * @param {number} idx
   * @param {number} articleCount
   */
  function normalizeWebDraftSlot(appId, item, slot, idx, articleCount) {
    const title =
      String(slot?.title ?? item?.title ?? "").trim() || "(无标题草稿)";
    const updatedAt = unixSecondsToIso(
      slot?.update_time ?? item?.update_time,
    );
    const cover = String(slot?.cover ?? slot?.cdn_url ?? item?.cover ?? "");
    const rawHtml = String(slot?.content ?? item?.content ?? "");
    return {
      id: formatWechatDraftPostId(appId, idx, articleCount),
      slug: postTitleSlug(title),
      title,
      summary: String(slot?.digest ?? item?.digest ?? ""),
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
        author: String(slot?.author ?? item?.author ?? ""),
        coverImage: cover,
        thumbMediaId: String(slot?.file_id ?? item?.file_id ?? ""),
        contentSourceUrl: String(slot?.source_url ?? item?.source_url ?? ""),
        needOpenComment: Boolean(slot?.need_open_comment),
        onlyFansCanComment: Boolean(slot?.only_fans_can_comment),
        remoteKind: "draft",
        remoteMediaId: appId,
        articleIndex: idx,
        articleCount,
      },
    };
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
      /** @type {any[]} */
      const mappedDrafts = [];
      for (const item of drafts.list) {
        const multiList =
          Array.isArray(item.multi_item) && item.multi_item.length > 0
            ? item.multi_item
            : [item];
        const appId = String(
          item.app_id ?? item.appmsgid ?? multiList[0]?.app_id ?? "",
        );
        for (let idx = 0; idx < multiList.length; idx += 1) {
          const slot = multiList[idx];
          if (isNewspicWebItem(item, slot)) continue;
          mappedDrafts.push(
            normalizeWebDraftSlot(appId, item, slot, idx, multiList.length),
          );
        }
      }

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

      const parsed = parseWechatCompositePostId(target);
      const appMsgId = parsed.baseId;
      const res = await mpFetch("/cgi-bin/appmsg", {
        method: "GET",
        query: {
          t: "media/appmsg_edit",
          action: "edit",
          type: "77",
          appmsgid: appMsgId,
          isMul: "1",
          replaceScene: "0",
          isSend: "0",
          isFreePublish: "0",
          token,
          lang: "zh_CN",
          f: "json",
        },
      });

      let multiItems = [];
      let infoItem = null;
      if (res.kind === "json") {
        infoItem = res.data?.app_msg_info?.item?.[0] ?? null;
        if (Array.isArray(infoItem?.multi_item) && infoItem.multi_item.length > 0) {
          multiItems = infoItem.multi_item;
        } else if (infoItem) {
          multiItems = [infoItem];
        } else if (res.data?.app_msg_info) {
          multiItems = [res.data.app_msg_info];
        }
      } else {
        const parsedHtml = parseEditCgiDataFromHtml(res.text);
        if (parsedHtml.title || parsedHtml.content) {
          multiItems = [parsedHtml];
        }
      }

      const safeIndex = Math.max(
        0,
        Math.min(parsed.articleIndex, Math.max(0, multiItems.length - 1)),
      );
      const first = multiItems[safeIndex] ?? null;
      if (!first || (!first.title && !first.content)) {
        throw new ApiError("NOT_FOUND", `WeChat draft "${target}" not found`, 404);
      }
      const articleCount = Math.max(1, multiItems.length);
      const rawHtml = String(first.content ?? "");
      const title = String(first.title ?? "").trim() || "(无标题草稿)";
      const updatedAt = unixSecondsToIso(first.update_time ?? infoItem?.update_time);
      return {
        id: formatWechatDraftPostId(appMsgId, safeIndex, articleCount),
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
          remoteMediaId: appMsgId,
          articleIndex: safeIndex,
          articleCount,
        },
      };
    },
    /**
     * Fetch all slots inside a Web draft bundle (`multi_item[0..N-1]`).
     * @param {string} appMsgId
     */
    async getDraftBundle(appMsgId) {
      const baseId = parseWechatCompositePostId(appMsgId).baseId;
      if (!baseId) {
        throw new ApiError("USAGE_ERROR", "draft appMsgId is required", 400);
      }
      const res = await mpFetch("/cgi-bin/appmsg", {
        method: "GET",
        query: {
          t: "media/appmsg_edit",
          action: "edit",
          type: "77",
          appmsgid: baseId,
          isMul: "1",
          replaceScene: "0",
          isSend: "0",
          isFreePublish: "0",
          token,
          lang: "zh_CN",
          f: "json",
        },
      });
      if (res.kind !== "json") {
        throw new ApiError(
          "SERVER_ERROR",
          `无法读取多图文草稿 (${baseId}) 的完整结构`,
          502,
        );
      }
      const infoItem = res.data?.app_msg_info?.item?.[0] ?? null;
      const multiItems = Array.isArray(infoItem?.multi_item)
        ? infoItem.multi_item
        : infoItem
          ? [infoItem]
          : [];
      const articleCount = multiItems.length;
      const articles = multiItems.map((slot, idx) =>
        normalizeWebDraftSlot(baseId, infoItem, slot, idx, articleCount),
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
     * Save a 1-8 article draft bundle in `mp.weixin.qq.com` via `operate_appmsg`.
     * @param {string} existingId
     * @param {any[]} payloads
     */
    async saveDraftBundle(existingId, payloads) {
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
          `微信多图文草稿最多支持 ${WECHAT_LIMITS.maxArticlesPerBundle} 篇文章`,
          400,
        );
      }
      const cleanId =
        existingId && !String(existingId).startsWith("pub:")
          ? parseWechatCompositePostId(existingId).baseId
          : "";
      const isUpdate = Boolean(cleanId);
      const isMulti = payloads.length > 1;
      const resolvedArticles = [];
      for (const p of payloads) {
        resolvedArticles.push(
          await resolveArticleInput(p, { isMultiArticle: isMulti }),
        );
      }

      const form = new URLSearchParams({
        token,
        lang: "zh_CN",
        f: "json",
        ajax: "1",
        random: String(Math.random()),
        AppMsgId: isUpdate ? cleanId : "",
        count: String(resolvedArticles.length),
        data_seq: "0",
        operate_from: "Chrome",
        isnew: isUpdate ? "0" : "1",
        autosave_log: "true",
        articlenum: String(resolvedArticles.length),
        pre_timesend_set: "0",
        save_type: "1",
        isneedsave: "0",
      });

      for (let i = 0; i < resolvedArticles.length; i += 1) {
        const art = resolvedArticles[i];
        form.set(`title${i}`, art.title);
        form.set(`author${i}`, art.author);
        form.set(`writerid${i}`, "0");
        form.set(`fileid${i}`, String(art.thumbMediaId ?? ""));
        form.set(`digest${i}`, art.digest);
        form.set(`auto_gen_digest${i}`, art.digest ? "0" : "1");
        form.set(`content${i}`, art.content);
        form.set(`sourceurl${i}`, art.contentSourceUrl);
        form.set(`cdn_url${i}`, String(art.thumbUrl ?? ""));
        form.set(`cdn_235_1_url${i}`, String(art.thumbUrl ?? ""));
        form.set(`cdn_1_1_url${i}`, String(art.thumbUrl ?? ""));
        form.set(`need_open_comment${i}`, String(art.needOpenComment ? 1 : 0));
        form.set(
          `only_fans_can_comment${i}`,
          String(art.onlyFansCanComment ? 1 : 0),
        );
        form.set(`only_fans_days_can_comment${i}`, "0");
        form.set(`reply_flag${i}`, "2");
        form.set(`not_pay_can_comment${i}`, "0");
        form.set(`is_auto_type_setting${i}`, "3");
      }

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

      const savedId = String(res.data?.appMsgId || cleanId || "");
      if (!savedId) {
        throw new ApiError(
          "SERVER_ERROR",
          "微信公众平台保存草稿后未返回 appMsgId",
          502,
        );
      }

      const now = new Date().toISOString();
      const articleCount = resolvedArticles.length;
      const articles = resolvedArticles.map((art, idx) => ({
        id: formatWechatDraftPostId(savedId, idx, articleCount),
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
          remoteKind: "draft",
          remoteMediaId: savedId,
          articleIndex: idx,
          articleCount,
        },
      }));
      return {
        ok: true,
        mediaId: savedId,
        articleCount,
        articles,
        updatedAt: now,
      };
    },
    /**
     * @param {any[]} payloads
     */
    async createDraftBundle(payloads) {
      return api.saveDraftBundle("", payloads);
    },
    /**
     * @param {string} oldMediaId
     * @param {any[]} payloads
     */
    async replaceDraftBundle(oldMediaId, payloads) {
      return api.saveDraftBundle(oldMediaId, payloads);
    },
    /**
     * @param {string} id
     * @param {any} payload
     */
    async updatePost(id, payload) {
      const rawId = String(id ?? "").trim();
      const isNonDraft =
        rawId.startsWith("pub:") ||
        rawId.startsWith("pub-pending:") ||
        rawId.startsWith("mass:");
      if (!rawId || isNonDraft) {
        const created = await api.saveDraftBundle("", [payload]);
        return created.articles[0];
      }

      const parsed = parseWechatCompositePostId(rawId);
      if (parsed.isComposite) {
        const bundle = await api.getDraftBundle(parsed.baseId);
        if (!bundle.articles.length || parsed.articleIndex >= bundle.articles.length) {
          throw new ApiError(
            "VALIDATION_ERROR",
            "无法读取多图文草稿的其它文章，已阻止单篇覆盖；请在多图文编排器中更新",
            409,
          );
        }
        const mergedPayloads = bundle.articles.map((existingSlot, idx) => {
          if (idx === parsed.articleIndex) {
            return payload;
          }
          const m = existingSlot.wechatMeta ?? {};
          return {
            body: existingSlot.body ?? "",
            wechatArticle: {
              title: existingSlot.title,
              author: String(m.author ?? ""),
              digest: "",
              content: String(existingSlot.wechatHtml ?? ""),
              contentSourceUrl: String(m.contentSourceUrl ?? ""),
              thumbMediaId: String(m.thumbMediaId ?? ""),
              thumbUrl: String(m.coverImage ?? ""),
              needOpenComment: m.needOpenComment ? 1 : 0,
              onlyFansCanComment: m.onlyFansCanComment ? 1 : 0,
            },
          };
        });
        const saved = await api.saveDraftBundle(parsed.baseId, mergedPayloads);
        return saved.articles[parsed.articleIndex] ?? saved.articles[0];
      }

      const saved = await api.saveDraftBundle(parsed.baseId, [payload]);
      return saved.articles[0];
    },
    /**
     * @param {string} id
     */
    async archivePost(id) {
      const target = String(id ?? "").trim();
      if (
        target.startsWith("pub:") ||
        target.startsWith("pub-pending:") ||
        target.startsWith("mass:")
      ) {
        return {
          ok: true,
          id: target,
          status: "archived",
          skippedRemoteDelete: true,
          updatedAt: new Date().toISOString(),
        };
      }
      const parsed = parseWechatCompositePostId(target);
      if (parsed.isComposite) {
        throw new ApiError(
          "VALIDATION_ERROR",
          "该文章属于微信多图文草稿，为避免误删整组草稿，请在多图文编排器中移除或替换",
          400,
          { multiArticleDraft: true, mediaId: parsed.baseId },
        );
      }
      const form = new URLSearchParams({
        AppMsgId: parsed.baseId,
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
