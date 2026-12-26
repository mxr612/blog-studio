import { isWechatSiteUrl } from "@mxr612/blog-cli/site-utils";
import { t } from "../i18n";
import type { PostStatus, SyncState } from "../types/studio";

function isLivePostStatus(status: PostStatus | string): boolean {
  return status === "published" || status === "hidden";
}

/**
 * Determine whether an image target is a relative local path rather than a remote or root-relative URL.
 */
export function isLocalRelativeTarget(dest: string): boolean {
  const trimmed = dest.trim();
  if (!trimmed) return false;
  if (
    /^(?:https?:|data:|blob:|file:|studio-asset:|\/\/)/i.test(trimmed) ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("#")
  ) {
    return false;
  }
  return true;
}

/**
 * Determine whether an image target points to a Studio-managed `.assets/` staged image.
 */
export function isStagedAssetTarget(dest: string): boolean {
  if (!isLocalRelativeTarget(dest)) return false;
  return dest.trim().replace(/^(?:\.\/)+/, "").startsWith(".assets/");
}

/**
 * Scan Markdown outside fenced and inline code spans for local relative image references.
 */
export function hasLocalImagesInMarkdown(
  markdown?: string | null,
  options?: { stagedOnly?: boolean },
): boolean {
  if (!markdown || !markdown.includes("![")) return false;
  const checkTarget = options?.stagedOnly
    ? isStagedAssetTarget
    : isLocalRelativeTarget;
  let fence: { char: string; count: number } | null = null;
  for (const line of markdown.replace(/\r\n/g, "\n").split("\n")) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch?.[1]) {
      const marker = fenceMatch[1];
      const char = marker[0] ?? "`";
      const count = marker.length;
      const tail = (fenceMatch[2] ?? "").trim();
      if (!fence) {
        if (!(char === "`" && tail.includes("`"))) {
          fence = { char, count };
        }
        continue;
      }
      if (fence.char === char && count >= fence.count && tail === "") {
        fence = null;
      }
      continue;
    }
    if (fence) continue;
    const outsideInlineCode = line.replace(/`+[^`]*`+/g, "");
    const imgRe = /!\[(?:\\.|[^\]])*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))/g;
    let match: RegExpExecArray | null;
    while ((match = imgRe.exec(outsideInlineCode)) !== null) {
      const target = match[1] ?? match[2] ?? "";
      if (checkTarget(target)) return true;
    }
  }
  return false;
}

/**
 * Check whether Markdown references any Studio-managed offline staged `.assets/` image.
 */
export function hasStagedLocalImagesInMarkdown(
  markdown?: string | null,
): boolean {
  return hasLocalImagesInMarkdown(markdown, { stagedOnly: true });
}

/**
 * Whether a post in the given status and ID is eligible for automatic draft syncing.
 */
export function canAutoSyncPostStatus(status: PostStatus, id: string): boolean {
  return status === "draft" || (isLivePostStatus(status) && Boolean(id));
}

/**
 * Decide whether flushing/reconnecting should push the active document to the server.
 * Only docs with pending unsynced edits or uploadable local assets should sync.
 */
export function shouldSyncActiveDocOnFlush(params: {
  hasActiveDoc: boolean;
  status: PostStatus;
  id: string;
  body: string;
  localFilePath: string | null;
  syncPending: boolean;
  isBlankNewDraft?: boolean;
  activeItemSyncState?: SyncState | null;
  activeItemHasPendingLocalImages?: boolean;
  hasRemoteBinding?: boolean;
}): boolean {
  if (params.hasRemoteBinding === false) {
    return false;
  }
  if (!params.hasActiveDoc || !canAutoSyncPostStatus(params.status, params.id)) {
    return false;
  }
  if (params.isBlankNewDraft) {
    return false;
  }
  if (params.syncPending) return true;
  if (
    hasStagedLocalImagesInMarkdown(params.body) ||
    Boolean(params.activeItemHasPendingLocalImages)
  ) {
    return true;
  }
  if (
    params.activeItemSyncState === "modified" ||
    params.activeItemSyncState === "local-only"
  ) {
    return true;
  }
  if (
    params.status === "draft" &&
    !params.id &&
    Boolean(params.localFilePath)
  ) {
    return true;
  }
  return false;
}

/**
 * Check whether any active or listed post still needs background synchronization.
 */
export function hasPendingDraftItems(params: {
  hasActiveDoc: boolean;
  activeBody: string;
  activeHasRemoteBinding?: boolean;
  posts: Array<{
    status: PostStatus;
    syncState: SyncState;
    hasPendingLocalImages?: boolean;
    hasRemoteBinding?: boolean;
  }>;
}): boolean {
  return (
    (params.hasActiveDoc &&
      params.activeHasRemoteBinding !== false &&
      hasStagedLocalImagesInMarkdown(params.activeBody)) ||
    params.posts.some(
      (item) =>
        item.hasRemoteBinding !== false &&
        (item.status === "draft" || isLivePostStatus(item.status)) &&
        (item.syncState === "local-only" ||
          item.syncState === "modified" ||
          Boolean(item.hasPendingLocalImages)),
    )
  );
}

export interface ZoteroSyncDecision {
  /** Whether to refresh in-memory `draft.bibliography` for preview / `@` autocomplete. */
  applyInMemory: boolean;
  /** Whether to call `markDirty()` so the change is auto-saved locally and synced remotely. */
  markDirty: boolean;
}

/**
 * Decide how a Zotero collection export should affect the active document.
 *
 * - Manual sync (`manual: true`, e.g. clicking "同步" or binding a folder)
 *   updates `draft.bibliography` and marks the post dirty when the export differs.
 * - Passive background sync (`manual: false`, e.g. on post open, window focus,
 *   or the 30s poll) never marks an untouched post dirty:
 *   - ignores empty exports when the draft already has bibliography entries;
 *   - leaves live posts without an unpublished draft untouched;
 *   - for drafts (and live posts with an unpublished draft), refreshes
 *     in-memory `draft.bibliography` for `@` autocomplete / preview only. Once
 *     the user makes a real edit (or clicks manual sync), the refreshed
 *     bibliography is saved and synced together with their edit.
 */
export function resolveZoteroSyncDecision(params: {
  manual: boolean;
  nextBib: string;
  currentBib: string;
  status: PostStatus;
  hasUnpublishedDraft: boolean;
  bibChanged: boolean;
}): ZoteroSyncDecision {
  if (!params.bibChanged) {
    return { applyInMemory: false, markDirty: false };
  }
  if (params.manual) {
    return { applyInMemory: true, markDirty: true };
  }
  if (!params.nextBib.trim() && params.currentBib.trim()) {
    return { applyInMemory: false, markDirty: false };
  }
  if (isLivePostStatus(params.status) && !params.hasUnpublishedDraft) {
    return { applyInMemory: false, markDirty: false };
  }
  return { applyInMemory: true, markDirty: false };
}

export type SiteChipTone = "draft" | "pending" | "published" | "hidden";

export interface SiteChipVisualState {
  tone: SiteChipTone;
  dashed: boolean;
}

/**
 * Derive border style (dashed = draft / has draft, solid = no draft) and
 * semantic tone (gray = draft/unpublished, yellow = pending sync, green = published, purple = hidden)
 * for a per-site badge or chip.
 */
export function resolveSiteChipVisualState(params: {
  bound?: boolean;
  localOnly?: boolean;
  status?: PostStatus | string;
  hasDraft?: boolean;
  syncState?: SyncState;
  offline?: boolean;
  syncing?: boolean;
  pendingSync?: boolean;
}): SiteChipVisualState {
  if (params.localOnly) {
    return { tone: "draft", dashed: true };
  }
  if (params.bound === false) {
    if (params.syncing) {
      return { tone: "draft", dashed: true };
    }
    return { tone: "pending", dashed: true };
  }
  const hasUnsynced =
    params.syncState === "modified" || params.syncState === "local-only";
  const isConfirmedPending = Boolean(
    params.pendingSync || (params.offline === true && hasUnsynced),
  );
  if (isConfirmedPending) {
    return { tone: "pending", dashed: true };
  }
  if (params.status === "published") {
    return {
      tone: "published",
      dashed: Boolean(params.hasDraft || hasUnsynced),
    };
  }
  if (params.status === "hidden") {
    return {
      tone: "hidden",
      dashed: Boolean(params.hasDraft || hasUnsynced),
    };
  }
  return { tone: "draft", dashed: true };
}

/**
 * Determine whether an aggregated (possibly multi-site) post belongs under a
 * status filter pill, checking per-site bindings and pending/staged drafts.
 */
export function itemMatchesStatusFilter(
  item: {
    status: PostStatus | string;
    hasDraft?: boolean;
    targetSites?: string[];
    siteBindings?: Array<{
      siteUrl: string;
      status: PostStatus | string;
      hasDraft?: boolean;
      syncState?: SyncState;
    }>;
  },
  filter: PostStatus | null,
): boolean {
  if (filter === null) return true;
  if (item.status === filter) return true;
  const bindings = item.siteBindings ?? [];
  if (bindings.some((b) => b.status === filter)) {
    return true;
  }
  if (filter === "draft") {
    if (item.hasDraft) return true;
    const boundSet = new Set(bindings.map((b) => b.siteUrl));
    if ((item.targetSites ?? []).some((url) => !boundSet.has(url))) {
      return true;
    }
    if (
      bindings.some(
        (b) =>
          !(isWechatSiteUrl(b.siteUrl) && isLivePostStatus(b.status)) &&
          (Boolean(b.hasDraft) ||
            (isLivePostStatus(b.status) && b.syncState === "modified")),
      )
    ) {
      return true;
    }
  }
  return false;
}

export interface PostContextMenuSiteSection {
  siteUrl: string;
  siteName: string;
  bound: boolean;
  postId: string | null;
  status: PostStatus | string;
  publishedAt: string | null;
  publicPath: string;
  hasDraft: boolean;
  syncState: SyncState;
  chipState: SiteChipVisualState;
  statusText: string;
  canView: boolean;
  canPublish: boolean;
  canUpdate: boolean;
  canDiscardDraft: boolean;
  canRevertToDraft: boolean;
  canRemoveFromSite: boolean;
  canCancelTarget: boolean;
}

/**
 * Build per-site context menu sections grouped by `(post, site)` status and sync state.
 */
export function buildPostContextMenuSections(params: {
  item: {
    id?: string;
    siteUrl?: string | null;
    status: PostStatus | string;
    publishedAt?: string | null;
    publicPath?: string;
    hasDraft?: boolean;
    syncState?: SyncState;
    targetSites?: string[];
    siteBindings?: Array<{
      siteUrl: string;
      postId: string;
      status: PostStatus | string;
      excludeFromRss?: boolean;
      publishedAt?: string | null;
      publicPath?: string;
      hasDraft?: boolean;
      syncState?: SyncState;
      offline?: boolean;
    }>;
  };
  resolveSiteName: (siteUrl: string) => string;
  isScheduled: (status: PostStatus | string, publishedAt?: string | null) => boolean;
  isActiveDirty?: boolean;
  isSiteOffline?: (siteUrl: string) => boolean;
  busySiteUrls?: Record<string, string>;
}): PostContextMenuSiteSection[] {
  const { item } = params;
  const rawBindings = item.siteBindings ?? [];
  const bindings =
    rawBindings.length > 0
      ? rawBindings
      : item.id && item.siteUrl
        ? [
            {
              siteUrl: item.siteUrl,
              postId: item.id,
              status: item.status,
              publishedAt: item.publishedAt ?? null,
              publicPath: item.publicPath ?? "",
              hasDraft: Boolean(item.hasDraft),
              syncState: item.syncState ?? ("synced" as SyncState),
              offline: false,
            },
          ]
        : [];

  const sections: PostContextMenuSiteSection[] = [];
  const boundSet = new Set<string>();

  for (const b of bindings) {
    boundSet.add(b.siteUrl);
    const isPublishedWechat =
      isWechatSiteUrl(b.siteUrl) && isLivePostStatus(b.status);
    const syncState: SyncState = isPublishedWechat
      ? "synced"
      : (b.syncState ?? "synced");
    const offline = isPublishedWechat
      ? false
      : Boolean(b.offline || params.isSiteOffline?.(b.siteUrl));
    const hasUnsynced =
      !isPublishedWechat &&
      (syncState === "modified" || syncState === "local-only");
    const hasDraft = isPublishedWechat
      ? false
      : Boolean(
          b.hasDraft ||
            (isLivePostStatus(b.status) &&
              (hasUnsynced || params.isActiveDirty)),
        );
    const chipState = resolveSiteChipVisualState({
      bound: true,
      status: b.status,
      hasDraft,
      syncState,
      offline,
      pendingSync: isPublishedWechat
        ? false
        : Boolean(offline && (hasUnsynced || params.isActiveDirty)),
    });
    const live = isLivePostStatus(b.status);
    const scheduled = live && params.isScheduled(b.status, b.publishedAt);
    let statusText = t("common.draft");
    if (isPublishedWechat) {
      statusText = t("common.published");
    } else if (chipState.tone === "pending") {
      statusText = t("common.pendingSync");
    } else if (b.status === "published") {
      const base = scheduled ? t("common.scheduled") : t("common.published");
      const withDraft = hasDraft ? t("posts.statusWithDraft", { base }) : base;
      statusText = b.excludeFromRss
        ? `${withDraft} · ${t("common.noRss")}`
        : withDraft;
    } else if (b.status === "hidden") {
      const base = t("common.hidden");
      statusText = hasDraft ? t("posts.statusWithDraft", { base }) : base;
    }
    const publicPath = b.publicPath ?? "";
    sections.push({
      siteUrl: b.siteUrl,
      siteName: params.resolveSiteName(b.siteUrl),
      bound: true,
      postId: b.postId,
      status: b.status,
      publishedAt: b.publishedAt ?? null,
      publicPath,
      hasDraft,
      syncState,
      chipState,
      statusText,
      canView: isPublishedWechat
        ? Boolean(publicPath)
        : live && Boolean(publicPath) && !scheduled,
      canPublish: !live,
      canUpdate: isPublishedWechat ? false : live,
      canDiscardDraft: isPublishedWechat ? false : live && hasDraft,
      canRevertToDraft: isPublishedWechat ? false : live,
      canRemoveFromSite: true,
      canCancelTarget: false,
    });
  }

  for (const url of item.targetSites ?? []) {
    if (boundSet.has(url)) continue;
    const isBinding = params.busySiteUrls?.[url] === "binding";
    sections.push({
      siteUrl: url,
      siteName: params.resolveSiteName(url),
      bound: false,
      postId: null,
      status: "draft",
      publishedAt: null,
      publicPath: "",
      hasDraft: false,
      syncState: "modified",
      chipState: resolveSiteChipVisualState({
        bound: false,
        syncing: isBinding,
      }),
      statusText: isBinding ? t("common.syncing") : t("common.pendingSync"),
      canView: false,
      canPublish: false,
      canUpdate: false,
      canDiscardDraft: false,
      canRevertToDraft: false,
      canRemoveFromSite: false,
      canCancelTarget: true,
    });
  }

  return sections;
}

/**
 * Determine whether a refreshed post list item may overwrite a clean open
 * editor buffer from remote content. A modified one-way WeChat binding does
 * not block refreshing when every bound blog site is synced.
 */
export function canRefreshActiveDocFromRemote(
  match: {
    syncState?: SyncState | string;
    siteBindings?: Array<{
      siteUrl: string;
      syncState?: SyncState | string;
    }>;
  },
  isWechatFn: (raw: unknown) => boolean,
): boolean {
  if (match.syncState === "synced") return true;
  const blogBindings = (match.siteBindings ?? []).filter(
    (b) => !isWechatFn(b.siteUrl),
  );
  return (
    blogBindings.length > 0 &&
    blogBindings.every((b) => b.syncState === "synced")
  );
}
