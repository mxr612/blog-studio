import { normalizeBodyForCompare } from "@mxr612/blog-cli/draft-compare";
import {
  computePostSyncHash,
  isLivePostStatus,
  normalizeCitationStyle,
} from "@mxr612/blog-cli/frontmatter";

export function applyAssetMapToBody(body, uploadedAssetMap) {
  if (!body || !uploadedAssetMap || typeof uploadedAssetMap !== "object") {
    return body ?? "";
  }
  const replacements = new Map();
  for (const [rawKey, remoteUrl] of Object.entries(uploadedAssetMap)) {
    if (!rawKey || !remoteUrl) continue;
    replacements.set(rawKey, remoteUrl);
    if (rawKey.startsWith("./")) {
      const bareKey = rawKey.slice(2);
      if (bareKey && !replacements.has(bareKey)) {
        replacements.set(bareKey, remoteUrl);
      }
    }
  }
  if (replacements.size === 0) return body;
  const keys = [...replacements.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(
    keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"),
    "g",
  );
  return String(body).replace(
    pattern,
    (match) => replacements.get(match) ?? match,
  );
}

export function postsContentDiffers(local, remote) {
  return (
    String(local.title ?? "").trim() !== String(remote.title ?? "").trim() ||
    String(local.summary ?? "").trim() !== String(remote.summary ?? "").trim() ||
    (local.status ?? "draft") !== (remote.status ?? "draft") ||
    Boolean(local.excludeFromRss) !== Boolean(remote.excludeFromRss) ||
    normalizeBodyForCompare(local.body) !==
      normalizeBodyForCompare(remote.body) ||
    normalizeBodyForCompare(local.bibliography ?? "") !==
      normalizeBodyForCompare(remote.bibliography ?? "") ||
    normalizeCitationStyle(local.citationStyle) !==
      normalizeCitationStyle(remote.citationStyle) ||
    JSON.stringify(local.tags ?? []) !== JSON.stringify(remote.tags ?? [])
  );
}

/**
 * Return true when a local post mirror records a `syncedHash` baseline and
 * every editable content field still matches that baseline hash (meaning the
 * user has not modified the local file since the last sync/pull/push).
 */
export function isLocalFileUntouchedSinceSync(localFile) {
  if (!localFile || typeof localFile.syncedHash !== "string") return false;
  const recorded = localFile.syncedHash.trim();
  if (!recorded) return false;
  return computePostSyncHash(localFile) === recorded;
}

/**
 * Compare a local Markdown file against a remote site's working post snapshot.
 * For multi-site linked documents (`ignoreStatus: true`), post visibility status
 * is owned per site rather than by the shared local file.
 */
export function computeLocalSyncStateAgainstWorking(
  localFile,
  working,
  generationAtScan,
  options = {},
) {
  if (!localFile) return { syncState: "remote-only", needsWriteWorking: false };
  const compareLocal = options.uploadedAssetMap
    ? {
        ...localFile,
        body: applyAssetMapToBody(localFile.body, options.uploadedAssetMap),
      }
    : localFile;
  const sameTimestamp =
    !localFile.updatedAt ||
    !working.updatedAt ||
    localFile.updatedAt === working.updatedAt ||
    (Boolean(options.cachedBindingUpdatedAt) &&
      options.cachedBindingUpdatedAt === working.updatedAt);

  const statusMatches =
    Boolean(options.ignoreStatus) ||
    (compareLocal.status ?? "draft") === (working.status ?? "draft");
  const nonSummaryMatches = !postsContentDiffers(
    {
      ...compareLocal,
      ...(options.ignoreStatus
        ? {
            status: working.status,
            excludeFromRss: Boolean(working.excludeFromRss),
          }
        : {}),
      summary: working.summary ?? "",
    },
    working,
  );
  const summaryMatches =
    String(compareLocal.summary ?? "").trim() ===
    String(working.summary ?? "").trim();

  if (nonSummaryMatches && summaryMatches && statusMatches) {
    return {
      syncState: "synced",
      needsWriteWorking: Boolean(localFile.hasLegacyEmbeddedCitationFrontmatter),
      generation: generationAtScan,
    };
  }

  // 3-way fast-forward: if the local file still matches its recorded syncedHash
  // baseline, any remote update (body, title, tags, status, summary) can safely
  // fast-forward the local mirror without clobbering local edits.
  if (isLocalFileUntouchedSinceSync(localFile)) {
    return {
      syncState: "synced",
      needsWriteWorking: true,
      generation: generationAtScan,
    };
  }

  const workingMs = working.updatedAt ? Date.parse(working.updatedAt) : 0;
  const localUpdatedMs = localFile.updatedAt
    ? Date.parse(localFile.updatedAt)
    : 0;
  const localTimestampDiffers =
    Boolean(localFile.updatedAt && working.updatedAt) &&
    localFile.updatedAt !== working.updatedAt;

  if (nonSummaryMatches && !summaryMatches) {
    const serverStrictlyNewer =
      !Number.isNaN(workingMs) &&
      workingMs > (localFile.mtimeMs || 0) &&
      (!sameTimestamp ||
        (Boolean(options.mirroredAiSummary) && localTimestampDiffers));
    if (serverStrictlyNewer) {
      return {
        syncState: "synced",
        needsWriteWorking: true,
        generation: generationAtScan,
      };
    }
  }

  // Legacy single-site fallback before syncedHash existed: when disk file has
  // no syncedHash and the server snapshot is strictly newer than both mtimeMs
  // and frontmatter updatedAt, fast-forward and stamp syncedHash.
  const hasRecordedHash =
    typeof localFile.syncedHash === "string" &&
    localFile.syncedHash.trim().length > 0;
  if (
    !hasRecordedHash &&
    !options.ignoreStatus &&
    Boolean(working.updatedAt) &&
    working.updatedAt !== localFile.updatedAt &&
    !Number.isNaN(workingMs) &&
    workingMs > (localFile.mtimeMs || 0) &&
    (Number.isNaN(localUpdatedMs) || workingMs > localUpdatedMs)
  ) {
    return {
      syncState: "synced",
      needsWriteWorking: true,
      generation: generationAtScan,
    };
  }

  return { syncState: "modified", needsWriteWorking: false };
}

/**
 * Return true when a linked record can safely 3-way fast-forward its local
 * Markdown mirror from a remote blog site. One-way WeChat distribution sites
 * do not block fast-forwarding when at most one blog binding exists.
 */
export function canFastForwardLocalForBindings(bindingSiteUrls, isWechatFn) {
  const nonWechatCount = (bindingSiteUrls ?? []).filter(
    (url) => !isWechatFn(url),
  ).length;
  return nonWechatCount <= 1;
}

/**
 * Order `[siteUrl, binding]` entries so blog sites reconcile (and potentially
 * fast-forward `localFile`) before WeChat sites hash `localFile`.
 */
export function orderRecordBindingsBlogFirst(entries, isWechatFn) {
  const blogEntries = [];
  const wechatEntries = [];
  for (const entry of entries ?? []) {
    if (isWechatFn(entry[0])) {
      wechatEntries.push(entry);
    } else {
      blogEntries.push(entry);
    }
  }
  return [...blogEntries, ...wechatEntries];
}

/**
 * Return true when a remote post record is a lightweight summary without `body`.
 */
export function isMetadataOnlyRemotePost(post) {
  return Boolean(post && (post.metadataOnly === true || post.body === undefined));
}

/**
 * Return the effective updatedAt timestamp for a remote post (preferring the
 * staged draft timestamp when live with a staged draft).
 */
export function remoteEffectiveUpdatedAt(remote) {
  if (!remote || typeof remote !== "object") return "";
  const live = isLivePostStatus(remote.status ?? "draft");
  const hasDraft = Boolean(
    live && (remote.draft || remote.hasDraft === true),
  );
  if (hasDraft) {
    if (typeof remote.draft?.updatedAt === "string" && remote.draft.updatedAt) {
      return remote.draft.updatedAt;
    }
    if (typeof remote.draftUpdatedAt === "string" && remote.draftUpdatedAt) {
      return remote.draftUpdatedAt;
    }
  }
  return typeof remote.updatedAt === "string" ? remote.updatedAt : "";
}

/**
 * Return true when a fetched remote snapshot is strictly older than either a
 * recorded local mutation for that post or the cached binding metadata.
 */
export function isRemoteSnapshotStale({
  remote,
  cachedBinding,
  fetchedAtMs,
  lastMutationMs,
}) {
  const fetchMs = Number.isFinite(fetchedAtMs) ? Number(fetchedAtMs) : 0;
  const mutMs = Number.isFinite(lastMutationMs) ? Number(lastMutationMs) : 0;
  if (mutMs > 0 && mutMs > fetchMs) {
    return true;
  }
  const syncedMs = cachedBinding?.lastSyncedAt
    ? Date.parse(cachedBinding.lastSyncedAt)
    : 0;
  if (!Number.isNaN(syncedMs) && syncedMs > 0 && syncedMs > fetchMs) {
    return true;
  }
  const cachedUpdatedMs = cachedBinding?.updatedAt
    ? Date.parse(cachedBinding.updatedAt)
    : 0;
  const remoteEff = remoteEffectiveUpdatedAt(remote);
  const remoteUpdatedMs = remoteEff ? Date.parse(remoteEff) : 0;
  if (
    !Number.isNaN(cachedUpdatedMs) &&
    cachedUpdatedMs > 0 &&
    !Number.isNaN(remoteUpdatedMs) &&
    remoteUpdatedMs > 0 &&
    cachedUpdatedMs > remoteUpdatedMs
  ) {
    return true;
  }
  return false;
}

/**
 * Compare a local Markdown file against a lightweight remote summary object
 * (without `body`) to decide whether single-post hydration via `getPost` is needed.
 */
export function compareLocalAgainstMetadataSummary(
  localFile,
  remoteSummary,
  options = {},
) {
  if (!localFile) return { syncState: "remote-only", needsHydrate: true };
  const statusMatches =
    Boolean(options.ignoreStatus) ||
    (localFile.status ?? "draft") === (remoteSummary.status ?? "draft");
  const excludeMatches =
    Boolean(options.ignoreStatus) ||
    Boolean(localFile.excludeFromRss) === Boolean(remoteSummary.excludeFromRss);
  const titleMatches =
    String(localFile.title ?? "").trim() ===
    String(remoteSummary.title ?? "").trim();
  const summaryMatches =
    String(localFile.summary ?? "").trim() ===
    String(remoteSummary.summary ?? "").trim();
  const tagsMatch =
    JSON.stringify(localFile.tags ?? []) ===
    JSON.stringify(remoteSummary.tags ?? []);
  const localPubMs = localFile.publishedAt
    ? Date.parse(localFile.publishedAt)
    : null;
  const remotePubMs = remoteSummary.publishedAt
    ? Date.parse(remoteSummary.publishedAt)
    : null;
  const pubMatches =
    Boolean(options.ignoreStatus) ||
    (localPubMs === null && remotePubMs === null) ||
    (localPubMs !== null &&
      remotePubMs !== null &&
      !Number.isNaN(localPubMs) &&
      !Number.isNaN(remotePubMs) &&
      localPubMs === remotePubMs);
  const remoteLive = isLivePostStatus(remoteSummary.status ?? "draft");
  const remoteHasDraft = Boolean(
    remoteLive && (remoteSummary.draft || remoteSummary.hasDraft === true),
  );
  const metadataMatches =
    statusMatches &&
    excludeMatches &&
    titleMatches &&
    summaryMatches &&
    tagsMatch &&
    pubMatches &&
    !remoteHasDraft;

  const remoteUpdatedAt = remoteEffectiveUpdatedAt(remoteSummary);
  const remoteMs = remoteUpdatedAt ? Date.parse(remoteUpdatedAt) : 0;
  const localUpdatedMs = localFile.updatedAt
    ? Date.parse(localFile.updatedAt)
    : 0;
  const sameTimestamp =
    !remoteUpdatedAt ||
    localFile.updatedAt === remoteUpdatedAt ||
    (Boolean(options.cachedBindingUpdatedAt) &&
      options.cachedBindingUpdatedAt === remoteUpdatedAt);

  if (isLocalFileUntouchedSinceSync(localFile)) {
    if (metadataMatches && sameTimestamp) {
      return { syncState: "synced", needsHydrate: false };
    }
    return { syncState: "synced", needsHydrate: true };
  }

  const hasRecordedHash =
    typeof localFile.syncedHash === "string" &&
    localFile.syncedHash.trim().length > 0;
  if (!hasRecordedHash) {
    if (
      metadataMatches &&
      sameTimestamp &&
      (localFile.mtimeMs || 0) <= (Number.isNaN(remoteMs) ? 0 : remoteMs) + 2000
    ) {
      return { syncState: "synced", needsHydrate: false };
    }
    if (
      !options.ignoreStatus &&
      remoteUpdatedAt &&
      remoteUpdatedAt !== localFile.updatedAt &&
      !Number.isNaN(remoteMs) &&
      remoteMs > (localFile.mtimeMs || 0) &&
      (Number.isNaN(localUpdatedMs) || remoteMs > localUpdatedMs)
    ) {
      return { syncState: "synced", needsHydrate: true };
    }
  }

  return { syncState: "modified", needsHydrate: false };
}

/**
 * Decide whether aggregated item fields should read from the local Markdown
 * mirror instead of the primary remote blog snapshot. A modified one-way
 * WeChat binding must not cause a synced blog post to fall back to stale disk.
 */
export function shouldPreferLocalContent({
  localFile,
  siteBindings,
  isWechatFn,
}) {
  if (!localFile) return false;
  if (!Array.isArray(siteBindings) || siteBindings.length === 0) return true;
  if (siteBindings.every((b) => isWechatFn(b.siteUrl))) return true;
  return siteBindings.some(
    (b) => !isWechatFn(b.siteUrl) && b.syncState === "modified",
  );
}
