import { existsSync, watch } from "node:fs";
import {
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
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  protocol,
  shell,
} from "electron";
import { APP_ID, COPYRIGHT, PRODUCT_NAME } from "@mxr612/blog-cli/brand";
import { createStudioBridge } from "@mxr612/blog-cli/bridge";
import { createEditHistoryStore } from "@mxr612/blog-cli/edit-history";
import {
  normalizeBodyForCompare,
  stagedDraftMatchesLive,
} from "@mxr612/blog-cli/draft-compare";
import {
  ApiError,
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
  listSavedSites,
  normalizeBaseUrl,
  normalizeSiteAlias,
  normalizeThemePreference,
  readConfig,
  readStudioPreferences,
  removeSiteConfig,
  renameSiteAlias,
  resolveEffectiveSiteFeatures,
  resolveAccountWorkspaceDir,
  resolveConnection,
  resolveSiteRef,
  SITE_FEATURE_KEYS,
  siteDisplayName,
  updateSiteFeatures,
  upsertSiteConfig,
  writeConfig,
  writeStudioPreferences,
} from "@mxr612/blog-cli/config";
import {
  detectImageMime,
  extractPostFromMarkdown,
  formatPostMarkdown,
  isLivePostStatus,
  normalizeCitationStyle,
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
  resolveStudioAssetPath,
  stageOfflineImage,
  uploadRelativeImagesWithTracking,
  validateImageBytes,
} from "./local-assets.mjs";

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
/** @type {import("node:fs").FSWatcher | null} */
let workspaceWatcher = null;
/** @type {import("node:fs").FSWatcher | null} */
let configWatcher = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let configWatchTimer = null;
let lastConfigSnapshot = "";
let lastActiveBaseUrl = "";
let currentWorkspaceDir = "";
/** @type {Record<string, unknown> | null} */
let activeDraft = null;
/** @type {ReturnType<typeof createStudioBridge> | null} */
let studioBridge = null;
/** @type {Map<string, number>} */
const recentSelfWrites = new Map();
/** @type {Map<string, ReturnType<typeof setTimeout>>} */
const watchTimers = new Map();
let appQuitting = false;
/** @type {Set<string>} */
const loggedOutEnvUrls = new Set();
/** @type {Map<string, Partial<Record<"posts" | "comments" | "links", boolean>> | null>} */
const runtimeDetectedFeatures = new Map();
/** @type {Map<string, string>} */
const uploadedAssetUrlCache = new Map();
/** @type {Set<string>} */
const pendingCleanupAssetPaths = new Set();
let sessionExpiredNotice = false;
let draftSyncQueue = Promise.resolve();
/** @type {Promise<unknown>} */
let startupInstallSyncPromise = Promise.resolve();
/** @type {"system" | "light" | "dark"} */
let currentThemePreference = "system";

/** @param {unknown} theme */
function applyNativeTheme(theme) {
  currentThemePreference = normalizeThemePreference(theme);
  nativeTheme.themeSource = currentThemePreference;
  return currentThemePreference;
}

function currentThemeSnapshot() {
  return {
    theme: currentThemePreference,
    shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
  };
}

function broadcastThemeUpdated() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("theme:updated", currentThemeSnapshot());
  }
}

function runWithDraftSyncLock(fn) {
  const next = draftSyncQueue.then(fn, fn);
  draftSyncQueue = next.catch(() => {});
  return next;
}

function isAuthConnection(conn) {
  return Boolean(conn && conn.authSource && conn.authSource !== "none");
}

function isAuthFailure(error) {
  if (!error || typeof error !== "object") return false;
  const record = /** @type {{ code?: unknown, status?: unknown }} */ (error);
  return (
    record.code === "UNAUTHORIZED" ||
    record.code === "AUTH_REQUIRED" ||
    record.status === 401 ||
    record.status === 403
  );
}

function assertPathInDir(workspaceDir, targetPath) {
  const resolvedDir = path.resolve(workspaceDir);
  const resolvedTarget = path.resolve(String(targetPath));
  const rel = path.relative(resolvedDir, resolvedTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("文件路径不属于当前已登录账号的工作区");
  }
  return resolvedTarget;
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

async function getConnectionAndClient(overrideUrl) {
  const conn = await resolveStudioConnection(overrideUrl);
  const client = createPostsClient({
    baseUrl: conn.baseUrl,
    token: conn.token,
    cookie: conn.cookie,
    username: conn.username,
    password: conn.password,
    onCookieUpdate: async (nextCookie) => {
      if (conn.authSource === "config") {
        const fresh = await readConfig(conn.configPath);
        fresh.sites[conn.baseUrl] = {
          ...(fresh.sites[conn.baseUrl] ?? {}),
          cookie: nextCookie,
          username: conn.username,
          updatedAt: new Date().toISOString(),
        };
        markSelfWrite(conn.configPath);
        await writeConfig(conn.configPath, fresh);
      }
    },
  });
  return { conn, client };
}

async function requireStudioAccount() {
  const { conn, client } = await getConnectionAndClient();
  if (!isAuthConnection(conn)) {
    throw new Error("AUTH_REQUIRED");
  }
  const workspaceDir = await resolveAccountWorkspaceDir({
    baseUrl: conn.baseUrl,
    username: conn.username,
    env: process.env,
  });
  return { conn, client, workspaceDir };
}

async function invalidateExpiredAuth(conn) {
  stopWorkspaceWatcher();
  activeDraft = null;
  const configPath = defaultConfigPath(process.env);
  const current = await readConfig(configPath);
  if (conn.authSource === "config") {
    const existing = current.sites[conn.baseUrl];
    if (existing) {
      const nextCreds = { ...existing };
      delete nextCreds.cookie;
      delete nextCreds.token;
      current.sites[conn.baseUrl] = nextCreds;
    }
  } else if (conn.authSource === "env") {
    loggedOutEnvUrls.add(conn.baseUrl);
  }
  current.defaultUrl = conn.baseUrl;
  markSelfWrite(configPath);
  await writeConfig(configPath, current);
  sessionExpiredNotice = true;
  const { conn: nextConn, view } = await loadConfigViewAndConn();
  lastActiveBaseUrl = nextConn.baseUrl;
  updateWindowTitle(nextConn);
  notifyConfigChanged(view);
}

async function runAuthed(fn, overrideUrl) {
  const { conn, client } = await getConnectionAndClient(overrideUrl);
  if (!isAuthConnection(conn)) {
    stopWorkspaceWatcher();
    activeDraft = null;
    notifyConfigChanged(await loadConfigView());
    throw new Error("AUTH_REQUIRED");
  }
  const workspaceDir = await resolveAccountWorkspaceDir({
    baseUrl: conn.baseUrl,
    username: conn.username,
    env: process.env,
  });
  try {
    return await fn({ conn, client, workspaceDir });
  } catch (error) {
    if (isAuthFailure(error)) {
      await invalidateExpiredAuth(conn);
      throw new Error("AUTH_REQUIRED", { cause: error });
    }
    throw error;
  }
}

function stopWorkspaceWatcher() {
  if (workspaceWatcher) {
    workspaceWatcher.close();
    workspaceWatcher = null;
  }
  for (const timer of watchTimers.values()) {
    clearTimeout(timer);
  }
  watchTimers.clear();
  uploadedAssetUrlCache.clear();
  pendingCleanupAssetPaths.clear();
  currentWorkspaceDir = "";
}

async function startWorkspaceWatcher(dir) {
  stopWorkspaceWatcher();
  currentWorkspaceDir = dir;
  await mkdir(dir, { recursive: true });
  try {
    workspaceWatcher = watch(dir, (_eventType, filename) => {
      if (!filename) return;
      const isBib = filename.endsWith(".bib");
      const isMd = filename.endsWith(".md");
      if (!isMd && !isBib) return;
      const rawChangedPath = path.join(dir, filename);
      if (isRecentSelfWrite(rawChangedPath)) return;

      const targetFilename = isBib
        ? filename.replace(/\.bib$/i, ".md")
        : filename;
      const targetPath = isBib
        ? path.join(dir, targetFilename)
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
  } catch {
    // Watcher is optional on restricted filesystems
  }
}

async function syncWorkspaceWatcherForConnection(conn) {
  if (!isAuthConnection(conn) || !resolveStudioSiteFeatures(conn).posts) {
    stopWorkspaceWatcher();
    activeDraft = null;
    return "";
  }
  const workspaceDir = await resolveAccountWorkspaceDir({
    baseUrl: conn.baseUrl,
    username: conn.username,
    env: process.env,
  });
  if (workspaceDir !== currentWorkspaceDir) {
    await startWorkspaceWatcher(workspaceDir);
  }
  return workspaceDir;
}

async function readLocalPostFile(filePath) {
  const [raw, info] = await Promise.all([
    readFile(filePath, "utf8"),
    stat(filePath),
  ]);
  const extracted = extractPostFromMarkdown(raw);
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
  return { ...extracted, bibliography, mtimeMs };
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
  await mkdir(path.dirname(filePath), { recursive: true });
  markSelfWrite(filePath);
  await writeFile(filePath, formatPostMarkdown(post), "utf8");
  if (options.skipBibWrite !== true) {
    const bibPath = sidecarBibPathForMarkdown(filePath);
    const bibText =
      typeof post?.bibliography === "string"
        ? post.bibliography.replace(/\r\n?/g, "\n").trim()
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

async function uploadRelativeImages(body, baseDir, client, workspaceDir) {
  const result = await uploadRelativeImagesWithTracking(body, baseDir, client, {
    workspaceDir,
    uploadedUrlCache: uploadedAssetUrlCache,
    skipMissing: true,
  });
  for (const assetPath of result.uploadedAssetPaths) {
    pendingCleanupAssetPaths.add(assetPath);
  }
  return result;
}

function postsContentDiffers(local, remote) {
  return (
    String(local.title ?? "").trim() !== String(remote.title ?? "").trim() ||
    String(local.summary ?? "").trim() !== String(remote.summary ?? "").trim() ||
    (local.status ?? "draft") !== (remote.status ?? "draft") ||
    normalizeBodyForCompare(local.body) !==
      normalizeBodyForCompare(remote.body) ||
    normalizeBodyForCompare(local.bibliography ?? "") !==
      normalizeBodyForCompare(remote.bibliography ?? "") ||
    normalizeCitationStyle(local.citationStyle) !==
      normalizeCitationStyle(remote.citationStyle) ||
    JSON.stringify(local.tags ?? []) !== JSON.stringify(remote.tags ?? [])
  );
}

/**
 * Save a staged draft unless it would show readers exactly what the live post
 * already shows (the editor normalising CRLF is the usual culprit). In that case
 * any existing staged draft is discarded and the live post returned, so Studio
 * stops flagging the post as having unpublished changes. The server performs
 * the same check; doing it here saves the write and keeps the UI honest even
 * against an older server.
 */
async function saveOrDropStagedDraft(client, postId, payload) {
  const live = await client.getPost(postId);
  if (live && stagedDraftMatchesLive(payload, unpackPostCitations(live))) {
    return live.draft ? client.discardPostDraft(postId) : live;
  }
  return client.savePostDraft(postId, payload);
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

async function autoSyncLocalDrafts(workspaceDir, client, remotePosts) {
  const locals = await scanLocalPosts(workspaceDir);
  if (locals.length === 0) return;

  const remoteIndexById = new Map();
  for (let i = 0; i < remotePosts.length; i += 1) {
    const id = remotePosts[i]?.id;
    if (id) remoteIndexById.set(id, i);
  }

  for (const local of locals) {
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
      const remote = remotePosts[remoteIdx];
      if (!remote || remote.status !== status) continue;

      if (status === "draft") {
        const hasLocalImgs = await hasExistingLocalImages(
          body,
          path.dirname(local.filePath),
          uploadedAssetUrlCache,
        );
        if (!postsContentDiffers(fresh, remote) && !hasLocalImgs) continue;

        const remoteTime = remote.updatedAt ? Date.parse(remote.updatedAt) : 0;
        const shouldPushLocal =
          hasLocalImgs ||
          !remote.updatedAt ||
          !fresh.updatedAt ||
          fresh.updatedAt === remote.updatedAt ||
          local.mtimeMs > remoteTime;
        if (!shouldPushLocal) continue;

        const { body: uploadedBody } = await uploadRelativeImages(
          body,
          path.dirname(local.filePath),
          client,
          workspaceDir,
        );
        const payload = buildUpdatePayload(remote, {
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
        const enriched = enrichPost(updated);
        await writeLocalPostFileIfUnchanged(
          local.filePath,
          enriched,
          editGeneration,
        );
        remotePosts[remoteIdx] = enriched;
        continue;
      }

      const working = effectiveWorkingPost(remote);
      const hasLocalImgs = await hasExistingLocalImages(
        body,
        path.dirname(local.filePath),
        uploadedAssetUrlCache,
      );
      if (
        !postsContentDiffers(
          { ...fresh, summary: working.summary ?? "" },
          working,
        ) &&
        !hasLocalImgs
      ) {
        continue;
      }
      const workingTime = working.updatedAt ? Date.parse(working.updatedAt) : 0;
      const shouldPushLocal =
        hasLocalImgs ||
        !working.updatedAt ||
        !fresh.updatedAt ||
        fresh.updatedAt === working.updatedAt ||
        local.mtimeMs > workingTime;
      if (!shouldPushLocal) continue;

      const { body: uploadedBody } = await uploadRelativeImages(
        body,
        path.dirname(local.filePath),
        client,
        workspaceDir,
      );
      const packedDraftBody = embedCitationFrontmatter(uploadedBody, {
        bibliography: fresh.bibliography ?? "",
        citationStyle: normalizeCitationStyle(fresh.citationStyle),
      });
      const draftPayload = {
        title,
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
      if (stagedDraftMatchesLive(draftPayload, unpackPostCitations(remote))) {
        if (!remote.draft) continue;
        updated = await client.discardPostDraft(fresh.id);
      } else {
        updated = await client.savePostDraft(fresh.id, draftPayload);
      }
      const enriched = enrichPost(updated);
      await writeLocalPostFileIfUnchanged(
        local.filePath,
        effectiveWorkingPost(enriched),
        editGeneration,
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
  const unpacked = unpackPostCitations(post);
  return {
    ...unpacked,
    translationStatus: translationStatusOf(unpacked),
    publicPath: isLivePostStatus(unpacked.status) ? publicPostPath(unpacked) : "",
  };
}

function serializeConfigView(conn) {
  const detectedFeatures = resolveStudioDetectedFeatures(conn);
  const features = resolveEffectiveSiteFeatures(detectedFeatures, null);
  return {
    baseUrl: conn.baseUrl,
    siteAlias: conn.siteAlias ?? null,
    authSource: conn.authSource,
    authType: conn.token
      ? "bearer"
      : conn.cookie
        ? "cookie"
        : conn.password
          ? "credentials"
          : "none",
    username: conn.username ?? null,
    sessionExpired: isAuthConnection(conn) ? false : sessionExpiredNotice,
    configPath: conn.configPath,
    features,
    detectedFeatures,
    sites: listSavedSites(conn.stored).map((site) => ({
      url: site.url,
      alias: site.alias,
      authType: site.authType,
      username: site.username,
      updatedAt: site.updatedAt,
      isDefault: site.isDefault,
      features: resolveEffectiveSiteFeatures(site.detectedFeatures, null),
      detectedFeatures: site.detectedFeatures,
    })),
    bridge: studioBridge
      ? {
          running: true,
          bridgeFilePath: studioBridge.bridgeFilePath,
        }
      : { running: false, bridgeFilePath: defaultBridgeFilePath(process.env) },
  };
}

function updateWindowTitle(conn) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (isAuthConnection(conn)) {
    mainWindow.setTitle(
      `${APP_DISPLAY_NAME} — ${siteDisplayName(conn.baseUrl, conn.siteAlias)}`,
    );
  } else {
    mainWindow.setTitle(APP_DISPLAY_NAME);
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

async function loadConfigViewAndConn() {
  const conn = await resolveStudioConnection();
  return { conn, view: serializeConfigView(conn) };
}

async function loadConfigView() {
  const { view } = await loadConfigViewAndConn();
  return view;
}

async function performSiteSwitch(rawUrl) {
  const targetUrl = normalizeBaseUrl(String(rawUrl));
  if (lastActiveBaseUrl && targetUrl !== lastActiveBaseUrl) {
    await requestRendererFlush();
    activeDraft = null;
  }
  const configPath = defaultConfigPath(process.env);
  const current = await readConfig(configPath);
  current.defaultUrl = targetUrl;
  loggedOutEnvUrls.delete(targetUrl);
  sessionExpiredNotice = false;
  markSelfWrite(configPath);
  await writeConfig(configPath, current);
  const { conn, view } = await loadConfigViewAndConn();
  lastActiveBaseUrl = conn.baseUrl;
  await syncWorkspaceWatcherForConnection(conn);
  updateWindowTitle(conn);
  notifyConfigChanged(view);
  return { conn, view };
}

async function broadcastConfigChanged() {
  try {
    const { conn, view } = await loadConfigViewAndConn();
    if (isAuthConnection(conn)) {
      sessionExpiredNotice = false;
    }
    if (lastActiveBaseUrl && conn.baseUrl !== lastActiveBaseUrl) {
      activeDraft = null;
    }
    lastActiveBaseUrl = conn.baseUrl;
    updateWindowTitle(conn);
    await syncWorkspaceWatcherForConnection(conn);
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

function registerAppMenu() {
  const sendCmd = (name) => mainWindow?.webContents.send("menu:command", name);
  const template = [
    ...(process.platform === "darwin"
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" },
              { type: "separator" },
              {
                label: "Settings...",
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
      label: "File",
      submenu: [
        {
          label: "New Post",
          accelerator: "CmdOrCtrl+N",
          click: () => sendCmd("new-post"),
        },
        {
          label: "Add Site...",
          click: () => sendCmd("add-site"),
        },
        {
          label: "Save Local Draft",
          accelerator: "CmdOrCtrl+S",
          click: () => sendCmd("save-local"),
        },
        {
          label: "Push to Site",
          accelerator: "CmdOrCtrl+Shift+S",
          click: () => sendCmd("push-remote"),
        },
        ...(process.platform !== "darwin" ? [{ role: "quit" }] : []),
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [{ role: "reload" }, { role: "toggleDevTools" }],
    },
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

function registerIpcHandlers() {
  ipcMain.handle("prefs:get", async () => {
    const prefs = await readStudioPreferences(
      defaultPreferencesPath(process.env),
    );
    if (prefs.theme !== currentThemePreference) {
      applyNativeTheme(prefs.theme);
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

  ipcMain.handle("config:get", async () => {
    const view = await loadConfigView();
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
    setDefault,
    verified,
  }) {
    if (setDefault && lastActiveBaseUrl && baseUrl !== lastActiveBaseUrl) {
      await requestRendererFlush();
      activeDraft = null;
    }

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
        setDefault,
      },
    );
    let nextConfig = upserted.config;
    if (!verified.detectedFeatures && nextConfig.sites[baseUrl]?.detectedFeatures) {
      nextConfig = updateSiteFeatures(nextConfig, baseUrl, null, {
        mode: "detected",
      }).config;
    }
    runtimeDetectedFeatures.set(baseUrl, verified.detectedFeatures ?? null);
    loggedOutEnvUrls.delete(baseUrl);
    sessionExpiredNotice = false;
    markSelfWrite(configPath);
    await writeConfig(configPath, nextConfig);

    const { conn, view } = await loadConfigViewAndConn();
    lastActiveBaseUrl = conn.baseUrl;
    await syncWorkspaceWatcherForConnection(conn);
    updateWindowTitle(conn);
    notifyConfigChanged(view);
    return {
      ok: true,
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
    const { cookie } = await client.login(username, password);
    const verified = await verifyAdminConnection(client);

    return finalizeSiteLogin({
      baseUrl,
      configPath,
      credsPatch: {
        cookie,
        username,
        updatedAt: new Date().toISOString(),
      },
      hasAliasInput,
      normalizedAlias,
      setDefault: input?.setDefault !== false,
      verified,
    });
  });

  ipcMain.handle("config:loginWithToken", async (_event, input) => {
    const baseUrl = normalizeBaseUrl(String(input?.url ?? ""));
    const token = String(input?.token ?? "").trim();
    if (!token) {
      throw new Error("API Token 不能为空");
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
      setDefault: input?.setDefault !== false,
      verified,
    });
  });

  ipcMain.handle("config:logout", async (_event, rawUrl) => {
    const configPath = defaultConfigPath(process.env);
    const current = await readConfig(configPath);
    const targetUrl = rawUrl
      ? normalizeBaseUrl(String(rawUrl))
      : current.defaultUrl || (await resolveStudioConnection()).baseUrl;
    if (targetUrl) {
      if (targetUrl === lastActiveBaseUrl) {
        await requestRendererFlush();
        activeDraft = null;
      }
      const { client, conn } = await getConnectionAndClient(targetUrl);
      if (conn.cookie) await client.logout().catch(() => {});
      let nextConfig;
      if (Object.hasOwn(current.sites, targetUrl)) {
        const removed = removeSiteConfig(current, targetUrl);
        nextConfig = removed.config;
        if (!nextConfig.defaultUrl) {
          nextConfig = { ...nextConfig, defaultUrl: targetUrl };
        }
      } else {
        const nextDefault =
          !current.defaultUrl || current.defaultUrl === targetUrl
            ? (Object.keys(current.sites)[0] ?? targetUrl)
            : current.defaultUrl;
        nextConfig = { defaultUrl: nextDefault, sites: { ...current.sites } };
      }
      loggedOutEnvUrls.add(targetUrl);
      runtimeDetectedFeatures.delete(targetUrl);
      sessionExpiredNotice = false;
      markSelfWrite(configPath);
      await writeConfig(configPath, nextConfig);
    }
    const { conn, view } = await loadConfigViewAndConn();
    lastActiveBaseUrl = conn.baseUrl;
    await syncWorkspaceWatcherForConnection(conn);
    updateWindowTitle(conn);
    notifyConfigChanged(view);
    return view;
  });

  ipcMain.handle("config:switchSite", async (_event, rawUrl) => {
    const { view } = await performSiteSwitch(rawUrl);
    return view;
  });

  ipcMain.handle("config:renameSite", async (_event, input) => {
    const configPath = defaultConfigPath(process.env);
    const current = await readConfig(configPath);
    const ref = String(input?.url ?? "").trim();
    const renamed = renameSiteAlias(current, ref, input?.alias ?? null);
    markSelfWrite(configPath);
    await writeConfig(configPath, renamed.config);
    const { conn, view } = await loadConfigViewAndConn();
    updateWindowTitle(conn);
    notifyConfigChanged(view);
    return view;
  });

  ipcMain.handle("config:testConnection", async (_event, rawUrl) => {
    return runAuthed(async ({ conn, client }) => {
      const verified = await verifyAdminConnection(client);
      const prevDetected = resolveStudioDetectedFeatures(conn);
      const nextDetected = verified.detectedFeatures ?? null;
      runtimeDetectedFeatures.set(conn.baseUrl, nextDetected);
      if (!siteFeaturesEqual(prevDetected, nextDetected)) {
        if (
          conn.baseUrl === lastActiveBaseUrl &&
          !resolveEffectiveSiteFeatures(nextDetected, null).posts
        ) {
          await requestRendererFlush();
          activeDraft = null;
        }
        if (Object.hasOwn(conn.stored.sites, conn.baseUrl)) {
          const configPath = defaultConfigPath(process.env);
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
        }
        const { conn: nextConn, view } = await loadConfigViewAndConn();
        await syncWorkspaceWatcherForConnection(nextConn);
        notifyConfigChanged(view);
      }
      return {
        ok: true,
        baseUrl: conn.baseUrl,
        authType: client.authType(),
        postCount: verified.postCount,
        features: verified.features,
      };
    }, rawUrl);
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

  // Posts + Local Workspace (strictly isolated per signed-in account)
  const editHistory = createEditHistoryStore({
    rootDir: path.join(app.getPath("userData"), "edit-history"),
  });
  async function historyScope() {
    if (currentWorkspaceDir) return currentWorkspaceDir;
    const { workspaceDir } = await requireStudioAccount();
    return workspaceDir;
  }
  ipcMain.handle("history:list", async (_event, payload) => {
    return editHistory.list(await historyScope(), String(payload?.docKey ?? ""));
  });
  ipcMain.handle("history:record", async (_event, payload) => {
    return editHistory.record(
      await historyScope(),
      String(payload?.docKey ?? ""),
      payload?.entry ?? {},
    );
  });
  ipcMain.handle("history:migrate", async (_event, payload) => {
    return editHistory.migrate(
      await historyScope(),
      String(payload?.fromKey ?? ""),
      String(payload?.toKey ?? ""),
    );
  });

  ipcMain.handle("posts:list", async () => {
    const { conn, client } = await getConnectionAndClient();
    if (!isAuthConnection(conn)) {
      stopWorkspaceWatcher();
      activeDraft = null;
      return {
        items: [],
        remoteOk: false,
        authenticated: false,
        authInvalid: false,
        remoteError: null,
        workspaceDir: "",
        baseUrl: conn.baseUrl,
      };
    }

    if (!resolveStudioSiteFeatures(conn).posts) {
      stopWorkspaceWatcher();
      activeDraft = null;
      return {
        items: [],
        remoteOk: true,
        authenticated: true,
        authInvalid: false,
        remoteError: null,
        workspaceDir: "",
        baseUrl: conn.baseUrl,
      };
    }

    const workspaceDir = await syncWorkspaceWatcherForConnection(conn);
    let remotePosts = [];
    let remoteOk = true;
    let remoteError = null;
    try {
      remotePosts = await client.listPosts();
    } catch (error) {
      if (isAuthFailure(error)) {
        await invalidateExpiredAuth(conn);
        return {
          items: [],
          remoteOk: false,
          authenticated: false,
          authInvalid: true,
          remoteError: null,
          workspaceDir: "",
          baseUrl: conn.baseUrl,
        };
      }
      remoteOk = false;
      remoteError = error instanceof Error ? error.message : String(error);
    }

    if (remoteOk) {
      try {
        await runWithDraftSyncLock(() =>
          autoSyncLocalDrafts(workspaceDir, client, remotePosts),
        );
      } catch (error) {
        if (isAuthFailure(error)) {
          await invalidateExpiredAuth(conn);
          return {
            items: [],
            remoteOk: false,
            authenticated: false,
            authInvalid: true,
            remoteError: null,
            workspaceDir: "",
            baseUrl: conn.baseUrl,
          };
        }
        remoteOk = false;
        remoteError = error instanceof Error ? error.message : String(error);
      }
    }

    const listGenerations = new Map(
      [...localEditGenerations.entries()].map(([k, v]) => [k, v]),
    );
    const generationAtScan = (filePath) =>
      listGenerations.get(path.resolve(filePath)) ?? 0;
    const locals = await scanLocalPosts(workspaceDir);
    const archivedIds = new Set();
    const archivedSlugs = new Set();
    const visibleRemotePosts = [];
    for (const remote of remotePosts) {
      if (remote.status === "archived") {
        if (remote.id) archivedIds.add(remote.id);
        if (remote.slug) archivedSlugs.add(remote.slug);
      } else {
        visibleRemotePosts.push(remote);
      }
    }

    const activeLocals = [];
    for (const local of locals) {
      const isArchivedLocal =
        local.status === "archived" ||
        (local.id && archivedIds.has(local.id)) ||
        (local.slug && archivedSlugs.has(local.slug));
      if (isArchivedLocal) {
        markSelfWrite(local.filePath);
        await unlink(local.filePath).catch(() => {});
        continue;
      }
      activeLocals.push(local);
    }

    const localById = new Map();
    const localBySlug = new Map();
    for (const local of activeLocals) {
      if (local.id) localById.set(local.id, local);
      if (local.slug) localBySlug.set(local.slug, local);
    }

    const matchedLocalPaths = new Set();
    const usedNames = new Set(activeLocals.map((local) => local.filename));
    const merged = await Promise.all(
      visibleRemotePosts.map(async (remote) => {
        const enriched = enrichPost(remote);
        const working = effectiveWorkingPost(enriched);
        const existingLocal =
          (remote.id && localById.get(remote.id)) ||
          (remote.slug && localBySlug.get(remote.slug)) ||
          null;
        if (existingLocal) matchedLocalPaths.add(existingLocal.filePath);

        let localFilePath = existingLocal?.filePath ?? null;
        let localFilename = existingLocal?.filename ?? null;
        let syncState = "remote-only";

        if (existingLocal) {
          const sameTimestamp =
            !existingLocal.updatedAt ||
            !working.updatedAt ||
            existingLocal.updatedAt === working.updatedAt;
          const workingMs = working.updatedAt
            ? Date.parse(working.updatedAt)
            : 0;
          const summaryOnlyOrNewerServer =
            !postsContentDiffers(
              { ...existingLocal, summary: working.summary ?? "" },
              working,
            ) &&
            (sameTimestamp ||
              (!Number.isNaN(workingMs) &&
                workingMs > (existingLocal.mtimeMs || 0)));
          if (sameTimestamp && !postsContentDiffers(existingLocal, working)) {
            syncState = "synced";
          } else if (summaryOnlyOrNewerServer) {
            try {
              const wrote = await writeLocalPostFileIfUnchanged(
                existingLocal.filePath,
                working,
                generationAtScan(existingLocal.filePath),
              );
              syncState = wrote ? "synced" : "modified";
            } catch {
              syncState = "modified";
            }
          } else {
            syncState = "modified";
          }
        } else {
          try {
            const targetPath = buildSafePullPath(
              workspaceDir,
              working,
              usedNames,
            );
            await writeLocalPostFile(targetPath, working);
            localFilePath = targetPath;
            localFilename = path.basename(targetPath);
            matchedLocalPaths.add(targetPath);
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
          (enriched.draft || syncState === "modified"),
        );
        const draftUpdatedAt = isLivePostStatus(enriched.status)
          ? (enriched.draft?.updatedAt ??
            (hasDraft ? effectiveUpdatedAt : null))
          : null;

        const effectiveBody =
          syncState === "modified"
            ? (existingLocal?.body ?? working.body)
            : working.body;
        const hasPendingLocalImages = await hasExistingLocalImages(
          effectiveBody,
          localFilePath ? path.dirname(localFilePath) : workspaceDir,
          uploadedAssetUrlCache,
        );

        return {
          ...enriched,
          title:
            syncState === "modified"
              ? (existingLocal?.title ?? working.title)
              : working.title,
          body: effectiveBody,
          tags:
            syncState === "modified"
              ? (existingLocal?.tags ?? working.tags)
              : working.tags,
          bibliography:
            syncState === "modified"
              ? (existingLocal?.bibliography ?? working.bibliography ?? "")
              : (working.bibliography ?? ""),
          citationStyle: normalizeCitationStyle(
            syncState === "modified"
              ? (existingLocal?.citationStyle ?? working.citationStyle)
              : working.citationStyle,
          ),
          draft: enriched.draft ?? null,
          hasDraft,
          draftUpdatedAt,
          updatedAt: effectiveUpdatedAt,
          publishedAt: enriched.publishedAt,
          key: remote.id ?? remote.slug,
          localFilePath,
          localFilename,
          syncState,
          hasPendingLocalImages,
        };
      }),
    );

    for (const local of activeLocals) {
      if (matchedLocalPaths.has(local.filePath)) continue;
      const localUpdatedMs = local.updatedAt ? Date.parse(local.updatedAt) : 0;
      const newestLocalMs = Math.max(
        Number.isNaN(localUpdatedMs) ? 0 : localUpdatedMs,
        local.mtimeMs || 0,
      );
      const hasPendingLocalImages = await hasExistingLocalImages(
        local.body ?? "",
        path.dirname(local.filePath),
        uploadedAssetUrlCache,
      );
      merged.unshift({
        id: local.id,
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
        syncState: "local-only",
        hasPendingLocalImages,
        parseError: local.parseError,
      });
    }

    if (pendingCleanupAssetPaths.size > 0) {
      await runWithDraftSyncLock(() => flushPendingAssetCleanup(workspaceDir));
    }

    return {
      items: merged,
      remoteOk,
      authenticated: true,
      authInvalid: false,
      remoteError,
      workspaceDir,
      baseUrl: conn.baseUrl,
    };
  });

  ipcMain.handle("posts:get", async (_event, id) => {
    return runAuthed(async ({ client }) => {
      const enriched = enrichPost(await client.getPost(String(id)));
      const working = effectiveWorkingPost(enriched);
      return {
        ...enriched,
        title: working.title,
        body: working.body,
        tags: working.tags,
        bibliography: working.bibliography ?? "",
        citationStyle: normalizeCitationStyle(working.citationStyle),
        draft: enriched.draft ?? null,
        hasDraft: Boolean(isLivePostStatus(enriched.status) && enriched.draft),
        draftUpdatedAt: enriched.draft?.updatedAt ?? null,
      };
    });
  });

  ipcMain.handle("posts:saveDraft", async (_event, input) => {
    const editGeneration = localEditGeneration(input?.localFilePath);
    return runWithDraftSyncLock(() =>
      runAuthed(async ({ client, workspaceDir }) => {
        await mkdir(workspaceDir, { recursive: true });
        const validatedLocalPath = input?.localFilePath
          ? assertPathInDir(workspaceDir, input.localFilePath)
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
        );
        const packedDraftBody = embedCitationFrontmatter(body, {
          bibliography:
            typeof input?.bibliography === "string" ? input.bibliography : "",
          citationStyle: normalizeCitationStyle(input?.citationStyle),
        });
        const payload = {
          title: String(input?.title ?? ""),
          body: packedDraftBody,
          tags: Array.isArray(input?.tags) ? input.tags : [],
          ...(input?.hasPublishedAt
            ? { publishedAt: input.publishedAt ?? null }
            : {}),
        };
        const saved = await saveOrDropStagedDraft(client, postId, payload);
        const enriched = enrichPost(saved);
        const working = effectiveWorkingPost(enriched);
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
        return {
          post: {
            ...enriched,
            title: working.title,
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
    return runWithDraftSyncLock(() =>
      runAuthed(async ({ client, workspaceDir }) => {
        await mkdir(workspaceDir, { recursive: true });
        const postId = String(input?.id ?? "");
        if (!postId) {
          throw new Error("post id is required to discard staged draft");
        }
        const validatedLocalPath = input?.localFilePath
          ? assertPathInDir(workspaceDir, input.localFilePath)
          : null;
        const saved = await client.discardPostDraft(postId);
        const enriched = enrichPost(saved);
        const targetLocalPath =
          validatedLocalPath ||
          buildSafePullPath(
            workspaceDir,
            enriched,
            await listUsedFilenames(workspaceDir),
          );
        await writeLocalPostFile(targetLocalPath, enriched);
        return {
          post: {
            ...enriched,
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
    return runWithDraftSyncLock(() =>
      runAuthed(async ({ client, workspaceDir }) => {
        await mkdir(workspaceDir, { recursive: true });
        const validatedLocalPath = input?.localFilePath
          ? assertPathInDir(workspaceDir, input.localFilePath)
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
        return {
          post: enriched,
          localFilePath: targetLocalPath,
          uploadedImageCount: rewrittenCount,
          localWriteSkipped,
        };
      }),
    );
  });

  ipcMain.handle("posts:archive", async (_event, input) => {
    const postId = typeof input === "string" ? input : String(input?.id ?? "");
    const localFilePath =
      input && typeof input === "object" && input.localFilePath
        ? String(input.localFilePath)
        : null;
    return runAuthed(async ({ client, workspaceDir }) => {
      const result = await client.archivePost(postId);
      if (localFilePath) {
        try {
          const safePath = assertPathInDir(workspaceDir, localFilePath);
          await removeLocalPostFile(safePath);
        } catch {
          // Local mirror may already be absent
        }
      }
      return result;
    });
  });

  ipcMain.handle("posts:translate", async (_event, id) => {
    return runAuthed(async ({ client }) =>
      enrichPost(await client.translatePost(String(id))),
    );
  });

  ipcMain.handle("posts:summarize", async (_event, id) => {
    return runAuthed(async ({ client }) =>
      enrichPost(await client.summarizePost(String(id))),
    );
  });

  ipcMain.handle("posts:readLocal", async (_event, filePath) => {
    const { workspaceDir } = await requireStudioAccount();
    const safePath = assertPathInDir(workspaceDir, filePath);
    const extracted = await readLocalPostFile(safePath);
    return { filePath: safePath, ...extracted };
  });

  ipcMain.handle("posts:saveLocal", async (_event, input) => {
    const { workspaceDir } = await requireStudioAccount();
    const post = input?.post ?? {};
    const targetPath = input?.filePath
      ? assertPathInDir(workspaceDir, input.filePath)
      : buildSafePullPath(
          workspaceDir,
          {
            id: post.id,
            slug: post.slug,
            title: post.title || "draft",
          },
          await listUsedFilenames(workspaceDir),
        );
    let nextPost = post;
    if (!post.id && input?.filePath) {
      // Never drop an id that a background sync stamped into the file while
      // the editor still thought the post was local-only: losing it would make
      // the next sync create a duplicate post.
      try {
        const onDisk = extractPostFromMarkdown(await readFile(targetPath, "utf8"));
        if (onDisk.id) {
          nextPost = { ...post, id: onDisk.id, slug: post.slug || onDisk.slug };
        }
      } catch {
        // New file
      }
    }
    bumpLocalEditGeneration(targetPath);
    await writeLocalPostFile(targetPath, nextPost);
    return { filePath: targetPath, id: nextPost.id ?? null };
  });

  ipcMain.handle("posts:deleteLocal", async (_event, filePath) => {
    const { workspaceDir } = await requireStudioAccount();
    const safePath = assertPathInDir(workspaceDir, filePath);
    await removeLocalPostFile(safePath);
    return { ok: true };
  });

  ipcMain.handle("posts:uploadImageBytes", async (_event, payload) => {
    return runAuthed(async ({ client, workspaceDir }) => {
      const filename = String(payload?.filename || "image.png");
      const rawBytes = payload?.bytes;
      const inputBytes =
        rawBytes instanceof Uint8Array ||
        rawBytes instanceof ArrayBuffer ||
        ArrayBuffer.isView(rawBytes)
          ? rawBytes
          : new Uint8Array(0);
      const { buffer } = validateImageBytes(inputBytes);
      try {
        const uploaded = await client.uploadImage(filename, {
          buffer,
          filename,
        });
        return { url: uploaded.url, offline: false };
      } catch (error) {
        if (isAuthFailure(error)) throw error;
        if (isNetworkFailure(error)) {
          const staged = await stageOfflineImage(
            workspaceDir,
            buffer,
            filename,
          );
          return { url: staged.url, offline: true };
        }
        throw error;
      }
    });
  });

  // Comments
  ipcMain.handle("comments:list", async (_event, query) => {
    return runAuthed(({ client }) => client.listComments(query ?? {}));
  });
  ipcMain.handle("comments:moderate", async (_event, { id, payload }) => {
    return runAuthed(({ client }) =>
      client.moderateComment(String(id), payload),
    );
  });

  // Links
  ipcMain.handle("links:list", async () => {
    return runAuthed(({ client }) => client.listLinks());
  });
  ipcMain.handle("links:save", async (_event, { id, payload }) => {
    return runAuthed(({ client }) =>
      id ? client.updateLink(String(id), payload) : client.createLink(payload),
    );
  });
  ipcMain.handle("links:delete", async (_event, id) => {
    return runAuthed(({ client }) => client.deleteLink(String(id)));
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
    const { conn, workspaceDir } = await requireStudioAccount();
    const accountKey = accountWorkspaceKey(conn.baseUrl, conn.username);
    const safeLocalPath = payload?.localFilePath
      ? assertPathInDir(workspaceDir, payload.localFilePath)
      : null;
    return getPostZoteroBinding({
      accountKey,
      postId: payload?.postId ? String(payload.postId) : null,
      localFilePath: safeLocalPath,
    });
  });

  ipcMain.handle("zotero:setBinding", async (_event, payload) => {
    const { conn, workspaceDir } = await requireStudioAccount();
    const accountKey = accountWorkspaceKey(conn.baseUrl, conn.username);
    const safeLocalPath = payload?.localFilePath
      ? assertPathInDir(workspaceDir, payload.localFilePath)
      : null;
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
      accountKey,
      postId: payload?.postId ? String(payload.postId) : null,
      localFilePath: safeLocalPath,
      binding,
    });
  });

  ipcMain.handle("zotero:clearBinding", async (_event, payload) => {
    const { conn, workspaceDir } = await requireStudioAccount();
    const accountKey = accountWorkspaceKey(conn.baseUrl, conn.username);
    const safeLocalPath = payload?.localFilePath
      ? assertPathInDir(workspaceDir, payload.localFilePath)
      : null;
    return clearPostZoteroBinding({
      accountKey,
      postId: payload?.postId ? String(payload.postId) : null,
      localFilePath: safeLocalPath,
    });
  });

  ipcMain.handle("zotero:migrateBinding", async (_event, payload) => {
    const { conn, workspaceDir } = await requireStudioAccount();
    const accountKey = accountWorkspaceKey(conn.baseUrl, conn.username);
    const safeLocalPath = payload?.fromLocalFilePath
      ? assertPathInDir(workspaceDir, payload.fromLocalFilePath)
      : null;
    return migratePostZoteroBinding({
      accountKey,
      fromLocalFilePath: safeLocalPath,
      toPostId: payload?.toPostId ? String(payload.toPostId) : null,
    });
  });

  // Local-only candidate bibliography pools (never synced to site)
  ipcMain.handle("bib:getPool", async (_event, payload) => {
    const { conn, workspaceDir } = await requireStudioAccount();
    const accountKey = accountWorkspaceKey(conn.baseUrl, conn.username);
    const safeLocalPath = payload?.localFilePath
      ? assertPathInDir(workspaceDir, payload.localFilePath)
      : null;
    return readPostBibPool({
      accountKey,
      postId: payload?.postId ? String(payload.postId) : null,
      localFilePath: safeLocalPath,
    });
  });

  ipcMain.handle("bib:setPool", async (_event, payload) => {
    const { conn, workspaceDir } = await requireStudioAccount();
    const accountKey = accountWorkspaceKey(conn.baseUrl, conn.username);
    const safeLocalPath = payload?.localFilePath
      ? assertPathInDir(workspaceDir, payload.localFilePath)
      : null;
    await writePostBibPool({
      accountKey,
      postId: payload?.postId ? String(payload.postId) : null,
      localFilePath: safeLocalPath,
      bibtex: typeof payload?.bibtex === "string" ? payload.bibtex : "",
    });
  });

  ipcMain.handle("bib:clearPool", async (_event, payload) => {
    const { conn, workspaceDir } = await requireStudioAccount();
    const accountKey = accountWorkspaceKey(conn.baseUrl, conn.username);
    const safeLocalPath = payload?.localFilePath
      ? assertPathInDir(workspaceDir, payload.localFilePath)
      : null;
    return clearPostBibPool({
      accountKey,
      postId: payload?.postId ? String(payload.postId) : null,
      localFilePath: safeLocalPath,
    });
  });

  ipcMain.handle("bib:migratePool", async (_event, payload) => {
    const { conn, workspaceDir } = await requireStudioAccount();
    const accountKey = accountWorkspaceKey(conn.baseUrl, conn.username);
    const safeLocalPath = payload?.fromLocalFilePath
      ? assertPathInDir(workspaceDir, payload.fromLocalFilePath)
      : null;
    return migratePostBibPool({
      accountKey,
      fromLocalFilePath: safeLocalPath,
      toPostId: payload?.toPostId ? String(payload.toPostId) : null,
    });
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
  void resolveStudioConnection()
    .then((conn) => updateWindowTitle(conn))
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
  nativeTheme.on("updated", broadcastThemeUpdated);

  registerAppMenu();
  registerIpcHandlers();
  protocol.handle("studio-asset", async (request) => {
    let workspaceDir = currentWorkspaceDir;
    if (!workspaceDir) {
      const conn = await resolveStudioConnection().catch(() => null);
      if (conn && isAuthConnection(conn)) {
        workspaceDir = await resolveAccountWorkspaceDir({
          baseUrl: conn.baseUrl,
          username: conn.username,
          env: process.env,
        }).catch(() => "");
      }
    }
    if (!workspaceDir) {
      return new Response("Forbidden", { status: 403 });
    }
    const resolvedPath = resolveStudioAssetPath(workspaceDir, request.url);
    if (!resolvedPath) {
      return new Response("Forbidden", { status: 403 });
    }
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
      return new Response("Not Found", { status: 404 });
    }
  });
  startupInstallSyncPromise = syncLocalBundleInstall({
    assetsRoot: ASSETS_ROOT,
    env: process.env,
  }).catch(() => {});

  const initialConn = await resolveStudioConnection();
  lastActiveBaseUrl = initialConn.baseUrl;
  await syncWorkspaceWatcherForConnection(initialConn);
  await startConfigWatcher();

  studioBridge = createStudioBridge({
    bridgeFilePath: defaultBridgeFilePath(process.env),
    getState: async () => {
      const conn = await resolveStudioConnection();
      return {
        baseUrl: conn.baseUrl,
        siteAlias: conn.siteAlias ?? null,
        username: conn.username ?? null,
        workspaceDir: currentWorkspaceDir,
        sites: serializeConfigView(conn).sites,
        activeDraft,
      };
    },
    switchSite: async (payload) => {
      const ref =
        typeof payload?.site === "string" && payload.site.trim()
          ? payload.site.trim()
          : typeof payload?.url === "string" && payload.url.trim()
            ? payload.url.trim()
            : "";
      if (!ref) {
        throw new ApiError("VALIDATION_ERROR", "site or url is required", 400);
      }
      const current = await readConfig(defaultConfigPath(process.env));
      const resolved = resolveSiteRef(ref, current, { requireSaved: true });
      const { conn } = await performSiteSwitch(resolved.url);
      return {
        baseUrl: conn.baseUrl,
        siteAlias: conn.siteAlias ?? null,
        username: conn.username ?? null,
        workspaceDir: currentWorkspaceDir,
      };
    },
    applyDraftPatch: async (patch) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("bridge:draft-patch", patch);
      }
      const mode = patch.mode === "append" ? "append" : "replace";
      const next = { ...(activeDraft ?? {}) };
      if (typeof patch.title === "string") next.title = patch.title;
      if (typeof patch.summary === "string") next.summary = patch.summary;
      if (!next.id && typeof patch.status === "string") {
        next.status = patch.status;
      }
      if (Array.isArray(patch.tags)) next.tags = patch.tags;
      if (patch.publishedAt === null || typeof patch.publishedAt === "string") {
        next.publishedAt = patch.publishedAt;
      }
      if (typeof patch.bibliography === "string") {
        next.bibliography = patch.bibliography;
      }
      if (typeof patch.citationStyle === "string") {
        next.citationStyle = normalizeCitationStyle(patch.citationStyle);
      }
      if (typeof patch.body === "string") {
        next.body =
          mode === "append" && typeof next.body === "string" && next.body
            ? `${next.body.replace(/\n+$/, "")}\n\n${patch.body}`
            : patch.body;
      }
      if (isLivePostStatus(next.status)) {
        next.hasUnpublishedDraft = true;
      }
      next.dirty = true;
      activeDraft = next;
      return activeDraft;
    },
    triggerRefresh: async () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("bridge:refresh", {
          at: new Date().toISOString(),
        });
      }
    },
    focusWindow: focusMainWindow,
  });
  await studioBridge.start().catch(() => {
    studioBridge = null;
  });

  await createMainWindow();
  updateWindowTitle(initialConn);

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow();
    }
  });
});

app.on("before-quit", () => {
  appQuitting = true;
  if (configWatchTimer) {
    clearTimeout(configWatchTimer);
    configWatchTimer = null;
  }
  configWatcher?.close();
  workspaceWatcher?.close();
  void studioBridge?.close();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
