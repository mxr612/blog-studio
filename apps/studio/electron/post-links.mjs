import { randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  defaultConfigPath,
  defaultWorkspaceDir,
  isWechatSiteUrl,
  normalizeBaseUrl,
} from "@mxr612/blog-cli/config";
import { normalizeWechatCropSpec } from "@mxr612/blog-cli/config";
import { postTitleSlug } from "@mxr612/blog-cli/frontmatter";

const POST_LINKS_VERSION = 1;
const POST_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,127}$/;
const DRAFT_SLUG_PATTERN =
  /^draft-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * @typedef {Object} PostWechatMeta
 * @property {string} [author]
 * @property {string} [digest]
 * @property {string} [coverImage]
 * @property {"classic" | "lapis" | "warm" | "minimal" | "academic"} [theme]
 * @property {string} [contentSourceUrl]
 * @property {boolean} [needOpenComment]
 * @property {boolean} [onlyFansCanComment]
 * @property {boolean} [footnoteLinks]
 * @property {string} [coverCrop235_1]
 * @property {string} [coverCrop1_1]
 */

/**
 * @typedef {Object} PostLinkBindingEntry
 * @property {string} postId
 * @property {string} [slug]
 * @property {"draft" | "published" | "hidden" | "archived"} [status]
 * @property {boolean} [excludeFromRss]
 * @property {string | null} [publishedAt]
 * @property {string} [publicPath]
 * @property {string} [updatedAt]
 * @property {string} [lastSyncedAt]
 * @property {string} [syncedLocalHash]
 * @property {string} [thumbMediaId]
 * @property {string} [thumbUrl]
 * @property {string} [coverHash]
 * @property {"draft" | "published"} [remoteKind]
 * @property {string} [remoteUrl]
 * @property {string} [sourceDraftId]
 * @property {string} [bundleId]
 * @property {number} [articleIndex]
 * @property {number} [articleCount]
 * @property {string} [msgId]
 * @property {string} [msgDataId]
 */

/**
 * @typedef {Object} PostLinkEnrichmentCache
 * @property {string} baseContentHash
 * @property {string} [baseSummary]
 * @property {string} sourceHash
 * @property {"zh" | "en"} sourceLocale
 * @property {string} summary
 * @property {"author" | "ai"} [summarySource]
 * @property {Partial<Record<"zh" | "en", Record<string, any>>>} translations
 * @property {Record<string, string>} syncedSites
 * @property {string} updatedAt
 */

/**
 * @typedef {Object} PostLinkPendingEnrichment
 * @property {string} baseContentHash
 * @property {string} title
 * @property {string} summary
 * @property {"author" | "ai"} [summarySource]
 * @property {string} body
 * @property {boolean} regenerateSummary
 * @property {string} updatedAt
 */

/**
 * @typedef {Object} PostLinkRecord
 * @property {string} docId
 * @property {string} [slug]
 * @property {string} localFilePath
 * @property {string[]} targetSites
 * @property {Record<string, PostLinkBindingEntry>} bindings
 * @property {Record<string, Record<string, string>>} [uploadedAssets]
 * @property {PostLinkEnrichmentCache} [enrichment]
 * @property {PostLinkPendingEnrichment | null} [pendingEnrichment]
 * @property {PostWechatMeta} [wechatMeta]
 * @property {string} updatedAt
 */

export function isDraftSlug(slug) {
  return typeof slug === "string" && DRAFT_SLUG_PATTERN.test(slug.trim());
}

export function normalizeSharedSlug(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim().toLowerCase();
  return POST_SLUG_PATTERN.test(trimmed) ? trimmed : "";
}

export function createSharedDraftSlug(uuid = randomUUID()) {
  return `draft-${uuid}`;
}

export function createSharedPublishedSlug(title, uuid = randomUUID()) {
  return `${postTitleSlug(title || "post")}-${uuid.slice(0, 8)}`;
}

/**
 * True when `record.slug` is a synthetic slug matching a WeChat binding while
 * no non-WeChat blog binding on the record owns that slug.
 * @param {Partial<PostLinkRecord> | null | undefined} record
 * @returns {boolean}
 */
function isRecordSlugPoisonedByWechat(record) {
  const recordSlug = normalizeSharedSlug(record?.slug);
  if (!recordSlug || isDraftSlug(recordSlug)) return false;
  const blogSlugs = new Set();
  const wechatSlugs = new Set();
  for (const [siteUrl, b] of Object.entries(record?.bindings ?? {})) {
    const slug = normalizeSharedSlug(b?.slug);
    if (!slug) continue;
    if (isWechatSiteUrl(siteUrl)) {
      wechatSlugs.add(slug);
    } else {
      blogSlugs.add(slug);
    }
  }
  return wechatSlugs.has(recordSlug) && !blogSlugs.has(recordSlug);
}

/**
 * Pick the canonical shared slug across a record's bindings, persisted slug,
 * and extra candidate slugs, strongly preferring non-draft live slugs.
 * WeChat bindings use synthetic title-derived slugs and are ignored.
 * @param {Partial<PostLinkRecord> | null | undefined} record
 * @param {Array<string | null | undefined>} [extraSlugs]
 * @returns {string}
 */
export function pickCanonicalSlug(record, extraSlugs = []) {
  /** @type {string[]} */
  const liveBindingSlugs = [];
  /** @type {string[]} */
  const draftBindingSlugs = [];
  for (const [siteUrl, b] of Object.entries(record?.bindings ?? {})) {
    if (isWechatSiteUrl(siteUrl)) continue;
    const slug = normalizeSharedSlug(b?.slug);
    if (!slug) continue;
    if (b?.status === "published" || b?.status === "hidden") {
      liveBindingSlugs.push(slug);
    } else {
      draftBindingSlugs.push(slug);
    }
  }
  const recordSlug = isRecordSlugPoisonedByWechat(record)
    ? ""
    : normalizeSharedSlug(record?.slug);
  const extras = extraSlugs
    .map((s) => normalizeSharedSlug(s))
    .filter(Boolean);

  const ordered = [
    ...liveBindingSlugs,
    ...draftBindingSlugs,
    ...(recordSlug ? [recordSlug] : []),
    ...extras,
  ];
  const nonDraft = ordered.find((s) => !isDraftSlug(s));
  if (nonDraft) return nonDraft;
  return ordered[0] ?? "";
}

/**
 * Resolve the shared slug to send when creating/updating a post across sites.
 * @param {{
 *   record?: Partial<PostLinkRecord> | null,
 *   extraSlugs?: Array<string | null | undefined>,
 *   forLivePublish?: boolean,
 *   title?: string,
 * }} [params]
 * @returns {string}
 */
export function resolveTargetSharedSlug(params = {}) {
  const canonical = pickCanonicalSlug(params.record, params.extraSlugs ?? []);
  if (params.forLivePublish) {
    return canonical && !isDraftSlug(canonical)
      ? canonical
      : createSharedPublishedSlug(params.title || "post");
  }
  return canonical || createSharedDraftSlug();
}

/**
 * @typedef {Object} PostLinksStore
 * @property {number} version
 * @property {Record<string, PostLinkRecord>} records
 */

/**
 * Default path to persisted cross-site document links (`~/.config/blog-studio/post-links.json`).
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function defaultPostLinksPath(env = process.env) {
  const override = env.POST_CLI_POST_LINKS?.trim();
  if (override) return path.resolve(override);
  return path.join(path.dirname(defaultConfigPath(env)), "post-links.json");
}

/**
 * Directory for unbound or multi-site local Markdown drafts (`~/.config/blog-studio/posts/local`).
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function resolveLocalWorkspaceDir(env = process.env) {
  return path.join(defaultWorkspaceDir(env), "local");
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
 * @param {unknown} rawList
 * @returns {string[]}
 */
function normalizeTargetSiteList(rawList) {
  if (!Array.isArray(rawList)) return [];
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  for (const raw of rawList) {
    const normalized = normalizeSiteUrlSafe(raw);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

/**
 * @param {unknown} rawBinding
 * @returns {PostLinkBindingEntry | null}
 */
function normalizeBindingEntry(rawBinding) {
  if (!rawBinding || typeof rawBinding !== "object" || Array.isArray(rawBinding)) {
    return null;
  }
  const obj = /** @type {Record<string, unknown>} */ (rawBinding);
  const postId = typeof obj.postId === "string" ? obj.postId.trim() : "";
  if (!postId) return null;
  /** @type {PostLinkBindingEntry} */
  const entry = { postId };
  if (typeof obj.slug === "string" && obj.slug.trim()) {
    entry.slug = obj.slug.trim();
  }
  if (
    obj.status === "draft" ||
    obj.status === "published" ||
    obj.status === "hidden" ||
    obj.status === "archived"
  ) {
    entry.status = obj.status;
  }
  if (typeof obj.excludeFromRss === "boolean") {
    entry.excludeFromRss = obj.excludeFromRss;
  }
  if (obj.publishedAt === null || typeof obj.publishedAt === "string") {
    entry.publishedAt = obj.publishedAt;
  }
  if (typeof obj.publicPath === "string") {
    entry.publicPath = obj.publicPath;
  }
  if (typeof obj.updatedAt === "string" && obj.updatedAt.trim()) {
    entry.updatedAt = obj.updatedAt.trim();
  }
  if (typeof obj.lastSyncedAt === "string" && obj.lastSyncedAt.trim()) {
    entry.lastSyncedAt = obj.lastSyncedAt.trim();
  }
  if (typeof obj.syncedLocalHash === "string" && obj.syncedLocalHash.trim()) {
    entry.syncedLocalHash = obj.syncedLocalHash.trim();
  }
  if (typeof obj.thumbMediaId === "string" && obj.thumbMediaId.trim()) {
    entry.thumbMediaId = obj.thumbMediaId.trim();
  }
  if (typeof obj.thumbUrl === "string" && obj.thumbUrl.trim()) {
    entry.thumbUrl = obj.thumbUrl.trim();
  }
  if (typeof obj.coverHash === "string" && obj.coverHash.trim()) {
    entry.coverHash = obj.coverHash.trim();
  }
  if (obj.remoteKind === "draft" || obj.remoteKind === "published") {
    entry.remoteKind = obj.remoteKind;
  }
  if (typeof obj.remoteUrl === "string" && obj.remoteUrl.trim()) {
    entry.remoteUrl = obj.remoteUrl.trim();
  }
  if (typeof obj.sourceDraftId === "string" && obj.sourceDraftId.trim()) {
    entry.sourceDraftId = obj.sourceDraftId.trim();
  }
  if (typeof obj.bundleId === "string" && obj.bundleId.trim()) {
    entry.bundleId = obj.bundleId.trim();
  }
  if (
    typeof obj.articleIndex === "number" &&
    Number.isInteger(obj.articleIndex) &&
    obj.articleIndex >= 0
  ) {
    entry.articleIndex = obj.articleIndex;
  }
  if (
    typeof obj.articleCount === "number" &&
    Number.isInteger(obj.articleCount) &&
    obj.articleCount >= 1
  ) {
    entry.articleCount = obj.articleCount;
  }
  if (typeof obj.msgId === "string" && obj.msgId.trim()) {
    entry.msgId = obj.msgId.trim();
  }
  if (typeof obj.msgDataId === "string" && obj.msgDataId.trim()) {
    entry.msgDataId = obj.msgDataId.trim();
  }
  return entry;
}

/**
 * Normalize per-post WeChat metadata stored on a PostLinkRecord.
 * @param {unknown} raw
 * @returns {PostWechatMeta | undefined}
 */
export function normalizePostWechatMeta(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const obj = /** @type {Record<string, unknown>} */ (raw);
  /** @type {PostWechatMeta} */
  const out = {};
  if (typeof obj.author === "string" && obj.author.trim()) {
    out.author = obj.author.trim();
  }
  if (typeof obj.digest === "string" && obj.digest.trim()) {
    out.digest = obj.digest.trim();
  }
  if (typeof obj.coverImage === "string" && obj.coverImage.trim()) {
    out.coverImage = obj.coverImage.trim();
  }
  if (
    typeof obj.theme === "string" &&
    ["classic", "lapis", "warm", "minimal", "academic"].includes(
      obj.theme.trim().toLowerCase(),
    )
  ) {
    out.theme = /** @type {PostWechatMeta["theme"]} */ (
      obj.theme.trim().toLowerCase()
    );
  }
  if (typeof obj.contentSourceUrl === "string" && obj.contentSourceUrl.trim()) {
    out.contentSourceUrl = obj.contentSourceUrl.trim();
  }
  if (typeof obj.needOpenComment === "boolean") {
    out.needOpenComment = obj.needOpenComment;
  }
  if (typeof obj.onlyFansCanComment === "boolean") {
    out.onlyFansCanComment = obj.onlyFansCanComment;
  }
  if (typeof obj.footnoteLinks === "boolean") {
    out.footnoteLinks = obj.footnoteLinks;
  }
  const crop235 = normalizeWechatCropSpec(obj.coverCrop235_1);
  if (crop235) {
    out.coverCrop235_1 = crop235;
  }
  const crop1 = normalizeWechatCropSpec(obj.coverCrop1_1);
  if (crop1) {
    out.coverCrop1_1 = crop1;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * @param {unknown} rawAssets
 * @returns {Record<string, Record<string, string>> | undefined}
 */
function normalizeUploadedAssets(rawAssets) {
  if (!rawAssets || typeof rawAssets !== "object" || Array.isArray(rawAssets)) {
    return undefined;
  }
  /** @type {Record<string, Record<string, string>>} */
  const out = {};
  let hasAny = false;
  for (const [rawSite, rawMap] of Object.entries(rawAssets)) {
    const siteUrl = normalizeSiteUrlSafe(rawSite);
    if (!siteUrl || !rawMap || typeof rawMap !== "object" || Array.isArray(rawMap)) {
      continue;
    }
    /** @type {Record<string, string>} */
    const siteMap = {};
    let hasSiteEntry = false;
    for (const [k, v] of Object.entries(rawMap)) {
      if (typeof k === "string" && k && typeof v === "string" && v.trim()) {
        siteMap[k] = v.trim();
        hasSiteEntry = true;
      }
    }
    if (hasSiteEntry) {
      out[siteUrl] = siteMap;
      hasAny = true;
    }
  }
  return hasAny ? out : undefined;
}

/**
 * @param {unknown} rawEnrichment
 * @returns {PostLinkEnrichmentCache | undefined}
 */
function normalizeEnrichmentCache(rawEnrichment) {
  if (
    !rawEnrichment ||
    typeof rawEnrichment !== "object" ||
    Array.isArray(rawEnrichment)
  ) {
    return undefined;
  }
  const obj = /** @type {Record<string, unknown>} */ (rawEnrichment);
  const baseContentHash =
    typeof obj.baseContentHash === "string" ? obj.baseContentHash.trim() : "";
  const sourceHash =
    typeof obj.sourceHash === "string" ? obj.sourceHash.trim() : "";
  const sourceLocale =
    obj.sourceLocale === "zh" || obj.sourceLocale === "en"
      ? obj.sourceLocale
      : null;
  if (!baseContentHash || !sourceHash || !sourceLocale) return undefined;
  if (
    !obj.translations ||
    typeof obj.translations !== "object" ||
    Array.isArray(obj.translations)
  ) {
    return undefined;
  }
  /** @type {Partial<Record<"zh" | "en", Record<string, any>>>} */
  const translations = {};
  for (const loc of /** @type {const} */ (["zh", "en"])) {
    const entry = /** @type {Record<string, unknown>} */ (obj.translations)[
      loc
    ];
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      translations[loc] = { ...entry };
    }
  }
  if (Object.keys(translations).length === 0) return undefined;
  /** @type {Record<string, string>} */
  const syncedSites = {};
  if (
    obj.syncedSites &&
    typeof obj.syncedSites === "object" &&
    !Array.isArray(obj.syncedSites)
  ) {
    for (const [rawSite, hash] of Object.entries(obj.syncedSites)) {
      const siteUrl = normalizeSiteUrlSafe(rawSite);
      if (siteUrl && typeof hash === "string" && hash.trim()) {
        syncedSites[siteUrl] = hash.trim();
      }
    }
  }
  const summarySource =
    obj.summarySource === "author" || obj.summarySource === "ai"
      ? obj.summarySource
      : undefined;
  return {
    baseContentHash,
    ...(typeof obj.baseSummary === "string"
      ? { baseSummary: obj.baseSummary }
      : {}),
    sourceHash,
    sourceLocale,
    summary: typeof obj.summary === "string" ? obj.summary : "",
    ...(summarySource ? { summarySource } : {}),
    translations,
    syncedSites,
    updatedAt:
      typeof obj.updatedAt === "string" && obj.updatedAt.trim()
        ? obj.updatedAt.trim()
        : new Date().toISOString(),
  };
}

/**
 * @param {unknown} rawPending
 * @returns {PostLinkPendingEnrichment | undefined}
 */
function normalizePendingEnrichment(rawPending) {
  if (!rawPending || typeof rawPending !== "object" || Array.isArray(rawPending)) {
    return undefined;
  }
  const obj = /** @type {Record<string, unknown>} */ (rawPending);
  const baseContentHash =
    typeof obj.baseContentHash === "string" ? obj.baseContentHash.trim() : "";
  const title = typeof obj.title === "string" ? obj.title : "";
  const body = typeof obj.body === "string" ? obj.body : "";
  if (!baseContentHash || !title.trim() || !body) return undefined;
  const summarySource =
    obj.summarySource === "author" || obj.summarySource === "ai"
      ? obj.summarySource
      : undefined;
  return {
    baseContentHash,
    title,
    summary: typeof obj.summary === "string" ? obj.summary : "",
    ...(summarySource ? { summarySource } : {}),
    body,
    regenerateSummary: Boolean(obj.regenerateSummary),
    updatedAt:
      typeof obj.updatedAt === "string" && obj.updatedAt.trim()
        ? obj.updatedAt.trim()
        : new Date().toISOString(),
  };
}

/**
 * @param {string} docId
 * @param {unknown} rawRecord
 * @returns {PostLinkRecord | null}
 */
function normalizeRecord(docId, rawRecord) {
  if (!rawRecord || typeof rawRecord !== "object" || Array.isArray(rawRecord)) {
    return null;
  }
  const obj = /** @type {Record<string, unknown>} */ (rawRecord);
  const id =
    typeof obj.docId === "string" && obj.docId.trim() ? obj.docId.trim() : docId;
  if (!id) return null;

  const localFilePath =
    typeof obj.localFilePath === "string" && obj.localFilePath.trim()
      ? path.resolve(obj.localFilePath.trim())
      : "";

  const targetSites = normalizeTargetSiteList(obj.targetSites);
  /** @type {Record<string, PostLinkBindingEntry>} */
  const bindings = {};
  if (obj.bindings && typeof obj.bindings === "object" && !Array.isArray(obj.bindings)) {
    for (const [rawSite, rawEntry] of Object.entries(obj.bindings)) {
      const siteUrl = normalizeSiteUrlSafe(rawSite);
      if (!siteUrl) continue;
      const entry = normalizeBindingEntry(rawEntry);
      if (entry) bindings[siteUrl] = entry;
    }
  }

  const uploadedAssets = normalizeUploadedAssets(obj.uploadedAssets);
  const enrichment = normalizeEnrichmentCache(obj.enrichment);
  const pendingEnrichment = normalizePendingEnrichment(obj.pendingEnrichment);
  const wechatMeta = normalizePostWechatMeta(obj.wechatMeta);
  const rawRecordSlug = normalizeSharedSlug(obj.slug);
  const slug =
    rawRecordSlug &&
    !isRecordSlugPoisonedByWechat({ slug: rawRecordSlug, bindings })
      ? rawRecordSlug
      : pickCanonicalSlug({ bindings });
  const updatedAt =
    typeof obj.updatedAt === "string" && obj.updatedAt.trim()
      ? obj.updatedAt.trim()
      : new Date().toISOString();

  return {
    docId: id,
    ...(slug ? { slug } : {}),
    localFilePath,
    targetSites,
    bindings,
    ...(uploadedAssets ? { uploadedAssets } : {}),
    ...(enrichment ? { enrichment } : {}),
    ...(pendingEnrichment ? { pendingEnrichment } : {}),
    ...(wechatMeta ? { wechatMeta } : {}),
    updatedAt,
  };
}

/**
 * Create an empty in-memory post-links store.
 * @returns {PostLinksStore}
 */
export function createEmptyPostLinksStore() {
  return { version: POST_LINKS_VERSION, records: {} };
}

/**
 * Read persisted cross-site document links, returning an empty store when absent or invalid.
 * @param {string} [linksPath]
 * @returns {Promise<PostLinksStore>}
 */
export async function readPostLinks(linksPath = defaultPostLinksPath()) {
  try {
    const raw = await readFile(linksPath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return createEmptyPostLinksStore();
    }
    const rawRecords =
      parsed.records &&
      typeof parsed.records === "object" &&
      !Array.isArray(parsed.records)
        ? /** @type {Record<string, unknown>} */ (parsed.records)
        : {};
    /** @type {Record<string, PostLinkRecord>} */
    const records = {};
    for (const [key, rawRecord] of Object.entries(rawRecords)) {
      const norm = normalizeRecord(key, rawRecord);
      if (norm) {
        records[norm.docId] = norm;
      }
    }
    return { version: POST_LINKS_VERSION, records };
  } catch {
    return createEmptyPostLinksStore();
  }
}

/**
 * Atomically persist the post-links store with restrictive permissions (`0o600`).
 * @param {string} [linksPath]
 * @param {PostLinksStore} store
 * @returns {Promise<void>}
 */
export async function writePostLinks(
  linksPath = defaultPostLinksPath(),
  store = createEmptyPostLinksStore(),
) {
  const dir = path.dirname(linksPath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => {});

  /** @type {Record<string, PostLinkRecord>} */
  const normalizedRecords = {};
  for (const [docId, rec] of Object.entries(store?.records ?? {})) {
    const norm = normalizeRecord(docId, rec);
    if (norm) normalizedRecords[norm.docId] = norm;
  }

  const payload = `${JSON.stringify(
    {
      version: POST_LINKS_VERSION,
      records: normalizedRecords,
    },
    null,
    2,
  )}\n`;

  const tmpPath = `${linksPath}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
  await chmod(tmpPath, 0o600).catch(() => {});
  await rename(tmpPath, linksPath);
}

/**
 * @param {PostLinksStore} store
 * @param {string | null | undefined} docId
 * @returns {PostLinkRecord | null}
 */
export function findRecordByDocId(store, docId) {
  const key = typeof docId === "string" ? docId.trim() : "";
  if (!key) return null;
  return store?.records?.[key] ?? null;
}

/**
 * @param {PostLinksStore} store
 * @param {string | null | undefined} filePath
 * @returns {PostLinkRecord | null}
 */
export function findRecordByLocalPath(store, filePath) {
  if (typeof filePath !== "string" || !filePath.trim()) return null;
  const resolved = path.resolve(filePath.trim());
  for (const rec of Object.values(store?.records ?? {})) {
    if (rec.localFilePath && path.resolve(rec.localFilePath) === resolved) {
      return rec;
    }
  }
  return null;
}

/**
 * @param {PostLinksStore} store
 * @param {string | null | undefined} siteUrl
 * @param {string | null | undefined} postId
 * @returns {PostLinkRecord | null}
 */
export function findRecordBySitePost(store, siteUrl, postId) {
  const normSite = normalizeSiteUrlSafe(siteUrl);
  const pid = typeof postId === "string" ? postId.trim() : "";
  if (!normSite || !pid) return null;
  for (const rec of Object.values(store?.records ?? {})) {
    if (rec.bindings?.[normSite]?.postId === pid) {
      return rec;
    }
  }
  return null;
}

/**
 * @param {PostLinksStore} store
 * @param {string | null | undefined} slug
 * @returns {PostLinkRecord | null}
 */
export function findRecordBySlug(store, slug) {
  const target = normalizeSharedSlug(slug);
  if (!target) return null;
  for (const rec of Object.values(store?.records ?? {})) {
    if (
      !isRecordSlugPoisonedByWechat(rec) &&
      normalizeSharedSlug(rec.slug) === target
    ) {
      return rec;
    }
    for (const [siteUrl, b] of Object.entries(rec.bindings ?? {})) {
      if (isWechatSiteUrl(siteUrl)) continue;
      if (normalizeSharedSlug(b?.slug) === target) {
        return rec;
      }
    }
  }
  return null;
}

/**
 * Group unlinked remote posts across multiple distinct sites that share the same slug.
 * Ambiguous buckets where the same site has multiple posts with the same slug are skipped.
 * @param {Array<{ siteUrl: string, remote: any }>} entries
 * @returns {Array<{ slug: string, entries: Array<{ siteUrl: string, remote: any }> }>}
 */
export function groupUnlinkedRemotePostsBySlug(entries) {
  /** @type {Map<string, Array<{ siteUrl: string, remote: any }>>} */
  const buckets = new Map();
  for (const entry of entries ?? []) {
    const slug = normalizeSharedSlug(entry?.remote?.slug);
    const siteUrl = normalizeSiteUrlSafe(entry?.siteUrl);
    if (!slug || !siteUrl || isWechatSiteUrl(siteUrl)) continue;
    let bucket = buckets.get(slug);
    if (!bucket) {
      bucket = [];
      buckets.set(slug, bucket);
    }
    bucket.push({ siteUrl, remote: entry.remote });
  }
  /** @type {Array<{ slug: string, entries: Array<{ siteUrl: string, remote: any }> }>} */
  const grouped = [];
  for (const [slug, bucket] of buckets.entries()) {
    if (bucket.length < 2) continue;
    const distinctSites = new Set(bucket.map((e) => e.siteUrl));
    if (distinctSites.size !== bucket.length || distinctSites.size < 2) {
      continue;
    }
    grouped.push({ slug, entries: bucket });
  }
  return grouped;
}

/**
 * Find an existing post-link record by `docId`, `localFilePath`, or any existing
 * `(siteUrl, postId)` binding, or create a fresh one in `store`.
 * @param {PostLinksStore} store
 * @param {{
 *   docId?: string | null,
 *   localFilePath?: string | null,
 *   existingBindings?: Array<{ siteUrl: string, postId?: string | null }> | Record<string, { postId?: string | null }>,
 * }} [params]
 * @returns {PostLinkRecord}
 */
export function findOrCreateRecord(store, params = {}) {
  if (!store.records || typeof store.records !== "object") {
    store.records = {};
  }

  let record = findRecordByDocId(store, params.docId);
  if (!record && params.localFilePath) {
    record = findRecordByLocalPath(store, params.localFilePath);
  }
  if (!record && params.existingBindings) {
    const entries = Array.isArray(params.existingBindings)
      ? params.existingBindings.map((b) => [b.siteUrl, b.postId])
      : Object.entries(params.existingBindings).map(([siteUrl, b]) => [
          siteUrl,
          b?.postId,
        ]);
    for (const [siteUrl, postId] of entries) {
      record = findRecordBySitePost(store, siteUrl, postId);
      if (record) break;
    }
  }

  const resolvedPath =
    typeof params.localFilePath === "string" && params.localFilePath.trim()
      ? path.resolve(params.localFilePath.trim())
      : "";

  if (record) {
    if (resolvedPath && !record.localFilePath) {
      record.localFilePath = resolvedPath;
      record.updatedAt = new Date().toISOString();
    }
    return record;
  }

  const docId =
    typeof params.docId === "string" && params.docId.trim()
      ? params.docId.trim()
      : `doc_${randomUUID()}`;
  const created = {
    docId,
    localFilePath: resolvedPath,
    targetSites: [],
    bindings: {},
    updatedAt: new Date().toISOString(),
  };
  store.records[docId] = created;
  return created;
}

/**
 * Update normalized target sites on a post-link record while preserving existing bindings.
 * @param {PostLinksStore} store
 * @param {{
 *   docId?: string | null,
 *   localFilePath?: string | null,
 *   targetSites: string[],
 *   preserveBoundSites?: boolean,
 * }} params
 * @returns {PostLinkRecord}
 */
export function setRecordTargets(store, params) {
  const record = findOrCreateRecord(store, {
    docId: params.docId,
    localFilePath: params.localFilePath,
  });
  if (params.localFilePath?.trim()) {
    record.localFilePath = path.resolve(params.localFilePath.trim());
  }
  const normalized = normalizeTargetSiteList(params.targetSites);
  if (params.preserveBoundSites) {
    const seen = new Set(normalized);
    for (const boundSite of Object.keys(record.bindings)) {
      if (!seen.has(boundSite)) {
        seen.add(boundSite);
        normalized.push(boundSite);
      }
    }
  }
  record.targetSites = normalized;
  record.updatedAt = new Date().toISOString();
  return record;
}

/**
 * Upsert a site binding on a post-link record.
 * @param {PostLinksStore} store
 * @param {{
 *   docId?: string | null,
 *   localFilePath?: string | null,
 *   siteUrl: string,
 *   binding: PostLinkBindingEntry,
 *   addToTargets?: boolean,
 * }} params
 * @returns {PostLinkRecord}
 */
export function upsertRecordBinding(store, params) {
  const siteUrl = normalizeSiteUrlSafe(params.siteUrl);
  if (!siteUrl) {
    throw new Error(`Invalid siteUrl for binding: ${String(params.siteUrl)}`);
  }
  const entry = normalizeBindingEntry(params.binding);
  if (!entry) {
    throw new Error("binding.postId is required");
  }

  const record = findOrCreateRecord(store, {
    docId: params.docId,
    localFilePath: params.localFilePath,
    existingBindings: [{ siteUrl, postId: entry.postId }],
  });
  if (params.localFilePath?.trim()) {
    record.localFilePath = path.resolve(params.localFilePath.trim());
  }
  const mergedBinding = {
    ...(record.bindings[siteUrl] ?? {}),
    ...entry,
  };
  if (
    entry.remoteKind === "draft" &&
    !/^(?:pub:|pub-pending:|mass:)/.test(entry.postId)
  ) {
    delete mergedBinding.sourceDraftId;
  }
  record.bindings[siteUrl] = mergedBinding;
  if (params.addToTargets !== false && !record.targetSites.includes(siteUrl)) {
    record.targetSites = [...record.targetSites, siteUrl];
  }
  const canonicalSlug = pickCanonicalSlug(record);
  if (canonicalSlug) {
    record.slug = canonicalSlug;
  } else if (isRecordSlugPoisonedByWechat(record)) {
    delete record.slug;
  }
  record.updatedAt = new Date().toISOString();
  return record;
}

/**
 * Remove a site binding (and optionally its target/uploaded asset cache) from a record.
 * @param {PostLinksStore} store
 * @param {{
 *   docId?: string | null,
 *   localFilePath?: string | null,
 *   siteUrl: string,
 *   removeFromTargets?: boolean,
 * }} params
 * @returns {boolean}
 */
export function removeRecordBinding(store, params) {
  const siteUrl = normalizeSiteUrlSafe(params.siteUrl);
  if (!siteUrl) return false;
  const record =
    findRecordByDocId(store, params.docId) ??
    findRecordByLocalPath(store, params.localFilePath);
  if (!record) return false;

  let changed = false;
  if (Object.hasOwn(record.bindings, siteUrl)) {
    delete record.bindings[siteUrl];
    changed = true;
  }
  if (params.removeFromTargets && record.targetSites.includes(siteUrl)) {
    record.targetSites = record.targetSites.filter((u) => u !== siteUrl);
    changed = true;
  }
  if (record.uploadedAssets && Object.hasOwn(record.uploadedAssets, siteUrl)) {
    delete record.uploadedAssets[siteUrl];
    if (Object.keys(record.uploadedAssets).length === 0) {
      delete record.uploadedAssets;
    }
    changed = true;
  }
  if (changed) {
    record.updatedAt = new Date().toISOString();
  }
  return changed;
}

/**
 * Cache an uploaded remote URL for a raw asset key (`./.assets/...` or `/uploads/...`) on a site.
 * @param {PostLinksStore} store
 * @param {{
 *   docId: string,
 *   siteUrl: string,
 *   rawKey: string,
 *   remoteUrl: string,
 * }} params
 * @returns {boolean}
 */
export function recordUploadedAsset(store, params) {
  const record = findRecordByDocId(store, params.docId);
  const siteUrl = normalizeSiteUrlSafe(params.siteUrl);
  const rawKey = typeof params.rawKey === "string" ? params.rawKey.trim() : "";
  const remoteUrl =
    typeof params.remoteUrl === "string" ? params.remoteUrl.trim() : "";
  if (!record || !siteUrl || !rawKey || !remoteUrl) return false;

  if (!record.uploadedAssets) record.uploadedAssets = {};
  if (!record.uploadedAssets[siteUrl]) record.uploadedAssets[siteUrl] = {};
  if (record.uploadedAssets[siteUrl][rawKey] === remoteUrl) return false;

  record.uploadedAssets[siteUrl][rawKey] = remoteUrl;
  record.updatedAt = new Date().toISOString();
  return true;
}

/**
 * Update per-post WeChat publishing metadata on a record.
 * @param {PostLinksStore} store
 * @param {{
 *   docId?: string | null,
 *   localFilePath?: string | null,
 *   wechatMeta: PostWechatMeta | null | undefined,
 * }} params
 * @returns {PostLinkRecord | null}
 */
export function setRecordWechatMeta(store, params) {
  const record =
    findRecordByDocId(store, params.docId) ??
    findRecordByLocalPath(store, params.localFilePath);
  if (!record) return null;
  const normalized = normalizePostWechatMeta(params.wechatMeta);
  if (normalized) {
    record.wechatMeta = normalized;
  } else {
    delete record.wechatMeta;
  }
  record.updatedAt = new Date().toISOString();
  return record;
}

/**
 * Delete a post-link record by `docId` or `localFilePath`.
 * @param {PostLinksStore} store
 * @param {{ docId?: string | null, localFilePath?: string | null }} params
 * @returns {boolean}
 */
export function deleteRecord(store, params = {}) {
  const record =
    findRecordByDocId(store, params.docId) ??
    findRecordByLocalPath(store, params.localFilePath);
  if (!record) return false;
  delete store.records[record.docId];
  return true;
}
