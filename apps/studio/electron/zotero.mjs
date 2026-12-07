import { chmod, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CONFIG_DIR_NAME } from "@mxr612/blog-cli/brand";
import { dedupeBibtexEntries, splitBibtexEntries } from "@mxr612/blog-cli/bibtex";

export { dedupeBibtexEntries, splitBibtexEntries };

export const DEFAULT_ZOTERO_PORT = 23119;
export const ZOTERO_FALLBACK_PORTS = [23119, 24119];
export const ALL_COLLECTION_KEY = "__all__";

/**
 * @typedef {Object} ZoteroCollectionItem
 * @property {string} id
 * @property {"user" | "group"} libraryType
 * @property {string} libraryId
 * @property {string} libraryName
 * @property {string} collectionKey
 * @property {string} name
 * @property {string} path
 * @property {number} [bbtLibraryId]
 * @property {number} [itemCount]
 * @property {number} [subcollectionCount]
 */

/**
 * @typedef {Object} ZoteroCollectionBinding
 * @property {number} port
 * @property {"user" | "group"} libraryType
 * @property {string} libraryId
 * @property {string} libraryName
 * @property {string} collectionKey
 * @property {string} collectionPath
 * @property {number} [bbtLibraryId]
 * @property {string} [lastSyncedAt]
 */

/**
 * Validate and normalize a local Zotero port number (loopback only).
 * @param {unknown} port
 * @returns {number}
 */
export function normalizeZoteroPort(port) {
  if (port === undefined || port === null || port === "") {
    return DEFAULT_ZOTERO_PORT;
  }
  const num = Number(port);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    throw new Error(`无效的 Zotero 端口: ${String(port)}`);
  }
  return num;
}

/**
 * @param {number} port
 * @returns {string}
 */
export function zoteroBaseUrl(port) {
  return `http://127.0.0.1:${normalizeZoteroPort(port)}`;
}

/**
 * @param {typeof globalThis.fetch} fetchImpl
 * @param {string} url
 * @param {RequestInit & { timeoutMs?: number }} [init]
 * @returns {Promise<Response>}
 */
async function fetchWithTimeout(fetchImpl, url, init = {}) {
  const { timeoutMs = 3000, ...rest } = init;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...rest, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {typeof globalThis.fetch} fetchImpl
 * @param {string} baseUrl
 * @param {string} method
 * @param {unknown[]} [params]
 * @returns {Promise<{ ok: boolean, result?: unknown }>}
 */
async function callBbtJsonRpc(fetchImpl, baseUrl, method, params = []) {
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      `${baseUrl}/better-bibtex/json-rpc`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method,
          params,
          id: 1,
        }),
        timeoutMs: 1800,
      },
    );
    if (!res.ok) return { ok: false };
    const payload = /** @type {{ result?: unknown, error?: unknown }} */ (
      await res.json()
    );
    if (payload && !payload.error && "result" in payload) {
      return { ok: true, result: payload.result };
    }
    return { ok: false };
  } catch {
    return { ok: false };
  }
}

/**
 * @param {typeof globalThis.fetch} fetchImpl
 * @param {string} url
 * @returns {Promise<{ ok: boolean, status: number, items: Array<Record<string, unknown>>, total: number | null }>}
 */
async function fetchZoteroApiJsonPage(fetchImpl, url) {
  try {
    const res = await fetchWithTimeout(fetchImpl, url, {
      method: "GET",
      headers: { Accept: "application/json" },
      timeoutMs: 3000,
    });
    if (!res.ok) {
      return { ok: false, status: res.status, items: [], total: null };
    }
    const items = await res.json();
    if (!Array.isArray(items)) {
      return { ok: false, status: res.status, items: [], total: null };
    }
    const rawTotal = res.headers?.get?.("Total-Results");
    const parsedTotal = rawTotal !== null && rawTotal !== undefined ? Number(rawTotal) : NaN;
    return {
      ok: true,
      status: res.status,
      items,
      total: Number.isFinite(parsedTotal) ? parsedTotal : null,
    };
  } catch {
    return { ok: false, status: 0, items: [], total: null };
  }
}

/**
 * @param {typeof globalThis.fetch} fetchImpl
 * @param {string} urlBase
 * @returns {Promise<{ ok: boolean, items: Array<Record<string, unknown>> }>}
 */
async function fetchAllZoteroApiPages(fetchImpl, urlBase) {
  const limit = 100;
  let start = 0;
  /** @type {Array<Record<string, unknown>>} */
  const all = [];
  for (let page = 0; page < 50; page += 1) {
    const sep = urlBase.includes("?") ? "&" : "?";
    const res = await fetchZoteroApiJsonPage(
      fetchImpl,
      `${urlBase}${sep}limit=${limit}&start=${start}`,
    );
    if (!res.ok) {
      return page === 0 ? { ok: false, items: [] } : { ok: true, items: all };
    }
    all.push(...res.items);
    if (res.items.length < limit) break;
    if (res.total !== null && all.length >= res.total) break;
    start += res.items.length;
  }
  return { ok: true, items: all };
}

/**
 * @param {string} raw
 * @returns {number[]}
 */
function parsePrefsJsPorts(raw) {
  /** @type {number[]} */
  const ports = [];
  const re =
    /user_pref\(\s*["']extensions\.zotero\.httpServer\.port["']\s*,\s*(\d+)\s*\)/g;
  let match;
  while ((match = re.exec(raw)) !== null) {
    const port = Number(match[1]);
    if (Number.isInteger(port) && port >= 1 && port <= 65535) {
      ports.push(port);
    }
  }
  return ports;
}

/**
 * Read custom `extensions.zotero.httpServer.port` preferences from local Zotero profiles.
 * @param {{
 *   platform?: string,
 *   homedir?: string,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 * }} [options]
 * @returns {Promise<number[]>}
 */
export async function readZoteroConfiguredPorts(options = {}) {
  const platform = options.platform ?? process.platform;
  const homedir = options.homedir ?? os.homedir();
  const env = options.env ?? process.env;

  const baseDir =
    platform === "darwin"
      ? path.join(homedir, "Library", "Application Support", "Zotero")
      : platform === "win32"
        ? path.join(
            env.APPDATA?.trim() || path.join(homedir, "AppData", "Roaming"),
            "Zotero",
            "Zotero",
          )
        : path.join(homedir, ".zotero", "zotero");

  const profileDirs = new Set();

  try {
    const ini = await readFile(path.join(baseDir, "profiles.ini"), "utf8");
    const sections = ini.split(/\r?\n(?=\[)/);
    for (const section of sections) {
      const pathMatch = /^Path=(.+)$/m.exec(section);
      if (!pathMatch?.[1]) continue;
      const relMatch = /^IsRelative=(\d+)/m.exec(section);
      const isRelative = !relMatch || relMatch[1] !== "0";
      const rawPath = pathMatch[1].trim();
      if (!rawPath) continue;
      profileDirs.add(isRelative ? path.resolve(baseDir, rawPath) : path.resolve(rawPath));
    }
  } catch {
    // profiles.ini may not exist
  }

  try {
    const subEntries = await readdir(path.join(baseDir, "Profiles"), {
      withFileTypes: true,
    });
    for (const entry of subEntries) {
      if (entry.isDirectory()) {
        profileDirs.add(path.join(baseDir, "Profiles", entry.name));
      }
    }
  } catch {
    // Profiles directory may not exist
  }

  /** @type {number[]} */
  const found = [];
  const seen = new Set();
  for (const dir of profileDirs) {
    try {
      const prefs = await readFile(path.join(dir, "prefs.js"), "utf8");
      for (const port of parsePrefsJsPorts(prefs)) {
        if (!seen.has(port)) {
          seen.add(port);
          found.push(port);
        }
      }
    } catch {
      // prefs.js may not exist
    }
  }
  return found;
}

/**
 * Check quickly whether a local loopback port responds as Zotero / Better BibTeX.
 * @param {typeof globalThis.fetch} fetchImpl
 * @param {number} port
 * @returns {Promise<boolean>}
 */
async function probeZoteroPort(fetchImpl, port) {
  const baseUrl = zoteroBaseUrl(port);
  const [bbtOk, apiOk] = await Promise.all([
    fetchWithTimeout(fetchImpl, `${baseUrl}/better-bibtex/json-rpc`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "api.ready",
        params: [],
        id: 1,
      }),
      timeoutMs: 1200,
    })
      .then((res) => res.ok)
      .catch(() => false),
    fetchWithTimeout(fetchImpl, `${baseUrl}/api/users/0/collections?limit=1`, {
      method: "GET",
      headers: { Accept: "application/json" },
      timeoutMs: 1200,
    })
      .then((res) => res.ok)
      .catch(() => false),
  ]);
  return bbtOk || apiOk;
}

/**
 * Discover a live Zotero port from preferred port, Zotero profile `prefs.js`, and known defaults.
 * @param {{
 *   preferredPort?: unknown,
 *   excludePorts?: number[],
 *   fetchImpl?: typeof globalThis.fetch,
 *   platform?: string,
 *   homedir?: string,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 * }} [options]
 * @returns {Promise<number | null>}
 */
export async function discoverZoteroPort(options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const exclude = new Set(options.excludePorts ?? []);

  /** @type {number | null} */
  let preferred = null;
  if (
    options.preferredPort !== undefined &&
    options.preferredPort !== null &&
    options.preferredPort !== ""
  ) {
    try {
      preferred = normalizeZoteroPort(options.preferredPort);
    } catch {
      preferred = null;
    }
  }

  if (preferred !== null && !exclude.has(preferred)) {
    if (await probeZoteroPort(fetchImpl, preferred)) {
      return preferred;
    }
    exclude.add(preferred);
  }

  const configured = await readZoteroConfiguredPorts(options);
  const candidates = [];
  const seen = new Set(exclude);
  for (const p of [...configured, ...ZOTERO_FALLBACK_PORTS]) {
    if (!seen.has(p)) {
      seen.add(p);
      candidates.push(p);
    }
  }

  if (candidates.length === 0) return null;
  const results = await Promise.all(
    candidates.map(async (p) => ({
      port: p,
      ok: await probeZoteroPort(fetchImpl, p),
    })),
  );
  return results.find((r) => r.ok)?.port ?? null;
}

/**
 * @param {"user" | "group"} libraryType
 * @param {string} libraryId
 * @param {string} libraryName
 * @param {Array<{ key: string, name: string, parentKey: string | null, itemCount?: number, subcollectionCount?: number }>} rawCollections
 * @param {number} [bbtLibraryId]
 * @returns {ZoteroCollectionItem[]}
 */
function buildLibraryCollections(
  libraryType,
  libraryId,
  libraryName,
  rawCollections,
  bbtLibraryId,
) {
  const byKey = new Map();
  for (const col of rawCollections) {
    if (!col.key) continue;
    byKey.set(col.key, col);
  }

  /** @type {Map<string, string>} */
  const pathCache = new Map();
  const resolvePath = (/** @type {string} */ key) => {
    if (pathCache.has(key)) return pathCache.get(key) ?? "";
    const parts = [];
    const seen = new Set();
    let currKey = /** @type {string | null} */ (key);
    while (currKey && !seen.has(currKey)) {
      seen.add(currKey);
      const col = byKey.get(currKey);
      if (!col) break;
      parts.unshift(col.name || col.key);
      currKey = col.parentKey || null;
    }
    const fullPath = `${libraryName} / ${parts.join(" / ")}`;
    pathCache.set(key, fullPath);
    return fullPath;
  };

  /** @type {ZoteroCollectionItem[]} */
  const items = [
    {
      id: `${libraryType}:${libraryId}:${ALL_COLLECTION_KEY}`,
      libraryType,
      libraryId,
      libraryName,
      collectionKey: ALL_COLLECTION_KEY,
      name: `${libraryName}（全部文献）`,
      path: `${libraryName}（全部文献）`,
      ...(bbtLibraryId !== undefined ? { bbtLibraryId } : {}),
    },
  ];

  const children = [...byKey.values()]
    .map((col) => ({
      id: `${libraryType}:${libraryId}:${col.key}`,
      libraryType,
      libraryId,
      libraryName,
      collectionKey: col.key,
      name: col.name || col.key,
      path: resolvePath(col.key),
      ...(bbtLibraryId !== undefined ? { bbtLibraryId } : {}),
      ...(typeof col.itemCount === "number" ? { itemCount: col.itemCount } : {}),
      ...(typeof col.subcollectionCount === "number"
        ? { subcollectionCount: col.subcollectionCount }
        : {}),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));

  items.push(...children);
  return items;
}

/**
 * Flatten nested or flat BBT `user.groups(true)` collection entries.
 * @param {unknown[]} rawList
 * @param {string | null} parentKey
 * @param {Array<{ key: string, name: string, parentKey: string | null }>} out
 */
function collectBbtCollections(rawList, parentKey, out) {
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const rec = /** @type {Record<string, unknown>} */ (item);
    const key =
      typeof rec.key === "string"
        ? rec.key
        : typeof rec.id === "string"
          ? rec.id
          : "";
    if (!key) continue;
    const name = typeof rec.name === "string" ? rec.name : key;
    const explicitParent =
      typeof rec.parentKey === "string" && rec.parentKey
        ? rec.parentKey
        : typeof rec.parent === "string" && rec.parent
          ? rec.parent
          : parentKey;
    out.push({ key, name, parentKey: explicitParent });
    if (Array.isArray(rec.collections)) {
      collectBbtCollections(rec.collections, key, out);
    }
  }
}

/**
 * List collections from local Zotero (supports Zotero 7 Local API and Better BibTeX).
 * Automatically discovers an active port when the initial port is offline (unless `autoDiscover: false`).
 * Never throws when Zotero is offline; returns `{ ok: false, reason: "offline", ... }`.
 *
 * @param {{
 *   port?: unknown,
 *   autoDiscover?: boolean,
 *   fetchImpl?: typeof globalThis.fetch,
 *   platform?: string,
 *   homedir?: string,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 * }} [options]
 * @returns {Promise<{
 *   ok: boolean,
 *   port?: number,
 *   reason?: "offline" | "error",
 *   hasBbt: boolean,
 *   hasLocalApi: boolean,
 *   collections: ZoteroCollectionItem[],
 * }>}
 */
async function listZoteroCollectionsAtPort(port, fetchImpl) {
  const baseUrl = zoteroBaseUrl(port);

  const [bbtReady, userColsPage] = await Promise.all([
    callBbtJsonRpc(fetchImpl, baseUrl, "api.ready", []),
    fetchAllZoteroApiPages(fetchImpl, `${baseUrl}/api/users/0/collections`),
  ]);

  const hasBbt = bbtReady.ok;
  const hasLocalApi = userColsPage.ok;

  if (!hasBbt && !hasLocalApi) {
    return {
      ok: false,
      reason: "offline",
      hasBbt: false,
      hasLocalApi: false,
      collections: [],
    };
  }

  // Optional: get BBT library IDs if available so pull export knows exact libraryID.
  /** @type {Map<string, number>} */
  const bbtLibraryIds = new Map();
  /** @type {unknown[] | null} */
  let bbtGroupsPayload = null;
  if (hasBbt) {
    const groupsRpc = await callBbtJsonRpc(fetchImpl, baseUrl, "user.groups", [
      true,
    ]);
    if (groupsRpc.ok && Array.isArray(groupsRpc.result)) {
      bbtGroupsPayload = groupsRpc.result;
      for (const g of bbtGroupsPayload) {
        if (!g || typeof g !== "object") continue;
        const rec = /** @type {Record<string, unknown>} */ (g);
        if (typeof rec.id === "number" && typeof rec.name === "string") {
          bbtLibraryIds.set(rec.name, rec.id);
        }
      }
    }
  }

  /** @type {ZoteroCollectionItem[]} */
  const collections = [];

  if (hasLocalApi) {
    const parseApiCollection = (/** @type {Record<string, unknown>} */ item) => {
      const data =
        item.data && typeof item.data === "object"
          ? /** @type {Record<string, unknown>} */ (item.data)
          : item;
      const meta =
        item.meta && typeof item.meta === "object"
          ? /** @type {Record<string, unknown>} */ (item.meta)
          : null;
      const key =
        typeof data.key === "string"
          ? data.key
          : typeof item.key === "string"
            ? item.key
            : "";
      const name = typeof data.name === "string" ? data.name : key;
      const parentKey =
        typeof data.parentCollection === "string" && data.parentCollection
          ? data.parentCollection
          : null;
      const itemCount =
        meta && typeof meta.numItems === "number" ? meta.numItems : undefined;
      const subcollectionCount =
        meta && typeof meta.numCollections === "number"
          ? meta.numCollections
          : undefined;
      return { key, name, parentKey, itemCount, subcollectionCount };
    };

    const rawUserCols = userColsPage.items.map(parseApiCollection);

    collections.push(
      ...buildLibraryCollections(
        "user",
        "0",
        "My Library",
        rawUserCols,
        bbtLibraryIds.get("My Library") ?? 1,
      ),
    );

    const groupsPage = await fetchAllZoteroApiPages(
      fetchImpl,
      `${baseUrl}/api/users/0/groups`,
    );
    if (groupsPage.ok) {
      for (const group of groupsPage.items) {
        const groupId =
          typeof group.id === "number" || typeof group.id === "string"
            ? String(group.id)
            : "";
        if (!groupId) continue;
        const data =
          group.data && typeof group.data === "object"
            ? /** @type {Record<string, unknown>} */ (group.data)
            : group;
        const groupName =
          typeof data.name === "string" && data.name.trim()
            ? data.name.trim()
            : `Group ${groupId}`;
        const groupColsPage = await fetchAllZoteroApiPages(
          fetchImpl,
          `${baseUrl}/api/groups/${encodeURIComponent(groupId)}/collections`,
        );
        const rawGroupCols = groupColsPage.ok
          ? groupColsPage.items.map(parseApiCollection)
          : [];
        collections.push(
          ...buildLibraryCollections(
            "group",
            groupId,
            groupName,
            rawGroupCols,
            bbtLibraryIds.get(groupName),
          ),
        );
      }
    }
    return { ok: true, port, hasBbt, hasLocalApi, collections };
  }

  // Fallback when Zotero 7 Local API is disabled/older Zotero 6, using BBT JSON-RPC `user.groups`
  if (bbtGroupsPayload) {
    for (let idx = 0; idx < bbtGroupsPayload.length; idx += 1) {
      const g = bbtGroupsPayload[idx];
      if (!g || typeof g !== "object") continue;
      const rec = /** @type {Record<string, unknown>} */ (g);
      const bbtLibId = typeof rec.id === "number" ? rec.id : idx + 1;
      const name =
        typeof rec.name === "string" && rec.name.trim()
          ? rec.name.trim()
          : `Library ${bbtLibId}`;
      const isMainUser = idx === 0 || name === "My Library" || bbtLibId === 1;
      /** @type {Array<{ key: string, name: string, parentKey: string | null }>} */
      const flat = [];
      if (Array.isArray(rec.collections)) {
        collectBbtCollections(rec.collections, null, flat);
      }
      collections.push(
        ...buildLibraryCollections(
          isMainUser ? "user" : "group",
          isMainUser ? "0" : String(bbtLibId),
          name,
          flat,
          bbtLibId,
        ),
      );
    }
    return { ok: true, port, hasBbt, hasLocalApi, collections };
  }

  return {
    ok: false,
    reason: "error",
    hasBbt,
    hasLocalApi,
    collections: [],
  };
}

export async function listZoteroCollections(options = {}) {
  const initialPort = normalizeZoteroPort(options.port);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const first = await listZoteroCollectionsAtPort(initialPort, fetchImpl);
  if (first.ok || first.reason !== "offline" || options.autoDiscover === false) {
    return first;
  }

  const discovered = await discoverZoteroPort({
    excludePorts: [initialPort],
    fetchImpl,
    platform: options.platform,
    homedir: options.homedir,
    env: options.env,
  });
  if (!discovered) {
    return first;
  }
  return listZoteroCollectionsAtPort(discovered, fetchImpl);
}

/**
 * @param {typeof globalThis.fetch} fetchImpl
 * @param {string} url
 * @returns {Promise<{ ok: boolean, status: number, text: string }>}
 */
async function fetchTextUrl(fetchImpl, url) {
  try {
    const res = await fetchWithTimeout(fetchImpl, url, {
      method: "GET",
      timeoutMs: 8000,
    });
    const text = await res.text();
    if (!res.ok) {
      return { ok: false, status: res.status, text };
    }
    const trimmed = text.trimStart().toLowerCase();
    if (trimmed.startsWith("<!doctype") || trimmed.startsWith("<html")) {
      return { ok: false, status: res.status, text: "" };
    }
    return { ok: true, status: res.status, text };
  } catch {
    return { ok: false, status: 0, text: "" };
  }
}

/**
 * @param {typeof globalThis.fetch} fetchImpl
 * @param {string} endpoint
 * @returns {Promise<{ ok: boolean, notFound: boolean, reachable: boolean, chunks: string[] }>}
 */
async function fetchPaginatedBibtexEndpoint(fetchImpl, endpoint) {
  const limit = 100;
  let start = 0;
  /** @type {string[]} */
  const chunks = [];
  let apiSucceeded = false;
  let sawReachableServer = false;
  let sawNotFound = false;

  for (let page = 0; page < 50; page += 1) {
    try {
      const res = await fetchWithTimeout(
        fetchImpl,
        `${endpoint}?format=bibtex&limit=${limit}&start=${start}`,
        { method: "GET", timeoutMs: 8000 },
      );
      sawReachableServer = true;
      if (res.status === 404) {
        sawNotFound = true;
        break;
      }
      if (!res.ok) break;
      apiSucceeded = true;
      const text = (await res.text()).replace(/\r\n?/g, "\n").trim();
      if (text) chunks.push(text);
      const rawTotal = res.headers?.get?.("Total-Results");
      const total =
        rawTotal !== null && rawTotal !== undefined ? Number(rawTotal) : NaN;
      const entryCount = (text.match(/^@/gm) ?? []).length;
      if (!Number.isFinite(total)) {
        if (entryCount < limit) break;
        start += limit;
      } else {
        start += limit;
        if (start >= total) break;
      }
    } catch {
      break;
    }
  }

  return {
    ok: apiSucceeded,
    notFound: sawNotFound,
    reachable: sawReachableServer,
    chunks,
  };
}

/**
 * Collect target collection plus all descendant subcollection keys (BFS with cycle guard).
 * @param {string} rootKey
 * @param {Array<Record<string, unknown>>} apiCollections
 * @returns {Array<{ key: string, numItems?: number }>}
 */
function collectDescendantCollectionTargets(rootKey, apiCollections) {
  /** @type {Map<string, Array<{ key: string, numItems?: number }>>} */
  const childrenByParent = new Map();
  /** @type {Map<string, number | undefined>} */
  const numItemsByKey = new Map();

  for (const item of apiCollections) {
    const data =
      item.data && typeof item.data === "object"
        ? /** @type {Record<string, unknown>} */ (item.data)
        : item;
    const meta =
      item.meta && typeof item.meta === "object"
        ? /** @type {Record<string, unknown>} */ (item.meta)
        : null;
    const key =
      typeof data.key === "string"
        ? data.key
        : typeof item.key === "string"
          ? item.key
          : "";
    if (!key) continue;
    const parentKey =
      typeof data.parentCollection === "string" && data.parentCollection
        ? data.parentCollection
        : "";
    const numItems =
      meta && typeof meta.numItems === "number" ? meta.numItems : undefined;
    numItemsByKey.set(key, numItems);
    if (parentKey) {
      const list = childrenByParent.get(parentKey) ?? [];
      list.push({ key, numItems });
      childrenByParent.set(parentKey, list);
    }
  }

  /** @type {Array<{ key: string, numItems?: number }>} */
  const out = [{ key: rootKey, numItems: numItemsByKey.get(rootKey) }];
  const seen = new Set([rootKey]);
  const queue = [rootKey];

  while (queue.length > 0) {
    const curr = queue.shift();
    if (!curr) continue;
    const children = childrenByParent.get(curr) ?? [];
    for (const child of children) {
      if (seen.has(child.key)) continue;
      seen.add(child.key);
      out.push(child);
      queue.push(child.key);
    }
  }

  return out;
}

/**
 * @param {number} port
 * @param {Pick<ZoteroCollectionBinding, "libraryType" | "libraryId" | "collectionKey" | "bbtLibraryId">} binding
 * @param {typeof globalThis.fetch} fetchImpl
 * @returns {Promise<{
 *   ok: boolean,
 *   port?: number,
 *   reason?: "offline" | "not_found" | "error",
 *   bibtex?: string,
 *   source?: "bbt" | "zotero-api",
 * }>}
 */
async function exportZoteroCollectionBibAtPort(port, binding, fetchImpl) {
  const baseUrl = zoteroBaseUrl(port);
  const isWholeLibrary = binding.collectionKey === ALL_COLLECTION_KEY;
  const bbtLibId =
    binding.bbtLibraryId ??
    (binding.libraryType === "user" ? 1 : Number(binding.libraryId) || 1);

  /** @type {string[]} */
  const bbtUrls = [];
  if (isWholeLibrary) {
    bbtUrls.push(
      `${baseUrl}/better-bibtex/export/library?/${encodeURIComponent(String(bbtLibId))}/library.bibtex`,
      `${baseUrl}/better-bibtex/library?/${encodeURIComponent(String(bbtLibId))}/library.bibtex`,
    );
  } else {
    const encodedKey = encodeURIComponent(binding.collectionKey);
    bbtUrls.push(
      `${baseUrl}/better-bibtex/export/collection?/${encodeURIComponent(String(bbtLibId))}/${encodedKey}.bibtex`,
    );
    if (binding.libraryType === "user") {
      bbtUrls.push(
        `${baseUrl}/better-bibtex/collection?/0/${encodedKey}.bibtex`,
      );
    }
  }

  let sawReachableServer = false;
  let sawNotFound = false;
  let emptyBbtMatch = false;

  for (const url of bbtUrls) {
    const res = await fetchTextUrl(fetchImpl, url);
    if (res.status > 0) sawReachableServer = true;
    if (res.status === 404) sawNotFound = true;
    if (res.ok) {
      const normalized = res.text.replace(/\r\n?/g, "\n");
      if (normalized.trim() || isWholeLibrary) {
        return {
          ok: true,
          port,
          bibtex: normalized,
          source: "bbt",
        };
      }
      // Parent collections with items only in subcollections can return empty from BBT pull export;
      // continue to Zotero API recursive subcollection check before deciding it's empty.
      emptyBbtMatch = true;
      break;
    }
  }

  // Fallback / recursive subcollection export: Zotero 7 native local HTTP API
  const prefix =
    binding.libraryType === "group"
      ? `${baseUrl}/api/groups/${encodeURIComponent(binding.libraryId)}`
      : `${baseUrl}/api/users/0`;

  if (isWholeLibrary) {
    const pageRes = await fetchPaginatedBibtexEndpoint(
      fetchImpl,
      `${prefix}/items/top`,
    );
    if (pageRes.reachable) sawReachableServer = true;
    if (pageRes.notFound) sawNotFound = true;
    if (pageRes.ok) {
      return {
        ok: true,
        port,
        bibtex: dedupeBibtexEntries(pageRes.chunks),
        source: "zotero-api",
      };
    }
  } else {
    const colsRes = await fetchAllZoteroApiPages(
      fetchImpl,
      `${prefix}/collections`,
    );
    const targets = colsRes.ok
      ? collectDescendantCollectionTargets(binding.collectionKey, colsRes.items)
      : [{ key: binding.collectionKey, numItems: undefined }];

    // Always export the root collection (to check 404/direct items), plus non-empty descendant subcollections.
    const toFetch = targets.filter(
      (t, idx) =>
        idx === 0 || t.numItems === undefined || t.numItems > 0,
    );

    /** @type {string[]} */
    const allChunks = [];
    let anySucceeded = false;
    const concurrency = 4;
    for (let i = 0; i < toFetch.length; i += concurrency) {
      const batch = toFetch.slice(i, i + concurrency);
      const batchResults = await Promise.all(
        batch.map((t) =>
          fetchPaginatedBibtexEndpoint(
            fetchImpl,
            `${prefix}/collections/${encodeURIComponent(t.key)}/items/top`,
          ),
        ),
      );
      for (let j = 0; j < batchResults.length; j += 1) {
        const res = batchResults[j];
        if (!res) continue;
        if (res.reachable) sawReachableServer = true;
        if (res.notFound && i === 0 && j === 0) sawNotFound = true;
        if (res.ok) {
          anySucceeded = true;
          allChunks.push(...res.chunks);
        }
      }
    }

    if (anySucceeded) {
      return {
        ok: true,
        port,
        bibtex: dedupeBibtexEntries(allChunks),
        source: "zotero-api",
      };
    }
  }

  if (emptyBbtMatch) {
    return {
      ok: true,
      port,
      bibtex: "",
      source: "bbt",
    };
  }

  if (!sawReachableServer) {
    return { ok: false, reason: "offline" };
  }
  return { ok: false, reason: sawNotFound ? "not_found" : "error" };
}

/**
 * Export BibTeX from a bound local Zotero collection / library (including nested subcollections).
 * Automatically discovers an active port if the configured port is offline (unless `autoDiscover: false`).
 *
 * @param {{
 *   port?: unknown,
 *   autoDiscover?: boolean,
 *   binding: Pick<ZoteroCollectionBinding, "libraryType" | "libraryId" | "collectionKey" | "bbtLibraryId">,
 *   fetchImpl?: typeof globalThis.fetch,
 *   platform?: string,
 *   homedir?: string,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 * }} options
 * @returns {Promise<{
 *   ok: boolean,
 *   port?: number,
 *   reason?: "offline" | "not_found" | "error",
 *   bibtex?: string,
 *   source?: "bbt" | "zotero-api",
 * }>}
 */
export async function exportZoteroCollectionBib(options) {
  const initialPort = normalizeZoteroPort(options.port);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const first = await exportZoteroCollectionBibAtPort(
    initialPort,
    options.binding,
    fetchImpl,
  );
  if (first.ok || first.reason !== "offline" || options.autoDiscover === false) {
    return first;
  }

  const discovered = await discoverZoteroPort({
    excludePorts: [initialPort],
    fetchImpl,
    platform: options.platform,
    homedir: options.homedir,
    env: options.env,
  });
  if (!discovered) {
    return first;
  }
  return exportZoteroCollectionBibAtPort(discovered, options.binding, fetchImpl);
}

/**
 * Default path to persisted per-post Zotero folder bindings.
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function defaultZoteroBindingsPath(env = process.env) {
  const override = env.POST_CLI_ZOTERO_BINDINGS?.trim();
  if (override) return path.resolve(override);
  return path.join(
    os.homedir(),
    ".config",
    CONFIG_DIR_NAME,
    "zotero-bindings.json",
  );
}

/**
 * @param {string} bindingsPath
 * @returns {Promise<Record<string, ZoteroCollectionBinding>>}
 */
export async function readZoteroBindings(
  bindingsPath = defaultZoteroBindingsPath(),
) {
  try {
    const raw = await readFile(bindingsPath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return /** @type {Record<string, ZoteroCollectionBinding>} */ (parsed);
  } catch {
    return {};
  }
}

/**
 * @param {string} bindingsPath
 * @param {Record<string, ZoteroCollectionBinding>} bindings
 */
export async function writeZoteroBindings(bindingsPath, bindings) {
  const dir = path.dirname(bindingsPath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => {});
  await writeFile(bindingsPath, `${JSON.stringify(bindings, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await chmod(bindingsPath, 0o600);
}

/**
 * @param {string} accountKey
 * @param {{ postId?: string | null, localFilePath?: string | null }} target
 * @returns {string[]}
 */
function bindingLookupKeys(accountKey, target) {
  /** @type {string[]} */
  const keys = [];
  if (target.postId) keys.push(`${accountKey}::id:${target.postId}`);
  if (target.localFilePath) {
    keys.push(`${accountKey}::file:${path.resolve(target.localFilePath)}`);
  }
  return keys;
}

/**
 * @param {{
 *   bindingsPath?: string,
 *   accountKey: string,
 *   postId?: string | null,
 *   localFilePath?: string | null,
 * }} params
 * @returns {Promise<ZoteroCollectionBinding | null>}
 */
export async function getPostZoteroBinding(params) {
  const store = await readZoteroBindings(params.bindingsPath);
  for (const key of bindingLookupKeys(params.accountKey, params)) {
    if (store[key]) return store[key];
  }
  return null;
}

/**
 * @param {{
 *   bindingsPath?: string,
 *   accountKey: string,
 *   postId?: string | null,
 *   localFilePath?: string | null,
 *   binding: ZoteroCollectionBinding,
 * }} params
 * @returns {Promise<ZoteroCollectionBinding>}
 */
export async function setPostZoteroBinding(params) {
  const bindingsPath = params.bindingsPath ?? defaultZoteroBindingsPath();
  const store = await readZoteroBindings(bindingsPath);
  const primaryKey = bindingLookupKeys(params.accountKey, params)[0];
  if (!primaryKey) {
    throw new Error("无法为未保存的文章绑定 Zotero 文件夹");
  }
  store[primaryKey] = params.binding;
  if (params.postId && params.localFilePath) {
    delete store[`${params.accountKey}::file:${path.resolve(params.localFilePath)}`];
  }
  await writeZoteroBindings(bindingsPath, store);
  return params.binding;
}

/**
 * @param {{
 *   bindingsPath?: string,
 *   accountKey: string,
 *   postId?: string | null,
 *   localFilePath?: string | null,
 * }} params
 */
export async function clearPostZoteroBinding(params) {
  const bindingsPath = params.bindingsPath ?? defaultZoteroBindingsPath();
  const store = await readZoteroBindings(bindingsPath);
  let changed = false;
  for (const key of bindingLookupKeys(params.accountKey, params)) {
    if (key in store) {
      delete store[key];
      changed = true;
    }
  }
  if (changed) {
    await writeZoteroBindings(bindingsPath, store);
  }
  return { ok: true };
}

/**
 * @param {{
 *   bindingsPath?: string,
 *   accountKey: string,
 *   fromLocalFilePath?: string | null,
 *   toPostId?: string | null,
 * }} params
 */
export async function migratePostZoteroBinding(params) {
  if (!params.fromLocalFilePath || !params.toPostId) return null;
  const bindingsPath = params.bindingsPath ?? defaultZoteroBindingsPath();
  const store = await readZoteroBindings(bindingsPath);
  const fromKey = `${params.accountKey}::file:${path.resolve(params.fromLocalFilePath)}`;
  const toKey = `${params.accountKey}::id:${params.toPostId}`;
  if (store[toKey]) return store[toKey];
  if (!store[fromKey]) return null;
  store[toKey] = store[fromKey];
  delete store[fromKey];
  await writeZoteroBindings(bindingsPath, store);
  return store[toKey];
}
