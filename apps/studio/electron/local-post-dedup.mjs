import path from "node:path";
import { postsContentDiffers } from "./post-sync-compare.mjs";

function getLocalFilename(local) {
  if (typeof local?.filename === "string" && local.filename) {
    return local.filename;
  }
  if (typeof local?.filePath === "string" && local.filePath) {
    return path.basename(local.filePath);
  }
  return "";
}

function getExpectedSlugFilename(remoteMeta) {
  const rawSlug =
    typeof remoteMeta?.slug === "string" ? remoteMeta.slug.trim() : "";
  if (!rawSlug) return null;
  const sanitized = rawSlug
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return sanitized ? `${sanitized}.md` : null;
}

function parseTimestampMs(iso) {
  if (typeof iso !== "string" || !iso.trim()) return 0;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Pick the canonical local post file when multiple local files share a `postId`.
 *
 * When all candidates have equivalent content, prefer the filename matching the
 * current remote slug so future `pull` / mirror writes stay aligned. When their
 * contents diverge, prefer the most recently modified file to avoid losing edits.
 *
 * @template {{ filePath: string, filename?: string, mtimeMs?: number, updatedAt?: string, title?: string, summary?: string, status?: string, body?: string, bibliography?: string, citationStyle?: string, tags?: string[] }} T
 * @param {T[]} candidates
 * @param {{ slug?: string | null }} [remoteMeta]
 * @returns {T | null}
 */
export function pickCanonicalLocalPost(candidates, remoteMeta = {}) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];

  const expectedFilename = getExpectedSlugFilename(remoteMeta);
  const allEqual = candidates
    .slice(1)
    .every((candidate) => !postsContentDiffers(candidates[0], candidate));

  const sorted = [...candidates].sort((a, b) => {
    const aName = getLocalFilename(a);
    const bName = getLocalFilename(b);
    const aMatchesSlug = expectedFilename && aName === expectedFilename ? 1 : 0;
    const bMatchesSlug = expectedFilename && bName === expectedFilename ? 1 : 0;
    const aMtime = typeof a.mtimeMs === "number" ? a.mtimeMs : 0;
    const bMtime = typeof b.mtimeMs === "number" ? b.mtimeMs : 0;

    if (allEqual) {
      if (bMatchesSlug !== aMatchesSlug) return bMatchesSlug - aMatchesSlug;
      if (bMtime !== aMtime) return bMtime - aMtime;
      return aName.localeCompare(bName);
    }

    if (bMtime !== aMtime) return bMtime - aMtime;
    const aUpdated = parseTimestampMs(a.updatedAt);
    const bUpdated = parseTimestampMs(b.updatedAt);
    if (bUpdated !== aUpdated) return bUpdated - aUpdated;
    if (bMatchesSlug !== aMatchesSlug) return bMatchesSlug - aMatchesSlug;
    return aName.localeCompare(bName);
  });

  return sorted[0];
}

/**
 * Filter and deduplicate local files scanned inside a site workspace before
 * `autoSyncLocalDrafts` pushes edits to remote.
 *
 * Files belonging to linked records (by path or remote `postId`) are skipped,
 * unpushed drafts (`!local.id`) are always kept, and duplicate files sharing the
 * same `local.id` collapse to one canonical file.
 *
 * @template {{ filePath: string, filename?: string, id?: string, slug?: string, mtimeMs?: number, updatedAt?: string }} T
 * @param {T[]} locals
 * @param {{ skipLocalPaths?: Set<string>, skipRemoteIds?: Set<string>, remoteById?: Map<string, any> }} [options]
 * @returns {{ canonicalLocals: T[], duplicateLocals: T[] }}
 */
export function deduplicateSiteLocalsForAutoSync(
  locals,
  {
    skipLocalPaths = new Set(),
    skipRemoteIds = new Set(),
    remoteById = new Map(),
  } = {},
) {
  /** @type {T[]} */
  const canonicalLocals = [];
  /** @type {T[]} */
  const duplicateLocals = [];
  /** @type {Map<string, T[]>} */
  const byId = new Map();

  for (const local of locals) {
    if (skipLocalPaths.has(path.resolve(local.filePath))) {
      continue;
    }
    const idKey =
      typeof local.id === "string" && local.id.trim() ? local.id.trim() : "";
    if (idKey && skipRemoteIds.has(idKey)) {
      duplicateLocals.push(local);
      continue;
    }
    if (!idKey) {
      canonicalLocals.push(local);
      continue;
    }
    const group = byId.get(idKey) ?? [];
    group.push(local);
    byId.set(idKey, group);
  }

  for (const [idKey, group] of byId.entries()) {
    const remoteMeta = remoteById.get(idKey) ?? {
      slug: group.find((g) => g.slug)?.slug ?? group[0].slug,
    };
    const canonical = pickCanonicalLocalPost(group, remoteMeta);
    if (!canonical) continue;
    canonicalLocals.push(canonical);
    for (const item of group) {
      if (item !== canonical) {
        duplicateLocals.push(item);
      }
    }
  }

  return { canonicalLocals, duplicateLocals };
}

/**
 * Index unconsumed site workspace files by `id` and `slug`, preserving arrays
 * so duplicate files never overwrite one another.
 *
 * @template {{ id?: string, slug?: string }} T
 * @param {T[]} unconsumedLocals
 * @returns {{ byId: Map<string, T[]>, bySlug: Map<string, T[]> }}
 */
export function indexSiteLocalsByIdAndSlug(unconsumedLocals) {
  /** @type {Map<string, T[]>} */
  const byId = new Map();
  /** @type {Map<string, T[]>} */
  const bySlug = new Map();

  for (const local of unconsumedLocals) {
    if (typeof local.id === "string" && local.id.trim()) {
      const idKey = local.id.trim();
      const list = byId.get(idKey) ?? [];
      list.push(local);
      byId.set(idKey, list);
    }
    if (typeof local.slug === "string" && local.slug) {
      const list = bySlug.get(local.slug) ?? [];
      list.push(local);
      bySlug.set(local.slug, list);
    }
  }

  return { byId, bySlug };
}

/**
 * Match all unconsumed local files corresponding to a remote post in Pass 2
 * and pick the single canonical file among them.
 *
 * @template {{ filePath: string, filename?: string, id?: string, slug?: string, mtimeMs?: number, updatedAt?: string }} T
 * @param {{ byId: Map<string, T[]>, bySlug: Map<string, T[]> }} index
 * @param {{ id?: string, slug?: string }} remote
 * @param {Set<string>} consumedLocalPaths
 * @returns {{ canonical: T | null, allMatches: T[] }}
 */
export function matchSiteLocalsForRemote(index, remote, consumedLocalPaths) {
  const remoteId =
    typeof remote?.id === "string" && remote.id.trim()
      ? remote.id.trim()
      : "";
  const isUnconsumed = (local) =>
    !consumedLocalPaths.has(path.resolve(local.filePath));

  let matches = remoteId
    ? (index.byId.get(remoteId) ?? []).filter(isUnconsumed)
    : [];

  if (matches.length === 0 && typeof remote?.slug === "string" && remote.slug) {
    matches = (index.bySlug.get(remote.slug) ?? []).filter((local) => {
      if (!isUnconsumed(local)) return false;
      const localId =
        typeof local.id === "string" && local.id.trim() ? local.id.trim() : "";
      return !localId || !remoteId || localId === remoteId;
    });
  }

  return {
    canonical: pickCanonicalLocalPost(matches, remote),
    allMatches: matches,
  };
}

/**
 * Deduplicate remaining unconsumed site-workspace locals in Pass 3 so duplicate
 * files for an already-rendered or repeated `postId` never appear as forked posts.
 *
 * @template {{ filePath: string, filename?: string, id?: string, slug?: string, mtimeMs?: number, updatedAt?: string }} T
 * @param {T[]} locals
 * @param {{ consumedLocalPaths?: Set<string>, consumedSitePostIds?: Set<string>, siteUrl?: string }} [options]
 * @returns {{ canonicalLocals: T[], suppressedDuplicates: T[] }}
 */
export function deduplicateUnconsumedSiteLocals(
  locals,
  {
    consumedLocalPaths = new Set(),
    consumedSitePostIds = new Set(),
    siteUrl = "",
  } = {},
) {
  /** @type {T[]} */
  const canonicalLocals = [];
  /** @type {T[]} */
  const suppressedDuplicates = [];
  /** @type {Map<string, T[]>} */
  const byId = new Map();

  for (const local of locals) {
    if (consumedLocalPaths.has(path.resolve(local.filePath))) {
      continue;
    }
    const idKey =
      typeof local.id === "string" && local.id.trim() ? local.id.trim() : "";
    if (idKey && consumedSitePostIds.has(`${siteUrl}\0${idKey}`)) {
      suppressedDuplicates.push(local);
      continue;
    }
    if (!idKey) {
      canonicalLocals.push(local);
      continue;
    }
    const group = byId.get(idKey) ?? [];
    group.push(local);
    byId.set(idKey, group);
  }

  for (const group of byId.values()) {
    const canonical = pickCanonicalLocalPost(group, {
      slug: group.find((g) => g.slug)?.slug ?? group[0].slug,
    });
    if (!canonical) continue;
    canonicalLocals.push(canonical);
    for (const item of group) {
      if (item !== canonical) {
        suppressedDuplicates.push(item);
      }
    }
  }

  return { canonicalLocals, suppressedDuplicates };
}
