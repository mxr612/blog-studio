import { existsSync, watch } from "node:fs";
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  net,
  nativeTheme,
  protocol,
  shell,
} from "electron";
import { APP_ID, COPYRIGHT, PRODUCT_NAME } from "@mxr612/blog-cli/brand";
import { createStudioBridge } from "@mxr612/blog-cli/bridge";
import { createEditHistoryStore } from "@mxr612/blog-cli/edit-history";
import { stagedDraftMatchesLive } from "@mxr612/blog-cli/draft-compare";
import {
  ApiError,
  applySiteCookieUpdate,
  buildCreatePayload,
  buildUpdatePayload,
  createPostsClient,
  probeSite,
  verifyAdminConnection,
} from "@mxr612/blog-cli/client";
import {
  accountWorkspaceKey,
  assertUniqueAlias,
  defaultBridgeFilePath,
  defaultConfigPath,
  defaultPreferencesPath,
  isWechatSiteUrl,
  listSavedSites,
  normalizeBaseUrl,
  normalizeLocalePreference,
  normalizeSiteAlias,
  normalizeThemePreference,
  normalizeWechatSiteUrl,
  normalizeWechatThemeId,
  formatWechatPublishedPostId,
  parseWechatCompositePostId,
  readConfig,
  readStudioPreferences,
  removeSiteConfig,
  renameSiteAlias,
  resolveEffectiveSiteFeatures,
  resolveAccountWorkspaceDir,
  resolveConnection,
  resolveWorkspaceDir,
  sanitizeWechatPublicMeta,
  SITE_FEATURE_KEYS,
  siteDisplayName,
  updateSiteFeatures,
  upsertSiteConfig,
  WECHAT_SITE_FEATURES,
  writeConfig,
  writeStudioPreferences,
} from "@mxr612/blog-cli/config";
import { createWechatOpenApiClient } from "@mxr612/blog-cli/wechat-openapi";
import {
  defaultWechatBundlesPath,
  deleteWechatBundle,
  findWechatBundleByArticleId,
  findWechatBundleById,
  findWechatBundleByMediaId,
  findWechatBundleByMsgId,
  findWechatBundleByPublishId,
  listWechatBundles,
  readWechatBundles,
  upsertWechatBundle,
  writeWechatBundles,
} from "@mxr612/blog-cli/wechat-bundles";
import {
  computePostSyncHash,
  detectImageMime,
  extractPostFromMarkdown,
  findLocalImages,
  formatPostMarkdown,
  isLivePostStatus,
  MAX_IMAGE_BYTES,
  normalizeCitationStyle,
  parseFrontmatter,
  postTitleSlug,
  publicPostPath,
  translationStatusOf,
} from "@mxr612/blog-cli/frontmatter";
import {
  clearPostBibPool,
  migratePostBibPool,
  readPostBibPool,
  writePostBibPool,
} from "./bib-cache.mjs";
import {
  embedCitationFrontmatter,
  extractCitationFrontmatter,
  sidecarBibPathForMarkdown,
} from "@mxr612/blog-cli/bibtex";
import {
  clearPostZoteroBinding,
  exportZoteroCollectionBib,
  getPostZoteroBinding,
  listZoteroCollections,
  migratePostZoteroBinding,
  normalizeZoteroPort,
  setPostZoteroBinding,
} from "./zotero.mjs";
import {
  defaultAssetsRoot,
  getInstallStatus,
  installCliBinary,
  installSkill,
  syncLocalBundleInstall,
} from "@mxr612/blog-cli/install";
import {
  cleanupUploadedLocalAssets,
  hasExistingLocalImages,
  isNetworkFailure,
  isPathInsideDir,
  resolveStudioAssetPath,
  stageOfflineImage,
  uploadRelativeImagesWithTracking,
  validateImageBytes,
} from "./local-assets.mjs";
import {
  createSharedDraftSlug,
  createSharedPublishedSlug,
  defaultPostLinksPath,
  deleteRecord as deletePostLinkRecord,
  findOrCreateRecord as findOrCreatePostLinkRecord,
  findRecordByDocId as findPostLinkByDocId,
  findRecordByLocalPath as findPostLinkByLocalPath,
  findRecordBySitePost as findPostLinkBySitePost,
  findRecordBySlug as findPostLinkBySlug,
  groupUnlinkedRemotePostsBySlug,
  isDraftSlug,
  normalizePostWechatMeta,
  normalizeSharedSlug,
  pickCanonicalSlug,
  readPostLinks,
  recordUploadedAsset as recordPostLinkUploadedAsset,
  removeRecordBinding as removePostLinkBinding,
  resolveLocalWorkspaceDir,
  resolveTargetSharedSlug,
  setRecordTargets as setPostLinkTargets,
  setRecordWechatMeta as setPostLinkWechatMeta,
  upsertRecordBinding as upsertPostLinkBinding,
  writePostLinks,
} from "./post-links.mjs";
import {
  applyPublishStatusToWechatBundle,
  collectWechatConsumedIds,
  createPostWithSlugFallback,
  findMatchingPublishedWechatPost,
  isAuthFailure,
  isPublishedWechatBinding,
  isPublishedWechatPostId,
  pickOriginBlogSiteUrl,
  reconcilePendingWechatPublishBinding,
  selectCrossSiteRootUploadRefs,
  shouldKeepCachedWechatPublishedBinding,
  syncPostLinksForWechatBundleTermination,
  updatePostWithSlugFallback,
} from "./post-push-helpers.mjs";
import {
  clearWechatWebSession,
  openWechatWebLoginWindow,
} from "./wechat-auth.mjs";
import {
  computeWechatLocalHash,
  createStudioWechatClient,
  pushArticleToWechatSite,
  pushBundleToWechatSite,
} from "./wechat-bridge.mjs";
import {
  applyAssetMapToBody,
  canFastForwardLocalForBindings,
  compareLocalAgainstMetadataSummary,
  computeLocalSyncStateAgainstWorking,
  isLocalFileUntouchedSinceSync,
  isMetadataOnlyRemotePost,
  isRemoteSnapshotStale,
  orderRecordBindingsBlogFirst,
  postsContentDiffers,
  remoteEffectiveUpdatedAt,
  shouldPreferLocalContent,
} from "./post-sync-compare.mjs";
import {
  deduplicateSiteLocalsForAutoSync,
  deduplicateUnconsumedSiteLocals,
  indexSiteLocalsByIdAndSlug,
  matchSiteLocalsForRemote,
} from "./local-post-dedup.mjs";
import { createWritingAgentCoordinator } from "./agent/coordinator.mjs";
import { registerExportIpcHandlers } from "./export.mjs";
import { applyHeadlessBridgePatch } from "./bridge-patch.mjs";
import { defaultPiAgentDir } from "./agent/pi-config.mjs";
import { defaultAgentSettingsPath } from "./agent/settings.mjs";
import { createUpdateController } from "./update-check.mjs";
import {
  detectInPlaceTarget,
  spawnInPlaceSwap,
  stageLinuxAppImageUpdate,
  stageMacZipUpdate,
} from "./update-installer.mjs";
import {
  createLocalEnrichmentManager,
  contentHash as enrichmentContentHash,
  resolveSummarySource as resolveEnrichmentSummarySource,
} from "./local-enrichment.mjs";

protocol.registerSchemesAsPrivileged([
  {
    scheme: "studio-asset",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      bypassCSP: true,
    },
  },
]);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DISPLAY_NAME = PRODUCT_NAME;
const STUDIO_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = app.isPackaged
  ? os.homedir()
  : path.resolve(STUDIO_ROOT, "../..");
const ASSETS_ROOT = app.isPackaged ? process.resourcesPath : defaultAssetsRoot();

app.setName(APP_DISPLAY_NAME);
if (process.platform === "win32") {
  app.setAppUserModelId(APP_ID);
}

/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {Map<string, import("node:fs").FSWatcher>} */
const workspaceWatchers = new Map();
/** @type {import("node:fs").FSWatcher | null} */
let configWatcher = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let configWatchTimer = null;
let lastConfigSnapshot = "";
let currentWorkspaceDir = "";
/** @type {Record<string, unknown> | null} */
let activeDraft = null;
/** @type {ReturnType<typeof createStudioBridge> | null} */
let studioBridge = null;
/** @type {ReturnType<typeof createWritingAgentCoordinator> | null} */
let writingAgent = null;
/** @type {Map<string, number>} */
const recentSelfWrites = new Map();
/** @type {Map<string, ReturnType<typeof setTimeout>>} */
const watchTimers = new Map();
let appQuitting = false;
/** @type {Set<string>} */
const loggedOutEnvUrls = new Set();
/** @type {Map<string, Partial<Record<"posts" | "comments" | "links", boolean>> | null>} */
const runtimeDetectedFeatures = new Map();
/** @type {Map<string, Map<string, string>>} */
const uploadedAssetUrlCacheBySite = new Map();
/** @type {Set<string>} */
const pendingCleanupAssetPaths = new Set();
let draftSyncQueue = Promise.resolve();
let postLinksQueue = Promise.resolve();
let wechatBundlesQueue = Promise.resolve();
let configWriteQueue = Promise.resolve();
/** @type {Map<string, number>} */
const recentlyArchivedPostKeys = new Map();
/** @type {Set<string>} */
const unsupportedSlugSyncKeys = new Set();
/** @type {Set<string>} */
const unsupportedDraftSummarySites = new Set();
const WECHAT_REMOTE_LIST_CACHE_TTL_MS = 60_000;
const POST_COUNT_CACHE_TTL_MS = 5 * 60_000;
/** @type {Map<string, { remotePosts: any[], fetchedAtMs: number }>} */
const wechatRemoteListCache = new Map();
/** @type {Map<string, { etag: string | null, remotePosts: any[], fetchedAtMs: number }>} */
const blogRemoteListCache = new Map();
/** @type {Map<string, { count: number, atMs: number }>} */
const lastKnownPostCountBySite = new Map();
/** @type {Map<string, number>} */
const lastRemoteMutationMsByPost = new Map();
/** @type {Map<string, Promise<any>>} */
const inFlightTestConnectionBySite = new Map();
/** @type {Promise<any> | null} */
let inFlightFullPostsListPromise = null;
/** @type {Map<string, number>} */
const wechatPublishStatusCheckedAt = new Map();

function invalidateWechatListCache(siteUrl) {
  if (siteUrl) {
    wechatRemoteListCache.delete(siteUrl);
  } else {
    wechatRemoteListCache.clear();
    wechatPublishStatusCheckedAt.clear();
  }
}

function recordRemoteMutation(siteUrl, postId, opts = {}) {
  if (!siteUrl) return;
  blogRemoteListCache.delete(siteUrl);
  if (opts.invalidateCount) {
    lastKnownPostCountBySite.delete(siteUrl);
  }
  if (postId) {
    if (lastRemoteMutationMsByPost.size > 1000) {
      const cutoff = Date.now() - 10 * 60_000;
      for (const [k, ts] of lastRemoteMutationMsByPost.entries()) {
        if (ts < cutoff) lastRemoteMutationMsByPost.delete(k);
      }
    }
    lastRemoteMutationMsByPost.set(`${siteUrl}\0${String(postId)}`, Date.now());
  }
}
/** @type {Promise<unknown>} */
let startupInstallSyncPromise = Promise.resolve();
import { mainT, resolveMainUiLocale } from "./i18n.mjs";

/** @type {"system" | "light" | "dark"} */
let currentThemePreference = "system";
/** @type {"system" | "zh" | "en"} */
let currentLocalePreference = "system";

function resolveCurrentUiLocale() {
  let systemLocale = "";
  try {
    systemLocale = typeof app?.getLocale === "function" ? app.getLocale() : "";
  } catch {
    systemLocale = "";
  }
  return resolveMainUiLocale(currentLocalePreference, systemLocale);
}

/** @param {string} key @param {Record<string, string | number>} [params] */
function mT(key, params) {
  return mainT(resolveCurrentUiLocale(), /** @type {any} */ (key), params);
}

/** @param {unknown} theme */
function applyNativeTheme(theme) {
  currentThemePreference = normalizeThemePreference(theme);
  nativeTheme.themeSource = currentThemePreference;
  return currentThemePreference;
}

/** @param {unknown} locale */
function applyLocalePreferenceMain(locale) {
  currentLocalePreference = normalizeLocalePreference(locale);
  return currentLocalePreference;
}

function currentThemeSnapshot() {
  return {
    theme: currentThemePreference,
    shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
    locale: currentLocalePreference,
    resolvedLocale: resolveCurrentUiLocale(),
  };
}

function broadcastThemeUpdated() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    const snapshot = currentThemeSnapshot();
    mainWindow.webContents.send("theme:updated", snapshot);
    mainWindow.webContents.send("prefs:updated", snapshot);
  }
}

function runWithDraftSyncLock(fn) {
  const next = draftSyncQueue.then(fn, fn);
  draftSyncQueue = next.catch(() => {});
  return next;
}

function runWithPostLinksLock(fn) {
  const next = postLinksQueue.then(fn, fn);
  postLinksQueue = next.catch(() => {});
  return next;
}

function runWithWechatBundlesLock(fn) {
  const next = wechatBundlesQueue.then(fn, fn);
  wechatBundlesQueue = next.catch(() => {});
  return next;
}

async function mutateWechatBundles(
  mutator,
  bundlesPath = defaultWechatBundlesPath(process.env),
) {
  return runWithWechatBundlesLock(async () => {
    const store = await readWechatBundles(bundlesPath);
    let dirty = false;
    const result = await mutator(store, () => {
      dirty = true;
    });
    if (dirty) {
      await writeWechatBundles(bundlesPath, store);
    }
    return result;
  });
}

function runWithConfigLock(fn) {
  const next = configWriteQueue.then(fn, fn);
  configWriteQueue = next.catch(() => {});
  return next;
}

async function mutatePostLinks(
  mutator,
  linksPath = defaultPostLinksPath(process.env),
) {
  return runWithPostLinksLock(async () => {
    const store = await readPostLinks(linksPath);
    let dirty = false;
    const result = await mutator(store, () => {
      dirty = true;
    });
    if (dirty) {
      await writePostLinks(linksPath, store);
    }
    return result;
  });
}

function normalizeBaseUrlSafe(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    return normalizeBaseUrl(rawUrl);
  } catch {
    return null;
  }
}

function isNotFoundError(error) {
  if (!error || typeof error !== "object") return false;
  const record = /** @type {{ code?: unknown, status?: unknown }} */ (error);
  return record.status === 404 || record.code === "NOT_FOUND";
}

function recordArchivedPostKey(siteUrl, postId) {
  const normSite = normalizeBaseUrlSafe(siteUrl);
  const pid = typeof postId === "string" ? postId.trim() : String(postId ?? "").trim();
  if (!normSite || !pid) return;
  const now = Date.now();
  recentlyArchivedPostKeys.set(`${normSite}\0${pid}`, now);
  for (const [k, ts] of recentlyArchivedPostKeys.entries()) {
    if (now - ts > 60_000) recentlyArchivedPostKeys.delete(k);
  }
}

function isRecentlyArchivedSince(siteUrl, postId, fetchedAtMs) {
  if (!fetchedAtMs) return false;
  const normSite = normalizeBaseUrlSafe(siteUrl);
  const pid = typeof postId === "string" ? postId.trim() : String(postId ?? "").trim();
  if (!normSite || !pid) return false;
  const archivedAt = recentlyArchivedPostKeys.get(`${normSite}\0${pid}`);
  return typeof archivedAt === "number" && archivedAt > fetchedAtMs;
}

async function findOwnerSiteForLocalPath(filePath, sitesInput) {
  if (!filePath) return null;
  const resolvedTarget = path.resolve(String(filePath));
  const sites = Array.isArray(sitesInput) ? sitesInput : await listAllStudioSites();
  for (const site of sites) {
    try {
      const conn = await resolveStudioConnection(site.url);
      const wsDir = await resolveAccountWorkspaceDir({
        baseUrl: conn.baseUrl,
        username: conn.username,
        env: process.env,
      });
      if (isPathInsideDir(wsDir, resolvedTarget)) {
        return site.url;
      }
    } catch {
      // Ignore individual site workspace lookup error
    }
  }
  return null;
}

function seedExistingBindingsIntoRecord(linksStore, record, existingBindings) {
  if (!record || !Array.isArray(existingBindings)) return false;
  let changed = false;
  for (const eb of existingBindings) {
    const siteUrl = normalizeBaseUrlSafe(eb?.siteUrl);
    const postId = typeof eb?.postId === "string" ? eb.postId.trim() : String(eb?.postId ?? "").trim();
    if (!siteUrl || !postId) continue;
    const prev = record.bindings?.[siteUrl];
    if (!prev?.postId) {
      upsertPostLinkBinding(linksStore, {
        docId: record.docId,
        localFilePath: record.localFilePath || undefined,
        siteUrl,
        binding: {
          postId,
          ...(typeof eb.slug === "string" && eb.slug.trim()
            ? { slug: eb.slug.trim() }
            : {}),
          ...(eb.status === "draft" ||
          eb.status === "published" ||
          eb.status === "hidden" ||
          eb.status === "archived"
            ? { status: eb.status }
            : {}),
          ...(typeof eb.excludeFromRss === "boolean"
            ? { excludeFromRss: eb.excludeFromRss }
            : {}),
          ...(eb.publishedAt === null || typeof eb.publishedAt === "string"
            ? { publishedAt: eb.publishedAt }
            : {}),
          ...(typeof eb.publicPath === "string"
            ? { publicPath: eb.publicPath }
            : {}),
          ...(typeof eb.updatedAt === "string" && eb.updatedAt.trim()
            ? { updatedAt: eb.updatedAt.trim() }
            : {}),
        },
        addToTargets: true,
      });
      changed = true;
    }
  }
  return changed;
}

async function copyReferencedLocalAssets(body, fromDir, toDir) {
  if (!body || !fromDir || !toDir) return;
  const resolvedFrom = path.resolve(fromDir);
  const resolvedTo = path.resolve(toDir);
  if (resolvedFrom === resolvedTo) return;
  const refs = findLocalImages(body);
  if (refs.length === 0) return;
  const seen = new Set();
  for (const ref of refs) {
    const cleanRel = ref.rawPath.trim().replace(/^(?:\.\/)+/, "");
    if (!cleanRel.startsWith(".assets/")) continue;
    if (seen.has(cleanRel)) continue;
    seen.add(cleanRel);
    const src = path.resolve(resolvedFrom, cleanRel);
    const dst = path.resolve(resolvedTo, cleanRel);
    if (!isPathInsideDir(resolvedFrom, src) || !isPathInsideDir(resolvedTo, dst)) {
      continue;
    }
    try {
      const info = await stat(src);
      if (!info.isFile()) continue;
      if (existsSync(dst)) continue;
      await mkdir(path.dirname(dst), { recursive: true });
      await copyFile(src, dst);
    } catch {
      // Ignore unreadable asset file
    }
  }
}

function isAuthConnection(conn) {
  return Boolean(conn && conn.authSource && conn.authSource !== "none");
}

function formatSiteConnectionError(error) {
  if (isAuthFailure(error)) return mT("err.authExpired");
  if (isNetworkFailure(error)) return mT("err.offline");
  return error instanceof Error ? error.message : String(error);
}

function assertPathInDir(workspaceDir, targetPath) {
  const resolvedDir = path.resolve(workspaceDir);
  const resolvedTarget = path.resolve(String(targetPath));
  const rel = path.relative(resolvedDir, resolvedTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(mT("err.outsideWorkspace"));
  }
  return resolvedTarget;
}

async function getWorkspaceRoot() {
  return path.resolve(await resolveWorkspaceDir({ env: process.env }));
}

async function getLocalWorkspaceDir() {
  return path.resolve(resolveLocalWorkspaceDir(process.env));
}

async function assertPathInWorkspaceRoot(targetPath) {
  return assertPathInDir(await getWorkspaceRoot(), targetPath);
}

async function resolveStudioConnection(overrideUrl) {
  const options = overrideUrl ? { url: overrideUrl } : {};
  const conn = await resolveConnection({
    options,
    env: process.env,
    cwd: REPO_ROOT,
    allowDotEnv: false,
  });
  if (conn.authSource === "env" && loggedOutEnvUrls.has(conn.baseUrl)) {
    return resolveConnection({
      options,
      env: process.env,
      cwd: REPO_ROOT,
      allowDotEnv: false,
      allowEnvAuth: false,
    });
  }
  return conn;
}

function resolveStudioDetectedFeatures(conn) {
  if (conn?.detectedSiteFeatures) return conn.detectedSiteFeatures;
  if (conn?.baseUrl && runtimeDetectedFeatures.has(conn.baseUrl)) {
    return runtimeDetectedFeatures.get(conn.baseUrl) ?? null;
  }
  return null;
}

function resolveStudioSiteFeatures(conn) {
  return resolveEffectiveSiteFeatures(resolveStudioDetectedFeatures(conn), null);
}

async function listAllStudioSites() {
  const configPath = defaultConfigPath(process.env);
  const stored = await readConfig(configPath);
  const baseSites = listSavedSites(stored).map((site) => {
    const detected =
      runtimeDetectedFeatures.has(site.url)
        ? (runtimeDetectedFeatures.get(site.url) ?? site.detectedFeatures)
        : site.detectedFeatures;
    return {
      ...site,
      detectedFeatures: detected,
      features: resolveEffectiveSiteFeatures(detected, site.featureOverrides),
    };
  });

  let envConn = null;
  try {
    envConn = await resolveStudioConnection();
  } catch {
    envConn = null;
  }

  if (
    envConn &&
    envConn.authSource === "env" &&
    !loggedOutEnvUrls.has(envConn.baseUrl)
  ) {
    const idx = baseSites.findIndex((s) => s.url === envConn.baseUrl);
    const detected =
      runtimeDetectedFeatures.get(envConn.baseUrl) ??
      envConn.detectedSiteFeatures ??
      null;
    const features = resolveEffectiveSiteFeatures(
      detected,
      envConn.siteFeatureOverrides ?? null,
    );
    const envAuthType =
      envConn.provider === "wechat"
        ? "wechat-openapi"
        : envConn.token
          ? "bearer"
          : "credentials";
    if (idx >= 0) {
      const existing = baseSites[idx];
      baseSites[idx] = {
        ...existing,
        provider: existing.provider ?? envConn.provider ?? "blog-studio",
        authType: existing.authType === "none" ? envAuthType : existing.authType,
        username: existing.username ?? envConn.username ?? null,
        detectedFeatures: detected ?? existing.detectedFeatures,
        features,
        ...(envConn.provider === "wechat" && !existing.wechat
          ? { wechat: sanitizeWechatPublicMeta(envConn.wechat) }
          : {}),
      };
    } else {
      baseSites.push({
        url: envConn.baseUrl,
        alias: envConn.siteAlias ?? null,
        provider: envConn.provider ?? "blog-studio",
        authType: envAuthType,
        username: envConn.username ?? null,
        updatedAt: null,
        features,
        featureOverrides: envConn.siteFeatureOverrides ?? null,
        detectedFeatures: detected,
        ...(envConn.provider === "wechat"
          ? { wechat: sanitizeWechatPublicMeta(envConn.wechat) }
          : {}),
      });
    }
  }

  return baseSites;
}

async function resolveDocScope({ localFilePath, siteUrl } = {}) {
  const workspaceRoot = await getWorkspaceRoot();
  const localDir = await getLocalWorkspaceDir();
  const tryPath =
    (typeof localFilePath === "string" && localFilePath.trim()
      ? localFilePath.trim()
      : null) ||
    (typeof activeDraft?.localFilePath === "string" &&
    activeDraft.localFilePath.trim()
      ? activeDraft.localFilePath.trim()
      : null);

  if (tryPath) {
    const resolved = path.resolve(tryPath);
    if (isPathInsideDir(workspaceRoot, resolved)) {
      const scopeDir = path.dirname(resolved);
      return {
        scopeDir,
        accountKey: path.basename(scopeDir),
        localFilePath: resolved,
      };
    }
  }

  const targetSiteUrl =
    (typeof siteUrl === "string" && siteUrl.trim() ? siteUrl.trim() : null) ||
    (typeof activeDraft?.siteUrl === "string" && activeDraft.siteUrl.trim()
      ? activeDraft.siteUrl.trim()
      : null);
  if (targetSiteUrl) {
    try {
      const conn = await resolveStudioConnection(targetSiteUrl);
      if (
        isAuthConnection(conn) ||
        Object.hasOwn(conn.stored.sites, conn.baseUrl)
      ) {
        const accountKey = accountWorkspaceKey(conn.baseUrl, conn.username);
        return {
          scopeDir: path.join(workspaceRoot, accountKey),
          accountKey,
          localFilePath: null,
        };
      }
    } catch {
      // Fall back to local workspace
    }
  }

  return {
    scopeDir: localDir,
    accountKey: "local",
    localFilePath: null,
  };
}

function notifyConfigChanged(view) {
  lastConfigSnapshot = JSON.stringify(view);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("config:changed", view);
  }
}

function markSelfWrite(filePath) {
  const resolved = path.resolve(filePath);
  recentSelfWrites.set(resolved, Date.now());
  for (const [key, at] of recentSelfWrites.entries()) {
    if (Date.now() - at > 6000) recentSelfWrites.delete(key);
  }
}

function isRecentSelfWrite(filePath) {
  const at = recentSelfWrites.get(path.resolve(filePath));
  return at !== undefined && Date.now() - at < 3000;
}

function createTimeoutFetch(
  timeoutMs = 10000,
  uploadTimeoutMs = Math.max(timeoutMs, 45000),
) {
  return (input, init = {}) => {
    const isUpload =
      typeof FormData !== "undefined" && init?.body instanceof FormData;
    const timeoutSignal = AbortSignal.timeout(
      isUpload ? uploadTimeoutMs : timeoutMs,
    );
    const signal = init?.signal
      ? AbortSignal.any([init.signal, timeoutSignal])
      : timeoutSignal;
    return globalThis.fetch(input, { ...init, signal });
  };
}

const blogTimeoutFetch = createTimeoutFetch(15000, 45000);
const wechatTimeoutFetch = createTimeoutFetch(20000);

async function getConnectionAndClient(overrideUrl) {
  const conn = await resolveStudioConnection(overrideUrl);
  if (conn.provider === "wechat" || isWechatSiteUrl(conn.baseUrl)) {
    return {
      conn,
      client: createStudioWechatClient(conn, wechatTimeoutFetch),
    };
  }
  const persistToken = async (nextToken, nextUser) => {
    if (conn.authSource !== "config") return;
    await runWithConfigLock(async () => {
      const fresh = await readConfig(conn.configPath);
      if (!Object.hasOwn(fresh.sites, conn.baseUrl)) return;
      const upserted = upsertSiteConfig(fresh, conn.baseUrl, {
        token: nextToken,
        username: nextUser || conn.username,
        updatedAt: new Date().toISOString(),
      });
      markSelfWrite(conn.configPath);
      await writeConfig(conn.configPath, upserted.config);
    });
  };
  const persistCookie = async (nextCookie, reason) => {
    if (conn.authSource !== "config") return;
    await runWithConfigLock(async () => {
      const fresh = await readConfig(conn.configPath);
      const updated = applySiteCookieUpdate(fresh, conn.baseUrl, nextCookie, {
        reason,
        username: conn.username,
      });
      if (updated.changed) {
        markSelfWrite(conn.configPath);
        await writeConfig(conn.configPath, updated.config);
      }
    });
  };
  const client = createPostsClient({
    baseUrl: conn.baseUrl,
    token: conn.token,
    cookie: conn.cookie,
    username: conn.username,
    password: conn.password,
    fetchImpl: blogTimeoutFetch,
    onTokenUpdate: (nextToken, nextUser) => persistToken(nextToken, nextUser),
    onCookieUpdate: (nextCookie) => persistCookie(nextCookie, "login"),
    onCookieRefresh: (nextCookie) => persistCookie(nextCookie, "refresh"),
  });
  return { conn, client };
}

async function getSiteClientContext(siteUrl) {
  const { conn, client } = await getConnectionAndClient(siteUrl);
  const workspaceDir = await resolveAccountWorkspaceDir({
    baseUrl: conn.baseUrl,
    username: conn.username,
    env: process.env,
  });
  return { conn, client, workspaceDir };
}

async function invalidateExpiredAuthForSite(siteUrl) {
  const normalizedUrl = normalizeBaseUrl(String(siteUrl));
  const configPath = defaultConfigPath(process.env);
  await runWithConfigLock(async () => {
    const current = await readConfig(configPath);
    if (Object.hasOwn(current.sites, normalizedUrl)) {
      const existing = current.sites[normalizedUrl];
      const nextCreds = { ...existing };
      if (
        isWechatSiteUrl(normalizedUrl) &&
        nextCreds.wechat &&
        typeof nextCreds.wechat === "object"
      ) {
        const nextWechat = { ...nextCreds.wechat };
        if (nextWechat.authMode === "web") {
          delete nextWechat.webToken;
          delete nextWechat.webCookie;
        } else {
          delete nextWechat.appSecret;
        }
        nextCreds.wechat = nextWechat;
      } else {
        delete nextCreds.cookie;
        delete nextCreds.token;
      }
      current.sites[normalizedUrl] = nextCreds;
      markSelfWrite(configPath);
      await writeConfig(configPath, current);
    }
  });
  loggedOutEnvUrls.add(normalizedUrl);
  const { sites, view } = await loadConfigView();
  await syncAllWorkspaceWatchers(sites);
  updateWindowTitle(sites);
  notifyConfigChanged(view);
}

async function runAuthedForSite(siteUrl, fn) {
  const { conn, client, workspaceDir } = await getSiteClientContext(
    siteUrl || undefined,
  );
  if (!isAuthConnection(conn)) {
    throw new Error("AUTH_REQUIRED");
  }
  try {
    return await fn({ conn, client, workspaceDir });
  } catch (error) {
    if (isAuthFailure(error)) {
      await invalidateExpiredAuthForSite(conn.baseUrl);
      throw new Error("AUTH_REQUIRED", { cause: error });
    }
    throw error;
  }
}

function stopWorkspaceWatcherForDir(dir) {
  const resolved = path.resolve(dir);
  const watcher = workspaceWatchers.get(resolved);
  if (watcher) {
    watcher.close();
    workspaceWatchers.delete(resolved);
  }
  for (const [targetPath, timer] of watchTimers.entries()) {
    if (path.dirname(targetPath) === resolved) {
      clearTimeout(timer);
      watchTimers.delete(targetPath);
    }
  }
}

function stopAllWorkspaceWatchers() {
  for (const dir of [...workspaceWatchers.keys()]) {
    stopWorkspaceWatcherForDir(dir);
  }
  for (const timer of watchTimers.values()) {
    clearTimeout(timer);
  }
  watchTimers.clear();
  uploadedAssetUrlCacheBySite.clear();
  pendingCleanupAssetPaths.clear();
  invalidateWechatListCache();
  blogRemoteListCache.clear();
  lastKnownPostCountBySite.clear();
  lastRemoteMutationMsByPost.clear();
  currentWorkspaceDir = "";
}

async function startWorkspaceWatcherForDir(dir) {
  const resolvedDir = path.resolve(dir);
  if (workspaceWatchers.has(resolvedDir)) return;
  await mkdir(resolvedDir, { recursive: true });
  try {
    const watcher = watch(resolvedDir, (_eventType, filename) => {
      if (!filename) return;
      const isBib = filename.endsWith(".bib");
      const isMd = filename.endsWith(".md");
      if (!isMd && !isBib) return;
      const rawChangedPath = path.join(resolvedDir, filename);
      if (isRecentSelfWrite(rawChangedPath)) return;

      const targetFilename = isBib
        ? filename.replace(/\.bib$/i, ".md")
        : filename;
      const targetPath = isBib
        ? path.join(resolvedDir, targetFilename)
        : rawChangedPath;

      const existingTimer = watchTimers.get(targetPath);
      if (existingTimer) clearTimeout(existingTimer);
      const timer = setTimeout(async () => {
        watchTimers.delete(targetPath);
        if (isRecentSelfWrite(rawChangedPath) || isRecentSelfWrite(targetPath)) {
          return;
        }
        const exists = await stat(targetPath)
          .then((s) => s.isFile())
          .catch(() => false);
        if (isBib && !exists) return;
        mainWindow?.webContents.send("workspace:changed", {
          type: exists ? "updated" : "deleted",
          filePath: targetPath,
          filename: targetFilename,
        });
      }, 250);
      watchTimers.set(targetPath, timer);
    });
    workspaceWatchers.set(resolvedDir, watcher);
  } catch {
    // Watcher is optional on restricted filesystems
  }
}

async function syncAllWorkspaceWatchers(sitesInput) {
  const sites = sitesInput ?? (await listAllStudioSites());
  const localDir = await getLocalWorkspaceDir();
  const desiredDirs = new Set([localDir]);
  const workspaceRoot = await getWorkspaceRoot();

  if (
    typeof activeDraft?.localFilePath === "string" &&
    activeDraft.localFilePath.trim()
  ) {
    const activeResolved = path.resolve(activeDraft.localFilePath.trim());
    if (isPathInsideDir(workspaceRoot, activeResolved)) {
      desiredDirs.add(path.dirname(activeResolved));
    }
  }

  for (const site of sites) {
    if (site.authType === "none" || site.features?.posts === false) continue;
    const siteDir = path.resolve(
      await resolveAccountWorkspaceDir({
        baseUrl: site.url,
        username: site.username,
        env: process.env,
      }),
    );
    desiredDirs.add(siteDir);
  }

  for (const existingDir of [...workspaceWatchers.keys()]) {
    if (!desiredDirs.has(existingDir)) {
      stopWorkspaceWatcherForDir(existingDir);
    }
  }
  for (const desiredDir of desiredDirs) {
    await startWorkspaceWatcherForDir(desiredDir);
  }
  currentWorkspaceDir = localDir;
  return localDir;
}

async function readLocalPostFile(filePath) {
  const [raw, info] = await Promise.all([
    readFile(filePath, "utf8"),
    stat(filePath),
  ]);
  const extracted = extractPostFromMarkdown(raw);
  const outer = parseFrontmatter(raw);
  const hasLegacyEmbeddedCitationFrontmatter =
    outer.hasFrontmatter &&
    extractCitationFrontmatter(outer.body).frontmatter !== null;
  let bibliography = extracted.bibliography ?? "";
  let mtimeMs = info.mtimeMs;
  const bibPath = sidecarBibPathForMarkdown(filePath);
  try {
    const [bibRaw, bibInfo] = await Promise.all([
      readFile(bibPath, "utf8"),
      stat(bibPath),
    ]);
    bibliography = bibRaw.replace(/\r\n?/g, "\n");
    mtimeMs = Math.max(info.mtimeMs, bibInfo.mtimeMs);
  } catch {
    // Sidecar .bib optional; legacy inline bibliography remains supported.
  }
  return {
    ...extracted,
    bibliography,
    mtimeMs,
    hasLegacyEmbeddedCitationFrontmatter,
  };
}

async function scanLocalPosts(dir) {
  await mkdir(dir, { recursive: true });
  const entries = await readdir(dir, { withFileTypes: true });
  const locals = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const filePath = path.join(dir, entry.name);
    try {
      const extracted = await readLocalPostFile(filePath);
      locals.push({
        filePath,
        filename: entry.name,
        ...extracted,
      });
    } catch (error) {
      locals.push({
        filePath,
        filename: entry.name,
        mtimeMs: 0,
        hasFrontmatter: false,
        id: undefined,
        slug: entry.name.replace(/\.md$/i, ""),
        updatedAt: undefined,
        title: entry.name,
        summary: "",
        status: "draft",
        tags: [],
        publishedAt: null,
        hasPublishedAt: false,
        bibliography: "",
        body: "",
        parseError: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return locals;
}

async function writeLocalPostFile(filePath, post, options = {}) {
  const postToWrite = options.markSynced
    ? { ...post, syncedHash: computePostSyncHash(post) }
    : options.clearSyncedHash
      ? { ...post, syncedHash: undefined }
      : post;
  await mkdir(path.dirname(filePath), { recursive: true });
  markSelfWrite(filePath);
  await writeFile(filePath, formatPostMarkdown(postToWrite), "utf8");
  if (options.skipBibWrite !== true) {
    const bibPath = sidecarBibPathForMarkdown(filePath);
    const bibText =
      typeof postToWrite?.bibliography === "string"
        ? postToWrite.bibliography.replace(/\r\n?/g, "\n").trim()
        : "";
    markSelfWrite(bibPath);
    if (bibText) {
      await writeFile(bibPath, `${bibText}\n`, "utf8");
    } else {
      await unlink(bibPath).catch(() => {});
    }
  }
  return filePath;
}

async function removeLocalPostFile(filePath) {
  markSelfWrite(filePath);
  await unlink(filePath);
  const bibPath = sidecarBibPathForMarkdown(filePath);
  markSelfWrite(bibPath);
  await unlink(bibPath).catch(() => {});
}

// Bumped every time the editor saves a file (posts:saveLocal). Background
// writers (sync, list mirroring, publish) read a file or receive a body, wait
// on the network, then write the server's copy back. If the editor saved newer
// content in between, that write-back would silently revert it, so they
// capture the generation first and skip the write when it moved.
const localEditGenerations = new Map();

function localEditGeneration(filePath) {
  if (!filePath) return 0;
  return localEditGenerations.get(path.resolve(filePath)) ?? 0;
}

function bumpLocalEditGeneration(filePath) {
  const key = path.resolve(filePath);
  localEditGenerations.set(key, (localEditGenerations.get(key) ?? 0) + 1);
}

/**
 * Record a freshly created post id in a local file the editor has since
 * rewritten, without touching the editor's content.
 */
async function stampLocalPostId(filePath, post) {
  if (!post?.id) return;
  const generation = localEditGeneration(filePath);
  const current = extractPostFromMarkdown(await readFile(filePath, "utf8"));
  if (current.id) return;
  await writeLocalPostFileIfUnchanged(
    filePath,
    { ...current, id: post.id, slug: current.slug || post.slug },
    generation,
    { skipBibWrite: true },
  );
}

/** @returns {Promise<boolean>} whether the file was written */
async function writeLocalPostFileIfUnchanged(
  filePath,
  post,
  generation,
  options = {},
) {
  if (localEditGeneration(filePath) !== generation) return false;
  await writeLocalPostFile(filePath, post, options);
  return true;
}

/**
 * Write back only an AI-generated summary to the local markdown mirror when
 * the user has not edited the file since publish started and local summary
 * is empty or still matches the pre-enrichment summary. Preserves sidecar
 * `.bib` and body untouched.
 */
async function writeLocalSummaryIfUnchanged({
  localFilePath,
  summary,
  previousSummary = "",
  editGeneration,
}) {
  if (!localFilePath || !summary) return false;
  if (localEditGeneration(localFilePath) !== editGeneration) return false;
  const current = await readLocalPostFile(localFilePath);
  const currentSummary = (current.summary ?? "").trim();
  const expectedPrev = String(previousSummary ?? "").trim();
  if (currentSummary === summary.trim()) return true;
  if (currentSummary && currentSummary !== expectedPrev) return false;
  const wasUntouched = isLocalFileUntouchedSinceSync(current);
  const wrote = await writeLocalPostFileIfUnchanged(
    localFilePath,
    { ...current, summary },
    editGeneration,
    { skipBibWrite: true, markSynced: wasUntouched },
  );
  if (
    wrote &&
    activeDraft &&
    activeDraft.localFilePath &&
    path.resolve(activeDraft.localFilePath) === path.resolve(localFilePath)
  ) {
    const activeSummary = (activeDraft.summary ?? "").trim();
    if (!activeSummary || activeSummary === expectedPrev) {
      activeDraft = { ...activeDraft, summary };
    }
  }
  return wrote;
}

const localEnrichmentManager = createLocalEnrichmentManager({
  mutatePostLinks,
  readPostLinks,
  getSiteClientContext,
  isAuthConnection,
  settingsPath: defaultAgentSettingsPath(process.env),
  piAgentDir: defaultPiAgentDir(process.env),
  writeLocalSummaryIfUnchanged,
  getEditGeneration: localEditGeneration,
  isNetworkFailure,
  onSiteMutated: (siteUrl, postId) => recordRemoteMutation(siteUrl, postId),
  onStatus: (ev) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("posts:enrichmentUpdated", ev);
    }
  },
});

function buildSafePullPath(dir, post, usedNames) {
  const baseSlug =
    (post.slug || postTitleSlug(post.title || "post"))
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "post";
  let filename = `${baseSlug}.md`;
  if (usedNames.has(filename) && post.id) {
    filename = `${baseSlug}-${post.id.slice(-6)}.md`;
  }
  let counter = 2;
  while (usedNames.has(filename)) {
    filename = `${baseSlug}-${counter}.md`;
    counter += 1;
  }
  usedNames.add(filename);
  return path.join(dir, filename);
}

async function listUsedFilenames(dir) {
  await mkdir(dir, { recursive: true });
  const entries = await readdir(dir, { withFileTypes: true });
  return new Set(entries.filter((e) => e.isFile()).map((e) => e.name));
}

async function flushPendingAssetCleanup(workspaceDir) {
  if (!workspaceDir || pendingCleanupAssetPaths.size === 0) return;
  const extraBodies =
    activeDraft && typeof activeDraft.body === "string"
      ? [activeDraft.body]
      : [];
  const removed = await cleanupUploadedLocalAssets(
    workspaceDir,
    pendingCleanupAssetPaths,
    extraBodies,
  );
  for (const resolved of removed) {
    pendingCleanupAssetPaths.delete(resolved);
  }
}

function getSiteAssetCache(siteUrl) {
  const key = siteUrl || "__default__";
  let cache = uploadedAssetUrlCacheBySite.get(key);
  if (!cache) {
    cache = new Map();
    uploadedAssetUrlCacheBySite.set(key, cache);
  }
  return cache;
}

function findRootUploadImages(markdownBody) {
  if (typeof markdownBody !== "string" || !markdownBody.includes("/uploads/")) {
    return [];
  }
  const text = markdownBody.replace(/\r\n/g, "\n");
  /** @type {Array<{ start: number, end: number, destStart: number, destEnd: number, rawPath: string }>} */
  const refs = [];
  let i = 0;
  let atLineStart = true;
  /** @type {{ char: string, count: number } | null} */
  let fence = null;
  let inlineBackticks = 0;

  while (i < text.length) {
    if (atLineStart) {
      const fenceMatch = /^ {0,3}(`{3,}|~{3,})([^\n]*)/.exec(text.slice(i));
      if (fenceMatch) {
        const marker = fenceMatch[1] ?? "";
        const char = marker[0] ?? "`";
        const count = marker.length;
        const tail = (fenceMatch[2] ?? "").trim();
        if (!fence) {
          if (!(char === "`" && tail.includes("`"))) {
            fence = { char, count };
          }
        } else if (fence.char === char && count >= fence.count && tail === "") {
          fence = null;
        }
        const nl = text.indexOf("\n", i);
        if (nl < 0) break;
        i = nl + 1;
        atLineStart = true;
        continue;
      }
    }
    const ch = text[i] ?? "";
    if (fence) {
      atLineStart = ch === "\n";
      i += 1;
      continue;
    }
    if (ch === "`") {
      let count = 0;
      while (text[i + count] === "`") count += 1;
      if (inlineBackticks === 0) inlineBackticks = count;
      else if (inlineBackticks === count) inlineBackticks = 0;
      i += count;
      atLineStart = false;
      continue;
    }
    if (inlineBackticks > 0) {
      if (ch === "\n") {
        if (text[i + 1] === "\n") inlineBackticks = 0;
        atLineStart = true;
      } else {
        atLineStart = false;
      }
      i += 1;
      continue;
    }
    if (ch === "\\" && i + 1 < text.length) {
      i += 2;
      atLineStart = false;
      continue;
    }
    if (ch === "!" && text[i + 1] === "[") {
      let altEnd = i + 2;
      while (altEnd < text.length) {
        if (text[altEnd] === "\\") {
          altEnd += 2;
          continue;
        }
        if (text[altEnd] === "\n" || text[altEnd] === "]") break;
        altEnd += 1;
      }
      if (text[altEnd] === "]" && text[altEnd + 1] === "(") {
        let pos = altEnd + 2;
        while (pos < text.length && (text[pos] === " " || text[pos] === "\t")) {
          pos += 1;
        }
        let destStart = pos;
        let destEnd = pos;
        let rawPath = "";
        if (text[pos] === "<") {
          const closeAngle = text.indexOf(">", pos + 1);
          const nextNl = text.indexOf("\n", pos + 1);
          if (closeAngle > pos && (nextNl < 0 || closeAngle < nextNl)) {
            rawPath = text.slice(pos + 1, closeAngle).trim();
            destStart = pos;
            destEnd = closeAngle + 1;
            pos = closeAngle + 1;
          }
        } else {
          let depth = 0;
          while (pos < text.length) {
            const dc = text[pos];
            if (dc === "\\" && pos + 1 < text.length) {
              pos += 2;
              continue;
            }
            if (dc === "(") depth += 1;
            else if (dc === ")") {
              if (depth === 0) break;
              depth -= 1;
            } else if (dc === " " || dc === "\t" || dc === "\n") {
              break;
            }
            pos += 1;
          }
          destEnd = pos;
          rawPath = text.slice(destStart, destEnd).replace(/\\([ ()\\])/g, "$1");
        }
        if (rawPath.startsWith("/uploads/") && !rawPath.startsWith("//")) {
          let tailPos = pos;
          while (
            tailPos < text.length &&
            (text[tailPos] === " " || text[tailPos] === "\t")
          ) {
            tailPos += 1;
          }
          let closeParen = -1;
          if (text[tailPos] === ")") {
            closeParen = tailPos;
          } else if (text[tailPos] === '"' || text[tailPos] === "'") {
            const tQuote = text[tailPos];
            let tEnd = tailPos + 1;
            while (tEnd < text.length) {
              if (text[tEnd] === "\\" && tQuote === '"') {
                tEnd += 2;
                continue;
              }
              if (text[tEnd] === "\n" || text[tEnd] === tQuote) break;
              tEnd += 1;
            }
            if (text[tEnd] === tQuote) {
              let afterTitle = tEnd + 1;
              while (
                afterTitle < text.length &&
                (text[afterTitle] === " " || text[afterTitle] === "\t")
              ) {
                afterTitle += 1;
              }
              if (text[afterTitle] === ")") closeParen = afterTitle;
            }
          }
          if (closeParen >= 0) {
            refs.push({
              start: i,
              end: closeParen + 1,
              destStart,
              destEnd,
              rawPath,
            });
            i = closeParen + 1;
            atLineStart = false;
            continue;
          }
        }
      }
    }
    atLineStart = ch === "\n";
    i += 1;
  }
  return refs;
}

function rewriteRootUploadRefs(markdownBody, urlByRawPath) {
  const normalized = markdownBody.replace(/\r\n/g, "\n");
  const refs = findRootUploadImages(normalized);
  if (refs.length === 0) return { body: normalized, rewrittenCount: 0 };
  let output = normalized;
  let rewrittenCount = 0;
  for (let idx = refs.length - 1; idx >= 0; idx -= 1) {
    const ref = refs[idx];
    const nextUrl = ref ? urlByRawPath.get(ref.rawPath) : null;
    if (!ref || !nextUrl) continue;
    output =
      output.slice(0, ref.destStart) + nextUrl + output.slice(ref.destEnd);
    rewrittenCount += 1;
  }
  return { body: output, rewrittenCount };
}

async function uploadRelativeImages(
  body,
  baseDir,
  client,
  workspaceDir,
  siteUrl = client?.baseUrl ?? "",
  linkRecord = null,
  linksStore = null,
) {
  const siteCache = getSiteAssetCache(siteUrl);
  const cachedFromLink = linkRecord?.uploadedAssets?.[siteUrl];
  if (cachedFromLink) {
    for (const [rawKey, remoteUrl] of Object.entries(cachedFromLink)) {
      if (!rawKey.startsWith("/")) {
        const abs = path.resolve(baseDir, rawKey);
        if (!siteCache.has(abs)) siteCache.set(abs, remoteUrl);
      }
    }
  }
  const result = await uploadRelativeImagesWithTracking(body, baseDir, client, {
    workspaceDir,
    uploadedUrlCache: siteCache,
    skipMissing: true,
  });
  /** @type {Array<{ rawKey: string, remoteUrl: string }>} */
  const uploadedAssetEntries = [];
  const seenEntryKeys = new Set();
  for (const assetPath of result.uploadedAssetPaths) {
    pendingCleanupAssetPaths.add(assetPath);
  }
  for (const entry of result.uploadedEntries ?? []) {
    if (!siteUrl || !entry?.remoteUrl) continue;
    const relKey = isPathInsideDir(baseDir, entry.absPath)
      ? `./${path.relative(baseDir, entry.absPath).replace(/\\/g, "/")}`
      : entry.rawPath;
    if (!relKey || seenEntryKeys.has(relKey)) continue;
    seenEntryKeys.add(relKey);
    uploadedAssetEntries.push({ rawKey: relKey, remoteUrl: entry.remoteUrl });
    if (linksStore && linkRecord) {
      recordPostLinkUploadedAsset(linksStore, {
        docId: linkRecord.docId,
        siteUrl,
        rawKey: relKey,
        remoteUrl: entry.remoteUrl,
      });
    }
  }
  return { ...result, uploadedAssetEntries };
}

async function prepareBodyForSite({
  body,
  baseDir,
  workspaceDir,
  siteUrl,
  client,
  originSiteUrl,
  linkRecord,
  linksStore,
}) {
  const uploadedLocal = await uploadRelativeImages(
    body,
    baseDir,
    client,
    workspaceDir,
    siteUrl,
    linkRecord,
    linksStore,
  );

  let nextBody = uploadedLocal.body;
  let rewrittenCount = uploadedLocal.rewrittenCount;
  const uploadedAssetEntries = [...uploadedLocal.uploadedAssetEntries];

  if (originSiteUrl && originSiteUrl !== siteUrl) {
    const rootRefs = selectCrossSiteRootUploadRefs(
      body,
      nextBody,
      findRootUploadImages,
    );
    if (rootRefs.length > 0) {
      const originBase = originSiteUrl.replace(/\/+$/, "");
      const urlByRawPath = new Map();
      const seen = new Set();
      for (const ref of rootRefs) {
        if (seen.has(ref.rawPath)) continue;
        seen.add(ref.rawPath);
        const cached = linkRecord?.uploadedAssets?.[siteUrl]?.[ref.rawPath];
        if (cached) {
          urlByRawPath.set(ref.rawPath, cached);
          continue;
        }
        try {
          const res = await fetch(`${originBase}${ref.rawPath}`, {
            signal: AbortSignal.timeout(20000),
          });
          if (res.ok) {
            const buf = Buffer.from(await res.arrayBuffer());
            if (
              buf.length > 0 &&
              buf.length <= 5 * 1024 * 1024 &&
              detectImageMime(buf)
            ) {
              const filename =
                path.basename(ref.rawPath.split("?")[0] || "") || "image.png";
              const uploaded = await client.uploadImage(filename, {
                buffer: buf,
                filename,
              });
              urlByRawPath.set(ref.rawPath, uploaded.url);
              uploadedAssetEntries.push({
                rawKey: ref.rawPath,
                remoteUrl: uploaded.url,
              });
              if (linksStore && linkRecord) {
                recordPostLinkUploadedAsset(linksStore, {
                  docId: linkRecord.docId,
                  siteUrl,
                  rawKey: ref.rawPath,
                  remoteUrl: uploaded.url,
                });
              }
              continue;
            }
          }
        } catch {
          // Fall back to origin absolute URL below
        }
        const fallbackUrl = `${originBase}${ref.rawPath}`;
        urlByRawPath.set(ref.rawPath, fallbackUrl);
        uploadedAssetEntries.push({
          rawKey: ref.rawPath,
          remoteUrl: fallbackUrl,
        });
        if (linksStore && linkRecord) {
          recordPostLinkUploadedAsset(linksStore, {
            docId: linkRecord.docId,
            siteUrl,
            rawKey: ref.rawPath,
            remoteUrl: fallbackUrl,
          });
        }
      }
      if (urlByRawPath.size > 0) {
        const rewritten = rewriteRootUploadRefs(nextBody, urlByRawPath);
        nextBody = rewritten.body;
        rewrittenCount += rewritten.rewrittenCount;
      }
    }
  }

  return {
    body: nextBody,
    rewrittenCount,
    uploadedAssetPaths: uploadedLocal.uploadedAssetPaths,
    uploadedAssetEntries,
  };
}

/**
 * Save a staged draft unless it would show readers exactly what the live post
 * already shows (the editor normalising CRLF is the usual culprit). In that case
 * any existing staged draft is discarded and the live post returned, so Studio
 * stops flagging the post as having unpublished changes. The server performs
 * the same check; doing it here saves the write and keeps the UI honest even
 * against an older server.
 */
async function saveOrDropStagedDraft(client, postId, payload, options = {}) {
  const live = await client.getPost(postId);
  if (live) {
    const unpacked = unpackPostCitations(live);
    if (
      options.skipSummaryOnlyDraft &&
      stagedDraftMatchesLive({ ...payload, summary: undefined }, unpacked)
    ) {
      return live.draft ? client.discardPostDraft(postId) : live;
    }
    if (stagedDraftMatchesLive(payload, unpacked)) {
      return live.draft ? client.discardPostDraft(postId) : live;
    }
  }
  return client.savePostDraft(postId, payload);
}

/**
 * Reconcile a staged draft response from a site that may not yet persist
 * `draft.summary`, preserving the local summary and tracking unsupported sites.
 */
function reconcileDraftSummaryResult(siteUrl, working, desiredSummary) {
  if (typeof desiredSummary !== "string") {
    return { effectiveWorking: working, summaryUnsupported: false };
  }
  const summarySynced =
    String(working.summary ?? "").trim() === desiredSummary.trim();
  if (summarySynced) {
    if (siteUrl) unsupportedDraftSummarySites.delete(siteUrl);
    return { effectiveWorking: working, summaryUnsupported: false };
  }
  if (siteUrl) unsupportedDraftSummarySites.add(siteUrl);
  return {
    effectiveWorking: { ...working, summary: desiredSummary },
    summaryUnsupported: true,
  };
}

function unpackPostCitations(remote) {
  if (!remote || typeof remote !== "object") return remote;
  const bodyExt = extractCitationFrontmatter(remote.body ?? "");
  const bibliography =
    bodyExt.bibliography ??
    (typeof remote.bibliography === "string" ? remote.bibliography : "");
  const citationStyle = normalizeCitationStyle(
    bodyExt.citationStyle ?? remote.citationStyle,
  );
  let draft = remote.draft;
  if (
    remote.draft &&
    typeof remote.draft === "object" &&
    !Array.isArray(remote.draft)
  ) {
    const dExt = extractCitationFrontmatter(remote.draft.body ?? "");
    const dBib =
      typeof remote.draft.bibliography === "string"
        ? remote.draft.bibliography
        : (dExt.bibliography ?? "");
    const dStyle = normalizeCitationStyle(
      dExt.citationStyle ?? remote.draft.citationStyle,
    );
    draft = {
      ...remote.draft,
      body: dExt.body,
      bibliography: dBib,
      citationStyle: dStyle,
    };
  }
  return {
    ...remote,
    body: bodyExt.body,
    bibliography,
    citationStyle,
    ...(remote.draft !== undefined ? { draft } : {}),
  };
}

function effectiveWorkingPost(remote) {
  const unpacked = unpackPostCitations(remote);
  if (
    unpacked &&
    isLivePostStatus(unpacked.status) &&
    unpacked.draft &&
    typeof unpacked.draft === "object" &&
    !Array.isArray(unpacked.draft)
  ) {
    const d = unpacked.draft;
    return {
      ...unpacked,
      title: typeof d.title === "string" ? d.title : (unpacked.title ?? ""),
      summary:
        typeof d.summary === "string" ? d.summary : (unpacked.summary ?? ""),
      body: typeof d.body === "string" ? d.body : (unpacked.body ?? ""),
      tags: Array.isArray(d.tags) ? d.tags : (unpacked.tags ?? []),
      publishedAt:
        d.publishedAt !== undefined ? d.publishedAt : unpacked.publishedAt,
      bibliography: typeof d.bibliography === "string" ? d.bibliography : "",
      citationStyle: normalizeCitationStyle(d.citationStyle),
      updatedAt:
        typeof d.updatedAt === "string" && d.updatedAt
          ? d.updatedAt
          : unpacked.updatedAt,
    };
  }
  return {
    ...unpacked,
    bibliography: unpacked?.bibliography ?? "",
    citationStyle: normalizeCitationStyle(unpacked?.citationStyle),
  };
}

async function autoSyncLocalDrafts(
  workspaceDir,
  client,
  remotePosts,
  skipLocalPaths = new Set(),
  skipRemoteIds = new Set(),
  fetchedAtMs = 0,
) {
  const siteUrl = client?.baseUrl ?? "";
  if (isWechatSiteUrl(siteUrl)) return;
  const locals = await scanLocalPosts(workspaceDir);
  if (locals.length === 0) return;

  const siteCache = getSiteAssetCache(siteUrl);
  const remoteIndexById = new Map();
  const remoteById = new Map();
  for (let i = 0; i < remotePosts.length; i += 1) {
    const post = remotePosts[i];
    const id = post?.id;
    if (id) {
      remoteIndexById.set(id, i);
      remoteById.set(String(id), post);
    }
  }

  const { canonicalLocals } = deduplicateSiteLocalsForAutoSync(locals, {
    skipLocalPaths,
    skipRemoteIds,
    remoteById,
  });

  for (const local of canonicalLocals) {
    if (local.parseError) continue;
    const localStatus = local.status ?? "draft";
    if (localStatus !== "draft" && !isLivePostStatus(localStatus)) continue;

    try {
      const editGeneration = localEditGeneration(local.filePath);
      const fresh = await readLocalPostFile(local.filePath);
      const title = fresh.title?.trim() ?? "";
      const body = fresh.body ?? "";
      const status = fresh.status ?? "draft";
      if (status !== "draft" && !isLivePostStatus(status)) continue;

      if (status === "draft" && !fresh.id) {
        const { body: uploadedBody } = await uploadRelativeImages(
          body,
          path.dirname(local.filePath),
          client,
          workspaceDir,
          siteUrl,
        );
        const payload = buildCreatePayload({
          title,
          summary: fresh.summary ?? "",
          body: uploadedBody,
          status: "draft",
          tags: fresh.tags ?? [],
          publishedAt: fresh.publishedAt ?? null,
          ...(fresh.bibliography !== undefined
            ? { bibliography: fresh.bibliography }
            : {}),
          ...(fresh.citationStyle !== undefined
            ? { citationStyle: fresh.citationStyle }
            : {}),
        });
        const created = await client.createPost(payload);
        const enriched = enrichPost(created);
        const wrote = await writeLocalPostFileIfUnchanged(
          local.filePath,
          enriched,
          editGeneration,
          { markSynced: true },
        );
        if (!wrote && enriched.id) {
          // The editor saved newer content meanwhile; keep it, but record the
          // new id so the next pass updates instead of creating a duplicate.
          await stampLocalPostId(local.filePath, enriched).catch(() => {});
        }
        if (enriched.id) {
          remoteIndexById.set(enriched.id, remotePosts.length);
        }
        remotePosts.push(enriched);
        continue;
      }

      if (!fresh.id) continue;
      const remoteIdx = remoteIndexById.get(fresh.id);
      if (remoteIdx === undefined) continue;
      let remote = remotePosts[remoteIdx];
      if (!remote || remote.status !== status) continue;
      const lastMutationMs =
        lastRemoteMutationMsByPost.get(`${siteUrl}\0${String(fresh.id)}`) ?? 0;
      if (lastMutationMs > 0 && fetchedAtMs > 0 && lastMutationMs > fetchedAtMs) {
        continue;
      }
      const remoteEffIso = remoteEffectiveUpdatedAt(remote);
      if (
        fresh.updatedAt &&
        remoteEffIso &&
        Date.parse(fresh.updatedAt) > Date.parse(remoteEffIso)
      ) {
        continue;
      }

      if (status === "draft") {
        const hasLocalImgs = await hasExistingLocalImages(
          body,
          path.dirname(local.filePath),
          siteCache,
        );
        if (isMetadataOnlyRemotePost(remote)) {
          const remoteTime = remoteEffIso ? Date.parse(remoteEffIso) : 0;
          const shouldHydrate =
            hasLocalImgs ||
            (!isLocalFileUntouchedSinceSync(fresh) &&
              (!remoteEffIso ||
                !fresh.updatedAt ||
                fresh.updatedAt === remoteEffIso ||
                local.mtimeMs > remoteTime + 2000));
          if (!shouldHydrate) continue;
          remote = await client.getPost(fresh.id);
          remotePosts[remoteIdx] = remote;
          if (!remote || remote.status !== "draft") continue;
        }
        const unpackedRemote = unpackPostCitations(remote);
        if (!postsContentDiffers(fresh, unpackedRemote) && !hasLocalImgs) {
          continue;
        }

        const remoteTime = unpackedRemote.updatedAt
          ? Date.parse(unpackedRemote.updatedAt)
          : 0;
        const shouldPushLocal =
          hasLocalImgs ||
          (!isLocalFileUntouchedSinceSync(fresh) &&
            (!unpackedRemote.updatedAt ||
              !fresh.updatedAt ||
              fresh.updatedAt === unpackedRemote.updatedAt ||
              local.mtimeMs > remoteTime));
        if (!shouldPushLocal) continue;

        const { body: uploadedBody } = await uploadRelativeImages(
          body,
          path.dirname(local.filePath),
          client,
          workspaceDir,
          siteUrl,
        );
        const payload = buildUpdatePayload(unpackedRemote, {
          title,
          summary: fresh.summary ?? "",
          body: uploadedBody,
          status: "draft",
          tags: fresh.tags ?? [],
          hasPublishedAt: fresh.hasPublishedAt,
          publishedAt: fresh.publishedAt ?? null,
          bibliography: fresh.bibliography ?? null,
          citationStyle: fresh.citationStyle ?? "apa",
        });
        const updated = await client.updatePost(fresh.id, payload);
        recordRemoteMutation(siteUrl, fresh.id);
        const enriched = enrichPost(updated);
        await writeLocalPostFileIfUnchanged(
          local.filePath,
          enriched,
          editGeneration,
          { markSynced: true },
        );
        remotePosts[remoteIdx] = enriched;
        continue;
      }

      const hasLocalImgs = await hasExistingLocalImages(
        body,
        path.dirname(local.filePath),
        siteCache,
      );
      if (isMetadataOnlyRemotePost(remote)) {
        const remoteTime = remoteEffIso ? Date.parse(remoteEffIso) : 0;
        const shouldHydrate =
          hasLocalImgs ||
          (!isLocalFileUntouchedSinceSync(fresh) &&
            (!remoteEffIso ||
              !fresh.updatedAt ||
              fresh.updatedAt === remoteEffIso ||
              local.mtimeMs > remoteTime + 2000));
        if (!shouldHydrate) continue;
        remote = await client.getPost(fresh.id);
        remotePosts[remoteIdx] = remote;
        if (!remote || remote.status !== status) continue;
      }
      const working = effectiveWorkingPost(remote);
      const skipSummaryOnly = unsupportedDraftSummarySites.has(siteUrl);
      if (
        !postsContentDiffers(
          skipSummaryOnly ? { ...fresh, summary: working.summary ?? "" } : fresh,
          working,
        ) &&
        !hasLocalImgs
      ) {
        continue;
      }
      const workingTime = working.updatedAt ? Date.parse(working.updatedAt) : 0;
      const shouldPushLocal =
        hasLocalImgs ||
        (!isLocalFileUntouchedSinceSync(fresh) &&
          (!working.updatedAt ||
            !fresh.updatedAt ||
            fresh.updatedAt === working.updatedAt ||
            local.mtimeMs > workingTime));
      if (!shouldPushLocal) continue;

      const { body: uploadedBody } = await uploadRelativeImages(
        body,
        path.dirname(local.filePath),
        client,
        workspaceDir,
        siteUrl,
      );
      const packedDraftBody = embedCitationFrontmatter(uploadedBody, {
        bibliography: fresh.bibliography ?? "",
        citationStyle: normalizeCitationStyle(fresh.citationStyle),
      });
      const draftPayload = {
        title,
        summary: fresh.summary ?? "",
        body: packedDraftBody,
        tags: fresh.tags ?? [],
        ...(fresh.hasPublishedAt
          ? { publishedAt: fresh.publishedAt ?? null }
          : {}),
      };
      // A local file that differs from the live post only in line endings or
      // trailing blanks is not an edit: drop any staged draft instead of
      // saving one, and leave the post alone when there is none.
      let updated;
      if (
        stagedDraftMatchesLive(
          skipSummaryOnly
            ? { ...draftPayload, summary: undefined }
            : draftPayload,
          unpackPostCitations(remote),
        )
      ) {
        if (!remote.draft) continue;
        updated = await client.discardPostDraft(fresh.id);
      } else {
        updated = await client.savePostDraft(fresh.id, draftPayload);
      }
      const enriched = enrichPost(updated);
      const { effectiveWorking: nextWorking } = reconcileDraftSummaryResult(
        siteUrl,
        effectiveWorkingPost(enriched),
        fresh.summary ?? "",
      );
      await writeLocalPostFileIfUnchanged(
        local.filePath,
        nextWorking,
        editGeneration,
        { markSynced: !unsupportedDraftSummarySites.has(siteUrl) },
      );
      remotePosts[remoteIdx] = enriched;
    } catch (error) {
      if (isAuthFailure(error)) throw error;
      // Preserve local draft when transient sync fails; next poll/online retries.
    }
  }
  await flushPendingAssetCleanup(workspaceDir);
}

function enrichPost(post) {
  const metadataOnly = isMetadataOnlyRemotePost(post);
  if (metadataOnly) {
    const live = isLivePostStatus(post?.status ?? "draft");
    const hasDraft = Boolean(live && (post?.hasDraft === true || post?.draft));
    const explicitPublicPath =
      typeof post?.publicPath === "string" && post.publicPath.trim()
        ? post.publicPath.trim()
        : "";
    const precomputedTrans =
      typeof post?.translationStatus === "string" && post.translationStatus
        ? post.translationStatus
        : "";
    return {
      ...post,
      body: "",
      bibliography: "",
      citationStyle: normalizeCitationStyle(post?.citationStyle),
      hasDraft,
      draftUpdatedAt: hasDraft
        ? (post?.draft?.updatedAt ?? post?.draftUpdatedAt ?? null)
        : null,
      translationStatus: precomputedTrans || translationStatusOf(post),
      publicPath:
        live &&
        (/^https?:\/\//i.test(explicitPublicPath) ||
          explicitPublicPath.startsWith("/"))
          ? explicitPublicPath
          : live
            ? publicPostPath(post)
            : "",
      metadataOnly: true,
    };
  }
  const unpacked = unpackPostCitations(post);
  const explicitPublicPath =
    typeof unpacked.publicPath === "string" && unpacked.publicPath.trim()
      ? unpacked.publicPath.trim()
      : "";
  const precomputedTrans =
    typeof unpacked.translationStatus === "string" && unpacked.translationStatus
      ? unpacked.translationStatus
      : "";
  return {
    ...unpacked,
    translationStatus: precomputedTrans || translationStatusOf(unpacked),
    publicPath:
      /^https?:\/\//i.test(explicitPublicPath) ||
      (isLivePostStatus(unpacked.status) && explicitPublicPath.startsWith("/"))
        ? explicitPublicPath
        : isLivePostStatus(unpacked.status)
          ? publicPostPath(unpacked)
          : "",
  };
}

function buildConfigView(sitesList, configPath = defaultConfigPath(process.env)) {
  const authedSites = sitesList.filter((s) => s.authType !== "none");
  const features =
    authedSites.length > 0
      ? {
          posts: authedSites.some((s) => s.features.posts),
          comments: authedSites.some((s) => s.features.comments),
          links: authedSites.some((s) => s.features.links),
        }
      : resolveEffectiveSiteFeatures(null, null);
  return {
    configPath,
    features,
    sites: sitesList.map((site) => ({
      url: site.url,
      alias: site.alias,
      provider:
        site.provider ??
        (isWechatSiteUrl(site.url) ? "wechat" : "blog-studio"),
      authType: site.authType,
      username: site.username,
      updatedAt: site.updatedAt,
      features: site.features,
      detectedFeatures: site.detectedFeatures,
      ...(site.wechat ? { wechat: site.wechat } : {}),
    })),
    bridge: studioBridge
      ? {
          running: true,
          bridgeFilePath: studioBridge.bridgeFilePath,
        }
      : { running: false, bridgeFilePath: defaultBridgeFilePath(process.env) },
  };
}

function updateWindowTitle(sitesList = []) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const authed = sitesList.filter((s) => s.authType !== "none");
  if (authed.length === 0) {
    mainWindow.setTitle(APP_DISPLAY_NAME);
  } else if (authed.length === 1) {
    const only = authed[0];
    mainWindow.setTitle(
      `${APP_DISPLAY_NAME} — ${siteDisplayName(only.url, only.alias)}`,
    );
  } else {
    mainWindow.setTitle(
      mT("title.sites", {
        appName: APP_DISPLAY_NAME,
        count: authed.length,
        unit: authed.length === 1 ? "site" : "sites",
      }),
    );
  }
}

function requestRendererFlush(timeoutMs = 3000) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return Promise.resolve();
  }
  const win = mainWindow;
  const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      ipcMain.removeListener("app:edits-flushed", onAck);
      resolve(undefined);
    };
    const onAck = (ackEvent, payload) => {
      if (ackEvent.sender === win.webContents && payload?.requestId === requestId) {
        finish();
      }
    };
    ipcMain.on("app:edits-flushed", onAck);
    timer = setTimeout(finish, timeoutMs);
    win.webContents.send("app:flush-edits", { requestId });
  });
}

function requestRendererAction(
  reqChannel,
  resChannel,
  data,
  timeoutMs = 5000,
) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return Promise.resolve({ handled: false });
  }
  const win = mainWindow;
  const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      ipcMain.removeListener(resChannel, onRes);
      resolve(outcome);
    };
    const onRes = (ackEvent, payload) => {
      if (
        ackEvent.sender === win.webContents &&
        payload?.requestId === requestId
      ) {
        finish(payload);
      }
    };
    ipcMain.on(resChannel, onRes);
    timer = setTimeout(
      () => finish({ handled: false, timedOut: true }),
      timeoutMs,
    );
    win.webContents.send(reqChannel, { requestId, data });
  });
}

async function loadConfigView() {
  const configPath = defaultConfigPath(process.env);
  const sites = await listAllStudioSites();
  return { sites, view: buildConfigView(sites, configPath) };
}

async function broadcastConfigChanged() {
  try {
    const { sites, view } = await loadConfigView();
    updateWindowTitle(sites);
    await syncAllWorkspaceWatchers(sites);
    const snapshot = JSON.stringify(view);
    if (snapshot === lastConfigSnapshot) return view;
    lastConfigSnapshot = snapshot;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("config:changed", view);
    }
    return view;
  } catch {
    return null;
  }
}

async function startConfigWatcher() {
  if (configWatcher) {
    configWatcher.close();
    configWatcher = null;
  }
  const configPath = defaultConfigPath(process.env);
  const configDir = path.dirname(configPath);
  const configBase = path.basename(configPath);
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  try {
    configWatcher = watch(configDir, (_eventType, filename) => {
      if (filename && String(filename) !== configBase) return;
      if (isRecentSelfWrite(configPath)) return;
      if (configWatchTimer) clearTimeout(configWatchTimer);
      configWatchTimer = setTimeout(() => {
        configWatchTimer = null;
        if (isRecentSelfWrite(configPath)) return;
        void broadcastConfigChanged();
      }, 200);
    });
  } catch {
    // Watcher is optional on restricted filesystems
  }
}

const UPDATE_STARTUP_DELAY_MS = 8_000;
const UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** @type {ReturnType<typeof createUpdateController> | null} */
let updateController = null;
let updateTimer = null;

function getUpdateController() {
  if (!updateController) {
    updateController = createUpdateController({
      currentVersion: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      appImage: Boolean(process.env.APPIMAGE),
      portable: Boolean(process.env.PORTABLE_EXECUTABLE_DIR),
      resolveInPlaceTarget: () =>
        detectInPlaceTarget({
          platform: process.platform,
          isPackaged: app.isPackaged,
          execPath: process.execPath,
          appImagePath: process.env.APPIMAGE,
        }),
      updatesDir: () => path.join(app.getPath("userData"), "updates"),
      stageUpdate: ({ kind, filePath, stageDir, expectedVersion }) => {
        if (kind === "mac-app") {
          return stageMacZipUpdate({
            zipPath: filePath,
            stageDir,
            expectedVersion,
          });
        }
        return stageLinuxAppImageUpdate({ filePath });
      },
      spawnSwap: ({
        kind,
        targetPath,
        stagedPath,
        stageRoot,
        relaunch,
        logFile,
      }) =>
        spawnInPlaceSwap({
          kind,
          pid: process.pid,
          targetPath,
          stagedPath,
          stageRoot,
          relaunch,
          logFile,
        }),
      quitApp: () => app.quit(),
      autoDownload: true,
      // net.fetch honours the system proxy, which plain fetch does not.
      fetch: (input, init) => net.fetch(input, init),
      downloadsDir: () => app.getPath("downloads"),
      openPath: (p) => shell.openPath(p),
      showItemInFolder: (p) => shell.showItemInFolder(p),
      broadcast: (state) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("update:state", state);
        }
      },
    });
  }
  return updateController;
}

function scheduleUpdateChecks() {
  // Dev builds share the packaged version number; skip auto-polling there
  // unless explicitly requested. Manual checks always work.
  if (!app.isPackaged && process.env.BLOG_STUDIO_UPDATE_CHECK !== "1") return;
  if (process.env.BLOG_STUDIO_UPDATE_CHECK === "0") return;
  setTimeout(() => {
    void getUpdateController().check({ background: true });
  }, UPDATE_STARTUP_DELAY_MS);
  updateTimer = setInterval(() => {
    void getUpdateController().check({ background: true });
  }, UPDATE_INTERVAL_MS);
}

function registerAppMenu() {
  const sendCmd = (name) => mainWindow?.webContents.send("menu:command", name);
  const checkUpdatesItem = {
    label: mT("menu.checkUpdates"),
    click: () => sendCmd("check-updates"),
  };
  const template = [
    ...(process.platform === "darwin"
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" },
              checkUpdatesItem,
              { type: "separator" },
              {
                label: mT("menu.settings"),
                accelerator: "CmdOrCtrl+,",
                click: () => sendCmd("open-settings"),
              },
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              { role: "quit" },
            ],
          },
        ]
      : []),
    {
      label: mT("menu.file"),
      submenu: [
        {
          label: mT("menu.newPost"),
          accelerator: "CmdOrCtrl+N",
          click: () => sendCmd("new-post"),
        },
        {
          label: mT("menu.addSite"),
          click: () => sendCmd("add-site"),
        },
        {
          label: mT("menu.saveLocal"),
          accelerator: "CmdOrCtrl+S",
          click: () => sendCmd("save-local"),
        },
        {
          label: mT("menu.publish"),
          accelerator: "CmdOrCtrl+Shift+S",
          click: () => sendCmd("push-remote"),
        },
        {
          label: mT("menu.export"),
          accelerator: "CmdOrCtrl+Shift+E",
          click: () => sendCmd("export"),
        },
        ...(process.platform !== "darwin" ? [{ role: "quit" }] : []),
      ],
    },
    {
      label: mT("menu.edit"),
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
        { type: "separator" },
        {
          label: mT("menu.find"),
          accelerator: "CmdOrCtrl+F",
          click: () => sendCmd("find"),
        },
      ],
    },
    {
      label: mT("menu.view"),
      submenu: [{ role: "reload" }, { role: "toggleDevTools" }],
    },
    ...(process.platform !== "darwin"
      ? [{ label: mT("menu.help"), submenu: [checkUpdatesItem] }]
      : []),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    await createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

const MAX_AGENT_IMAGE_EDGE = 1568;
const MAX_PNG_BEFORE_JPEG_BYTES = 512 * 1024;

function resizeImageWithNativeImage(buffer, mime) {
  if (mime === "image/gif") {
    return { buffer, mime };
  }
  try {
    const img = nativeImage.createFromBuffer(buffer);
    if (img.isEmpty()) {
      return { buffer, mime };
    }
    const origSize = img.getSize();
    const width = Number(origSize?.width ?? 0);
    const height = Number(origSize?.height ?? 0);
    const maxEdge = Math.max(width, height);
    let working = img;
    let outWidth = width;
    let outHeight = height;

    if (maxEdge > MAX_AGENT_IMAGE_EDGE && width > 0 && height > 0) {
      const scale = MAX_AGENT_IMAGE_EDGE / maxEdge;
      outWidth = Math.max(1, Math.round(width * scale));
      outHeight = Math.max(1, Math.round(height * scale));
      working = img.resize({ width: outWidth, height: outHeight, quality: "good" });
    }

    if (mime === "image/jpeg") {
      const jpg = working.toJPEG(84);
      if (maxEdge <= MAX_AGENT_IMAGE_EDGE && jpg.length >= buffer.length) {
        return {
          buffer,
          mime,
          ...(width > 0 && height > 0 ? { width, height } : {}),
        };
      }
      return {
        buffer: jpg,
        mime: "image/jpeg",
        ...(outWidth > 0 && outHeight > 0
          ? { width: outWidth, height: outHeight }
          : {}),
      };
    }

    const png = working.toPNG();
    if (png.length > MAX_PNG_BEFORE_JPEG_BYTES) {
      const jpg = working.toJPEG(84);
      if (
        jpg.length < png.length &&
        (maxEdge > MAX_AGENT_IMAGE_EDGE || jpg.length < buffer.length)
      ) {
        return {
          buffer: jpg,
          mime: "image/jpeg",
          ...(outWidth > 0 && outHeight > 0
            ? { width: outWidth, height: outHeight }
            : {}),
        };
      }
    }
    if (maxEdge <= MAX_AGENT_IMAGE_EDGE && png.length >= buffer.length) {
      return {
        buffer,
        mime,
        ...(width > 0 && height > 0 ? { width, height } : {}),
      };
    }
    return {
      buffer: png,
      mime: "image/png",
      ...(outWidth > 0 && outHeight > 0
        ? { width: outWidth, height: outHeight }
        : {}),
    };
  } catch {
    return { buffer, mime };
  }
}

function collectStudioAssetCandidateDirs({
  localFilePath = null,
  workspaceRoot = currentWorkspaceDir,
  localDir = path.resolve(resolveLocalWorkspaceDir(process.env)),
} = {}) {
  /** @type {string[]} */
  const candidateDirs = [];
  const seen = new Set();
  const addCandidate = (dir) => {
    if (!dir) return;
    const resolved = path.resolve(dir);
    if (seen.has(resolved)) return;
    seen.add(resolved);
    candidateDirs.push(resolved);
  };

  if (
    typeof localFilePath === "string" &&
    localFilePath.trim() &&
    workspaceRoot
  ) {
    const activePath = path.resolve(localFilePath.trim());
    if (isPathInsideDir(workspaceRoot, activePath)) {
      addCandidate(path.dirname(activePath));
    }
  }
  addCandidate(localDir);
  for (const dir of workspaceWatchers.keys()) {
    addCandidate(dir);
  }
  return candidateDirs;
}

function resolveAssetFromCandidateDirs(
  localFilePath,
  assetUrl,
  workspaceRootDir = "",
) {
  const candidateDirs = collectStudioAssetCandidateDirs({
    localFilePath,
    workspaceRoot: workspaceRootDir || currentWorkspaceDir,
  });
  for (const dir of candidateDirs) {
    const candidate = resolveStudioAssetPath(dir, assetUrl);
    if (candidate && existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function registerIpcHandlers() {
  ipcMain.handle("prefs:get", async () => {
    const prefs = await readStudioPreferences(
      defaultPreferencesPath(process.env),
    );
    if (prefs.theme !== currentThemePreference) {
      applyNativeTheme(prefs.theme);
    }
    const nextLocale = normalizeLocalePreference(prefs.locale);
    if (nextLocale !== currentLocalePreference) {
      applyLocalePreferenceMain(nextLocale);
      registerAppMenu();
    }
    return currentThemeSnapshot();
  });

  ipcMain.handle("prefs:setTheme", async (_event, rawTheme) => {
    const saved = await writeStudioPreferences(
      defaultPreferencesPath(process.env),
      { theme: normalizeThemePreference(rawTheme) },
    );
    applyNativeTheme(saved.theme);
    const snapshot = currentThemeSnapshot();
    broadcastThemeUpdated();
    return snapshot;
  });

  ipcMain.handle("prefs:setLocale", async (_event, rawLocale) => {
    const saved = await writeStudioPreferences(
      defaultPreferencesPath(process.env),
      { locale: normalizeLocalePreference(rawLocale) },
    );
    applyLocalePreferenceMain(saved.locale);
    registerAppMenu();
    void listAllStudioSites()
      .then((sites) => updateWindowTitle(sites))
      .catch(() => {});
    const snapshot = currentThemeSnapshot();
    broadcastThemeUpdated();
    return snapshot;
  });

  ipcMain.handle("config:get", async () => {
    const { view } = await loadConfigView();
    lastConfigSnapshot = JSON.stringify(view);
    return view;
  });

  ipcMain.handle("config:probeSite", async (_event, rawUrl) => {
    return probeSite(String(rawUrl ?? ""));
  });

  function siteFeaturesEqual(a, b) {
    return (
      (a ?? null) === (b ?? null) ||
      Boolean(
        a &&
        b &&
        SITE_FEATURE_KEYS.every(
          (key) => (a[key] ?? undefined) === (b[key] ?? undefined),
        ),
      )
    );
  }

  async function finalizeSiteLogin({
    baseUrl,
    configPath,
    credsPatch,
    hasAliasInput,
    normalizedAlias,
    verified,
  }) {
    await runWithConfigLock(async () => {
      const current = await readConfig(configPath);
      const upserted = upsertSiteConfig(
        current,
        baseUrl,
        {
          ...credsPatch,
          ...(verified.detectedFeatures
            ? { detectedFeatures: verified.detectedFeatures }
            : {}),
        },
        {
          alias: hasAliasInput ? (normalizedAlias ?? "") : undefined,
        },
      );
      let nextConfig = upserted.config;
      if (
        !verified.detectedFeatures &&
        nextConfig.sites[baseUrl]?.detectedFeatures
      ) {
        nextConfig = updateSiteFeatures(nextConfig, baseUrl, null, {
          mode: "detected",
        }).config;
      }
      runtimeDetectedFeatures.set(baseUrl, verified.detectedFeatures ?? null);
      loggedOutEnvUrls.delete(baseUrl);
      blogRemoteListCache.delete(baseUrl);
      if (typeof verified.postCount === "number") {
        lastKnownPostCountBySite.set(baseUrl, {
          count: verified.postCount,
          atMs: Date.now(),
        });
      }
      markSelfWrite(configPath);
      await writeConfig(configPath, nextConfig);
    });

    const { sites, view } = await loadConfigView();
    await syncAllWorkspaceWatchers(sites);
    updateWindowTitle(sites);
    notifyConfigChanged(view);
    return {
      ok: true,
      siteUrl: baseUrl,
      postCount: verified.postCount,
      config: view,
    };
  }

  ipcMain.handle("config:loginWithPassword", async (_event, input) => {
    const baseUrl = normalizeBaseUrl(String(input?.url ?? ""));
    const username = String(input?.username ?? "admin").trim() || "admin";
    const password = String(input?.password ?? "");
    const hasAliasInput = input?.alias !== undefined;
    const normalizedAlias = hasAliasInput
      ? normalizeSiteAlias(input.alias)
      : undefined;

    const configPath = defaultConfigPath(process.env);
    const precheckConfig = await readConfig(configPath);
    if (normalizedAlias) {
      assertUniqueAlias(precheckConfig.sites, normalizedAlias, baseUrl);
    }

    const client = createPostsClient({ baseUrl });
    const loginResult = await client.login(username, password);
    const verified = await verifyAdminConnection(client);

    return finalizeSiteLogin({
      baseUrl,
      configPath,
      credsPatch: loginResult.token
        ? {
            token: loginResult.token,
            username,
            updatedAt: new Date().toISOString(),
          }
        : {
            cookie: loginResult.cookie,
            username,
            updatedAt: new Date().toISOString(),
          },
      hasAliasInput,
      normalizedAlias,
      verified,
    });
  });

  ipcMain.handle("config:loginWithToken", async (_event, input) => {
    const baseUrl = normalizeBaseUrl(String(input?.url ?? ""));
    const token = String(input?.token ?? "").trim();
    if (!token) {
      throw new Error(mT("err.emptyToken"));
    }
    const hasAliasInput = input?.alias !== undefined;
    const normalizedAlias = hasAliasInput
      ? normalizeSiteAlias(input.alias)
      : undefined;

    const configPath = defaultConfigPath(process.env);
    const precheckConfig = await readConfig(configPath);
    if (normalizedAlias) {
      assertUniqueAlias(precheckConfig.sites, normalizedAlias, baseUrl);
    }

    const client = createPostsClient({ baseUrl, token });
    const verified = await verifyAdminConnection(client);

    return finalizeSiteLogin({
      baseUrl,
      configPath,
      credsPatch: {
        token,
        updatedAt: new Date().toISOString(),
      },
      hasAliasInput,
      normalizedAlias,
      verified,
    });
  });

  ipcMain.handle("config:loginWechatOpenApi", async (_event, input) => {
    const appId = String(input?.appId ?? "").trim();
    const appSecret = String(input?.appSecret ?? "").trim();
    if (!appId || !appSecret) {
      throw new Error(mT("err.emptyWechatCreds"));
    }
    const baseUrl = normalizeWechatSiteUrl(appId);
    const proxyUrl = String(input?.proxyUrl ?? "").trim();
    const defaultAuthor = String(input?.defaultAuthor ?? "").trim();
    const defaultTheme = input?.defaultTheme
      ? normalizeWechatThemeId(input.defaultTheme)
      : "classic";
    const hasAliasInput = input?.alias !== undefined;
    const normalizedAlias = hasAliasInput
      ? normalizeSiteAlias(input.alias)
      : undefined;

    const configPath = defaultConfigPath(process.env);
    const precheckConfig = await readConfig(configPath);
    if (normalizedAlias) {
      assertUniqueAlias(precheckConfig.sites, normalizedAlias, baseUrl);
    }

    const client = createWechatOpenApiClient({
      baseUrl,
      appId,
      appSecret,
      ...(proxyUrl ? { proxyUrl } : {}),
      fetchImpl: createTimeoutFetch(20000),
    });
    const verified = await client.verifyConnection();

    return finalizeSiteLogin({
      baseUrl,
      configPath,
      credsPatch: {
        provider: "wechat",
        updatedAt: new Date().toISOString(),
        wechat: {
          authMode: "openapi",
          appId,
          appSecret,
          ...(proxyUrl ? { proxyUrl } : {}),
          ...(defaultAuthor ? { defaultAuthor } : {}),
          defaultTheme,
          ...(verified.accountName
            ? { accountName: String(verified.accountName) }
            : {}),
        },
      },
      hasAliasInput,
      normalizedAlias,
      verified: {
        postCount: verified.postCount ?? 0,
        detectedFeatures: verified.detectedFeatures ?? WECHAT_SITE_FEATURES,
      },
    });
  });

  ipcMain.handle("config:loginWechatWeb", async (_event, input) => {
    const configPath = defaultConfigPath(process.env);
    const precheckConfig = await readConfig(configPath);
    const requestedSiteUrl =
      typeof input?.siteUrl === "string" && input.siteUrl.trim()
        ? normalizeWechatSiteUrl(input.siteUrl.trim())
        : null;
    const existingEntry = requestedSiteUrl
      ? precheckConfig.sites?.[requestedSiteUrl]
      : null;
    const existingPartition =
      typeof existingEntry?.wechat?.partition === "string"
        ? existingEntry.wechat.partition
        : null;

    const loginResult = await openWechatWebLoginWindow({
      parentWindow: mainWindow,
      existingPartition,
    });
    if (!loginResult.ok) {
      return { ok: false, cancelled: true };
    }

    const baseUrl = loginResult.siteUrl;
    const latestConfig = await readConfig(configPath);
    const alreadySaved = Object.hasOwn(latestConfig.sites, baseUrl);

    let hasAliasInput = input?.alias !== undefined;
    let normalizedAlias = hasAliasInput
      ? normalizeSiteAlias(input.alias)
      : undefined;

    if (!hasAliasInput && !alreadySaved && loginResult.accountName) {
      const candidateBase = normalizeSiteAlias(loginResult.accountName);
      if (candidateBase) {
        const usedAliases = new Set(
          Object.entries(latestConfig.sites)
            .filter(([u]) => u !== baseUrl)
            .map(([, c]) => String(c?.alias ?? "").toLowerCase())
            .filter(Boolean),
        );
        let picked = candidateBase;
        let suffix = 2;
        while (usedAliases.has(picked.toLowerCase())) {
          picked = normalizeSiteAlias(`${candidateBase}-${suffix}`) || picked;
          suffix += 1;
          if (suffix > 50) break;
        }
        hasAliasInput = true;
        normalizedAlias = picked;
      }
    }
    if (normalizedAlias) {
      assertUniqueAlias(latestConfig.sites, normalizedAlias, baseUrl);
    }

    const defaultAuthor = String(
      input?.defaultAuthor ?? existingEntry?.wechat?.defaultAuthor ?? "",
    ).trim();
    const defaultTheme = normalizeWechatThemeId(
      input?.defaultTheme ?? existingEntry?.wechat?.defaultTheme ?? "classic",
    );

    return finalizeSiteLogin({
      baseUrl,
      configPath,
      credsPatch: {
        provider: "wechat",
        updatedAt: new Date().toISOString(),
        wechat: {
          authMode: "web",
          webToken: loginResult.token,
          webCookie: loginResult.cookie,
          accountId: loginResult.accountId,
          accountName: loginResult.accountName,
          avatarUrl: loginResult.avatarUrl,
          partition: loginResult.partition,
          ...(defaultAuthor ? { defaultAuthor } : {}),
          defaultTheme,
          ...(typeof existingEntry?.wechat?.needOpenComment === "boolean"
            ? { needOpenComment: existingEntry.wechat.needOpenComment }
            : {}),
          ...(typeof existingEntry?.wechat?.onlyFansCanComment === "boolean"
            ? { onlyFansCanComment: existingEntry.wechat.onlyFansCanComment }
            : {}),
          ...(existingEntry?.wechat?.defaultCoverImage
            ? { defaultCoverImage: existingEntry.wechat.defaultCoverImage }
            : {}),
        },
      },
      hasAliasInput,
      normalizedAlias,
      verified: {
        postCount: 0,
        detectedFeatures: WECHAT_SITE_FEATURES,
      },
    });
  });

  ipcMain.handle("config:updateWechatSite", async (_event, input) => {
    const siteUrl = normalizeBaseUrl(String(input?.siteUrl ?? ""));
    if (!isWechatSiteUrl(siteUrl)) {
      throw new Error(mT("err.notWechatSite"));
    }
    const configPath = defaultConfigPath(process.env);
    await runWithConfigLock(async () => {
      const current = await readConfig(configPath);
      const existing = current.sites?.[siteUrl];
      if (!existing) {
        throw new Error(mT("err.wechatConfigMissing"));
      }
      const nextWechat = { ...(existing.wechat ?? {}) };
      if (input?.defaultAuthor !== undefined) {
        const val = String(input.defaultAuthor ?? "").trim();
        if (val) nextWechat.defaultAuthor = val;
        else delete nextWechat.defaultAuthor;
      }
      if (input?.defaultTheme !== undefined) {
        nextWechat.defaultTheme = normalizeWechatThemeId(input.defaultTheme);
      }
      if (input?.defaultCoverImage !== undefined) {
        const val = String(input.defaultCoverImage ?? "").trim();
        if (val) nextWechat.defaultCoverImage = val;
        else delete nextWechat.defaultCoverImage;
      }
      if (input?.defaultPreviewWxname !== undefined) {
        const val = String(input.defaultPreviewWxname ?? "").trim();
        if (val) nextWechat.defaultPreviewWxname = val;
        else delete nextWechat.defaultPreviewWxname;
      }
      if (input?.proxyUrl !== undefined) {
        const val = String(input.proxyUrl ?? "").trim();
        if (val) nextWechat.proxyUrl = val;
        else delete nextWechat.proxyUrl;
      }
      if (typeof input?.needOpenComment === "boolean") {
        nextWechat.needOpenComment = input.needOpenComment;
      }
      if (typeof input?.onlyFansCanComment === "boolean") {
        nextWechat.onlyFansCanComment = input.onlyFansCanComment;
      }
      if (typeof input?.autoSyncDraft === "boolean") {
        nextWechat.autoSyncDraft = input.autoSyncDraft;
      }
      const upserted = upsertSiteConfig(current, siteUrl, {
        ...existing,
        provider: "wechat",
        wechat: nextWechat,
        updatedAt: new Date().toISOString(),
      });
      markSelfWrite(configPath);
      await writeConfig(configPath, upserted.config);
    });
    const { sites, view } = await loadConfigView();
    updateWindowTitle(sites);
    notifyConfigChanged(view);
    return { ok: true, config: view };
  });

  ipcMain.handle("wechat:pickCoverImage", async (_event, input) => {
    const dialogOptions = {
      properties: /** @type {("openFile")[]} */ (["openFile"]),
      filters: [
        {
          name: "Images",
          extensions: ["png", "jpg", "jpeg", "webp", "gif"],
        },
      ],
    };
    const picked =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(mainWindow, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
    if (picked.canceled || picked.filePaths.length === 0) {
      return { ok: false, cancelled: true };
    }
    const filePath = picked.filePaths[0];
    const rawBuf = await readFile(filePath);
    const { buffer } = validateImageBytes(rawBuf);
    const scope = await resolveDocScope({
      localFilePath:
        typeof input?.localFilePath === "string" && input.localFilePath.trim()
          ? input.localFilePath
          : null,
    });
    const staged = await stageOfflineImage(
      scope.scopeDir,
      buffer,
      path.basename(filePath),
    );
    const normalizedRel = staged.url.replace(/^(?:\.\/)+/, "");
    const encodedPath = normalizedRel
      .split("/")
      .filter((s) => s.length > 0)
      .map((s) => encodeURIComponent(s))
      .join("/");
    return {
      ok: true,
      coverImage: staged.url,
      previewUrl: `studio-asset://local/${encodedPath}`,
    };
  });

  ipcMain.handle("wechat:getPostMeta", async (_event, input) => {
    const safeLocalPath = input?.localFilePath
      ? await assertPathInWorkspaceRoot(input.localFilePath).catch(() => null)
      : null;
    const linksPath = defaultPostLinksPath(process.env);
    const store = await runWithPostLinksLock(() => readPostLinks(linksPath));
    const rec =
      findPostLinkByDocId(store, input?.docId) ??
      (safeLocalPath ? findPostLinkByLocalPath(store, safeLocalPath) : null);
    return {
      ok: true,
      wechatMeta: rec?.wechatMeta ?? null,
    };
  });

  ipcMain.handle("wechat:savePostMeta", async (_event, input) => {
    const safeLocalPath = input?.localFilePath
      ? await assertPathInWorkspaceRoot(input.localFilePath).catch(() => null)
      : null;
    const docId =
      typeof input?.docId === "string" && input.docId.trim()
        ? input.docId.trim()
        : null;
    const normalized = normalizePostWechatMeta(input?.wechatMeta);
    if (!docId && !safeLocalPath) {
      return {
        ok: true,
        docId: null,
        wechatMeta: normalized ?? null,
      };
    }
    const linksPath = defaultPostLinksPath(process.env);
    return mutatePostLinks((linksStore, markDirty) => {
      let rec =
        findPostLinkByDocId(linksStore, docId) ??
        (safeLocalPath ? findPostLinkByLocalPath(linksStore, safeLocalPath) : null);
      if (!rec && normalized) {
        rec = findOrCreatePostLinkRecord(linksStore, {
          docId,
          localFilePath: safeLocalPath,
        });
      }
      if (!rec) {
        return { ok: true, docId: null, wechatMeta: null };
      }
      setPostLinkWechatMeta(linksStore, {
        docId: rec.docId,
        localFilePath: rec.localFilePath || safeLocalPath,
        wechatMeta: normalized ?? null,
      });
      markDirty();
      return {
        ok: true,
        docId: rec.docId,
        wechatMeta: rec.wechatMeta ?? null,
      };
    }, linksPath);
  });

  ipcMain.handle("wechat:getQuota", async (_event, rawSiteUrl) => {
    const siteUrl = normalizeBaseUrlSafe(rawSiteUrl);
    if (!siteUrl || !isWechatSiteUrl(siteUrl)) {
      return {
        ok: false,
        error: mT("err.notWechatSite"),
        items: [],
      };
    }
    const { conn, client } = await getSiteClientContext(siteUrl);
    if (!isAuthConnection(conn)) {
      return {
        ok: false,
        authInvalid: true,
        error: mT("err.notAuthenticated"),
        items: [],
      };
    }
    if (
      conn.wechat?.authMode !== "openapi" ||
      typeof client.getWechatQuotas !== "function"
    ) {
      return {
        ok: false,
        unsupported: true,
        error: mT("err.wechatWebQuotaUnsupported"),
        items: [],
      };
    }
    try {
      return await client.getWechatQuotas();
    } catch (error) {
      if (isAuthFailure(error)) {
        await invalidateExpiredAuthForSite(siteUrl);
        return {
          ok: false,
          authInvalid: true,
          error: mT("err.authExpired"),
          items: [],
        };
      }
      return {
        ok: false,
        error: formatSiteConnectionError(error),
        items: [],
      };
    }
  });

  /**
   * Helper: look up a saved WeChat site and verify OpenAPI capabilities.
   * @param {unknown} rawSiteUrl
   * @param {{ requireOpenApi?: boolean }} [opts]
   */
  async function resolveWechatSiteForIpc(rawSiteUrl, { requireOpenApi = false } = {}) {
    const siteUrl = normalizeBaseUrlSafe(rawSiteUrl);
    if (!siteUrl || !isWechatSiteUrl(siteUrl)) {
      return { ok: false, error: mT("err.notWechatSite") };
    }
    const ctx = await getSiteClientContext(siteUrl);
    if (!isAuthConnection(ctx.conn)) {
      return { ok: false, authInvalid: true, error: mT("err.notAuthenticated") };
    }
    if (requireOpenApi && ctx.conn.wechat?.authMode !== "openapi") {
      return { ok: false, unsupported: true, error: mT("err.wechatWebOpenApiOnly") };
    }
    return { ok: true, siteUrl, ...ctx };
  }

  function formatWechatIpcError(siteUrl, error) {
    if (isAuthFailure(error)) {
      void invalidateExpiredAuthForSite(siteUrl);
      return { ok: false, authInvalid: true, error: mT("err.authExpired") };
    }
    return {
      ok: false,
      offline: isNetworkFailure(error),
      permissionDenied: Boolean(error?.details?.permissionDenied),
      error: formatSiteConnectionError(error),
    };
  }

  ipcMain.handle("wechat:listBundles", async (_event, rawSiteUrl) => {
    const siteUrl = rawSiteUrl ? normalizeBaseUrlSafe(rawSiteUrl) : null;
    const bundlesPath = defaultWechatBundlesPath(process.env);
    const store = await runWithWechatBundlesLock(() => readWechatBundles(bundlesPath));
    const localBundles = listWechatBundles(store, siteUrl);

    // Discover remote multi-article drafts not yet tracked in wechat-bundles.json
    /** @type {any[]} */
    const discovered = [];
    if (siteUrl && isWechatSiteUrl(siteUrl)) {
      const cached = wechatRemoteListCache.get(siteUrl);
      const remotePosts = cached?.remotePosts ?? [];
      const groups = new Map();
      for (const rp of remotePosts) {
        const meta = rp?.wechatMeta;
        if (meta?.remoteKind !== "draft" || !meta?.remoteMediaId) continue;
        if ((meta.articleCount ?? 1) <= 1) continue;
        const mId = String(meta.remoteMediaId);
        if (findWechatBundleByMediaId(store, siteUrl, mId)) continue;
        if (!groups.has(mId)) groups.set(mId, []);
        groups.get(mId).push(rp);
      }
      for (const [mId, list] of groups.entries()) {
        list.sort(
          (a, b) =>
            (a?.wechatMeta?.articleIndex ?? 0) -
            (b?.wechatMeta?.articleIndex ?? 0),
        );
        discovered.push({
          bundleId: `remote:${mId}`,
          siteUrl,
          status: "draft",
          remoteMediaId: mId,
          items: list.map((rp, idx) => ({
            slotIndex: rp?.wechatMeta?.articleIndex ?? idx,
            docId: null,
            remoteTitle: String(rp.title ?? ""),
            thumbMediaId: String(rp?.wechatMeta?.thumbMediaId ?? ""),
            thumbUrl: String(rp?.wechatMeta?.coverImage ?? ""),
            ...(rp?.wechatMeta?.coverCrop235_1
              ? { coverCrop235_1: rp.wechatMeta.coverCrop235_1 }
              : {}),
            ...(rp?.wechatMeta?.coverCrop1_1
              ? { coverCrop1_1: rp.wechatMeta.coverCrop1_1 }
              : {}),
          })),
          createdAt: list[0]?.createdAt ?? new Date().toISOString(),
          updatedAt: list[0]?.updatedAt ?? new Date().toISOString(),
          remoteDiscovered: true,
        });
      }
    }
    return {
      ok: true,
      bundles: [...localBundles, ...discovered],
    };
  });

  ipcMain.handle("wechat:saveBundle", async (_event, input) => {
    const siteUrl = normalizeBaseUrlSafe(input?.siteUrl);
    if (!siteUrl || !isWechatSiteUrl(siteUrl)) {
      return { ok: false, error: mT("err.notWechatSite") };
    }
    const bundlesPath = defaultWechatBundlesPath(process.env);
    const saved = await mutateWechatBundles((store, markDirty) => {
      const rec = upsertWechatBundle(store, {
        ...(input?.bundleId && !String(input.bundleId).startsWith("remote:")
          ? { bundleId: String(input.bundleId) }
          : {}),
        siteUrl,
        ...(typeof input?.label === "string" ? { label: input.label } : {}),
        ...(typeof input?.status === "string" ? { status: input.status } : {}),
        ...(typeof input?.remoteMediaId === "string"
          ? { remoteMediaId: input.remoteMediaId }
          : {}),
        items: Array.isArray(input?.items) ? input.items : [],
        updatedAt: new Date().toISOString(),
      });
      markDirty();
      return rec;
    }, bundlesPath);
    return { ok: true, bundle: saved };
  });

  ipcMain.handle("wechat:deleteLocalBundle", async (_event, input) => {
    const bundleId = String(input?.bundleId ?? "").trim();
    if (!bundleId) {
      return { ok: false, error: "bundleId is required" };
    }
    const bundlesPath = defaultWechatBundlesPath(process.env);
    const store = await runWithWechatBundlesLock(() => readWechatBundles(bundlesPath));
    const existing = findWechatBundleById(store, bundleId);
    if (input?.deleteRemoteDraft && existing?.remoteMediaId && existing.status === "draft") {
      const resolved = await resolveWechatSiteForIpc(existing.siteUrl);
      if (resolved.ok) {
        try {
          await resolved.client.archivePost(existing.remoteMediaId);
          invalidateWechatListCache(existing.siteUrl);
        } catch (err) {
          return formatWechatIpcError(existing.siteUrl, err);
        }
      }
    }
    await mutateWechatBundles((latest, markDirty) => {
      if (deleteWechatBundle(latest, bundleId)) {
        markDirty();
      }
    }, bundlesPath);
    return { ok: true, bundleId };
  });

  ipcMain.handle("wechat:pushBundle", async (_event, input) => {
    const resolved = await resolveWechatSiteForIpc(input?.siteUrl);
    if (!resolved.ok) return resolved;
    const { siteUrl, conn, client } = resolved;
    const { sites } = await loadConfigView();
    const siteMeta = sites.find((s) => s.url === siteUrl) ?? {
      url: siteUrl,
      alias: null,
    };
    const workspaceRoot = resolveWorkspaceDir(process.env);
    const linksPath = defaultPostLinksPath(process.env);
    const bundlesPath = defaultWechatBundlesPath(process.env);
    const linksStore = await runWithPostLinksLock(() => readPostLinks(linksPath));
    const bundlesStore = await runWithWechatBundlesLock(() =>
      readWechatBundles(bundlesPath),
    );
    const incomingBundleId =
      typeof input?.bundleId === "string" &&
      input.bundleId.trim() &&
      !input.bundleId.startsWith("remote:")
        ? input.bundleId.trim()
        : null;
    const existingBundle =
      (incomingBundleId ? findWechatBundleById(bundlesStore, incomingBundleId) : null) ??
      (input?.remoteMediaId
        ? findWechatBundleByMediaId(bundlesStore, siteUrl, String(input.remoteMediaId))
        : null) ??
      (input?.bundleId || input?.remoteMediaId
        ? {
            bundleId: incomingBundleId || undefined,
            siteUrl,
            label: input?.label,
            status: "draft",
            remoteMediaId: input?.remoteMediaId ? String(input.remoteMediaId) : undefined,
            items: Array.isArray(input?.previousItems) ? input.previousItems : [],
          }
        : null);

    const rawSlots = Array.isArray(input?.items) ? input.items : [];
    const preparedItems = await Promise.all(
      rawSlots.map(async (slot) => {
        const safeLocalPath = slot?.localFilePath
          ? await assertPathInWorkspaceRoot(String(slot.localFilePath)).catch(
              () => null,
            )
          : null;
        const linkRec =
          findPostLinkByDocId(linksStore, slot?.docId) ??
          (safeLocalPath ? findPostLinkByLocalPath(linksStore, safeLocalPath) : null);
        const effectiveBaseDir = safeLocalPath
          ? path.dirname(safeLocalPath)
          : resolveLocalWorkspaceDir(process.env);
        const existingBinding = linkRec?.bindings?.[siteUrl] ?? null;
        const originSiteUrl = pickOriginBlogSiteUrl(
          ...Object.keys(linkRec?.bindings ?? {}),
          ...(linkRec?.targetSites ?? []),
        );
        let resolvedBlogPublicUrl = null;
        if (originSiteUrl && linkRec?.bindings?.[originSiteUrl]?.publicPath) {
          const bp = String(linkRec.bindings[originSiteUrl].publicPath);
          resolvedBlogPublicUrl = /^https?:\/\//i.test(bp)
            ? bp
            : `${originSiteUrl.replace(/\/+$/, "")}${bp.startsWith("/") ? "" : "/"}${bp}`;
        }
        return {
          docId: linkRec?.docId ?? (slot?.docId ? String(slot.docId) : null),
          localFilePath: safeLocalPath ?? linkRec?.localFilePath ?? null,
          title: String(slot?.title ?? ""),
          summary: String(slot?.summary ?? ""),
          rawBody: String(slot?.body ?? ""),
          preRenderedHtml: String(slot?.html ?? ""),
          preRenderedPlainText: String(slot?.plainText ?? ""),
          bibliography: String(slot?.bibliography ?? ""),
          citationStyle: normalizeCitationStyle(slot?.citationStyle),
          wechatMeta: slot?.wechatMeta ?? linkRec?.wechatMeta ?? null,
          baseDir: effectiveBaseDir,
          originSiteUrl,
          linkRecord: linkRec,
          existingBinding,
          resolvedBlogPublicUrl,
        };
      }),
    );

    const persistBundleAndBindings = async (bundleRec, slotResults) => {
      await mutateWechatBundles((store, markDirty) => {
        upsertWechatBundle(store, {
          ...bundleRec,
          ...(typeof input?.label === "string" && input.label.trim()
            ? { label: input.label.trim() }
            : {}),
        });
        markDirty();
      }, bundlesPath);

      await mutatePostLinks((store, markDirty) => {
        for (const sr of slotResults) {
          if (!sr.docId && !sr.localFilePath) continue;
          const rec = findOrCreatePostLinkRecord(store, {
            docId: sr.docId,
            localFilePath: sr.localFilePath,
          });
          upsertPostLinkBinding(store, {
            docId: rec.docId,
            localFilePath: sr.localFilePath,
            siteUrl,
            binding: sr.bindingEntry,
            addToTargets: true,
          });
          for (const asset of sr.uploadedAssets ?? []) {
            recordPostLinkUploadedAsset(store, {
              docId: rec.docId,
              siteUrl,
              rawKey: asset.rawKey,
              remoteUrl: asset.remoteUrl,
            });
          }
          markDirty();
        }
      }, linksPath);
    };

    try {
      const pushed = await pushBundleToWechatSite({
        client,
        conn,
        siteMeta,
        bundle: existingBundle,
        items: preparedItems,
        publishMode: input?.publishMode ?? "draft",
        massTarget: input?.massTarget ?? { isToAll: true },
        sendIgnoreReprint: Boolean(input?.sendIgnoreReprint),
        clientMsgId: String(input?.clientMsgId ?? ""),
        resolveLocalAssetPath: (assetUrl, slotLocalPath) =>
          resolveAssetFromCandidateDirs(
            slotLocalPath || null,
            assetUrl,
            workspaceRoot,
          ),
        fetchImpl: wechatTimeoutFetch,
      });
      await persistBundleAndBindings(pushed.bundleRecord, pushed.slotResults);
      invalidateWechatListCache(siteUrl);
      return {
        ok: true,
        bundle: pushed.bundleRecord,
        wechatPublish: pushed.wechatPublish,
        totalUploadedImages: pushed.totalUploadedImages,
        slotBindings: pushed.slotResults.map((s) => ({
          slotIndex: s.slotIndex,
          docId: s.docId,
          binding: s.binding,
        })),
      };
    } catch (error) {
      if (error?.savedBundle?.bundleRecord) {
        await persistBundleAndBindings(
          error.savedBundle.bundleRecord,
          error.savedBundle.slotResults ?? [],
        );
        invalidateWechatListCache(siteUrl);
      }
      const formatted = formatWechatIpcError(siteUrl, error);
      return {
        ...formatted,
        ...(error?.savedBundle?.bundleRecord
          ? { savedBundle: error.savedBundle.bundleRecord }
          : {}),
      };
    }
  });

  ipcMain.handle("wechat:previewDraft", async (_event, input) => {
    const resolved = await resolveWechatSiteForIpc(input?.siteUrl, {
      requireOpenApi: true,
    });
    if (!resolved.ok) return resolved;
    const { siteUrl, client } = resolved;
    const mediaId = String(input?.mediaId ?? "").trim();
    const wxname = String(input?.wxname ?? "").trim();
    const openid = String(input?.openid ?? "").trim();
    try {
      const res = await client.previewDraft(mediaId, { wxname, openid });
      if (input?.saveDefaultWxname && wxname) {
        const configPath = defaultConfigPath(process.env);
        await runWithConfigLock(async () => {
          const current = await readConfig(configPath);
          const existing = current.sites?.[siteUrl];
          if (!existing) return;
          const upserted = upsertSiteConfig(current, siteUrl, {
            ...existing,
            provider: "wechat",
            wechat: { ...(existing.wechat ?? {}), defaultPreviewWxname: wxname },
            updatedAt: new Date().toISOString(),
          });
          markSelfWrite(configPath);
          await writeConfig(configPath, upserted.config);
        });
        const { view } = await loadConfigView();
        notifyConfigChanged(view);
      }
      return res;
    } catch (error) {
      return formatWechatIpcError(siteUrl, error);
    }
  });

  ipcMain.handle("wechat:listTags", async (_event, rawSiteUrl) => {
    const resolved = await resolveWechatSiteForIpc(rawSiteUrl, {
      requireOpenApi: true,
    });
    if (!resolved.ok) return { ...resolved, tags: [] };
    try {
      return await resolved.client.listUserTags();
    } catch (error) {
      return { ...formatWechatIpcError(resolved.siteUrl, error), tags: [] };
    }
  });

  ipcMain.handle("wechat:getMassStatus", async (_event, input) => {
    const resolved = await resolveWechatSiteForIpc(input?.siteUrl, {
      requireOpenApi: true,
    });
    if (!resolved.ok) return resolved;
    const msgId = String(input?.msgId ?? "").trim();
    try {
      const status = await resolved.client.getMassSendStatus(msgId);
      const bundleId = String(input?.bundleId ?? "").trim();
      let updatedBundle = null;
      const rawStatus = String(status.msgStatus ?? "").toUpperCase();
      if (bundleId || msgId) {
        const bundlesPath = defaultWechatBundlesPath(process.env);
        updatedBundle = await mutateWechatBundles((store, markDirty) => {
          const rec =
            (bundleId ? findWechatBundleById(store, bundleId) : null) ??
            findWechatBundleByMsgId(store, resolved.siteUrl, msgId);
          if (!rec) return null;
          if (rawStatus === "SEND_SUCCESS") {
            rec.status = "mass-sent";
          } else if (rawStatus === "SEND_FAIL") {
            rec.status = "mass-failed";
          } else if (rawStatus === "DELETE") {
            rec.status = "deleted";
          } else if (rawStatus === "SENDING") {
            rec.status = "mass-sending";
          }
          rec.updatedAt = new Date().toISOString();
          markDirty();
          return rec;
        }, bundlesPath);
      }
      if (rawStatus === "SEND_FAIL" || rawStatus === "DELETE") {
        const linksPath = defaultPostLinksPath(process.env);
        await mutatePostLinks((linksStore, markDirty) => {
          const synced = syncPostLinksForWechatBundleTermination(
            linksStore,
            resolved.siteUrl,
            {
              mode: "mass",
              msgId,
              bundleId: updatedBundle?.bundleId || bundleId,
              articleIndex: null,
            },
          );
          if (synced.changed) markDirty();
        }, linksPath);
        invalidateWechatListCache(resolved.siteUrl);
      }
      return { ...status, ...(updatedBundle ? { bundle: updatedBundle } : {}) };
    } catch (error) {
      return formatWechatIpcError(resolved.siteUrl, error);
    }
  });

  ipcMain.handle("wechat:deleteRemotePublished", async (_event, input) => {
    const resolved = await resolveWechatSiteForIpc(input?.siteUrl, {
      requireOpenApi: true,
    });
    if (!resolved.ok) return resolved;
    const mode = input?.mode === "mass" ? "mass" : "freepublish";
    const articleIndex =
      input?.articleIndex === null || input?.articleIndex === undefined
        ? null
        : Number(input.articleIndex);
    try {
      const cleanMsgId = String(input?.msgId ?? "").trim();
      const rawArticleId = String(input?.articleId ?? "").trim();
      const baseArticleId = rawArticleId
        ? parseWechatCompositePostId(rawArticleId).baseId
        : "";
      const res =
        mode === "mass"
          ? await resolved.client.deleteMassSend(cleanMsgId, {
              articleIndex,
            })
          : await resolved.client.deletePublishedArticle(rawArticleId, {
              articleIndex,
            });
      const bundleId = String(input?.bundleId ?? "").trim();
      const bundlesPath = defaultWechatBundlesPath(process.env);
      const updatedBundle = await mutateWechatBundles((store, markDirty) => {
        const rec =
          (bundleId ? findWechatBundleById(store, bundleId) : null) ??
          (mode === "mass"
            ? findWechatBundleByMsgId(store, resolved.siteUrl, cleanMsgId)
            : findWechatBundleByArticleId(
                store,
                resolved.siteUrl,
                baseArticleId,
              ));
        if (!rec) return null;
        if (articleIndex === null) {
          rec.status = "deleted";
          rec.items = rec.items.map((it) => ({ ...it, isDeleted: true }));
        } else {
          rec.items = rec.items.map((it) =>
            it.slotIndex === articleIndex ? { ...it, isDeleted: true } : it,
          );
          if (rec.items.every((it) => it.isDeleted)) {
            rec.status = "deleted";
          }
        }
        rec.updatedAt = new Date().toISOString();
        markDirty();
        return rec;
      }, bundlesPath);
      const targetDocIds = new Set();
      if (updatedBundle?.items) {
        for (const it of updatedBundle.items) {
          if (!it?.docId) continue;
          if (articleIndex === null || it.slotIndex === articleIndex) {
            targetDocIds.add(it.docId);
          }
        }
      }
      const linksPath = defaultPostLinksPath(process.env);
      const termResult = await mutatePostLinks((linksStore, markDirty) => {
        const synced = syncPostLinksForWechatBundleTermination(
          linksStore,
          resolved.siteUrl,
          {
            mode,
            msgId: cleanMsgId,
            articleId: baseArticleId,
            bundleId: updatedBundle?.bundleId || bundleId,
            articleIndex,
            targetDocIds: targetDocIds.size > 0 ? targetDocIds : null,
          },
        );
        if (synced.changed) markDirty();
        return synced;
      }, linksPath);
      for (const pid of termResult?.removedPostIds ?? []) {
        if (String(pid).startsWith("pub:")) {
          recordArchivedPostKey(resolved.siteUrl, pid);
        }
      }
      if (mode === "freepublish" && baseArticleId) {
        const count = updatedBundle?.items?.length ?? 0;
        if (articleIndex === null) {
          recordArchivedPostKey(resolved.siteUrl, `pub:${baseArticleId}`);
          if (count > 1) {
            for (let i = 0; i < count; i += 1) {
              recordArchivedPostKey(
                resolved.siteUrl,
                formatWechatPublishedPostId(baseArticleId, i, count),
              );
            }
          }
        } else {
          const idToArchive =
            count > 1
              ? formatWechatPublishedPostId(baseArticleId, articleIndex, count)
              : count === 1
                ? `pub:${baseArticleId}`
                : `pub:${baseArticleId}#${articleIndex}`;
          recordArchivedPostKey(resolved.siteUrl, idToArchive);
        }
      }
      invalidateWechatListCache(resolved.siteUrl);
      return { ...res, ...(updatedBundle ? { bundle: updatedBundle } : {}) };
    } catch (error) {
      return formatWechatIpcError(resolved.siteUrl, error);
    }
  });

  ipcMain.handle("wechat:listImageMaterials", async (_event, input) => {
    const resolved = await resolveWechatSiteForIpc(input?.siteUrl, {
      requireOpenApi: true,
    });
    if (!resolved.ok) return { ...resolved, items: [], totalCount: 0, itemCount: 0 };
    try {
      return await resolved.client.listImageMaterials({
        offset: Number(input?.offset ?? 0),
        count: Number(input?.count ?? 20),
      });
    } catch (error) {
      return {
        ...formatWechatIpcError(resolved.siteUrl, error),
        items: [],
        totalCount: 0,
        itemCount: 0,
      };
    }
  });

  ipcMain.handle("wechat:getStats", async (_event, input) => {
    const resolved = await resolveWechatSiteForIpc(input?.siteUrl, {
      requireOpenApi: true,
    });
    if (!resolved.ok) return { ...resolved, list: [] };
    try {
      return await resolved.client.getArticleStats({
        beginDate: String(input?.beginDate ?? ""),
        endDate: String(input?.endDate ?? input?.beginDate ?? ""),
        kind: input?.kind ?? "total",
      });
    } catch (error) {
      return { ...formatWechatIpcError(resolved.siteUrl, error), list: [] };
    }
  });

  ipcMain.handle("wechat:linkRemoteArticle", async (_event, input) => {
    const siteUrl = normalizeBaseUrlSafe(input?.siteUrl);
    if (!siteUrl || !isWechatSiteUrl(siteUrl)) {
      return { ok: false, error: mT("err.notWechatSite") };
    }
    const remotePostId = String(input?.remotePostId ?? "").trim();
    const docId = String(input?.docId ?? "").trim();
    if (!remotePostId || !docId) {
      return { ok: false, error: "remotePostId and docId are required" };
    }
    const cached = wechatRemoteListCache.get(siteUrl);
    const matched = cached?.remotePosts?.find(
      (p) => String(p?.id ?? "") === remotePostId,
    );
    const isPub = isPublishedWechatPostId(remotePostId);
    const meta = matched?.wechatMeta ?? {};
    const linksPath = defaultPostLinksPath(process.env);
    return mutatePostLinks((store, markDirty) => {
      const rec = findPostLinkByDocId(store, docId);
      if (!rec) {
        return { ok: false, error: "Local document record not found" };
      }
      upsertPostLinkBinding(store, {
        docId: rec.docId,
        siteUrl,
        binding: {
          postId: remotePostId,
          slug: String(matched?.slug ?? ""),
          status: isPub ? "published" : "draft",
          publishedAt: isPub ? matched?.publishedAt ?? new Date().toISOString() : null,
          publicPath: String(matched?.publicPath ?? ""),
          updatedAt: matched?.updatedAt ?? new Date().toISOString(),
          lastSyncedAt: new Date().toISOString(),
          remoteKind: isPub ? "published" : "draft",
          ...(isPub && matched?.publicPath ? { remoteUrl: String(matched.publicPath) } : {}),
          ...(typeof meta.articleIndex === "number"
            ? { articleIndex: meta.articleIndex }
            : {}),
          ...(typeof meta.articleCount === "number"
            ? { articleCount: meta.articleCount }
            : {}),
        },
        addToTargets: true,
      });
      markDirty();
      return { ok: true, docId: rec.docId, siteUrl, postId: remotePostId };
    }, linksPath);
  });

  ipcMain.handle("config:logout", async (_event, rawUrl) => {
    const configPath = defaultConfigPath(process.env);
    const current = await readConfig(configPath);
    let targetUrl = "";
    if (rawUrl) {
      targetUrl = normalizeBaseUrl(String(rawUrl));
    } else if (Object.keys(current.sites).length === 1) {
      targetUrl = Object.keys(current.sites)[0];
    } else if (Object.keys(current.sites).length === 0) {
      try {
        targetUrl = (await resolveStudioConnection()).baseUrl;
      } catch {
        targetUrl = "";
      }
    }
    if (targetUrl) {
      const wechatPartition =
        isWechatSiteUrl(targetUrl) && current.sites?.[targetUrl]?.wechat?.partition
          ? String(current.sites[targetUrl].wechat.partition)
          : "";
      if (!isWechatSiteUrl(targetUrl)) {
        const { client, conn } = await getConnectionAndClient(targetUrl);
        if (conn.cookie) await client.logout().catch(() => {});
      }
      await runWithConfigLock(async () => {
        const fresh = await readConfig(configPath);
        const nextConfig = Object.hasOwn(fresh.sites, targetUrl)
          ? removeSiteConfig(fresh, targetUrl).config
          : { sites: { ...fresh.sites } };
        loggedOutEnvUrls.add(targetUrl);
        runtimeDetectedFeatures.delete(targetUrl);
        uploadedAssetUrlCacheBySite.delete(targetUrl);
        blogRemoteListCache.delete(targetUrl);
        lastKnownPostCountBySite.delete(targetUrl);
        markSelfWrite(configPath);
        await writeConfig(configPath, nextConfig);
      });
      if (wechatPartition) {
        await clearWechatWebSession(wechatPartition).catch(() => {});
      }
    }
    const { sites, view } = await loadConfigView();
    await syncAllWorkspaceWatchers(sites);
    updateWindowTitle(sites);
    notifyConfigChanged(view);
    return view;
  });

  ipcMain.handle("config:renameSite", async (_event, input) => {
    const targetUrl = normalizeBaseUrl(String(input?.url ?? ""));
    const rawAlias = input?.alias == null ? "" : String(input.alias);
    const configPath = defaultConfigPath(process.env);
    await runWithConfigLock(async () => {
      const current = await readConfig(configPath);
      const renamed = renameSiteAlias(current, targetUrl, rawAlias);
      markSelfWrite(configPath);
      await writeConfig(configPath, renamed.config);
    });
    const { sites, view } = await loadConfigView();
    updateWindowTitle(sites);
    notifyConfigChanged(view);
    return view;
  });

  ipcMain.handle("config:testConnection", async (_event, rawUrl) => {
    let targetUrl = "";
    if (typeof rawUrl === "string" && rawUrl.trim()) {
      try {
        targetUrl = normalizeBaseUrl(rawUrl);
      } catch {
        targetUrl = rawUrl.trim();
      }
    } else {
      const current = await readConfig(defaultConfigPath(process.env));
      if (Object.keys(current.sites).length > 1) {
        return {
          ok: false,
          baseUrl: "",
          authType: "none",
          postCount: null,
          features: resolveEffectiveSiteFeatures(null, null),
          authRequired: true,
          error: mT("err.missingTestSite"),
        };
      }
    }
    const dedupKey = targetUrl || "__single__";
    const existingCheck = inFlightTestConnectionBySite.get(dedupKey);
    if (existingCheck) {
      return existingCheck;
    }
    const checkPromise = (async () => {
      try {
        return await runAuthedForSite(
          rawUrl ? String(rawUrl) : undefined,
          async ({ conn, client }) => {
            const cachedEntry = lastKnownPostCountBySite.get(conn.baseUrl);
            const freshCachedCount =
              cachedEntry &&
              Date.now() - cachedEntry.atMs < POST_COUNT_CACHE_TTL_MS
                ? cachedEntry.count
                : null;
            const verified = await verifyAdminConnection(client, {
              includePostCount: freshCachedCount === null,
            });
            const resolvedPostCount =
              typeof verified.postCount === "number"
                ? verified.postCount
                : freshCachedCount;
            if (typeof verified.postCount === "number") {
              lastKnownPostCountBySite.set(conn.baseUrl, {
                count: verified.postCount,
                atMs: Date.now(),
              });
            }
            const prevDetected = resolveStudioDetectedFeatures(conn);
            const nextDetected = verified.detectedFeatures ?? null;
            runtimeDetectedFeatures.set(conn.baseUrl, nextDetected);
            if (!siteFeaturesEqual(prevDetected, nextDetected)) {
              if (Object.hasOwn(conn.stored.sites, conn.baseUrl)) {
                const configPath = defaultConfigPath(process.env);
                await runWithConfigLock(async () => {
                  const fresh = await readConfig(configPath);
                  if (Object.hasOwn(fresh.sites, conn.baseUrl)) {
                    const updated = updateSiteFeatures(
                      fresh,
                      conn.baseUrl,
                      nextDetected,
                      { mode: "detected" },
                    );
                    markSelfWrite(configPath);
                    await writeConfig(configPath, updated.config);
                  }
                });
              }
              const { sites, view } = await loadConfigView();
              await syncAllWorkspaceWatchers(sites);
              notifyConfigChanged(view);
            }
            return {
              ok: true,
              baseUrl: conn.baseUrl,
              authType: client.authType(),
              postCount: resolvedPostCount,
              features: verified.features,
            };
          },
        );
      } catch (error) {
        const authRequired =
          isAuthFailure(error) ||
          (error instanceof Error && error.message.includes("AUTH_REQUIRED"));
        return {
          ok: false,
          baseUrl: targetUrl,
          authType: "none",
          postCount: null,
          features: resolveEffectiveSiteFeatures(null, null),
          ...(authRequired ? { authRequired: true } : { offline: true }),
          error: authRequired
            ? mT("err.authExpired")
            : formatSiteConnectionError(error),
        };
      } finally {
        if (inFlightTestConnectionBySite.get(dedupKey) === checkPromise) {
          inFlightTestConnectionBySite.delete(dedupKey);
        }
      }
    })();
    inFlightTestConnectionBySite.set(dedupKey, checkPromise);
    return checkPromise;
  });

  ipcMain.handle("install:status", async () => {
    await startupInstallSyncPromise.catch(() => {});
    return getInstallStatus({ assetsRoot: ASSETS_ROOT, env: process.env });
  });

  ipcMain.handle("install:cli", async (_event, options = {}) => {
    return installCliBinary({
      assetsRoot: ASSETS_ROOT,
      env: process.env,
      force: Boolean(options?.force),
    });
  });

  ipcMain.handle("install:skill", async () => {
    return installSkill({ assetsRoot: ASSETS_ROOT });
  });

  ipcMain.handle("bridge:status", async () => ({
    running: Boolean(studioBridge),
    bridgeFilePath:
      studioBridge?.bridgeFilePath ?? defaultBridgeFilePath(process.env),
    activeDraft,
  }));

  ipcMain.handle("bridge:setActiveDraft", async (_event, draft) => {
    activeDraft = draft ?? null;
    return { ok: true };
  });

  ipcMain.handle("shell:openExternal", async (_event, rawUrl) => {
    const parsed = new URL(String(rawUrl));
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Only http(s) URLs can be opened externally");
    }
    await shell.openExternal(parsed.toString());
    return { ok: true };
  });

  ipcMain.handle("update:getState", async () =>
    getUpdateController().getState(),
  );
  ipcMain.handle("update:check", async () =>
    getUpdateController().check({ background: false }),
  );
  ipcMain.handle("update:download", async () =>
    getUpdateController().download({ background: false }),
  );
  ipcMain.handle("update:install", async () =>
    getUpdateController().installAndRestart(),
  );
  ipcMain.handle("update:cancel", async () =>
    getUpdateController().cancelDownload(),
  );
  ipcMain.handle("update:reveal", async () =>
    getUpdateController().revealDownloaded(),
  );

  ipcMain.handle("clipboard:writeRich", async (_event, payload) => {
    if (
      !payload ||
      typeof payload.html !== "string" ||
      typeof payload.text !== "string"
    ) {
      return { ok: false };
    }
    const normalizeLines = (s) => s.replace(/\r\n?/g, "\n");
    try {
      if (typeof payload.expectedPlainText === "string") {
        const currentText = await clipboard.readText().catch(() => null);
        if (
          currentText !== null &&
          normalizeLines(currentText) !==
            normalizeLines(payload.expectedPlainText)
        ) {
          return { ok: false, skipped: true };
        }
      }
      /** @type {Record<string, string | Blob>} */
      const items = {
        "text/plain": payload.text,
        "text/html": payload.html,
      };
      if (
        typeof payload.pngBase64 === "string" &&
        payload.pngBase64.length > 0
      ) {
        const buf = Buffer.from(payload.pngBase64, "base64");
        if (buf.length > 0 && buf.length <= MAX_IMAGE_BYTES) {
          items["image/png"] = new Blob([buf], { type: "image/png" });
        }
      }
      await clipboard.write([new ClipboardItem(items)]);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  // Posts + Local Workspace (local-first across unbound & multi-site accounts)
  const editHistory = createEditHistoryStore({
    rootDir: path.join(app.getPath("userData"), "edit-history"),
  });
  async function historyScope(payload) {
    const scope = await resolveDocScope({
      localFilePath:
        payload?.localFilePath ??
        payload?.document?.localFilePath ??
        payload?.fromLocalFilePath ??
        null,
      siteUrl: payload?.siteUrl ?? payload?.document?.siteUrl ?? null,
    });
    return scope.scopeDir;
  }
  ipcMain.handle("history:list", async (_event, payload) => {
    return editHistory.list(
      await historyScope(payload),
      String(payload?.docKey ?? ""),
    );
  });
  ipcMain.handle("history:record", async (_event, payload) => {
    return editHistory.record(
      await historyScope(payload),
      String(payload?.docKey ?? ""),
      payload?.entry ?? {},
    );
  });
  ipcMain.handle("history:migrate", async (_event, payload) => {
    return editHistory.migrate(
      await historyScope(payload),
      String(payload?.fromKey ?? ""),
      String(payload?.toKey ?? ""),
    );
  });

  function buildSiteBindingFromRemote(site, remote, syncState, offline = false) {
    const enriched = enrichPost(remote);
    const isWechat = isWechatSiteUrl(site.url);
    const hasDraft = Boolean(
      !isWechat &&
        isLivePostStatus(enriched.status) &&
        (enriched.draft || enriched.hasDraft === true || syncState === "modified"),
    );
    const draftUpdatedAt =
      !isWechat && isLivePostStatus(enriched.status)
        ? (enriched.draft?.updatedAt ??
          enriched.draftUpdatedAt ??
          (hasDraft ? String(enriched.updatedAt ?? "") || null : null))
        : null;
    const wxMeta = isWechat ? remote.wechatMeta ?? {} : {};
    const remoteKind = isWechat
      ? (wxMeta.remoteKind ??
          (enriched.status === "published" ? "published" : "draft"))
      : undefined;
    const remoteUrl =
      isWechat && /^https?:\/\//i.test(String(enriched.publicPath ?? ""))
        ? String(enriched.publicPath)
        : undefined;
    return {
      siteUrl: site.url,
      siteAlias: site.alias ?? null,
      siteName: siteDisplayName(site.url, site.alias),
      postId: String(enriched.id ?? ""),
      slug: String(enriched.slug ?? ""),
      status: enriched.status ?? "draft",
      ...(enriched.excludeFromRss ? { excludeFromRss: true } : {}),
      publishedAt: enriched.publishedAt ?? null,
      updatedAt: String(enriched.updatedAt ?? new Date().toISOString()),
      publicPath: enriched.publicPath ?? "",
      hasDraft,
      draftUpdatedAt,
      syncState,
      ...(remoteKind ? { remoteKind } : {}),
      ...(remoteUrl ? { remoteUrl } : {}),
      ...(isWechat && typeof wxMeta.articleIndex === "number"
        ? { articleIndex: wxMeta.articleIndex }
        : {}),
      ...(isWechat && typeof wxMeta.articleCount === "number"
        ? { articleCount: wxMeta.articleCount }
        : {}),
      ...(offline ? { offline: true } : {}),
    };
  }

  function pickPrimaryBinding(siteBindings) {
    if (!Array.isArray(siteBindings) || siteBindings.length === 0) return null;
    const priority = { published: 0, hidden: 1, draft: 2, archived: 3 };
    return [...siteBindings].sort((a, b) => {
      const pa = priority[a.status] ?? 9;
      const pb = priority[b.status] ?? 9;
      if (pa !== pb) return pa - pb;
      const oa = a.offline ? 1 : 0;
      const ob = b.offline ? 1 : 0;
      return oa - ob;
    })[0];
  }

  function buildAggregatedItemFromRecord({
    record,
    localFile,
    siteBindings,
    primaryEnriched,
    primaryWorking,
    hasPendingLocalImages,
  }) {
    const primaryBinding = pickPrimaryBinding(siteBindings);
    const anyHasDraft =
      siteBindings.some((b) => !isWechatSiteUrl(b.siteUrl) && b.hasDraft) ||
      Boolean(
        localFile &&
          siteBindings.some(
            (b) =>
              !isWechatSiteUrl(b.siteUrl) &&
              isLivePostStatus(b.status) &&
              b.syncState === "modified",
          ),
      );
    const boundSet = new Set(siteBindings.map((b) => b.siteUrl));
    const hasUnboundTargets = (record.targetSites ?? []).some(
      (u) => !boundSet.has(u),
    );
    const anyModified =
      siteBindings.some((b) => b.syncState === "modified") || hasUnboundTargets;
    const syncState =
      siteBindings.length === 0
        ? "local-only"
        : anyModified
          ? "modified"
          : siteBindings.every((b) => b.syncState === "remote-only")
            ? "remote-only"
            : "synced";

    const useLocalContent = shouldPreferLocalContent({
      localFile,
      siteBindings,
      isWechatFn: isWechatSiteUrl,
    });

    const status = primaryBinding?.status ?? localFile?.status ?? "draft";
    const excludeFromRss = primaryBinding
      ? Boolean(primaryBinding.excludeFromRss)
      : Boolean(localFile?.excludeFromRss);
    const publishedAt = primaryBinding
      ? primaryBinding.publishedAt
      : (localFile?.publishedAt ?? null);
    const publicPath =
      primaryBinding && !primaryBinding.offline && isLivePostStatus(status)
        ? primaryBinding.publicPath
        : primaryBinding?.publicPath ?? "";

    const localUpdatedMs = localFile?.updatedAt
      ? Date.parse(localFile.updatedAt)
      : 0;
    const localNewestMs = localFile
      ? Math.max(
          Number.isNaN(localUpdatedMs) ? 0 : localUpdatedMs,
          localFile.mtimeMs || 0,
        )
      : 0;
    const remoteUpdatedMs = primaryWorking?.updatedAt
      ? Date.parse(primaryWorking.updatedAt)
      : primaryBinding?.updatedAt
        ? Date.parse(primaryBinding.updatedAt)
        : 0;
    const newestMs = Math.max(
      Number.isNaN(remoteUpdatedMs) ? 0 : remoteUpdatedMs,
      localNewestMs,
    );
    const updatedAt =
      newestMs > 0
        ? new Date(newestMs).toISOString()
        : (primaryWorking?.updatedAt ??
          primaryBinding?.updatedAt ??
          new Date().toISOString());

    const draftUpdatedAt = isLivePostStatus(status)
      ? (primaryEnriched?.draft?.updatedAt ??
        primaryBinding?.draftUpdatedAt ??
        (anyHasDraft ? updatedAt : null))
      : null;

    const targetSites = [...record.targetSites];
    for (const b of siteBindings) {
      if (!targetSites.includes(b.siteUrl)) {
        targetSites.push(b.siteUrl);
      }
    }

    const title = useLocalContent
      ? (localFile?.title ?? "")
      : (primaryWorking?.title ?? localFile?.title ?? "");
    const summary = useLocalContent
      ? (localFile?.summary ?? "")
      : (primaryWorking?.summary ?? localFile?.summary ?? "");
    const body = useLocalContent
      ? (localFile?.body ?? "")
      : (primaryWorking?.body ?? localFile?.body ?? "");
    const tags = useLocalContent
      ? (localFile?.tags ?? [])
      : (primaryWorking?.tags ?? localFile?.tags ?? []);
    const bibliography = useLocalContent
      ? (localFile?.bibliography ?? "")
      : (primaryWorking?.bibliography ?? localFile?.bibliography ?? "");
    const citationStyle = normalizeCitationStyle(
      useLocalContent
        ? (localFile?.citationStyle ?? primaryWorking?.citationStyle)
        : (primaryWorking?.citationStyle ?? localFile?.citationStyle),
    );

    const filePath = localFile?.filePath ?? (record.localFilePath || null);

    return {
      ...(primaryEnriched ?? {}),
      id: primaryBinding?.postId || localFile?.id,
      docId: record.docId,
      siteUrl: primaryBinding?.siteUrl ?? null,
      targetSites,
      siteBindings,
      slug:
        primaryBinding?.slug ||
        localFile?.slug ||
        (filePath ? path.basename(filePath).replace(/\.md$/i, "") : ""),
      title,
      summary,
      body,
      status,
      excludeFromRss,
      tags,
      bibliography,
      citationStyle,
      publishedAt,
      updatedAt,
      sourceLocale: primaryEnriched?.sourceLocale,
      translationStatus: primaryEnriched?.translationStatus ?? "missing",
      translations: primaryEnriched?.translations,
      draft: primaryEnriched?.draft ?? null,
      hasDraft: anyHasDraft,
      draftUpdatedAt,
      publicPath,
      key: `doc:${record.docId}`,
      localFilePath: filePath,
      localFilename: filePath ? path.basename(filePath) : null,
      syncState,
      hasPendingLocalImages,
      metadataOnly: Boolean(!localFile && primaryEnriched?.metadataOnly),
      wechatMeta: record?.wechatMeta ?? primaryEnriched?.wechatMeta ?? null,
      parseError: localFile?.parseError,
    };
  }

  async function autoSyncLinkedRecords({ linksPath, siteResults }) {
    const linksStore = await runWithPostLinksLock(() => readPostLinks(linksPath));
    const localWorkspaceDir = await getLocalWorkspaceDir();
    const linkedLocalPaths = new Set();
    /** @type {Map<string, Set<string>>} */
    const linkedRemoteIdsBySite = new Map();
    const recordLinkedRemoteId = (siteUrl, postId) => {
      if (!siteUrl || !postId) return;
      let ids = linkedRemoteIdsBySite.get(siteUrl);
      if (!ids) {
        ids = new Set();
        linkedRemoteIdsBySite.set(siteUrl, ids);
      }
      ids.add(String(postId));
    };
    /** @type {Array<{ docId: string, localFilePath: string, siteUrl: string, binding: any, uploadedAssets: Array<{ rawKey: string, remoteUrl: string }> }>} */
    const bindingMutations = [];

    for (const record of Object.values(linksStore.records)) {
      for (const [siteUrl, binding] of Object.entries(record.bindings ?? {})) {
        recordLinkedRemoteId(siteUrl, binding?.postId);
      }
      if (!record.localFilePath) continue;
      const resolvedPath = path.resolve(record.localFilePath);
      linkedLocalPaths.add(resolvedPath);

      let local;
      try {
        local = await readLocalPostFile(resolvedPath);
      } catch {
        continue;
      }
      if (!local || local.parseError) continue;
      const localStatus = local.status ?? "draft";
      if (localStatus !== "draft" && !isLivePostStatus(localStatus)) continue;

      const boundEntries = Object.entries(record.bindings ?? {});
      const editGeneration = localEditGeneration(resolvedPath);
      const originSiteUrl = pickOriginBlogSiteUrl(...boundEntries.map(([u]) => u));
      let canonicalSlug = resolveTargetSharedSlug({
        record,
        extraSlugs: [local.slug],
        forLivePublish: false,
        title: local.title,
      });
      if (canonicalSlug) {
        record.slug = canonicalSlug;
      }

      // Sync any offline-queued target sites by creating remote drafts once reachable
      for (const targetUrl of record.targetSites ?? []) {
        if (isWechatSiteUrl(targetUrl)) continue;
        if (record.bindings?.[targetUrl]) continue;
        const siteCtx = siteResults.get(targetUrl);
        if (!siteCtx || !siteCtx.remoteOk) continue;

        try {
          const prepared = await prepareBodyForSite({
            body: local.body ?? "",
            baseDir: path.dirname(resolvedPath),
            workspaceDir: siteCtx.workspaceDir,
            siteUrl: targetUrl,
            client: siteCtx.client,
            originSiteUrl,
            linkRecord: record,
            linksStore: null,
          });
          const payload = buildCreatePayload({
            title: local.title?.trim() ?? "",
            summary: local.summary ?? "",
            body: prepared.body,
            status: "draft",
            tags: local.tags ?? [],
            ...(canonicalSlug ? { slug: canonicalSlug } : {}),
            publishedAt: null,
            bibliography: local.bibliography ?? "",
            citationStyle: local.citationStyle ?? "apa",
          });
          const created = await createPostWithSlugFallback(
            siteCtx.client,
            payload,
            {
              forLivePublish: false,
              title: local.title,
            },
          );
          const enriched = enrichPost(created);
          siteCtx.remotePosts.push(enriched);
          const bindingEntry = {
            postId: String(enriched.id),
            slug: enriched.slug,
            status: enriched.status,
            publishedAt: enriched.publishedAt ?? null,
            publicPath: enriched.publicPath ?? "",
            updatedAt: enriched.updatedAt,
            lastSyncedAt: new Date().toISOString(),
          };
          record.bindings[targetUrl] = bindingEntry;
          recordLinkedRemoteId(targetUrl, bindingEntry.postId);
          canonicalSlug =
            pickCanonicalSlug(record, [enriched.slug, canonicalSlug]) ||
            canonicalSlug;
          bindingMutations.push({
            docId: record.docId,
            localFilePath: resolvedPath,
            siteUrl: targetUrl,
            binding: bindingEntry,
            uploadedAssets: prepared.uploadedAssetEntries,
          });
          if (
            Object.keys(record.bindings).length === 1 &&
            isPathInsideDir(localWorkspaceDir, resolvedPath)
          ) {
            await writeLocalPostFileIfUnchanged(
              resolvedPath,
              enriched,
              editGeneration,
              { markSynced: true },
            );
          }
        } catch (error) {
          if (isAuthFailure(error)) {
            siteCtx.authInvalid = true;
            siteCtx.remoteOk = false;
            await invalidateExpiredAuthForSite(targetUrl);
          }
        }
      }

      const totalBoundAfterPending = Object.keys(record.bindings ?? {}).length;
      const isSingleSite = totalBoundAfterPending === 1;

      for (const [siteUrl, binding] of boundEntries) {
        if (isWechatSiteUrl(siteUrl)) continue;
        const siteCtx = siteResults.get(siteUrl);
        if (!siteCtx || !siteCtx.remoteOk) continue;
        const remoteIdx = siteCtx.remotePosts.findIndex(
          (p) => String(p.id) === String(binding.postId),
        );
        if (remoteIdx < 0) continue;
        let remote = siteCtx.remotePosts[remoteIdx];
        if (!remote) continue;
        const lastMutationMs =
          lastRemoteMutationMsByPost.get(`${siteUrl}\0${String(binding.postId)}`) ??
          0;
        if (
          isRemoteSnapshotStale({
            remote,
            cachedBinding: binding,
            fetchedAtMs: siteCtx.fetchedAtMs,
            lastMutationMs,
          })
        ) {
          continue;
        }
        const remoteStatus = remote.status ?? "draft";
        if (remoteStatus !== "draft" && !isLivePostStatus(remoteStatus)) {
          continue;
        }

        try {
          const siteAssetMap = record.uploadedAssets?.[siteUrl];
          const mappedBody = applyAssetMapToBody(local.body ?? "", siteAssetMap);

          if (remoteStatus === "draft") {
            // Hard safety guard: never allow an auto-sync pass using a draft snapshot
            // to overwrite a post whose local file or cached binding is already live/scheduled.
            if (
              localStatus !== "draft" ||
              (binding.status && binding.status !== "draft")
            ) {
              continue;
            }
            const hasLocalImgs = await hasExistingLocalImages(
              mappedBody,
              path.dirname(resolvedPath),
              getSiteAssetCache(siteUrl),
            );
            const slugSyncKey = `${siteUrl}\0${binding.postId}\0${canonicalSlug}`;
            const remoteNormSlug = normalizeSharedSlug(remote.slug);
            const needsSlugAlign = Boolean(
              canonicalSlug &&
                !isDraftSlug(canonicalSlug) &&
                remoteNormSlug !== canonicalSlug &&
                isDraftSlug(remote.slug) &&
                !unsupportedSlugSyncKeys.has(slugSyncKey),
            );
            if (isMetadataOnlyRemotePost(remote)) {
              const remoteEffIso = remoteEffectiveUpdatedAt(remote);
              const remoteTime = remoteEffIso ? Date.parse(remoteEffIso) : 0;
              const shouldHydrate =
                hasLocalImgs ||
                needsSlugAlign ||
                (!isLocalFileUntouchedSinceSync(local) &&
                  (!remoteEffIso ||
                    !local.updatedAt ||
                    local.updatedAt === remoteEffIso ||
                    local.mtimeMs > remoteTime + 2000));
              if (!shouldHydrate) continue;
              remote = await siteCtx.client.getPost(binding.postId);
              siteCtx.remotePosts[remoteIdx] = remote;
              if (!remote || (remote.status ?? "draft") !== "draft") {
                continue;
              }
            }
            const unpackedRemote = unpackPostCitations(remote);
            if (
              !postsContentDiffers(
                {
                  ...local,
                  body: mappedBody,
                  status: "draft",
                },
                unpackedRemote,
              ) &&
              !hasLocalImgs &&
              !needsSlugAlign
            ) {
              continue;
            }
            const remoteTime = unpackedRemote.updatedAt
              ? Date.parse(unpackedRemote.updatedAt)
              : 0;
            const shouldPush =
              hasLocalImgs ||
              needsSlugAlign ||
              (!isLocalFileUntouchedSinceSync(local) &&
                (!unpackedRemote.updatedAt ||
                  !local.updatedAt ||
                  local.updatedAt === unpackedRemote.updatedAt ||
                  local.mtimeMs > remoteTime));
            if (!shouldPush) continue;

            const prepared = await prepareBodyForSite({
              body: local.body ?? "",
              baseDir: path.dirname(resolvedPath),
              workspaceDir: siteCtx.workspaceDir,
              siteUrl,
              client: siteCtx.client,
              originSiteUrl,
              linkRecord: record,
              linksStore: null,
            });
            const requestedSlug =
              canonicalSlug && remoteNormSlug !== canonicalSlug
                ? canonicalSlug
                : undefined;
            const { post: updated, slugFallbackUsed } =
              await updatePostWithSlugFallback(
                siteCtx.client,
                binding.postId,
                unpackedRemote,
                (nextSlug) =>
                  buildUpdatePayload(unpackedRemote, {
                    title: local.title?.trim() ?? "",
                    summary: local.summary ?? "",
                    body: prepared.body,
                    status: "draft",
                    tags: local.tags ?? [],
                    ...(nextSlug ? { slug: nextSlug } : {}),
                    hasPublishedAt: local.hasPublishedAt,
                    publishedAt: local.publishedAt ?? null,
                    bibliography: local.bibliography ?? null,
                    citationStyle: local.citationStyle ?? "apa",
                  }),
                {
                  requestedSlug,
                  forLivePublish: false,
                  title: local.title,
                },
              );
            recordRemoteMutation(siteUrl, binding.postId);
            const enriched = enrichPost(updated);
            if (
              (needsSlugAlign &&
                normalizeSharedSlug(enriched.slug) !== canonicalSlug) ||
              slugFallbackUsed
            ) {
              unsupportedSlugSyncKeys.add(slugSyncKey);
            }
            siteCtx.remotePosts[remoteIdx] = enriched;
            const bindingEntry = {
              ...binding,
              postId: String(binding.postId),
              slug: enriched.slug,
              status: enriched.status,
              publishedAt: enriched.publishedAt ?? null,
              publicPath: enriched.publicPath ?? "",
              updatedAt: enriched.updatedAt,
              lastSyncedAt: new Date().toISOString(),
            };
            record.bindings[siteUrl] = bindingEntry;
            bindingMutations.push({
              docId: record.docId,
              localFilePath: resolvedPath,
              siteUrl,
              binding: bindingEntry,
              uploadedAssets: prepared.uploadedAssetEntries,
            });
            if (isSingleSite) {
              await writeLocalPostFileIfUnchanged(
                resolvedPath,
                enriched,
                editGeneration,
                { markSynced: true },
              );
            }
          } else {
            const hasLocalImgs = await hasExistingLocalImages(
              mappedBody,
              path.dirname(resolvedPath),
              getSiteAssetCache(siteUrl),
            );
            if (isMetadataOnlyRemotePost(remote)) {
              const remoteEffIso = remoteEffectiveUpdatedAt(remote);
              const remoteTime = remoteEffIso ? Date.parse(remoteEffIso) : 0;
              const shouldHydrate =
                hasLocalImgs ||
                (!isLocalFileUntouchedSinceSync(local) &&
                  (!remoteEffIso ||
                    !local.updatedAt ||
                    local.updatedAt === remoteEffIso ||
                    local.mtimeMs > remoteTime + 2000));
              if (!shouldHydrate) continue;
              remote = await siteCtx.client.getPost(binding.postId);
              siteCtx.remotePosts[remoteIdx] = remote;
              if (!remote || !isLivePostStatus(remote.status ?? "draft")) {
                continue;
              }
            }
            const working = effectiveWorkingPost(remote);
            const skipSummaryOnly = unsupportedDraftSummarySites.has(siteUrl);
            if (
              !postsContentDiffers(
                {
                  ...local,
                  body: mappedBody,
                  status: working.status,
                  ...(skipSummaryOnly
                    ? { summary: working.summary ?? "" }
                    : {}),
                },
                working,
              ) &&
              !hasLocalImgs
            ) {
              continue;
            }
            const workingTime = working.updatedAt
              ? Date.parse(working.updatedAt)
              : 0;
            const shouldPush =
              hasLocalImgs ||
              (!isLocalFileUntouchedSinceSync(local) &&
                (!working.updatedAt ||
                  !local.updatedAt ||
                  local.updatedAt === working.updatedAt ||
                  local.mtimeMs > workingTime));
            if (!shouldPush) continue;

            const prepared = await prepareBodyForSite({
              body: local.body ?? "",
              baseDir: path.dirname(resolvedPath),
              workspaceDir: siteCtx.workspaceDir,
              siteUrl,
              client: siteCtx.client,
              originSiteUrl,
              linkRecord: record,
              linksStore: null,
            });
            const packedDraftBody = embedCitationFrontmatter(prepared.body, {
              bibliography: local.bibliography ?? "",
              citationStyle: normalizeCitationStyle(local.citationStyle),
            });
            const draftPayload = {
              title: local.title?.trim() ?? "",
              summary: local.summary ?? "",
              body: packedDraftBody,
              tags: local.tags ?? [],
              ...(local.hasPublishedAt
                ? { publishedAt: local.publishedAt ?? null }
                : {}),
            };
            let updated;
            if (
              stagedDraftMatchesLive(
                skipSummaryOnly
                  ? { ...draftPayload, summary: undefined }
                  : draftPayload,
                unpackPostCitations(remote),
              )
            ) {
              if (!remote.draft) continue;
              updated = await siteCtx.client.discardPostDraft(binding.postId);
            } else {
              updated = await siteCtx.client.savePostDraft(
                binding.postId,
                draftPayload,
              );
            }
            const enriched = enrichPost(updated);
            const { effectiveWorking: workingAfter } =
              reconcileDraftSummaryResult(
                siteUrl,
                effectiveWorkingPost(enriched),
                local.summary ?? "",
              );
            siteCtx.remotePosts[remoteIdx] = enriched;
            const bindingEntry = {
              ...binding,
              postId: String(binding.postId),
              slug: enriched.slug,
              status: enriched.status,
              publishedAt: enriched.publishedAt ?? null,
              publicPath: enriched.publicPath ?? "",
              updatedAt: workingAfter.updatedAt || enriched.updatedAt,
              lastSyncedAt: new Date().toISOString(),
            };
            record.bindings[siteUrl] = bindingEntry;
            bindingMutations.push({
              docId: record.docId,
              localFilePath: resolvedPath,
              siteUrl,
              binding: bindingEntry,
              uploadedAssets: prepared.uploadedAssetEntries,
            });
            if (isSingleSite) {
              await writeLocalPostFileIfUnchanged(
                resolvedPath,
                workingAfter,
                editGeneration,
                { markSynced: !unsupportedDraftSummarySites.has(siteUrl) },
              );
            }
          }
        } catch (error) {
          if (isAuthFailure(error)) {
            siteCtx.authInvalid = true;
            siteCtx.remoteOk = false;
            await invalidateExpiredAuthForSite(siteUrl);
          }
        }
      }
    }

    if (bindingMutations.length > 0) {
      await mutatePostLinks((latestStore, markDirty) => {
        for (const m of bindingMutations) {
          const rec = findPostLinkByDocId(latestStore, m.docId);
          if (!rec) continue;
          upsertPostLinkBinding(latestStore, {
            docId: rec.docId,
            localFilePath: m.localFilePath,
            siteUrl: m.siteUrl,
            binding: m.binding,
            addToTargets: true,
          });
          for (const asset of m.uploadedAssets) {
            recordPostLinkUploadedAsset(latestStore, {
              docId: rec.docId,
              siteUrl: m.siteUrl,
              rawKey: asset.rawKey,
              remoteUrl: asset.remoteUrl,
            });
          }
          markDirty();
        }
      }, linksPath);
    }
    void localEnrichmentManager.syncPendingEnrichments().catch(() => {});
    return { linkedLocalPaths, linkedRemoteIdsBySite };
  }

  async function executeListPosts(options) {
    const localOnly = Boolean(options?.localOnly);
    const forceRefresh = Boolean(options?.forceRefresh);
    const [sites, localWorkspaceDir] = await Promise.all([
      listAllStudioSites(),
      getLocalWorkspaceDir(),
    ]);
    await mkdir(localWorkspaceDir, { recursive: true });
    await syncAllWorkspaceWatchers(sites);

    const allPostSites = sites.filter((s) => s.features.posts !== false);
    const authedPostSites = allPostSites.filter((s) => s.authType !== "none");
    const sitesByUrl = new Map(sites.map((s) => [s.url, s]));

    /** @type {Map<string, string>} */
    const workspaceDirBySite = new Map();
    await Promise.all(
      allPostSites.map(async (site) => {
        const conn = await resolveStudioConnection(site.url);
        const wsDir = await resolveAccountWorkspaceDir({
          baseUrl: conn.baseUrl,
          username: conn.username,
          env: process.env,
        });
        workspaceDirBySite.set(site.url, wsDir);
      }),
    );

    /** @type {Map<string, { site: any, client: any, workspaceDir: string, remotePosts: any[], remoteOk: boolean, authInvalid: boolean, remoteError: string | null, fetchedAtMs: number }>} */
    const siteResults = new Map();
    const linksPath = defaultPostLinksPath(process.env);

    if (!localOnly) {
      await Promise.all(
        authedPostSites.map(async (site) => {
          const { client, workspaceDir } = await getSiteClientContext(site.url);
          workspaceDirBySite.set(site.url, workspaceDir);
          const isWechat = isWechatSiteUrl(site.url);
          const cachedWechat =
            isWechat && !forceRefresh
              ? wechatRemoteListCache.get(site.url)
              : null;
          if (
            cachedWechat &&
            Date.now() - cachedWechat.fetchedAtMs <
              WECHAT_REMOTE_LIST_CACHE_TTL_MS
          ) {
            siteResults.set(site.url, {
              site,
              client,
              workspaceDir,
              remotePosts: cachedWechat.remotePosts,
              remoteOk: true,
              authInvalid: false,
              remoteError: null,
              fetchedAtMs: cachedWechat.fetchedAtMs,
            });
            return;
          }
          let remotePosts = [];
          let remoteOk = true;
          let authInvalid = false;
          let remoteError = null;
          const fetchedAtMs = Date.now();
          try {
            if (!isWechat && typeof client.listPostsWithMeta === "function") {
              const cachedBlog = forceRefresh
                ? null
                : blogRemoteListCache.get(site.url);
              const metaRes = await client.listPostsWithMeta({
                summary: true,
                ifNoneMatch: cachedBlog?.etag ?? null,
              });
              if (metaRes.notModified && cachedBlog) {
                remotePosts = cachedBlog.remotePosts.map((p) => ({ ...p }));
              } else {
                remotePosts = Array.isArray(metaRes.posts)
                  ? metaRes.posts
                  : [];
                blogRemoteListCache.set(site.url, {
                  etag: metaRes.etag ?? null,
                  remotePosts: remotePosts.map((p) => ({ ...p })),
                  fetchedAtMs,
                });
              }
              lastKnownPostCountBySite.set(site.url, {
                count: remotePosts.length,
                atMs: fetchedAtMs,
              });
            } else {
              remotePosts = await client.listPosts();
              if (isWechat) {
                wechatRemoteListCache.set(site.url, { remotePosts, fetchedAtMs });
              } else {
                lastKnownPostCountBySite.set(site.url, {
                  count: remotePosts.length,
                  atMs: fetchedAtMs,
                });
              }
            }
          } catch (error) {
            remoteOk = false;
            if (isAuthFailure(error)) {
              authInvalid = true;
              await invalidateExpiredAuthForSite(site.url);
            } else {
              remoteError = formatSiteConnectionError(error);
            }
          }
          siteResults.set(site.url, {
            site,
            client,
            workspaceDir,
            remotePosts,
            remoteOk,
            authInvalid,
            remoteError,
            fetchedAtMs,
          });
        }),
      );

      await runWithDraftSyncLock(async () => {
        const { linkedLocalPaths, linkedRemoteIdsBySite } =
          await autoSyncLinkedRecords({
            linksPath,
            siteResults,
          });
        for (const siteCtx of siteResults.values()) {
          if (!siteCtx.remoteOk) continue;
          try {
            await autoSyncLocalDrafts(
              siteCtx.workspaceDir,
              siteCtx.client,
              siteCtx.remotePosts,
              linkedLocalPaths,
              linkedRemoteIdsBySite.get(siteCtx.site.url) ?? new Set(),
              siteCtx.fetchedAtMs,
            );
          } catch (error) {
            if (isAuthFailure(error)) {
              siteCtx.authInvalid = true;
              siteCtx.remoteOk = false;
              await invalidateExpiredAuthForSite(siteCtx.site.url);
            } else {
              siteCtx.remoteOk = false;
              siteCtx.remoteError = formatSiteConnectionError(error);
            }
          }
        }
      });
    }

    const listGenerations = new Map(
      [...localEditGenerations.entries()].map(([k, v]) => [k, v]),
    );
    const generationAtScan = (filePath) =>
      listGenerations.get(path.resolve(filePath)) ?? 0;

    // Read post-links AFTER remote fetch and background sync so concurrent bind/publish mutations aren't clobbered
    const linksStore = await runWithPostLinksLock(() => readPostLinks(linksPath));

    // Scan local workspace + all saved post-site workspaces + any linked local files
    const workspaceRoot = await getWorkspaceRoot();
    /** @type {Map<string, any>} */
    const scannedByPath = new Map();
    const scanDirIntoMap = async (dir) => {
      const locals = await scanLocalPosts(dir);
      for (const l of locals) {
        scannedByPath.set(path.resolve(l.filePath), l);
      }
      return locals;
    };

    const localDirPosts = await scanDirIntoMap(localWorkspaceDir);
    /** @type {Map<string, any[]>} */
    const siteDirPosts = new Map();
    for (const [siteUrl, wsDir] of workspaceDirBySite.entries()) {
      siteDirPosts.set(siteUrl, await scanDirIntoMap(wsDir));
    }
    for (const rec of Object.values(linksStore.records)) {
      if (!rec.localFilePath) continue;
      const resolved = path.resolve(rec.localFilePath);
      if (!scannedByPath.has(resolved) && isPathInsideDir(workspaceRoot, resolved)) {
        try {
          const extracted = await readLocalPostFile(resolved);
          scannedByPath.set(resolved, {
            filePath: resolved,
            filename: path.basename(resolved),
            ...extracted,
          });
        } catch {
          // Local file may have been deleted manually
        }
      }
    }

    // Track archived vs visible remote posts per site
    /** @type {Map<string, Set<string>>} */
    const archivedIdsBySite = new Map();
    /** @type {Map<string, Set<string>>} */
    const archivedSlugsBySite = new Map();
    /** @type {Map<string, any[]>} */
    const visibleRemoteBySite = new Map();
    /** @type {Map<string, Map<string, any>>} */
    const remoteByIdBySite = new Map();
    /** @type {Map<string, Map<string, any>>} */
    const remoteBySlugBySite = new Map();

    for (const [siteUrl, siteCtx] of siteResults.entries()) {
      const archivedIds = new Set();
      const archivedSlugs = new Set();
      const visible = [];
      const byId = new Map();
      const bySlug = new Map();
      for (const remote of siteCtx.remotePosts) {
        if (remote.id) byId.set(String(remote.id), remote);
        if (remote.status === "archived") {
          if (remote.id) archivedIds.add(String(remote.id));
          if (remote.slug) archivedSlugs.add(remote.slug);
        } else {
          visible.push(remote);
          const normSlug = normalizeSharedSlug(remote.slug);
          if (normSlug) {
            if (bySlug.has(normSlug)) {
              bySlug.set(normSlug, null);
            } else {
              bySlug.set(normSlug, remote);
            }
          }
        }
      }
      archivedIdsBySite.set(siteUrl, archivedIds);
      archivedSlugsBySite.set(siteUrl, archivedSlugs);
      visibleRemoteBySite.set(siteUrl, visible);
      remoteByIdBySite.set(siteUrl, byId);
      remoteBySlugBySite.set(siteUrl, bySlug);
    }

    /** @type {Set<string>} */
    const deletedDocIds = new Set();
    /** @type {Array<{ docId: string, siteUrl: string }>} */
    const removedBindingsToPersist = [];
    /** @type {Array<{ docId: string, siteUrl: string, binding: any }>} */
    const healedBindingsToPersist = [];
    /** @type {Array<{ docId: string, siteUrl: string, binding: any }>} */
    const updatedBindingsToPersist = [];

    // Remove archived local files in legacy site workspaces
    /** @type {Map<string, any[]>} */
    const activeSiteLocals = new Map();
    for (const [siteUrl, locals] of siteDirPosts.entries()) {
      const archivedIds = archivedIdsBySite.get(siteUrl) ?? new Set();
      const archivedSlugs = archivedSlugsBySite.get(siteUrl) ?? new Set();
      const active = [];
      for (const local of locals) {
        const linked = findPostLinkByLocalPath(linksStore, local.filePath);
        const hasOtherBindings =
          linked &&
          Object.keys(linked.bindings ?? {}).some((u) => u !== siteUrl);
        const isArchivedLocal =
          !hasOtherBindings &&
          (local.status === "archived" ||
            (local.id && archivedIds.has(String(local.id))) ||
            (local.slug && archivedSlugs.has(local.slug)));
        if (isArchivedLocal) {
          markSelfWrite(local.filePath);
          await unlink(local.filePath).catch(() => {});
          scannedByPath.delete(path.resolve(local.filePath));
          if (linked) {
            deletePostLinkRecord(linksStore, { docId: linked.docId });
            deletedDocIds.add(linked.docId);
          }
          continue;
        }
        active.push(local);
      }
      activeSiteLocals.set(siteUrl, active);
    }

    const consumedRemoteKeys = new Set();
    const consumedSitePostIds = new Set();
    const consumedLocalPaths = new Set();
    const publishStatusByPassKey = new Map();
    const pendingBundleStatusUpdates = new Map();
    const merged = [];

    // Pass 1: Unified multi-site / target-tracked records in post-links.json
    for (const record of Object.values(linksStore.records)) {
      const resolvedPath = record.localFilePath
        ? path.resolve(record.localFilePath)
        : "";
      const localFile = resolvedPath ? scannedByPath.get(resolvedPath) : null;

      // Self-heal records that lost bindings while having a site post id on disk
      if (localFile?.id && Object.keys(record.bindings ?? {}).length === 0) {
        let healSiteUrl = null;
        for (const [sUrl, wsDir] of workspaceDirBySite.entries()) {
          if (isPathInsideDir(wsDir, localFile.filePath)) {
            healSiteUrl = sUrl;
            break;
          }
        }
        if (!healSiteUrl && (record.targetSites?.length ?? 0) === 1) {
          healSiteUrl = record.targetSites[0] ?? null;
        }
        if (healSiteUrl) {
          const healedRemote = remoteByIdBySite
            .get(healSiteUrl)
            ?.get(String(localFile.id));
          if (healedRemote && healedRemote.status !== "archived") {
            const enrichedHealed = enrichPost(healedRemote);
            const workingHealed = effectiveWorkingPost(enrichedHealed);
            const healedEntry = {
              postId: String(enrichedHealed.id),
              slug: enrichedHealed.slug,
              status: enrichedHealed.status,
              publishedAt: enrichedHealed.publishedAt ?? null,
              publicPath: enrichedHealed.publicPath ?? "",
              updatedAt: workingHealed.updatedAt || enrichedHealed.updatedAt,
              lastSyncedAt: new Date().toISOString(),
            };
            record.bindings[healSiteUrl] = healedEntry;
            healedBindingsToPersist.push({
              docId: record.docId,
              siteUrl: healSiteUrl,
              binding: healedEntry,
            });
          }
        }
      }

      /** @type {any[]} */
      const siteBindings = [];
      let primaryEnriched = null;
      let primaryWorking = null;
      let primaryScore = 99;

      const bindingEntries = orderRecordBindingsBlogFirst(
        Object.entries(record.bindings ?? {}),
        isWechatSiteUrl,
      );
      const canFastForwardLocal = canFastForwardLocalForBindings(
        Object.keys(record.bindings ?? {}),
        isWechatSiteUrl,
      );

      for (const [siteUrl, rawCachedBinding] of bindingEntries) {
        let cachedBinding = rawCachedBinding;
        const siteCtx = siteResults.get(siteUrl);
        const siteMeta = sitesByUrl.get(siteUrl) ?? {
          url: siteUrl,
          alias: null,
        };
        const isWechat = isWechatSiteUrl(siteUrl);
        if (isWechat) {
          for (const ownedId of collectWechatConsumedIds(cachedBinding)) {
            consumedRemoteKeys.add(`${siteUrl}\0${ownedId}`);
            consumedSitePostIds.add(`${siteUrl}\0${ownedId}`);
          }
        }
        if (siteCtx && siteCtx.remoteOk) {
          let remote = remoteByIdBySite
            .get(siteUrl)
            ?.get(String(cachedBinding.postId));
          if (
            isWechat &&
            !remote &&
            String(cachedBinding.postId ?? "").startsWith("pub-pending:") &&
            typeof siteCtx.client?.getPublishStatus === "function"
          ) {
            const parsedPending = parseWechatCompositePostId(cachedBinding.postId);
            const publishId = parsedPending.baseId.trim();
            if (publishId) {
              const passKey = `${siteUrl}\0${publishId}`;
              let st = null;
              if (publishStatusByPassKey.has(passKey)) {
                st = publishStatusByPassKey.get(passKey);
              } else if (
                Date.now() - (wechatPublishStatusCheckedAt.get(publishId) ?? 0) >=
                30_000
              ) {
                wechatPublishStatusCheckedAt.set(publishId, Date.now());
                try {
                  st = await siteCtx.client.getPublishStatus(publishId);
                  publishStatusByPassKey.set(passKey, st);
                } catch {
                  // Keep pub-pending binding until WeChat returns a final state
                  publishStatusByPassKey.set(passKey, null);
                  st = null;
                }
              }
              if (st) {
                const fallbackDraft = cachedBinding.sourceDraftId
                  ? (remoteByIdBySite
                      .get(siteUrl)
                      ?.get(String(cachedBinding.sourceDraftId)) ?? null)
                  : null;
                const reconciled = reconcilePendingWechatPublishBinding({
                  cachedBinding,
                  publishStatus: st,
                  fallbackDraft,
                  remoteById: remoteByIdBySite.get(siteUrl) ?? null,
                });
                if (reconciled.action === "published") {
                  const previousPostId = cachedBinding.postId;
                  cachedBinding = reconciled.nextBinding;
                  record.bindings[siteUrl] = cachedBinding;
                  consumedRemoteKeys.add(`${siteUrl}\0${reconciled.nextPostId}`);
                  consumedSitePostIds.add(`${siteUrl}\0${reconciled.nextPostId}`);
                  remote = reconciled.matchedRemote;
                  updatedBindingsToPersist.push({
                    docId: record.docId,
                    siteUrl,
                    previousPostId,
                    binding: cachedBinding,
                  });
                  const bundleKey = cachedBinding.bundleId
                    ? `id:${cachedBinding.bundleId}`
                    : `pub:${passKey}`;
                  pendingBundleStatusUpdates.set(bundleKey, {
                    siteUrl,
                    bundleId: cachedBinding.bundleId || "",
                    publishId,
                    publishStatus: st,
                  });
                } else if (reconciled.action === "reverted-to-draft") {
                  const previousPostId = cachedBinding.postId;
                  cachedBinding = reconciled.nextBinding;
                  record.bindings[siteUrl] = cachedBinding;
                  remote = reconciled.matchedRemote;
                  updatedBindingsToPersist.push({
                    docId: record.docId,
                    siteUrl,
                    previousPostId,
                    binding: cachedBinding,
                  });
                  const bundleKey = cachedBinding.bundleId
                    ? `id:${cachedBinding.bundleId}`
                    : `pub:${passKey}`;
                  pendingBundleStatusUpdates.set(bundleKey, {
                    siteUrl,
                    bundleId: cachedBinding.bundleId || "",
                    publishId,
                    publishStatus: st,
                  });
                } else if (reconciled.action === "remove-binding") {
                  const bundleKey = cachedBinding.bundleId
                    ? `id:${cachedBinding.bundleId}`
                    : `pub:${passKey}`;
                  pendingBundleStatusUpdates.set(bundleKey, {
                    siteUrl,
                    bundleId: cachedBinding.bundleId || "",
                    publishId,
                    publishStatus: st,
                  });
                  removePostLinkBinding(linksStore, {
                    docId: record.docId,
                    siteUrl,
                    removeFromTargets: reconciled.removeFromTargets,
                  });
                  removedBindingsToPersist.push({
                    docId: record.docId,
                    siteUrl,
                    removeFromTargets: reconciled.removeFromTargets,
                  });
                  continue;
                }
              }
            }
          }
          if (isWechat && !remote) {
            const matchedPublished = findMatchingPublishedWechatPost(
              cachedBinding,
              siteCtx.remotePosts,
              {
                localTitle: localFile?.title ?? "",
                consumedKeys: consumedRemoteKeys,
                siteUrl,
              },
            );
            if (matchedPublished) {
              const previousPostId = cachedBinding.postId;
              const nextPostId = String(matchedPublished.id);
              const nextUrl = String(matchedPublished.publicPath ?? "").trim();
              cachedBinding = {
                ...cachedBinding,
                postId: nextPostId,
                status: "published",
                remoteKind: "published",
                ...(nextUrl
                  ? { publicPath: nextUrl, remoteUrl: nextUrl }
                  : {}),
              };
              record.bindings[siteUrl] = cachedBinding;
              remote = matchedPublished;
              consumedRemoteKeys.add(`${siteUrl}\0${nextPostId}`);
              consumedSitePostIds.add(`${siteUrl}\0${nextPostId}`);
              updatedBindingsToPersist.push({
                docId: record.docId,
                siteUrl,
                previousPostId,
                binding: cachedBinding,
              });
            }
          }
          const syncedMs = cachedBinding.lastSyncedAt
            ? Date.parse(cachedBinding.lastSyncedAt)
            : 0;
          const lastMutationMs =
            lastRemoteMutationMsByPost.get(
              `${siteUrl}\0${String(cachedBinding.postId)}`,
            ) ?? 0;
          const staleSnapshot = Boolean(
            !isWechat &&
              remote &&
              isRemoteSnapshotStale({
                remote,
                cachedBinding,
                fetchedAtMs: siteCtx.fetchedAtMs,
                lastMutationMs,
              }),
          );
          const keepCachedWechatPublished = Boolean(
            isWechat &&
              shouldKeepCachedWechatPublishedBinding(cachedBinding, remote),
          );
          if (
            (!remote && syncedMs > (siteCtx.fetchedAtMs ?? 0)) ||
            staleSnapshot ||
            keepCachedWechatPublished
          ) {
            if (remote?.id) {
              consumedRemoteKeys.add(`${siteUrl}\0${remote.id}`);
              consumedSitePostIds.add(`${siteUrl}\0${String(remote.id)}`);
            }
            for (const ownedId of collectWechatConsumedIds(cachedBinding)) {
              consumedRemoteKeys.add(`${siteUrl}\0${ownedId}`);
              consumedSitePostIds.add(`${siteUrl}\0${ownedId}`);
            }
            if (isWechat) {
              const targetUrl = String(
                cachedBinding.remoteUrl ?? cachedBinding.publicPath ?? "",
              ).trim();
              if (targetUrl) {
                const matchedPub = siteCtx.remotePosts.find(
                  (p) =>
                    String(p?.id ?? "").startsWith("pub:") &&
                    String(p?.publicPath ?? "").trim() === targetUrl,
                );
                if (matchedPub?.id) {
                  consumedRemoteKeys.add(`${siteUrl}\0${matchedPub.id}`);
                  consumedSitePostIds.add(
                    `${siteUrl}\0${String(matchedPub.id)}`,
                  );
                }
              }
            }
            let cachedSyncState = "synced";
            if (!localFile) {
              cachedSyncState = "remote-only";
            } else if (isWechat) {
              if (isPublishedWechatBinding(cachedBinding)) {
                cachedSyncState = "synced";
              } else {
                const localHash = computeWechatLocalHash({
                  title: localFile.title ?? "",
                  summary: localFile.summary ?? "",
                  body: localFile.body ?? "",
                  bibliography: localFile.bibliography ?? "",
                  citationStyle: localFile.citationStyle ?? "apa",
                  wechatMeta: record.wechatMeta ?? null,
                });
                cachedSyncState =
                  cachedBinding.syncedLocalHash &&
                  cachedBinding.syncedLocalHash === localHash
                    ? "synced"
                    : "modified";
              }
            }
            const cachedRemoteKind = isWechat
              ? (cachedBinding.remoteKind ??
                  (isPublishedWechatBinding(cachedBinding)
                    ? "published"
                    : "draft"))
              : undefined;
            const cachedRemoteUrl =
              isWechat &&
              /^https?:\/\//i.test(
                String(cachedBinding.remoteUrl ?? cachedBinding.publicPath ?? ""),
              )
                ? String(cachedBinding.remoteUrl ?? cachedBinding.publicPath)
                : undefined;
            siteBindings.push({
              siteUrl,
              siteAlias: siteMeta.alias ?? null,
              siteName: siteDisplayName(siteUrl, siteMeta.alias),
              postId: cachedBinding.postId,
              slug: cachedBinding.slug ?? "",
              status: cachedBinding.status ?? "draft",
              ...(cachedBinding.excludeFromRss ? { excludeFromRss: true } : {}),
              publishedAt: cachedBinding.publishedAt ?? null,
              updatedAt: cachedBinding.updatedAt ?? record.updatedAt,
              publicPath: cachedBinding.publicPath ?? "",
              hasDraft: false,
              draftUpdatedAt: null,
              syncState: cachedSyncState,
              ...(cachedRemoteKind ? { remoteKind: cachedRemoteKind } : {}),
              ...(cachedRemoteUrl ? { remoteUrl: cachedRemoteUrl } : {}),
              ...(isWechat && cachedBinding.bundleId
                ? { bundleId: cachedBinding.bundleId }
                : {}),
              ...(isWechat && typeof cachedBinding.articleIndex === "number"
                ? { articleIndex: cachedBinding.articleIndex }
                : {}),
              ...(isWechat && typeof cachedBinding.articleCount === "number"
                ? { articleCount: cachedBinding.articleCount }
                : {}),
              ...(isWechat && cachedBinding.msgId
                ? { msgId: cachedBinding.msgId }
                : {}),
              ...(isWechat && cachedBinding.msgDataId
                ? { msgDataId: cachedBinding.msgDataId }
                : {}),
            });
            continue;
          }
          if (!remote || remote.status === "archived") {
            removePostLinkBinding(linksStore, {
              docId: record.docId,
              siteUrl,
              removeFromTargets: true,
            });
            removedBindingsToPersist.push({ docId: record.docId, siteUrl });
            continue;
          }
          consumedRemoteKeys.add(`${siteUrl}\0${remote.id}`);
          if (remote.id) {
            consumedSitePostIds.add(`${siteUrl}\0${String(remote.id)}`);
          }
          let effectiveRemote = remote;
          let metadataHandledLocally = false;
          let metadataLocalSyncState = "synced";
          if (!isWechat && isMetadataOnlyRemotePost(effectiveRemote)) {
            if (localFile) {
              const isMultiSiteRecord = Object.keys(record.bindings).length > 1;
              const metaCmp = compareLocalAgainstMetadataSummary(
                localFile,
                effectiveRemote,
                {
                  cachedBindingUpdatedAt: cachedBinding.updatedAt,
                  ignoreStatus: isMultiSiteRecord,
                },
              );
              if (metaCmp.needsHydrate) {
                try {
                  effectiveRemote = await siteCtx.client.getPost(
                    effectiveRemote.id,
                  );
                } catch {
                  metadataHandledLocally = true;
                  metadataLocalSyncState = "modified";
                }
              } else {
                metadataHandledLocally = true;
                metadataLocalSyncState = metaCmp.syncState;
              }
            } else {
              metadataHandledLocally = true;
              metadataLocalSyncState = "remote-only";
            }
          }
          const enriched = enrichPost(effectiveRemote);
          const working = metadataHandledLocally && localFile
            ? {
                ...enriched,
                body: localFile.body ?? "",
                bibliography: localFile.bibliography ?? "",
                citationStyle: normalizeCitationStyle(localFile.citationStyle),
                metadataOnly: false,
              }
            : effectiveWorkingPost(enriched);
          let syncState = "synced";
          if (metadataHandledLocally) {
            syncState = metadataLocalSyncState;
          } else if (localFile && isWechat) {
            if (
              enriched.status === "published" ||
              isPublishedWechatBinding(cachedBinding)
            ) {
              syncState = "synced";
            } else {
              const localHash = computeWechatLocalHash({
                title: localFile.title ?? "",
                summary: localFile.summary ?? "",
                body: localFile.body ?? "",
                bibliography: localFile.bibliography ?? "",
                citationStyle: localFile.citationStyle ?? "apa",
                wechatMeta: record.wechatMeta ?? null,
              });
              syncState =
                cachedBinding.syncedLocalHash &&
                cachedBinding.syncedLocalHash === localHash
                  ? "synced"
                  : "modified";
            }
          } else if (localFile) {
            const cachedAiSummary =
              record.enrichment?.summarySource === "ai"
                ? String(record.enrichment.summary ?? "").trim()
                : "";
            const mirroredAiSummary = Boolean(
              cachedAiSummary &&
                cachedAiSummary === String(working.summary ?? "").trim() &&
                (record.enrichment?.baseSummary === undefined ||
                  String(localFile.summary ?? "").trim() ===
                    String(record.enrichment.baseSummary ?? "").trim()),
            );
            const isMultiSiteRecord = Object.keys(record.bindings).length > 1;
            const cmp = computeLocalSyncStateAgainstWorking(
              localFile,
              working,
              generationAtScan(localFile.filePath),
              {
                cachedBindingUpdatedAt: cachedBinding.updatedAt,
                uploadedAssetMap: record.uploadedAssets?.[siteUrl],
                ignoreStatus: isMultiSiteRecord,
                mirroredAiSummary,
              },
            );
            syncState = cmp.syncState;
            if (cmp.needsWriteWorking) {
              if (canFastForwardLocal) {
                try {
                  const wrote = await writeLocalPostFileIfUnchanged(
                    localFile.filePath,
                    working,
                    cmp.generation,
                    { markSynced: true },
                  );
                  syncState = wrote ? "synced" : "modified";
                  if (wrote) {
                    localFile.title = working.title ?? "";
                    localFile.summary = working.summary ?? "";
                    localFile.body = working.body ?? "";
                    localFile.status = working.status ?? "draft";
                    localFile.excludeFromRss = Boolean(working.excludeFromRss);
                    localFile.tags = working.tags ?? [];
                    localFile.publishedAt = working.publishedAt ?? null;
                    localFile.bibliography = working.bibliography ?? "";
                    localFile.citationStyle = working.citationStyle ?? "apa";
                    localFile.updatedAt =
                      working.updatedAt ?? localFile.updatedAt;
                    localFile.syncedHash = computePostSyncHash(working);
                  }
                } catch {
                  syncState = "modified";
                }
              } else if (mirroredAiSummary) {
                try {
                  const wrote = await writeLocalSummaryIfUnchanged({
                    localFilePath: localFile.filePath,
                    summary: working.summary ?? "",
                    previousSummary: localFile.summary ?? "",
                    editGeneration: cmp.generation,
                  });
                  syncState = wrote ? "synced" : "modified";
                  if (wrote) {
                    localFile.summary = working.summary ?? "";
                  }
                } catch {
                  syncState = "modified";
                }
              }
            }
          } else {
            syncState = "remote-only";
          }
          const bindingObj = buildSiteBindingFromRemote(
            siteMeta,
            effectiveRemote,
            syncState,
            false,
          );
          if (isWechat) {
            if (cachedBinding.bundleId) bindingObj.bundleId = cachedBinding.bundleId;
            if (cachedBinding.msgId) bindingObj.msgId = cachedBinding.msgId;
            if (cachedBinding.msgDataId) bindingObj.msgDataId = cachedBinding.msgDataId;
          }
          siteBindings.push(bindingObj);

          const statusOrder = { published: 0, hidden: 1, draft: 2 };
          const score = statusOrder[bindingObj.status] ?? 9;
          if (!primaryEnriched || score < primaryScore) {
            primaryScore = score;
            primaryEnriched = enriched;
            primaryWorking = working;
          }

          const effectiveUpdatedAtBinding = working.updatedAt || bindingObj.updatedAt;
          if (
            cachedBinding.status !== bindingObj.status ||
            Boolean(cachedBinding.excludeFromRss) !==
              Boolean(bindingObj.excludeFromRss) ||
            cachedBinding.slug !== bindingObj.slug ||
            cachedBinding.publicPath !== bindingObj.publicPath ||
            cachedBinding.updatedAt !== effectiveUpdatedAtBinding ||
            cachedBinding.publishedAt !== bindingObj.publishedAt ||
            cachedBinding.remoteKind !== bindingObj.remoteKind ||
            cachedBinding.remoteUrl !== bindingObj.remoteUrl
          ) {
            const updatedEntry = {
              ...cachedBinding,
              slug: bindingObj.slug,
              status: bindingObj.status,
              excludeFromRss: Boolean(bindingObj.excludeFromRss),
              publishedAt: bindingObj.publishedAt,
              publicPath: bindingObj.publicPath,
              updatedAt: effectiveUpdatedAtBinding,
              ...(bindingObj.remoteKind
                ? { remoteKind: bindingObj.remoteKind }
                : {}),
              ...(bindingObj.remoteUrl
                ? { remoteUrl: bindingObj.remoteUrl }
                : {}),
            };
            record.bindings[siteUrl] = updatedEntry;
            updatedBindingsToPersist.push({
              docId: record.docId,
              siteUrl,
              binding: updatedEntry,
            });
          }
        } else {
          if (cachedBinding.postId) {
            consumedSitePostIds.add(
              `${siteUrl}\0${String(cachedBinding.postId)}`,
            );
          }
          const refIso = cachedBinding.lastSyncedAt || cachedBinding.updatedAt;
          const refMs = refIso ? Date.parse(refIso) : 0;
          let offlineSyncState = "remote-only";
          if (localFile) {
            if (isWechat && isPublishedWechatBinding(cachedBinding)) {
              offlineSyncState = "synced";
            } else if (isWechat && cachedBinding.syncedLocalHash) {
              const localHash = computeWechatLocalHash({
                title: localFile.title ?? "",
                summary: localFile.summary ?? "",
                body: localFile.body ?? "",
                bibliography: localFile.bibliography ?? "",
                citationStyle: localFile.citationStyle ?? "apa",
                wechatMeta: record.wechatMeta ?? null,
              });
              offlineSyncState =
                cachedBinding.syncedLocalHash === localHash
                  ? "synced"
                  : "modified";
            } else {
              const localModifiedOffline = Boolean(
                !localOnly &&
                  ((refMs > 0 && (localFile.mtimeMs || 0) > refMs + 2000) ||
                    (!cachedBinding.lastSyncedAt &&
                      localFile.updatedAt &&
                      cachedBinding.updatedAt &&
                      localFile.updatedAt !== cachedBinding.updatedAt)),
              );
              offlineSyncState = localModifiedOffline ? "modified" : "synced";
            }
          }
          const offlineRemoteKind = isWechat
            ? (cachedBinding.remoteKind ??
                (isPublishedWechatBinding(cachedBinding)
                  ? "published"
                  : "draft"))
            : undefined;
          const offlineRemoteUrl =
            isWechat &&
            /^https?:\/\//i.test(
              String(cachedBinding.remoteUrl ?? cachedBinding.publicPath ?? ""),
            )
              ? String(cachedBinding.remoteUrl ?? cachedBinding.publicPath)
              : undefined;
          siteBindings.push({
            siteUrl,
            siteAlias: siteMeta.alias ?? null,
            siteName: siteDisplayName(siteUrl, siteMeta.alias),
            postId: cachedBinding.postId,
            slug: cachedBinding.slug ?? "",
            status: cachedBinding.status ?? "draft",
            ...(cachedBinding.excludeFromRss ? { excludeFromRss: true } : {}),
            publishedAt: cachedBinding.publishedAt ?? null,
            updatedAt: cachedBinding.updatedAt ?? record.updatedAt,
            publicPath: cachedBinding.publicPath ?? "",
            hasDraft: false,
            draftUpdatedAt: null,
            syncState: offlineSyncState,
            ...(offlineRemoteKind ? { remoteKind: offlineRemoteKind } : {}),
            ...(offlineRemoteUrl ? { remoteUrl: offlineRemoteUrl } : {}),
            ...(isWechat && cachedBinding.bundleId
              ? { bundleId: cachedBinding.bundleId }
              : {}),
            ...(isWechat && typeof cachedBinding.articleIndex === "number"
              ? { articleIndex: cachedBinding.articleIndex }
              : {}),
            ...(isWechat && typeof cachedBinding.articleCount === "number"
              ? { articleCount: cachedBinding.articleCount }
              : {}),
            ...(isWechat && cachedBinding.msgId
              ? { msgId: cachedBinding.msgId }
              : {}),
            ...(isWechat && cachedBinding.msgDataId
              ? { msgDataId: cachedBinding.msgDataId }
              : {}),
            offline: true,
          });
        }
      }

      // Discover matching posts on other online sites sharing this record's canonical slug
      const recordSlug = pickCanonicalSlug(record, [
        localFile?.slug,
        ...siteBindings
          .filter((b) => !isWechatSiteUrl(b.siteUrl))
          .map((b) => b.slug),
      ]);
      if (recordSlug) {
        for (const [siteUrl, siteCtx] of siteResults.entries()) {
          if (isWechatSiteUrl(siteUrl)) continue;
          if (!siteCtx.remoteOk) continue;
          if (
            Object.hasOwn(record.bindings ?? {}, siteUrl) ||
            siteBindings.some((b) => b.siteUrl === siteUrl)
          ) {
            continue;
          }
          const discovered = remoteBySlugBySite.get(siteUrl)?.get(recordSlug);
          if (
            !discovered ||
            (discovered.id &&
              (consumedRemoteKeys.has(`${siteUrl}\0${discovered.id}`) ||
                isRecentlyArchivedSince(
                  siteUrl,
                  discovered.id,
                  siteCtx.fetchedAtMs,
                )))
          ) {
            continue;
          }
          if (discovered.id) {
            consumedRemoteKeys.add(`${siteUrl}\0${discovered.id}`);
            consumedSitePostIds.add(`${siteUrl}\0${String(discovered.id)}`);
          }
          const enriched = enrichPost(discovered);
          const working = effectiveWorkingPost(enriched);
          let syncState = "remote-only";
          if (localFile) {
            syncState = computeLocalSyncStateAgainstWorking(
              localFile,
              working,
              generationAtScan(localFile.filePath),
              {
                uploadedAssetMap: record.uploadedAssets?.[siteUrl],
                ignoreStatus: true,
              },
            ).syncState;
          }
          const siteMeta = sitesByUrl.get(siteUrl) ?? {
            url: siteUrl,
            alias: null,
          };
          const bindingObj = buildSiteBindingFromRemote(
            siteMeta,
            discovered,
            syncState,
            false,
          );
          siteBindings.push(bindingObj);

          const statusOrder = { published: 0, hidden: 1, draft: 2 };
          const score = statusOrder[bindingObj.status] ?? 9;
          if (!primaryEnriched || score < primaryScore) {
            primaryScore = score;
            primaryEnriched = enriched;
            primaryWorking = working;
          }

          const discoveredEntry = {
            postId: String(enriched.id),
            slug: enriched.slug,
            status: enriched.status,
            excludeFromRss: Boolean(enriched.excludeFromRss),
            publishedAt: enriched.publishedAt ?? null,
            publicPath: enriched.publicPath ?? "",
            updatedAt: working.updatedAt || enriched.updatedAt,
            lastSyncedAt: new Date().toISOString(),
          };
          record.bindings[siteUrl] = discoveredEntry;
          healedBindingsToPersist.push({
            docId: record.docId,
            siteUrl,
            binding: discoveredEntry,
          });
        }
      }

      if (!localFile && siteBindings.length === 0) {
        deletePostLinkRecord(linksStore, { docId: record.docId });
        deletedDocIds.add(record.docId);
        continue;
      }

      if (localFile) {
        consumedLocalPaths.add(path.resolve(localFile.filePath));
      }

      const effectiveBody = shouldPreferLocalContent({
        localFile,
        siteBindings,
        isWechatFn: isWechatSiteUrl,
      })
        ? (localFile.body ?? "")
        : (primaryWorking?.body ?? localFile?.body ?? "");

      let hasPendingLocalImages = false;
      if (siteBindings.length > 0 && effectiveBody) {
        const checkDir = localFile
          ? path.dirname(localFile.filePath)
          : localWorkspaceDir;
        for (const b of siteBindings) {
          if (isWechatSiteUrl(b.siteUrl)) continue;
          const bodyForSite = applyAssetMapToBody(
            effectiveBody,
            record.uploadedAssets?.[b.siteUrl],
          );
          if (
            await hasExistingLocalImages(
              bodyForSite,
              checkDir,
              getSiteAssetCache(b.siteUrl),
            )
          ) {
            hasPendingLocalImages = true;
            break;
          }
        }
      }

      merged.push(
        buildAggregatedItemFromRecord({
          record,
          localFile,
          siteBindings,
          primaryEnriched,
          primaryWorking,
          hasPendingLocalImages,
        }),
      );
    }

    if (pendingBundleStatusUpdates.size > 0) {
      const bundlesPath = defaultWechatBundlesPath(process.env);
      await mutateWechatBundles((bStore, markDirty) => {
        for (const upd of pendingBundleStatusUpdates.values()) {
          const bRec =
            (upd.bundleId ? findWechatBundleById(bStore, upd.bundleId) : null) ??
            findWechatBundleByPublishId(bStore, upd.siteUrl, upd.publishId);
          if (!bRec) continue;
          if (applyPublishStatusToWechatBundle(bRec, upd.publishStatus)) {
            markDirty();
          }
        }
      }, bundlesPath);
    }

    if (
      deletedDocIds.size > 0 ||
      removedBindingsToPersist.length > 0 ||
      healedBindingsToPersist.length > 0 ||
      updatedBindingsToPersist.length > 0
    ) {
      await mutatePostLinks((latestStore, markDirty) => {
        for (const docId of deletedDocIds) {
          if (deletePostLinkRecord(latestStore, { docId })) markDirty();
        }
        for (const rem of removedBindingsToPersist) {
          if (
            removePostLinkBinding(latestStore, {
              docId: rem.docId,
              siteUrl: rem.siteUrl,
              removeFromTargets: rem.removeFromTargets ?? true,
            })
          ) {
            markDirty();
          }
        }
        for (const heal of healedBindingsToPersist) {
          const rec = findPostLinkByDocId(latestStore, heal.docId);
          if (rec && !rec.bindings?.[heal.siteUrl]) {
            upsertPostLinkBinding(latestStore, {
              docId: rec.docId,
              siteUrl: heal.siteUrl,
              binding: heal.binding,
              addToTargets: true,
            });
            markDirty();
          }
        }
        for (const upd of updatedBindingsToPersist) {
          const rec = findPostLinkByDocId(latestStore, upd.docId);
          if (
            rec &&
            rec.bindings?.[upd.siteUrl]?.postId ===
              (upd.previousPostId ?? upd.binding.postId)
          ) {
            rec.bindings[upd.siteUrl] = {
              ...rec.bindings[upd.siteUrl],
              ...upd.binding,
            };
            if (
              upd.binding.remoteKind === "draft" &&
              !isPublishedWechatPostId(upd.binding.postId)
            ) {
              delete rec.bindings[upd.siteUrl].sourceDraftId;
              delete rec.bindings[upd.siteUrl].remoteUrl;
            }
            rec.updatedAt = new Date().toISOString();
            markDirty();
          }
        }
      }, linksPath);
    }

    // Auto-merge unlinked remote posts across online sites that share the same canonical slug
    /** @type {Array<{ siteUrl: string, remote: any }>} */
    const unconsumedRemoteEntries = [];
    for (const siteCtx of siteResults.values()) {
      if (!siteCtx.remoteOk) continue;
      const siteUrl = siteCtx.site.url;
      if (isWechatSiteUrl(siteUrl)) continue;
      for (const remote of visibleRemoteBySite.get(siteUrl) ?? []) {
        if (
          remote.id &&
          (consumedRemoteKeys.has(`${siteUrl}\0${remote.id}`) ||
            isRecentlyArchivedSince(siteUrl, remote.id, siteCtx.fetchedAtMs))
        ) {
          continue;
        }
        unconsumedRemoteEntries.push({ siteUrl, remote });
      }
    }
    const slugMergedGroups = groupUnlinkedRemotePostsBySlug(
      unconsumedRemoteEntries,
    );
    if (slugMergedGroups.length > 0) {
      const localUsedNames = new Set(localDirPosts.map((l) => l.filename));
      /** @type {Array<{ slug: string, localFilePath: string, targetSites: string[], bindings: Array<{ siteUrl: string, binding: any }> }>} */
      const newRecordsToPersist = [];

      for (const group of slugMergedGroups) {
        const sharedSlug = group.slug;
        const statusOrder = { published: 0, hidden: 1, draft: 2 };
        const enrichedEntries = group.entries.map((e) => {
          if (e.remote.id) {
            consumedRemoteKeys.add(`${e.siteUrl}\0${e.remote.id}`);
            consumedSitePostIds.add(`${e.siteUrl}\0${String(e.remote.id)}`);
          }
          const enriched = enrichPost(e.remote);
          const working = effectiveWorkingPost(enriched);
          const updatedMs = working.updatedAt
            ? Date.parse(working.updatedAt)
            : 0;
          return {
            siteUrl: e.siteUrl,
            remote: e.remote,
            enriched,
            working,
            score: statusOrder[enriched.status] ?? 9,
            updatedMs: Number.isNaN(updatedMs) ? 0 : updatedMs,
          };
        });

        const primaryEntry = [...enrichedEntries].sort(
          (a, b) => a.score - b.score,
        )[0];
        const seedEntry = [...enrichedEntries].sort((a, b) => {
          if (b.updatedMs !== a.updatedMs) return b.updatedMs - a.updatedMs;
          return a.score - b.score;
        })[0];

        // Consume any existing unlinked site-workspace mirror files matching posts in this group
        /** @type {Array<{ siteUrl: string, local: any }>} */
        const matchedSiteLocals = [];
        for (const entry of enrichedEntries) {
          const siteLocals = activeSiteLocals.get(entry.siteUrl) ?? [];
          for (const local of siteLocals) {
            const resolvedLocal = path.resolve(local.filePath);
            if (consumedLocalPaths.has(resolvedLocal)) continue;
            const matchesId =
              Boolean(entry.remote.id && local.id) &&
              String(local.id) === String(entry.remote.id);
            const matchesSlug =
              Boolean(local.slug) &&
              normalizeSharedSlug(local.slug) === sharedSlug;
            if (matchesId || matchesSlug) {
              consumedLocalPaths.add(resolvedLocal);
              matchedSiteLocals.push({ siteUrl: entry.siteUrl, local });
            }
          }
        }

        // Reuse an unconsumed local workspace file with the matching slug if one exists
        const existingLocalWorkspaceMatch = localDirPosts.find(
          (l) =>
            !consumedLocalPaths.has(path.resolve(l.filePath)) &&
            normalizeSharedSlug(l.slug) === sharedSlug,
        );
        let localFile = null;
        if (existingLocalWorkspaceMatch) {
          consumedLocalPaths.add(
            path.resolve(existingLocalWorkspaceMatch.filePath),
          );
          localFile = existingLocalWorkspaceMatch;
        } else if (matchedSiteLocals.length > 0) {
          const preferredLocal =
            matchedSiteLocals.find((m) => m.siteUrl === seedEntry.siteUrl) ??
            matchedSiteLocals[0];
          localFile = preferredLocal?.local ?? null;
        } else {
          if (seedEntry.enriched.metadataOnly && seedEntry.remote?.id) {
            const seedCtx = siteResults.get(seedEntry.siteUrl);
            if (seedCtx?.remoteOk) {
              try {
                const hydratedSeed = await seedCtx.client.getPost(
                  seedEntry.remote.id,
                );
                seedEntry.enriched = enrichPost(hydratedSeed);
                seedEntry.working = effectiveWorkingPost(seedEntry.enriched);
              } catch {
                // Keep remote-only if hydrating seed post fails
              }
            }
          }
          if (!seedEntry.enriched.metadataOnly) {
            try {
              const targetPath = buildSafePullPath(
                localWorkspaceDir,
                { slug: sharedSlug, title: seedEntry.working.title || "post" },
                localUsedNames,
              );
              await writeLocalPostFile(
                targetPath,
                {
                  title: seedEntry.working.title ?? "",
                  summary: seedEntry.working.summary ?? "",
                  body: seedEntry.working.body ?? "",
                  status: seedEntry.working.status ?? "draft",
                  tags: seedEntry.working.tags ?? [],
                  publishedAt: seedEntry.working.publishedAt ?? null,
                  bibliography: seedEntry.working.bibliography ?? "",
                  citationStyle: normalizeCitationStyle(
                    seedEntry.working.citationStyle,
                  ),
                  updatedAt: seedEntry.working.updatedAt,
                },
                { markSynced: true },
              );
              consumedLocalPaths.add(path.resolve(targetPath));
              const extracted = await readLocalPostFile(targetPath);
              localFile = {
                filePath: targetPath,
                filename: path.basename(targetPath),
                ...extracted,
              };
            } catch {
              // Keep remote-only if creating shared local mirror fails
            }
          }
        }

        /** @type {any[]} */
        const siteBindings = [];
        const bindingsRecord = {};
        const bindingsToSave = [];
        for (const entry of enrichedEntries) {
          const siteMeta = sitesByUrl.get(entry.siteUrl) ?? {
            url: entry.siteUrl,
            alias: null,
          };
          let syncState = "remote-only";
          if (localFile) {
            syncState = computeLocalSyncStateAgainstWorking(
              localFile,
              entry.working,
              generationAtScan(localFile.filePath),
              { ignoreStatus: true },
            ).syncState;
          }
          const bindingObj = buildSiteBindingFromRemote(
            siteMeta,
            entry.remote,
            syncState,
            false,
          );
          siteBindings.push(bindingObj);
          const bindingEntry = {
            postId: String(entry.enriched.id),
            slug: entry.enriched.slug,
            status: entry.enriched.status,
            excludeFromRss: Boolean(entry.enriched.excludeFromRss),
            publishedAt: entry.enriched.publishedAt ?? null,
            publicPath: entry.enriched.publicPath ?? "",
            updatedAt: entry.working.updatedAt || entry.enriched.updatedAt,
            lastSyncedAt: new Date().toISOString(),
          };
          bindingsRecord[entry.siteUrl] = bindingEntry;
          bindingsToSave.push({ siteUrl: entry.siteUrl, binding: bindingEntry });
        }

        const targetSites = enrichedEntries.map((e) => e.siteUrl);
        const existingRec = findPostLinkBySlug(linksStore, sharedSlug);
        const persistedDocId =
          existingRec?.docId ?? `doc_${sharedSlug}`;
        const syntheticRecord = {
          docId: persistedDocId,
          slug: sharedSlug,
          localFilePath: localFile?.filePath ?? "",
          targetSites,
          bindings: bindingsRecord,
          updatedAt: new Date().toISOString(),
        };
        if (localFile?.filePath) {
          newRecordsToPersist.push({
            slug: sharedSlug,
            localFilePath: localFile.filePath,
            targetSites,
            bindings: bindingsToSave,
          });
        }
        merged.push(
          buildAggregatedItemFromRecord({
            record: syntheticRecord,
            localFile,
            siteBindings,
            primaryEnriched: primaryEntry.enriched,
            primaryWorking: primaryEntry.working,
            hasPendingLocalImages: false,
          }),
        );
      }

      if (newRecordsToPersist.length > 0) {
        await mutatePostLinks((latestStore, markDirty) => {
          for (const nr of newRecordsToPersist) {
            const rec = findOrCreatePostLinkRecord(latestStore, {
              docId: findPostLinkBySlug(latestStore, nr.slug)?.docId ?? null,
              localFilePath: nr.localFilePath,
              existingBindings: nr.bindings.map((b) => ({
                siteUrl: b.siteUrl,
                postId: b.binding.postId,
              })),
            });
            rec.localFilePath = path.resolve(nr.localFilePath);
            rec.slug = nr.slug;
            for (const b of nr.bindings) {
              upsertPostLinkBinding(latestStore, {
                docId: rec.docId,
                localFilePath: nr.localFilePath,
                siteUrl: b.siteUrl,
                binding: b.binding,
                addToTargets: true,
              });
            }
            markDirty();
          }
        }, linksPath);
      }
    }

    // Pass 2: Unlinked remote posts per site (auto-mirrored into each site's workspace, except WeChat)
    for (const siteCtx of siteResults.values()) {
      const siteUrl = siteCtx.site.url;
      const visibleRemotePosts = visibleRemoteBySite.get(siteUrl) ?? [];
      if (isWechatSiteUrl(siteUrl)) {
        for (const remote of visibleRemotePosts) {
          if (
            remote.id &&
            (consumedRemoteKeys.has(`${siteUrl}\0${remote.id}`) ||
              isRecentlyArchivedSince(siteUrl, remote.id, siteCtx.fetchedAtMs))
          ) {
            continue;
          }
          if (remote.id) {
            consumedSitePostIds.add(`${siteUrl}\0${String(remote.id)}`);
          }
          const enriched = enrichPost(remote);
          const working = effectiveWorkingPost(enriched);
          const binding = buildSiteBindingFromRemote(
            siteCtx.site,
            remote,
            "remote-only",
            false,
          );
          merged.push({
            ...enriched,
            docId: null,
            siteUrl,
            targetSites: [siteUrl],
            siteBindings: [binding],
            title: working.title,
            summary: working.summary ?? "",
            body: working.body ?? "",
            tags: working.tags ?? [],
            bibliography: "",
            citationStyle: normalizeCitationStyle(working.citationStyle),
            draft: null,
            hasDraft: false,
            draftUpdatedAt: null,
            updatedAt: working.updatedAt,
            publishedAt: enriched.publishedAt,
            key: `site:${siteUrl}::${remote.id ?? remote.slug}`,
            localFilePath: null,
            localFilename: null,
            syncState: "remote-only",
            hasPendingLocalImages: false,
            metadataOnly: Boolean(remote.metadataOnly),
            wechatMeta: enriched.wechatMeta ?? null,
          });
        }
        continue;
      }
      const locals = activeSiteLocals.get(siteUrl) ?? [];
      const unconsumedLocals = locals.filter(
        (l) => !consumedLocalPaths.has(path.resolve(l.filePath)),
      );
      const localIndex = indexSiteLocalsByIdAndSlug(unconsumedLocals);
      const usedNames = new Set(locals.map((l) => l.filename));
      const siteCache = getSiteAssetCache(siteUrl);

      const siteItems = await Promise.all(
        visibleRemotePosts.map(async (remote) => {
          if (
            remote.id &&
            (consumedRemoteKeys.has(`${siteUrl}\0${remote.id}`) ||
              isRecentlyArchivedSince(siteUrl, remote.id, siteCtx.fetchedAtMs))
          ) {
            return null;
          }
          if (remote.id) {
            consumedSitePostIds.add(`${siteUrl}\0${String(remote.id)}`);
          }
          const { canonical: existingLocal, allMatches } =
            matchSiteLocalsForRemote(localIndex, remote, consumedLocalPaths);
          for (const match of allMatches) {
            consumedLocalPaths.add(path.resolve(match.filePath));
          }

          let effectiveRemote = remote;
          let metadataHandledLocally = false;
          let metadataSyncState = "synced";
          if (isMetadataOnlyRemotePost(effectiveRemote)) {
            if (existingLocal) {
              const lastMutationMs =
                lastRemoteMutationMsByPost.get(
                  `${siteUrl}\0${String(effectiveRemote.id)}`,
                ) ?? 0;
              if (
                lastMutationMs > 0 &&
                lastMutationMs > (siteCtx.fetchedAtMs ?? 0)
              ) {
                metadataHandledLocally = true;
                metadataSyncState = "synced";
              } else {
                const metaCmp = compareLocalAgainstMetadataSummary(
                  existingLocal,
                  effectiveRemote,
                );
                if (metaCmp.needsHydrate) {
                  try {
                    effectiveRemote = await siteCtx.client.getPost(
                      effectiveRemote.id,
                    );
                  } catch {
                    metadataHandledLocally = true;
                    metadataSyncState = "modified";
                  }
                } else {
                  metadataHandledLocally = true;
                  metadataSyncState = metaCmp.syncState;
                }
              }
            } else {
              metadataHandledLocally = true;
              metadataSyncState = "remote-only";
            }
          }

          const enriched = enrichPost(effectiveRemote);
          const working =
            metadataHandledLocally && existingLocal
              ? {
                  ...enriched,
                  body: existingLocal.body ?? "",
                  bibliography: existingLocal.bibliography ?? "",
                  citationStyle: normalizeCitationStyle(
                    existingLocal.citationStyle,
                  ),
                  metadataOnly: false,
                }
              : effectiveWorkingPost(enriched);

          let localFilePath = existingLocal?.filePath ?? null;
          let localFilename = existingLocal?.filename ?? null;
          let syncState = "remote-only";

          if (metadataHandledLocally) {
            syncState = metadataSyncState;
          } else if (existingLocal) {
            const cmp = computeLocalSyncStateAgainstWorking(
              existingLocal,
              working,
              generationAtScan(existingLocal.filePath),
            );
            syncState = cmp.syncState;
            if (cmp.needsWriteWorking) {
              try {
                const wrote = await writeLocalPostFileIfUnchanged(
                  existingLocal.filePath,
                  working,
                  cmp.generation,
                  { markSynced: true },
                );
                syncState = wrote ? "synced" : "modified";
              } catch {
                syncState = "modified";
              }
            }
          } else if (!enriched.metadataOnly) {
            try {
              const targetPath = buildSafePullPath(
                siteCtx.workspaceDir,
                working,
                usedNames,
              );
              await writeLocalPostFile(targetPath, working, {
                markSynced: true,
              });
              localFilePath = targetPath;
              localFilename = path.basename(targetPath);
              consumedLocalPaths.add(path.resolve(targetPath));
              syncState = "synced";
            } catch {
              // Keep remote-only if automatic mirror fails
            }
          }

          let effectiveUpdatedAt = working.updatedAt;
          if (existingLocal && syncState === "modified") {
            const remoteMs = working.updatedAt
              ? Date.parse(working.updatedAt)
              : 0;
            const localUpdatedMs = existingLocal.updatedAt
              ? Date.parse(existingLocal.updatedAt)
              : 0;
            const newestMs = Math.max(
              Number.isNaN(remoteMs) ? 0 : remoteMs,
              Number.isNaN(localUpdatedMs) ? 0 : localUpdatedMs,
              existingLocal.mtimeMs || 0,
            );
            if (newestMs > 0) {
              effectiveUpdatedAt = new Date(newestMs).toISOString();
            }
          }

          const hasDraft = Boolean(
            isLivePostStatus(enriched.status) &&
              (enriched.draft ||
                enriched.hasDraft === true ||
                syncState === "modified"),
          );
          const draftUpdatedAt = isLivePostStatus(enriched.status)
            ? (enriched.draft?.updatedAt ??
              enriched.draftUpdatedAt ??
              (hasDraft ? effectiveUpdatedAt : null))
            : null;
          const effectiveBody =
            syncState === "modified" || (metadataHandledLocally && existingLocal)
              ? (existingLocal?.body ?? working.body)
              : working.body;
          const hasPendingLocalImages = await hasExistingLocalImages(
            effectiveBody,
            localFilePath ? path.dirname(localFilePath) : siteCtx.workspaceDir,
            siteCache,
          );
          const binding = buildSiteBindingFromRemote(
            siteCtx.site,
            effectiveRemote,
            syncState,
            false,
          );

          return {
            ...enriched,
            docId: null,
            siteUrl,
            targetSites: [siteUrl],
            siteBindings: [binding],
            title:
              syncState === "modified"
                ? (existingLocal?.title ?? working.title)
                : working.title,
            summary:
              syncState === "modified"
                ? (existingLocal?.summary ?? working.summary ?? "")
                : (working.summary ?? ""),
            body: effectiveBody,
            tags:
              syncState === "modified"
                ? (existingLocal?.tags ?? working.tags)
                : working.tags,
            bibliography:
              syncState === "modified" || (metadataHandledLocally && existingLocal)
                ? (existingLocal?.bibliography ?? working.bibliography ?? "")
                : (working.bibliography ?? ""),
            citationStyle: normalizeCitationStyle(
              syncState === "modified" || (metadataHandledLocally && existingLocal)
                ? (existingLocal?.citationStyle ?? working.citationStyle)
                : working.citationStyle,
            ),
            draft: enriched.draft ?? null,
            hasDraft,
            draftUpdatedAt,
            updatedAt: effectiveUpdatedAt,
            publishedAt: enriched.publishedAt,
            key: `site:${siteUrl}::${effectiveRemote.id ?? effectiveRemote.slug}`,
            localFilePath,
            localFilename,
            syncState,
            hasPendingLocalImages,
            metadataOnly: Boolean(metadataHandledLocally && !existingLocal),
          };
        }),
      );
      for (const item of siteItems) {
        if (item) merged.push(item);
      }
    }

    // Pass 3: Unconsumed local drafts (both unbound localWorkspaceDir and offline site workspaces)
    for (const local of localDirPosts) {
      if (consumedLocalPaths.has(path.resolve(local.filePath))) continue;
      consumedLocalPaths.add(path.resolve(local.filePath));
      const localUpdatedMs = local.updatedAt ? Date.parse(local.updatedAt) : 0;
      const newestLocalMs = Math.max(
        Number.isNaN(localUpdatedMs) ? 0 : localUpdatedMs,
        local.mtimeMs || 0,
      );
      merged.unshift({
        id: local.id,
        docId: null,
        siteUrl: null,
        targetSites: [],
        siteBindings: [],
        slug: local.slug ?? local.filename.replace(/\.md$/i, ""),
        title: local.title ?? "",
        summary: local.summary ?? "",
        body: local.body ?? "",
        status: local.status ?? "draft",
        excludeFromRss: Boolean(local.excludeFromRss),
        tags: local.tags ?? [],
        bibliography: local.bibliography ?? "",
        citationStyle: normalizeCitationStyle(local.citationStyle),
        publishedAt: local.publishedAt ?? null,
        updatedAt: new Date(newestLocalMs || Date.now()).toISOString(),
        translationStatus: "missing",
        publicPath: "",
        key: `local:${local.filePath}`,
        localFilePath: local.filePath,
        localFilename: local.filename,
        syncState: "local-only",
        hasPendingLocalImages: false,
        parseError: local.parseError,
      });
    }

    for (const [siteUrl, locals] of activeSiteLocals.entries()) {
      const siteMeta = sitesByUrl.get(siteUrl) ?? { url: siteUrl, alias: null };
      const siteCache = getSiteAssetCache(siteUrl);
      const { canonicalLocals, suppressedDuplicates } =
        deduplicateUnconsumedSiteLocals(locals, {
          consumedLocalPaths,
          consumedSitePostIds,
          siteUrl,
        });
      for (const dup of suppressedDuplicates) {
        consumedLocalPaths.add(path.resolve(dup.filePath));
      }
      for (const local of canonicalLocals) {
        if (consumedLocalPaths.has(path.resolve(local.filePath))) continue;
        consumedLocalPaths.add(path.resolve(local.filePath));
        const localUpdatedMs = local.updatedAt
          ? Date.parse(local.updatedAt)
          : 0;
        const newestLocalMs = Math.max(
          Number.isNaN(localUpdatedMs) ? 0 : localUpdatedMs,
          local.mtimeMs || 0,
        );
        const hasPendingLocalImages = await hasExistingLocalImages(
          local.body ?? "",
          path.dirname(local.filePath),
          siteCache,
        );
        const hasOfflineLocalEdits = Boolean(
          local.id &&
            ((localUpdatedMs > 0 &&
              (local.mtimeMs || 0) > localUpdatedMs + 2000) ||
              hasPendingLocalImages),
        );
        const offlineSyncState = !local.id
          ? "local-only"
          : hasOfflineLocalEdits && !localOnly
            ? "modified"
            : "synced";
        const offlineBindings = local.id
          ? [
              {
                siteUrl,
                siteAlias: siteMeta.alias ?? null,
                siteName: siteDisplayName(siteUrl, siteMeta.alias),
                postId: local.id,
                slug: local.slug ?? local.filename.replace(/\.md$/i, ""),
                status: local.status ?? "draft",
                publishedAt: local.publishedAt ?? null,
                updatedAt: new Date(newestLocalMs || Date.now()).toISOString(),
                publicPath: isLivePostStatus(local.status)
                  ? publicPostPath({
                      id: local.id,
                      slug: local.slug,
                      title: local.title ?? "draft",
                    })
                  : "",
                hasDraft: false,
                draftUpdatedAt: null,
                syncState: offlineSyncState,
                offline: true,
              },
            ]
          : [];
        merged.unshift({
          id: local.id,
          docId: null,
          siteUrl,
          targetSites: [siteUrl],
          siteBindings: offlineBindings,
          slug: local.slug ?? local.filename.replace(/\.md$/i, ""),
          title: local.title ?? "",
          summary: local.summary ?? "",
          body: local.body ?? "",
          status: local.status ?? "draft",
          tags: local.tags ?? [],
          bibliography: local.bibliography ?? "",
          citationStyle: normalizeCitationStyle(local.citationStyle),
          publishedAt: local.publishedAt ?? null,
          updatedAt: new Date(newestLocalMs || Date.now()).toISOString(),
          translationStatus: "missing",
          publicPath: isLivePostStatus(local.status)
            ? publicPostPath({
                id: local.id,
                slug: local.slug,
                title: local.title ?? "draft",
              })
            : "",
          key: `local:${local.filePath}`,
          localFilePath: local.filePath,
          localFilename: local.filename,
          syncState: offlineSyncState,
          hasPendingLocalImages,
          parseError: local.parseError,
        });
      }
    }

    if (!localOnly && pendingCleanupAssetPaths.size > 0) {
      await runWithDraftSyncLock(async () => {
        await flushPendingAssetCleanup(localWorkspaceDir);
        for (const wsDir of workspaceDirBySite.values()) {
          await flushPendingAssetCleanup(wsDir);
        }
      });
    }

    const siteStatuses = [...siteResults.values()].map((s) => ({
      url: s.site.url,
      alias: s.site.alias ?? null,
      name: siteDisplayName(s.site.url, s.site.alias),
      authenticated: !s.authInvalid,
      authInvalid: s.authInvalid,
      remoteOk: s.remoteOk,
      remoteError: s.remoteError,
      postsEnabled: true,
    }));
    const allOk =
      localOnly ||
      siteStatuses.length === 0 ||
      siteStatuses.every((s) => s.remoteOk);
    const anyAuthInvalid = siteStatuses.some((s) => s.authInvalid);
    const firstError =
      siteStatuses.find((s) => s.remoteError)?.remoteError ?? null;

    return {
      items: merged,
      localOnly,
      remoteOk: allOk,
      authenticated: authedPostSites.length > 0,
      authInvalid: anyAuthInvalid,
      remoteError: firstError,
      siteStatuses,
      workspaceDir: localWorkspaceDir,
    };
  }

  ipcMain.handle("posts:list", async (_event, options) => {
    if (options?.localOnly) {
      return executeListPosts(options);
    }
    if (options?.forceRefresh) {
      if (inFlightFullPostsListPromise) {
        await inFlightFullPostsListPromise.catch(() => {});
      }
      blogRemoteListCache.clear();
      const freshRun = executeListPosts(options).finally(() => {
        if (inFlightFullPostsListPromise === freshRun) {
          inFlightFullPostsListPromise = null;
        }
      });
      inFlightFullPostsListPromise = freshRun;
      return freshRun;
    }
    if (inFlightFullPostsListPromise) {
      return inFlightFullPostsListPromise;
    }
    const run = executeListPosts(options).finally(() => {
      if (inFlightFullPostsListPromise === run) {
        inFlightFullPostsListPromise = null;
      }
    });
    inFlightFullPostsListPromise = run;
    return run;
  });

  ipcMain.handle("posts:get", async (_event, input) => {
    const id = typeof input === "string" ? input : String(input?.id ?? "");
    const siteUrl =
      input && typeof input === "object" && input.siteUrl
        ? String(input.siteUrl)
        : undefined;
    try {
      return await runAuthedForSite(siteUrl, async ({ conn, client }) => {
        const enriched = enrichPost(await client.getPost(id));
        const working = effectiveWorkingPost(enriched);
        const binding = buildSiteBindingFromRemote(
          { url: conn.baseUrl, alias: conn.siteAlias ?? null },
          enriched,
          "synced",
          false,
        );
        return {
          ...enriched,
          siteUrl: conn.baseUrl,
          targetSites: [conn.baseUrl],
          siteBindings: [binding],
          title: working.title,
          summary: working.summary ?? "",
          body: working.body,
          tags: working.tags,
          bibliography: working.bibliography ?? "",
          citationStyle: normalizeCitationStyle(working.citationStyle),
          draft: enriched.draft ?? null,
          hasDraft: Boolean(isLivePostStatus(enriched.status) && enriched.draft),
          draftUpdatedAt: enriched.draft?.updatedAt ?? null,
          metadataOnly: false,
          wechatMeta: enriched.wechatMeta ?? null,
        };
      });
    } catch (error) {
      if (isNetworkFailure(error)) {
        return null;
      }
      throw error;
    }
  });

  ipcMain.handle("posts:setTargets", async (_event, input) => {
    const targetSites = Array.isArray(input?.targetSites)
      ? input.targetSites
      : [];
    const safePath = input?.localFilePath
      ? await assertPathInWorkspaceRoot(input.localFilePath)
      : null;
    const inputExistingBindings = Array.isArray(input?.existingBindings)
      ? [...input.existingBindings]
      : [];
    if (safePath) {
      const ownerSiteUrl = await findOwnerSiteForLocalPath(safePath);
      if (
        ownerSiteUrl &&
        !inputExistingBindings.some(
          (b) => normalizeBaseUrlSafe(b?.siteUrl) === ownerSiteUrl,
        )
      ) {
        try {
          const onDisk = extractPostFromMarkdown(await readFile(safePath, "utf8"));
          if (onDisk.id) {
            inputExistingBindings.push({
              siteUrl: ownerSiteUrl,
              postId: String(onDisk.id),
              slug: onDisk.slug,
              status: onDisk.status,
              publishedAt: onDisk.publishedAt ?? null,
              updatedAt: onDisk.updatedAt,
            });
          }
        } catch {
          // Ignore unreadable file
        }
      }
    }
    const linksPath = defaultPostLinksPath(process.env);
    return mutatePostLinks((linksStore, markDirty) => {
      const record = findOrCreatePostLinkRecord(linksStore, {
        docId: input?.docId ? String(input.docId) : null,
        localFilePath: safePath,
        existingBindings: inputExistingBindings,
      });
      if (safePath) {
        record.localFilePath = path.resolve(safePath);
      }
      seedExistingBindingsIntoRecord(linksStore, record, inputExistingBindings);
      setPostLinkTargets(linksStore, {
        docId: record.docId,
        localFilePath: safePath,
        targetSites,
        preserveBoundSites: true,
      });
      markDirty();
      return {
        docId: record.docId,
        localFilePath: record.localFilePath || safePath,
        targetSites: record.targetSites,
      };
    }, linksPath);
  });

  ipcMain.handle("posts:publishMulti", async (_event, input) => {
    return runWithDraftSyncLock(async () => {
      const localWorkspaceDir = await getLocalWorkspaceDir();
      await mkdir(localWorkspaceDir, { recursive: true });

      const rawSiteUrls = Array.isArray(input?.siteUrls) ? input.siteUrls : [];
      const uniqueSiteUrls = [];
      const seenUrls = new Set();
      for (const raw of rawSiteUrls) {
        const norm = normalizeBaseUrlSafe(raw);
        if (norm && !seenUrls.has(norm)) {
          seenUrls.add(norm);
          uniqueSiteUrls.push(norm);
        }
      }
      if (uniqueSiteUrls.length === 0) {
        throw new Error(mT("err.selectAtLeastOneSite"));
      }

      const validatedLocalPath = input?.localFilePath
        ? await assertPathInWorkspaceRoot(input.localFilePath)
        : null;
      const targetLocalPath =
        validatedLocalPath ||
        buildSafePullPath(
          localWorkspaceDir,
          { title: String(input?.title ?? "post") || "post" },
          await listUsedFilenames(localWorkspaceDir),
        );
      const editGeneration = localEditGeneration(targetLocalPath);
      const baseDir = path.dirname(targetLocalPath);

      const linksPath = defaultPostLinksPath(process.env);
      const inputExistingBindings = Array.isArray(input?.existingBindings)
        ? input.existingBindings
        : [];
      const initialLinkRecord = await mutatePostLinks((linksStore, markDirty) => {
        const rec = findOrCreatePostLinkRecord(linksStore, {
          docId: input?.docId ? String(input.docId) : null,
          localFilePath: targetLocalPath,
          existingBindings: inputExistingBindings,
        });
        const prevPath = rec.localFilePath;
        rec.localFilePath = path.resolve(targetLocalPath);
        const seeded = seedExistingBindingsIntoRecord(
          linksStore,
          rec,
          inputExistingBindings,
        );
        if (seeded || prevPath !== rec.localFilePath || !findPostLinkByDocId(linksStore, input?.docId)) {
          markDirty();
        }
        return structuredClone(rec);
      }, linksPath);

      const bindingBySite = new Map();
      for (const [siteUrl, entry] of Object.entries(
        initialLinkRecord.bindings ?? {},
      )) {
        bindingBySite.set(siteUrl, entry);
      }

      // Check legacy disk frontmatter id if file lives in a single-site workspace
      let legacyDiskId = "";
      let legacyDiskSlug = "";
      let legacyDiskStatus = "";
      let legacyDiskPublishedAt = null;
      if (validatedLocalPath) {
        try {
          const onDisk = extractPostFromMarkdown(
            await readFile(validatedLocalPath, "utf8"),
          );
          if (onDisk.id) legacyDiskId = String(onDisk.id);
          if (onDisk.slug) legacyDiskSlug = String(onDisk.slug);
          if (onDisk.status) legacyDiskStatus = String(onDisk.status);
          if (onDisk.publishedAt !== undefined) {
            legacyDiskPublishedAt = onDisk.publishedAt;
          }
        } catch {
          // File may not exist yet
        }
      }

      const sites = await listAllStudioSites();
      const sitesByUrl = new Map(sites.map((s) => [s.url, s]));
      const ownerSiteUrl = await findOwnerSiteForLocalPath(targetLocalPath, sites);
      if (ownerSiteUrl && legacyDiskId && !bindingBySite.has(ownerSiteUrl)) {
        bindingBySite.set(ownerSiteUrl, {
          postId: legacyDiskId,
          slug: legacyDiskSlug || undefined,
        });
      }

      const rawBody = String(input?.body ?? "");
      const status = String(input?.status ?? "published");
      const hasExplicitExcludeFromRss =
        typeof input?.excludeFromRss === "boolean";
      const effectiveExcludeFromRss =
        status === "published" ? Boolean(input?.excludeFromRss) : false;
      const timeMode =
        input?.timeMode === "keep" || input?.timeMode === "custom"
          ? input.timeMode
          : "now";
      const sharedSlug = resolveTargetSharedSlug({
        record: initialLinkRecord,
        extraSlugs: [
          ...inputExistingBindings
            .filter((b) => !isWechatSiteUrl(b?.siteUrl))
            .map((b) => b?.slug),
          legacyDiskSlug,
          input?.slug,
        ],
        forLivePublish: isLivePostStatus(status),
        title: input?.title,
      });
      const originSiteUrl = pickOriginBlogSiteUrl(
        input?.originSiteUrl,
        ...inputExistingBindings.map((b) => b?.siteUrl),
        ...Object.keys(initialLinkRecord.bindings ?? {}),
      );

      const blogSiteUrls = uniqueSiteUrls.filter((u) => !isWechatSiteUrl(u));
      const wechatSiteUrls = uniqueSiteUrls.filter((u) => isWechatSiteUrl(u));
      const workspaceRoot = await getWorkspaceRoot();

      const blogResults = await Promise.all(
        blogSiteUrls.map(async (siteUrl) => {
          const siteMeta = sitesByUrl.get(siteUrl) ?? {
            url: siteUrl,
            alias: null,
          };
          const { conn, client, workspaceDir } = await getSiteClientContext(
            siteUrl,
          );
          if (!isAuthConnection(conn)) {
            return {
              siteUrl,
              ok: false,
              authInvalid: true,
              error: mT("err.notAuthenticated"),
            };
          }

          try {
            const prepared = await prepareBodyForSite({
              body: rawBody,
              baseDir,
              workspaceDir,
              siteUrl,
              client,
              originSiteUrl,
              linkRecord: initialLinkRecord,
              linksStore: null,
            });

            let existingPostId = bindingBySite.get(siteUrl)?.postId ?? "";
            if (
              !existingPostId &&
              legacyDiskId &&
              isPathInsideDir(workspaceDir, targetLocalPath)
            ) {
              existingPostId = legacyDiskId;
            }

            let hasPublishedAt = false;
            let publishedAt = null;
            let clearPublishedAt = false;

            if (!isLivePostStatus(status)) {
              clearPublishedAt = true;
              hasPublishedAt = false;
              publishedAt = null;
            } else if (timeMode === "now") {
              clearPublishedAt = true;
              hasPublishedAt = false;
              publishedAt = null;
            } else if (timeMode === "custom") {
              hasPublishedAt = true;
              publishedAt = input?.publishedAt ?? null;
              clearPublishedAt = false;
            } else {
              // keep
              if (existingPostId) {
                hasPublishedAt = false;
                publishedAt = null;
                clearPublishedAt = false;
              } else {
                hasPublishedAt = Boolean(input?.publishedAt);
                publishedAt = input?.publishedAt ?? null;
              }
            }

            const cachedEnrichment = initialLinkRecord.enrichment;
            const attachEnrichment = (basePayload) => {
              const sitePackedHash = enrichmentContentHash(
                basePayload.title,
                basePayload.summary ?? "",
                basePayload.body,
              );
              const hit =
                cachedEnrichment &&
                (cachedEnrichment.sourceHash === sitePackedHash ||
                  cachedEnrichment.baseContentHash === sitePackedHash)
                  ? cachedEnrichment
                  : null;
              const cachedSummarySource = hit
                ? hit.summarySource
                : input?.summary !== undefined &&
                    (basePayload.summary ?? "").trim() &&
                    cachedEnrichment?.summarySource === "ai" &&
                    (basePayload.summary ?? "").trim() ===
                      cachedEnrichment.summary
                  ? "ai"
                  : undefined;
              const payload = hit
                ? {
                    ...basePayload,
                    summary: hit.summary,
                    sourceLocale: hit.sourceLocale,
                    ...(hit.summarySource
                      ? { summarySource: hit.summarySource }
                      : {}),
                    translations: hit.translations,
                  }
                : cachedSummarySource
                  ? { ...basePayload, summarySource: cachedSummarySource }
                  : basePayload;
              return { payload, cachedHit: hit };
            };
            let cachedHit = null;
            let saved;
            if (existingPostId) {
              const existing = await client.getPost(existingPostId);
              const requestedSlug =
                sharedSlug && normalizeSharedSlug(existing.slug) !== sharedSlug
                  ? sharedSlug
                  : undefined;
              const updated = await updatePostWithSlugFallback(
                client,
                existingPostId,
                existing,
                (nextSlug) => {
                  const basePayload = buildUpdatePayload(existing, {
                    title: input.title,
                    ...(input?.summary !== undefined
                      ? { summary: input.summary }
                      : {}),
                    body: prepared.body,
                    status,
                    ...(hasExplicitExcludeFromRss
                      ? { excludeFromRss: effectiveExcludeFromRss }
                      : {}),
                    tags: Array.isArray(input?.tags) ? input.tags : [],
                    ...(nextSlug ? { slug: nextSlug } : {}),
                    hasPublishedAt,
                    publishedAt,
                    clearPublishedAt,
                    ...(input?.bibliography !== undefined
                      ? { bibliography: input.bibliography }
                      : {}),
                    ...(input?.citationStyle !== undefined
                      ? { citationStyle: input.citationStyle }
                      : {}),
                  });
                  const attached = attachEnrichment(basePayload);
                  cachedHit = attached.cachedHit;
                  return attached.payload;
                },
                {
                  requestedSlug,
                  forLivePublish: isLivePostStatus(status),
                  title: input?.title,
                },
              );
              saved = updated.post;
            } else {
              const basePayload = buildCreatePayload({
                title: input?.title,
                ...(input?.summary !== undefined
                  ? { summary: input.summary }
                  : {}),
                body: prepared.body,
                status,
                ...(hasExplicitExcludeFromRss
                  ? { excludeFromRss: effectiveExcludeFromRss }
                  : {}),
                tags: Array.isArray(input?.tags) ? input.tags : [],
                ...(sharedSlug ? { slug: sharedSlug } : {}),
                publishedAt,
                ...(input?.bibliography !== undefined
                  ? { bibliography: input.bibliography }
                  : {}),
                ...(input?.citationStyle !== undefined
                  ? { citationStyle: input.citationStyle }
                  : {}),
              });
              const attached = attachEnrichment(basePayload);
              cachedHit = attached.cachedHit;
              saved = await createPostWithSlugFallback(
                client,
                attached.payload,
                {
                  forLivePublish: isLivePostStatus(status),
                  title: input?.title,
                },
              );
            }

            const enriched = enrichPost(saved);
            recordRemoteMutation(siteUrl, enriched.id, {
              invalidateCount: !existingPostId,
            });
            const binding = buildSiteBindingFromRemote(
              siteMeta,
              enriched,
              "synced",
              false,
            );
            return {
              siteUrl,
              ok: true,
              isWechat: false,
              post: enriched,
              serverBody: saved.body,
              preparedBody: prepared.body,
              syncedCachedSourceHash: cachedHit?.sourceHash ?? null,
              binding,
              bindingEntry: {
                postId: binding.postId,
                slug: binding.slug,
                status: binding.status,
                excludeFromRss: Boolean(binding.excludeFromRss),
                publishedAt: binding.publishedAt,
                publicPath: binding.publicPath,
                updatedAt: binding.updatedAt,
                lastSyncedAt: new Date().toISOString(),
              },
              uploadedImageCount: prepared.rewrittenCount,
              uploadedAssets: prepared.uploadedAssetEntries,
            };
          } catch (error) {
            if (isAuthFailure(error)) {
              await invalidateExpiredAuthForSite(siteUrl);
              return {
                siteUrl,
                ok: false,
                isWechat: false,
                authInvalid: true,
                error: mT("err.authExpired"),
              };
            }
            return {
              siteUrl,
              ok: false,
              isWechat: false,
              offline: isNetworkFailure(error),
              error: formatSiteConnectionError(error),
            };
          }
        }),
      );

      let resolvedBlogPublicUrl = null;
      const liveBlogHit = blogResults.find(
        (r) =>
          r.ok &&
          isLivePostStatus(r.binding?.status) &&
          r.binding?.publicPath,
      );
      if (liveBlogHit) {
        const p = String(liveBlogHit.binding.publicPath);
        resolvedBlogPublicUrl = /^https?:\/\//i.test(p)
          ? p
          : `${liveBlogHit.siteUrl.replace(/\/+$/, "")}${p}`;
      } else {
        for (const [bUrl, bEntry] of bindingBySite.entries()) {
          if (isWechatSiteUrl(bUrl)) continue;
          if (isLivePostStatus(bEntry?.status) && bEntry?.publicPath) {
            const p = String(bEntry.publicPath);
            resolvedBlogPublicUrl = /^https?:\/\//i.test(p)
              ? p
              : `${bUrl.replace(/\/+$/, "")}${p}`;
            break;
          }
        }
      }

      const hasWechatMetaPayload = Boolean(
        input?.wechatPayload &&
          typeof input.wechatPayload === "object" &&
          Object.hasOwn(input.wechatPayload, "meta"),
      );
      const effectiveWechatMetaInput = hasWechatMetaPayload
        ? input.wechatPayload.meta
        : (initialLinkRecord.wechatMeta ?? null);

      const effectiveWechatOriginSiteUrl =
        originSiteUrl ||
        pickOriginBlogSiteUrl(
          ...blogResults.filter((r) => r.ok).map((r) => r.siteUrl),
        );

      /** @type {any[]} */
      const wechatResults = [];
      for (const siteUrl of wechatSiteUrls) {
        const existingWechatBinding = bindingBySite.get(siteUrl) ?? null;
        if (
          status === "draft" &&
          !input?.wechatPayload &&
          isPublishedWechatBinding(existingWechatBinding)
        ) {
          continue;
        }
        const siteMeta = sitesByUrl.get(siteUrl) ?? {
          url: siteUrl,
          alias: null,
        };
        const { conn, client } = await getSiteClientContext(siteUrl);
        if (!isAuthConnection(conn)) {
          wechatResults.push({
            siteUrl,
            ok: false,
            isWechat: true,
            authInvalid: true,
            error: mT("err.notAuthenticated"),
          });
          continue;
        }
        const requestedWechatPublishMode =
          input?.wechatPayload?.publishMode ?? "draft";
        const isStandaloneDraftCopy = Boolean(
          requestedWechatPublishMode === "draft" &&
            isPublishedWechatBinding(existingWechatBinding),
        );
        try {
          const pushed = await pushArticleToWechatSite({
            client,
            conn,
            siteMeta,
            rawBody,
            preRenderedHtml: String(input?.wechatPayload?.html ?? ""),
            preRenderedPlainText: String(input?.wechatPayload?.plainText ?? ""),
            title: String(input?.title ?? ""),
            summary: typeof input?.summary === "string" ? input.summary : "",
            bibliography:
              typeof input?.bibliography === "string"
                ? input.bibliography
                : "",
            citationStyle: normalizeCitationStyle(input?.citationStyle),
            wechatMeta: effectiveWechatMetaInput,
            publishMode: requestedWechatPublishMode,
            sendIgnoreReprint: Boolean(input?.wechatPayload?.sendIgnoreReprint),
            massTarget: input?.wechatPayload?.massTarget ?? null,
            baseDir,
            originSiteUrl: effectiveWechatOriginSiteUrl,
            linkRecord: initialLinkRecord,
            existingBinding: isStandaloneDraftCopy ? null : existingWechatBinding,
            resolvedBlogPublicUrl,
            resolveLocalAssetPath: (assetUrl) =>
              resolveAssetFromCandidateDirs(
                targetLocalPath,
                assetUrl,
                workspaceRoot,
              ),
            fetchImpl: wechatTimeoutFetch,
          });
          invalidateWechatListCache(siteUrl);
          wechatResults.push({
            siteUrl,
            ok: true,
            isWechat: true,
            standaloneDraftCopy: isStandaloneDraftCopy,
            post: enrichPost(pushed.post),
            serverBody: rawBody,
            preparedBody: null,
            syncedCachedSourceHash: null,
            binding: pushed.binding,
            bindingEntry: pushed.bindingEntry,
            wechatPublish: pushed.wechatPublish,
            uploadedImageCount: pushed.uploadedImageCount,
            uploadedAssets: pushed.uploadedAssets,
          });
        } catch (error) {
          const permissionDenied = Boolean(error?.details?.permissionDenied);
          const savedDraft = error?.savedDraft?.bindingEntry
            ? error.savedDraft
            : null;
          if (savedDraft) {
            invalidateWechatListCache(siteUrl);
          }
          if (isAuthFailure(error)) {
            await invalidateExpiredAuthForSite(siteUrl);
            wechatResults.push({
              siteUrl,
              ok: false,
              isWechat: true,
              authInvalid: true,
              permissionDenied,
              ...(savedDraft ? { savedDraft } : {}),
              error: mT("err.authExpired"),
            });
          } else {
            wechatResults.push({
              siteUrl,
              ok: false,
              isWechat: true,
              offline: isNetworkFailure(error),
              permissionDenied,
              ...(savedDraft ? { savedDraft } : {}),
              error: formatSiteConnectionError(error),
            });
          }
        }
      }

      const results = [...blogResults, ...wechatResults];
      const succeeded = results.filter((r) => r.ok);
      const blogSucceeded = blogResults.filter((r) => r.ok);
      const wechatSucceeded = wechatResults.filter((r) => r.ok);
      const committedLinkRecord = await mutatePostLinks((linksStore, markDirty) => {
        const rec = findOrCreatePostLinkRecord(linksStore, {
          docId: initialLinkRecord.docId,
          localFilePath: targetLocalPath,
          existingBindings: inputExistingBindings,
        });
        rec.localFilePath = path.resolve(targetLocalPath);
        seedExistingBindingsIntoRecord(linksStore, rec, inputExistingBindings);
        if (hasWechatMetaPayload) {
          setPostLinkWechatMeta(linksStore, {
            docId: rec.docId,
            localFilePath: targetLocalPath,
            wechatMeta: input.wechatPayload.meta ?? null,
          });
        }
        if (ownerSiteUrl && legacyDiskId && !rec.bindings?.[ownerSiteUrl]) {
          upsertPostLinkBinding(linksStore, {
            docId: rec.docId,
            localFilePath: targetLocalPath,
            siteUrl: ownerSiteUrl,
            binding: {
              postId: legacyDiskId,
              ...(legacyDiskSlug ? { slug: legacyDiskSlug } : {}),
            },
            addToTargets: true,
          });
        }
        for (const r of succeeded) {
          if (!r.standaloneDraftCopy) {
            upsertPostLinkBinding(linksStore, {
              docId: rec.docId,
              localFilePath: targetLocalPath,
              siteUrl: r.siteUrl,
              binding: r.bindingEntry,
              addToTargets: true,
            });
          }
          for (const asset of r.uploadedAssets ?? []) {
            recordPostLinkUploadedAsset(linksStore, {
              docId: rec.docId,
              siteUrl: r.siteUrl,
              rawKey: asset.rawKey,
              remoteUrl: asset.remoteUrl,
            });
          }
          if (
            r.syncedCachedSourceHash &&
            rec.enrichment?.sourceHash === r.syncedCachedSourceHash
          ) {
            if (!rec.enrichment.syncedSites) rec.enrichment.syncedSites = {};
            rec.enrichment.syncedSites[r.siteUrl] = r.syncedCachedSourceHash;
          }
        }
        for (const r of wechatResults) {
          if (r.ok || !r.savedDraft?.bindingEntry) continue;
          for (const asset of r.savedDraft.uploadedAssets ?? []) {
            recordPostLinkUploadedAsset(linksStore, {
              docId: rec.docId,
              siteUrl: r.siteUrl,
              rawKey: asset.rawKey,
              remoteUrl: asset.remoteUrl,
            });
          }
          if (!isPublishedWechatBinding(rec.bindings?.[r.siteUrl])) {
            upsertPostLinkBinding(linksStore, {
              docId: rec.docId,
              localFilePath: targetLocalPath,
              siteUrl: r.siteUrl,
              binding: r.savedDraft.bindingEntry,
              addToTargets: true,
            });
          }
        }
        rec.targetSites = [
          ...new Set([
            ...(rec.targetSites ?? []),
            ...Object.keys(rec.bindings ?? {}),
          ]),
        ];
        const finalRecordSlug = pickCanonicalSlug(rec, [
          ...(blogSucceeded.length > 0 ? [sharedSlug] : []),
          ...blogSucceeded.map((r) => r.post.slug),
        ]);
        if (finalRecordSlug) {
          rec.slug = finalRecordSlug;
        }
        if (
          Object.keys(rec.bindings ?? {}).length === 0 &&
          rec.targetSites.length === 0
        ) {
          deletePostLinkRecord(linksStore, { docId: rec.docId });
          markDirty();
          return {
            docId: "",
            localFilePath: path.resolve(targetLocalPath),
            targetSites: [],
            bindings: {},
          };
        }
        rec.updatedAt = new Date().toISOString();
        markDirty();
        return structuredClone(rec);
      }, linksPath);

      const finalSlug = pickCanonicalSlug(committedLinkRecord, [
        ...(blogSucceeded.length > 0 ? [sharedSlug] : []),
        ...blogSucceeded.map((r) => r.post.slug),
      ]);
      if (isLivePostStatus(status) && finalSlug && !isDraftSlug(finalSlug)) {
        const otherDraftEntries = Object.entries(
          committedLinkRecord.bindings ?? {},
        ).filter(
          ([otherUrl, otherBinding]) =>
            !isWechatSiteUrl(otherUrl) &&
            !uniqueSiteUrls.includes(otherUrl) &&
            otherBinding?.postId &&
            (otherBinding.status ?? "draft") === "draft" &&
            normalizeSharedSlug(otherBinding.slug) !== finalSlug &&
            !unsupportedSlugSyncKeys.has(
              `${otherUrl}\0${otherBinding.postId}\0${finalSlug}`,
            ),
        );
        if (otherDraftEntries.length > 0) {
          /** @type {Array<{ siteUrl: string, binding: any }>} */
          const alignedBindings = [];
          await Promise.all(
            otherDraftEntries.map(async ([otherUrl, otherBinding]) => {
              try {
                const { conn: otherConn, client: otherClient } =
                  await getSiteClientContext(otherUrl);
                if (!isAuthConnection(otherConn)) return;
                const existingOther = await otherClient.getPost(
                  otherBinding.postId,
                );
                if (
                  !existingOther ||
                  existingOther.status !== "draft" ||
                  normalizeSharedSlug(existingOther.slug) === finalSlug
                ) {
                  return;
                }
                const alignPayload = buildUpdatePayload(existingOther, {
                  slug: finalSlug,
                  status: "draft",
                });
                const updatedOther = await otherClient.updatePost(
                  otherBinding.postId,
                  alignPayload,
                );
                recordRemoteMutation(otherUrl, otherBinding.postId);
                const enrichedOther = enrichPost(updatedOther);
                if (normalizeSharedSlug(enrichedOther.slug) !== finalSlug) {
                  unsupportedSlugSyncKeys.add(
                    `${otherUrl}\0${otherBinding.postId}\0${finalSlug}`,
                  );
                  return;
                }
                const nextEntry = {
                  ...otherBinding,
                  postId: String(enrichedOther.id),
                  slug: enrichedOther.slug,
                  status: enrichedOther.status,
                  publishedAt: enrichedOther.publishedAt ?? null,
                  publicPath: enrichedOther.publicPath ?? "",
                  updatedAt: enrichedOther.updatedAt,
                  lastSyncedAt: new Date().toISOString(),
                };
                committedLinkRecord.bindings[otherUrl] = nextEntry;
                alignedBindings.push({ siteUrl: otherUrl, binding: nextEntry });
              } catch {
                // Offline/transient failure: autoSyncLinkedRecords aligns on reconnect
              }
            }),
          );
          if (alignedBindings.length > 0 && committedLinkRecord.docId) {
            await mutatePostLinks((linksStore, markDirty) => {
              const rec = findPostLinkByDocId(
                linksStore,
                committedLinkRecord.docId,
              );
              if (!rec) return;
              for (const ab of alignedBindings) {
                upsertPostLinkBinding(linksStore, {
                  docId: rec.docId,
                  localFilePath: targetLocalPath,
                  siteUrl: ab.siteUrl,
                  binding: ab.binding,
                  addToTargets: true,
                });
              }
              markDirty();
            }, linksPath);
          }
        }
      }

      const totalBoundCount = Object.keys(committedLinkRecord.bindings ?? {}).length;
      const totalBlogBoundCount = Object.keys(
        committedLinkRecord.bindings ?? {},
      ).filter((u) => !isWechatSiteUrl(u)).length;
      const totalUploadedImages = succeeded.reduce(
        (sum, r) => sum + (r.uploadedImageCount ?? 0),
        0,
      );

      const allSucceededBodiesUnified =
        blogResults.length > 0 &&
        blogSucceeded.length === blogResults.length &&
        totalBlogBoundCount === blogSucceeded.length &&
        blogSucceeded.every((r) => r.preparedBody === blogSucceeded[0].preparedBody);
      const unifiedPreparedBody = allSucceededBodiesUnified
        ? blogSucceeded[0].preparedBody
        : null;

      let localWriteSkipped = false;
      let primaryEnriched = blogSucceeded[0]?.post ?? wechatSucceeded[0]?.post ?? null;
      const primaryBlogEnriched = blogSucceeded[0]?.post ?? null;
      if (succeeded.length > 0 && primaryEnriched) {
        const isSingleBlogSiteNow =
          totalBoundCount === 1 && blogSucceeded.length === 1;
        const ownerHit = ownerSiteUrl
          ? blogSucceeded.find((r) => r.siteUrl === ownerSiteUrl)
          : null;
        const ownerCached = ownerSiteUrl
          ? committedLinkRecord.bindings?.[ownerSiteUrl]
          : null;
        const ownerPostId =
          ownerHit?.post.id ??
          ownerCached?.postId ??
          (ownerSiteUrl && legacyDiskId ? legacyDiskId : undefined);
        const ownerPostSlug =
          ownerHit?.post.slug ??
          ownerCached?.slug ??
          (ownerSiteUrl && legacyDiskSlug ? legacyDiskSlug : undefined);

        const postToWrite =
          isSingleBlogSiteNow && (!ownerSiteUrl || ownerHit) && primaryBlogEnriched
            ? primaryBlogEnriched
            : {
                ...(ownerSiteUrl && ownerPostId
                  ? {
                      id: ownerPostId,
                      ...(ownerPostSlug ? { slug: ownerPostSlug } : {}),
                    }
                  : legacyDiskId
                    ? {
                        id: legacyDiskId,
                        ...(legacyDiskSlug ? { slug: legacyDiskSlug } : {}),
                      }
                    : {}),
                title: String(input?.title ?? "").trim(),
                summary:
                  typeof input?.summary === "string"
                    ? input.summary
                    : (primaryBlogEnriched?.summary ?? ""),
                body: unifiedPreparedBody ?? rawBody,
                status: primaryBlogEnriched?.status ?? (legacyDiskStatus || "draft"),
                excludeFromRss:
                  primaryBlogEnriched?.excludeFromRss ??
                  (hasExplicitExcludeFromRss ? effectiveExcludeFromRss : false),
                tags: Array.isArray(input?.tags) ? input.tags : [],
                publishedAt:
                  primaryBlogEnriched?.publishedAt ?? legacyDiskPublishedAt ?? null,
                bibliography:
                  typeof input?.bibliography === "string"
                    ? input.bibliography
                    : "",
                citationStyle: normalizeCitationStyle(input?.citationStyle),
                updatedAt: primaryEnriched.updatedAt,
              };
        const allBlogSitesSucceeded =
          blogResults.length > 0 && blogSucceeded.length === blogResults.length;
        const canMarkSynced = Boolean(
          allBlogSitesSucceeded &&
            ((isSingleBlogSiteNow && (!ownerSiteUrl || ownerHit)) ||
              allSucceededBodiesUnified),
        );
        localWriteSkipped = !(await writeLocalPostFileIfUnchanged(
          targetLocalPath,
          postToWrite,
          editGeneration,
          canMarkSynced ? { markSynced: true } : { clearSyncedHash: true },
        ));
        if (
          unifiedPreparedBody !== null &&
          (blogSucceeded.reduce((sum, r) => sum + (r.uploadedImageCount ?? 0), 0)) > 0 &&
          activeDraft &&
          primaryBlogEnriched &&
          ((activeDraft.id && activeDraft.id === primaryBlogEnriched.id) ||
            (activeDraft.localFilePath &&
              activeDraft.localFilePath === targetLocalPath)) &&
          activeDraft.body === rawBody
        ) {
          activeDraft = { ...activeDraft, body: unifiedPreparedBody };
        }
        if (allSucceededBodiesUnified) {
          await flushPendingAssetCleanup(path.dirname(targetLocalPath));
        }
      }

      const siteBindings = Object.entries(committedLinkRecord.bindings ?? {}).map(
        ([sUrl, b]) => {
          const hit = results.find((r) => r.ok && r.siteUrl === sUrl);
          if (hit?.binding && !hit.standaloneDraftCopy) return hit.binding;
          const fail = results.find((r) => !r.ok && r.siteUrl === sUrl);
          const siteMeta = sitesByUrl.get(sUrl) ?? { url: sUrl, alias: null };
          const isWechat = isWechatSiteUrl(sUrl);
          const immutableWechatPublished =
            isWechat && isPublishedWechatBinding(b);
          return {
            siteUrl: sUrl,
            siteAlias: siteMeta.alias ?? null,
            siteName: siteDisplayName(sUrl, siteMeta.alias),
            postId: b.postId,
            slug: b.slug ?? "",
            status: b.status ?? "draft",
            ...(b.excludeFromRss ? { excludeFromRss: true } : {}),
            publishedAt: b.publishedAt ?? null,
            updatedAt: b.updatedAt ?? new Date().toISOString(),
            publicPath: b.publicPath ?? "",
            hasDraft: false,
            draftUpdatedAt: null,
            syncState: immutableWechatPublished
              ? "synced"
              : fail
                ? (fail.savedDraft ? "synced" : "modified")
                : "synced",
            ...(isWechat
              ? {
                  remoteKind:
                    b.remoteKind ??
                    (/^(?:pub:|pub-pending:|mass:)/.test(String(b.postId ?? ""))
                      ? "published"
                      : "draft"),
                  ...(b.remoteUrl ? { remoteUrl: b.remoteUrl } : {}),
                  ...(b.bundleId ? { bundleId: b.bundleId } : {}),
                  ...(typeof b.articleIndex === "number"
                    ? { articleIndex: b.articleIndex }
                    : {}),
                  ...(typeof b.articleCount === "number"
                    ? { articleCount: b.articleCount }
                    : {}),
                  ...(b.msgId ? { msgId: b.msgId } : {}),
                  ...(b.msgDataId ? { msgDataId: b.msgDataId } : {}),
                }
              : {}),
            ...(fail?.offline ? { offline: true } : {}),
          };
        },
      );

      const aggregatedPost = primaryEnriched
        ? buildAggregatedItemFromRecord({
            record: committedLinkRecord,
            localFile: {
              filePath: targetLocalPath,
              filename: path.basename(targetLocalPath),
              id: primaryBlogEnriched?.id ?? (legacyDiskId || undefined),
              slug: primaryBlogEnriched?.slug ?? (legacyDiskSlug || ""),
              title: String(input?.title ?? "").trim(),
              summary:
                typeof input?.summary === "string"
                  ? input.summary
                  : (primaryBlogEnriched?.summary ?? ""),
              body: unifiedPreparedBody ?? rawBody,
              status: primaryBlogEnriched?.status ?? (legacyDiskStatus || "draft"),
              excludeFromRss:
                primaryBlogEnriched?.excludeFromRss ??
                (hasExplicitExcludeFromRss ? effectiveExcludeFromRss : false),
              tags: Array.isArray(input?.tags) ? input.tags : [],
              bibliography:
                typeof input?.bibliography === "string"
                  ? input.bibliography
                  : "",
              citationStyle: normalizeCitationStyle(input?.citationStyle),
              publishedAt:
                primaryBlogEnriched?.publishedAt ?? legacyDiskPublishedAt ?? null,
              updatedAt: primaryEnriched.updatedAt,
              mtimeMs: Date.now(),
            },
            siteBindings,
            primaryEnriched,
            primaryWorking: primaryBlogEnriched ?? {
              ...primaryEnriched,
              title: String(input?.title ?? "").trim(),
              summary:
                typeof input?.summary === "string" ? input.summary : "",
              body: rawBody,
              tags: Array.isArray(input?.tags) ? input.tags : [],
              bibliography:
                typeof input?.bibliography === "string"
                  ? input.bibliography
                  : "",
              citationStyle: normalizeCitationStyle(input?.citationStyle),
            },
            hasPendingLocalImages: false,
          })
        : undefined;

      if (
        blogSucceeded.length > 0 &&
        primaryBlogEnriched &&
        isLivePostStatus(primaryBlogEnriched.status) &&
        committedLinkRecord.docId
      ) {
        const canonicalServerBody = blogSucceeded[0].serverBody;
        const currentSummarySource = resolveEnrichmentSummarySource({
          existing: primaryBlogEnriched.translations,
          sourceLocale: primaryBlogEnriched.sourceLocale,
          currentSummary: primaryBlogEnriched.summary ?? "",
        });
        const currentHash = enrichmentContentHash(
          primaryBlogEnriched.title ?? "",
          primaryBlogEnriched.summary ?? "",
          canonicalServerBody,
        );
        const regenerateSummary =
          !(primaryBlogEnriched.summary ?? "").trim() ||
          (currentSummarySource !== "author" &&
            initialLinkRecord.enrichment?.sourceHash !== currentHash);
        void localEnrichmentManager.scheduleForDoc({
          docId: committedLinkRecord.docId,
          title: primaryBlogEnriched.title ?? "",
          summary: primaryBlogEnriched.summary ?? "",
          summarySource: currentSummarySource,
          body: canonicalServerBody,
          status: primaryBlogEnriched.status,
          regenerateSummary,
          editGeneration,
        });
      }

      return {
        ok: succeeded.length === results.length,
        docId: committedLinkRecord.docId,
        localFilePath: targetLocalPath,
        targetSites: committedLinkRecord.targetSites,
        siteBindings,
        results: results.map((r) => ({
          siteUrl: r.siteUrl,
          ok: r.ok,
          error: r.error,
          authInvalid: r.authInvalid,
          ...(typeof r.offline === "boolean" ? { offline: r.offline } : {}),
          ...(r.permissionDenied ? { permissionDenied: true } : {}),
          ...(r.wechatPublish ? { wechatPublish: r.wechatPublish } : {}),
          binding: r.binding,
          uploadedImageCount: r.uploadedImageCount,
        })),
        post: aggregatedPost,
        uploadedImageCount: totalUploadedImages,
        localWriteSkipped,
      };
    });
  });

  ipcMain.handle("posts:bindSite", async (_event, input) => {
    return runWithDraftSyncLock(async () => {
      const siteUrl = normalizeBaseUrl(String(input?.siteUrl ?? ""));
      const localWorkspaceDir = await getLocalWorkspaceDir();
      await mkdir(localWorkspaceDir, { recursive: true });

      const validatedLocalPath = input?.localFilePath
        ? await assertPathInWorkspaceRoot(input.localFilePath)
        : null;
      const targetLocalPath =
        validatedLocalPath ||
        buildSafePullPath(
          localWorkspaceDir,
          { title: String(input?.title ?? "draft") || "draft" },
          await listUsedFilenames(localWorkspaceDir),
        );

      if (!validatedLocalPath) {
        await writeLocalPostFile(targetLocalPath, {
          title: String(input?.title ?? ""),
          summary: String(input?.summary ?? ""),
          body: String(input?.body ?? ""),
          status: "draft",
          tags: Array.isArray(input?.tags) ? input.tags : [],
          publishedAt: null,
          bibliography:
            typeof input?.bibliography === "string" ? input.bibliography : "",
          citationStyle: normalizeCitationStyle(input?.citationStyle),
          updatedAt: new Date().toISOString(),
        });
        await startWorkspaceWatcherForDir(path.dirname(targetLocalPath));
      }
      const editGeneration = localEditGeneration(targetLocalPath);
      const baseDir = path.dirname(targetLocalPath);

      const sites = await listAllStudioSites();
      const sitesByUrl = new Map(sites.map((s) => [s.url, s]));
      const ownerSiteUrl = await findOwnerSiteForLocalPath(targetLocalPath, sites);
      const existingBindingsInput = Array.isArray(input?.existingBindings)
        ? [...input.existingBindings]
        : [];
      if (validatedLocalPath && ownerSiteUrl) {
        try {
          const onDisk = extractPostFromMarkdown(
            await readFile(validatedLocalPath, "utf8"),
          );
          if (
            onDisk.id &&
            !existingBindingsInput.some(
              (b) => normalizeBaseUrlSafe(b?.siteUrl) === ownerSiteUrl,
            )
          ) {
            existingBindingsInput.push({
              siteUrl: ownerSiteUrl,
              postId: String(onDisk.id),
              slug: onDisk.slug,
              status: onDisk.status,
              publishedAt: onDisk.publishedAt ?? null,
              updatedAt: onDisk.updatedAt,
            });
          }
        } catch {
          // Ignore unreadable file
        }
      }

      const linksPath = defaultPostLinksPath(process.env);
      const initialRec = await mutatePostLinks((linksStore, markDirty) => {
        const rec = findOrCreatePostLinkRecord(linksStore, {
          docId: input?.docId ? String(input.docId) : null,
          localFilePath: targetLocalPath,
          existingBindings: existingBindingsInput,
        });
        rec.localFilePath = path.resolve(targetLocalPath);
        seedExistingBindingsIntoRecord(linksStore, rec, existingBindingsInput);
        setPostLinkTargets(linksStore, {
          docId: rec.docId,
          localFilePath: targetLocalPath,
          targetSites: [...(rec.targetSites ?? []), siteUrl],
          preserveBoundSites: true,
        });
        markDirty();
        return structuredClone(rec);
      }, linksPath);

      const toSiteBindingsList = (rec) =>
        Object.entries(rec.bindings ?? {}).map(([sUrl, b]) => {
          const meta = sitesByUrl.get(sUrl) ?? { url: sUrl, alias: null };
          const isWechat = isWechatSiteUrl(sUrl);
          return {
            siteUrl: sUrl,
            siteAlias: meta.alias ?? null,
            siteName: siteDisplayName(sUrl, meta.alias),
            postId: b.postId,
            slug: b.slug ?? "",
            status: b.status ?? "draft",
            ...(b.excludeFromRss ? { excludeFromRss: true } : {}),
            publishedAt: b.publishedAt ?? null,
            updatedAt: b.updatedAt ?? rec.updatedAt,
            publicPath: b.publicPath ?? "",
            hasDraft: false,
            draftUpdatedAt: null,
            syncState: "synced",
            ...(isWechat
              ? {
                  remoteKind:
                    b.remoteKind ??
                    (/^(?:pub:|pub-pending:|mass:)/.test(String(b.postId ?? ""))
                      ? "published"
                      : "draft"),
                  ...(b.remoteUrl ? { remoteUrl: b.remoteUrl } : {}),
                }
              : {}),
          };
        });

      if (initialRec.bindings?.[siteUrl]?.postId) {
        return {
          ok: true,
          alreadyBound: true,
          docId: initialRec.docId,
          localFilePath: targetLocalPath,
          targetSites: initialRec.targetSites,
          siteBindings: toSiteBindingsList(initialRec),
        };
      }

      const { conn, client, workspaceDir } = await getSiteClientContext(siteUrl);
      if (!isAuthConnection(conn)) {
        const cleaned = await mutatePostLinks((linksStore, markDirty) => {
          const rec = findPostLinkByDocId(linksStore, initialRec.docId);
          if (!rec) return null;
          rec.targetSites = rec.targetSites.filter((u) => u !== siteUrl);
          if (
            Object.keys(rec.bindings ?? {}).length === 0 &&
            rec.targetSites.length === 0
          ) {
            deletePostLinkRecord(linksStore, { docId: rec.docId });
            markDirty();
            return null;
          }
          markDirty();
          return structuredClone(rec);
        }, linksPath);
        return {
          ok: false,
          authInvalid: true,
          error: mT("err.notAuthenticated"),
          docId: cleaned ? cleaned.docId : null,
          localFilePath: targetLocalPath,
          targetSites: cleaned?.targetSites ?? [],
          siteBindings: toSiteBindingsList(initialRec),
        };
      }

      const siteMeta = sitesByUrl.get(siteUrl) ?? { url: siteUrl, alias: null };
      const originSiteUrl = pickOriginBlogSiteUrl(
        input?.originSiteUrl,
        ...Object.keys(initialRec.bindings ?? {}),
      );
      let diskSlug = "";
      if (validatedLocalPath) {
        try {
          const onDiskMeta = extractPostFromMarkdown(
            await readFile(validatedLocalPath, "utf8"),
          );
          if (onDiskMeta.slug) diskSlug = String(onDiskMeta.slug);
        } catch {
          // Ignore unreadable disk file
        }
      }
      const sharedSlug = resolveTargetSharedSlug({
        record: initialRec,
        extraSlugs: [
          ...existingBindingsInput
            .filter((b) => !isWechatSiteUrl(b?.siteUrl))
            .map((b) => b?.slug),
          diskSlug,
          input?.slug,
        ],
        forLivePublish: false,
        title: input?.title,
      });

      try {
        const rawBody = String(input?.body ?? "");
        if (isWechatSiteUrl(siteUrl)) {
          const workspaceRoot = await getWorkspaceRoot();
          let resolvedBlogPublicUrl = null;
          for (const [bUrl, bEntry] of Object.entries(
            initialRec.bindings ?? {},
          )) {
            if (isWechatSiteUrl(bUrl)) continue;
            if (isLivePostStatus(bEntry?.status) && bEntry?.publicPath) {
              const p = String(bEntry.publicPath);
              resolvedBlogPublicUrl = /^https?:\/\//i.test(p)
                ? p
                : `${bUrl.replace(/\/+$/, "")}${p}`;
              break;
            }
          }
          const hasWechatMetaPayload = Boolean(
            input?.wechatPayload &&
              typeof input.wechatPayload === "object" &&
              Object.hasOwn(input.wechatPayload, "meta"),
          );
          const effectiveWechatMeta = hasWechatMetaPayload
            ? input.wechatPayload.meta
            : (initialRec.wechatMeta ?? null);
          const pushed = await pushArticleToWechatSite({
            client,
            conn,
            siteMeta,
            rawBody,
            preRenderedHtml: String(input?.wechatPayload?.html ?? ""),
            preRenderedPlainText: String(input?.wechatPayload?.plainText ?? ""),
            title: String(input?.title ?? ""),
            summary: String(input?.summary ?? ""),
            bibliography:
              typeof input?.bibliography === "string"
                ? input.bibliography
                : "",
            citationStyle: normalizeCitationStyle(input?.citationStyle),
            wechatMeta: effectiveWechatMeta,
            baseDir,
            originSiteUrl,
            linkRecord: initialRec,
            existingBinding: null,
            resolvedBlogPublicUrl,
            resolveLocalAssetPath: (assetUrl) =>
              resolveAssetFromCandidateDirs(
                targetLocalPath,
                assetUrl,
                workspaceRoot,
              ),
            fetchImpl: wechatTimeoutFetch,
          });
          invalidateWechatListCache(siteUrl);
          const committed = await mutatePostLinks((linksStore, markDirty) => {
            const rec = findOrCreatePostLinkRecord(linksStore, {
              docId: initialRec.docId,
              localFilePath: targetLocalPath,
              existingBindings: existingBindingsInput,
            });
            rec.localFilePath = path.resolve(targetLocalPath);
            seedExistingBindingsIntoRecord(
              linksStore,
              rec,
              existingBindingsInput,
            );
            if (hasWechatMetaPayload) {
              setPostLinkWechatMeta(linksStore, {
                docId: rec.docId,
                localFilePath: targetLocalPath,
                wechatMeta: input.wechatPayload.meta ?? null,
              });
            }
            upsertPostLinkBinding(linksStore, {
              docId: rec.docId,
              localFilePath: targetLocalPath,
              siteUrl,
              binding: pushed.bindingEntry,
              addToTargets: true,
            });
            for (const asset of pushed.uploadedAssets ?? []) {
              recordPostLinkUploadedAsset(linksStore, {
                docId: rec.docId,
                siteUrl,
                rawKey: asset.rawKey,
                remoteUrl: asset.remoteUrl,
              });
            }
            markDirty();
            return structuredClone(rec);
          }, linksPath);
          return {
            ok: true,
            docId: committed.docId,
            localFilePath: targetLocalPath,
            targetSites: committed.targetSites,
            siteBindings: toSiteBindingsList(committed),
            binding: pushed.binding,
            uploadedImageCount: pushed.uploadedImageCount,
          };
        }

        const prepared = await prepareBodyForSite({
          body: rawBody,
          baseDir,
          workspaceDir,
          siteUrl,
          client,
          originSiteUrl,
          linkRecord: initialRec,
          linksStore: null,
        });
        const bindBasePayload = buildCreatePayload({
          title: String(input?.title ?? ""),
          summary: String(input?.summary ?? ""),
          body: prepared.body,
          status: "draft",
          tags: Array.isArray(input?.tags) ? input.tags : [],
          ...(sharedSlug ? { slug: sharedSlug } : {}),
          publishedAt: null,
          bibliography:
            typeof input?.bibliography === "string" ? input.bibliography : "",
          citationStyle: normalizeCitationStyle(input?.citationStyle),
        });
        const bindHash = enrichmentContentHash(
          bindBasePayload.title,
          bindBasePayload.summary ?? "",
          bindBasePayload.body,
        );
        const cachedBindHit =
          initialRec.enrichment &&
          (initialRec.enrichment.sourceHash === bindHash ||
            initialRec.enrichment.baseContentHash === bindHash)
            ? initialRec.enrichment
            : null;
        const payload = cachedBindHit
          ? {
              ...bindBasePayload,
              summary: cachedBindHit.summary,
              sourceLocale: cachedBindHit.sourceLocale,
              ...(cachedBindHit.summarySource
                ? { summarySource: cachedBindHit.summarySource }
                : {}),
              translations: cachedBindHit.translations,
            }
          : bindBasePayload;
        const created = await createPostWithSlugFallback(client, payload, {
          forLivePublish: false,
          title: input?.title,
        });
        const enriched = enrichPost(created);
        const binding = buildSiteBindingFromRemote(
          siteMeta,
          enriched,
          "synced",
          false,
        );

        const committed = await mutatePostLinks((linksStore, markDirty) => {
          const rec = findOrCreatePostLinkRecord(linksStore, {
            docId: initialRec.docId,
            localFilePath: targetLocalPath,
            existingBindings: existingBindingsInput,
          });
          rec.localFilePath = path.resolve(targetLocalPath);
          seedExistingBindingsIntoRecord(linksStore, rec, existingBindingsInput);
          upsertPostLinkBinding(linksStore, {
            docId: rec.docId,
            localFilePath: targetLocalPath,
            siteUrl,
            binding: {
              postId: binding.postId,
              slug: binding.slug,
              status: binding.status,
              excludeFromRss: Boolean(binding.excludeFromRss),
              publishedAt: binding.publishedAt,
              publicPath: binding.publicPath,
              updatedAt: binding.updatedAt,
              lastSyncedAt: new Date().toISOString(),
            },
            addToTargets: true,
          });
          const nextRecSlug = pickCanonicalSlug(rec, [enriched.slug, sharedSlug]);
          if (nextRecSlug) {
            rec.slug = nextRecSlug;
          }
          for (const asset of prepared.uploadedAssetEntries) {
            recordPostLinkUploadedAsset(linksStore, {
              docId: rec.docId,
              siteUrl,
              rawKey: asset.rawKey,
              remoteUrl: asset.remoteUrl,
            });
          }
          markDirty();
          return structuredClone(rec);
        }, linksPath);

        const boundCount = Object.keys(committed.bindings ?? {}).length;
        const inLocalWorkspace = isPathInsideDir(localWorkspaceDir, targetLocalPath);
        let rewrittenBody;
        if (boundCount === 1 && inLocalWorkspace) {
          await writeLocalPostFileIfUnchanged(
            targetLocalPath,
            enriched,
            editGeneration,
            { markSynced: true },
          );
          if (prepared.rewrittenCount > 0) {
            rewrittenBody = enriched.body;
          }
        } else if (boundCount > 1 && inLocalWorkspace) {
          try {
            const disk = await readLocalPostFile(targetLocalPath);
            if (disk.id) {
              await writeLocalPostFileIfUnchanged(
                targetLocalPath,
                {
                  title: disk.title ?? "",
                  summary: disk.summary ?? "",
                  body: disk.body ?? "",
                  status: disk.status ?? "draft",
                  tags: disk.tags ?? [],
                  publishedAt: disk.publishedAt ?? null,
                  bibliography: disk.bibliography ?? "",
                  citationStyle: normalizeCitationStyle(disk.citationStyle),
                  updatedAt: disk.updatedAt,
                },
                editGeneration,
              );
            }
          } catch {
            // Ignore unreadable local file
          }
        }

        return {
          ok: true,
          docId: committed.docId,
          localFilePath: targetLocalPath,
          targetSites: committed.targetSites,
          siteBindings: toSiteBindingsList(committed),
          binding,
          uploadedImageCount: prepared.rewrittenCount,
          ...(rewrittenBody !== undefined ? { rewrittenBody } : {}),
        };
      } catch (error) {
        if (isAuthFailure(error)) {
          await invalidateExpiredAuthForSite(siteUrl);
          const cleaned = await mutatePostLinks((linksStore, markDirty) => {
            const rec = findPostLinkByDocId(linksStore, initialRec.docId);
            if (!rec) return null;
            rec.targetSites = rec.targetSites.filter((u) => u !== siteUrl);
            if (
              Object.keys(rec.bindings ?? {}).length === 0 &&
              rec.targetSites.length === 0
            ) {
              deletePostLinkRecord(linksStore, { docId: rec.docId });
              markDirty();
              return null;
            }
            markDirty();
            return structuredClone(rec);
          }, linksPath);
          return {
            ok: false,
            authInvalid: true,
            error: mT("err.authExpired"),
            docId: cleaned ? cleaned.docId : null,
            localFilePath: targetLocalPath,
            targetSites: cleaned?.targetSites ?? [],
            siteBindings: toSiteBindingsList(initialRec),
          };
        }
        const offline = isNetworkFailure(error);
        let returnedDocId = initialRec.docId;
        let returnedTargetSites = initialRec.targetSites;
        if (!offline) {
          const cleaned = await mutatePostLinks((linksStore, markDirty) => {
            const rec = findPostLinkByDocId(linksStore, initialRec.docId);
            if (!rec) return null;
            rec.targetSites = rec.targetSites.filter((u) => u !== siteUrl);
            if (
              Object.keys(rec.bindings ?? {}).length === 0 &&
              rec.targetSites.length === 0
            ) {
              deletePostLinkRecord(linksStore, { docId: rec.docId });
              markDirty();
              return null;
            }
            markDirty();
            return structuredClone(rec);
          }, linksPath);
          returnedDocId = cleaned ? cleaned.docId : null;
          returnedTargetSites = cleaned?.targetSites ?? [];
        }
        return {
          ok: false,
          offline,
          ...(error?.details?.permissionDenied ? { permissionDenied: true } : {}),
          error: formatSiteConnectionError(error),
          docId: returnedDocId,
          localFilePath: targetLocalPath,
          targetSites: returnedTargetSites,
          siteBindings: toSiteBindingsList(initialRec),
        };
      }
    });
  });

  ipcMain.handle("posts:unbindSite", async (_event, input) => {
    return runWithDraftSyncLock(async () => {
      const siteUrl = normalizeBaseUrl(String(input?.siteUrl ?? ""));
      const validatedLocalPath = input?.localFilePath
        ? await assertPathInWorkspaceRoot(input.localFilePath)
        : null;
      const localWorkspaceDir = await getLocalWorkspaceDir();
      await mkdir(localWorkspaceDir, { recursive: true });

      const sites = await listAllStudioSites();
      const sitesByUrl = new Map(sites.map((s) => [s.url, s]));
      const linksPath = defaultPostLinksPath(process.env);
      const linksStoreSnapshot = await runWithPostLinksLock(() =>
        readPostLinks(linksPath),
      );
      const existingBindingsInput = Array.isArray(input?.existingBindings)
        ? input.existingBindings
        : [];
      let initialRecord =
        findPostLinkByDocId(linksStoreSnapshot, input?.docId) ??
        findPostLinkByLocalPath(linksStoreSnapshot, validatedLocalPath);
      if (!initialRecord) {
        for (const eb of existingBindingsInput) {
          initialRecord = findPostLinkBySitePost(
            linksStoreSnapshot,
            eb?.siteUrl,
            eb?.postId,
          );
          if (initialRecord) break;
        }
      }

      const { conn, client, workspaceDir: siteWorkspaceDir } =
        await getSiteClientContext(siteUrl);

      let targetPostId =
        initialRecord?.bindings?.[siteUrl]?.postId ||
        (input?.postId ? String(input.postId).trim() : "") ||
        existingBindingsInput.find(
          (b) => normalizeBaseUrlSafe(b?.siteUrl) === siteUrl,
        )?.postId ||
        "";

      const isInsideUnboundSiteDir = Boolean(
        validatedLocalPath &&
          isPathInsideDir(siteWorkspaceDir, validatedLocalPath),
      );
      if (!targetPostId && isInsideUnboundSiteDir && validatedLocalPath) {
        try {
          const onDisk = extractPostFromMarkdown(
            await readFile(validatedLocalPath, "utf8"),
          );
          if (onDisk.id) targetPostId = String(onDisk.id);
        } catch {
          // Ignore unreadable disk file
        }
      }

      if (targetPostId) {
        if (!isAuthConnection(conn)) {
          return {
            ok: false,
            authInvalid: true,
            error: mT("err.notAuthenticatedNoDelete"),
            docId: initialRecord?.docId ?? null,
            localFilePath: validatedLocalPath,
            targetSites: [],
            siteBindings: [],
          };
        }
        try {
          await client.archivePost(targetPostId);
          if (isWechatSiteUrl(siteUrl)) {
            invalidateWechatListCache(siteUrl);
          }
          recordArchivedPostKey(siteUrl, targetPostId);
        } catch (error) {
          if (isNotFoundError(error)) {
            recordArchivedPostKey(siteUrl, targetPostId);
          } else if (isAuthFailure(error)) {
            await invalidateExpiredAuthForSite(siteUrl);
            return {
              ok: false,
              authInvalid: true,
              error: mT("err.authExpiredNoDelete"),
              docId: initialRecord?.docId ?? null,
              localFilePath: validatedLocalPath,
              targetSites: [],
              siteBindings: [],
            };
          } else {
            return {
              ok: false,
              error: formatSiteConnectionError(error),
              docId: initialRecord?.docId ?? null,
              localFilePath: validatedLocalPath,
              targetSites: [],
              siteBindings: [],
            };
          }
        }
      }

      /** @type {Map<string, any>} */
      const remainingMap = new Map();
      for (const [bUrl, entry] of Object.entries(initialRecord?.bindings ?? {})) {
        if (bUrl !== siteUrl && entry?.postId) {
          remainingMap.set(bUrl, entry);
        }
      }
      for (const eb of existingBindingsInput) {
        const bUrl = normalizeBaseUrlSafe(eb?.siteUrl);
        if (bUrl && bUrl !== siteUrl && eb?.postId && !remainingMap.has(bUrl)) {
          remainingMap.set(bUrl, eb);
        }
      }
      const remainingBindings = [...remainingMap.entries()].map(([bUrl, b]) => {
        const meta = sitesByUrl.get(bUrl) ?? { url: bUrl, alias: null };
        return {
          siteUrl: bUrl,
          siteAlias: meta.alias ?? null,
          siteName: siteDisplayName(bUrl, meta.alias),
          postId: String(b.postId),
          slug: b.slug ?? "",
          status: b.status ?? "draft",
          publishedAt: b.publishedAt ?? null,
          updatedAt: b.updatedAt ?? new Date().toISOString(),
          publicPath: b.publicPath ?? "",
          hasDraft: false,
          draftUpdatedAt: null,
          syncState: "synced",
        };
      });
      const primaryRemaining = pickPrimaryBinding(remainingBindings);
      const nextStatus = primaryRemaining?.status ?? "draft";
      const nextPublishedAt = primaryRemaining?.publishedAt ?? null;

      let nextLocalPath = validatedLocalPath;
      if (isInsideUnboundSiteDir && validatedLocalPath) {
        try {
          const local = await readLocalPostFile(validatedLocalPath);
          const destPath = buildSafePullPath(
            localWorkspaceDir,
            {
              slug: local.slug,
              title: local.title || "draft",
            },
            await listUsedFilenames(localWorkspaceDir),
          );
          await copyReferencedLocalAssets(
            local.body ?? "",
            path.dirname(validatedLocalPath),
            localWorkspaceDir,
          );
          await writeLocalPostFile(destPath, {
            title: local.title ?? "",
            summary: local.summary ?? "",
            body: local.body ?? "",
            status: nextStatus,
            tags: local.tags ?? [],
            publishedAt: nextPublishedAt,
            bibliography: local.bibliography ?? "",
            citationStyle: normalizeCitationStyle(local.citationStyle),
            updatedAt: new Date().toISOString(),
          });
          await startWorkspaceWatcherForDir(localWorkspaceDir);
          await removeLocalPostFile(validatedLocalPath).catch(() => {});
          nextLocalPath = destPath;
        } catch {
          // Preserve path reference if reading/moving local file failed
        }
      } else if (validatedLocalPath) {
        try {
          const local = await readLocalPostFile(validatedLocalPath);
          const idMatchesUnbound = Boolean(
            targetPostId && local.id && String(local.id) === String(targetPostId),
          );
          if (idMatchesUnbound || remainingBindings.length === 0) {
            await writeLocalPostFile(validatedLocalPath, {
              title: local.title ?? "",
              summary: local.summary ?? "",
              body: local.body ?? "",
              status: nextStatus,
              tags: local.tags ?? [],
              publishedAt: nextPublishedAt,
              bibliography: local.bibliography ?? "",
              citationStyle: normalizeCitationStyle(local.citationStyle),
              updatedAt: new Date().toISOString(),
            });
          }
        } catch {
          // File may not exist on disk yet
        }
      }

      const committed = await mutatePostLinks((linksStore, markDirty) => {
        let rec =
          findPostLinkByDocId(linksStore, initialRecord?.docId ?? input?.docId) ??
          findPostLinkByLocalPath(linksStore, validatedLocalPath) ??
          (nextLocalPath
            ? findPostLinkByLocalPath(linksStore, nextLocalPath)
            : null);
        if (!rec && remainingBindings.length > 0) {
          rec = findOrCreatePostLinkRecord(linksStore, {
            localFilePath: nextLocalPath,
            existingBindings: existingBindingsInput,
          });
        }
        if (!rec) {
          return { docId: null, targetSites: [] };
        }
        seedExistingBindingsIntoRecord(linksStore, rec, existingBindingsInput);
        if (nextLocalPath) {
          rec.localFilePath = path.resolve(nextLocalPath);
        }
        removePostLinkBinding(linksStore, {
          docId: rec.docId,
          siteUrl,
          removeFromTargets: true,
        });
        rec.targetSites = [
          ...new Set([
            ...(rec.targetSites ?? []).filter((u) => u !== siteUrl),
            ...Object.keys(rec.bindings ?? {}),
          ]),
        ];
        if (
          Object.keys(rec.bindings ?? {}).length === 0 &&
          rec.targetSites.length === 0
        ) {
          deletePostLinkRecord(linksStore, { docId: rec.docId });
          markDirty();
          return { docId: null, targetSites: [] };
        }
        rec.updatedAt = new Date().toISOString();
        markDirty();
        return { docId: rec.docId, targetSites: [...rec.targetSites] };
      }, linksPath);

      return {
        ok: true,
        docId: committed.docId,
        localFilePath: nextLocalPath,
        previousLocalFilePath: validatedLocalPath,
        targetSites: committed.targetSites,
        siteBindings: remainingBindings,
        status: nextStatus,
        publishedAt: nextPublishedAt,
      };
    });
  });

  ipcMain.handle("posts:saveDraftMulti", async (_event, input) => {
    return runWithDraftSyncLock(async () => {
      const localWorkspaceDir = await getLocalWorkspaceDir();
      await mkdir(localWorkspaceDir, { recursive: true });
      const validatedLocalPath = input?.localFilePath
        ? await assertPathInWorkspaceRoot(input.localFilePath)
        : null;
      const targetLocalPath =
        validatedLocalPath ||
        buildSafePullPath(
          localWorkspaceDir,
          { title: String(input?.title ?? "draft") || "draft" },
          await listUsedFilenames(localWorkspaceDir),
        );
      const editGeneration = localEditGeneration(targetLocalPath);
      const baseDir = path.dirname(targetLocalPath);
      const rawBody = String(input?.body ?? "");

      const bindingsInput = Array.isArray(input?.bindings) ? input.bindings : [];
      const existingBindingsInput = Array.isArray(input?.existingBindings)
        ? input.existingBindings
        : [];
      const inputTargets = Array.isArray(input?.targetSites)
        ? input.targetSites
        : [];

      const linksPath = defaultPostLinksPath(process.env);
      const linksSnapshot = await runWithPostLinksLock(() =>
        readPostLinks(linksPath),
      );
      let initialRecord =
        findPostLinkByDocId(linksSnapshot, input?.docId) ??
        findPostLinkByLocalPath(linksSnapshot, targetLocalPath);
      if (!initialRecord) {
        for (const b of [...bindingsInput, ...existingBindingsInput]) {
          initialRecord = findPostLinkBySitePost(
            linksSnapshot,
            b?.siteUrl,
            b?.postId,
          );
          if (initialRecord) break;
        }
      }

      /** @type {Map<string, { siteUrl: string, postId: string, status: string }>} */
      const bindingWorkMap = new Map();
      for (const [sUrl, b] of Object.entries(initialRecord?.bindings ?? {})) {
        if (b?.postId) {
          bindingWorkMap.set(sUrl, {
            siteUrl: sUrl,
            postId: String(b.postId),
            status: b.status ?? "draft",
          });
        }
      }
      for (const eb of existingBindingsInput) {
        const sUrl = normalizeBaseUrlSafe(eb?.siteUrl);
        if (sUrl && eb?.postId && !bindingWorkMap.has(sUrl)) {
          bindingWorkMap.set(sUrl, {
            siteUrl: sUrl,
            postId: String(eb.postId),
            status: eb.status ?? "draft",
          });
        }
      }
      for (const b of bindingsInput) {
        const sUrl = normalizeBaseUrlSafe(b?.siteUrl);
        if (sUrl && b?.postId) {
          bindingWorkMap.set(sUrl, {
            siteUrl: sUrl,
            postId: String(b.postId),
            status: b.status ?? bindingWorkMap.get(sUrl)?.status ?? "draft",
          });
        }
      }

      const targetSiteSet = new Set();
      for (const rawUrl of [
        ...(initialRecord?.targetSites ?? []),
        ...inputTargets,
        ...bindingWorkMap.keys(),
      ]) {
        const norm = normalizeBaseUrlSafe(rawUrl);
        if (norm) targetSiteSet.add(norm);
      }

      if (bindingWorkMap.size === 0 && targetSiteSet.size === 0) {
        return {
          ok: true,
          docId: initialRecord?.docId ?? null,
          localFilePath: targetLocalPath,
          targetSites: [],
          siteBindings: [],
          results: [],
          uploadedImageCount: 0,
        };
      }

      /** @type {Array<{ mode: "update", siteUrl: string, postId: string, status: string } | { mode: "create-draft", siteUrl: string }>} */
      const workItems = [
        ...[...bindingWorkMap.values()].map((b) => ({
          mode: /** @type {const} */ ("update"),
          ...b,
        })),
        ...[...targetSiteSet]
          .filter((url) => !bindingWorkMap.has(url))
          .map((siteUrl) => ({
            mode: /** @type {const} */ ("create-draft"),
            siteUrl,
          })),
      ];

      const sites = await listAllStudioSites();
      const sitesByUrl = new Map(sites.map((s) => [s.url, s]));
      const ownerSiteUrl = await findOwnerSiteForLocalPath(targetLocalPath, sites);
      const originSiteUrl = pickOriginBlogSiteUrl(
        input?.originSiteUrl,
        ...bindingWorkMap.keys(),
      );
      const sharedSlug = resolveTargetSharedSlug({
        record: initialRecord,
        extraSlugs: [
          ...bindingsInput
            .filter((b) => !isWechatSiteUrl(b?.siteUrl))
            .map((b) => b?.slug),
          ...existingBindingsInput
            .filter((b) => !isWechatSiteUrl(b?.siteUrl))
            .map((b) => b?.slug),
          input?.slug,
        ],
        forLivePublish: false,
        title: input?.title,
      });

      const results = await Promise.all(
        workItems
          .filter((item) => !isWechatSiteUrl(item.siteUrl))
          .map(async (item) => {
          const siteUrl = item.siteUrl;
          const siteMeta = sitesByUrl.get(siteUrl) ?? {
            url: siteUrl,
            alias: null,
          };
          const { conn, client, workspaceDir } = await getSiteClientContext(
            siteUrl,
          );
          if (!isAuthConnection(conn)) {
            return {
              siteUrl,
              ok: false,
              authInvalid: true,
              error: mT("err.notAuthenticated"),
            };
          }
          try {
            const prepared = await prepareBodyForSite({
              body: rawBody,
              baseDir,
              workspaceDir,
              siteUrl,
              client,
              originSiteUrl,
              linkRecord: initialRecord,
              linksStore: null,
            });
            let saved;
            if (item.mode === "create-draft") {
              const payload = buildCreatePayload({
                title: String(input?.title ?? ""),
                summary: String(input?.summary ?? ""),
                body: prepared.body,
                status: "draft",
                tags: Array.isArray(input?.tags) ? input.tags : [],
                ...(sharedSlug ? { slug: sharedSlug } : {}),
                publishedAt: null,
                bibliography:
                  typeof input?.bibliography === "string"
                    ? input.bibliography
                    : "",
                citationStyle: normalizeCitationStyle(input?.citationStyle),
              });
              saved = await createPostWithSlugFallback(client, payload, {
                forLivePublish: false,
                title: input?.title,
              });
            } else if (isLivePostStatus(item.status)) {
              const packedDraftBody = embedCitationFrontmatter(prepared.body, {
                bibliography:
                  typeof input?.bibliography === "string"
                    ? input.bibliography
                    : "",
                citationStyle: normalizeCitationStyle(input?.citationStyle),
              });
              saved = await saveOrDropStagedDraft(
                client,
                item.postId,
                {
                  title: String(input?.title ?? ""),
                  ...(input?.summary !== undefined
                    ? { summary: String(input.summary) }
                    : {}),
                  body: packedDraftBody,
                  tags: Array.isArray(input?.tags) ? input.tags : [],
                  ...(input?.hasPublishedAt
                    ? { publishedAt: input.publishedAt ?? null }
                    : {}),
                },
                {
                  skipSummaryOnlyDraft:
                    unsupportedDraftSummarySites.has(siteUrl),
                },
              );
            } else {
              const existing = await client.getPost(item.postId);
              const requestedSlug =
                sharedSlug && normalizeSharedSlug(existing.slug) !== sharedSlug
                  ? sharedSlug
                  : undefined;
              const updated = await updatePostWithSlugFallback(
                client,
                item.postId,
                existing,
                (nextSlug) =>
                  buildUpdatePayload(existing, {
                    title: String(input?.title ?? ""),
                    ...(input?.summary !== undefined
                      ? { summary: input.summary }
                      : {}),
                    body: prepared.body,
                    status: "draft",
                    tags: Array.isArray(input?.tags) ? input.tags : [],
                    ...(nextSlug ? { slug: nextSlug } : {}),
                    hasPublishedAt: Boolean(input?.hasPublishedAt),
                    publishedAt: input?.publishedAt ?? null,
                    bibliography: input?.bibliography ?? null,
                    citationStyle: input?.citationStyle ?? "apa",
                  }),
                {
                  requestedSlug,
                  forLivePublish: false,
                  title: input?.title,
                },
              );
              saved = updated.post;
            }
            const enriched = enrichPost(saved);
            recordRemoteMutation(siteUrl, enriched.id, {
              invalidateCount: item.mode === "create-draft",
            });
            const working = effectiveWorkingPost(enriched);
            const isLiveDraftUpdate =
              item.mode === "update" && isLivePostStatus(item.status);
            const { effectiveWorking, summaryUnsupported } = isLiveDraftUpdate
              ? reconcileDraftSummaryResult(
                  siteUrl,
                  working,
                  typeof input?.summary === "string"
                    ? input.summary
                    : undefined,
                )
              : { effectiveWorking: working, summaryUnsupported: false };
            const binding = buildSiteBindingFromRemote(
              siteMeta,
              enriched,
              summaryUnsupported ? "modified" : "synced",
              false,
            );
            if (summaryUnsupported) {
              binding.hasDraft = true;
            }
            return {
              siteUrl,
              ok: true,
              enriched,
              working: effectiveWorking,
              binding,
              summaryUnsupported,
              bindingEntry: {
                postId: binding.postId,
                slug: binding.slug,
                status: binding.status,
                excludeFromRss: Boolean(binding.excludeFromRss),
                publishedAt: binding.publishedAt,
                publicPath: binding.publicPath,
                updatedAt: effectiveWorking.updatedAt || binding.updatedAt,
                lastSyncedAt: new Date().toISOString(),
              },
              uploadedImageCount: prepared.rewrittenCount,
              uploadedAssets: prepared.uploadedAssetEntries,
            };
          } catch (error) {
            if (isAuthFailure(error)) {
              await invalidateExpiredAuthForSite(siteUrl);
              return {
                siteUrl,
                ok: false,
                authInvalid: true,
                error: mT("err.authExpiredShort"),
              };
            }
            return {
              siteUrl,
              ok: false,
              offline: isNetworkFailure(error),
              error: formatSiteConnectionError(error),
            };
          }
        }),
      );

      const succeeded = results.filter((r) => r.ok);
      const shouldTrackRecord = Boolean(
        initialRecord ||
          targetSiteSet.size > 1 ||
          (targetSiteSet.size > 0 &&
            isPathInsideDir(localWorkspaceDir, targetLocalPath)),
      );

      let committedRecord = null;
      if (shouldTrackRecord) {
        committedRecord = await mutatePostLinks((linksStore, markDirty) => {
          const rec = findOrCreatePostLinkRecord(linksStore, {
            docId: initialRecord?.docId ?? input?.docId,
            localFilePath: targetLocalPath,
            existingBindings: [...bindingsInput, ...existingBindingsInput],
          });
          rec.localFilePath = path.resolve(targetLocalPath);
          seedExistingBindingsIntoRecord(linksStore, rec, [
            ...bindingsInput,
            ...existingBindingsInput,
          ]);
          for (const r of succeeded) {
            upsertPostLinkBinding(linksStore, {
              docId: rec.docId,
              localFilePath: targetLocalPath,
              siteUrl: r.siteUrl,
              binding: r.bindingEntry,
              addToTargets: true,
            });
            for (const asset of r.uploadedAssets ?? []) {
              recordPostLinkUploadedAsset(linksStore, {
                docId: rec.docId,
                siteUrl: r.siteUrl,
                rawKey: asset.rawKey,
                remoteUrl: asset.remoteUrl,
              });
            }
          }
          rec.targetSites = [
            ...new Set([
              ...(rec.targetSites ?? []),
              ...targetSiteSet,
              ...Object.keys(rec.bindings ?? {}),
            ]),
          ];
          rec.updatedAt = new Date().toISOString();
          markDirty();
          return structuredClone(rec);
        }, linksPath);
      }

      const isSingleSite =
        workItems.length === 1 &&
        !isWechatSiteUrl(workItems[0].siteUrl) &&
        succeeded.length === 1 &&
        (!committedRecord ||
          Object.keys(committedRecord.bindings ?? {}).length <= 1);
      const totalUploaded = succeeded.reduce(
        (sum, r) => sum + (r.uploadedImageCount ?? 0),
        0,
      );
      let localWriteSkipped = false;
      if (succeeded.length > 0) {
        const primary = succeeded[0];
        const ownerHit = ownerSiteUrl
          ? succeeded.find((r) => r.siteUrl === ownerSiteUrl)
          : null;
        const ownerBinding = ownerSiteUrl
          ? bindingWorkMap.get(ownerSiteUrl)
          : null;
        const ownerPostId = ownerHit?.enriched.id ?? ownerBinding?.postId;
        const ownerPostSlug = ownerHit?.enriched.slug ?? undefined;

        const postToWrite =
          isSingleSite && (!ownerSiteUrl || ownerHit)
            ? primary.working
            : {
                ...(ownerSiteUrl && ownerPostId
                  ? {
                      id: ownerPostId,
                      ...(ownerPostSlug ? { slug: ownerPostSlug } : {}),
                    }
                  : {}),
                title: String(input?.title ?? ""),
                summary:
                  typeof input?.summary === "string"
                    ? input.summary
                    : (primary.working.summary ?? ""),
                body: rawBody,
                status: primary.enriched.status,
                tags: Array.isArray(input?.tags) ? input.tags : [],
                publishedAt: primary.enriched.publishedAt ?? null,
                bibliography:
                  typeof input?.bibliography === "string"
                    ? input.bibliography
                    : "",
                citationStyle: normalizeCitationStyle(input?.citationStyle),
                updatedAt: primary.working.updatedAt,
              };
        const canMarkSynced = Boolean(
          results.length > 0 &&
            succeeded.length === results.length &&
            isSingleSite &&
            (!ownerSiteUrl || ownerHit) &&
            !primary.summaryUnsupported,
        );
        localWriteSkipped = !(await writeLocalPostFileIfUnchanged(
          targetLocalPath,
          postToWrite,
          editGeneration,
          canMarkSynced ? { markSynced: true } : { clearSyncedHash: true },
        ));
        if (
          isSingleSite &&
          totalUploaded > 0 &&
          activeDraft &&
          ((activeDraft.id && activeDraft.id === primary.enriched.id) ||
            (activeDraft.localFilePath &&
              activeDraft.localFilePath === targetLocalPath)) &&
          activeDraft.body === rawBody
        ) {
          activeDraft = { ...activeDraft, body: primary.working.body };
        }
        if (isSingleSite) {
          await flushPendingAssetCleanup(path.dirname(targetLocalPath));
        }
      }

      const currentWechatHash = computeWechatLocalHash({
        title: String(input?.title ?? ""),
        summary:
          typeof input?.summary === "string" ? input.summary : "",
        body: rawBody,
        bibliography:
          typeof input?.bibliography === "string" ? input.bibliography : "",
        citationStyle: normalizeCitationStyle(input?.citationStyle),
        wechatMeta: committedRecord?.wechatMeta ?? initialRecord?.wechatMeta ?? null,
      });

      const siteBindings = committedRecord
        ? Object.entries(committedRecord.bindings ?? {}).map(([sUrl, b]) => {
            const hit = succeeded.find((r) => r.siteUrl === sUrl);
            if (hit?.binding) return hit.binding;
            const fail = results.find((r) => !r.ok && r.siteUrl === sUrl);
            const siteMeta = sitesByUrl.get(sUrl) ?? { url: sUrl, alias: null };
            const isWechat = isWechatSiteUrl(sUrl);
            if (isWechat) {
              const wechatSyncState =
                b.syncedLocalHash && b.syncedLocalHash === currentWechatHash
                  ? "synced"
                  : "modified";
              return {
                siteUrl: sUrl,
                siteAlias: siteMeta.alias ?? null,
                siteName: siteDisplayName(sUrl, siteMeta.alias),
                postId: b.postId,
                slug: b.slug ?? "",
                status: b.status ?? "draft",
                publishedAt: b.publishedAt ?? null,
                updatedAt: b.updatedAt ?? new Date().toISOString(),
                publicPath: b.publicPath ?? "",
                hasDraft: false,
                draftUpdatedAt: null,
                syncState: wechatSyncState,
                remoteKind:
                  b.remoteKind ??
                  (/^(?:pub:|pub-pending:|mass:)/.test(String(b.postId ?? ""))
                    ? "published"
                    : "draft"),
                ...(b.remoteUrl ? { remoteUrl: b.remoteUrl } : {}),
                ...(b.bundleId ? { bundleId: b.bundleId } : {}),
                ...(typeof b.articleIndex === "number"
                  ? { articleIndex: b.articleIndex }
                  : {}),
                ...(typeof b.articleCount === "number"
                  ? { articleCount: b.articleCount }
                  : {}),
                ...(b.msgId ? { msgId: b.msgId } : {}),
                ...(b.msgDataId ? { msgDataId: b.msgDataId } : {}),
              };
            }
            return {
              siteUrl: sUrl,
              siteAlias: siteMeta.alias ?? null,
              siteName: siteDisplayName(sUrl, siteMeta.alias),
              postId: b.postId,
              slug: b.slug ?? "",
              status: b.status ?? "draft",
              publishedAt: b.publishedAt ?? null,
              updatedAt: b.updatedAt ?? new Date().toISOString(),
              publicPath: b.publicPath ?? "",
              hasDraft: Boolean(
                isLivePostStatus(b.status ?? "draft") && fail,
              ),
              draftUpdatedAt: null,
              syncState: fail ? "modified" : "synced",
              ...(fail?.offline ? { offline: true } : {}),
            };
          })
        : succeeded.filter((r) => r.binding).map((r) => r.binding);
      const effectiveTargets = committedRecord
        ? committedRecord.targetSites
        : [...targetSiteSet];
      const primaryOk = succeeded[0] ?? null;

      return {
        ok: succeeded.length === results.length,
        docId: committedRecord?.docId ?? null,
        localFilePath: targetLocalPath,
        targetSites: effectiveTargets,
        siteBindings,
        results: results.map((r) => ({
          siteUrl: r.siteUrl,
          ok: r.ok,
          error: r.error,
          authInvalid: r.authInvalid,
          ...(typeof r.offline === "boolean" ? { offline: r.offline } : {}),
          binding: r.binding,
          uploadedImageCount: r.uploadedImageCount,
          ...(isSingleSite && r.working
            ? { rewrittenBody: r.working.body }
            : {}),
        })),
        uploadedImageCount: totalUploaded,
        localWriteSkipped,
        ...(primaryOk
          ? {
              post: {
                ...primaryOk.enriched,
                docId: committedRecord?.docId ?? null,
                siteUrl: primaryOk.siteUrl,
                targetSites: effectiveTargets,
                siteBindings,
                title: isSingleSite
                  ? primaryOk.working.title
                  : String(input?.title ?? ""),
                summary: isSingleSite
                  ? (primaryOk.working.summary ?? "")
                  : typeof input?.summary === "string"
                    ? input.summary
                    : (primaryOk.working.summary ?? ""),
                body: isSingleSite ? primaryOk.working.body : rawBody,
                tags: isSingleSite
                  ? primaryOk.working.tags
                  : Array.isArray(input?.tags)
                    ? input.tags
                    : [],
                bibliography: isSingleSite
                  ? (primaryOk.working.bibliography ?? "")
                  : typeof input?.bibliography === "string"
                    ? input.bibliography
                    : "",
                citationStyle: normalizeCitationStyle(
                  isSingleSite
                    ? primaryOk.working.citationStyle
                    : input?.citationStyle,
                ),
                publishedAt: primaryOk.enriched.publishedAt,
                draft: primaryOk.enriched.draft ?? null,
                hasDraft: siteBindings.some((b) => b.hasDraft),
                draftUpdatedAt: primaryOk.enriched.draft?.updatedAt ?? null,
                localFilePath: targetLocalPath,
                localFilename: path.basename(targetLocalPath),
                syncState:
                  succeeded.length === results.length &&
                  !succeeded.some((r) => r.summaryUnsupported)
                    ? "synced"
                    : "modified",
                key: committedRecord
                  ? `doc:${committedRecord.docId}`
                  : `site:${primaryOk.siteUrl}::${primaryOk.enriched.id ?? primaryOk.enriched.slug}`,
              },
            }
          : {}),
      };
    });
  });

  ipcMain.handle("wechat:syncDrafts", async (_event, input) => {
    return runWithDraftSyncLock(async () => {
      const localWorkspaceDir = await getLocalWorkspaceDir();
      await mkdir(localWorkspaceDir, { recursive: true });
      const validatedLocalPath = input?.localFilePath
        ? await assertPathInWorkspaceRoot(input.localFilePath).catch(() => null)
        : null;
      const existingBindingsInput = Array.isArray(input?.existingBindings)
        ? input.existingBindings
        : [];

      const linksPath = defaultPostLinksPath(process.env);
      const linksSnapshot = await runWithPostLinksLock(() =>
        readPostLinks(linksPath),
      );
      let initialRecord =
        findPostLinkByDocId(linksSnapshot, input?.docId) ??
        (validatedLocalPath
          ? findPostLinkByLocalPath(linksSnapshot, validatedLocalPath)
          : null);
      if (!initialRecord) {
        for (const b of existingBindingsInput) {
          initialRecord = findPostLinkBySitePost(
            linksSnapshot,
            b?.siteUrl,
            b?.postId,
          );
          if (initialRecord) break;
        }
      }

      if (!initialRecord) {
        return {
          ok: true,
          docId: null,
          results: [],
          siteBindings: [],
        };
      }

      const targetLocalPath =
        validatedLocalPath || initialRecord.localFilePath || "";
      const baseDir = targetLocalPath
        ? path.dirname(targetLocalPath)
        : localWorkspaceDir;
      const rawBody = String(input?.body ?? "");
      const requestedSiteSet =
        Array.isArray(input?.siteUrls) && input.siteUrls.length > 0
          ? new Set(
              input.siteUrls
                .map((u) => normalizeBaseUrlSafe(u))
                .filter(Boolean),
            )
          : null;

      const candidates = Object.entries(initialRecord.bindings ?? {}).filter(
        ([siteUrl, binding]) => {
          if (!isWechatSiteUrl(siteUrl)) return false;
          if (requestedSiteSet && !requestedSiteSet.has(siteUrl)) return false;
          if (!binding?.postId) return false;
          if (
            /^(?:pub:|pub-pending:|mass:)/.test(String(binding.postId))
          ) {
            return false;
          }
          const kind =
            binding.remoteKind ??
            (binding.status === "published" ? "published" : "draft");
          return kind === "draft";
        },
      );

      const sites = await listAllStudioSites();
      const sitesByUrl = new Map(sites.map((s) => [s.url, s]));

      const hasWechatMetaPayload = Boolean(
        input?.wechatPayload &&
          typeof input.wechatPayload === "object" &&
          Object.hasOwn(input.wechatPayload, "meta"),
      );
      const effectiveWechatMeta = hasWechatMetaPayload
        ? input.wechatPayload.meta
        : (initialRecord.wechatMeta ?? null);

      const currentWechatHash = computeWechatLocalHash({
        title: String(input?.title ?? ""),
        summary: typeof input?.summary === "string" ? input.summary : "",
        body: rawBody,
        bibliography:
          typeof input?.bibliography === "string" ? input.bibliography : "",
        citationStyle: normalizeCitationStyle(input?.citationStyle),
        wechatMeta: effectiveWechatMeta,
      });

      let resolvedBlogPublicUrl = null;
      const originSiteUrl = pickOriginBlogSiteUrl(
        input?.originSiteUrl,
        ...Object.keys(initialRecord.bindings ?? {}),
      );
      for (const [bUrl, bEntry] of Object.entries(
        initialRecord.bindings ?? {},
      )) {
        if (isWechatSiteUrl(bUrl)) continue;
        if (isLivePostStatus(bEntry?.status) && bEntry?.publicPath) {
          const p = String(bEntry.publicPath);
          resolvedBlogPublicUrl = /^https?:\/\//i.test(p)
            ? p
            : `${bUrl.replace(/\/+$/, "")}${p}`;
          break;
        }
      }

      /** @type {any[]} */
      const results = [];
      for (const [siteUrl, binding] of candidates) {
        const siteMeta = sitesByUrl.get(siteUrl) ?? {
          url: siteUrl,
          alias: null,
        };
        const { conn, client } = await getSiteClientContext(siteUrl);
        if (!isAuthConnection(conn)) {
          results.push({
            siteUrl,
            ok: false,
            authInvalid: true,
            error: mT("err.notAuthenticated"),
          });
          continue;
        }
        if (!input?.force && conn.wechat?.autoSyncDraft === false) {
          results.push({
            siteUrl,
            ok: true,
            skipped: true,
            reason: "disabled",
          });
          continue;
        }
        if (
          !input?.force &&
          binding.syncedLocalHash &&
          binding.syncedLocalHash === currentWechatHash
        ) {
          results.push({
            siteUrl,
            ok: true,
            skipped: true,
            reason: "unchanged",
          });
          continue;
        }
        try {
          const pushed = await pushArticleToWechatSite({
            client,
            conn,
            siteMeta,
            rawBody,
            preRenderedHtml: String(input?.wechatPayload?.html ?? ""),
            preRenderedPlainText: String(input?.wechatPayload?.plainText ?? ""),
            title: String(input?.title ?? ""),
            summary: typeof input?.summary === "string" ? input.summary : "",
            bibliography:
              typeof input?.bibliography === "string"
                ? input.bibliography
                : "",
            citationStyle: normalizeCitationStyle(input?.citationStyle),
            wechatMeta: effectiveWechatMeta,
            publishMode: "draft",
            baseDir,
            originSiteUrl,
            linkRecord: initialRecord,
            existingBinding: binding,
            resolvedBlogPublicUrl,
            resolveLocalAssetPath: targetLocalPath
              ? (assetUrl) =>
                  resolveAssetFromCandidateDirs(
                    targetLocalPath,
                    assetUrl,
                    workspaceRoot,
                  )
              : undefined,
            fetchImpl: wechatTimeoutFetch,
          });
          results.push({
            siteUrl,
            ok: true,
            skipped: false,
            binding: pushed.binding,
            bindingEntry: pushed.bindingEntry,
            uploadedImageCount: pushed.uploadedImageCount,
            uploadedAssets: pushed.uploadedAssets,
          });
          invalidateWechatListCache(siteUrl);
        } catch (error) {
          const permissionDenied = Boolean(error?.details?.permissionDenied);
          if (isAuthFailure(error)) {
            await invalidateExpiredAuthForSite(siteUrl);
            results.push({
              siteUrl,
              ok: false,
              authInvalid: true,
              permissionDenied,
              error: mT("err.authExpired"),
            });
          } else {
            results.push({
              siteUrl,
              ok: false,
              offline: isNetworkFailure(error),
              permissionDenied,
              error: formatSiteConnectionError(error),
            });
          }
        }
      }

      const syncedUpdates = results.filter((r) => r.ok && !r.skipped);
      let committedRecord = initialRecord;
      if (syncedUpdates.length > 0) {
        committedRecord = await mutatePostLinks((linksStore, markDirty) => {
          const rec = findOrCreatePostLinkRecord(linksStore, {
            docId: initialRecord.docId,
            localFilePath: targetLocalPath || initialRecord.localFilePath,
          });
          for (const r of syncedUpdates) {
            upsertPostLinkBinding(linksStore, {
              docId: rec.docId,
              localFilePath: targetLocalPath || initialRecord.localFilePath,
              siteUrl: r.siteUrl,
              binding: r.bindingEntry,
              addToTargets: true,
            });
            for (const asset of r.uploadedAssets ?? []) {
              recordPostLinkUploadedAsset(linksStore, {
                docId: rec.docId,
                siteUrl: r.siteUrl,
                rawKey: asset.rawKey,
                remoteUrl: asset.remoteUrl,
              });
            }
          }
          rec.updatedAt = new Date().toISOString();
          markDirty();
          return structuredClone(rec);
        }, linksPath);
      }

      const siteBindings = Object.entries(committedRecord.bindings ?? {}).map(
        ([sUrl, b]) => {
          const hit = syncedUpdates.find((r) => r.siteUrl === sUrl);
          if (hit?.binding) return hit.binding;
          const fail = results.find((r) => !r.ok && r.siteUrl === sUrl);
          const siteMeta = sitesByUrl.get(sUrl) ?? { url: sUrl, alias: null };
          const isWechat = isWechatSiteUrl(sUrl);
          if (isWechat) {
            const wechatSyncState =
              b.syncedLocalHash && b.syncedLocalHash === currentWechatHash
                ? "synced"
                : "modified";
            return {
              siteUrl: sUrl,
              siteAlias: siteMeta.alias ?? null,
              siteName: siteDisplayName(sUrl, siteMeta.alias),
              postId: b.postId,
              slug: b.slug ?? "",
              status: b.status ?? "draft",
              publishedAt: b.publishedAt ?? null,
              updatedAt: b.updatedAt ?? new Date().toISOString(),
              publicPath: b.publicPath ?? "",
              hasDraft: false,
              draftUpdatedAt: null,
              syncState: wechatSyncState,
              remoteKind:
                b.remoteKind ??
                (/^(?:pub:|pub-pending:|mass:)/.test(String(b.postId ?? ""))
                  ? "published"
                  : "draft"),
              ...(b.remoteUrl ? { remoteUrl: b.remoteUrl } : {}),
              ...(b.bundleId ? { bundleId: b.bundleId } : {}),
              ...(typeof b.articleIndex === "number"
                ? { articleIndex: b.articleIndex }
                : {}),
              ...(typeof b.articleCount === "number"
                ? { articleCount: b.articleCount }
                : {}),
              ...(b.msgId ? { msgId: b.msgId } : {}),
              ...(b.msgDataId ? { msgDataId: b.msgDataId } : {}),
            };
          }
          return {
            siteUrl: sUrl,
            siteAlias: siteMeta.alias ?? null,
            siteName: siteDisplayName(sUrl, siteMeta.alias),
            postId: b.postId,
            slug: b.slug ?? "",
            status: b.status ?? "draft",
            ...(b.excludeFromRss ? { excludeFromRss: true } : {}),
            publishedAt: b.publishedAt ?? null,
            updatedAt: b.updatedAt ?? new Date().toISOString(),
            publicPath: b.publicPath ?? "",
            hasDraft: Boolean(
              isLivePostStatus(b.status ?? "draft") && fail,
            ),
            draftUpdatedAt: null,
            syncState: fail ? "modified" : "synced",
            ...(fail?.offline ? { offline: true } : {}),
          };
        },
      );

      return {
        ok: results.every((r) => r.ok),
        docId: committedRecord.docId,
        localFilePath: targetLocalPath,
        targetSites: committedRecord.targetSites ?? [],
        siteBindings,
        results: results.map((r) => ({
          siteUrl: r.siteUrl,
          ok: r.ok,
          ...(r.skipped ? { skipped: true, reason: r.reason } : {}),
          ...(r.error ? { error: r.error } : {}),
          ...(r.authInvalid ? { authInvalid: true } : {}),
          ...(typeof r.offline === "boolean" ? { offline: r.offline } : {}),
          ...(r.permissionDenied ? { permissionDenied: true } : {}),
          ...(r.binding ? { binding: r.binding } : {}),
          ...(typeof r.uploadedImageCount === "number"
            ? { uploadedImageCount: r.uploadedImageCount }
            : {}),
        })),
      };
    });
  });

  ipcMain.handle("posts:discardDraftMulti", async (_event, input) => {
    return runWithDraftSyncLock(async () => {
      const validatedLocalPath = input?.localFilePath
        ? await assertPathInWorkspaceRoot(input.localFilePath)
        : null;
      const bindingsInput = Array.isArray(input?.bindings) ? input.bindings : [];
      if (bindingsInput.length === 0) {
        throw new Error(mT("err.noDiscardBindings"));
      }

      const sites = await listAllStudioSites();
      const sitesByUrl = new Map(sites.map((s) => [s.url, s]));
      const linksPath = defaultPostLinksPath(process.env);
      const linksSnapshot = await runWithPostLinksLock(() =>
        readPostLinks(linksPath),
      );
      const initialRecord =
        findPostLinkByDocId(linksSnapshot, input?.docId) ??
        findPostLinkByLocalPath(linksSnapshot, validatedLocalPath);

      const errors = [];
      const discarded = [];
      for (const b of bindingsInput) {
        const siteUrl = normalizeBaseUrl(String(b.siteUrl));
        if (isWechatSiteUrl(siteUrl)) continue;
        const postId = String(b.postId);
        const siteMeta = sitesByUrl.get(siteUrl) ?? { url: siteUrl, alias: null };
        const { conn, client } = await getSiteClientContext(siteUrl);
        if (!isAuthConnection(conn)) {
          errors.push({ siteUrl, error: mT("err.notAuthenticated") });
          continue;
        }
        try {
          const saved = await client.discardPostDraft(postId);
          const enriched = enrichPost(saved);
          const binding = buildSiteBindingFromRemote(
            siteMeta,
            enriched,
            "synced",
            false,
          );
          discarded.push({ siteUrl, enriched, binding });
        } catch (error) {
          if (isAuthFailure(error)) {
            await invalidateExpiredAuthForSite(siteUrl);
          }
          errors.push({
            siteUrl,
            error: formatSiteConnectionError(error),
          });
        }
      }

      let committedRecord = initialRecord;
      if (initialRecord && discarded.length > 0) {
        committedRecord = await mutatePostLinks((linksStore, markDirty) => {
          const rec = findPostLinkByDocId(linksStore, initialRecord.docId);
          if (!rec) return null;
          for (const d of discarded) {
            upsertPostLinkBinding(linksStore, {
              docId: rec.docId,
              localFilePath: validatedLocalPath,
              siteUrl: d.siteUrl,
              binding: {
                postId: d.binding.postId,
                slug: d.binding.slug,
                status: d.binding.status,
                publishedAt: d.binding.publishedAt,
                publicPath: d.binding.publicPath,
                updatedAt: d.binding.updatedAt,
                lastSyncedAt: new Date().toISOString(),
              },
            });
          }
          markDirty();
          return structuredClone(rec);
        }, linksPath);
      }

      if (discarded.length === 0) {
        return { ok: false, errors };
      }

      const discardedBySite = new Map(discarded.map((d) => [d.siteUrl, d]));
      const siteBindings = committedRecord
        ? Object.entries(committedRecord.bindings ?? {}).map(([sUrl, b]) => {
            const disc = discardedBySite.get(sUrl);
            if (disc) return disc.binding;
            const meta = sitesByUrl.get(sUrl) ?? { url: sUrl, alias: null };
            return {
              siteUrl: sUrl,
              siteAlias: meta.alias ?? null,
              siteName: siteDisplayName(sUrl, meta.alias),
              postId: String(b.postId),
              slug: b.slug ?? "",
              status: b.status ?? "draft",
              publishedAt: b.publishedAt ?? null,
              updatedAt: b.updatedAt ?? new Date().toISOString(),
              publicPath: b.publicPath ?? "",
              hasDraft: false,
              draftUpdatedAt: null,
              syncState: "synced",
            };
          })
        : discarded.map((d) => d.binding);

      const primary = discarded[0];
      const targetLocalPath = validatedLocalPath || primary.enriched.slug;
      const ownerSiteUrl = validatedLocalPath
        ? await findOwnerSiteForLocalPath(validatedLocalPath, sites)
        : null;
      const isSingleSite =
        !committedRecord ||
        Object.keys(committedRecord.bindings ?? {}).length <= 1;
      if (validatedLocalPath) {
        if (isSingleSite && (!ownerSiteUrl || ownerSiteUrl === primary.siteUrl)) {
          await writeLocalPostFile(
            validatedLocalPath,
            primary.enriched,
            errors.length === 0 ? { markSynced: true } : { clearSyncedHash: true },
          );
        } else {
          const ownerBinding = ownerSiteUrl
            ? committedRecord?.bindings?.[ownerSiteUrl]
            : null;
          await writeLocalPostFile(validatedLocalPath, {
            ...(ownerSiteUrl && ownerBinding
              ? {
                  id: ownerBinding.postId,
                  ...(ownerBinding.slug ? { slug: ownerBinding.slug } : {}),
                }
              : {}),
            title: primary.enriched.title ?? "",
            summary: primary.enriched.summary ?? "",
            body: primary.enriched.body ?? "",
            status: primary.enriched.status ?? "draft",
            tags: primary.enriched.tags ?? [],
            publishedAt: primary.enriched.publishedAt ?? null,
            bibliography: primary.enriched.bibliography ?? "",
            citationStyle: normalizeCitationStyle(
              primary.enriched.citationStyle,
            ),
            updatedAt: primary.enriched.updatedAt,
          });
        }
      }
      return {
        ok: errors.length === 0,
        localFilePath: validatedLocalPath,
        ...(errors.length > 0 ? { errors } : {}),
        post: {
          ...primary.enriched,
          docId: committedRecord?.docId ?? null,
          siteUrl: primary.siteUrl,
          targetSites: committedRecord
            ? committedRecord.targetSites
            : siteBindings.map((b) => b.siteUrl),
          siteBindings,
          draft: null,
          hasDraft: siteBindings.some((b) => b.hasDraft),
          draftUpdatedAt: null,
          key: committedRecord
            ? `doc:${committedRecord.docId}`
            : `site:${primary.siteUrl}::${primary.enriched.id ?? primary.enriched.slug}`,
          localFilePath: validatedLocalPath,
          localFilename: validatedLocalPath
            ? path.basename(validatedLocalPath)
            : `${targetLocalPath}.md`,
          syncState: errors.length === 0 ? "synced" : "modified",
        },
      };
    });
  });

  ipcMain.handle("posts:archiveMulti", async (_event, input) => {
    const safeLocalPath = input?.localFilePath
      ? await assertPathInWorkspaceRoot(input.localFilePath)
      : null;
    const bindingsInput = Array.isArray(input?.bindings) ? input.bindings : [];
    const errors = [];

    for (const b of bindingsInput) {
      const siteUrl = normalizeBaseUrl(String(b.siteUrl));
      const postId = String(b.postId);
      try {
        await runAuthedForSite(siteUrl, ({ client }) =>
          client.archivePost(postId),
        );
        if (isWechatSiteUrl(siteUrl)) {
          invalidateWechatListCache(siteUrl);
        } else {
          recordRemoteMutation(siteUrl, postId, { invalidateCount: true });
        }
        recordArchivedPostKey(siteUrl, postId);
      } catch (error) {
        errors.push({
          siteUrl,
          error: formatSiteConnectionError(error),
        });
      }
    }

    if (errors.length === 0) {
      if (safeLocalPath) {
        await removeLocalPostFile(safeLocalPath).catch(() => {});
      }
      const linksPath = defaultPostLinksPath(process.env);
      await mutatePostLinks((linksStore, markDirty) => {
        if (
          deletePostLinkRecord(linksStore, {
            docId: input?.docId,
            localFilePath: safeLocalPath,
          })
        ) {
          markDirty();
        }
      }, linksPath);
    }

    return {
      ok: errors.length === 0,
      ...(errors.length > 0 ? { errors } : {}),
    };
  });

  ipcMain.handle("posts:saveDraft", async (_event, input) => {
    const editGeneration = localEditGeneration(input?.localFilePath);
    const targetSiteUrl = input?.siteUrl ? String(input.siteUrl) : undefined;
    return runWithDraftSyncLock(() =>
      runAuthedForSite(targetSiteUrl, async ({ conn, client, workspaceDir }) => {
        await mkdir(workspaceDir, { recursive: true });
        const validatedLocalPath = input?.localFilePath
          ? await assertPathInWorkspaceRoot(input.localFilePath)
          : null;
        const baseDir = validatedLocalPath
          ? path.dirname(validatedLocalPath)
          : workspaceDir;

        const postId = input?.id ? String(input.id) : "";
        if (!postId) {
          throw new Error("post id is required to save staged draft");
        }

        const rawBody = String(input?.body ?? "");
        const { body, rewrittenCount } = await uploadRelativeImages(
          rawBody,
          baseDir,
          client,
          workspaceDir,
          conn.baseUrl,
        );
        const packedDraftBody = embedCitationFrontmatter(body, {
          bibliography:
            typeof input?.bibliography === "string" ? input.bibliography : "",
          citationStyle: normalizeCitationStyle(input?.citationStyle),
        });
        const payload = {
          title: String(input?.title ?? ""),
          ...(input?.summary !== undefined
            ? { summary: String(input.summary) }
            : {}),
          body: packedDraftBody,
          tags: Array.isArray(input?.tags) ? input.tags : [],
          ...(input?.hasPublishedAt
            ? { publishedAt: input.publishedAt ?? null }
            : {}),
        };
        const saved = await saveOrDropStagedDraft(client, postId, payload, {
          skipSummaryOnlyDraft: unsupportedDraftSummarySites.has(conn.baseUrl),
        });
        recordRemoteMutation(conn.baseUrl, postId);
        const enriched = enrichPost(saved);
        const { effectiveWorking: working, summaryUnsupported } =
          reconcileDraftSummaryResult(
            conn.baseUrl,
            effectiveWorkingPost(enriched),
            typeof input?.summary === "string" ? input.summary : undefined,
          );
        const targetLocalPath =
          validatedLocalPath ||
          buildSafePullPath(
            workspaceDir,
            enriched,
            await listUsedFilenames(workspaceDir),
          );
        let localWriteSkipped = false;
        if (input?.writeLocal !== false) {
          localWriteSkipped = !(await writeLocalPostFileIfUnchanged(
            targetLocalPath,
            working,
            editGeneration,
            summaryUnsupported ? { clearSyncedHash: true } : { markSynced: true },
          ));
        }
        if (
          rewrittenCount > 0 &&
          activeDraft &&
          ((activeDraft.id && activeDraft.id === enriched.id) ||
            (activeDraft.localFilePath &&
              activeDraft.localFilePath === targetLocalPath)) &&
          activeDraft.body === rawBody
        ) {
          activeDraft = { ...activeDraft, body: working.body };
        }
        await flushPendingAssetCleanup(workspaceDir);
        const binding = buildSiteBindingFromRemote(
          { url: conn.baseUrl, alias: conn.siteAlias ?? null },
          enriched,
          summaryUnsupported ? "modified" : "synced",
          false,
        );
        if (summaryUnsupported) {
          binding.hasDraft = true;
        }
        return {
          post: {
            ...enriched,
            siteUrl: conn.baseUrl,
            targetSites: [conn.baseUrl],
            siteBindings: [binding],
            title: working.title,
            summary: working.summary ?? "",
            body: working.body,
            tags: working.tags,
            bibliography: working.bibliography ?? "",
            citationStyle: normalizeCitationStyle(working.citationStyle),
            publishedAt: enriched.publishedAt,
            draft: enriched.draft ?? null,
            hasDraft: Boolean(
              isLivePostStatus(enriched.status) && enriched.draft,
            ),
            draftUpdatedAt: enriched.draft?.updatedAt ?? null,
          },
          localFilePath: targetLocalPath,
          uploadedImageCount: rewrittenCount,
          localWriteSkipped,
        };
      }),
    );
  });

  ipcMain.handle("posts:discardDraft", async (_event, input) => {
    const targetSiteUrl = input?.siteUrl ? String(input.siteUrl) : undefined;
    return runWithDraftSyncLock(() =>
      runAuthedForSite(targetSiteUrl, async ({ conn, client, workspaceDir }) => {
        await mkdir(workspaceDir, { recursive: true });
        const postId = String(input?.id ?? "");
        if (!postId) {
          throw new Error("post id is required to discard staged draft");
        }
        const validatedLocalPath = input?.localFilePath
          ? await assertPathInWorkspaceRoot(input.localFilePath)
          : null;
        const saved = await client.discardPostDraft(postId);
        recordRemoteMutation(conn.baseUrl, postId);
        const enriched = enrichPost(saved);
        const targetLocalPath =
          validatedLocalPath ||
          buildSafePullPath(
            workspaceDir,
            enriched,
            await listUsedFilenames(workspaceDir),
          );
        await writeLocalPostFile(targetLocalPath, enriched, {
          markSynced: true,
        });
        const binding = buildSiteBindingFromRemote(
          { url: conn.baseUrl, alias: conn.siteAlias ?? null },
          enriched,
          "synced",
          false,
        );
        return {
          post: {
            ...enriched,
            siteUrl: conn.baseUrl,
            targetSites: [conn.baseUrl],
            siteBindings: [binding],
            draft: null,
            hasDraft: false,
            draftUpdatedAt: null,
          },
          localFilePath: targetLocalPath,
        };
      }),
    );
  });

  ipcMain.handle("posts:saveRemote", async (_event, input) => {
    const editGeneration = localEditGeneration(input?.localFilePath);
    const targetSiteUrl = input?.siteUrl ? String(input.siteUrl) : undefined;
    return runWithDraftSyncLock(() =>
      runAuthedForSite(targetSiteUrl, async ({ conn, client, workspaceDir }) => {
        await mkdir(workspaceDir, { recursive: true });
        const validatedLocalPath = input?.localFilePath
          ? await assertPathInWorkspaceRoot(input.localFilePath)
          : null;
        const baseDir = validatedLocalPath
          ? path.dirname(validatedLocalPath)
          : workspaceDir;

        const rawBody = String(input?.body ?? "");
        const { body, rewrittenCount } = await uploadRelativeImages(
          rawBody,
          baseDir,
          client,
          workspaceDir,
          conn.baseUrl,
        );

        let postId = input?.id ? String(input.id) : "";
        if (!postId && validatedLocalPath) {
          try {
            const onDisk = extractPostFromMarkdown(
              await readFile(validatedLocalPath, "utf8"),
            );
            if (onDisk.id) postId = onDisk.id;
          } catch {
            // Local file may not exist yet
          }
        }

        let saved;
        if (postId) {
          const existing = await client.getPost(postId);
          const payload = buildUpdatePayload(existing, {
            title: input.title,
            ...(input?.summary !== undefined ? { summary: input.summary } : {}),
            body,
            status: input.status,
            ...(typeof input?.excludeFromRss === "boolean"
              ? { excludeFromRss: input.excludeFromRss }
              : {}),
            tags: Array.isArray(input.tags) ? input.tags : [],
            hasPublishedAt: Boolean(input.hasPublishedAt),
            publishedAt: input.publishedAt ?? null,
            clearPublishedAt: Boolean(input.clearPublishedAt),
            ...(input?.bibliography !== undefined
              ? { bibliography: input.bibliography }
              : {}),
            ...(input?.citationStyle !== undefined
              ? { citationStyle: input.citationStyle }
              : {}),
          });
          saved = await client.updatePost(postId, payload);
        } else {
          const payload = buildCreatePayload({
            title: input?.title,
            ...(input?.summary !== undefined ? { summary: input.summary } : {}),
            body,
            status: input?.status ?? "draft",
            ...(typeof input?.excludeFromRss === "boolean"
              ? { excludeFromRss: input.excludeFromRss }
              : {}),
            tags: Array.isArray(input?.tags) ? input.tags : [],
            publishedAt: input?.publishedAt ?? null,
            ...(input?.bibliography !== undefined
              ? { bibliography: input.bibliography }
              : {}),
            ...(input?.citationStyle !== undefined
              ? { citationStyle: input.citationStyle }
              : {}),
          });
          saved = await client.createPost(payload);
        }

        const enriched = enrichPost(saved);
        recordRemoteMutation(conn.baseUrl, enriched.id, {
          invalidateCount: !postId,
        });
        const targetLocalPath =
          validatedLocalPath ||
          buildSafePullPath(
            workspaceDir,
            enriched,
            await listUsedFilenames(workspaceDir),
          );
        let localWriteSkipped = false;
        if (input?.writeLocal !== false) {
          localWriteSkipped = !(await writeLocalPostFileIfUnchanged(
            targetLocalPath,
            enriched,
            editGeneration,
            { markSynced: true },
          ));
        }
        if (
          rewrittenCount > 0 &&
          activeDraft &&
          ((activeDraft.id && activeDraft.id === enriched.id) ||
            (activeDraft.localFilePath &&
              activeDraft.localFilePath === targetLocalPath)) &&
          activeDraft.body === rawBody
        ) {
          activeDraft = { ...activeDraft, body: enriched.body };
        }
        await flushPendingAssetCleanup(workspaceDir);
        const binding = buildSiteBindingFromRemote(
          { url: conn.baseUrl, alias: conn.siteAlias ?? null },
          enriched,
          "synced",
          false,
        );
        return {
          post: {
            ...enriched,
            siteUrl: conn.baseUrl,
            targetSites: [conn.baseUrl],
            siteBindings: [binding],
          },
          localFilePath: targetLocalPath,
          uploadedImageCount: rewrittenCount,
          localWriteSkipped,
        };
      }),
    );
  });

  ipcMain.handle("posts:archive", async (_event, input) => {
    const postId = typeof input === "string" ? input : String(input?.id ?? "");
    const targetSiteUrl =
      input && typeof input === "object" && input.siteUrl
        ? String(input.siteUrl)
        : undefined;
    const localFilePath =
      input && typeof input === "object" && input.localFilePath
        ? String(input.localFilePath)
        : null;
    return runAuthedForSite(targetSiteUrl, async ({ conn, client }) => {
      const result = await client.archivePost(postId);
      if (isWechatSiteUrl(conn.baseUrl)) {
        invalidateWechatListCache(conn.baseUrl);
      } else {
        recordRemoteMutation(conn.baseUrl, postId, { invalidateCount: true });
      }
      recordArchivedPostKey(conn.baseUrl, postId);
      if (localFilePath) {
        try {
          const safePath = await assertPathInWorkspaceRoot(localFilePath);
          await removeLocalPostFile(safePath);
        } catch {
          // Local mirror may already be absent
        }
      }
      return result;
    });
  });

  ipcMain.handle("posts:readLocal", async (_event, filePath) => {
    const safePath = await assertPathInWorkspaceRoot(filePath);
    const extracted = await readLocalPostFile(safePath);
    return { filePath: safePath, ...extracted };
  });

  ipcMain.handle("posts:saveLocal", async (_event, input) => {
    const localWorkspaceDir = await getLocalWorkspaceDir();
    await mkdir(localWorkspaceDir, { recursive: true });
    const post = input?.post ?? {};
    const targetPath = input?.filePath
      ? await assertPathInWorkspaceRoot(input.filePath)
      : buildSafePullPath(
          localWorkspaceDir,
          {
            id: post.id,
            slug: post.slug,
            title: post.title || "draft",
          },
          await listUsedFilenames(localWorkspaceDir),
        );
    let nextPost = post;
    if (input?.filePath) {
      // Never drop an id that a background sync stamped into the file, or the
      // recorded syncedHash baseline used for 3-way fast-forward vs conflict detection.
      try {
        const onDisk = extractPostFromMarkdown(
          await readFile(targetPath, "utf8"),
        );
        if (onDisk.id && !nextPost.id) {
          nextPost = {
            ...nextPost,
            id: onDisk.id,
            slug: nextPost.slug || onDisk.slug,
          };
        }
        if (onDisk.syncedHash && nextPost.syncedHash === undefined) {
          nextPost = { ...nextPost, syncedHash: onDisk.syncedHash };
        }
        if (
          typeof onDisk.excludeFromRss === "boolean" &&
          nextPost.excludeFromRss === undefined
        ) {
          nextPost = { ...nextPost, excludeFromRss: onDisk.excludeFromRss };
        }
      } catch {
        // New file
      }
    }
    bumpLocalEditGeneration(targetPath);
    await writeLocalPostFile(targetPath, nextPost);
    await startWorkspaceWatcherForDir(path.dirname(targetPath));

    let docId = input?.docId ? String(input.docId) : null;
    const targetSites = Array.isArray(input?.targetSites)
      ? input.targetSites
      : null;
    const inputExistingBindings = Array.isArray(input?.existingBindings)
      ? [...input.existingBindings]
      : [];
    const ownerSiteUrl = await findOwnerSiteForLocalPath(targetPath);
    if (
      ownerSiteUrl &&
      nextPost.id &&
      !inputExistingBindings.some(
        (b) => normalizeBaseUrlSafe(b?.siteUrl) === ownerSiteUrl,
      )
    ) {
      inputExistingBindings.push({
        siteUrl: ownerSiteUrl,
        postId: String(nextPost.id),
        slug: nextPost.slug,
        status: nextPost.status,
        ...(typeof nextPost.excludeFromRss === "boolean"
          ? { excludeFromRss: nextPost.excludeFromRss }
          : {}),
        publishedAt: nextPost.publishedAt ?? null,
        updatedAt: nextPost.updatedAt,
      });
    }

    const normalizedTargetSites = (targetSites ?? [])
      .map((u) => normalizeBaseUrlSafe(u))
      .filter(Boolean);
    const hasExtraSiteTarget = ownerSiteUrl
      ? normalizedTargetSites.some((u) => u !== ownerSiteUrl)
      : normalizedTargetSites.length > 0;

    if (docId || normalizedTargetSites.length > 0 || inputExistingBindings.length > 0) {
      const linksPath = defaultPostLinksPath(process.env);
      const updatedDocId = await mutatePostLinks((linksStore, markDirty) => {
        const existingRec =
          findPostLinkByDocId(linksStore, docId) ??
          findPostLinkByLocalPath(linksStore, targetPath);
        if (!existingRec && !docId && !hasExtraSiteTarget) {
          // Single-site post inside its own site workspace: do not spawn an empty-binding link record
          return null;
        }
        const rec = findOrCreatePostLinkRecord(linksStore, {
          docId,
          localFilePath: targetPath,
          existingBindings: inputExistingBindings,
        });
        rec.localFilePath = path.resolve(targetPath);
        seedExistingBindingsIntoRecord(linksStore, rec, inputExistingBindings);
        if (targetSites !== null) {
          setPostLinkTargets(linksStore, {
            docId: rec.docId,
            localFilePath: targetPath,
            targetSites: normalizedTargetSites,
            preserveBoundSites: true,
          });
        }
        markDirty();
        return rec.docId;
      }, linksPath);
      if (updatedDocId) {
        docId = updatedDocId;
      }
    }

    return { filePath: targetPath, id: nextPost.id ?? null, docId };
  });

  ipcMain.handle("posts:deleteLocal", async (_event, filePath) => {
    const safePath = await assertPathInWorkspaceRoot(filePath);
    await removeLocalPostFile(safePath);
    const linksPath = defaultPostLinksPath(process.env);
    await mutatePostLinks((linksStore, markDirty) => {
      if (deletePostLinkRecord(linksStore, { localFilePath: safePath })) {
        markDirty();
      }
    }, linksPath);
    return { ok: true };
  });

  ipcMain.handle("posts:uploadImageBytes", async (_event, payload) => {
    const filename = String(payload?.filename || "image.png");
    const rawBytes = payload?.bytes;
    const inputBytes =
      rawBytes instanceof Uint8Array ||
      rawBytes instanceof ArrayBuffer ||
      ArrayBuffer.isView(rawBytes)
        ? rawBytes
        : new Uint8Array(0);
    const { buffer } = validateImageBytes(inputBytes);

    const scope = await resolveDocScope({
      localFilePath: payload?.localFilePath ?? null,
      siteUrl: payload?.siteUrl ?? null,
    });
    const stageDir = scope.scopeDir;

    const targetSiteUrl =
      typeof payload?.siteUrl === "string" && payload.siteUrl.trim()
        ? normalizeBaseUrl(payload.siteUrl)
        : null;

    if (targetSiteUrl && !isWechatSiteUrl(targetSiteUrl)) {
      try {
        const { conn, client } = await getSiteClientContext(targetSiteUrl);
        if (isAuthConnection(conn)) {
          try {
            const uploaded = await client.uploadImage(filename, {
              buffer,
              filename,
            });
            return { url: uploaded.url, offline: false, stagedLocal: false };
          } catch (error) {
            if (isAuthFailure(error)) {
              await invalidateExpiredAuthForSite(targetSiteUrl);
            } else if (!isNetworkFailure(error)) {
              throw error;
            }
            const staged = await stageOfflineImage(stageDir, buffer, filename);
            return { url: staged.url, offline: true, stagedLocal: true };
          }
        }
      } catch (error) {
        if (!isNetworkFailure(error)) {
          // If unauthenticated or connection unusable, stage locally for multi-site/offline
          if (isAuthFailure(error)) {
            await invalidateExpiredAuthForSite(targetSiteUrl);
          } else {
            throw error;
          }
        }
      }
    }

    const staged = await stageOfflineImage(stageDir, buffer, filename);
    return { url: staged.url, offline: false, stagedLocal: true };
  });

  // Comments (aggregated across all connected comments-enabled sites)
  ipcMain.handle("comments:list", async (_event, query) => {
    const sites = await listAllStudioSites();
    const filterSiteUrl =
      typeof query?.siteUrl === "string" && query.siteUrl.trim()
        ? normalizeBaseUrl(query.siteUrl)
        : null;
    const commentSites = sites.filter(
      (s) =>
        s.authType !== "none" &&
        s.features.comments !== false &&
        (!filterSiteUrl || s.url === filterSiteUrl),
    );

    if (commentSites.length === 0) {
      return {
        items: [],
        mode: "pending",
        pendingCount: 0,
        page: query?.page ?? 1,
        pageSize: 20,
        total: 0,
        totalPages: 1,
        siteErrors: [],
      };
    }

    const pageQuery = {
      page: query?.page ?? 1,
      ...(typeof query?.status === "string" && query.status.trim()
        ? { status: query.status.trim() }
        : {}),
    };

    const siteErrors = [];
    const perSiteResults = await Promise.all(
      commentSites.map(async (site) => {
        const siteName = siteDisplayName(site.url, site.alias);
        try {
          const { client } = await getSiteClientContext(site.url);
          const res = await client.listComments(pageQuery);
          return { site, siteName, res };
        } catch (error) {
          const authInvalid = isAuthFailure(error);
          if (authInvalid) {
            await invalidateExpiredAuthForSite(site.url);
          }
          siteErrors.push({
            siteUrl: site.url,
            siteName,
            error: formatSiteConnectionError(error),
            authInvalid,
          });
          return null;
        }
      }),
    );

    const items = [];
    let total = 0;
    let totalPages = 1;
    let pendingCount = 0;
    let pageSize = 20;
    let hasPendingExplicit = false;

    for (const entry of perSiteResults) {
      if (!entry) continue;
      const { site, siteName, res } = entry;
      total += Number(res.total ?? res.items?.length ?? 0);
      totalPages = Math.max(totalPages, Number(res.totalPages ?? 1));
      pageSize = Math.max(pageSize, Number(res.pageSize ?? 20));
      if (typeof res.pendingCount === "number") {
        pendingCount += res.pendingCount;
        hasPendingExplicit = true;
      } else {
        pendingCount += (res.items ?? []).filter(
          (c) => c.status === "pending",
        ).length;
      }
      for (const c of res.items ?? []) {
        items.push({
          ...c,
          key: `${site.url}::${String(c.id)}`,
          siteUrl: site.url,
          siteAlias: site.alias ?? null,
          siteName,
        });
      }
    }

    items.sort((a, b) => {
      const rank = (s) => (s === "pending" ? 0 : 1);
      const diff = rank(a.status) - rank(b.status);
      if (diff !== 0) return diff;
      return (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0);
    });

    return {
      items,
      mode: "pending",
      pendingCount: hasPendingExplicit ? pendingCount : items.filter((c) => c.status === "pending").length,
      page: query?.page ?? 1,
      pageSize,
      total,
      totalPages,
      siteErrors,
    };
  });

  ipcMain.handle("comments:moderate", async (_event, { id, payload }) => {
    const siteUrl = payload?.siteUrl ? String(payload.siteUrl) : undefined;
    const { siteUrl: _ignored, ...bodyPayload } = payload ?? {};
    return runAuthedForSite(siteUrl, ({ client }) =>
      client.moderateComment(String(id), bodyPayload),
    );
  });

  // Links (site-targeted)
  ipcMain.handle("links:list", async (_event, siteUrl) => {
    try {
      const items = await runAuthedForSite(
        siteUrl ? String(siteUrl) : undefined,
        ({ client }) => client.listLinks(),
      );
      return { ok: true, items };
    } catch (error) {
      const authRequired =
        isAuthFailure(error) ||
        (error instanceof Error && error.message.includes("AUTH_REQUIRED"));
      return {
        ok: false,
        items: [],
        ...(authRequired ? { authRequired: true } : { offline: true }),
        error: authRequired
          ? mT("err.authExpired")
          : formatSiteConnectionError(error),
      };
    }
  });
  ipcMain.handle("links:save", async (_event, input) => {
    const siteUrl = input?.siteUrl ? String(input.siteUrl) : undefined;
    const id = input?.id;
    const payload = input?.payload;
    return runAuthedForSite(siteUrl, ({ client }) =>
      id ? client.updateLink(String(id), payload) : client.createLink(payload),
    );
  });
  ipcMain.handle("links:delete", async (_event, input) => {
    const id = typeof input === "string" ? input : String(input?.id ?? "");
    const siteUrl =
      input && typeof input === "object" && input.siteUrl
        ? String(input.siteUrl)
        : undefined;
    return runAuthedForSite(siteUrl, ({ client }) => client.deleteLink(id));
  });

  // Zotero local port integration
  ipcMain.handle("zotero:listCollections", async (_event, payload) => {
    return listZoteroCollections({
      port: payload?.port,
      autoDiscover: payload?.autoDiscover !== false,
    });
  });

  ipcMain.handle("zotero:syncCollection", async (_event, payload) => {
    if (!payload?.binding || typeof payload.binding !== "object") {
      return { ok: false, reason: "error" };
    }
    return exportZoteroCollectionBib({
      port: payload?.port ?? payload.binding.port,
      autoDiscover: payload?.autoDiscover !== false,
      binding: payload.binding,
    });
  });

  ipcMain.handle("zotero:getBinding", async (_event, payload) => {
    const scope = await resolveDocScope({
      localFilePath: payload?.localFilePath ?? null,
      siteUrl: payload?.siteUrl ?? null,
    });
    return getPostZoteroBinding({
      accountKey: scope.accountKey,
      postId: payload?.postId ? String(payload.postId) : null,
      localFilePath: scope.localFilePath,
    });
  });

  ipcMain.handle("zotero:setBinding", async (_event, payload) => {
    const scope = await resolveDocScope({
      localFilePath: payload?.localFilePath ?? null,
      siteUrl: payload?.siteUrl ?? null,
    });
    const rawBinding = payload?.binding ?? {};
    const binding = {
      port: normalizeZoteroPort(rawBinding.port),
      libraryType: rawBinding.libraryType === "group" ? "group" : "user",
      libraryId: String(rawBinding.libraryId || "0"),
      libraryName: String(rawBinding.libraryName || "My Library"),
      collectionKey: String(rawBinding.collectionKey || "__all__"),
      collectionPath: String(rawBinding.collectionPath || ""),
      ...(typeof rawBinding.bbtLibraryId === "number"
        ? { bbtLibraryId: rawBinding.bbtLibraryId }
        : {}),
      ...(typeof rawBinding.lastSyncedAt === "string"
        ? { lastSyncedAt: rawBinding.lastSyncedAt }
        : {}),
    };
    return setPostZoteroBinding({
      accountKey: scope.accountKey,
      postId: payload?.postId ? String(payload.postId) : null,
      localFilePath: scope.localFilePath,
      binding,
    });
  });

  ipcMain.handle("zotero:clearBinding", async (_event, payload) => {
    const scope = await resolveDocScope({
      localFilePath: payload?.localFilePath ?? null,
      siteUrl: payload?.siteUrl ?? null,
    });
    return clearPostZoteroBinding({
      accountKey: scope.accountKey,
      postId: payload?.postId ? String(payload.postId) : null,
      localFilePath: scope.localFilePath,
    });
  });

  ipcMain.handle("zotero:migrateBinding", async (_event, payload) => {
    const scope = await resolveDocScope({
      localFilePath: payload?.fromLocalFilePath ?? null,
      siteUrl: payload?.siteUrl ?? null,
    });
    return migratePostZoteroBinding({
      accountKey: scope.accountKey,
      fromLocalFilePath: scope.localFilePath,
      toPostId: payload?.toPostId ? String(payload.toPostId) : null,
    });
  });

  // Local-only candidate bibliography pools (never synced to site)
  ipcMain.handle("bib:getPool", async (_event, payload) => {
    const scope = await resolveDocScope({
      localFilePath: payload?.localFilePath ?? null,
      siteUrl: payload?.siteUrl ?? null,
    });
    return readPostBibPool({
      accountKey: scope.accountKey,
      postId: payload?.postId ? String(payload.postId) : null,
      localFilePath: scope.localFilePath,
    });
  });

  ipcMain.handle("bib:setPool", async (_event, payload) => {
    const scope = await resolveDocScope({
      localFilePath: payload?.localFilePath ?? null,
      siteUrl: payload?.siteUrl ?? null,
    });
    await writePostBibPool({
      accountKey: scope.accountKey,
      postId: payload?.postId ? String(payload.postId) : null,
      localFilePath: scope.localFilePath,
      bibtex: typeof payload?.bibtex === "string" ? payload.bibtex : "",
    });
  });

  ipcMain.handle("bib:clearPool", async (_event, payload) => {
    const scope = await resolveDocScope({
      localFilePath: payload?.localFilePath ?? null,
      siteUrl: payload?.siteUrl ?? null,
    });
    return clearPostBibPool({
      accountKey: scope.accountKey,
      postId: payload?.postId ? String(payload.postId) : null,
      localFilePath: scope.localFilePath,
    });
  });

  ipcMain.handle("bib:migratePool", async (_event, payload) => {
    const scope = await resolveDocScope({
      localFilePath: payload?.fromLocalFilePath ?? null,
      siteUrl: payload?.siteUrl ?? null,
    });
    return migratePostBibPool({
      accountKey: scope.accountKey,
      fromLocalFilePath: scope.localFilePath,
      toPostId: payload?.toPostId ? String(payload.toPostId) : null,
    });
  });

  // Built-in Pi Writing Agent (local SQLite memory/notes/sessions + 0o600 settings)
  writingAgent = createWritingAgentCoordinator({
    dbPath: path.join(app.getPath("userData"), "writing-agent.db"),
    settingsPath: defaultAgentSettingsPath(process.env),
    piAgentDir: defaultPiAgentDir(process.env),
    getWorkspaceDir: () => currentWorkspaceDir,
    getAssetCandidateDirs: (localFilePath) =>
      collectStudioAssetCandidateDirs({ localFilePath }),
    resizeImage: resizeImageWithNativeImage,
    env: process.env,
    readBibPool: async (doc) => {
      try {
        const scope = await resolveDocScope({
          localFilePath: doc?.localFilePath ?? null,
          siteUrl: doc?.siteUrl ?? null,
        });
        return await readPostBibPool({
          accountKey: scope.accountKey,
          postId: doc?.postId ? String(doc.postId) : null,
          localFilePath: scope.localFilePath,
        });
      } catch {
        return "";
      }
    },
    writeBibPool: async (doc, bibtex) => {
      try {
        const scope = await resolveDocScope({
          localFilePath: doc?.localFilePath ?? null,
          siteUrl: doc?.siteUrl ?? null,
        });
        await writePostBibPool({
          accountKey: scope.accountKey,
          postId: doc?.postId ? String(doc.postId) : null,
          localFilePath: scope.localFilePath,
          bibtex: typeof bibtex === "string" ? bibtex : "",
        });
      } catch {
        // Ignore pool write failures when doc scope is unavailable
      }
    },
    getLiveDocument: async (docKey) => {
      const res = await requestRendererAction(
        "agent:get-live-doc",
        "agent:get-live-doc-result",
        { docKey },
      );
      if (!res?.handled || !res.result) return null;
      return {
        ...res.result,
        ...(typeof res.result.summary === "string"
          ? { summary: res.result.summary }
          : {}),
      };
    },
    applyLiveDocumentEdit: async (payload) => {
      const res = await requestRendererAction(
        "agent:apply-live-edit",
        "agent:apply-live-edit-result",
        payload,
      );
      if (!res?.handled) {
        return { handled: false };
      }
      return (
        res.result ?? {
          ok: false,
          reason: "edit_failed",
          message: res.error || mT("err.unknown"),
        }
      );
    },
    applyLiveBibliography: async (payload) => {
      const res = await requestRendererAction(
        "agent:apply-live-bib",
        "agent:apply-live-bib-result",
        payload,
      );
      if (!res?.handled) {
        return { handled: false };
      }
      return res.result ?? { handled: false };
    },
    onEvent: (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("agent:event", event);
      }
    },
  });

  ipcMain.handle("agent:getSettings", async () => {
    return writingAgent.getSettings();
  });

  ipcMain.handle("agent:saveSettings", async (_event, payload) => {
    return writingAgent.saveSettings(payload ?? {});
  });

  ipcMain.handle("agent:testSettings", async (_event, payload) => {
    return writingAgent.testSettings(payload);
  });

  ipcMain.handle("agent:listRemoteModels", async (_event, payload) => {
    return writingAgent.listRemoteModels(payload);
  });

  ipcMain.handle("agent:listComments", async (_event, payload) => {
    return writingAgent.listComments(
      await historyScope(payload),
      String(payload?.docKey ?? ""),
      typeof payload?.currentMarkdown === "string"
        ? payload.currentMarkdown
        : undefined,
    );
  });

  ipcMain.handle("agent:getComment", async (_event, payload) => {
    return writingAgent.getComment(
      await historyScope(payload),
      String(payload?.docKey ?? ""),
      String(payload?.commentId ?? ""),
      typeof payload?.currentMarkdown === "string"
        ? payload.currentMarkdown
        : undefined,
    );
  });

  ipcMain.handle("agent:createComment", async (_event, payload) => {
    return writingAgent.createComment(
      await historyScope(payload),
      String(payload?.docKey ?? ""),
      {
        scopeType: payload?.scopeType,
        anchor: payload?.anchor ?? null,
        editPermission: payload?.editPermission,
        thinkingLevel: payload?.thinkingLevel,
        modelProvider: payload?.modelProvider,
        modelId: payload?.modelId,
        prompt: payload?.prompt ?? "",
        attachments: Array.isArray(payload?.attachments)
          ? payload.attachments
          : undefined,
        clientRequestId: payload?.clientRequestId ?? null,
        document: payload?.document ?? {},
      },
    );
  });

  ipcMain.handle("agent:replyComment", async (_event, payload) => {
    return writingAgent.replyComment(
      await historyScope(payload),
      String(payload?.docKey ?? ""),
      {
        commentId: payload?.commentId ?? "",
        prompt: payload?.prompt ?? "",
        attachments: Array.isArray(payload?.attachments)
          ? payload.attachments
          : undefined,
        document: payload?.document ?? {},
      },
    );
  });

  ipcMain.handle("agent:steerComment", async (_event, payload) => {
    return writingAgent.steerComment(
      await historyScope(payload),
      String(payload?.docKey ?? ""),
      {
        commentId: payload?.commentId ?? "",
        prompt: payload?.prompt ?? "",
        attachments: Array.isArray(payload?.attachments)
          ? payload.attachments
          : undefined,
        document: payload?.document ?? {},
      },
    );
  });

  ipcMain.handle("agent:abortTurn", async (_event, payload) => {
    return writingAgent.abortTurn(String(payload?.commentId ?? ""));
  });

  ipcMain.handle("agent:resolveComment", async (_event, payload) => {
    return writingAgent.resolveComment(
      await historyScope(payload),
      String(payload?.docKey ?? ""),
      String(payload?.commentId ?? ""),
      {
        resolved: payload?.resolved !== false,
        document: payload?.document,
      },
    );
  });

  ipcMain.handle("agent:updateCommentPermission", async (_event, payload) => {
    return writingAgent.updateCommentPermission(
      await historyScope(payload),
      String(payload?.docKey ?? ""),
      String(payload?.commentId ?? ""),
      {
        editPermission: payload?.editPermission,
        thinkingLevel: payload?.thinkingLevel,
        modelProvider: payload?.modelProvider,
        modelId: payload?.modelId,
      },
    );
  });

  ipcMain.handle("agent:deleteComment", async (_event, payload) => {
    return writingAgent.deleteComment(
      await historyScope(payload),
      String(payload?.docKey ?? ""),
      String(payload?.commentId ?? ""),
    );
  });

  ipcMain.handle("agent:updateProposalStatus", async (_event, payload) => {
    return writingAgent.updateProposalStatus(
      await historyScope(payload),
      String(payload?.docKey ?? ""),
      String(payload?.commentId ?? ""),
      String(payload?.proposalId ?? ""),
      String(payload?.status ?? "pending"),
      payload?.appliedEdit,
    );
  });

  ipcMain.handle("agent:updateCommentAnchors", async (_event, payload) => {
    return writingAgent.updateCommentAnchors(
      await historyScope(payload),
      String(payload?.docKey ?? ""),
      Array.isArray(payload?.updates) ? payload.updates : [],
    );
  });

  ipcMain.handle("agent:rebaseCommentAnchors", async (_event, payload) => {
    return writingAgent.rebaseDocAnchors(
      await historyScope(payload),
      String(payload?.docKey ?? ""),
      {
        prevBody: typeof payload?.prevBody === "string" ? payload.prevBody : "",
        nextBody: typeof payload?.nextBody === "string" ? payload.nextBody : "",
        startOffset:
          typeof payload?.startOffset === "number"
            ? payload.startOffset
            : undefined,
        endOffset:
          typeof payload?.endOffset === "number" ? payload.endOffset : undefined,
        replacement:
          typeof payload?.replacement === "string"
            ? payload.replacement
            : undefined,
      },
    );
  });

  ipcMain.handle("agent:respondEditApproval", async (_event, payload) => {
    return writingAgent.respondEditApproval(String(payload?.requestId ?? ""), {
      approved: Boolean(payload?.approved),
      alwaysAllow: Boolean(payload?.alwaysAllow),
      reason: typeof payload?.reason === "string" ? payload.reason : undefined,
    });
  });

  ipcMain.handle("agent:migrateDoc", async (_event, payload) => {
    return writingAgent.migrateDoc(
      await historyScope(payload),
      String(payload?.fromKey ?? ""),
      String(payload?.toKey ?? ""),
    );
  });

  ipcMain.handle("agent:syncLiveDocument", async (_event, payload) => {
    return writingAgent.syncLiveDocument(
      String(payload?.docKey ?? ""),
      payload?.document ?? {},
    );
  });

  registerExportIpcHandlers({
    ipcMain,
    BrowserWindow,
    dialog,
    clipboard,
    ClipboardItem,
    nativeImage,
    shell,
    getMainWindow: () => mainWindow,
    getWorkspaceRoot,
    getLocalWorkspaceDir,
  });
}

async function createMainWindow() {
  const windowIconPath = path.join(__dirname, "assets", "window-icon.png");
  const windowIcon =
    process.platform !== "darwin" && existsSync(windowIconPath)
      ? nativeImage.createFromPath(windowIconPath)
      : null;

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    title: APP_DISPLAY_NAME,
    ...(windowIcon && !windowIcon.isEmpty() ? { icon: windowIcon } : {}),
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    ...(process.platform === "darwin"
      ? { trafficLightPosition: { x: 12, y: 18 } }
      : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });

  mainWindow.on("focus", () => {
    void broadcastConfigChanged();
  });

  // Give the renderer a chance to write pending edits (autosave is debounced)
  // before the window goes away; capped so a hung renderer cannot block quit.
  const win = mainWindow;
  let closeFlushed = false;
  let closeFlushing = false;
  win.on("close", (event) => {
    if (closeFlushed || win.webContents.isDestroyed()) return;
    event.preventDefault();
    if (closeFlushing) return;
    closeFlushing = true;
    let timer = null;
    const finish = () => {
      if (closeFlushed) return;
      closeFlushed = true;
      if (timer) clearTimeout(timer);
      ipcMain.removeListener("app:flushed", onAck);
      if (!win.isDestroyed()) win.close();
      if (appQuitting) app.quit();
    };
    const onAck = (ackEvent) => {
      if (ackEvent.sender === win.webContents) finish();
    };
    ipcMain.on("app:flushed", onAck);
    timer = setTimeout(finish, 5000);
    win.webContents.send("app:flush-before-close");
  });

  const devUrl = process.env.STUDIO_DEV_URL;
  if (devUrl) {
    await mainWindow.loadURL(devUrl);
  } else {
    await mainWindow.loadFile(
      path.join(STUDIO_ROOT, "dist", "renderer", "index.html"),
    );
  }
  void listAllStudioSites()
    .then((sites) => updateWindowTitle(sites))
    .catch(() => {});
}

app.whenReady().then(async () => {
  const dockIconPath = path.join(__dirname, "assets", "icon.png");
  if (
    process.platform === "darwin" &&
    !app.isPackaged &&
    existsSync(dockIconPath)
  ) {
    app.dock?.setIcon(dockIconPath);
  }
  app.setAboutPanelOptions({
    applicationName: APP_DISPLAY_NAME,
    applicationVersion: app.getVersion(),
    copyright: COPYRIGHT,
    ...(!app.isPackaged && existsSync(dockIconPath)
      ? { iconPath: dockIconPath }
      : {}),
  });

  const initialPrefs = await readStudioPreferences(
    defaultPreferencesPath(process.env),
  );
  applyNativeTheme(initialPrefs.theme);
  applyLocalePreferenceMain(initialPrefs.locale);
  nativeTheme.on("updated", broadcastThemeUpdated);

  registerAppMenu();
  registerIpcHandlers();
  protocol.handle("studio-asset", async (request) => {
    const workspaceRoot = await getWorkspaceRoot().catch(() => "");
    const localDir = await getLocalWorkspaceDir().catch(() => "");
    const candidateDirs = collectStudioAssetCandidateDirs({
      localFilePath:
        typeof activeDraft?.localFilePath === "string"
          ? activeDraft.localFilePath
          : null,
      workspaceRoot,
      localDir,
    });

    if (candidateDirs.length === 0) {
      return new Response("Forbidden", { status: 403 });
    }

    let anyValidPath = false;
    for (const dir of candidateDirs) {
      const resolvedPath = resolveStudioAssetPath(dir, request.url);
      if (!resolvedPath) continue;
      anyValidPath = true;
      try {
        const buf = await readFile(resolvedPath);
        const mime = detectImageMime(buf);
        if (!mime) {
          return new Response("Unsupported Media Type", { status: 415 });
        }
        return new Response(new Uint8Array(buf), {
          status: 200,
          headers: {
            "Content-Type": mime,
            "Cache-Control": "no-store",
          },
        });
      } catch {
        // Continue checking remaining candidate dirs
      }
    }

    return anyValidPath
      ? new Response("Not Found", { status: 404 })
      : new Response("Forbidden", { status: 403 });
  });
  startupInstallSyncPromise = syncLocalBundleInstall({
    assetsRoot: ASSETS_ROOT,
    env: process.env,
  }).catch(() => {});

  const { sites: initialSites } = await loadConfigView();
  await syncAllWorkspaceWatchers(initialSites);
  await startConfigWatcher();

  studioBridge = createStudioBridge({
    bridgeFilePath: defaultBridgeFilePath(process.env),
    getState: async () => {
      const { view } = await loadConfigView();
      return {
        workspaceDir: currentWorkspaceDir,
        sites: view.sites,
        activeDraft,
      };
    },
    applyDraftPatch: async (patch) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        const ipcRes = await requestRendererAction(
          "bridge:apply-draft-patch",
          "bridge:apply-draft-patch-result",
          patch,
        );
        if (ipcRes?.handled) {
          if (!ipcRes.result?.ok) {
            throw new ApiError(
              ipcRes.result?.code || "CONFLICT",
              ipcRes.result?.error || ipcRes.error || "Patch conflict",
              ipcRes.result?.status || 409,
            );
          }
          activeDraft = ipcRes.result.activeDraft;
          return activeDraft;
        }
        mainWindow.webContents.send("bridge:draft-patch", patch);
      }
      const next = applyHeadlessBridgePatch(activeDraft, patch);
      activeDraft = next;
      return activeDraft;
    },
    triggerRefresh: async () => {
      const at = new Date().toISOString();
      if (mainWindow && !mainWindow.isDestroyed()) {
        const ipcRes = await requestRendererAction(
          "bridge:refresh-request",
          "bridge:refresh-result",
          { at },
          12000,
        );
        mainWindow.webContents.send("bridge:refresh", { at });
        return { awaited: Boolean(ipcRes?.handled) };
      }
      return { awaited: false };
    },
    focusWindow: focusMainWindow,
  });
  await studioBridge.start().catch(() => {
    studioBridge = null;
  });

  await createMainWindow();
  updateWindowTitle(initialSites);
  scheduleUpdateChecks();
  void localEnrichmentManager.syncPendingEnrichments().catch(() => {});

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow();
    }
  });
});

let quitCleanedUp = false;
function cleanupBeforeQuit() {
  if (quitCleanedUp) return;
  quitCleanedUp = true;
  if (updateTimer) clearInterval(updateTimer);
  updateController?.cancelDownload();
  updateController?.applyOnQuit();
  if (configWatchTimer) {
    clearTimeout(configWatchTimer);
    configWatchTimer = null;
  }
  configWatcher?.close();
  configWatcher = null;
  stopAllWorkspaceWatchers();
  writingAgent?.close();
  void studioBridge?.close();
  studioBridge = null;
}

app.on("before-quit", () => {
  appQuitting = true;
});

app.on("will-quit", () => {
  cleanupBeforeQuit();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
