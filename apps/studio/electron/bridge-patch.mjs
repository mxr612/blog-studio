import { ApiError } from "@mxr612/blog-cli/client";
import {
  removeBibtexEntries,
  upsertBibtexEntries,
} from "@mxr612/blog-cli/bibtex";
import {
  isLivePostStatus,
  normalizeCitationStyle,
} from "@mxr612/blog-cli/frontmatter";
import { applyBridgeBodyPatch } from "./agent/document-utils.mjs";

/**
 * Apply a Studio Bridge patch directly against the main-process draft mirror
 * when no live renderer workspace is mounted (headless mode or login screen).
 *
 * @param {Record<string, any> | null} currentDraft
 * @param {Record<string, any>} patch
 * @returns {Record<string, any>}
 */
export function applyHeadlessBridgePatch(currentDraft, patch) {
  const next = { ...(currentDraft ?? {}) };
  const prevBody = typeof next.body === "string" ? next.body : "";
  const bodyRes = applyBridgeBodyPatch(prevBody, patch ?? {});
  if (!bodyRes.ok) {
    throw new ApiError(bodyRes.code, bodyRes.error, bodyRes.status);
  }

  if (typeof patch?.title === "string") next.title = patch.title;
  if (typeof patch?.summary === "string") next.summary = patch.summary;
  if (!next.id && typeof patch?.status === "string") {
    next.status = patch.status;
  }
  if (typeof patch?.excludeFromRss === "boolean") {
    next.excludeFromRss = patch.excludeFromRss;
  }
  if (Array.isArray(patch?.tags)) {
    next.tags = patch.tags.map((t) => String(t).trim()).filter(Boolean);
  }
  if (patch?.publishedAt === null || typeof patch?.publishedAt === "string") {
    next.publishedAt = patch.publishedAt;
  }
  if (typeof patch?.citationStyle === "string") {
    next.citationStyle = normalizeCitationStyle(patch.citationStyle);
  }

  let nextBib = typeof next.bibliography === "string" ? next.bibliography : "";
  if (typeof patch?.bibliography === "string") {
    if (patch.bibliographyMode === "upsert") {
      nextBib = upsertBibtexEntries(nextBib, patch.bibliography).bibtex;
    } else {
      nextBib = patch.bibliography;
    }
  }
  if (Array.isArray(patch?.removeBibliographyKeys) && patch.removeBibliographyKeys.length > 0) {
    nextBib = removeBibtexEntries(
      nextBib,
      patch.removeBibliographyKeys.map(String),
    ).bibtex;
  }
  if (
    typeof patch?.bibliography === "string" ||
    (Array.isArray(patch?.removeBibliographyKeys) &&
      patch.removeBibliographyKeys.length > 0)
  ) {
    next.bibliography = nextBib;
  }

  if (bodyRes.changed || typeof patch?.body === "string") {
    next.body = bodyRes.nextBody;
  }
  if (isLivePostStatus(next.status)) {
    next.hasUnpublishedDraft = true;
  }
  next.dirty = true;
  return next;
}
