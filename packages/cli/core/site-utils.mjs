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

/** @type {readonly ["posts", "comments", "links"]} */
export const SITE_FEATURE_KEYS = Object.freeze(["posts", "comments", "links"]);

/** @type {Readonly<{ posts: boolean, comments: boolean, links: boolean }>} */
export const DEFAULT_SITE_FEATURES = Object.freeze({
  posts: true,
  comments: true,
  links: true,
});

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
 * Validate and normalize an HTTP(S) base URL (stripping trailing slashes).
 * @param {string} raw
 * @returns {string}
 */
export function normalizeBaseUrl(raw) {
  const input = typeof raw === "string" ? raw.trim() : "";
  if (!input) {
    throw taggedError("Site URL cannot be empty", "VALIDATION_ERROR", 400);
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
 *   isDefault: boolean,
 *   features: { posts: boolean, comments: boolean, links: boolean },
 *   featureOverrides: Partial<Record<"posts" | "comments" | "links", boolean>> | null,
 *   detectedFeatures: Partial<Record<"posts" | "comments" | "links", boolean>> | null,
 * }>}
 */
export function listSavedSites(stored) {
  const sites = stored?.sites ?? {};
  const defaultUrl = stored?.defaultUrl ?? "";
  return Object.entries(sites).map(([url, creds]) => {
    const alias =
      typeof creds?.alias === "string" && creds.alias.trim()
        ? creds.alias.trim()
        : null;
    const authType = creds?.token?.trim()
      ? "bearer"
      : creds?.cookie?.trim()
        ? "cookie"
        : "none";
    const detectedFeatures =
      normalizePartialSiteFeatures(creds?.detectedFeatures) ?? null;
    const featureOverrides =
      normalizePartialSiteFeatures(creds?.features) ?? null;
    return {
      url,
      alias,
      authType,
      username: creds?.username ?? null,
      updatedAt: creds?.updatedAt ?? null,
      isDefault: defaultUrl === url,
      features: resolveEffectiveSiteFeatures(
        detectedFeatures,
        featureOverrides,
      ),
      featureOverrides,
      detectedFeatures,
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
 * @param {{ alias?: string | null, setDefault?: boolean }} [options]
 * @returns {{ config: StoredCliConfig, url: string, alias: string | null, isDefault: boolean }}
 */
export function upsertSiteConfig(
  stored,
  rawUrl,
  credsPatch,
  { alias, setDefault = true } = {},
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
  if (typeof credsPatch?.token === "string" && credsPatch.token.trim()) {
    mergedCreds = {
      token: credsPatch.token.trim(),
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

  const shouldSetDefault = setDefault !== false || !stored?.defaultUrl;
  const nextDefaultUrl = shouldSetDefault ? baseUrl : stored.defaultUrl;

  /** @type {StoredCliConfig} */
  const config = {
    ...(nextDefaultUrl ? { defaultUrl: nextDefaultUrl } : {}),
    sites: prevSites,
  };

  return {
    config,
    url: baseUrl,
    alias: nextAlias ?? null,
    isDefault: config.defaultUrl === baseUrl,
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
    ...(stored?.defaultUrl ? { defaultUrl: stored.defaultUrl } : {}),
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
    ...(stored?.defaultUrl ? { defaultUrl: stored.defaultUrl } : {}),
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
 * Switch the default site in config immutably.
 * @param {StoredCliConfig | null | undefined} stored
 * @param {string} ref
 * @returns {{ config: StoredCliConfig, url: string, alias: string | null, previousDefaultUrl: string | null }}
 */
export function switchDefaultSite(stored, ref) {
  const { url, creds } = resolveSiteRef(ref, stored, { requireSaved: true });
  const alias =
    typeof creds?.alias === "string" && creds.alias.trim()
      ? creds.alias.trim()
      : null;
  const previousDefaultUrl = stored?.defaultUrl ?? null;

  /** @type {StoredCliConfig} */
  const config = {
    defaultUrl: url,
    sites: { ...(stored?.sites ?? {}) },
  };

  return {
    config,
    url,
    alias,
    previousDefaultUrl,
  };
}

/**
 * Remove a saved site from config and select the next defaultUrl if needed.
 * @param {StoredCliConfig | null | undefined} stored
 * @param {string} ref
 * @returns {{ config: StoredCliConfig, removedUrl: string, removedAlias: string | null, nextDefaultUrl: string | null }}
 */
export function removeSiteConfig(stored, ref) {
  const { url, creds } = resolveSiteRef(ref, stored, { requireSaved: true });
  const removedAlias =
    typeof creds?.alias === "string" && creds.alias.trim()
      ? creds.alias.trim()
      : null;

  const nextSites = { ...(stored?.sites ?? {}) };
  delete nextSites[url];

  let nextDefaultUrl = stored?.defaultUrl;
  if (nextDefaultUrl === url || !nextDefaultUrl) {
    const remaining = Object.entries(nextSites);
    const authed = remaining.find(([, c]) =>
      Boolean(c?.token?.trim() || c?.cookie?.trim()),
    );
    nextDefaultUrl = authed?.[0] ?? remaining[0]?.[0];
  }

  /** @type {StoredCliConfig} */
  const config = {
    ...(nextDefaultUrl ? { defaultUrl: nextDefaultUrl } : {}),
    sites: nextSites,
  };

  return {
    config,
    removedUrl: url,
    removedAlias,
    nextDefaultUrl: nextDefaultUrl ?? null,
  };
}
