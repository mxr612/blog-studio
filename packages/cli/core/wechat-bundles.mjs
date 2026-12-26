import { randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { defaultConfigPath, normalizeBaseUrl } from "./config.mjs";
import { parseWechatCompositePostId, WECHAT_LIMITS } from "./site-utils.mjs";

const WECHAT_BUNDLES_VERSION = 1;
const VALID_BUNDLE_STATUSES = new Set([
  "draft",
  "freepublish-pending",
  "freepublish-failed",
  "published",
  "mass-sending",
  "mass-sent",
  "mass-failed",
  "deleted",
]);

/**
 * @typedef {Object} WechatBundleSlot
 * @property {number} slotIndex
 * @property {string | null} docId
 * @property {string | null} [localFilePath]
 * @property {string} remoteTitle
 * @property {string} [syncedLocalHash]
 * @property {string} [thumbMediaId]
 * @property {string} [thumbUrl]
 * @property {string} [coverHash]
 * @property {string} [coverCrop235_1]
 * @property {string} [coverCrop1_1]
 * @property {string} [articleUrl]
 * @property {boolean} [isDeleted]
 * @property {string} [failReason]
 */

/**
 * @typedef {Object} WechatBundleMassTarget
 * @property {boolean} isToAll
 * @property {number} [tagId]
 * @property {string} [tagName]
 */

/**
 * @typedef {Object} WechatBundleRecord
 * @property {string} bundleId
 * @property {string} siteUrl
 * @property {string} [label]
 * @property {"draft" | "freepublish-pending" | "freepublish-failed" | "published" | "mass-sending" | "mass-sent" | "mass-failed" | "deleted"} status
 * @property {string} [remoteMediaId]
 * @property {string} [remoteArticleId]
 * @property {string} [publishId]
 * @property {string} [msgId]
 * @property {string} [msgDataId]
 * @property {string} [clientMsgId]
 * @property {WechatBundleMassTarget} [massTarget]
 * @property {WechatBundleSlot[]} items
 * @property {string} createdAt
 * @property {string} updatedAt
 */

/**
 * @typedef {Object} WechatBundlesStore
 * @property {number} version
 * @property {Record<string, WechatBundleRecord>} bundles
 */

/**
 * Default path to persisted WeChat multi-article bundle records
 * (`~/.config/blog-studio/wechat-bundles.json`), overridable via `POST_CLI_WECHAT_BUNDLES`.
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function defaultWechatBundlesPath(env = process.env) {
  const override = env.POST_CLI_WECHAT_BUNDLES?.trim();
  if (override) return path.resolve(override);
  return path.join(path.dirname(defaultConfigPath(env)), "wechat-bundles.json");
}

/**
 * Create an empty in-memory bundles store.
 * @returns {WechatBundlesStore}
 */
export function createEmptyWechatBundlesStore() {
  return { version: WECHAT_BUNDLES_VERSION, bundles: {} };
}

/**
 * @param {unknown} rawUrl
 * @returns {string | null}
 */
function normalizeSiteUrlSafe(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    return normalizeBaseUrl(rawUrl);
  } catch {
    return null;
  }
}

/**
 * @param {unknown} raw
 * @param {number} fallbackIndex
 * @returns {WechatBundleSlot | null}
 */
function normalizeSlot(raw, fallbackIndex) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = /** @type {Record<string, unknown>} */ (raw);
  const slotIndex =
    typeof obj.slotIndex === "number" &&
    Number.isInteger(obj.slotIndex) &&
    obj.slotIndex >= 0
      ? obj.slotIndex
      : fallbackIndex;
  /** @type {WechatBundleSlot} */
  const slot = {
    slotIndex,
    docId:
      typeof obj.docId === "string" && obj.docId.trim()
        ? obj.docId.trim()
        : null,
    remoteTitle:
      typeof obj.remoteTitle === "string" ? obj.remoteTitle.trim() : "",
  };
  if (typeof obj.localFilePath === "string" && obj.localFilePath.trim()) {
    slot.localFilePath = path.resolve(obj.localFilePath.trim());
  }
  for (const key of [
    "syncedLocalHash",
    "thumbMediaId",
    "thumbUrl",
    "coverHash",
    "coverCrop235_1",
    "coverCrop1_1",
    "articleUrl",
    "failReason",
  ]) {
    const v = obj[key];
    if (typeof v === "string" && v.trim()) {
      slot[key] = v.trim();
    }
  }
  if (typeof obj.isDeleted === "boolean" && obj.isDeleted) {
    slot.isDeleted = true;
  }
  return slot;
}

/**
 * Normalize a WeChat multi-article bundle record.
 * @param {unknown} raw
 * @returns {WechatBundleRecord | null}
 */
export function normalizeWechatBundleRecord(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = /** @type {Record<string, unknown>} */ (raw);
  const siteUrl = normalizeSiteUrlSafe(obj.siteUrl);
  if (!siteUrl) return null;
  const bundleId =
    typeof obj.bundleId === "string" && obj.bundleId.trim()
      ? obj.bundleId.trim()
      : `bundle_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const rawStatus =
    typeof obj.status === "string" ? obj.status.trim().toLowerCase() : "draft";
  const status = VALID_BUNDLE_STATUSES.has(rawStatus)
    ? /** @type {WechatBundleRecord["status"]} */ (rawStatus)
    : "draft";
  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  /** @type {WechatBundleSlot[]} */
  const items = [];
  for (let i = 0; i < rawItems.length && items.length < WECHAT_LIMITS.maxArticlesPerBundle; i += 1) {
    const normalized = normalizeSlot(rawItems[i], i);
    if (normalized) {
      normalized.slotIndex = items.length;
      items.push(normalized);
    }
  }
  const now = new Date().toISOString();
  /** @type {WechatBundleRecord} */
  const record = {
    bundleId,
    siteUrl,
    status,
    items,
    createdAt:
      typeof obj.createdAt === "string" && obj.createdAt.trim()
        ? obj.createdAt.trim()
        : now,
    updatedAt:
      typeof obj.updatedAt === "string" && obj.updatedAt.trim()
        ? obj.updatedAt.trim()
        : now,
  };
  for (const key of [
    "label",
    "remoteMediaId",
    "remoteArticleId",
    "publishId",
    "msgId",
    "msgDataId",
    "clientMsgId",
  ]) {
    const v = obj[key];
    if (typeof v === "string" && v.trim()) {
      record[key] = v.trim();
    }
  }
  if (
    obj.massTarget &&
    typeof obj.massTarget === "object" &&
    !Array.isArray(obj.massTarget)
  ) {
    const mt = /** @type {Record<string, unknown>} */ (obj.massTarget);
    const isToAll = mt.isToAll !== false;
    /** @type {WechatBundleMassTarget} */
    const massTarget = { isToAll };
    if (
      !isToAll &&
      typeof mt.tagId === "number" &&
      Number.isInteger(mt.tagId) &&
      mt.tagId >= 0
    ) {
      massTarget.tagId = mt.tagId;
    } else if (
      !isToAll &&
      typeof mt.tagId === "string" &&
      /^\d+$/.test(mt.tagId.trim())
    ) {
      massTarget.tagId = Number.parseInt(mt.tagId.trim(), 10);
    }
    if (typeof mt.tagName === "string" && mt.tagName.trim()) {
      massTarget.tagName = mt.tagName.trim();
    }
    record.massTarget = massTarget;
  }
  return record;
}

/**
 * Read persisted WeChat bundle records, returning an empty store when absent or invalid.
 * @param {string} [filePath]
 * @returns {Promise<WechatBundlesStore>}
 */
export async function readWechatBundles(filePath = defaultWechatBundlesPath()) {
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return createEmptyWechatBundlesStore();
    }
    const rawBundles =
      parsed.bundles &&
      typeof parsed.bundles === "object" &&
      !Array.isArray(parsed.bundles)
        ? /** @type {Record<string, unknown>} */ (parsed.bundles)
        : {};
    /** @type {Record<string, WechatBundleRecord>} */
    const bundles = {};
    for (const [key, entry] of Object.entries(rawBundles)) {
      const candidate =
        entry && typeof entry === "object" && !Array.isArray(entry)
          ? { bundleId: key, ...entry }
          : null;
      const norm = normalizeWechatBundleRecord(candidate);
      if (norm) {
        bundles[norm.bundleId] = norm;
      }
    }
    return { version: WECHAT_BUNDLES_VERSION, bundles };
  } catch {
    return createEmptyWechatBundlesStore();
  }
}

/**
 * Atomically persist the WeChat bundles store with restrictive permissions (`0o600`).
 * @param {string} [filePath]
 * @param {WechatBundlesStore} [store]
 * @returns {Promise<void>}
 */
export async function writeWechatBundles(
  filePath = defaultWechatBundlesPath(),
  store = createEmptyWechatBundlesStore(),
) {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => {});

  /** @type {Record<string, WechatBundleRecord>} */
  const normalizedBundles = {};
  for (const [bundleId, rec] of Object.entries(store?.bundles ?? {})) {
    const norm = normalizeWechatBundleRecord({ ...rec, bundleId: rec?.bundleId || bundleId });
    if (norm) {
      normalizedBundles[norm.bundleId] = norm;
    }
  }

  const payload = `${JSON.stringify(
    {
      version: WECHAT_BUNDLES_VERSION,
      bundles: normalizedBundles,
    },
    null,
    2,
  )}\n`;

  const tmpPath = `${filePath}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
  await chmod(tmpPath, 0o600).catch(() => {});
  await rename(tmpPath, filePath);
}

/**
 * Insert or update a bundle record inside an in-memory store.
 * @param {WechatBundlesStore} store
 * @param {Partial<WechatBundleRecord> & { siteUrl: string }} record
 * @returns {WechatBundleRecord}
 */
export function upsertWechatBundle(store, record) {
  const existing =
    typeof record?.bundleId === "string" && record.bundleId.trim()
      ? store?.bundles?.[record.bundleId.trim()]
      : undefined;
  const now = new Date().toISOString();
  const normalized = normalizeWechatBundleRecord({
    ...(existing ?? {}),
    ...record,
    createdAt: record.createdAt ?? existing?.createdAt ?? now,
    updatedAt: record.updatedAt ?? now,
  });
  if (!normalized) {
    throw Object.assign(new Error("Invalid WeChat bundle record"), {
      code: "VALIDATION_ERROR",
      status: 400,
    });
  }
  store.bundles[normalized.bundleId] = normalized;
  return normalized;
}

/**
 * Delete a bundle record by ID from an in-memory store.
 * @param {WechatBundlesStore} store
 * @param {string} bundleId
 * @returns {boolean}
 */
export function deleteWechatBundle(store, bundleId) {
  const key = typeof bundleId === "string" ? bundleId.trim() : "";
  if (!key || !store?.bundles || !Object.hasOwn(store.bundles, key)) {
    return false;
  }
  delete store.bundles[key];
  return true;
}

/**
 * @param {WechatBundlesStore} store
 * @param {string | null | undefined} bundleId
 * @returns {WechatBundleRecord | null}
 */
export function findWechatBundleById(store, bundleId) {
  const key = typeof bundleId === "string" ? bundleId.trim() : "";
  if (!key) return null;
  return store?.bundles?.[key] ?? null;
}

/**
 * @param {WechatBundlesStore} store
 * @param {string | null | undefined} siteUrl
 * @param {string | null | undefined} mediaId
 * @returns {WechatBundleRecord | null}
 */
export function findWechatBundleByMediaId(store, siteUrl, mediaId) {
  const normSite = normalizeSiteUrlSafe(siteUrl);
  const target = typeof mediaId === "string" ? mediaId.trim() : "";
  if (!normSite || !target) return null;
  for (const rec of Object.values(store?.bundles ?? {})) {
    if (rec.siteUrl === normSite && rec.remoteMediaId === target) {
      return rec;
    }
  }
  return null;
}

/**
 * @param {WechatBundlesStore} store
 * @param {string | null | undefined} siteUrl
 * @param {string | null | undefined} msgId
 * @returns {WechatBundleRecord | null}
 */
export function findWechatBundleByMsgId(store, siteUrl, msgId) {
  const normSite = normalizeSiteUrlSafe(siteUrl);
  const target = typeof msgId === "string" ? msgId.trim() : "";
  if (!normSite || !target) return null;
  for (const rec of Object.values(store?.bundles ?? {})) {
    if (rec.siteUrl === normSite && rec.msgId === target) {
      return rec;
    }
  }
  return null;
}

/**
 * @param {WechatBundlesStore} store
 * @param {string | null | undefined} siteUrl
 * @param {string | null | undefined} publishId
 * @returns {WechatBundleRecord | null}
 */
export function findWechatBundleByPublishId(store, siteUrl, publishId) {
  const normSite = normalizeSiteUrlSafe(siteUrl);
  const target = typeof publishId === "string" ? publishId.trim() : "";
  if (!normSite || !target) return null;
  for (const rec of Object.values(store?.bundles ?? {})) {
    if (rec.siteUrl === normSite && rec.publishId === target) {
      return rec;
    }
  }
  return null;
}

/**
 * @param {WechatBundlesStore} store
 * @param {string | null | undefined} siteUrl
 * @param {string | null | undefined} articleId
 * @returns {WechatBundleRecord | null}
 */
export function findWechatBundleByArticleId(store, siteUrl, articleId) {
  const normSite = normalizeSiteUrlSafe(siteUrl);
  const raw = typeof articleId === "string" ? articleId.trim() : "";
  if (!normSite || !raw) return null;
  const parsed = parseWechatCompositePostId(raw);
  const target = parsed.baseId || raw;
  for (const rec of Object.values(store?.bundles ?? {})) {
    if (rec.siteUrl !== normSite || !rec.remoteArticleId) continue;
    if (rec.remoteArticleId === raw || rec.remoteArticleId === target) {
      return rec;
    }
  }
  return null;
}

/**
 * List persisted WeChat bundles (optionally filtered by site), sorted by `updatedAt` desc.
 * @param {WechatBundlesStore} store
 * @param {string | null | undefined} [siteUrl]
 * @returns {WechatBundleRecord[]}
 */
export function listWechatBundles(store, siteUrl) {
  const normSite = siteUrl ? normalizeSiteUrlSafe(siteUrl) : null;
  const rows = Object.values(store?.bundles ?? {}).filter((rec) =>
    normSite ? rec.siteUrl === normSite : true,
  );
  rows.sort((a, b) => {
    const ta = Date.parse(a.updatedAt || a.createdAt || "") || 0;
    const tb = Date.parse(b.updatedAt || b.createdAt || "") || 0;
    return tb - ta;
  });
  return rows;
}
