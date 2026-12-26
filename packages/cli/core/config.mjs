import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CONFIG_DIR_NAME } from "./brand.mjs";
import {
  assertUniqueAlias,
  computeCenteredCropSpec,
  DEFAULT_SITE_FEATURES,
  extractCropSpecsFromCoverInfo,
  extractManifestFeatures,
  findSiteByAlias,
  formatWechatDraftPostId,
  formatWechatPublishedPostId,
  isLoopbackUrl,
  isPublishedWechatPostId,
  isWechatSiteUrl,
  listSavedSites,
  normalizeBaseUrl,
  normalizePartialSiteFeatures,
  normalizeSiteAlias,
  normalizeWechatConfig,
  normalizeWechatCropSpec,
  normalizeWechatSiteUrl,
  normalizeWechatThemeId,
  parseSiteFeatureList,
  parseWechatCompositePostId,
  parseWechatCropSpec,
  removeSiteConfig,
  renameSiteAlias,
  resolveEffectiveSiteFeatures,
  resolveSiteRef,
  sanitizeWechatPublicMeta,
  SITE_FEATURE_KEYS,
  SITE_PROVIDERS,
  siteDisplayName,
  siteHostLabel,
  siteProviderOf,
  updateSiteFeatures,
  upsertSiteConfig,
  WECHAT_LIMITS,
  WECHAT_SITE_FEATURES,
  WECHAT_THEME_IDS,
  WECHAT_THEMES,
} from "./site-utils.mjs";

export {
  assertUniqueAlias,
  computeCenteredCropSpec,
  DEFAULT_SITE_FEATURES,
  extractCropSpecsFromCoverInfo,
  extractManifestFeatures,
  findSiteByAlias,
  formatWechatDraftPostId,
  formatWechatPublishedPostId,
  isLoopbackUrl,
  isPublishedWechatPostId,
  isWechatSiteUrl,
  listSavedSites,
  normalizeBaseUrl,
  normalizePartialSiteFeatures,
  normalizeSiteAlias,
  normalizeWechatConfig,
  normalizeWechatCropSpec,
  normalizeWechatSiteUrl,
  normalizeWechatThemeId,
  parseSiteFeatureList,
  parseWechatCompositePostId,
  parseWechatCropSpec,
  removeSiteConfig,
  renameSiteAlias,
  resolveEffectiveSiteFeatures,
  resolveSiteRef,
  sanitizeWechatPublicMeta,
  SITE_FEATURE_KEYS,
  SITE_PROVIDERS,
  siteDisplayName,
  siteHostLabel,
  siteProviderOf,
  updateSiteFeatures,
  upsertSiteConfig,
  WECHAT_LIMITS,
  WECHAT_SITE_FEATURES,
  WECHAT_THEME_IDS,
  WECHAT_THEMES,
};

/** @typedef {import("./site-utils.mjs").SiteFeatureKey} SiteFeatureKey */
/** @typedef {import("./site-utils.mjs").SiteFeatures} SiteFeatures */
/** @typedef {import("./site-utils.mjs").PartialSiteFeatures} PartialSiteFeatures */

/**
 * @typedef {Object} SiteCredentials
 * @property {"blog-studio" | "wechat"} [provider]
 * @property {string} [alias]
 * @property {string} [token]
 * @property {string} [cookie]
 * @property {string} [username]
 * @property {string} [updatedAt]
 * @property {Record<string, any>} [wechat]
 * @property {PartialSiteFeatures} [features]
 * @property {PartialSiteFeatures} [detectedFeatures]
 */

/**
 * @typedef {Object} StoredCliConfig
 * @property {Record<string, SiteCredentials>} sites
 */

/**
 * @typedef {Object} ConnectionOptions
 * @property {string} [site]
 * @property {string} [url]
 * @property {string} [token]
 * @property {string} [username]
 * @property {string} [password]
 * @property {string} [config]
 * @property {Record<string, any>} [wechat]
 */

/**
 * @typedef {Object} ResolvedConnection
 * @property {string} baseUrl
 * @property {"blog-studio" | "wechat"} provider
 * @property {string | undefined} siteAlias
 * @property {SiteFeatures} siteFeatures
 * @property {PartialSiteFeatures | undefined} siteFeatureOverrides
 * @property {PartialSiteFeatures | undefined} detectedSiteFeatures
 * @property {string | undefined} token
 * @property {string | undefined} cookie
 * @property {string | undefined} username
 * @property {string | undefined} password
 * @property {Record<string, any> | undefined} wechat
 * @property {"flag" | "env" | "config" | "dotenv" | "none"} authSource
 * @property {string} configPath
 * @property {StoredCliConfig} stored
 */

/**
 * Strip an unquoted `# comment` from a `.env` value.
 * @param {string} raw
 * @returns {string}
 */
function stripEnvComment(raw) {
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === "#" && (i === 0 || /\s/.test(raw[i - 1] ?? ""))) {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}

/**
 * Parse a `.env` file into key-value pairs without mutating `process.env`.
 * @param {string} text
 * @returns {Record<string, string>}
 */
export function parseDotEnv(text) {
  /** @type {Record<string, string>} */
  const result = {};
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const line = trimmed.startsWith("export ")
      ? trimmed.slice("export ".length).trimStart()
      : trimmed;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;

    const key = line.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    const rawVal = line.slice(eqIndex + 1).trim();
    if (rawVal.startsWith('"') && rawVal.length >= 2) {
      let end = -1;
      for (let i = 1; i < rawVal.length; i += 1) {
        if (rawVal[i] === "\\") {
          i += 1;
          continue;
        }
        if (rawVal[i] === '"') {
          end = i;
          break;
        }
      }
      const inner = end >= 0 ? rawVal.slice(1, end) : rawVal.slice(1);
      result[key] = inner
        .replace(/\\n/g, "\n")
        .replace(/\\r/g, "\r")
        .replace(/\\t/g, "\t")
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\");
    } else if (rawVal.startsWith("'") && rawVal.length >= 2) {
      const end = rawVal.indexOf("'", 1);
      result[key] = end >= 0 ? rawVal.slice(1, end) : rawVal.slice(1);
    } else {
      result[key] = stripEnvComment(rawVal);
    }
  }

  return result;
}

/**
 * Default path to the Local Studio Bridge metadata file.
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function defaultBridgeFilePath(env = process.env) {
  const override = env.POST_CLI_BRIDGE_FILE?.trim();
  if (override) return path.resolve(override);
  return path.join(
    os.homedir(),
    ".config",
    CONFIG_DIR_NAME,
    "studio-bridge.json",
  );
}

/**
 * Default path to the user's persisted CLI credentials/config file.
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function defaultConfigPath(env = process.env) {
  const override = env.POST_CLI_CONFIG?.trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), ".config", CONFIG_DIR_NAME, "config.json");
}

function normalizeStoredSiteEntry(rawCreds) {
  const credsObj =
    rawCreds && typeof rawCreds === "object" && !Array.isArray(rawCreds)
      ? /** @type {Record<string, unknown>} */ (rawCreds)
      : {};
  /** @type {SiteCredentials} */
  const cleaned = { .../** @type {SiteCredentials} */ (credsObj) };
  if (typeof credsObj.alias === "string") {
    const trimmedAlias = credsObj.alias.trim();
    if (trimmedAlias) cleaned.alias = trimmedAlias;
    else delete cleaned.alias;
  } else if ("alias" in cleaned) {
    delete cleaned.alias;
  }
  const features = normalizePartialSiteFeatures(credsObj.features);
  if (features) cleaned.features = features;
  else delete cleaned.features;

  const detectedFeatures = normalizePartialSiteFeatures(
    credsObj.detectedFeatures,
  );
  if (detectedFeatures) cleaned.detectedFeatures = detectedFeatures;
  else delete cleaned.detectedFeatures;

  let normalizedWechat;
  try {
    normalizedWechat = normalizeWechatConfig(credsObj.wechat);
  } catch {
    normalizedWechat = undefined;
  }
  if (credsObj.provider === "wechat" || normalizedWechat) {
    cleaned.provider = "wechat";
    if (normalizedWechat) cleaned.wechat = normalizedWechat;
    else delete cleaned.wechat;
  } else {
    delete cleaned.provider;
    delete cleaned.wechat;
  }

  return cleaned;
}

/**
 * Load persisted CLI configuration, returning `{ sites: {} }` if absent.
 * @param {string} configPath
 * @returns {Promise<StoredCliConfig>}
 */
export async function readConfig(configPath) {
  let raw;
  try {
    raw = await readFile(configPath, "utf8");
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return { sites: {} };
    }
    throw error;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid JSON in config file ${configPath}: ${detail}`, {
      cause: error,
    });
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Invalid config object in ${configPath}`);
  }

  const record = /** @type {Record<string, unknown>} */ (parsed);
  const rawSites =
    record.sites &&
    typeof record.sites === "object" &&
    !Array.isArray(record.sites)
      ? /** @type {Record<string, unknown>} */ (record.sites)
      : {};

  /** @type {Record<string, SiteCredentials>} */
  const sites = {};
  for (const [rawKey, rawCreds] of Object.entries(rawSites)) {
    let key = rawKey.trim();
    try {
      key = normalizeBaseUrl(rawKey);
    } catch {
      // Keep original trimmed key if malformed
    }
    if (!key) continue;
    sites[key] = normalizeStoredSiteEntry(rawCreds);
  }

  return {
    sites,
  };
}

/**
 * Persist CLI configuration with restrictive file permissions (`0o600`).
 * @param {string} configPath
 * @param {StoredCliConfig} data
 * @returns {Promise<void>}
 */
export async function writeConfig(configPath, data) {
  const dir = path.dirname(configPath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => {});
  /** @type {Record<string, SiteCredentials>} */
  const normalizedSites = {};
  for (const [rawUrl, rawCreds] of Object.entries(data.sites ?? {})) {
    normalizedSites[rawUrl] = normalizeStoredSiteEntry(rawCreds);
  }
  const payload = `${JSON.stringify(
    {
      sites: normalizedSites,
    },
    null,
    2,
  )}\n`;
  const tmpPath = `${configPath}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
    await chmod(tmpPath, 0o600);
    await rename(tmpPath, configPath);
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}

/** @type {readonly ["system", "light", "dark"]} */
export const THEME_PREFERENCES = ["system", "light", "dark"];

/** @type {readonly ["system", "zh", "en"]} */
export const LOCALE_PREFERENCES = ["system", "zh", "en"];

/**
 * Normalize an arbitrary value into a supported Desktop Studio locale preference.
 * Defaults to `"system"` when missing or invalid.
 * @param {unknown} value
 * @returns {"system" | "zh" | "en"}
 */
export function normalizeLocalePreference(value) {
  const normalized =
    typeof value === "string" ? value.trim().toLowerCase() : "";
  if (
    normalized === "zh" ||
    normalized.startsWith("zh-") ||
    normalized.startsWith("zh_")
  ) {
    return "zh";
  }
  if (
    normalized === "en" ||
    normalized.startsWith("en-") ||
    normalized.startsWith("en_")
  ) {
    return "en";
  }
  return "system";
}

/**
 * Normalize an arbitrary value into a supported Desktop Studio theme preference.
 * Defaults to `"system"` when missing or invalid.
 * @param {unknown} value
 * @returns {"system" | "light" | "dark"}
 */
export function normalizeThemePreference(value) {
  const normalized =
    typeof value === "string" ? value.trim().toLowerCase() : "";
  if (normalized === "light" || normalized === "dark") {
    return normalized;
  }
  return "system";
}

/**
 * Default path to persisted Desktop Studio UI preferences (`~/.config/blog-studio/studio-preferences.json`).
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function defaultPreferencesPath(env = process.env) {
  return path.join(
    path.dirname(defaultConfigPath(env)),
    "studio-preferences.json",
  );
}

/**
 * Read persisted Desktop Studio preferences safely, defaulting missing/invalid files to `{ theme: "system" }`.
 * Only includes `locale` when present in the file to stay backward compatible with older preference files.
 * @param {string} [prefsPath]
 * @returns {Promise<{ theme: "system" | "light" | "dark", locale?: "system" | "zh" | "en" } & Record<string, unknown>>}
 */
export async function readStudioPreferences(
  prefsPath = defaultPreferencesPath(),
) {
  try {
    const raw = await readFile(prefsPath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { theme: "system" };
    }
    const record = /** @type {Record<string, unknown>} */ (parsed);
    const out = {
      ...record,
      theme: normalizeThemePreference(record.theme),
    };
    if (Object.prototype.hasOwnProperty.call(record, "locale")) {
      out.locale = normalizeLocalePreference(record.locale);
    }
    return out;
  } catch {
    return { theme: "system" };
  }
}

/**
 * Merge and persist Desktop Studio preferences cleanly onto disk (`0o644`).
 * Preserves unrelated fields while normalizing `theme` (and `locale` if present).
 * @param {string} [prefsPath]
 * @param {Record<string, unknown>} [patch]
 * @returns {Promise<{ theme: "system" | "light" | "dark", locale?: "system" | "zh" | "en" } & Record<string, unknown>>}
 */
export async function writeStudioPreferences(
  prefsPath = defaultPreferencesPath(),
  patch = {},
) {
  const existing = await readStudioPreferences(prefsPath);
  const next = {
    ...existing,
    ...(patch && typeof patch === "object" && !Array.isArray(patch)
      ? patch
      : {}),
  };
  next.theme = normalizeThemePreference(next.theme);
  if (Object.prototype.hasOwnProperty.call(next, "locale")) {
    next.locale = normalizeLocalePreference(next.locale);
  }

  const dir = path.dirname(prefsPath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => {});
  await writeFile(prefsPath, `${JSON.stringify(next, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o644,
  });
  await chmod(prefsPath, 0o644).catch(() => {});
  return next;
}

/**
 * Read `<cwd>/.env` if present.
 * @param {string} cwd
 * @returns {Promise<Record<string, string>>}
 */
async function readLocalDotEnv(cwd) {
  try {
    const text = await readFile(path.join(cwd, ".env"), "utf8");
    return parseDotEnv(text);
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return {};
    }
    throw error;
  }
}

/**
 * Resolve target site URL and credentials from CLI flags, env, config, and (for loopback only) `.env`.
 * @param {{
 *   options?: ConnectionOptions,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   cwd?: string,
 *   allowDotEnv?: boolean,
 *   allowEnvAuth?: boolean,
 * }} [params]
 * @returns {Promise<ResolvedConnection>}
 */
export async function resolveConnection({
  options = {},
  env = process.env,
  cwd = process.cwd(),
  allowDotEnv = true,
  allowEnvAuth = true,
} = {}) {
  const configPath = options.config?.trim()
    ? path.resolve(cwd, options.config.trim())
    : defaultConfigPath(env);
  const [stored, dotEnv] = await Promise.all([
    readConfig(configPath),
    readLocalDotEnv(cwd),
  ]);

  const flagSite = options.site?.trim();
  const flagUrl = options.url?.trim();
  if (flagSite && flagUrl) {
    const resolvedFromSite = resolveSiteRef(flagSite, stored, {
      requireSaved: false,
    }).url;
    const resolvedFromUrl = normalizeBaseUrl(flagUrl);
    if (resolvedFromSite !== resolvedFromUrl) {
      throw Object.assign(
        new Error(
          `Cannot combine --site (${flagSite} -> ${resolvedFromSite}) and --url (${resolvedFromUrl}) with different targets`,
        ),
        { code: "USAGE_ERROR", status: 400 },
      );
    }
  }

  let baseUrl;
  if (flagSite) {
    baseUrl = resolveSiteRef(flagSite, stored, { requireSaved: false }).url;
  } else if (flagUrl) {
    baseUrl = normalizeBaseUrl(flagUrl);
  } else if (env.POST_CLI_SITE?.trim()) {
    baseUrl = resolveSiteRef(env.POST_CLI_SITE.trim(), stored, {
      requireSaved: false,
    }).url;
  } else if (env.POST_CLI_URL?.trim()) {
    baseUrl = normalizeBaseUrl(env.POST_CLI_URL.trim());
  } else {
    const savedUrls = Object.keys(stored.sites);
    if (savedUrls.length === 1 && savedUrls[0]) {
      baseUrl = normalizeBaseUrl(savedUrls[0]);
    } else if (savedUrls.length > 1) {
      const siteHints = Object.entries(stored.sites)
        .map(([u, c]) => (c?.alias?.trim() ? `${c.alias.trim()} (${u})` : u))
        .join(", ");
      throw Object.assign(
        new Error(
          `Multiple sites are configured (${siteHints}). Specify --site <alias|url>, --url <url>, or POST_CLI_SITE.`,
        ),
        { code: "USAGE_ERROR", status: 400 },
      );
    } else if (
      allowEnvAuth &&
      env.WECHAT_APP_ID?.trim() &&
      env.WECHAT_APP_SECRET?.trim() &&
      !env.POST_CLI_TOKEN?.trim() &&
      !env.POST_CLI_PASSWORD
    ) {
      baseUrl = normalizeBaseUrl(`wechat://${env.WECHAT_APP_ID.trim()}`);
    } else {
      baseUrl = normalizeBaseUrl(
        `http://127.0.0.1:${dotEnv.APP_PORT?.trim() || "3000"}`,
      );
    }
  }

  /** @type {string | undefined} */
  let token;
  /** @type {string | undefined} */
  let cookie;
  /** @type {string | undefined} */
  let username;
  /** @type {string | undefined} */
  let password;
  /** @type {ResolvedConnection["authSource"]} */
  let authSource = "none";

  const flagToken = options.token?.trim();
  const envToken = env.POST_CLI_TOKEN?.trim();
  const hasFlagCreds =
    options.username !== undefined || options.password !== undefined;
  const envUsername = env.POST_CLI_USERNAME?.trim();
  const envPassword = env.POST_CLI_PASSWORD;
  const siteConfig = stored.sites[baseUrl];
  const provider = siteProviderOf(baseUrl, siteConfig);
  const siteAlias = siteConfig?.alias?.trim() || undefined;
  const siteFeatureOverrides = normalizePartialSiteFeatures(
    siteConfig?.features,
  );
  const detectedSiteFeatures =
    normalizePartialSiteFeatures(siteConfig?.detectedFeatures) ??
    (provider === "wechat" ? { ...WECHAT_SITE_FEATURES } : undefined);
  const siteFeatures = resolveEffectiveSiteFeatures(
    detectedSiteFeatures,
    siteFeatureOverrides,
  );

  /** @type {Record<string, any> | undefined} */
  let wechat;

  if (provider === "wechat") {
    const storedWechat = normalizeWechatConfig(siteConfig?.wechat);
    const flagWechat = normalizeWechatConfig(options.wechat);
    const envAppId = allowEnvAuth ? env.WECHAT_APP_ID?.trim() : "";
    const envAppSecret = allowEnvAuth ? env.WECHAT_APP_SECRET?.trim() : "";
    const envProxyUrl = allowEnvAuth ? env.WECHAT_PROXY_URL?.trim() : "";
    const envWechat =
      envAppId || envAppSecret || envProxyUrl
        ? normalizeWechatConfig({
            authMode: "openapi",
            ...(envAppId ? { appId: envAppId } : {}),
            ...(envAppSecret ? { appSecret: envAppSecret } : {}),
            ...(envProxyUrl ? { proxyUrl: envProxyUrl } : {}),
          })
        : undefined;

    wechat = normalizeWechatConfig({
      ...(storedWechat ?? {}),
      ...(envWechat ?? {}),
      ...(flagWechat ?? {}),
    });

    if (flagWechat && (flagWechat.appId && flagWechat.appSecret || flagWechat.webToken && flagWechat.webCookie)) {
      authSource = "flag";
    } else if (envAppId && envAppSecret) {
      authSource = "env";
    } else if (
      storedWechat &&
      ((storedWechat.authMode === "openapi" &&
        storedWechat.appId &&
        storedWechat.appSecret) ||
        (storedWechat.authMode === "web" &&
          storedWechat.webToken &&
          storedWechat.webCookie))
    ) {
      authSource = "config";
    }
  } else if (flagToken) {
    token = flagToken;
    authSource = "flag";
  } else if (allowEnvAuth && envToken) {
    token = envToken;
    authSource = "env";
  } else if (hasFlagCreds) {
    username = options.username?.trim() || envUsername || "admin";
    password = options.password ?? envPassword;
    authSource = "flag";
  } else if (allowEnvAuth && envUsername && envPassword) {
    username = envUsername;
    password = envPassword;
    authSource = "env";
  } else if (siteConfig?.token?.trim()) {
    token = siteConfig.token.trim();
    username = siteConfig.username;
    authSource = "config";
  } else if (siteConfig?.cookie?.trim()) {
    cookie = siteConfig.cookie.trim();
    username = siteConfig.username;
    authSource = "config";
  } else if (allowDotEnv && isLoopbackUrl(baseUrl)) {
    const dotEnvToken =
      dotEnv.BLOG_ADMIN_API_TOKEN?.trim() ||
      dotEnv.NUXT_ADMIN_API_TOKEN?.trim();
    const dotEnvUser =
      dotEnv.BLOG_ADMIN_USERNAME?.trim() ||
      dotEnv.NUXT_ADMIN_USERNAME?.trim() ||
      "admin";
    const dotEnvPass =
      dotEnv.BLOG_ADMIN_PASSWORD ?? dotEnv.NUXT_ADMIN_PASSWORD;
    if (dotEnvToken) {
      token = dotEnvToken;
      authSource = "dotenv";
    } else if (dotEnvPass) {
      username = dotEnvUser;
      password = dotEnvPass;
      authSource = "dotenv";
    }
  }

  return {
    baseUrl,
    provider,
    siteAlias,
    siteFeatures,
    siteFeatureOverrides,
    detectedSiteFeatures,
    token,
    cookie,
    username,
    password,
    wechat,
    authSource,
    configPath,
    stored,
  };
}

/**
 * Default local Markdown drafts directory inside `~/.config/blog-studio/posts`.
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function defaultWorkspaceDir(env = process.env) {
  const override = env.POST_CLI_WORKSPACE?.trim();
  if (override) return path.resolve(override);
  return path.join(path.dirname(defaultConfigPath(env)), "posts");
}

/**
 * Resolve the local Markdown storage folder (`~/.config/blog-studio/posts` by default).
 * @param {{
 *   options?: { dir?: string, config?: string },
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   cwd?: string,
 * }} [params]
 * @returns {Promise<string>}
 */
export async function resolveWorkspaceDir({
  options = {},
  env = process.env,
  cwd = process.cwd(),
} = {}) {
  if (options.dir?.trim()) {
    return path.resolve(cwd, options.dir.trim());
  }
  if (env.POST_CLI_WORKSPACE?.trim()) {
    return path.resolve(cwd, env.POST_CLI_WORKSPACE.trim());
  }
  const configPath = options.config?.trim()
    ? path.resolve(cwd, options.config.trim())
    : defaultConfigPath(env);
  return path.join(path.dirname(configPath), "posts");
}

/**
 * Build a deterministic, filesystem-safe directory key scoped to one site + username.
 * @param {string} baseUrl
 * @param {string | null | undefined} [username]
 * @returns {string}
 */
export function accountWorkspaceKey(baseUrl, username) {
  const normalizedUrl = normalizeBaseUrl(baseUrl);
  const user = (username || "default").trim().toLowerCase() || "default";
  const hostSlug = normalizedUrl
    .replace(/^(?:https?|wechat):\/\//i, "")
    .replace(/[^a-z0-9._-]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  const userSlug = user.replace(/[^a-z0-9._-]+/gi, "-").replace(/^-+|-+$/g, "");
  const slug =
    [hostSlug, userSlug].filter(Boolean).join("_").slice(0, 48) || "account";
  const hash = createHash("sha256")
    .update(`${normalizedUrl}\0${user}`)
    .digest("hex")
    .slice(0, 12);
  return `${slug}-${hash}`;
}

/**
 * Resolve the account-scoped local Markdown directory inside the workspace root.
 * @param {{
 *   baseUrl: string,
 *   username?: string | null,
 *   options?: { dir?: string, config?: string },
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   cwd?: string,
 * }} params
 * @returns {Promise<string>}
 */
export async function resolveAccountWorkspaceDir({
  baseUrl,
  username,
  options = {},
  env = process.env,
  cwd = process.cwd(),
}) {
  const root = await resolveWorkspaceDir({ options, env, cwd });
  return path.join(root, accountWorkspaceKey(baseUrl, username));
}
