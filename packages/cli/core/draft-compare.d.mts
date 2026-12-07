export interface ComparablePost {
  title?: unknown;
  body?: unknown;
  tags?: unknown;
  publishedAt?: unknown;
  bibliography?: unknown;
  citationStyle?: unknown;
}

export function normalizeBodyForCompare(body: unknown): string;

export function stagedDraftMatchesLive(
  draft: ComparablePost,
  live: ComparablePost,
): boolean;

export function isBlankDraft(post: ComparablePost | null | undefined): boolean;
