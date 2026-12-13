import { createHash, randomBytes } from "node:crypto";
import {
  mkdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

/**
 * Local-only edit history for Studio documents. Entries never leave the
 * machine: they back the editor's app-level undo (once ProseMirror's own
 * history is exhausted, e.g. after switching posts or restarting) and the
 * "edit history" panel used to recover overwritten content.
 */

export const HISTORY_COALESCE_MS = 30_000;
export const HISTORY_MAX_ENTRIES = 300;
export const HISTORY_MAX_BYTES = 24 * 1024 * 1024;

const VALID_REASONS = new Set([
  "open",
  "edit",
  "before-external",
  "before-bridge",
  "before-agent",
  "before-restore",
  "before-discard",
  "before-remote",
  "before-close",
]);

function normalizeTags(tags) {
  return Array.isArray(tags)
    ? tags.map((tag) => String(tag)).filter(Boolean)
    : [];
}

/**
 * Coerce arbitrary IPC input into a well-formed history entry.
 * @param {Record<string, unknown>} raw
 * @param {number} now
 */
export function normalizeHistoryEntry(raw, now = Date.now()) {
  const input = raw && typeof raw === "object" ? raw : {};
  const reason = VALID_REASONS.has(String(input.reason))
    ? String(input.reason)
    : "edit";
  const at = new Date(now).toISOString();
  return {
    id: `${now.toString(36)}-${randomBytes(4).toString("hex")}`,
    at,
    since: at,
    reason,
    title: typeof input.title === "string" ? input.title : "",
    summary: typeof input.summary === "string" ? input.summary : "",
    body: typeof input.body === "string" ? input.body : "",
    tags: normalizeTags(input.tags),
    bibliography:
      typeof input.bibliography === "string" ? input.bibliography : "",
    citationStyle:
      typeof input.citationStyle === "string" ? input.citationStyle : "",
  };
}

/**
 * Whether two entries hold the same document content.
 */
export function sameHistoryContent(a, b) {
  if (!a || !b) return false;
  return (
    a.title === b.title &&
    (a.summary ?? "") === (b.summary ?? "") &&
    a.body === b.body &&
    a.bibliography === b.bibliography &&
    a.citationStyle === b.citationStyle &&
    normalizeTags(a.tags).join("\u0000") ===
      normalizeTags(b.tags).join("\u0000")
  );
}

function entryBaseBytes(entry) {
  return (
    (entry.body?.length ?? 0) +
    (entry.title?.length ?? 0) +
    (entry.summary?.length ?? 0) +
    256
  );
}

function historyTotalBytes(entries) {
  let total = 0;
  const seenBibs = new Set();
  for (const item of entries) {
    total += entryBaseBytes(item);
    const bib = item?.bibliography;
    if (typeof bib === "string" && bib.length > 0 && !seenBibs.has(bib)) {
      seenBibs.add(bib);
      total += bib.length;
    }
  }
  return total;
}

/**
 * Pure append with coalescing:
 * - identical content to the newest entry is dropped;
 * - an "edit" right after another "edit" started less than `coalesceMs` ago
 *   replaces it, so continuous typing yields one entry per window;
 * - any other reason is always appended (snapshots taken before a
 *   non-user replacement must survive);
 * - oldest entries are trimmed by count and total size.
 * @returns {{ entries: any[], changed: boolean }}
 */
export function appendHistoryEntry(entries, entry, options = {}) {
  const coalesceMs = options.coalesceMs ?? HISTORY_COALESCE_MS;
  const maxEntries = options.maxEntries ?? HISTORY_MAX_ENTRIES;
  const maxBytes = options.maxBytes ?? HISTORY_MAX_BYTES;
  const list = Array.isArray(entries) ? [...entries] : [];
  const last = list[list.length - 1];

  if (last && sameHistoryContent(last, entry)) {
    return { entries: list, changed: false };
  }

  const entryMs = Date.parse(entry.at);
  const lastSinceMs = last ? Date.parse(last.since ?? last.at) : NaN;
  if (
    last &&
    entry.reason === "edit" &&
    last.reason === "edit" &&
    !Number.isNaN(entryMs) &&
    !Number.isNaN(lastSinceMs) &&
    entryMs - lastSinceMs < coalesceMs
  ) {
    list[list.length - 1] = {
      ...entry,
      id: last.id,
      since: last.since ?? last.at,
    };
  } else {
    list.push(entry);
  }

  while (list.length > maxEntries) list.shift();
  while (list.length > 1 && historyTotalBytes(list) > maxBytes) {
    list.shift();
  }
  return { entries: list, changed: true };
}

/**
 * Merge two histories (used when a doc gains a file path or a post id).
 */
export function mergeHistories(a, b) {
  const seen = new Set();
  const merged = [];
  for (const entry of [...(a ?? []), ...(b ?? [])]) {
    if (!entry || typeof entry !== "object" || seen.has(entry.id)) continue;
    seen.add(entry.id);
    merged.push(entry);
  }
  merged.sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
  return merged;
}

function hashKey(value) {
  return createHash("sha256").update(String(value)).digest("hex").slice(0, 32);
}

/**
 * File-backed history store. One JSON file per (scope, docKey); writes to the
 * same file are serialized and atomic (tmp + rename).
 * @param {{ rootDir: string, now?: () => number }} options
 */
export function createEditHistoryStore(options) {
  const rootDir = options.rootDir;
  const now = options.now ?? (() => Date.now());
  const chains = new Map();

  function fileFor(scope, docKey) {
    return path.join(
      rootDir,
      hashKey(scope || "default"),
      `${hashKey(docKey)}.json`,
    );
  }

  function serialize(filePath, task) {
    const prev = chains.get(filePath) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    chains.set(filePath, next);
    void next
      .finally(() => {
        if (chains.get(filePath) === next) chains.delete(filePath);
      })
      .catch(() => {});
    return next;
  }

  function bibContentHash(bib) {
    return createHash("sha256").update(bib).digest("hex");
  }

  async function writeBibBlob(scopeDir, bib, cache) {
    const hash = bibContentHash(bib);
    if (cache.has(hash)) return hash;
    const blobPath = path.join(scopeDir, "blobs", `${hash}.bib`);
    try {
      await stat(blobPath);
      cache.set(hash, bib);
      return hash;
    } catch {
      // Blob does not exist yet.
    }
    await mkdir(path.dirname(blobPath), { recursive: true });
    const tmp = `${blobPath}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(tmp, bib, "utf8");
    await rename(tmp, blobPath);
    cache.set(hash, bib);
    return hash;
  }

  async function readBibBlob(scopeDir, hash, cache) {
    if (!/^[a-f0-9]{64}$/i.test(hash)) return "";
    if (cache.has(hash)) return cache.get(hash);
    try {
      const text = await readFile(
        path.join(scopeDir, "blobs", `${hash}.bib`),
        "utf8",
      );
      cache.set(hash, text);
      return text;
    } catch {
      return "";
    }
  }

  async function readEntries(filePath) {
    try {
      const parsed = JSON.parse(await readFile(filePath, "utf8"));
      if (!Array.isArray(parsed?.entries)) return [];
      const scopeDir = path.dirname(filePath);
      const blobCache = new Map();
      const hydrated = [];
      for (const raw of parsed.entries) {
        if (!raw || typeof raw !== "object") continue;
        const { bibHash, bibliography, ...rest } = raw;
        const resolvedBib =
          typeof bibHash === "string" && bibHash
            ? await readBibBlob(scopeDir, bibHash, blobCache)
            : typeof bibliography === "string"
              ? bibliography
              : "";
        hydrated.push({
          ...rest,
          bibliography: resolvedBib,
        });
      }
      return hydrated;
    } catch {
      return [];
    }
  }

  async function writeEntries(filePath, docKey, entries) {
    const scopeDir = path.dirname(filePath);
    await mkdir(scopeDir, { recursive: true });
    const blobCache = new Map();
    const serialized = [];
    for (const entry of entries) {
      const { bibliography, ...rest } = entry;
      const bibText = typeof bibliography === "string" ? bibliography : "";
      const bibHash = bibText
        ? await writeBibBlob(scopeDir, bibText, blobCache)
        : null;
      serialized.push({ ...rest, bibHash });
    }
    const tmp = `${filePath}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(
      tmp,
      JSON.stringify({ version: 2, docKey, entries: serialized }),
      "utf8",
    );
    await rename(tmp, filePath);
  }

  function assertKey(docKey) {
    if (typeof docKey !== "string" || !docKey.trim()) {
      throw new Error("history docKey is required");
    }
  }

  return {
    async list(scope, docKey) {
      assertKey(docKey);
      const filePath = fileFor(scope, docKey);
      return serialize(filePath, () => readEntries(filePath));
    },

    async record(scope, docKey, rawEntry) {
      assertKey(docKey);
      const filePath = fileFor(scope, docKey);
      return serialize(filePath, async () => {
        const entries = await readEntries(filePath);
        const entry = normalizeHistoryEntry(rawEntry, now());
        const result = appendHistoryEntry(entries, entry);
        if (result.changed)
          await writeEntries(filePath, docKey, result.entries);
        return result.entries;
      });
    },

    async migrate(scope, fromKey, toKey) {
      assertKey(fromKey);
      assertKey(toKey);
      if (fromKey === toKey) return this.list(scope, toKey);
      const fromPath = fileFor(scope, fromKey);
      const toPath = fileFor(scope, toKey);
      const fromEntries = await serialize(fromPath, () =>
        readEntries(fromPath),
      );
      if (fromEntries.length === 0) return this.list(scope, toKey);
      const merged = await serialize(toPath, async () => {
        const entries = mergeHistories(await readEntries(toPath), fromEntries);
        await writeEntries(toPath, toKey, entries);
        return entries;
      });
      await serialize(fromPath, () => unlink(fromPath).catch(() => {}));
      return merged;
    },
  };
}
