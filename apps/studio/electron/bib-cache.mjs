import { createHash, randomBytes } from "node:crypto";
import {
  chmod,
  mkdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CONFIG_DIR_NAME } from "@mxr612/blog-cli/brand";

/**
 * Default directory for per-post local-only candidate bibliography pools.
 * Holds full Zotero / `.bib` imports used for autocomplete and search without
 * polluting synced posts or MongoDB.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function defaultBibCacheDir(env = process.env) {
  const override = env.POST_CLI_BIB_CACHE_DIR?.trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), ".config", CONFIG_DIR_NAME, "bib-cache");
}

/**
 * @param {string} accountKey
 * @param {{ postId?: string | null, localFilePath?: string | null }} target
 * @returns {string[]}
 */
function poolLookupKeys(accountKey, target) {
  /** @type {string[]} */
  const keys = [];
  if (target.postId) keys.push(`${accountKey}::id:${target.postId}`);
  if (target.localFilePath) {
    keys.push(`${accountKey}::file:${path.resolve(target.localFilePath)}`);
  }
  return keys;
}

/**
 * @param {string} cacheDir
 * @param {string} key
 * @returns {string}
 */
function poolFileForKey(cacheDir, key) {
  const digest = createHash("sha256").update(key).digest("hex").slice(0, 32);
  return path.join(cacheDir, `${digest}.bib`);
}

/**
 * @param {string} filePath
 * @returns {Promise<string | null>}
 */
async function readTextIfPresent(filePath) {
  try {
    return await readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

/**
 * @param {{
 *   cacheDir?: string,
 *   accountKey: string,
 *   postId?: string | null,
 *   localFilePath?: string | null,
 * }} params
 * @returns {Promise<string>}
 */
export async function readPostBibPool(params) {
  const cacheDir = params.cacheDir ?? defaultBibCacheDir();
  for (const key of poolLookupKeys(params.accountKey, params)) {
    const raw = await readTextIfPresent(poolFileForKey(cacheDir, key));
    if (raw !== null) {
      return raw.replace(/\r\n?/g, "\n");
    }
  }
  return "";
}

/**
 * @param {{
 *   cacheDir?: string,
 *   accountKey: string,
 *   postId?: string | null,
 *   localFilePath?: string | null,
 *   bibtex: string,
 * }} params
 * @returns {Promise<void>}
 */
export async function writePostBibPool(params) {
  const normalized = String(params.bibtex ?? "").replace(/\r\n?/g, "\n");
  if (!normalized.trim()) {
    await clearPostBibPool(params);
    return;
  }

  const cacheDir = params.cacheDir ?? defaultBibCacheDir();
  const keys = poolLookupKeys(params.accountKey, params);
  const primaryKey = keys[0];
  if (!primaryKey) return;

  await mkdir(cacheDir, { recursive: true, mode: 0o700 });
  await chmod(cacheDir, 0o700).catch(() => {});

  const targetPath = poolFileForKey(cacheDir, primaryKey);
  const tmpPath = `${targetPath}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmpPath, normalized, { encoding: "utf8", mode: 0o600 });
  await chmod(tmpPath, 0o600).catch(() => {});
  await rename(tmpPath, targetPath);

  if (params.postId && params.localFilePath) {
    const legacyFileKey = `${params.accountKey}::file:${path.resolve(params.localFilePath)}`;
    await unlink(poolFileForKey(cacheDir, legacyFileKey)).catch(() => {});
  }
}

/**
 * @param {{
 *   cacheDir?: string,
 *   accountKey: string,
 *   postId?: string | null,
 *   localFilePath?: string | null,
 * }} params
 * @returns {Promise<{ ok: true }>}
 */
export async function clearPostBibPool(params) {
  const cacheDir = params.cacheDir ?? defaultBibCacheDir();
  for (const key of poolLookupKeys(params.accountKey, params)) {
    await unlink(poolFileForKey(cacheDir, key)).catch(() => {});
  }
  return { ok: true };
}

/**
 * @param {{
 *   cacheDir?: string,
 *   accountKey: string,
 *   fromLocalFilePath?: string | null,
 *   toPostId?: string | null,
 * }} params
 * @returns {Promise<boolean>}
 */
export async function migratePostBibPool(params) {
  if (!params.fromLocalFilePath || !params.toPostId) return false;
  const cacheDir = params.cacheDir ?? defaultBibCacheDir();
  const fromPath = poolFileForKey(
    cacheDir,
    `${params.accountKey}::file:${path.resolve(params.fromLocalFilePath)}`,
  );
  const toPath = poolFileForKey(
    cacheDir,
    `${params.accountKey}::id:${params.toPostId}`,
  );
  if (fromPath === toPath) return false;

  const existingTarget = await readTextIfPresent(toPath);
  if (existingTarget !== null) return false;

  const source = await readTextIfPresent(fromPath);
  if (source === null) return false;

  await mkdir(cacheDir, { recursive: true, mode: 0o700 });
  const tmpPath = `${toPath}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmpPath, source, { encoding: "utf8", mode: 0o600 });
  await chmod(tmpPath, 0o600).catch(() => {});
  await rename(tmpPath, toPath);
  await unlink(fromPath).catch(() => {});
  return true;
}
