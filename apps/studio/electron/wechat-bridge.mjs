import { createHash, randomUUID } from "node:crypto";
import { nativeImage } from "electron";
import {
  formatWechatDraftPostId,
  formatWechatPublishedPostId,
  parseWechatCompositePostId,
  siteDisplayName,
  WECHAT_LIMITS,
} from "@mxr612/blog-cli/config";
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
 *   massTarget?: { isToAll?: boolean, tagId?: number | string, tagName?: string } | null,
 *   clientMsgId?: string,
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
  massTarget = null,
  clientMsgId = "",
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
  let finalMsgId = "";
  let finalMsgDataId = "";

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
          isToAll: massTarget?.isToAll !== false,
          tagId: massTarget?.isToAll === false ? massTarget?.tagId : undefined,
          sendIgnoreReprint: Boolean(sendIgnoreReprint),
          ...(clientMsgId ? { clientMsgId } : {}),
        });
        finalMsgId = String(mass.msgId ?? "");
        finalMsgDataId = String(mass.msgDataId ?? "");
        wechatPublish = {
          mode: "mass",
          msgId: mass.msgId,
          msgDataId: mass.msgDataId,
          ...(mass.clientMsgId ? { clientMsgId: mass.clientMsgId } : {}),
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
        finalMsgDataId = String(pub.msgDataId ?? "");
        wechatPublish = {
          mode: "freepublish",
          publishId: pub.publishId,
          publishState: pub.publishState,
          articleId: pub.articleId,
          articleUrl: pub.articleUrl,
          msgDataId: pub.msgDataId,
          ...(Array.isArray(pub.articles) ? { articles: pub.articles } : {}),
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
    ...(finalMsgId ? { msgId: finalMsgId } : {}),
    ...(finalMsgDataId ? { msgDataId: finalMsgDataId } : {}),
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
    ...(finalMsgId ? { msgId: finalMsgId } : {}),
    ...(finalMsgDataId ? { msgDataId: finalMsgDataId } : {}),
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

/**
 * Push a 1-8 article WeChat bundle to Draft Box and optionally trigger free-publish or mass send.
 * Uses in-place `draft/update` when OpenAPI slot count & order are unchanged, and safe
 * create-then-delete `replaceDraftBundle` when slots are added, removed, or reordered.
 * @param {{
 *   client: ReturnType<typeof createStudioWechatClient>,
 *   conn: import("@mxr612/blog-cli/config").ResolvedConnection,
 *   siteMeta?: { url: string, alias?: string | null },
 *   bundle?: Record<string, any> | null,
 *   items: Array<{
 *     docId?: string | null,
 *     localFilePath?: string | null,
 *     title: string,
 *     summary?: string,
 *     rawBody: string,
 *     preRenderedHtml?: string,
 *     preRenderedPlainText?: string,
 *     bibliography?: string | null,
 *     citationStyle?: string | null,
 *     wechatMeta?: Record<string, any> | null,
 *     baseDir: string,
 *     originSiteUrl?: string | null,
 *     linkRecord?: any,
 *     existingBinding?: any,
 *     resolvedBlogPublicUrl?: string | null,
 *   }>,
 *   publishMode?: "draft" | "freepublish" | "mass",
 *   massTarget?: { isToAll?: boolean, tagId?: number | string, tagName?: string } | null,
 *   sendIgnoreReprint?: boolean,
 *   clientMsgId?: string,
 *   resolveLocalAssetPath?: (assetUrl: string, localFilePath?: string | null) => string | null,
 *   fetchImpl?: typeof globalThis.fetch,
 * }} params
 */
export async function pushBundleToWechatSite({
  client,
  conn,
  siteMeta,
  bundle = null,
  items,
  publishMode = "draft",
  massTarget = { isToAll: true },
  sendIgnoreReprint = false,
  clientMsgId = "",
  resolveLocalAssetPath,
  fetchImpl = globalThis.fetch,
}) {
  if (!Array.isArray(items) || items.length < 1) {
    throw Object.assign(new Error("多图文草稿至少需要包含 1 篇文章"), {
      code: "VALIDATION_ERROR",
      status: 400,
    });
  }
  if (items.length > WECHAT_LIMITS.maxArticlesPerBundle) {
    throw Object.assign(
      new Error(`微信多图文最多支持 ${WECHAT_LIMITS.maxArticlesPerBundle} 篇文章`),
      { code: "VALIDATION_ERROR", status: 400 },
    );
  }

  const isMulti = items.length > 1;
  const now = new Date().toISOString();
  const bundleIsMutableDraft =
    !bundle?.status ||
    bundle.status === "draft" ||
    bundle.status === "freepublish-failed";
  const bundleId =
    bundleIsMutableDraft &&
    typeof bundle?.bundleId === "string" &&
    bundle.bundleId.trim()
      ? bundle.bundleId.trim()
      : `bundle_${randomUUID().replaceAll("-", "").slice(0, 16)}`;

  let totalUploadedImages = 0;
  const preparedSlots = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const normalizedMeta = normalizePostWechatMeta(item.wechatMeta) ?? {};
    const explicitSource = String(normalizedMeta.contentSourceUrl ?? "").trim();
    const effectiveSourceUrl =
      explicitSource === "auto" ||
      (!explicitSource && item.resolvedBlogPublicUrl)
        ? String(item.resolvedBlogPublicUrl ?? "")
        : explicitSource;
    const effectiveMeta = {
      ...normalizedMeta,
      ...(effectiveSourceUrl ? { contentSourceUrl: effectiveSourceUrl } : {}),
    };
    const prevSlot = Array.isArray(bundle?.items) ? bundle.items[i] : null;
    const existingBindingForSlot =
      item.existingBinding ??
      (prevSlot?.docId && item.docId && prevSlot.docId === item.docId
        ? prevSlot
        : null);

    const prepared = await prepareWechatArticleForUpload({
      markdown: item.rawBody,
      preRenderedHtml: String(item.preRenderedHtml ?? ""),
      preRenderedPlainText: String(item.preRenderedPlainText ?? ""),
      title: item.title,
      summary: item.summary ?? "",
      wechatMeta: effectiveMeta,
      siteDefaults: conn?.wechat ?? null,
      baseDir: item.baseDir,
      originSiteUrl: item.originSiteUrl ?? null,
      client,
      uploadedAssetMap: item.linkRecord?.uploadedAssets?.[conn.baseUrl] ?? null,
      existingBinding: existingBindingForSlot,
      resolveLocalAssetPath:
        typeof resolveLocalAssetPath === "function"
          ? (assetUrl) => resolveLocalAssetPath(assetUrl, item.localFilePath ?? null)
          : undefined,
      convertWebpToPng: convertWebpBufferToPng,
      fetchImpl,
      footnoteLinks:
        typeof item.wechatMeta?.footnoteLinks === "boolean"
          ? item.wechatMeta.footnoteLinks
          : true,
      isMultiArticle: isMulti,
    });
    totalUploadedImages += prepared.uploadedImageCount;
    const syncedLocalHash = computeWechatLocalHash({
      title: item.title,
      summary: item.summary ?? "",
      body: item.rawBody,
      bibliography: item.bibliography ?? "",
      citationStyle: item.citationStyle ?? "apa",
      wechatMeta: normalizedMeta,
    });
    preparedSlots.push({
      slotIndex: i,
      item,
      normalizedMeta,
      prepared,
      syncedLocalHash,
    });
  }

  const payloads = preparedSlots.map((s) => ({
    title: s.item.title,
    summary: s.item.summary ?? "",
    body: s.item.rawBody,
    wechatArticle: s.prepared.article,
    isMultiArticle: isMulti,
  }));

  const existingMediaId = bundle?.remoteMediaId
    ? parseWechatCompositePostId(bundle.remoteMediaId).baseId
    : "";
  const existingIsDraft = Boolean(existingMediaId) && bundleIsMutableDraft;
  const prevItems = Array.isArray(bundle?.items) ? bundle.items : [];
  const sameCountAndOrder =
    existingIsDraft &&
    prevItems.length === preparedSlots.length &&
    prevItems.every((p, idx) => {
      const slot = preparedSlots[idx];
      if (p?.docId || slot.item.docId) {
        return p?.docId === slot.item.docId;
      }
      return p?.remoteTitle === slot.prepared.article.title;
    });

  let mediaId = "";
  /** @type {any[]} */
  let draftArticles = [];
  let replacedMediaId = "";
  let oldDraftDeleted = false;
  let oldDraftDeleteError = "";

  if (conn.wechat?.authMode === "web") {
    if (typeof client.saveDraftBundle !== "function") {
      throw new Error("当前扫码登录连接不支持多图文草稿保存");
    }
    const saved = await client.saveDraftBundle(
      existingIsDraft ? existingMediaId : "",
      payloads,
    );
    mediaId = saved.mediaId;
    draftArticles = saved.articles ?? [];
  } else if (sameCountAndOrder && typeof client.updateDraftArticle === "function") {
    mediaId = existingMediaId;
    for (let i = 0; i < preparedSlots.length; i += 1) {
      const slot = preparedSlots[i];
      const prev = prevItems[i];
      if (
        prev?.syncedLocalHash &&
        prev.syncedLocalHash === slot.syncedLocalHash &&
        prev.thumbMediaId === slot.prepared.article.thumbMediaId
      ) {
        draftArticles.push({
          id: formatWechatDraftPostId(mediaId, i, preparedSlots.length),
          title: slot.prepared.article.title,
          updatedAt: now,
        });
        continue;
      }
      const upd = await client.updateDraftArticle(mediaId, i, payloads[i]);
      draftArticles.push(upd.article);
    }
  } else if (existingIsDraft && typeof client.replaceDraftBundle === "function") {
    const rep = await client.replaceDraftBundle(existingMediaId, payloads);
    mediaId = rep.mediaId;
    draftArticles = rep.articles ?? [];
    replacedMediaId = rep.replacedMediaId ?? "";
    oldDraftDeleted = Boolean(rep.oldDraftDeleted);
    oldDraftDeleteError = rep.oldDraftDeleteError ?? "";
  } else {
    if (typeof client.createDraftBundle !== "function") {
      throw new Error("当前连接不支持创建多图文草稿");
    }
    const created = await client.createDraftBundle(payloads);
    mediaId = created.mediaId;
    draftArticles = created.articles ?? [];
  }

  const resolvedMeta = siteMeta ?? {
    url: conn.baseUrl,
    alias: conn.siteAlias ?? null,
  };
  const articleCount = preparedSlots.length;
  const buildDraftSlotEntries = () =>
    preparedSlots.map((slot, i) => {
      const postId = formatWechatDraftPostId(mediaId, i, articleCount);
      const artTitle = slot.prepared.article.title;
      return {
        slotIndex: i,
        docId: slot.item.docId ?? null,
        localFilePath: slot.item.localFilePath ?? null,
        bundleSlot: {
          slotIndex: i,
          docId: slot.item.docId ?? null,
          ...(slot.item.localFilePath ? { localFilePath: slot.item.localFilePath } : {}),
          remoteTitle: artTitle,
          syncedLocalHash: slot.syncedLocalHash,
          thumbMediaId: slot.prepared.article.thumbMediaId,
          ...(slot.prepared.article.thumbUrl
            ? { thumbUrl: slot.prepared.article.thumbUrl }
            : {}),
          coverHash: slot.prepared.coverHash,
          ...(slot.prepared.article.picCrop235_1
            ? { coverCrop235_1: slot.prepared.article.picCrop235_1 }
            : {}),
          ...(slot.prepared.article.picCrop1_1
            ? { coverCrop1_1: slot.prepared.article.picCrop1_1 }
            : {}),
        },
        bindingEntry: {
          postId,
          slug: draftArticles[i]?.slug ?? "",
          status: /** @type {const} */ ("draft"),
          publishedAt: null,
          publicPath: "",
          updatedAt: now,
          lastSyncedAt: now,
          syncedLocalHash: slot.syncedLocalHash,
          thumbMediaId: slot.prepared.article.thumbMediaId,
          thumbUrl: slot.prepared.article.thumbUrl,
          coverHash: slot.prepared.coverHash,
          remoteKind: /** @type {const} */ ("draft"),
          bundleId,
          articleIndex: i,
          articleCount,
        },
        binding: {
          siteUrl: conn.baseUrl,
          siteAlias: resolvedMeta.alias ?? null,
          siteName: siteDisplayName(conn.baseUrl, resolvedMeta.alias),
          postId,
          slug: draftArticles[i]?.slug ?? "",
          status: /** @type {const} */ ("draft"),
          publishedAt: null,
          updatedAt: now,
          publicPath: "",
          hasDraft: false,
          draftUpdatedAt: null,
          syncState: /** @type {const} */ ("synced"),
          remoteKind: /** @type {const} */ ("draft"),
          bundleId,
          articleIndex: i,
          articleCount,
        },
        uploadedAssets: slot.prepared.uploadedAssets,
      };
    });

  let bundleStatus = /** @type {"draft" | "freepublish-pending" | "published" | "mass-sending"} */ ("draft");
  let publishId = "";
  let remoteArticleId = "";
  let msgId = "";
  let msgDataId = "";
  let usedClientMsgId = "";
  let wechatPublish = /** @type {any} */ ({
    mode: "draft",
    mediaId,
    articleCount,
    ...(replacedMediaId ? { replacedMediaId, oldDraftDeleted } : {}),
    ...(oldDraftDeleteError ? { oldDraftDeleteError } : {}),
  });
  let slotResults = buildDraftSlotEntries();

  if (
    conn.wechat?.authMode === "openapi" &&
    (publishMode === "freepublish" || publishMode === "mass")
  ) {
    try {
      if (publishMode === "mass") {
        if (typeof client.massSendDraft !== "function") {
          throw new Error("当前连接不支持微信公众号群发接口");
        }
        const mass = await client.massSendDraft(mediaId, {
          isToAll: massTarget?.isToAll !== false,
          tagId: massTarget?.isToAll === false ? massTarget?.tagId : undefined,
          sendIgnoreReprint: Boolean(sendIgnoreReprint),
          ...(clientMsgId ? { clientMsgId } : {}),
        });
        msgId = String(mass.msgId ?? "");
        msgDataId = String(mass.msgDataId ?? "");
        usedClientMsgId = String(mass.clientMsgId ?? "");
        bundleStatus = "mass-sending";
        wechatPublish = {
          mode: "mass",
          mediaId,
          articleCount,
          msgId,
          msgDataId,
          ...(usedClientMsgId ? { clientMsgId: usedClientMsgId } : {}),
        };
        slotResults = slotResults.map((entry, i) => {
          const postId =
            articleCount > 1
              ? `mass:${msgId || mediaId}#${i}`
              : `mass:${msgId || mediaId}`;
          return {
            ...entry,
            bindingEntry: {
              ...entry.bindingEntry,
              sourceDraftId: entry.bindingEntry.postId,
              postId,
              status: /** @type {const} */ ("published"),
              publishedAt: now,
              remoteKind: /** @type {const} */ ("published"),
              ...(msgId ? { msgId } : {}),
              ...(msgDataId ? { msgDataId } : {}),
            },
            binding: {
              ...entry.binding,
              postId,
              status: /** @type {const} */ ("published"),
              publishedAt: now,
              remoteKind: /** @type {const} */ ("published"),
              ...(msgId ? { msgId } : {}),
              ...(msgDataId ? { msgDataId } : {}),
            },
          };
        });
      } else {
        if (typeof client.publishDraft !== "function") {
          throw new Error("当前连接不支持微信公众号发表接口");
        }
        const pub = await client.publishDraft(mediaId);
        publishId = String(pub.publishId ?? "");
        remoteArticleId = String(pub.articleId ?? "");
        msgDataId = String(pub.msgDataId ?? "");
        const isPublished = pub.publishState === "published" && remoteArticleId;
        bundleStatus = isPublished ? "published" : "freepublish-pending";
        const publishedArticles = Array.isArray(pub.articles) ? pub.articles : [];
        wechatPublish = {
          mode: "freepublish",
          mediaId,
          articleCount,
          publishId,
          publishState: pub.publishState,
          articleId: remoteArticleId,
          articleUrl: pub.articleUrl,
          msgDataId,
          articles: publishedArticles,
        };
        slotResults = slotResults.map((entry, i) => {
          const matchedArt = publishedArticles.find((a) => a.index === i);
          const url = matchedArt?.articleUrl || (i === 0 ? pub.articleUrl || "" : "");
          const postId = isPublished
            ? formatWechatPublishedPostId(remoteArticleId, i, articleCount)
            : articleCount > 1
              ? `pub-pending:${publishId || mediaId}#${i}`
              : `pub-pending:${publishId || mediaId}`;
          return {
            ...entry,
            bundleSlot: {
              ...entry.bundleSlot,
              ...(url ? { articleUrl: url } : {}),
            },
            bindingEntry: {
              ...entry.bindingEntry,
              sourceDraftId: entry.bindingEntry.postId,
              postId,
              status: /** @type {const} */ ("published"),
              publishedAt: now,
              publicPath: url,
              remoteKind: /** @type {const} */ ("published"),
              ...(url ? { remoteUrl: url } : {}),
              ...(msgDataId ? { msgDataId } : {}),
            },
            binding: {
              ...entry.binding,
              postId,
              status: /** @type {const} */ ("published"),
              publishedAt: now,
              publicPath: url,
              remoteKind: /** @type {const} */ ("published"),
              ...(url ? { remoteUrl: url } : {}),
              ...(msgDataId ? { msgDataId } : {}),
            },
          };
        });
      }
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const wrapped = new Error(
        `多图文草稿已保存至草稿箱，但${publishMode === "mass" ? "群发" : "发表"}失败：${rawMsg}`,
      );
      if (err && typeof err === "object") {
        if ("code" in err) /** @type {any} */ (wrapped).code = err.code;
        if ("status" in err) /** @type {any} */ (wrapped).status = err.status;
        if ("details" in err) /** @type {any} */ (wrapped).details = err.details;
      }
      /** @type {any} */ (wrapped).savedBundle = {
        bundleRecord: {
          bundleId,
          siteUrl: conn.baseUrl,
          ...(bundle?.label ? { label: bundle.label } : {}),
          status: "draft",
          remoteMediaId: mediaId,
          items: slotResults.map((s) => s.bundleSlot),
          createdAt: bundle?.createdAt || now,
          updatedAt: now,
        },
        slotResults,
        totalUploadedImages,
      };
      throw wrapped;
    }
  }

  const normalizedMassTarget =
    publishMode === "mass"
      ? {
          isToAll: massTarget?.isToAll !== false,
          ...(massTarget?.isToAll === false && massTarget?.tagId != null
            ? { tagId: Number(massTarget.tagId) }
            : {}),
          ...(massTarget?.isToAll === false && massTarget?.tagName
            ? { tagName: String(massTarget.tagName) }
            : {}),
        }
      : bundle?.massTarget;

  const bundleRecord = {
    bundleId,
    siteUrl: conn.baseUrl,
    ...(bundle?.label ? { label: bundle.label } : {}),
    status: bundleStatus,
    ...(mediaId ? { remoteMediaId: mediaId } : {}),
    ...(remoteArticleId ? { remoteArticleId } : {}),
    ...(publishId ? { publishId } : {}),
    ...(msgId ? { msgId } : {}),
    ...(msgDataId ? { msgDataId } : {}),
    ...(usedClientMsgId ? { clientMsgId: usedClientMsgId } : {}),
    ...(normalizedMassTarget ? { massTarget: normalizedMassTarget } : {}),
    items: slotResults.map((s) => s.bundleSlot),
    createdAt: bundle?.createdAt || now,
    updatedAt: now,
  };

  return {
    bundleRecord,
    slotResults,
    wechatPublish,
    totalUploadedImages,
  };
}
