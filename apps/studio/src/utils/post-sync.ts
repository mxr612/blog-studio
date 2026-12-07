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
}): boolean {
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
  posts: Array<{
    status: PostStatus;
    syncState: SyncState;
    hasPendingLocalImages?: boolean;
  }>;
}): boolean {
  return (
    (params.hasActiveDoc && hasStagedLocalImagesInMarkdown(params.activeBody)) ||
    params.posts.some(
      (item) =>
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
