import { solvePowChallenge } from "./pow.js";
import type {
  BlogPage,
  FriendLink,
  PowChallenge,
  PublicBlogPost,
  PublicComment,
  SubmitCommentInput,
  SubmitCommentPayload,
  SubmitCommentResult,
} from "./types.js";

export class PublicBlogError extends Error {
  status: number;
  statusMessage: string;
  code?: string;
  details?: Record<string, unknown>;

  constructor(
    status: number,
    message: string,
    options?: { code?: string; details?: Record<string, unknown> },
  ) {
    super(message);
    this.name = "PublicBlogError";
    this.status = status;
    this.statusMessage = message;
    this.code = options?.code;
    this.details = options?.details;
  }
}

export interface PublicBlogClientOptions {
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
}

export interface PublicBlogClient {
  baseUrl: string;
  listPosts(query?: {
    page?: number;
    locale?: string;
  }): Promise<BlogPage<PublicBlogPost>>;
  getPost(slug: string, query?: { locale?: string }): Promise<PublicBlogPost>;
  listComments(slug: string): Promise<PublicComment[]>;
  getCommentChallenge(slug: string): Promise<PowChallenge>;
  submitComment(
    slug: string,
    payload: SubmitCommentPayload,
  ): Promise<SubmitCommentResult>;
  submitCommentWithPow(
    slug: string,
    input: SubmitCommentInput,
    options?: { signal?: AbortSignal; maxRetries?: number },
  ): Promise<SubmitCommentResult>;
  listLinks(): Promise<FriendLink[]>;
}

async function parseJsonSafe(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function buildError(status: number, fallback: string, body: unknown): PublicBlogError {
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const rec = body as Record<string, unknown>;
    const message =
      (typeof rec.statusMessage === "string" && rec.statusMessage) ||
      (typeof rec.message === "string" && rec.message) ||
      fallback;
    const data =
      rec.data && typeof rec.data === "object" && !Array.isArray(rec.data)
        ? (rec.data as Record<string, unknown>)
        : undefined;
    const code = typeof data?.code === "string" ? data.code : undefined;
    return new PublicBlogError(status, message, { code, details: data });
  }
  return new PublicBlogError(status, fallback);
}

/**
 * Create a lightweight typed HTTP client for Blog Studio Protocol v2 public endpoints.
 */
export function createPublicBlogClient(
  options: PublicBlogClientOptions = {},
): PublicBlogClient {
  const baseUrl = (options.baseUrl ?? "").replace(/\/+$/, "");
  const fetchImpl = options.fetch ?? globalThis.fetch;

  async function requestJson<T>(
    pathWithQuery: string,
    init: RequestInit = {},
  ): Promise<T> {
    const url = `${baseUrl}${pathWithQuery}`;
    const response = await fetchImpl(url, {
      ...init,
      headers: {
        Accept: "application/json",
        ...(init.headers ?? {}),
      },
    });
    const parsed = await parseJsonSafe(response);
    if (!response.ok) {
      throw buildError(
        response.status,
        `HTTP ${response.status} ${response.statusText || "Error"}`,
        parsed,
      );
    }
    return parsed as T;
  }

  const client: PublicBlogClient = {
    baseUrl,

    listPosts(query = {}) {
      const params = new URLSearchParams();
      if (query.page !== undefined) params.set("page", String(query.page));
      if (query.locale) params.set("locale", query.locale);
      const qs = params.toString();
      return requestJson<BlogPage<PublicBlogPost>>(
        `/api/posts${qs ? `?${qs}` : ""}`,
      );
    },

    getPost(slug, query = {}) {
      const params = new URLSearchParams();
      if (query.locale) params.set("locale", query.locale);
      const qs = params.toString();
      return requestJson<PublicBlogPost>(
        `/api/posts/${encodeURIComponent(slug)}${qs ? `?${qs}` : ""}`,
      );
    },

    listComments(slug) {
      return requestJson<PublicComment[]>(
        `/api/posts/${encodeURIComponent(slug)}/comments`,
      );
    },

    getCommentChallenge(slug) {
      return requestJson<PowChallenge>(
        `/api/comments/challenge?slug=${encodeURIComponent(slug)}`,
        { cache: "no-store" },
      );
    },

    submitComment(slug, payload) {
      return requestJson<SubmitCommentResult>(
        `/api/posts/${encodeURIComponent(slug)}/comments`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
    },

    async submitCommentWithPow(slug, input, opts = {}) {
      const maxRetries = Math.max(0, opts.maxRetries ?? 1);
      for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        const challenge = await client.getCommentChallenge(slug);
        const solution = await solvePowChallenge(challenge, {
          signal: opts.signal,
        });
        if (!solution) {
          throw new PublicBlogError(
            400,
            opts.signal?.aborted
              ? "Verification aborted"
              : "Failed to solve verification challenge",
            { code: "POW_INVALID" },
          );
        }
        try {
          return await client.submitComment(slug, {
            ...input,
            pow: solution,
          });
        } catch (error) {
          if (
            attempt < maxRetries &&
            error instanceof PublicBlogError &&
            error.code === "POW_INVALID"
          ) {
            continue;
          }
          throw error;
        }
      }
      throw new PublicBlogError(400, "Failed to submit comment");
    },

    listLinks() {
      return requestJson<FriendLink[]>("/api/links");
    },
  };

  return client;
}
