import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  CLI_NAME,
  EXAMPLE_SITE_URL,
  readProtocolHeader,
} from "./brand.mjs";
import {
  extractManifestFeatures,
  normalizeBaseUrl,
  resolveEffectiveSiteFeatures,
  WECHAT_SITE_FEATURES,
} from "./config.mjs";
import {
  CITATION_STYLES,
  decodePostId,
  detectImageMime,
  isLivePostStatus,
  isObjectId,
  MAX_IMAGE_BYTES,
  parseDateTimeInput,
  POST_STATUSES,
} from "./frontmatter.mjs";
import {
  embedCitationFrontmatter,
  extractCitationFrontmatter,
  stripCitationFrontmatter,
} from "./bibtex.mjs";

/** @typedef {import("./frontmatter.mjs").PostRecord} PostRecord */
/** @typedef {import("./frontmatter.mjs").PostStatus} PostStatus */
/** @typedef {import("./frontmatter.mjs").CitationStyle} CitationStyle */

/**
 * Error codes returned by the posts client and CLI.
 * @typedef {"AUTH_REQUIRED" | "UNAUTHORIZED" | "NOT_FOUND" | "VALIDATION_ERROR" | "USAGE_ERROR" | "CONFLICT" | "AMBIGUOUS_REF" | "RATE_LIMITED" | "SERVER_ERROR" | "NETWORK_ERROR"} ApiErrorCode
 */

export class ApiError extends Error {
  /**
   * @param {ApiErrorCode} code
   * @param {string} message
   * @param {number} [status]
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, status, details) {
    super(message);
    this.name = "ApiError";
    /** @type {ApiErrorCode} */
    this.code = code;
    /** @type {number | undefined} */
    this.status = status;
    /** @type {Record<string, unknown> | undefined} */
    this.details = details;
  }
}

/**
 * Deterministic process exit code for an error:
 * - 0: success
 * - 1: runtime / network / server / AI provider failure
 * - 2: usage / validation / conflict / ambiguous reference
 * - 3: authentication / authorization error
 * - 4: post or resource not found
 * @param {unknown} error
 * @returns {number}
 */
export function errorExitCode(error) {
  if (error instanceof ApiError) {
    if (
      error.code === "AUTH_REQUIRED" ||
      error.code === "UNAUTHORIZED" ||
      error.status === 401 ||
      error.status === 403
    ) {
      return 3;
    }
    if (error.code === "NOT_FOUND" || error.status === 404) {
      return 4;
    }
    if (
      error.code === "USAGE_ERROR" ||
      error.code === "VALIDATION_ERROR" ||
      error.code === "CONFLICT" ||
      error.code === "AMBIGUOUS_REF" ||
      error.status === 400 ||
      error.status === 409 ||
      error.status === 413 ||
      error.status === 415
    ) {
      return 2;
    }
    return 1;
  }
  return 1;
}

/**
 * Extract the `admin_session` cookie value from a Fetch `Response`.
 * Ignores clearing cookies (`Max-Age=0` or negative, or empty value).
 * @param {Response} response
 * @returns {string | null}
 */
export function extractAdminSessionCookie(response) {
  const headers = response?.headers;
  if (!headers) return null;

  /** @type {string[]} */
  let rawCookies = [];
  if (typeof headers.getSetCookie === "function") {
    rawCookies = headers.getSetCookie();
  } else if (typeof headers.get === "function") {
    const headerValue = headers.get("set-cookie");
    if (headerValue) rawCookies = [headerValue];
  }

  const candidates = rawCookies.flatMap((entry) =>
    String(entry).split(/,\s*(?=[A-Za-z0-9_.-]+=)/),
  );
  for (const candidate of candidates) {
    const match = /^admin_session=([^;]*)(.*)$/.exec(candidate.trim());
    if (!match) continue;
    const value = match[1]?.trim() ?? "";
    if (!value) continue;
    const attrs = match[2] ?? "";
    const maxAgeMatch = /(?:^|;\s*)max-age\s*=\s*(-?\d+)/i.exec(attrs);
    if (maxAgeMatch && Number.parseInt(maxAgeMatch[1] ?? "", 10) <= 0) {
      continue;
    }
    return value;
  }
  return null;
}

/**
 * Parse the `issuedAt` timestamp embedded in a signed `admin_session` cookie.
 * Supports both millisecond (Node SDK) and second (PHP SDK) integer timestamps.
 * @param {string | null | undefined} rawCookie
 * @returns {number | null}
 */
export function extractSessionCookieIssuedAt(rawCookie) {
  if (typeof rawCookie !== "string" || !rawCookie.trim()) return null;
  let decoded = rawCookie.trim();
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // Keep raw token if percent-decoding fails
  }
  const dot = decoded.lastIndexOf(".");
  if (dot > 0 && /^[0-9a-f]{64}$/i.test(decoded.slice(dot + 1))) {
    decoded = decoded.slice(0, dot);
  }
  const colon = decoded.lastIndexOf(":");
  if (colon < 0) return null;
  const tsRaw = decoded.slice(colon + 1);
  if (!tsRaw || !/^\d+$/.test(tsRaw)) return null;
  const ts = Number(tsRaw);
  return Number.isFinite(ts) && ts > 0 ? ts : null;
}

/**
 * Determine whether `nextCookie` should replace `currentCookie` without
 * regressing to an older timestamp on out-of-order responses.
 * @param {string | null | undefined} nextCookie
 * @param {string | null | undefined} currentCookie
 * @returns {boolean}
 */
export function isNewerSessionCookie(nextCookie, currentCookie) {
  if (typeof nextCookie !== "string" || !nextCookie.trim()) return false;
  const nextTrimmed = nextCookie.trim();
  const currTrimmed =
    typeof currentCookie === "string" ? currentCookie.trim() : "";
  if (currTrimmed && nextTrimmed === currTrimmed) return false;
  if (!currTrimmed) return true;
  const nextAt = extractSessionCookieIssuedAt(nextTrimmed);
  const currAt = extractSessionCookieIssuedAt(currTrimmed);
  if (nextAt !== null && currAt !== null) {
    const ratio = nextAt > currAt ? nextAt / currAt : currAt / nextAt;
    if (ratio < 100) {
      return nextAt > currAt;
    }
  }
  return true;
}

/**
 * Pure config transition for persisting an updated or refreshed session cookie.
 * When `reason === "refresh"`, guards against resurrecting logged-out sites,
 * overwriting Bearer tokens, or regressing to older/equal cookies.
 * @param {any} storedConfig
 * @param {string} baseUrl
 * @param {string} nextCookie
 * @param {{ reason?: "login" | "refresh", username?: string, nowIso?: string }} [options]
 * @returns {{ changed: boolean, config: any }}
 */
export function applySiteCookieUpdate(
  storedConfig,
  baseUrl,
  nextCookie,
  { reason = "login", username, nowIso } = {},
) {
  const normalizedUrl = normalizeBaseUrl(baseUrl);
  const sites =
    storedConfig?.sites &&
    typeof storedConfig.sites === "object" &&
    !Array.isArray(storedConfig.sites)
      ? storedConfig.sites
      : {};
  const existing = Object.hasOwn(sites, normalizedUrl)
    ? sites[normalizedUrl]
    : null;
  if (reason === "refresh") {
    if (
      !existing ||
      existing.token?.trim() ||
      !existing.cookie?.trim() ||
      !isNewerSessionCookie(nextCookie, existing.cookie)
    ) {
      return { changed: false, config: storedConfig };
    }
  }
  const nextSites = {
    ...sites,
    [normalizedUrl]: {
      ...(existing ?? {}),
      cookie: nextCookie,
      ...(username ? { username } : {}),
      updatedAt: nowIso ?? new Date().toISOString(),
    },
  };
  return {
    changed: true,
    config: {
      sites: nextSites,
    },
  };
}

/**
 * Probe whether a base URL exposes the Blog Studio admin API before prompting for credentials.
 * Uses `GET /api/admin/posts` so login rate-limits are not consumed.
 * @param {string} rawUrl
 * @param {typeof globalThis.fetch} [fetchImpl]
 * @returns {Promise<{ ok: true, baseUrl: string }>}
 */
export async function probeSite(rawUrl, fetchImpl = globalThis.fetch) {
  const baseUrl = normalizeBaseUrl(rawUrl);
  let response;
  try {
    response = await fetchImpl(`${baseUrl}/api/admin/posts`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw Object.assign(
      new ApiError("NETWORK_ERROR", `无法连接到 ${baseUrl}: ${detail}`),
      { cause: error },
    );
  }
  if (response.status === 401 || response.ok) {
    return { ok: true, baseUrl };
  }
  throw new ApiError(
    "SERVER_ERROR",
    `站点返回异常状态 (${response.status})`,
    response.status,
  );
}

/**
 * Normalize and deduplicate a tag list.
 * @param {unknown[]} rawTags
 * @returns {string[]}
 */
function normalizeTags(rawTags) {
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  for (const raw of rawTags) {
    if (typeof raw !== "string") continue;
    const tag = raw.trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

function normalizeSlugInput(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "string") {
    throw new ApiError("VALIDATION_ERROR", "invalid slug", 400);
  }
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  if (!/^[a-z0-9][a-z0-9-]{0,127}$/.test(trimmed)) {
    throw new ApiError("VALIDATION_ERROR", `invalid slug "${trimmed}"`, 400);
  }
  return trimmed;
}

/**
 * Normalize an optional `excludeFromRss` boolean input.
 * @param {unknown} raw
 * @returns {boolean | undefined}
 */
function normalizeExcludeFromRssInput(raw) {
  if (raw === undefined) return undefined;
  if (raw === null) return false;
  if (typeof raw === "boolean") return raw;
  throw new ApiError("VALIDATION_ERROR", "invalid excludeFromRss", 400);
}

/**
 * Build a validated payload for `POST /api/admin/posts`.
 * @param {{
 *   title?: unknown,
 *   summary?: unknown,
 *   body?: unknown,
 *   status?: unknown,
 *   excludeFromRss?: unknown,
 *   tags?: unknown,
 *   slug?: unknown,
 *   publishedAt?: unknown,
 *   bibliography?: unknown,
 *   citationStyle?: unknown,
 * }} input
 * @returns {{
 *   title: string,
 *   summary: string,
 *   body: string,
 *   status: PostStatus,
 *   excludeFromRss?: boolean,
 *   tags: string[],
 *   slug?: string,
 *   publishedAt: string | null,
 *   bibliography?: string | null,
 *   citationStyle?: CitationStyle | null,
 * }}
 */
export function buildCreatePayload(input) {
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const rawBody = typeof input.body === "string" ? input.body : "";
  const summary = typeof input.summary === "string" ? input.summary.trim() : "";
  const slug = normalizeSlugInput(input.slug);
  const excludeFromRss = normalizeExcludeFromRssInput(input.excludeFromRss);
  const status = /** @type {PostStatus} */ (
    input.status === undefined || input.status === null ? "draft" : input.status
  );

  if (!POST_STATUSES.includes(status)) {
    throw new ApiError(
      "VALIDATION_ERROR",
      `invalid post status "${String(status)}"; expected one of ${POST_STATUSES.join(", ")}`,
      400,
    );
  }

  const embedOptions = /** @type {{ bibliography?: string | null, citationStyle?: CitationStyle | null }} */ ({});
  if (input.bibliography !== undefined) {
    embedOptions.bibliography = normalizeBibliographyInput(input.bibliography);
  }
  if (input.citationStyle !== undefined) {
    embedOptions.citationStyle = normalizeCitationStyleInput(
      input.citationStyle,
    );
  }
  const body = embedCitationFrontmatter(rawBody, embedOptions);

  if (isLivePostStatus(status)) {
    if (!title) {
      throw new ApiError("VALIDATION_ERROR", "title is required", 400);
    }
    if (!stripCitationFrontmatter(body).trim()) {
      throw new ApiError("VALIDATION_ERROR", "body is required", 400);
    }
  }

  const tags = Array.isArray(input.tags) ? normalizeTags(input.tags) : [];

  let publishedAt = /** @type {string | null} */ (null);
  if (typeof input.publishedAt === "string" && input.publishedAt.trim()) {
    const parsed = parseDateTimeInput(input.publishedAt);
    if (Number.isNaN(parsed.getTime())) {
      throw new ApiError(
        "VALIDATION_ERROR",
        `invalid publishedAt "${input.publishedAt}"`,
        400,
      );
    }
    if (isLivePostStatus(status)) {
      publishedAt = parsed.toISOString();
    }
  }

  return {
    title,
    summary,
    body,
    status,
    ...(excludeFromRss !== undefined ? { excludeFromRss } : {}),
    tags,
    ...(slug ? { slug } : {}),
    publishedAt,
    ...(input.sourceLocale !== undefined
      ? { sourceLocale: input.sourceLocale }
      : {}),
    ...(input.summarySource !== undefined
      ? { summarySource: input.summarySource }
      : {}),
    ...(input.translations !== undefined
      ? { translations: input.translations }
      : {}),
  };
}

/**
 * @param {unknown} raw
 * @returns {string | null}
 */
function normalizeBibliographyInput(raw) {
  if (raw === null) return null;
  if (typeof raw !== "string") {
    throw new ApiError("VALIDATION_ERROR", "invalid bibliography", 400);
  }
  const normalized = raw.replace(/\r\n?/g, "\n");
  return normalized.trim() ? normalized : null;
}

/**
 * @param {unknown} raw
 * @returns {CitationStyle | null}
 */
function normalizeCitationStyleInput(raw) {
  if (raw === null || raw === "") return null;
  if (typeof raw !== "string") {
    throw new ApiError("VALIDATION_ERROR", "invalid citationStyle", 400);
  }
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  if (!CITATION_STYLES.includes(/** @type {CitationStyle} */ (trimmed))) {
    throw new ApiError(
      "VALIDATION_ERROR",
      `invalid citationStyle "${trimmed}"; expected one of ${CITATION_STYLES.join(", ")}`,
      400,
    );
  }
  return /** @type {CitationStyle} */ (trimmed);
}

/**
 * Resolve updated tag array from base tags and replace/add/remove patch fields.
 * @param {string[] | undefined} existingTags
 * @param {{ tags?: string[], addTags?: string[], removeTags?: string[] }} patch
 * @returns {string[]}
 */
function mergeTagPatch(existingTags, patch) {
  const baseTags = Array.isArray(patch.tags)
    ? patch.tags
    : Array.isArray(existingTags)
      ? existingTags
      : [];
  const added = Array.isArray(patch.addTags) ? patch.addTags : [];
  const removedSet = new Set(
    Array.isArray(patch.removeTags)
      ? patch.removeTags.map((t) => t.trim()).filter(Boolean)
      : [],
  );
  return normalizeTags([...baseTags, ...added]).filter(
    (tag) => !removedSet.has(tag),
  );
}

/**
 * Resolve `publishedAt` for update/draft payloads while validating incoming timestamps.
 * @param {string | null | undefined} fallbackPublishedAt
 * @param {{ publishedAt?: string | null, hasPublishedAt?: boolean, clearPublishedAt?: boolean }} patch
 * @param {boolean} allowTimestamp
 * @returns {string | null}
 */
function resolveMergedPublishedAt(fallbackPublishedAt, patch, allowTimestamp) {
  if (!allowTimestamp || patch.clearPublishedAt) {
    return null;
  }
  if (patch.hasPublishedAt) {
    if (patch.publishedAt === null || patch.publishedAt === "") {
      return null;
    }
    const parsed = parseDateTimeInput(String(patch.publishedAt));
    if (Number.isNaN(parsed.getTime())) {
      throw new ApiError(
        "VALIDATION_ERROR",
        `invalid publishedAt "${String(patch.publishedAt)}"`,
        400,
      );
    }
    return parsed.toISOString();
  }
  return fallbackPublishedAt ?? null;
}

/**
 * Merge partial edits onto an existing post without dropping fields such as
 * `publishedAt` on partial updates of published articles.
 * @param {PostRecord} existing
 * @param {{
 *   title?: string,
 *   summary?: string,
 *   body?: string,
 *   status?: PostStatus | string,
 *   excludeFromRss?: boolean | null,
 *   tags?: string[],
 *   addTags?: string[],
 *   removeTags?: string[],
 *   slug?: string | null,
 *   publishedAt?: string | null,
 *   hasPublishedAt?: boolean,
 *   clearPublishedAt?: boolean,
 *   bibliography?: string | null,
 *   citationStyle?: CitationStyle | string | null,
 * }} [patch]
 * @returns {{
 *   title: string,
 *   summary: string,
 *   body: string,
 *   status: PostStatus,
 *   excludeFromRss?: boolean,
 *   tags: string[],
 *   slug?: string,
 *   publishedAt: string | null,
 *   bibliography?: string | null,
 *   citationStyle?: CitationStyle | null,
 * }}
 */
export function buildUpdatePayload(existing, patch = {}) {
  const title = (
    patch.title !== undefined ? patch.title : (existing.title ?? "")
  ).trim();
  const summary = (
    patch.summary !== undefined ? patch.summary : (existing.summary ?? "")
  ).trim();
  const status = /** @type {PostStatus} */ (
    patch.status !== undefined ? patch.status : existing.status
  );
  const excludeFromRss =
    patch.excludeFromRss !== undefined
      ? normalizeExcludeFromRssInput(patch.excludeFromRss)
      : existing.excludeFromRss === true
        ? true
        : undefined;

  if (!POST_STATUSES.includes(status)) {
    throw new ApiError(
      "VALIDATION_ERROR",
      `invalid post status "${String(status)}"; expected one of ${POST_STATUSES.join(", ")}`,
      400,
    );
  }

  const existingExt = extractCitationFrontmatter(existing.body ?? "");
  const existingBib =
    existingExt.bibliography ??
    (existing.bibliography !== undefined && existing.bibliography !== null
      ? normalizeBibliographyInput(existing.bibliography)
      : null);
  const existingStyle =
    existingExt.citationStyle ??
    (existing.citationStyle !== undefined && existing.citationStyle !== null
      ? normalizeCitationStyleInput(existing.citationStyle)
      : null);

  const patchExt =
    patch.body !== undefined ? extractCitationFrontmatter(patch.body) : null;
  const baseBody = patchExt ? patchExt.body : existingExt.body;

  const nextBib =
    patch.bibliography !== undefined
      ? normalizeBibliographyInput(patch.bibliography)
      : patchExt?.frontmatter !== null && patchExt
        ? patchExt.bibliography
        : existingBib;
  const nextStyle =
    patch.citationStyle !== undefined
      ? normalizeCitationStyleInput(patch.citationStyle)
      : patchExt?.frontmatter !== null && patchExt
        ? patchExt.citationStyle
        : existingStyle;

  const body = embedCitationFrontmatter(baseBody, {
    bibliography: nextBib,
    citationStyle: nextStyle,
  });

  if (isLivePostStatus(status)) {
    if (!title) {
      throw new ApiError("VALIDATION_ERROR", "title is required", 400);
    }
    if (!stripCitationFrontmatter(body).trim()) {
      throw new ApiError("VALIDATION_ERROR", "body is required", 400);
    }
  }

  const slug = patch.slug !== undefined ? normalizeSlugInput(patch.slug) : null;

  return {
    title,
    summary,
    body,
    status,
    ...(excludeFromRss !== undefined ? { excludeFromRss } : {}),
    tags: mergeTagPatch(existing.tags, patch),
    ...(slug ? { slug } : {}),
    publishedAt: resolveMergedPublishedAt(
      existing.publishedAt,
      patch,
      isLivePostStatus(status),
    ),
    ...(patch.sourceLocale !== undefined
      ? { sourceLocale: patch.sourceLocale }
      : {}),
    ...(patch.summarySource !== undefined
      ? { summarySource: patch.summarySource }
      : {}),
    ...(patch.translations !== undefined
      ? { translations: patch.translations }
      : {}),
  };
}

/**
 * Merge partial edits onto an existing post's active staged draft (if present)
 * or live fields when staging changes for `PUT /api/admin/posts/:id/draft`.
 * @param {PostRecord} existing
 * @param {{
 *   title?: string,
 *   summary?: string,
 *   body?: string,
 *   tags?: string[],
 *   addTags?: string[],
 *   removeTags?: string[],
 *   publishedAt?: string | null,
 *   hasPublishedAt?: boolean,
 *   clearPublishedAt?: boolean,
 *   bibliography?: string | null,
 *   citationStyle?: CitationStyle | string | null,
 * }} [patch]
 * @returns {{
 *   title: string,
 *   summary?: string,
 *   body: string,
 *   tags: string[],
 *   publishedAt: string | null,
 *   bibliography?: string | null,
 *   citationStyle?: CitationStyle | null,
 * }}
 */
export function buildDraftPayload(existing, patch = {}) {
  const staged =
    isLivePostStatus(existing.status) &&
    existing.draft &&
    typeof existing.draft === "object" &&
    !Array.isArray(existing.draft)
      ? existing.draft
      : null;
  const base = staged ?? existing;

  const title = (
    patch.title !== undefined ? patch.title : (base.title ?? "")
  ).trim();
  const hasSummary =
    patch.summary !== undefined ||
    (staged !== null && typeof staged.summary === "string");
  const summary = hasSummary
    ? String(
        patch.summary !== undefined
          ? (patch.summary ?? "")
          : (staged?.summary ?? ""),
      ).trim()
    : undefined;

  const baseExt = extractCitationFrontmatter(base.body ?? "");
  const baseBib =
    baseExt.bibliography ??
    (base.bibliography !== undefined && base.bibliography !== null
      ? normalizeBibliographyInput(base.bibliography)
      : null);
  const baseStyle =
    baseExt.citationStyle ??
    (base.citationStyle !== undefined && base.citationStyle !== null
      ? normalizeCitationStyleInput(base.citationStyle)
      : null);

  const patchExt =
    patch.body !== undefined ? extractCitationFrontmatter(patch.body) : null;
  const cleanBody = patchExt ? patchExt.body : baseExt.body;

  const nextBib =
    patch.bibliography !== undefined
      ? normalizeBibliographyInput(patch.bibliography)
      : patchExt?.frontmatter !== null && patchExt
        ? patchExt.bibliography
        : baseBib;
  const nextStyle =
    patch.citationStyle !== undefined
      ? normalizeCitationStyleInput(patch.citationStyle)
      : patchExt?.frontmatter !== null && patchExt
        ? patchExt.citationStyle
        : baseStyle;

  const body = embedCitationFrontmatter(cleanBody, {
    bibliography: nextBib,
    citationStyle: nextStyle,
  });
  const fallbackPublishedAt =
    base.publishedAt !== undefined ? base.publishedAt : existing.publishedAt;

  return {
    title,
    ...(summary !== undefined ? { summary } : {}),
    body,
    tags: mergeTagPatch(base.tags, patch),
    publishedAt: resolveMergedPublishedAt(fallbackPublishedAt, patch, true),
  };
}

/**
 * Extract the reference token from an id, slug, Base58 slug, `/blog/...` path, or full URL.
 * @param {string} rawRef
 * @returns {string}
 */
function normalizePostRef(rawRef) {
  let text = rawRef.trim();
  if (!text) return "";
  if (/^https?:\/\//i.test(text)) {
    try {
      text = new URL(text).pathname;
    } catch {
      return text;
    }
  }
  const pathMatch = /^(?:\/(?:zh|en))?\/blog\/([^/?#]+)/.exec(text);
  if (pathMatch?.[1]) return pathMatch[1];
  return text.replace(/^\/+|\/+$/g, "");
}

/**
 * Parse an error response body safely.
 * @param {Response} response
 * @returns {Promise<{ statusMessage?: string, message?: string }>}
 */
async function readErrorBody(response) {
  try {
    const text = await response.text();
    if (!text) return {};
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object"
      ? /** @type {{ statusMessage?: string, message?: string }} */ (parsed)
      : {};
  } catch {
    return {};
  }
}

/**
 * Map a failed HTTP status to a structured {@link ApiError}.
 * @param {number} status
 * @param {string} fallbackMessage
 * @param {{ statusMessage?: string, message?: string }} body
 * @returns {ApiError}
 */
function httpStatusToApiError(status, fallbackMessage, body) {
  const message = body.statusMessage || body.message || fallbackMessage;
  if (status === 401 || status === 403) {
    return new ApiError("UNAUTHORIZED", message, status);
  }
  if (status === 404) {
    return new ApiError("NOT_FOUND", message, status);
  }
  if (status === 429) {
    return new ApiError("RATE_LIMITED", message, status);
  }
  if (status === 400 || status === 409 || status === 413 || status === 415) {
    return new ApiError("VALIDATION_ERROR", message, status);
  }
  return new ApiError("SERVER_ERROR", message, status);
}

/**
 * Create an HTTP client for `/api/admin/*` endpoints.
 * @param {{
 *   baseUrl: string,
 *   token?: string,
 *   cookie?: string,
 *   username?: string,
 *   password?: string,
 *   fetchImpl?: typeof globalThis.fetch,
 *   onTokenUpdate?: (token: string, username: string) => void | Promise<void>,
 *   onCookieUpdate?: (cookie: string) => void | Promise<void>,
 *   onCookieRefresh?: (cookie: string) => void | Promise<void>,
 * }} config
 */
export function createPostsClient(config) {
  const baseUrl = config.baseUrl.replace(/\/+$/, "");
  const fetchImpl = config.fetchImpl ?? globalThis.fetch;
  const hasExplicitToken = Boolean(config.token?.trim());
  let token = config.token?.trim() || undefined;
  let cookie = config.cookie?.trim() || undefined;
  let username = config.username;
  let password = config.password;
  /** @type {{ cliVersion: string, minCliVersion: string, protocolVersion: number } | null} */
  let lastServerVersion = null;

  const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
  const LONG_REQUEST_TIMEOUT_MS = 120_000;

  /**
   * Perform a raw HTTP call without automatic auth injection.
   * @param {string} method
   * @param {string} endpoint
   * @param {{ body?: unknown, formData?: FormData, accept?: string, headers?: Record<string, string>, timeoutMs?: number, signal?: AbortSignal }} [opts]
   * @returns {Promise<Response>}
   */
  async function rawFetch(method, endpoint, opts = {}) {
    const url = `${baseUrl}${endpoint}`;
    /** @type {Record<string, string>} */
    const headers = {
      Accept: opts.accept ?? "application/json",
      ...(opts.headers ?? {}),
    };
    /** @type {BodyInit | undefined} */
    let requestBody;
    if (opts.formData) {
      requestBody = opts.formData;
    } else if (opts.body !== undefined) {
      headers["Content-Type"] = "application/json";
      requestBody = JSON.stringify(opts.body);
    }

    const timeoutMs = opts.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    const signal =
      opts.signal ??
      (timeoutMs > 0 && typeof AbortSignal?.timeout === "function"
        ? AbortSignal.timeout(timeoutMs)
        : undefined);

    try {
      return await fetchImpl(url, {
        method,
        headers,
        body: requestBody,
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new ApiError(
        "NETWORK_ERROR",
        `Request to ${url} failed: ${detail}`,
      );
    }
  }

  /**
   * Authenticate with username/password, preferring a stateless signed Bearer key
   * returned in JSON `token` and falling back to the legacy `admin_session` cookie.
   * @param {string} [user]
   * @param {string} [pass]
   * @returns {Promise<{ token?: string, cookie?: string, authType: "bearer" | "cookie", username: string, expiresAt?: string | null }>}
   */
  async function login(user = username ?? "admin", pass = password ?? "") {
    if (!pass) {
      throw new ApiError(
        "AUTH_REQUIRED",
        "Admin password is required to sign in",
        401,
      );
    }
    const response = await rawFetch("POST", "/api/admin/login", {
      body: { username: user, password: pass },
    });
    if (!response.ok) {
      const errBody = await readErrorBody(response);
      throw httpStatusToApiError(
        response.status,
        `Login failed with HTTP ${response.status}`,
        errBody,
      );
    }
    /** @type {Record<string, unknown> | null} */
    let body = null;
    try {
      const text = await response.text();
      if (text) {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          body = /** @type {Record<string, unknown>} */ (parsed);
        }
      }
    } catch {
      body = null;
    }
    const nextToken =
      typeof body?.token === "string" && body.token.trim()
        ? body.token.trim()
        : null;
    const nextCookie = extractAdminSessionCookie(response);
    if (nextToken) {
      token = nextToken;
      cookie = undefined;
      username = user;
      password = pass;
      await config.onTokenUpdate?.(nextToken, user);
      const expiresAt =
        body?.expiresAt === null || typeof body?.expiresAt === "string"
          ? body.expiresAt
          : null;
      return {
        token: nextToken,
        ...(nextCookie ? { cookie: nextCookie } : {}),
        authType: "bearer",
        username: user,
        expiresAt,
      };
    }
    if (!nextCookie) {
      throw new ApiError(
        "SERVER_ERROR",
        "Login succeeded but server did not return an auth token or admin_session cookie",
        response.status,
      );
    }
    cookie = nextCookie;
    username = user;
    password = pass;
    token = undefined;
    await config.onCookieUpdate?.(nextCookie);
    return { cookie: nextCookie, authType: "cookie", username: user };
  }

  /**
   * Execute an authenticated request against an `/api/admin/*` route and return
   * parsed data alongside response metadata (including optional 304 handling).
   * @template T
   * @param {string} method
   * @param {string} endpoint
   * @param {{ body?: unknown, formData?: FormData, accept?: string, headers?: Record<string, string>, ifNoneMatch?: string | null, allowNotModified?: boolean, timeoutMs?: number, responseType?: "json" | "buffer", retryAuth?: boolean }} [opts]
   * @returns {Promise<{ notModified: boolean, etag: string | null, data: T | null }>}
   */
  async function requestWithMeta(method, endpoint, opts = {}) {
    const retryAuth = opts.retryAuth ?? true;
    /** @type {Record<string, string>} */
    const authHeaders = { ...(opts.headers ?? {}) };
    if (opts.ifNoneMatch) {
      authHeaders["If-None-Match"] = opts.ifNoneMatch;
    }
    if (token) {
      authHeaders.Authorization = `Bearer ${token}`;
    } else if (cookie) {
      authHeaders.Cookie = `admin_session=${cookie}`;
    } else if (username && password) {
      await login(username, password);
      if (token) {
        authHeaders.Authorization = `Bearer ${token}`;
      } else if (cookie) {
        authHeaders.Cookie = `admin_session=${cookie}`;
      }
    } else {
      throw new ApiError(
        "AUTH_REQUIRED",
        `No credentials configured for ${baseUrl}. Run "${CLI_NAME} login --url ${baseUrl}" or pass --token.`,
        401,
      );
    }

    const response = await rawFetch(method, endpoint, {
      body: opts.body,
      formData: opts.formData,
      accept: opts.accept,
      headers: authHeaders,
      timeoutMs: opts.timeoutMs,
    });

    if (
      response.status === 401 &&
      !hasExplicitToken &&
      retryAuth &&
      username &&
      password
    ) {
      token = undefined;
      cookie = undefined;
      await login(username, password);
      return requestWithMeta(method, endpoint, {
        ...opts,
        retryAuth: false,
      });
    }

    const isNotModified =
      Boolean(opts.allowNotModified) && response.status === 304;
    if (!isNotModified && !response.ok) {
      const errBody = await readErrorBody(response);
      throw httpStatusToApiError(
        response.status,
        `HTTP ${response.status} ${response.statusText || "error"}`,
        errBody,
      );
    }

    if (!token) {
      const refreshedCookie = extractAdminSessionCookie(response);
      if (refreshedCookie && isNewerSessionCookie(refreshedCookie, cookie)) {
        cookie = refreshedCookie;
        try {
          if (typeof config.onCookieRefresh === "function") {
            await config.onCookieRefresh(refreshedCookie);
          } else {
            await config.onCookieUpdate?.(refreshedCookie);
          }
        } catch {
          // Refresh persistence is best-effort; never fail a succeeded request
        }
      }
    }

    const headerCliVersion = readProtocolHeader(response.headers, "cli-version");
    if (headerCliVersion) {
      const headerMinCli = readProtocolHeader(
        response.headers,
        "min-cli-version",
      );
      const headerProtoRaw = readProtocolHeader(
        response.headers,
        "protocol-version",
      );
      const parsedProto = Number.parseInt(headerProtoRaw ?? "", 10);
      lastServerVersion = {
        cliVersion: headerCliVersion,
        minCliVersion: headerMinCli || "1.0.0",
        protocolVersion:
          Number.isFinite(parsedProto) && parsedProto >= 1 ? parsedProto : 1,
      };
    }

    const etag = response.headers?.get?.("etag") ?? null;
    if (isNotModified) {
      return { notModified: true, etag, data: null };
    }

    if (opts.responseType === "buffer") {
      const buffer = Buffer.from(await response.arrayBuffer());
      return {
        notModified: false,
        etag,
        data: /** @type {T} */ ({
          buffer,
          contentType: response.headers?.get?.("content-type") ?? "",
        }),
      };
    }

    const text = await response.text();
    return {
      notModified: false,
      etag,
      data: /** @type {T} */ (text ? JSON.parse(text) : null),
    };
  }

  /**
   * Execute an authenticated request against an `/api/admin/*` route.
   * @template T
   * @param {string} method
   * @param {string} endpoint
   * @param {{ body?: unknown, formData?: FormData, accept?: string, timeoutMs?: number, responseType?: "json" | "buffer", retryAuth?: boolean }} [opts]
   * @returns {Promise<T>}
   */
  async function request(method, endpoint, opts = {}) {
    const res = await requestWithMeta(method, endpoint, opts);
    return /** @type {T} */ (res.data);
  }

  return {
    baseUrl,
    authType() {
      if (token) return "bearer";
      if (cookie) return "cookie";
      if (username && password) return "credentials";
      return "none";
    },
    serverVersionInfo() {
      return lastServerVersion ? { ...lastServerVersion } : null;
    },
    /**
     * Fetch the remote site's CLI & Skill manifest.
     * @returns {Promise<{
     *   version: string,
     *   protocolVersion: number,
     *   minCliVersion: string,
     *   features?: { posts: boolean, comments: boolean, links: boolean },
     *   capabilities: string[],
     *   bundleSha256: string,
     *   skillSha256: string,
     *   files: Array<{ path: string, sha256: string, size: number, executable: boolean }>,
     * }>}
     */
    getCliManifest() {
      return request("GET", "/api/admin/cli/manifest");
    },
    /**
     * Fetch the verified remote CLI & Skill bundle payload.
     * @returns {Promise<{
     *   version: string,
     *   protocolVersion: number,
     *   minCliVersion: string,
     *   capabilities: string[],
     *   bundleSha256: string,
     *   skillSha256: string,
     *   files: Array<{ path: string, sha256: string, size: number, executable: boolean, contentBase64: string }>,
     * }>}
     */
    getCliBundle() {
      return request("GET", "/api/admin/cli/bundle");
    },
    login,
    async logout() {
      if (cookie) {
        await rawFetch("POST", "/api/admin/logout", {
          headers: { Cookie: `admin_session=${cookie}` },
        }).catch(() => {});
      }
      cookie = undefined;
      token = undefined;
    },
    /**
     * @param {{ summary?: boolean }} [options]
     * @returns {Promise<PostRecord[]>}
     */
    listPosts(options = {}) {
      const qs = options?.summary ? "?fields=summary" : "";
      return request("GET", `/api/admin/posts${qs}`);
    },
    /**
     * Fetch admin posts (optionally lightweight summary) with ETag / 304 support.
     * @param {{ summary?: boolean, ifNoneMatch?: string | null }} [options]
     * @returns {Promise<{ notModified: boolean, etag: string | null, posts: PostRecord[] | null }>}
     */
    async listPostsWithMeta(options = {}) {
      const qs = options?.summary ? "?fields=summary" : "";
      const res = await requestWithMeta("GET", `/api/admin/posts${qs}`, {
        ifNoneMatch: options?.ifNoneMatch ?? null,
        allowNotModified: true,
      });
      return {
        notModified: res.notModified,
        etag: res.etag,
        posts: res.notModified
          ? null
          : Array.isArray(res.data)
            ? /** @type {PostRecord[]} */ (res.data)
            : [],
      };
    },
    /**
     * @param {string} id
     * @returns {Promise<PostRecord>}
     */
    getPost(id) {
      return request("GET", `/api/admin/posts/${encodeURIComponent(id)}`);
    },
    /**
     * Resolve a post by 24-hex ObjectId, Base58 slug/URL, full slug, or unique slug/id prefix.
     * @param {string} ref
     * @param {PostRecord[]} [cachedPosts]
     * @returns {Promise<PostRecord>}
     */
    async resolvePost(ref, cachedPosts) {
      const target = normalizePostRef(ref);
      if (!target) {
        throw new ApiError("USAGE_ERROR", "Post reference is required", 400);
      }
      if (isObjectId(target)) {
        return this.getPost(target);
      }
      const prefix = target.split("-", 1)[0] ?? target;
      const decoded = decodePostId(prefix);
      if (decoded) {
        return this.getPost(decoded);
      }

      const posts = cachedPosts ?? (await this.listPosts());
      const exact = posts.find((post) => post.slug === target);
      if (exact) {
        if (exact.body !== undefined) return exact;
        if (exact.id) return this.getPost(exact.id);
      }

      const matches = posts.filter(
        (post) =>
          post.slug.startsWith(target) ||
          (typeof post.id === "string" && post.id.startsWith(target)),
      );
      if (matches.length === 1 && matches[0]) {
        const hit = matches[0];
        if (hit.body !== undefined) return hit;
        if (hit.id) return this.getPost(hit.id);
      }
      if (matches.length > 1) {
        throw new ApiError(
          "AMBIGUOUS_REF",
          `Post reference "${ref}" matched ${matches.length} posts: ${matches
            .slice(0, 5)
            .map((p) => `${p.slug} (${p.id})`)
            .join(", ")}`,
          409,
          {
            matches: matches.map((p) => ({
              id: p.id,
              slug: p.slug,
              title: p.title,
            })),
          },
        );
      }
      throw new ApiError("NOT_FOUND", `Post "${ref}" not found`, 404);
    },
    /**
     * @param {ReturnType<typeof buildCreatePayload>} payload
     * @returns {Promise<PostRecord>}
     */
    createPost(payload) {
      return request("POST", "/api/admin/posts", { body: payload });
    },
    /**
     * @param {string} id
     * @param {ReturnType<typeof buildUpdatePayload>} payload
     * @returns {Promise<PostRecord>}
     */
    updatePost(id, payload) {
      return request("PUT", `/api/admin/posts/${encodeURIComponent(id)}`, {
        body: payload,
      });
    },
    /**
     * @param {string} id
     * @param {{
     *   title?: string,
     *   summary?: string,
     *   body?: string,
     *   tags?: string[],
     *   publishedAt?: string | null,
     * }} payload
     * @returns {Promise<PostRecord>}
     */
    savePostDraft(id, payload) {
      return request(
        "PUT",
        `/api/admin/posts/${encodeURIComponent(id)}/draft`,
        { body: payload },
      );
    },
    /**
     * @param {string} id
     * @returns {Promise<PostRecord>}
     */
    discardPostDraft(id) {
      return request(
        "DELETE",
        `/api/admin/posts/${encodeURIComponent(id)}/draft`,
      );
    },
    /**
     * @param {string} id
     * @returns {Promise<{ ok: boolean, id: string, status: string, updatedAt: string }>}
     */
    archivePost(id) {
      return request("DELETE", `/api/admin/posts/${encodeURIComponent(id)}`);
    },
    /**
     * @param {string} id
     * @param {Record<string, unknown>} payload
     * @returns {Promise<PostRecord>}
     */
    updatePostTranslations(id, payload) {
      return request(
        "PUT",
        `/api/admin/posts/${encodeURIComponent(id)}/translations`,
        { body: payload },
      );
    },
    /**
     * Validate and upload an image to `/api/admin/upload`.
     * @param {string} filePath
     * @param {{ buffer?: Buffer | Uint8Array, filename?: string }} [override]
     * @returns {Promise<{ url: string }>}
     */
    async uploadImage(filePath, override = {}) {
      let buf;
      if (override.buffer !== undefined) {
        buf = Buffer.isBuffer(override.buffer)
          ? override.buffer
          : Buffer.from(override.buffer);
      } else {
        try {
          buf = await readFile(filePath);
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          throw new ApiError(
            "VALIDATION_ERROR",
            `Cannot read image file "${filePath}": ${detail}`,
            400,
          );
        }
      }

      if (buf.length === 0) {
        throw new ApiError(
          "VALIDATION_ERROR",
          `Image file "${filePath}" is empty`,
          400,
        );
      }
      if (buf.length > MAX_IMAGE_BYTES) {
        throw new ApiError(
          "VALIDATION_ERROR",
          `Image "${filePath}" is ${buf.length} bytes (max ${MAX_IMAGE_BYTES} bytes)`,
          413,
        );
      }

      const mime = detectImageMime(buf);
      if (!mime) {
        throw new ApiError(
          "VALIDATION_ERROR",
          `Unsupported image format for "${filePath}" (expected PNG, JPEG, GIF, or WebP)`,
          415,
        );
      }

      const filename = override.filename ?? path.basename(filePath);
      const form = new FormData();
      form.append(
        "file",
        new Blob([new Uint8Array(buf)], { type: mime }),
        filename,
      );
      return request("POST", "/api/admin/upload", {
        formData: form,
        timeoutMs: LONG_REQUEST_TIMEOUT_MS,
      });
    },
    /**
     * @param {{ page?: number, status?: string }} [query]
     * @returns {Promise<{
     *   items: Record<string, unknown>[],
     *   mode: "pending" | "all",
     *   page: number,
     *   pageSize: number,
     *   total: number,
     *   totalPages: number,
     *   labels: (string | null)[],
     * }>}
     */
    listComments(query = {}) {
      const page = query.page ?? 1;
      const status =
        typeof query.status === "string" && query.status.trim()
          ? `&status=${encodeURIComponent(query.status.trim())}`
          : "";
      return request(
        "GET",
        `/api/admin/comments?page=${encodeURIComponent(String(page))}${status}`,
      );
    },
    /**
     * @param {string} id
     * @param {{ status: string, reply?: string }} payload
     * @returns {Promise<{
     *   ok: boolean,
     *   status: string,
     *   replied: boolean,
     *   cascadedCount?: number,
     *   addedRules?: { kind: string, value: string }[],
     * }>}
     */
    moderateComment(id, payload) {
      return request("PATCH", `/api/admin/comments/${encodeURIComponent(id)}`, {
        body: payload,
      });
    },
    /** @returns {Promise<Record<string, unknown>[]>} */
    listCommentSpamRules() {
      return request("GET", "/api/admin/comment-spam-rules");
    },
    /**
     * @param {{ kind: "email" | "domain", value: string, applyExisting?: boolean }} payload
     * @returns {Promise<{ ok: boolean, rule: Record<string, unknown>, cascadedCount: number }>}
     */
    createCommentSpamRule(payload) {
      return request("POST", "/api/admin/comment-spam-rules", {
        body: payload,
      });
    },
    /**
     * @param {string} id
     * @returns {Promise<{ ok: boolean, id: string }>}
     */
    deleteCommentSpamRule(id) {
      return request(
        "DELETE",
        `/api/admin/comment-spam-rules/${encodeURIComponent(id)}`,
      );
    },
    /** @returns {Promise<Record<string, unknown>[]>} */
    listLinks() {
      return request("GET", "/api/admin/links");
    },
    /**
     * @param {Record<string, unknown>} payload
     * @returns {Promise<Record<string, unknown>>}
     */
    createLink(payload) {
      return request("POST", "/api/admin/links", { body: payload });
    },
    /**
     * @param {string} id
     * @param {Record<string, unknown>} payload
     * @returns {Promise<Record<string, unknown>>}
     */
    updateLink(id, payload) {
      return request("PUT", `/api/admin/links/${encodeURIComponent(id)}`, {
        body: payload,
      });
    },
    /**
     * @param {string} id
     * @returns {Promise<{ ok: boolean }>}
     */
    deleteLink(id) {
      return request("DELETE", `/api/admin/links/${encodeURIComponent(id)}`);
    },
    /** @returns {Promise<Record<string, unknown>>} */
    listBackups() {
      return request("GET", "/api/admin/backups");
    },
    /** @returns {Promise<{ ok: boolean, backup: Record<string, unknown> }>} */
    createBackup() {
      return request("POST", "/api/admin/backups", {
        timeoutMs: LONG_REQUEST_TIMEOUT_MS,
      });
    },
    /**
     * Download a gzipped backup archive buffer.
     * @param {string} name
     * @returns {Promise<{ buffer: Buffer, contentType: string }>}
     */
    downloadBackup(name) {
      return request("GET", `/api/admin/backups/${encodeURIComponent(name)}`, {
        responseType: "buffer",
        accept: "application/gzip, application/octet-stream, */*",
        timeoutMs: LONG_REQUEST_TIMEOUT_MS,
      });
    },
    /**
     * @param {string} name
     * @returns {Promise<{ ok: boolean, name: string, key: string }>}
     */
    deleteBackup(name) {
      return request(
        "DELETE",
        `/api/admin/backups/${encodeURIComponent(name)}`,
      );
    },
    /**
     * @param {string} name
     * @param {{ confirm?: boolean, dryRun?: boolean }} payload
     * @returns {Promise<Record<string, unknown>>}
     */
    restoreBackup(name, payload) {
      return request(
        "POST",
        `/api/admin/backups/${encodeURIComponent(name)}/restore`,
        { body: payload, timeoutMs: LONG_REQUEST_TIMEOUT_MS },
      );
    },
  };
}

/**
 * Verify admin connectivity and credentials without requiring `posts` to be enabled.
 * Prefers `/api/admin/cli/manifest` (which reports server `features`) and falls back cleanly
 * for older servers where manifest returns 404.
 * @param {ReturnType<typeof createPostsClient>} client
 * @param {{
 *   featureOverrides?: Partial<Record<"posts" | "comments" | "links", boolean>> | null,
 *   includePostCount?: boolean,
 * }} [options]
 * @returns {Promise<{
 *   ok: true,
 *   manifest: Awaited<ReturnType<ReturnType<typeof createPostsClient>["getCliManifest"]>> | null,
 *   detectedFeatures: Partial<Record<"posts" | "comments" | "links", boolean>> | null,
 *   features: { posts: boolean, comments: boolean, links: boolean },
 *   postCount: number | null,
 * }>}
 */
export async function verifyAdminConnection(
  client,
  { featureOverrides, includePostCount = true } = {},
) {
  if (
    /** @type {any} */ (client)?.provider === "wechat" &&
    typeof (/** @type {any} */ (client)?.verifyConnection) === "function"
  ) {
    const verified = await /** @type {any} */ (client).verifyConnection();
    const detectedFeatures = verified?.detectedFeatures ?? {
      ...WECHAT_SITE_FEATURES,
    };
    return {
      ok: true,
      manifest: null,
      detectedFeatures,
      features: resolveEffectiveSiteFeatures(detectedFeatures, featureOverrides),
      postCount:
        typeof verified?.postCount === "number" ? verified.postCount : null,
    };
  }
  /** @type {Awaited<ReturnType<typeof client.getCliManifest>>} */
  let manifest;
  try {
    manifest = await client.getCliManifest();
  } catch (error) {
    if (!(
      error instanceof ApiError &&
      (error.code === "NOT_FOUND" || error.status === 404)
    )) {
      throw error;
    }
    const features = resolveEffectiveSiteFeatures(undefined, featureOverrides);
    /** @type {number | null} */
    let postCount = null;
    if (features.posts) {
      const posts = await client.listPosts({ summary: true });
      postCount = posts.length;
    } else if (features.links) {
      await client.listLinks();
    } else if (features.comments) {
      await client.listComments({ page: 1 });
    } else {
      await client.listPosts({ summary: true });
    }
    return {
      ok: true,
      manifest: null,
      detectedFeatures: null,
      features,
      postCount,
    };
  }

  let detectedFeatures = extractManifestFeatures(manifest) ?? null;
  let features = resolveEffectiveSiteFeatures(
    detectedFeatures,
    featureOverrides,
  );
  const rawManifestCount = /** @type {any} */ (manifest)?.postCount;
  const manifestPostCount =
    typeof rawManifestCount === "number" &&
    Number.isFinite(rawManifestCount) &&
    rawManifestCount >= 0
      ? rawManifestCount
      : null;
  /** @type {number | null} */
  let postCount = manifestPostCount;
  if (manifestPostCount === null && includePostCount && features.posts) {
    try {
      const posts = await client.listPosts({ summary: true });
      postCount = posts.length;
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.code === "NOT_FOUND" || error.status === 404)
      ) {
        detectedFeatures = { ...(detectedFeatures ?? {}), posts: false };
        features = resolveEffectiveSiteFeatures(
          detectedFeatures,
          featureOverrides,
        );
        postCount = null;
      } else {
        throw error;
      }
    }
  }

  return {
    ok: true,
    manifest,
    detectedFeatures,
    features,
    postCount,
  };
}
