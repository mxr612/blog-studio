import { extractCitationFrontmatter } from "./citation-frontmatter.js";

export function normalizeBodyForCompare(body: unknown): string {
  if (typeof body !== "string") return "";
  return body
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .trim();
}

function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const tag = item.trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

function normalizeDate(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const time =
    value instanceof Date ? value.getTime() : new Date(String(value)).getTime();
  return Number.isNaN(time) ? null : time;
}

export interface DraftComparableFields {
  title?: unknown;
  summary?: unknown;
  body?: unknown;
  tags?: unknown;
  publishedAt?: unknown;
  bibliography?: unknown;
  citationStyle?: unknown;
}

/**
 * Whether a staged draft equals the live post content across title, optional summary,
 * body (including optional citation YAML frontmatter), optional legacy bibliography/style,
 * tags, and optional publishedAt.
 */
export function draftMatchesPublished(
  draft: DraftComparableFields,
  live: DraftComparableFields,
): boolean {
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
    const dStyle =
      String(draft.citationStyle ?? dExt.citationStyle ?? "apa").trim() ||
      "apa";
    const lStyle =
      String(live.citationStyle ?? lExt.citationStyle ?? "apa").trim() || "apa";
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
