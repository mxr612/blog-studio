import { createHash } from "node:crypto";
import { nativeImage } from "electron";
import { siteDisplayName } from "@mxr612/blog-cli/config";
import { createWechatOpenApiClient } from "@mxr612/blog-cli/wechat-openapi";
import { createWechatWebClient } from "@mxr612/blog-cli/wechat-web";
import { prepareWechatArticleForUpload } from "@mxr612/blog-cli/wechat-shared";
import { normalizePostWechatMeta } from "./post-links.mjs";

/**
 * Compute a deterministic local content + WeChat-settings hash to track
 * whether local edits differ from the last pushed WeChat draft.
 * @param {{
 *   title?: string,
 *   summary?: string,
 *   body?: string,
 *   bibliography?: string | null,
 *   citationStyle?: string | null,
 *   wechatMeta?: Record<string, any> | null,
 * }} params
 * @returns {string}
 */
export function computeWechatLocalHash({
  title = "",
  summary = "",
  body = "",
  bibliography = "",
  citationStyle = "apa",
  wechatMeta = null,
}) {
  const normMeta = normalizePostWechatMeta(wechatMeta) ?? null;
  return createHash("sha256")
    .update(
      JSON.stringify([
        String(title ?? "").trim(),
        String(summary ?? "").trim(),
        String(body ?? "").replace(/\r\n?/g, "\n"),
        String(bibliography ?? "").replace(/\r\n?/g, "\n"),
        String(citationStyle ?? "apa"),
        normMeta,
      ]),
    )
    .digest("hex");
}

/**
 * Convert WebP image bytes to PNG using Electron's nativeImage decoder.
 * @param {Buffer} buf
 * @returns {Buffer}
 */
export function convertWebpBufferToPng(buf) {
  const img = nativeImage.createFromBuffer(buf);
  if (img.isEmpty()) {
    throw new Error("无法解析 WebP 图片内容");
  }
  return img.toPNG();
}

/**
 * Instantiate the appropriate WeChat client (`openapi` or `web`) for a resolved connection.
 * @param {import("@mxr612/blog-cli/config").ResolvedConnection} conn
 * @param {typeof globalThis.fetch} [fetchImpl]
 */
export function createStudioWechatClient(conn, fetchImpl = globalThis.fetch) {
  const wechat = conn?.wechat ?? {};
  if (wechat.authMode === "web") {
    return createWechatWebClient({
      baseUrl: conn.baseUrl,
      ...wechat,
      fetchImpl,
    });
  }
  return createWechatOpenApiClient({
    baseUrl: conn.baseUrl,
    ...wechat,
    fetchImpl,
  });
}

/**
 * Render (if needed), upload media assets & cover, and create/update a WeChat Draft Box item.
 * @param {{
 *   client: ReturnType<typeof createStudioWechatClient>,
 *   conn: import("@mxr612/blog-cli/config").ResolvedConnection,
 *   siteMeta?: { url: string, alias?: string | null },
 *   rawBody: string,
 *   preRenderedHtml?: string,
 *   preRenderedPlainText?: string,
 *   title: string,
 *   summary?: string,
 *   bibliography?: string | null,
 *   citationStyle?: string | null,
 *   wechatMeta?: Record<string, any> | null,
 *   publishMode?: "draft" | "freepublish" | "mass",
 *   sendIgnoreReprint?: boolean,
 *   baseDir: string,
 *   originSiteUrl?: string | null,
 *   linkRecord?: any,
 *   existingBinding?: any,
 *   resolvedBlogPublicUrl?: string | null,
 *   resolveLocalAssetPath?: (assetUrl: string) => string | null,
 *   fetchImpl?: typeof globalThis.fetch,
 * }} params
 */
export async function pushArticleToWechatSite({
  client,
  conn,
  siteMeta,
  rawBody,
  preRenderedHtml = "",
  preRenderedPlainText = "",
  title,
  summary = "",
  bibliography = "",
  citationStyle = "apa",
  wechatMeta = null,
  publishMode = "draft",
  sendIgnoreReprint = false,
  baseDir,
  originSiteUrl = null,
  linkRecord = null,
  existingBinding = null,
  resolvedBlogPublicUrl = null,
  resolveLocalAssetPath,
  fetchImpl = globalThis.fetch,
}) {
  const normalizedMeta = normalizePostWechatMeta(wechatMeta) ?? {};
  const explicitSource = String(normalizedMeta.contentSourceUrl ?? "").trim();
  const effectiveSourceUrl =
    explicitSource === "auto" || (!explicitSource && resolvedBlogPublicUrl)
      ? String(resolvedBlogPublicUrl ?? "")
      : explicitSource;

  const effectiveMeta = {
    ...normalizedMeta,
    ...(effectiveSourceUrl ? { contentSourceUrl: effectiveSourceUrl } : {}),
  };

  const prepared = await prepareWechatArticleForUpload({
    markdown: rawBody,
    preRenderedHtml,
    preRenderedPlainText,
    title,
    summary,
    wechatMeta: effectiveMeta,
    siteDefaults: conn?.wechat ?? null,
    baseDir,
    originSiteUrl,
    client,
    uploadedAssetMap: linkRecord?.uploadedAssets?.[conn.baseUrl] ?? null,
    existingBinding,
    resolveLocalAssetPath,
    convertWebpToPng: convertWebpBufferToPng,
    fetchImpl,
    footnoteLinks:
      typeof wechatMeta?.footnoteLinks === "boolean"
        ? wechatMeta.footnoteLinks
        : true,
  });

  const existingId = String(existingBinding?.postId ?? "").trim();
  const isNonDraftId =
    existingId.startsWith("pub:") ||
    existingId.startsWith("pub-pending:") ||
    existingId.startsWith("mass:");
  const saved =
    existingId && !isNonDraftId
      ? await client.updatePost(existingId, {
          title,
          summary,
          body: rawBody,
          wechatArticle: prepared.article,
        })
      : await client.createPost({
          title,
          summary,
          body: rawBody,
          wechatArticle: prepared.article,
        });

  const now = new Date().toISOString();
  const syncedLocalHash = computeWechatLocalHash({
    title,
    summary,
    body: rawBody,
    bibliography,
    citationStyle,
    wechatMeta: normalizedMeta,
  });
  let wechatPublish = /** @type {any} */ ({ mode: "draft" });
  let finalPost = saved;
  let finalStatus = /** @type {"draft" | "published"} */ ("draft");
  let finalPublishedAt = /** @type {string | null} */ (null);
  let finalPublicPath = "";
  let finalRemoteKind = /** @type {"draft" | "published"} */ ("draft");
  let finalRemoteUrl = "";
  let finalSourceDraftId = "";

  if (
    conn.wechat?.authMode === "openapi" &&
    (publishMode === "freepublish" || publishMode === "mass")
  ) {
    finalSourceDraftId = String(saved.id ?? "").trim();
    try {
      if (publishMode === "mass") {
        if (typeof client.massSendDraft !== "function") {
          throw new Error("当前连接不支持微信公众号群发接口");
        }
        const mass = await client.massSendDraft(String(saved.id), {
          isToAll: true,
          sendIgnoreReprint: Boolean(sendIgnoreReprint),
        });
        wechatPublish = {
          mode: "mass",
          msgId: mass.msgId,
          msgDataId: mass.msgDataId,
        };
        finalStatus = "published";
        finalPublishedAt = now;
        finalRemoteKind = "published";
        finalPost = {
          ...saved,
          id: `mass:${mass.msgId || saved.id}`,
          status: "published",
          publishedAt: now,
        };
      } else {
        if (typeof client.publishDraft !== "function") {
          throw new Error("当前连接不支持微信公众号发表接口");
        }
        const pub = await client.publishDraft(String(saved.id));
        wechatPublish = {
          mode: "freepublish",
          publishId: pub.publishId,
          publishState: pub.publishState,
          articleId: pub.articleId,
          articleUrl: pub.articleUrl,
          msgDataId: pub.msgDataId,
        };
        finalStatus = "published";
        finalPublishedAt = now;
        finalPublicPath = pub.articleUrl || "";
        finalRemoteKind = "published";
        finalRemoteUrl = pub.articleUrl || "";
        finalPost = {
          ...saved,
          id: pub.articleId
            ? `pub:${pub.articleId}`
            : `pub-pending:${pub.publishId || saved.id}`,
          status: "published",
          publishedAt: now,
          publicPath: finalPublicPath,
        };
      }
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const wrapped = new Error(
        `草稿已保存至草稿箱，但${publishMode === "mass" ? "群发" : "发表"}失败：${rawMsg}`,
      );
      if (err && typeof err === "object") {
        if ("code" in err) /** @type {any} */ (wrapped).code = err.code;
        if ("status" in err) /** @type {any} */ (wrapped).status = err.status;
        if ("details" in err) /** @type {any} */ (wrapped).details = err.details;
      }
      /** @type {any} */ (wrapped).savedDraft = {
        post: saved,
        bindingEntry: {
          postId: String(saved.id),
          slug: saved.slug ?? "",
          status: "draft",
          publishedAt: null,
          publicPath: "",
          updatedAt: saved.updatedAt || now,
          lastSyncedAt: now,
          syncedLocalHash,
          thumbMediaId: prepared.article.thumbMediaId,
          thumbUrl: prepared.article.thumbUrl,
          coverHash: prepared.coverHash,
          remoteKind: "draft",
        },
        uploadedAssets: prepared.uploadedAssets,
      };
      throw wrapped;
    }
  }

  const resolvedMeta = siteMeta ?? {
    url: conn.baseUrl,
    alias: conn.siteAlias ?? null,
  };
  const binding = {
    siteUrl: conn.baseUrl,
    siteAlias: resolvedMeta.alias ?? null,
    siteName: siteDisplayName(conn.baseUrl, resolvedMeta.alias),
    postId: String(finalPost.id),
    slug: finalPost.slug ?? "",
    status: finalStatus,
    publishedAt: finalPublishedAt,
    updatedAt: finalPost.updatedAt || now,
    publicPath: finalPublicPath,
    hasDraft: false,
    draftUpdatedAt: null,
    syncState: "synced",
    remoteKind: finalRemoteKind,
    ...(finalRemoteUrl ? { remoteUrl: finalRemoteUrl } : {}),
  };
  const bindingEntry = {
    postId: String(finalPost.id),
    slug: finalPost.slug ?? "",
    status: finalStatus,
    publishedAt: finalPublishedAt,
    publicPath: finalPublicPath,
    updatedAt: finalPost.updatedAt || now,
    lastSyncedAt: now,
    syncedLocalHash,
    thumbMediaId: prepared.article.thumbMediaId,
    thumbUrl: prepared.article.thumbUrl,
    coverHash: prepared.coverHash,
    remoteKind: finalRemoteKind,
    ...(finalRemoteUrl ? { remoteUrl: finalRemoteUrl } : {}),
    ...(finalSourceDraftId ? { sourceDraftId: finalSourceDraftId } : {}),
  };

  return {
    post: finalPost,
    binding,
    bindingEntry,
    wechatPublish,
    uploadedImageCount: prepared.uploadedImageCount,
    uploadedAssets: prepared.uploadedAssets,
    syncedLocalHash,
  };
}
