import { COMMENT_STATUSES, type CommentStatus } from "@blog-studio/protocol";

export const commentStatusValues = COMMENT_STATUSES;
export type CommentStatusValue = CommentStatus;

export const publicCommentStatuses = ["approved", "pending"] as const;

export function isPublicCommentStatus(status: unknown): boolean {
  return (
    typeof status === "string" &&
    (publicCommentStatuses as readonly string[]).includes(status)
  );
}

export type ParsedCommentStatusQuery =
  | { kind: "unspecified" }
  | { kind: "all" }
  | { kind: "statuses"; statuses: CommentStatus[] };

const allowedStatuses = new Set<string>(COMMENT_STATUSES);

export function parseCommentStatusQuery(
  raw: unknown,
): ParsedCommentStatusQuery {
  if (typeof raw !== "string") {
    return { kind: "unspecified" };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { kind: "unspecified" };
  }
  if (trimmed === "all") {
    return { kind: "all" };
  }

  const statuses: CommentStatus[] = [];
  for (const part of trimmed.split(",")) {
    const token = part.trim();
    if (
      allowedStatuses.has(token) &&
      !statuses.includes(token as CommentStatus)
    ) {
      statuses.push(token as CommentStatus);
    }
  }
  if (statuses.length === 0) {
    return { kind: "all" };
  }
  return { kind: "statuses", statuses };
}

export function commentListOrderDirection(
  parsed: ParsedCommentStatusQuery,
): "status_desc_created_desc" | "created_desc" {
  if (
    parsed.kind === "statuses" &&
    parsed.statuses.length === 2 &&
    parsed.statuses.includes("pending") &&
    parsed.statuses.includes("approved")
  ) {
    return "status_desc_created_desc";
  }
  return "created_desc";
}
