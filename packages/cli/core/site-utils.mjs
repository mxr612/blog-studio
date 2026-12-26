import { CLI_NAME } from "./brand.mjs";

/**
 * Pure multi-site URL normalization, alias validation, lookup, and immutable
 * config helpers shared by the CLI, Electron main process, and Studio renderer.
 * Must stay free of Node built-in imports so Vite can bundle it for browser views.
 */

/** @typedef {import("./config.mjs").SiteCredentials} SiteCredentials */
/** @typedef {import("./config.mjs").StoredCliConfig} StoredCliConfig */

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export const SITE_ALIAS_MAX_LENGTH = 40;

export const SITE_ALIAS_PATTERN = /^[^\p{Cc}\s-][^\p{Cc}]*$/u;

/** @type {readonly ["blog-studio", "wechat"]} */
export const SITE_PROVIDERS = Object.freeze(["blog-studio", "wechat"]);

/** @type {ReadonlyArray<{ id: "classic" | "lapis" | "warm" | "minimal" | "academic", label: string, description: string, accentColor: string }>} */
export const WECHAT_THEMES = Object.freeze([
  Object.freeze({
    id: "classic",
    label: "默认经典",
    description: "微信绿主色，清晰留白，适合日常长文与随笔",
    accentColor: "#07c160",
  }),
  Object.freeze({
    id: "lapis",
    label: "青金科技",
    description: "冷峻深蓝标题与高对比代码块，适合技术解析",
    accentColor: "#2563eb",
  }),
  Object.freeze({
    id: "warm",
    label: "暖纸书摘",
    description: "温润赤陶配色与书卷引用，适合专栏与书评",
    accentColor: "#9a4d2c",
  }),
  Object.freeze({
    id: "minimal",
    label: "极简黑白",
    description: "克制留白与细线分割，突出正文阅读体验",
    accentColor: "#18181b",
  }),
  Object.freeze({
    id: "academic",
    label: "学术论文",
    description: "严谨藏青体系与文献区排版，适合研究笔记",
    accentColor: "#1e3a5f",
  }),
]);

export const WECHAT_THEME_IDS = Object.freeze(
  WECHAT_THEMES.map((theme) => theme.id),
);

export const WECHAT_LIMITS = Object.freeze({
  titleMaxChars: 32,
  authorMaxChars: 16,
  digestMaxChars: 120,
  contentMaxChars: 20000,
  contentMaxBytes: 1024 * 1024,
  maxArticlesPerBundle: 8,
});

/**
 * True when a WeChat post ID represents a published, pending-publish, or
 * mass-sent item rather than a mutable draft.
 * @param {unknown} postId
 * @returns {boolean}
 */
export function isPublishedWechatPostId(postId) {
  return /^(?:pub:|pub-pending:|mass:)/.test(String(postId ?? "").trim());
}

/**
 * Parse a single or multi-article composite WeChat post ID.
 * Formats:
 * - `draft:<mediaId>#<index>`
 * - `pub:<articleId>#<index>` or `pub:<articleId>`
 * - `pub-pending:<publishId>#<index>` or `pub-pending:<publishId>`
 * - `mass:<msgId>#<index>` or `mass:<msgId>`
 * - `<mediaId>` (plain single-article draft)
 * @param {unknown} rawId
 * @returns {{ kind: "draft" | "published" | "pending" | "mass", baseId: string, articleIndex: number, isComposite: boolean }}
 */
export function parseWechatCompositePostId(rawId) {
  const target = String(rawId ?? "").trim();
  const hashIdx = target.lastIndexOf("#");
  let body = target;
  let articleIndex = 0;
  let hasIndex = false;
  if (hashIdx > 0) {
    const suffix = target.slice(hashIdx + 1);
    if (/^\d+$/.test(suffix)) {
      const parsed = Number.parseInt(suffix, 10);
      if (Number.isInteger(parsed) && parsed >= 0) {
        body = target.slice(0, hashIdx);
        articleIndex = parsed;
        hasIndex = true;
      }
    }
  }
  if (body.startsWith("pub:")) {
    return {
      kind: "published",
      baseId: body.slice(4),
      articleIndex,
      isComposite: hasIndex,
    };
  }
  if (body.startsWith("pub-pending:")) {
    return {
      kind: "pending",
      baseId: body.slice("pub-pending:".length),
      articleIndex,
      isComposite: hasIndex,
    };
  }
  if (body.startsWith("mass:")) {
    return {
      kind: "mass",
      baseId: body.slice("mass:".length),
      articleIndex,
      isComposite: hasIndex,
    };
  }
  if (body.startsWith("draft:")) {
    return {
      kind: "draft",
      baseId: body.slice("draft:".length),
      articleIndex,
      isComposite: hasIndex,
    };
  }
  return {
    kind: "draft",
    baseId: body,
    articleIndex,
    isComposite: hasIndex,
  };
}

/**
 * Format a WeChat draft post ID, preserving plain `<mediaId>` for single-article drafts.
 * @param {string} mediaId
 * @param {number} [articleIndex]
 * @param {number} [articleCount]
 * @returns {string}
 */
export function formatWechatDraftPostId(
  mediaId,
  articleIndex = 0,
  articleCount = 1,
) {
  const base = String(mediaId ?? "").trim();
  if (!base) return "";
  if (articleCount > 1) {
    return `draft:${base}#${Math.max(0, Math.floor(articleIndex))}`;
  }
  return base;
}

/**
 * Format a WeChat published post ID, preserving `pub:<articleId>` for single-article items.
 * @param {string} articleId
 * @param {number} [articleIndex]
 * @param {number} [articleCount]
 * @returns {string}
 */
export function formatWechatPublishedPostId(
  articleId,
  articleIndex = 0,
  articleCount = 1,
) {
  const base = String(articleId ?? "").trim();
  if (!base) return "";
  if (articleCount > 1) {
    return `pub:${base}#${Math.max(0, Math.floor(articleIndex))}`;
  }
  return `pub:${base}`;
}

/**
 * Format a normalized coordinate with up to 6 decimal places, trimming trailing zeros.
 * @param {number} value
 * @returns {string}
 */
function formatCropCoord(value) {
  const clamped = Math.min(1, Math.max(0, value));
  const fixed = clamped.toFixed(6).replace(/\.?0+$/, "");
  return fixed === "" || fixed === "-0" ? "0" : fixed;
}

/**
 * Parse a WeChat normalized cover crop spec (`"x1_y1_x2_y2"`).
 * @param {unknown} raw
 * @returns {{ x1: number, y1: number, x2: number, y2: number } | null}
 */
export function parseWechatCropSpec(raw) {
  if (typeof raw !== "string") return null;
  const parts = raw.trim().split("_");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (p === "" ? Number.NaN : Number(p)));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  const [x1, y1, x2, y2] = /** @type {[number, number, number, number]} */ (nums);
  if (x1 < 0 || y1 < 0 || x2 > 1 || y2 > 1 || x1 >= x2 || y1 >= y2) {
    return null;
  }
  return { x1, y1, x2, y2 };
}

/**
 * Validate and normalize a WeChat cover crop spec (`"x1_y1_x2_y2"`).
 * Returns `""` when empty or invalid.
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeWechatCropSpec(raw) {
  const parsed = parseWechatCropSpec(raw);
  if (!parsed) return "";
  return `${formatCropCoord(parsed.x1)}_${formatCropCoord(parsed.y1)}_${formatCropCoord(parsed.x2)}_${formatCropCoord(parsed.y2)}`;
}

/**
 * Compute a centered normalized crop box for a target width/height aspect ratio (e.g. `2.35` or `1`).
 * @param {number} imgWidth
 * @param {number} imgHeight
 * @param {number} targetAspect
 * @returns {string}
 */
export function computeCenteredCropSpec(imgWidth, imgHeight, targetAspect) {
  if (
    !Number.isFinite(imgWidth) ||
    !Number.isFinite(imgHeight) ||
    !Number.isFinite(targetAspect) ||
    imgWidth <= 0 ||
    imgHeight <= 0 ||
    targetAspect <= 0
  ) {
    return "";
  }
  const srcAspect = imgWidth / imgHeight;
  let x1 = 0;
  let y1 = 0;
  let x2 = 1;
  let y2 = 1;
  if (srcAspect > targetAspect) {
    const fracW = targetAspect / srcAspect;
    x1 = (1 - fracW) / 2;
    x2 = x1 + fracW;
  } else if (srcAspect < targetAspect) {
    const fracH = srcAspect / targetAspect;
    y1 = (1 - fracH) / 2;
    y2 = y1 + fracH;
  }
  return normalizeWechatCropSpec(
    `${formatCropCoord(x1)}_${formatCropCoord(y1)}_${formatCropCoord(x2)}_${formatCropCoord(y2)}`,
  );
}

/**
 * Extract normalized `2.35:1` and `1:1` crop specs from WeChat `cover_info.crop_percent_list`.
 * @param {any} coverInfo
 * @returns {{ coverCrop235_1?: string, coverCrop1_1?: string }}
 */
export function extractCropSpecsFromCoverInfo(coverInfo) {
  const list = Array.isArray(coverInfo?.crop_percent_list)
    ? coverInfo.crop_percent_list
    : [];
  /** @type {{ coverCrop235_1?: string, coverCrop1_1?: string }} */
  const out = {};
  for (const item of list) {
    const ratio = String(item?.ratio ?? "").trim();
    const spec = normalizeWechatCropSpec(
      `${item?.x1}_${item?.y1}_${item?.x2}_${item?.y2}`,
    );
    if (!spec) continue;
    if (ratio === "2.35_1") {
      out.coverCrop235_1 = spec;
    } else if (ratio === "1_1") {
      out.coverCrop1_1 = spec;
    }
  }
  return out;
}

/** @type {readonly ["posts", "comments", "links"]} */
export const SITE_FEATURE_KEYS = Object.freeze(["posts", "comments", "links"]);

/** @type {Readonly<{ posts: boolean, comments: boolean, links: boolean }>} */
export const DEFAULT_SITE_FEATURES = Object.freeze({
  posts: true,
  comments: true,
  links: true,
});

/** @type {Readonly<{ posts: boolean, comments: boolean, links: boolean }>} */
export const WECHAT_SITE_FEATURES = Object.freeze({
  posts: true,
  comments: false,
  links: false,
});

const WECHAT_ACCOUNT_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/i;

const SITE_FEATURE_KEY_SET = new Set(SITE_FEATURE_KEYS);

/**
 * Create an Error annotated with structured `code` and HTTP-like `status`.
 * @param {string} message
 * @param {string} code
 * @param {number} status
 * @returns {Error & { code: string, status: number }}
 */
function taggedError(message, code, status) {
  return /** @type {Error & { code: string, status: number }} */ (
    Object.assign(new Error(message), { code, status })
  );
}

/**
 * True when a site URL uses the synthetic `wechat://` scheme.
 * @param {unknown} raw
 * @returns {boolean}
 */
export function isWechatSiteUrl(raw) {
  return typeof raw === "string" && /^wechat:\/\//i.test(raw.trim());
}

/**
 * Validate and normalize a WeChat Official Account identifier or `wechat://<id>` URL.
 * @param {string} rawOrAccountId
 * @returns {string}
 */
export function normalizeWechatSiteUrl(rawOrAccountId) {
  const input =
    typeof rawOrAccountId === "string" ? rawOrAccountId.trim() : "";
  if (!input) {
    throw taggedError(
      "WeChat account identifier cannot be empty",
      "VALIDATION_ERROR",
      400,
    );
  }
  const stripped = input
    .replace(/^wechat:\/\//i, "")
    .replace(/\/+$/, "");
  if (!WECHAT_ACCOUNT_ID_PATTERN.test(stripped)) {
    throw taggedError(
      `Invalid WeChat account identifier: ${rawOrAccountId}`,
      "VALIDATION_ERROR",
      400,
    );
  }
  return `wechat://${stripped.toLowerCase()}`;
}

/**
 * Determine the site provider (`"blog-studio"` or `"wechat"`).
 * @param {string} url
 * @param {SiteCredentials | null | undefined} [creds]
 * @returns {"blog-studio" | "wechat"}
 */
export function siteProviderOf(url, creds) {
  if (creds?.provider === "wechat" || isWechatSiteUrl(url)) {
    return "wechat";
  }
  return "blog-studio";
}

/**
 * Normalize a WeChat theme id, falling back to `"classic"`.
 * @param {unknown} raw
 * @returns {"classic" | "lapis" | "warm" | "minimal" | "academic"}
 */
export function normalizeWechatThemeId(raw) {
  const token = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (WECHAT_THEME_IDS.includes(/** @type {any} */ (token))) {
    return /** @type {"classic" | "lapis" | "warm" | "minimal" | "academic"} */ (
      token
    );
  }
  return "classic";
}

/**
 * Validate and normalize a WeChat Official Account configuration object.
 * @param {unknown} raw
 * @returns {Record<string, any> | undefined}
 */
export function normalizeWechatConfig(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const obj = /** @type {Record<string, unknown>} */ (raw);
  const str = (/** @type {unknown} */ v) =>
    typeof v === "string" ? v.trim() : "";

  const appId = str(obj.appId);
  const appSecret = str(obj.appSecret);
  const webToken = str(obj.webToken);
  const webCookie = str(obj.webCookie);
  const rawAuthMode = str(obj.authMode).toLowerCase();
  /** @type {"openapi" | "web"} */
  const authMode =
    rawAuthMode === "web" || rawAuthMode === "openapi"
      ? rawAuthMode
      : webToken || webCookie
        ? "web"
        : "openapi";

  /** @type {Record<string, any>} */
  const out = { authMode };

  if (appId) out.appId = appId;
  if (appSecret) out.appSecret = appSecret;

  const rawProxy = str(obj.proxyUrl);
  if (rawProxy) {
    if (isWechatSiteUrl(rawProxy)) {
      throw taggedError(
        `Invalid WeChat proxy URL: ${rawProxy}`,
        "VALIDATION_ERROR",
        400,
      );
    }
    out.proxyUrl = normalizeBaseUrl(rawProxy);
  }

  for (const key of [
    "accountId",
    "accountName",
    "avatarUrl",
    "partition",
    "webToken",
    "webCookie",
    "defaultAuthor",
    "defaultCoverImage",
    "defaultPreviewWxname",
  ]) {
    const val = str(obj[key]);
    if (val) out[key] = val;
  }

  const rawTheme = str(obj.defaultTheme).toLowerCase();
  if (rawTheme && WECHAT_THEME_IDS.includes(/** @type {any} */ (rawTheme))) {
    out.defaultTheme = rawTheme;
  }

  if (typeof obj.needOpenComment === "boolean") {
    out.needOpenComment = obj.needOpenComment;
  }
  if (typeof obj.onlyFansCanComment === "boolean") {
    out.onlyFansCanComment = obj.onlyFansCanComment;
  }
  if (typeof obj.autoSyncDraft === "boolean") {
    out.autoSyncDraft = obj.autoSyncDraft;
  }

  return out;
}

/**
 * Build a secret-free public metadata view for a WeChat site entry.
 * Never exposes `appSecret`, `webCookie`, or `webToken`.
 * @param {unknown} raw
 * @returns {Record<string, any> | null}
 */
export function sanitizeWechatPublicMeta(raw) {
  const cfg = normalizeWechatConfig(raw);
  if (!cfg) return null;
  return {
    authMode: cfg.authMode,
    ...(cfg.appId ? { appId: cfg.appId } : {}),
    ...(cfg.proxyUrl ? { proxyUrl: cfg.proxyUrl } : {}),
    ...(cfg.accountId ? { accountId: cfg.accountId } : {}),
    ...(cfg.accountName ? { accountName: cfg.accountName } : {}),
    ...(cfg.avatarUrl ? { avatarUrl: cfg.avatarUrl } : {}),
    ...(cfg.partition ? { partition: cfg.partition } : {}),
    ...(cfg.defaultAuthor ? { defaultAuthor: cfg.defaultAuthor } : {}),
    ...(cfg.defaultTheme ? { defaultTheme: cfg.defaultTheme } : {}),
    ...(cfg.defaultCoverImage
      ? { defaultCoverImage: cfg.defaultCoverImage }
      : {}),
    ...(cfg.defaultPreviewWxname
      ? { defaultPreviewWxname: cfg.defaultPreviewWxname }
      : {}),
    needOpenComment: Boolean(cfg.needOpenComment),
    onlyFansCanComment: Boolean(cfg.onlyFansCanComment),
    autoSyncDraft: cfg.autoSyncDraft !== false,
    hasSecret: Boolean(cfg.appSecret),
    hasWebSession: Boolean(cfg.webToken && cfg.webCookie),
  };
}

/**
 * Validate and normalize an HTTP(S) or `wechat://` base URL (stripping trailing slashes).
 * @param {string} raw
 * @returns {string}
 */
export function normalizeBaseUrl(raw) {
  const input = typeof raw === "string" ? raw.trim() : "";
  if (!input) {
    throw taggedError("Site URL cannot be empty", "VALIDATION_ERROR", 400);
  }
  if (isWechatSiteUrl(input)) {
    return normalizeWechatSiteUrl(input);
  }
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw taggedError(`Invalid site URL: ${raw}`, "VALIDATION_ERROR", 400);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw taggedError(
      `Unsupported URL protocol "${parsed.protocol}"; expected http: or https:`,
      "VALIDATION_ERROR",
      400,
    );
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${cleanPath === "/" ? "" : cleanPath}`;
}

/**
 * True only when the URL targets loopback (`localhost`, `127.0.0.1`, or `::1`).
 * Used to ensure local `.env` credentials are never sent to a remote site.
 * @param {string} raw
 * @returns {boolean}
 */
export function isLoopbackUrl(raw) {
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return LOOPBACK_HOSTS.has(host);
  } catch {
    return false;
  }
}

/**
 * Normalize and validate an optional site alias (supports Chinese and Unicode).
 * Returns `undefined` when nullish or blank.
 * @param {unknown} raw
 * @returns {string | undefined}
 */
export function normalizeSiteAlias(raw) {
  if (raw == null) return undefined;
  const rawStr = String(raw);
  if (/[\u0000-\u001f\u007f\p{Cc}]/u.test(rawStr)) {
    throw taggedError(
      "Invalid site alias: control characters and line breaks are not allowed",
      "VALIDATION_ERROR",
      400,
    );
  }
  const normalized = rawStr.trim().replace(/\s+/g, " ").normalize("NFC");
  if (!normalized) return undefined;
  if (normalized.startsWith("-")) {
    throw taggedError(
      `Invalid site alias "${normalized}": cannot start with "-"`,
      "VALIDATION_ERROR",
      400,
    );
  }
  if (normalized.includes("://")) {
    throw taggedError(
      `Invalid site alias "${normalized}": cannot contain "://"`,
      "VALIDATION_ERROR",
      400,
    );
  }
  if ([...normalized].length > SITE_ALIAS_MAX_LENGTH) {
    throw taggedError(
      `Invalid site alias "${normalized}": must be at most ${SITE_ALIAS_MAX_LENGTH} characters`,
      "VALIDATION_ERROR",
      400,
    );
  }
  return normalized;
}

/**
 * Normalize a site alias into a canonical case- and Unicode-folded comparison key.
 * @param {unknown} value
 * @returns {string}
 */
function aliasLookupKey(value) {
  return typeof value === "string"
    ? value
        .trim()
        .replace(/\s+/g, " ")
        .normalize("NFC")
        .toLocaleLowerCase()
    : "";
}

/**
 * Derive a concise host/port/subpath label for UI display.
 * @param {string} url
 * @returns {string}
 */
export function siteHostLabel(url) {
  if (isWechatSiteUrl(url)) {
    return String(url)
      .trim()
      .replace(/^wechat:\/\//i, "")
      .replace(/\/+$/, "");
  }
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./i, "");
    const port = parsed.port ? `:${parsed.port}` : "";
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    const suffix = cleanPath && cleanPath !== "/" ? cleanPath : "";
    return `${host}${port}${suffix}`;
  } catch {
    return String(url ?? "");
  }
}

/**
 * Return the preferred display label for a site (its alias if set, otherwise host label).
 * @param {string} url
 * @param {string | null | undefined} [alias]
 * @returns {string}
 */
export function siteDisplayName(url, alias) {
  const trimmed = typeof alias === "string" ? alias.trim() : "";
  return trimmed || siteHostLabel(url);
}

/**
 * Case-insensitive lookup of a site entry by alias.
 * @param {Record<string, SiteCredentials> | null | undefined} sites
 * @param {string | null | undefined} alias
 * @returns {{ url: string, creds: SiteCredentials } | null}
 */
export function findSiteByAlias(sites, alias) {
  const needle = aliasLookupKey(alias);
  if (!needle || !sites || typeof sites !== "object") return null;
  for (const [url, creds] of Object.entries(sites)) {
    const current = aliasLookupKey(creds?.alias);
    if (current && current === needle) {
      return { url, creds };
    }
  }
  return null;
}

/**
 * Ensure `alias` is not already used by another saved site (case-insensitive).
 * @param {Record<string, SiteCredentials> | null | undefined} sites
 * @param {string | null | undefined} alias
 * @param {string | null | undefined} [excludeUrl]
 */
export function assertUniqueAlias(sites, alias, excludeUrl) {
  const normalized = normalizeSiteAlias(alias);
  if (!normalized || !sites || typeof sites !== "object") return;
  let excluded = "";
  if (typeof excludeUrl === "string" && excludeUrl.trim()) {
    try {
      excluded = normalizeBaseUrl(excludeUrl);
    } catch {
      excluded = excludeUrl.trim();
    }
  }
  const needle = aliasLookupKey(normalized);
  for (const [url, creds] of Object.entries(sites)) {
    if (excluded && url === excluded) continue;
    const current = aliasLookupKey(creds?.alias);
    if (current && current === needle) {
      throw taggedError(
        `Site alias "${normalized}" is already assigned to ${url}`,
        "CONFLICT",
        409,
      );
    }
  }
}

/**
 * Resolve a site reference (alias, full URL, or unique saved host/host:port) against config.
 * @param {string} ref
 * @param {StoredCliConfig | null | undefined} stored
 * @param {{ requireSaved?: boolean }} [options]
 * @returns {{ url: string, creds: SiteCredentials | undefined, matchedBy: "alias" | "url" | "host" }}
 */
export function resolveSiteRef(ref, stored, { requireSaved = false } = {}) {
  const raw = typeof ref === "string" ? ref.trim() : "";
  if (!raw) {
    throw taggedError(
      "Site reference cannot be empty",
      "VALIDATION_ERROR",
      400,
    );
  }

  const sites = stored?.sites ?? {};

  // 1. Exact case-insensitive alias match
  const byAlias = findSiteByAlias(sites, raw);
  if (byAlias) {
    return { url: byAlias.url, creds: byAlias.creds, matchedBy: "alias" };
  }

  // 2. Explicit URL scheme -> normalize and match exact URL
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    const url = normalizeBaseUrl(raw);
    const hasSaved = Object.hasOwn(sites, url);
    if (hasSaved) {
      return { url, creds: sites[url], matchedBy: "url" };
    }
    if (requireSaved) {
      throw taggedError(
        `Site "${url}" is not saved in config`,
        "NOT_FOUND",
        404,
      );
    }
    return { url, creds: undefined, matchedBy: "url" };
  }

  // 3. Host / host:port / hostLabel match against saved sites
  const needle = raw.replace(/\/+$/, "").toLowerCase();
  /** @type {Array<{ url: string, creds: SiteCredentials }>} */
  const hostMatches = [];
  for (const [url, creds] of Object.entries(sites)) {
    if (isWechatSiteUrl(url)) {
      const candidates = new Set(
        [
          siteHostLabel(url).toLowerCase(),
          typeof creds?.wechat?.accountId === "string"
            ? creds.wechat.accountId.trim().toLowerCase()
            : "",
          typeof creds?.wechat?.appId === "string"
            ? creds.wechat.appId.trim().toLowerCase()
            : "",
        ].filter(Boolean),
      );
      if (candidates.has(needle)) {
        hostMatches.push({ url, creds });
      }
      continue;
    }
    try {
      const parsed = new URL(url);
      const candidates = new Set([
        parsed.host.toLowerCase(),
        parsed.hostname.toLowerCase(),
        parsed.hostname.toLowerCase().replace(/^www\./, ""),
        siteHostLabel(url).toLowerCase(),
      ]);
      if (candidates.has(needle)) {
        hostMatches.push({ url, creds });
      }
    } catch {
      // Ignore malformed stored URL keys
    }
  }

  if (hostMatches.length === 1) {
    const match = hostMatches[0];
    if (match) {
      return { url: match.url, creds: match.creds, matchedBy: "host" };
    }
  }

  if (hostMatches.length > 1) {
    const summary = hostMatches
      .map((item) =>
        item.creds?.alias ? `${item.url} (${item.creds.alias})` : item.url,
      )
      .join(", ");
    throw taggedError(
      `Ambiguous site "${raw}"; matches multiple saved sites: ${summary}. Pass an alias or full URL.`,
      "AMBIGUOUS_REF",
      400,
    );
  }

  throw taggedError(
    `Unknown site "${raw}". Run "${CLI_NAME} sites list" to see saved sites, or pass a full http(s):// URL.`,
    "NOT_FOUND",
    404,
  );
}

/**
 * Extract only valid boolean module flags from an arbitrary object.
 * Returns `undefined` when no valid boolean flags are present.
 * @param {unknown} raw
 * @returns {Partial<Record<"posts" | "comments" | "links", boolean>> | undefined}
 */
export function normalizePartialSiteFeatures(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = /** @type {Record<string, unknown>} */ (raw);
  /** @type {Partial<Record<"posts" | "comments" | "links", boolean>>} */
  const out = {};
  let hasAny = false;
  for (const key of SITE_FEATURE_KEYS) {
    if (typeof record[key] === "boolean") {
      out[key] = record[key];
      hasAny = true;
    }
  }
  return hasAny ? out : undefined;
}

/**
 * Parse a comma-separated list or array of feature names (`posts`, `comments`, `links`).
 * Rejects unknown names with `VALIDATION_ERROR`.
 * @param {string | string[] | null | undefined} raw
 * @returns {Array<"posts" | "comments" | "links">}
 */
export function parseSiteFeatureList(raw) {
  const items = Array.isArray(raw) ? raw : raw == null ? [] : [String(raw)];
  /** @type {Set<"posts" | "comments" | "links">} */
  const result = new Set();
  for (const chunk of items) {
    for (const part of String(chunk).split(",")) {
      const token = part.trim().toLowerCase();
      if (!token) continue;
      if (!SITE_FEATURE_KEY_SET.has(/** @type {any} */ (token))) {
        throw taggedError(
          `Unknown feature "${token}". Expected one of: ${SITE_FEATURE_KEYS.join(", ")}`,
          "VALIDATION_ERROR",
          400,
        );
      }
      result.add(/** @type {"posts" | "comments" | "links"} */ (token));
    }
  }
  return [...result];
}

/**
 * Resolve effective per-site features:
 * local override > server-declared manifest features > default-all-on fallback.
 * @param {Partial<Record<"posts" | "comments" | "links", boolean>> | null | undefined} detected
 * @param {Partial<Record<"posts" | "comments" | "links", boolean>> | null | undefined} overrides
 * @returns {{ posts: boolean, comments: boolean, links: boolean }}
 */
export function resolveEffectiveSiteFeatures(detected, overrides) {
  const normDetected = normalizePartialSiteFeatures(detected);
  const normOverrides = normalizePartialSiteFeatures(overrides);
  return {
    posts:
      normOverrides?.posts ??
      normDetected?.posts ??
      DEFAULT_SITE_FEATURES.posts,
    comments:
      normOverrides?.comments ??
      normDetected?.comments ??
      DEFAULT_SITE_FEATURES.comments,
    links:
      normOverrides?.links ??
      normDetected?.links ??
      DEFAULT_SITE_FEATURES.links,
  };
}

/**
 * Safely extract optional `features` map from a `/api/admin/cli/manifest` response.
 * @param {unknown} manifest
 * @returns {Partial<Record<"posts" | "comments" | "links", boolean>> | undefined}
 */
export function extractManifestFeatures(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return undefined;
  }
  const record = /** @type {Record<string, unknown>} */ (manifest);
  return normalizePartialSiteFeatures(record.features);
}

/**
 * List saved sites in config entry order with normalized display metadata.
 * @param {StoredCliConfig | null | undefined} stored
 * @returns {Array<{
 *   url: string,
 *   alias: string | null,
 *   authType: "bearer" | "cookie" | "none",
 *   username: string | null,
 *   updatedAt: string | null,
 *   features: { posts: boolean, comments: boolean, links: boolean },
 *   featureOverrides: Partial<Record<"posts" | "comments" | "links", boolean>> | null,
 *   detectedFeatures: Partial<Record<"posts" | "comments" | "links", boolean>> | null,
 * }>}
 */
export function listSavedSites(stored) {
  const sites = stored?.sites ?? {};
  return Object.entries(sites).map(([url, creds]) => {
    const provider = siteProviderOf(url, creds);
    const alias =
      typeof creds?.alias === "string" && creds.alias.trim()
        ? creds.alias.trim()
        : null;
    const wechatMeta =
      provider === "wechat" ? sanitizeWechatPublicMeta(creds?.wechat) : null;
    /** @type {"bearer" | "cookie" | "wechat-openapi" | "wechat-web" | "none"} */
    let authType = "none";
    if (provider === "wechat") {
      if (
        creds?.wechat?.authMode === "openapi" &&
        creds?.wechat?.appId?.trim() &&
        creds?.wechat?.appSecret?.trim()
      ) {
        authType = "wechat-openapi";
      } else if (
        creds?.wechat?.authMode === "web" &&
        creds?.wechat?.webToken?.trim() &&
        creds?.wechat?.webCookie?.trim()
      ) {
        authType = "wechat-web";
      }
    } else if (creds?.token?.trim()) {
      authType = "bearer";
    } else if (creds?.cookie?.trim()) {
      authType = "cookie";
    }
    const detectedFeatures =
      normalizePartialSiteFeatures(creds?.detectedFeatures) ??
      (provider === "wechat" ? { ...WECHAT_SITE_FEATURES } : null);
    const featureOverrides =
      normalizePartialSiteFeatures(creds?.features) ?? null;
    return {
      url,
      provider,
      alias,
      authType,
      username: creds?.username ?? null,
      updatedAt: creds?.updatedAt ?? null,
      features: resolveEffectiveSiteFeatures(
        detectedFeatures,
        featureOverrides,
      ),
      featureOverrides,
      detectedFeatures,
      ...(provider === "wechat" ? { wechat: wechatMeta } : {}),
    };
  });
}

/**
 * Clean a SiteCredentials entry so empty/stale fields are omitted.
 * @param {SiteCredentials} entry
 * @returns {SiteCredentials}
 */
function cleanCredsEntry(entry) {
  /** @type {SiteCredentials} */
  const out = {};
  if (entry.provider === "wechat") {
    out.provider = "wechat";
  }
  if (typeof entry.alias === "string" && entry.alias.trim()) {
    out.alias = entry.alias.trim();
  }
  if (typeof entry.token === "string" && entry.token.trim()) {
    out.token = entry.token.trim();
  }
  if (typeof entry.cookie === "string" && entry.cookie.trim()) {
    out.cookie = entry.cookie.trim();
  }
  if (typeof entry.username === "string" && entry.username.trim()) {
    out.username = entry.username.trim();
  }
  if (typeof entry.updatedAt === "string" && entry.updatedAt.trim()) {
    out.updatedAt = entry.updatedAt.trim();
  }
  const wechat = normalizeWechatConfig(entry.wechat);
  if (wechat && (out.provider === "wechat" || entry.wechat)) {
    out.provider = "wechat";
    out.wechat = wechat;
  }
  const features = normalizePartialSiteFeatures(entry.features);
  if (features) {
    out.features = features;
  }
  const detectedFeatures = normalizePartialSiteFeatures(entry.detectedFeatures);
  if (detectedFeatures) {
    out.detectedFeatures = detectedFeatures;
  }
  return out;
}

/**
 * Immutably upsert credentials and optional alias for a site in config.
 * Preserves existing alias when `alias === undefined` and preserves existing feature settings.
 * @param {StoredCliConfig | null | undefined} stored
 * @param {string} rawUrl
 * @param {SiteCredentials} credsPatch
 * @param {{ alias?: string | null }} [options]
 * @returns {{ config: StoredCliConfig, url: string, alias: string | null }}
 */
export function upsertSiteConfig(
  stored,
  rawUrl,
  credsPatch,
  { alias } = {},
) {
  const baseUrl = normalizeBaseUrl(rawUrl);
  const prevSites = { ...(stored?.sites ?? {}) };
  const existing = prevSites[baseUrl] ?? {};

  /** @type {string | undefined} */
  let nextAlias;
  if (alias !== undefined) {
    nextAlias = normalizeSiteAlias(alias);
    if (nextAlias) {
      assertUniqueAlias(prevSites, nextAlias, baseUrl);
    }
  } else {
    nextAlias =
      typeof existing.alias === "string" && existing.alias.trim()
        ? existing.alias.trim()
        : undefined;
  }

  /** @type {SiteCredentials} */
  let mergedCreds;
  const isWechat =
    credsPatch?.provider === "wechat" ||
    existing.provider === "wechat" ||
    isWechatSiteUrl(baseUrl);
  if (isWechat) {
    const mergedWechatInput = {
      ...(existing.wechat && typeof existing.wechat === "object"
        ? existing.wechat
        : {}),
      ...(credsPatch?.wechat && typeof credsPatch.wechat === "object"
        ? credsPatch.wechat
        : {}),
    };
    if (credsPatch?.wechat && typeof credsPatch.wechat === "object") {
      for (const [k, v] of Object.entries(credsPatch.wechat)) {
        if (v === "" || v === null) {
          delete mergedWechatInput[k];
        }
      }
    }
    const normalizedWechat = normalizeWechatConfig(mergedWechatInput);
    mergedCreds = {
      ...existing,
      ...(credsPatch ?? {}),
      provider: "wechat",
      ...(normalizedWechat ? { wechat: normalizedWechat } : {}),
      detectedFeatures: { ...WECHAT_SITE_FEATURES },
    };
  } else if (typeof credsPatch?.token === "string" && credsPatch.token.trim()) {
    mergedCreds = {
      token: credsPatch.token.trim(),
      ...(typeof credsPatch.username === "string" && credsPatch.username.trim()
        ? { username: credsPatch.username.trim() }
        : {}),
      ...(credsPatch.updatedAt ? { updatedAt: credsPatch.updatedAt } : {}),
      ...(existing.features ? { features: existing.features } : {}),
      ...((credsPatch.detectedFeatures ?? existing.detectedFeatures)
        ? {
            detectedFeatures:
              credsPatch.detectedFeatures ?? existing.detectedFeatures,
          }
        : {}),
    };
  } else if (
    typeof credsPatch?.cookie === "string" &&
    credsPatch.cookie.trim()
  ) {
    mergedCreds = {
      cookie: credsPatch.cookie.trim(),
      ...((credsPatch.username ?? existing.username)
        ? { username: credsPatch.username ?? existing.username }
        : {}),
      ...(credsPatch.updatedAt ? { updatedAt: credsPatch.updatedAt } : {}),
      ...(existing.features ? { features: existing.features } : {}),
      ...((credsPatch.detectedFeatures ?? existing.detectedFeatures)
        ? {
            detectedFeatures:
              credsPatch.detectedFeatures ?? existing.detectedFeatures,
          }
        : {}),
    };
  } else {
    mergedCreds = {
      ...existing,
      ...(credsPatch ?? {}),
    };
  }

  if (nextAlias) {
    mergedCreds.alias = nextAlias;
  } else {
    delete mergedCreds.alias;
  }

  prevSites[baseUrl] = cleanCredsEntry(mergedCreds);

  /** @type {StoredCliConfig} */
  const config = {
    sites: prevSites,
  };

  return {
    config,
    url: baseUrl,
    alias: nextAlias ?? null,
  };
}

/**
 * Immutably update local feature overrides (`mode: "override"`) or server-detected features
 * (`mode: "detected"`) for a saved site in config.
 * Passing `null` clears that feature field.
 * @param {StoredCliConfig | null | undefined} stored
 * @param {string} ref
 * @param {Partial<Record<"posts" | "comments" | "links", boolean>> | null} patch
 * @param {{ mode?: "override" | "detected" }} [options]
 * @returns {{
 *   config: StoredCliConfig,
 *   url: string,
 *   features: { posts: boolean, comments: boolean, links: boolean },
 *   featureOverrides: Partial<Record<"posts" | "comments" | "links", boolean>> | null,
 *   detectedFeatures: Partial<Record<"posts" | "comments" | "links", boolean>> | null,
 * }}
 */
export function updateSiteFeatures(
  stored,
  ref,
  patch,
  { mode = "override" } = {},
) {
  const { url, creds } = resolveSiteRef(ref, stored, { requireSaved: true });
  const existing = { ...(creds ?? {}) };

  if (mode === "detected") {
    if (patch === null) {
      delete existing.detectedFeatures;
    } else {
      const normalized = normalizePartialSiteFeatures(patch);
      if (normalized) {
        existing.detectedFeatures = normalized;
      } else {
        delete existing.detectedFeatures;
      }
    }
  } else if (patch === null) {
    delete existing.features;
  } else {
    const normalizedPatch = normalizePartialSiteFeatures(patch);
    const merged = normalizePartialSiteFeatures({
      ...(normalizePartialSiteFeatures(existing.features) ?? {}),
      ...(normalizedPatch ?? {}),
    });
    if (merged) {
      existing.features = merged;
    } else {
      delete existing.features;
    }
  }

  const nextSites = { ...(stored?.sites ?? {}) };
  nextSites[url] = cleanCredsEntry(existing);
  const savedEntry = nextSites[url] ?? {};

  /** @type {StoredCliConfig} */
  const config = {
    sites: nextSites,
  };

  const nextOverrides =
    normalizePartialSiteFeatures(savedEntry.features) ?? null;
  const nextDetected =
    normalizePartialSiteFeatures(savedEntry.detectedFeatures) ?? null;

  return {
    config,
    url,
    features: resolveEffectiveSiteFeatures(nextDetected, nextOverrides),
    featureOverrides: nextOverrides,
    detectedFeatures: nextDetected,
  };
}

/**
 * Set or clear a saved site's alias immutably.
 * @param {StoredCliConfig | null | undefined} stored
 * @param {string} ref
 * @param {string | null | undefined} nextAlias
 * @returns {{ config: StoredCliConfig, url: string, alias: string | null, previousAlias: string | null }}
 */
export function renameSiteAlias(stored, ref, nextAlias) {
  const { url, creds } = resolveSiteRef(ref, stored, { requireSaved: true });
  const existing = creds ?? {};
  const previousAlias =
    typeof existing.alias === "string" && existing.alias.trim()
      ? existing.alias.trim()
      : null;

  const normalized = normalizeSiteAlias(nextAlias);
  const nextSites = { ...(stored?.sites ?? {}) };
  if (normalized) {
    assertUniqueAlias(nextSites, normalized, url);
  }

  const updatedEntry = { ...existing };
  if (normalized) {
    updatedEntry.alias = normalized;
  } else {
    delete updatedEntry.alias;
  }
  nextSites[url] = cleanCredsEntry(updatedEntry);

  /** @type {StoredCliConfig} */
  const config = {
    sites: nextSites,
  };

  return {
    config,
    url,
    alias: normalized ?? null,
    previousAlias,
  };
}

/**
 * Remove a saved site from config immutably.
 * @param {StoredCliConfig | null | undefined} stored
 * @param {string} ref
 * @returns {{ config: StoredCliConfig, removedUrl: string, removedAlias: string | null }}
 */
export function removeSiteConfig(stored, ref) {
  const { url, creds } = resolveSiteRef(ref, stored, { requireSaved: true });
  const removedAlias =
    typeof creds?.alias === "string" && creds.alias.trim()
      ? creds.alias.trim()
      : null;

  const nextSites = { ...(stored?.sites ?? {}) };
  delete nextSites[url];

  /** @type {StoredCliConfig} */
  const config = {
    sites: nextSites,
  };

  return {
    config,
    removedUrl: url,
    removedAlias,
  };
}
