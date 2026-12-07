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
  const time = new Date(String(value)).getTime();
  return Number.isNaN(time) ? null : time;
}

export interface DraftComparableFields {
  title?: unknown;
  body?: unknown;
  tags?: unknown;
  publishedAt?: unknown;
  bibliography?: unknown;
  citationStyle?: unknown;
}

/**
 * Whether a staged draft equals the live post content across title, body, tags,
 * optional bibliography, optional citationStyle, and optional publishedAt.
 */
export function draftMatchesPublished(
  draft: DraftComparableFields,
  live: DraftComparableFields,
): boolean {
  if (String(draft.title ?? "").trim() !== String(live.title ?? "").trim()) {
    return false;
  }
  if (
    normalizeBodyForCompare(draft.body) !== normalizeBodyForCompare(live.body)
  ) {
    return false;
  }
  if (
    draft.bibliography !== undefined &&
    normalizeBodyForCompare(draft.bibliography) !==
      normalizeBodyForCompare(live.bibliography)
  ) {
    return false;
  }
  if (
    draft.citationStyle !== undefined &&
    String(draft.citationStyle || "apa") !== String(live.citationStyle || "apa")
  ) {
    return false;
  }
  const a = normalizeTags(draft.tags);
  const b = normalizeTags(live.tags);
  if (a.length !== b.length || a.some((tag, i) => tag !== b[i])) return false;
  if (draft.publishedAt === undefined) return true;
  return normalizeDate(draft.publishedAt) === normalizeDate(live.publishedAt);
}
