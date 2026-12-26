import {
  isPublishedWechatPostId as sharedIsPublishedWechatPostId,
  isWechatSiteUrl,
  normalizeBaseUrl,
} from "@mxr612/blog-cli/config";
import {
  truncateWechatText,
  WECHAT_LIMITS,
} from "@mxr612/blog-cli/wechat-shared";
import {
  createSharedDraftSlug,
  createSharedPublishedSlug,
  isDraftSlug,
} from "./post-links.mjs";

/**
 * Pick the first valid non-WeChat blog site URL from candidate values.
 * @param {...unknown} candidates
 * @returns {string | null}
 */
export function pickOriginBlogSiteUrl(...candidates) {
  for (const candidate of candidates) {
    if (typeof candidate !== "string" || !candidate.trim()) continue;
    let normalized;
    try {
      normalized = normalizeBaseUrl(candidate);
    } catch {
      continue;
    }
    if (!isWechatSiteUrl(normalized)) {
      return normalized;
    }
  }
  return null;
}

/**
 * Determine whether an error represents an expired or missing credential.
 * Excludes permission-denied (e.g. WeChat 48001) and IP whitelist rejections
 * (e.g. WeChat 40164), which share HTTP 403 without invalidating saved credentials.
 * @param {unknown} error
 * @returns {boolean}
 */
export function isAuthFailure(error) {
  if (!error || typeof error !== "object") return false;
  const record =
    /** @type {{ code?: unknown, status?: unknown, details?: { permissionDenied?: unknown, ipWhitelistError?: unknown } }} */ (
      error
    );
  if (
    record.details?.permissionDenied === true ||
    record.details?.ipWhitelistError === true
  ) {
    return false;
  }
  return (
    record.code === "UNAUTHORIZED" ||
    record.code === "AUTH_REQUIRED" ||
    record.status === 401 ||
    record.status === 403
  );
}

/**
 * Determine whether a remote API error indicates a duplicate post slug conflict.
 * @param {unknown} error
 * @returns {boolean}
 */
export function isSlugConflictError(error) {
  if (!error || typeof error !== "object") return false;
  const record =
    /** @type {{ code?: unknown, status?: unknown, message?: unknown }} */ (
      error
    );
  const message =
    typeof record.message === "string"
      ? record.message
      : error instanceof Error
        ? error.message
        : String(error);
  if (
    (record.status === 409 || record.code === "CONFLICT") &&
    /slug/i.test(message)
  ) {
    return true;
  }
  return /UNIQUE constraint failed:.*slug/i.test(message);
}

/**
 * Create a remote blog post, retrying once with a freshly generated unique slug
 * when the requested slug collides with an existing post on that site.
 * @template T
 * @param {{ createPost: (payload: Record<string, any>) => Promise<T> }} client
 * @param {Record<string, any>} payload
 * @param {{ forLivePublish?: boolean, title?: string }} [options]
 * @returns {Promise<T>}
 */
export async function createPostWithSlugFallback(
  client,
  payload,
  { forLivePublish = false, title = "post" } = {},
) {
  try {
    return await client.createPost(payload);
  } catch (error) {
    if (!payload?.slug || !isSlugConflictError(error)) {
      throw error;
    }
    const fallbackSlug = forLivePublish
      ? createSharedPublishedSlug(title || "post")
      : createSharedDraftSlug();
    return client.createPost({
      ...payload,
      slug: fallbackSlug,
    });
  }
}

/**
 * Update a remote blog post with an optional requested slug, retrying once on a
 * slug collision: live publishes from `draft-*` get a fresh published slug, while
 * other updates omit the slug override to preserve `existing.slug`.
 * @template T
 * @param {{ updatePost: (postId: string, payload: Record<string, any>) => Promise<T> }} client
 * @param {string} postId
 * @param {{ slug?: string } | null | undefined} existing
 * @param {(slug: string | undefined) => Record<string, any>} buildPayloadForSlug
 * @param {{ requestedSlug?: string, forLivePublish?: boolean, title?: string }} [options]
 * @returns {Promise<{ post: T, slugFallbackUsed: boolean }>}
 */
export async function updatePostWithSlugFallback(
  client,
  postId,
  existing,
  buildPayloadForSlug,
  { requestedSlug, forLivePublish = false, title = "post" } = {},
) {
  const normalizedRequested =
    typeof requestedSlug === "string" && requestedSlug.trim()
      ? requestedSlug.trim()
      : undefined;
  try {
    const post = await client.updatePost(
      postId,
      buildPayloadForSlug(normalizedRequested),
    );
    return { post, slugFallbackUsed: false };
  } catch (error) {
    if (!normalizedRequested || !isSlugConflictError(error)) {
      throw error;
    }
    const retrySlug =
      forLivePublish && isDraftSlug(existing?.slug)
        ? createSharedPublishedSlug(title || "post")
        : undefined;
    const post = await client.updatePost(
      postId,
      buildPayloadForSlug(retrySlug),
    );
    return { post, slugFallbackUsed: true };
  }
}

/**
 * Filter `/uploads/...` image references found after local-asset rewriting so
 * only references that already existed in `originalBody` are copied from
 * `originSiteUrl` (never freshly uploaded target-site `/uploads/...` URLs).
 * @template {{ rawPath: string }} T
 * @param {string} originalBody
 * @param {string} rewrittenBody
 * @param {(markdownBody: string) => T[]} findRootRefsFn
 * @returns {T[]}
 */
export function selectCrossSiteRootUploadRefs(
  originalBody,
  rewrittenBody,
  findRootRefsFn,
) {
  const originalPaths = new Set(
    findRootRefsFn(originalBody).map((ref) => ref.rawPath),
  );
  if (originalPaths.size === 0) {
    return [];
  }
  return findRootRefsFn(rewrittenBody).filter((ref) =>
    originalPaths.has(ref.rawPath),
  );
}

/**
 * True when a WeChat binding ID represents a published, pending-publish, or
 * mass-sent item rather than a mutable draft `media_id`.
 * @param {unknown} postId
 * @returns {boolean}
 */
export function isPublishedWechatPostId(postId) {
  return sharedIsPublishedWechatPostId(postId);
}

/**
 * True when a cached WeChat binding represents a published (or pending publish /
 * mass-sent) article.
 * @param {Record<string, any> | null | undefined} binding
 * @returns {boolean}
 */
export function isPublishedWechatBinding(binding) {
  return Boolean(
    binding &&
      (isPublishedWechatPostId(binding.postId) ||
        binding.remoteKind === "published" ||
        binding.status === "published"),
  );
}

/**
 * True when a cached published WeChat binding should be retained even if the
 * remote `listPosts()` snapshot does not contain it (e.g. `pub-pending:`,
 * `mass:`, or `freepublish/batchget` temporarily rate-limited).
 * @param {Record<string, any> | null | undefined} binding
 * @param {unknown} remote
 * @returns {boolean}
 */
export function shouldKeepCachedWechatPublishedBinding(binding, remote) {
  return Boolean(!remote && isPublishedWechatBinding(binding));
}

/**
 * Collect deduplicated remote IDs owned by a WeChat binding (both the current
 * `postId` and the originating `sourceDraftId` when published/mass-sent).
 * @param {Record<string, any> | null | undefined} binding
 * @returns {string[]}
 */
export function collectWechatConsumedIds(binding) {
  const out = [];
  const seen = new Set();
  for (const raw of [binding?.postId, binding?.sourceDraftId]) {
    const id = typeof raw === "string" ? raw.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * Reconcile a placeholder published WeChat binding (`pub-pending:*` or
 * `pub:recovered-*`) against freshly fetched remote `pub:*` articles.
 * Matches by exact URL first, then by unique truncated title.
 * @param {Record<string, any> | null | undefined} cachedBinding
 * @param {Array<Record<string, any>> | null | undefined} remotePosts
 * @param {{ localTitle?: string, consumedKeys?: Set<string>, siteUrl?: string }} [options]
 * @returns {Record<string, any> | null}
 */
export function findMatchingPublishedWechatPost(
  cachedBinding,
  remotePosts,
  { localTitle = "", consumedKeys = new Set(), siteUrl = "" } = {},
) {
  const postId = String(cachedBinding?.postId ?? "").trim();
  if (
    !postId.startsWith("pub-pending:") &&
    !postId.startsWith("pub:recovered-") &&
    !postId.startsWith("mass:")
  ) {
    return null;
  }
  if (!Array.isArray(remotePosts) || remotePosts.length === 0) {
    return null;
  }
  const candidates = remotePosts.filter((p) => {
    const id = String(p?.id ?? "").trim();
    return id.startsWith("pub:") && !consumedKeys.has(`${siteUrl}\0${id}`);
  });
  if (candidates.length === 0) {
    return null;
  }
  const targetUrl = String(
    cachedBinding?.remoteUrl || cachedBinding?.publicPath || "",
  ).trim();
  if (targetUrl) {
    const byUrl = candidates.find(
      (p) => String(p?.publicPath ?? "").trim() === targetUrl,
    );
    if (byUrl) {
      return byUrl;
    }
  }
  const trimmedTitle = String(localTitle ?? "").trim();
  if (!trimmedTitle) {
    return null;
  }
  const targetTitle = truncateWechatText(
    trimmedTitle,
    WECHAT_LIMITS.titleMaxChars,
  );
  const byTitle = candidates.filter(
    (p) => String(p?.title ?? "").trim() === targetTitle,
  );
  return byTitle.length === 1 ? byTitle[0] : null;
}
