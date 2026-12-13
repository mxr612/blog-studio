// Dependency-free so the Electron main process, the CLI and the renderer can
// all import it. The server keeps its own copy in @mxr612/blog-sdk;
// the two must agree on what counts as "no change".
import { extractCitationFrontmatter } from "./bibtex.mjs";

/**
 * Body text as a reader sees it. Posts imported from Typecho carry CRLF line
 * endings and stray trailing blank lines; the editor rewrites them as LF, which
 * changes every byte offset but not a single word. Comparing raw strings turned
 * merely opening a post into a staged draft.
 *
 * @param {unknown} body
 * @returns {string}
 */
export function normalizeBodyForCompare(body) {
  if (typeof body !== "string") return "";
  return body
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .trim();
}

/**
 * @param {unknown} raw
 * @returns {string[]}
 */
function normalizeTags(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const tag = item.trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function normalizeDate(value) {
  if (value === null || value === undefined || value === "") return null;
  const time =
    value instanceof Date
      ? value.getTime()
      : new Date(/** @type {string} */ (value)).getTime();
  return Number.isNaN(time) ? null : time;
}

/**
 * Whether a staged draft would show readers exactly what the live post already
 * shows. Supports both citations embedded in `body` YAML frontmatter (v2) and
 * separate `bibliography`/`citationStyle` fields (legacy or Studio editor state).
 * A `publishedAt` the draft does not mention is treated as unchanged.
 *
 * @param {{ title?: unknown, summary?: unknown, body?: unknown, tags?: unknown, publishedAt?: unknown, bibliography?: unknown, citationStyle?: unknown }} draft
 * @param {{ title?: unknown, summary?: unknown, body?: unknown, tags?: unknown, publishedAt?: unknown, bibliography?: unknown, citationStyle?: unknown }} live
 * @returns {boolean}
 */
export function stagedDraftMatchesLive(draft, live) {
  if (String(draft.title ?? "").trim() !== String(live.title ?? "").trim()) {
    return false;
  }
  if (
    draft.summary !== undefined &&
    String(draft.summary ?? "").trim() !== String(live.summary ?? "").trim()
  ) {
    return false;
  }
  const dExt = extractCitationFrontmatter(
    typeof draft.body === "string" ? draft.body : "",
  );
  const lExt = extractCitationFrontmatter(
    typeof live.body === "string" ? live.body : "",
  );
  if (
    normalizeBodyForCompare(dExt.body) !== normalizeBodyForCompare(lExt.body)
  ) {
    return false;
  }

  const compareCitations =
    dExt.frontmatter !== null ||
    lExt.frontmatter !== null ||
    draft.bibliography !== undefined ||
    draft.citationStyle !== undefined;

  if (compareCitations) {
    const dBib =
      draft.bibliography !== undefined
        ? draft.bibliography
        : (dExt.bibliography ?? "");
    const lBib =
      live.bibliography !== undefined
        ? live.bibliography
        : (lExt.bibliography ?? "");
    if (normalizeBodyForCompare(dBib) !== normalizeBodyForCompare(lBib)) {
      return false;
    }
    const dStyle = String(
      draft.citationStyle ?? dExt.citationStyle ?? "apa",
    ).trim() || "apa";
    const lStyle = String(
      live.citationStyle ?? lExt.citationStyle ?? "apa",
    ).trim() || "apa";
    if (dStyle !== lStyle) {
      return false;
    }
  }

  const a = normalizeTags(draft.tags);
  const b = normalizeTags(live.tags);
  if (a.length !== b.length || a.some((tag, i) => tag !== b[i])) return false;
  if (draft.publishedAt === undefined) return true;
  return normalizeDate(draft.publishedAt) === normalizeDate(live.publishedAt);
}

/**
 * Whether a post draft has no meaningful content (empty title, summary, body,
 * tags, and bibliography). Opening "+ 新建" creates such an empty shell in
 * memory; Studio should not persist or upload it to the server until the user
 * writes something.
 *
 * @param {{ title?: unknown, summary?: unknown, body?: unknown, tags?: unknown, bibliography?: unknown } | null | undefined} post
 * @returns {boolean}
 */
export function isBlankDraft(post) {
  if (!post || typeof post !== "object") return true;
  if (String(post.title ?? "").trim()) return false;
  if (String(post.summary ?? "").trim()) return false;
  const ext = extractCitationFrontmatter(
    typeof post.body === "string" ? post.body : "",
  );
  if (normalizeBodyForCompare(ext.body)) return false;
  if (normalizeTags(post.tags).length > 0) return false;
  const bib = post.bibliography !== undefined ? post.bibliography : ext.bibliography;
  if (normalizeBodyForCompare(bib)) return false;
  return true;
}
