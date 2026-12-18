import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  extractMarkdownOutline,
  resolveAnchorInMarkdown,
} from "./document-utils.mjs";

const SCHEMA_VERSION = 5;
const MAX_MEMORY_CHARS = 3000;
const VALID_SLOTS = new Set([
  "toneAndStyleRules",
  "structureDecisions",
  "terminologyAndFacts",
]);

function normalizeEditPermission(value) {
  return value === "ask" || value === "auto" || value === "propose"
    ? value
    : null;
}

function normalizeThinkingLevel(value) {
  return value === "off" ||
    value === "minimal" ||
    value === "low" ||
    value === "medium" ||
    value === "high" ||
    value === "xhigh"
    ? value
    : null;
}

function normalizeOptionalString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function normalizeModelSource(value) {
  return value === "pi" || value === "app" ? value : null;
}

function nowIso() {
  return new Date().toISOString();
}

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
}

function emptySlots() {
  return {
    thesisAndAudience: "",
    toneAndStyleRules: /** @type {any[]} */ ([]),
    structureDecisions: /** @type {any[]} */ ([]),
    terminologyAndFacts: /** @type {any[]} */ ([]),
  };
}

function normalizeSlots(raw) {
  const base = emptySlots();
  if (!raw || typeof raw !== "object") return base;
  if (typeof raw.thesisAndAudience === "string") {
    base.thesisAndAudience = raw.thesisAndAudience.trim();
  }
  for (const key of VALID_SLOTS) {
    if (Array.isArray(raw[key])) {
      base[key] = raw[key]
        .filter((item) => item && typeof item.text === "string" && item.text.trim())
        .map((item) => ({
          id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : makeId("m"),
          text: item.text.trim(),
          source:
            item.source === "user" || item.source === "consolidator"
              ? item.source
              : "agent",
          ...(typeof item.sourceCommentId === "string" && item.sourceCommentId
            ? { sourceCommentId: item.sourceCommentId }
            : {}),
          addedAtVersion: Number.isInteger(item.addedAtVersion)
            ? item.addedAtVersion
            : 1,
        }));
    }
  }
  return base;
}

/**
 * Render canonical slot content without version/timestamp so identical
 * semantic memory produces an identical hash.
 * @param {ReturnType<typeof emptySlots>} slots
 * @returns {string}
 */
export function renderMemorySlotsBody(slots) {
  const norm = normalizeSlots(slots);
  /** @type {string[]} */
  const sections = [];

  if (norm.thesisAndAudience) {
    sections.push(`## 核心论点与目标读者\n${norm.thesisAndAudience}`);
  }
  if (norm.toneAndStyleRules.length > 0) {
    sections.push(
      `## 语气与写作约束\n${norm.toneAndStyleRules.map((i) => `- [${i.id}] ${i.text}`).join("\n")}`,
    );
  }
  if (norm.structureDecisions.length > 0) {
    sections.push(
      `## 结构与已定决策\n${norm.structureDecisions.map((i) => `- [${i.id}] ${i.text}`).join("\n")}`,
    );
  }
  if (norm.terminologyAndFacts.length > 0) {
    sections.push(
      `## 术语与全局事实\n${norm.terminologyAndFacts.map((i) => `- [${i.id}] ${i.text}`).join("\n")}`,
    );
  }

  return sections.join("\n\n");
}

/**
 * Compute deterministic SHA-256 hash of canonical memory content.
 * @param {ReturnType<typeof emptySlots>} slots
 * @returns {string}
 */
export function computeMemoryContentHash(slots) {
  const body = renderMemorySlotsBody(slots);
  if (!body) return "";
  return createHash("sha256").update(body).digest("hex");
}

/**
 * Render the minimal global ArticleMemory deterministically for LLM injection.
 * Never embeds volatile timestamps so unchanged memory remains byte-identical.
 * @param {{ version: number, slots: ReturnType<typeof emptySlots> } | null | undefined} memory
 * @returns {string}
 */
export function renderArticleMemory(memory) {
  if (!memory || memory.version <= 0) return "";
  const body = renderMemorySlotsBody(memory.slots);
  if (!body) return "";
  return `<article_memory version="${memory.version}">\n${body}\n</article_memory>`;
}

function enforceMemoryBudget(slots) {
  const norm = normalizeSlots(slots);
  const slotOrder = /** @type {const} */ ([
    "structureDecisions",
    "terminologyAndFacts",
    "toneAndStyleRules",
  ]);

  const currentLen = () => renderMemorySlotsBody(norm).length;
  while (currentLen() > MAX_MEMORY_CHARS) {
    let evicted = false;
    // Pass 1: evict oldest non-user item
    for (const slotKey of slotOrder) {
      const idx = norm[slotKey].findIndex((item) => item.source !== "user");
      if (idx >= 0) {
        norm[slotKey].splice(idx, 1);
        evicted = true;
        break;
      }
    }
    if (evicted) continue;
    // Pass 2: evict oldest item regardless of source
    for (const slotKey of slotOrder) {
      if (norm[slotKey].length > 0) {
        norm[slotKey].shift();
        evicted = true;
        break;
      }
    }
    if (!evicted) {
      if (norm.thesisAndAudience.length > MAX_MEMORY_CHARS) {
        norm.thesisAndAudience = norm.thesisAndAudience.slice(0, MAX_MEMORY_CHARS);
      }
      break;
    }
  }
  return norm;
}

function mergeSlotArrays(a, b) {
  const merged = [];
  const seenText = new Set();
  for (const item of [...a, ...b]) {
    const key = item.text.toLowerCase();
    if (seenText.has(key)) continue;
    seenText.add(key);
    merged.push(item);
  }
  return merged;
}

/**
 * Open (and migrate) the SQLite database for the writing agent.
 * @param {string} dbPath File path or `":memory:"`
 */
export function openAgentDatabase(dbPath) {
  if (dbPath !== ":memory:") {
    mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  }
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");

  const versionRow = db.prepare("PRAGMA user_version").get();
  const currentVersion = Number(versionRow?.user_version ?? 0);
  if (currentVersion < 1) {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS article_memories (
        scope TEXT NOT NULL,
        doc_key TEXT NOT NULL,
        version INTEGER NOT NULL,
        content_hash TEXT NOT NULL,
        based_on_doc_revision INTEGER NOT NULL DEFAULT 0,
        slots_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (scope, doc_key)
      );

      CREATE TABLE IF NOT EXISTS memory_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope TEXT NOT NULL,
        doc_key TEXT NOT NULL,
        version INTEGER NOT NULL,
        prev_version INTEGER NOT NULL,
        source TEXT NOT NULL,
        source_comment_id TEXT,
        reason TEXT,
        ops_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memory_logs_doc
        ON memory_logs (scope, doc_key, id);

      CREATE TABLE IF NOT EXISTS article_notes (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        doc_key TEXT NOT NULL,
        section_heading TEXT,
        anchor_json TEXT,
        text TEXT NOT NULL,
        source TEXT NOT NULL,
        source_comment_id TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_article_notes_doc
        ON article_notes (scope, doc_key, status);
      CREATE INDEX IF NOT EXISTS idx_article_notes_comment
        ON article_notes (source_comment_id);

      CREATE TABLE IF NOT EXISTS comment_threads (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        doc_key TEXT NOT NULL,
        scope_type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        title TEXT NOT NULL DEFAULT '',
        anchor_json TEXT,
        anchor_status TEXT NOT NULL DEFAULT 'attached',
        edit_permission TEXT,
        thinking_level TEXT,
        model_source TEXT,
        model_provider TEXT,
        model_id TEXT,
        injected_memory_version INTEGER NOT NULL DEFAULT 0,
        known_memory_version INTEGER NOT NULL DEFAULT 0,
        last_seen_doc_revision INTEGER NOT NULL DEFAULT 0,
        last_seen_body TEXT NOT NULL DEFAULT '',
        last_llm_call_at INTEGER,
        usage_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_comment_threads_doc
        ON comment_threads (scope, doc_key, updated_at);

      CREATE TABLE IF NOT EXISTS session_entries (
        id TEXT PRIMARY KEY,
        comment_id TEXT NOT NULL,
        parent_id TEXT,
        seq INTEGER NOT NULL,
        entry_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (comment_id) REFERENCES comment_threads(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_session_entries_comment
        ON session_entries (comment_id, seq);

      CREATE TABLE IF NOT EXISTS edit_proposals (
        id TEXT PRIMARY KEY,
        comment_id TEXT NOT NULL,
        tool_call_id TEXT,
        base_doc_revision INTEGER NOT NULL DEFAULT 0,
        target_text TEXT NOT NULL,
        replacement TEXT NOT NULL,
        context_before TEXT,
        context_after TEXT,
        bibtex TEXT,
        rationale TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (comment_id) REFERENCES comment_threads(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_edit_proposals_comment
        ON edit_proposals (comment_id, created_at);

      PRAGMA user_version = ${SCHEMA_VERSION};
      COMMIT;
    `);
  } else if (currentVersion < SCHEMA_VERSION) {
    db.exec("BEGIN IMMEDIATE;");
    try {
      const cols = db.prepare("PRAGMA table_info(comment_threads)").all();
      const colNames = new Set(cols.map((c) => c?.name));
      if (!colNames.has("edit_permission")) {
        db.exec("ALTER TABLE comment_threads ADD COLUMN edit_permission TEXT;");
      }
      if (!colNames.has("thinking_level")) {
        db.exec("ALTER TABLE comment_threads ADD COLUMN thinking_level TEXT;");
      }
      // v3 stored local Pi selections in pi_provider / pi_model
      const hadPiColumns = colNames.has("pi_provider");
      if (!colNames.has("model_provider")) {
        db.exec(
          hadPiColumns
            ? "ALTER TABLE comment_threads RENAME COLUMN pi_provider TO model_provider;"
            : "ALTER TABLE comment_threads ADD COLUMN model_provider TEXT;",
        );
      }
      if (!colNames.has("model_id")) {
        db.exec(
          colNames.has("pi_model")
            ? "ALTER TABLE comment_threads RENAME COLUMN pi_model TO model_id;"
            : "ALTER TABLE comment_threads ADD COLUMN model_id TEXT;",
        );
      }
      if (!colNames.has("model_source")) {
        db.exec("ALTER TABLE comment_threads ADD COLUMN model_source TEXT;");
        if (hadPiColumns) {
          db.exec(
            "UPDATE comment_threads SET model_source = 'pi' WHERE model_provider IS NOT NULL AND model_id IS NOT NULL;",
          );
        }
      }
      const propCols = db.prepare("PRAGMA table_info(edit_proposals)").all();
      const propColNames = new Set(propCols.map((c) => c?.name));
      if (!propColNames.has("bibtex")) {
        db.exec("ALTER TABLE edit_proposals ADD COLUMN bibtex TEXT;");
      }
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION};`);
      db.exec("COMMIT;");
    } catch (error) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback failure
      }
      throw error;
    }
  }

  function runInTransaction(fn) {
    db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      db.exec("COMMIT;");
      return result;
    } catch (error) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback failure if not in transaction
      }
      throw error;
    }
  }

  function parseJson(raw, fallback) {
    if (typeof raw !== "string" || !raw) return fallback;
    try {
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  function formatThreadRow(row) {
    if (!row) return null;
    return {
      id: String(row.id),
      scope: String(row.scope),
      docKey: String(row.doc_key),
      scopeType: row.scope_type === "document" ? "document" : "selection",
      status: row.status === "resolved" ? "resolved" : "open",
      title: String(row.title ?? ""),
      anchor: parseJson(row.anchor_json, null),
      anchorStatus: row.anchor_status === "detached" ? "detached" : "attached",
      editPermission: normalizeEditPermission(row.edit_permission),
      thinkingLevel: normalizeThinkingLevel(row.thinking_level),
      modelSource: normalizeModelSource(row.model_source),
      modelProvider: normalizeOptionalString(row.model_provider),
      modelId: normalizeOptionalString(row.model_id),
      injectedMemoryVersion: Number(row.injected_memory_version ?? 0),
      knownMemoryVersion: Number(row.known_memory_version ?? 0),
      lastSeenDocRevision: Number(row.last_seen_doc_revision ?? 0),
      lastSeenBody: String(row.last_seen_body ?? ""),
      lastLlmCallAt:
        row.last_llm_call_at === null || row.last_llm_call_at === undefined
          ? null
          : Number(row.last_llm_call_at),
      usageStats: parseJson(row.usage_json, {
        turns: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      }),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  function formatNoteRow(row) {
    if (!row) return null;
    return {
      id: String(row.id),
      scope: String(row.scope),
      docKey: String(row.doc_key),
      sectionHeading:
        typeof row.section_heading === "string" && row.section_heading
          ? row.section_heading
          : null,
      anchor: parseJson(row.anchor_json, null),
      text: String(row.text),
      source: String(row.source),
      sourceCommentId:
        typeof row.source_comment_id === "string" && row.source_comment_id
          ? row.source_comment_id
          : null,
      status: row.status === "detached" ? "detached" : "active",
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  function formatProposalRow(row) {
    return {
      id: String(row.id),
      commentId: String(row.comment_id),
      toolCallId:
        typeof row.tool_call_id === "string" ? row.tool_call_id : null,
      baseDocRevision: Number(row.base_doc_revision ?? 0),
      targetText: String(row.target_text),
      replacement: String(row.replacement),
      contextBefore:
        typeof row.context_before === "string" ? row.context_before : null,
      contextAfter:
        typeof row.context_after === "string" ? row.context_after : null,
      bibtex:
        typeof row.bibtex === "string" && row.bibtex.trim()
          ? row.bibtex
          : null,
      rationale: String(row.rationale ?? ""),
      status:
        row.status === "accepted" ||
        row.status === "rejected" ||
        row.status === "outdated"
          ? row.status
          : "pending",
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  // ---- Global Memory Store ----

  function getMemory(scope, docKey) {
    const row = db
      .prepare(
        "SELECT version, content_hash, based_on_doc_revision, slots_json FROM article_memories WHERE scope = ? AND doc_key = ?",
      )
      .get(scope, docKey);
    if (!row) {
      return {
        version: 0,
        contentHash: "",
        basedOnDocRevision: 0,
        slots: emptySlots(),
      };
    }
    return {
      version: Number(row.version ?? 0),
      contentHash: String(row.content_hash ?? ""),
      basedOnDocRevision: Number(row.based_on_doc_revision ?? 0),
      slots: normalizeSlots(parseJson(row.slots_json, emptySlots())),
    };
  }

  function applyMemoryPatch(scope, docKey, input) {
    const ops = Array.isArray(input?.ops) ? input.ops : [];
    const source =
      input?.source === "user" || input?.source === "consolidator"
        ? input.source
        : "agent";
    const sourceCommentId =
      typeof input?.sourceCommentId === "string" && input.sourceCommentId
        ? input.sourceCommentId
        : null;
    const reason = typeof input?.reason === "string" ? input.reason.trim() : "";
    const basedOnDocRevision = Number(input?.basedOnDocRevision ?? 0);

    return runInTransaction(() => {
      const current = getMemory(scope, docKey);
      const nextSlots = normalizeSlots(current.slots);
      const candidateVersion = current.version + 1;

      for (const rawOp of ops) {
        if (!rawOp || typeof rawOp !== "object") continue;
        if (rawOp.op === "set_thesis") {
          nextSlots.thesisAndAudience =
            typeof rawOp.text === "string" ? rawOp.text.trim() : "";
        } else if (rawOp.op === "upsert_item" && VALID_SLOTS.has(rawOp.slot)) {
          const text = typeof rawOp.text === "string" ? rawOp.text.trim() : "";
          if (!text) continue;
          const list = nextSlots[rawOp.slot];
          const explicitId =
            typeof rawOp.id === "string" && rawOp.id.trim() ? rawOp.id.trim() : "";

          const byIdIdx = explicitId
            ? list.findIndex((item) => item.id === explicitId)
            : -1;
          const byTextIdx = list.findIndex(
            (item) => item.text.toLowerCase() === text.toLowerCase(),
          );

          if (byIdIdx >= 0) {
            list[byIdIdx] = {
              ...list[byIdIdx],
              text,
              source,
              ...(sourceCommentId ? { sourceCommentId } : {}),
            };
          } else if (byTextIdx >= 0) {
            // Identical semantic text already stored
            continue;
          } else {
            list.push({
              id: explicitId || makeId("m"),
              text,
              source,
              ...(sourceCommentId ? { sourceCommentId } : {}),
              addedAtVersion: candidateVersion,
            });
          }
        } else if (rawOp.op === "remove_item" && VALID_SLOTS.has(rawOp.slot)) {
          const targetId = typeof rawOp.id === "string" ? rawOp.id.trim() : "";
          if (!targetId) continue;
          nextSlots[rawOp.slot] = nextSlots[rawOp.slot].filter(
            (item) => item.id !== targetId,
          );
        }
      }

      const budgetedSlots = enforceMemoryBudget(nextSlots);
      const nextHash = computeMemoryContentHash(budgetedSlots);
      if (nextHash === current.contentHash) {
        return {
          memory: current,
          changed: false,
          prevVersion: current.version,
          newVersion: current.version,
        };
      }

      const nextVersion = current.version + 1;
      const updatedAt = nowIso();
      db.prepare(
        `INSERT INTO article_memories (scope, doc_key, version, content_hash, based_on_doc_revision, slots_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (scope, doc_key) DO UPDATE SET
           version = excluded.version,
           content_hash = excluded.content_hash,
           based_on_doc_revision = excluded.based_on_doc_revision,
           slots_json = excluded.slots_json,
           updated_at = excluded.updated_at`,
      ).run(
        scope,
        docKey,
        nextVersion,
        nextHash,
        basedOnDocRevision,
        JSON.stringify(budgetedSlots),
        updatedAt,
      );

      db.prepare(
        `INSERT INTO memory_logs (scope, doc_key, version, prev_version, source, source_comment_id, reason, ops_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        scope,
        docKey,
        nextVersion,
        current.version,
        source,
        sourceCommentId,
        reason,
        JSON.stringify(ops),
        updatedAt,
      );

      const nextMemory = {
        version: nextVersion,
        contentHash: nextHash,
        basedOnDocRevision,
        slots: budgetedSlots,
      };
      return {
        memory: nextMemory,
        changed: true,
        prevVersion: current.version,
        newVersion: nextVersion,
      };
    });
  }

  function listMemoryLogs(scope, docKey) {
    const rows = db
      .prepare(
        "SELECT id, version, prev_version, source, source_comment_id, reason, ops_json, created_at FROM memory_logs WHERE scope = ? AND doc_key = ? ORDER BY id ASC",
      )
      .all(scope, docKey);
    return rows.map((row) => ({
      id: Number(row.id),
      version: Number(row.version),
      prevVersion: Number(row.prev_version),
      source: String(row.source),
      sourceCommentId: row.source_comment_id ?? null,
      reason: row.reason ?? "",
      ops: parseJson(row.ops_json, []),
      createdAt: String(row.created_at),
    }));
  }

  // ---- Virtual Inline Notes Store ----

  function listNotes(scope, docKey, options = {}) {
    const status = options.status;
    const rows = status
      ? db
          .prepare(
            "SELECT * FROM article_notes WHERE scope = ? AND doc_key = ? AND status = ? ORDER BY created_at ASC",
          )
          .all(scope, docKey, status)
      : db
          .prepare(
            "SELECT * FROM article_notes WHERE scope = ? AND doc_key = ? ORDER BY created_at ASC",
          )
          .all(scope, docKey);
    return rows.map(formatNoteRow);
  }

  function upsertNote(scope, docKey, input) {
    const text = String(input?.text ?? "").trim();
    if (!text) {
      throw new Error("note text is required");
    }
    const id =
      typeof input?.id === "string" && input.id.trim()
        ? input.id.trim()
        : makeId("note");
    const sectionHeading =
      typeof input?.sectionHeading === "string" && input.sectionHeading.trim()
        ? input.sectionHeading.trim()
        : null;
    const anchorJson = input?.anchor ? JSON.stringify(input.anchor) : null;
    const source =
      input?.source === "consolidator" ? "consolidator" : "agent";
    const sourceCommentId =
      typeof input?.sourceCommentId === "string" && input.sourceCommentId
        ? input.sourceCommentId
        : null;
    const ts = nowIso();

    return runInTransaction(() => {
      const existing = db
        .prepare("SELECT * FROM article_notes WHERE id = ? AND scope = ? AND doc_key = ?")
        .get(id, scope, docKey);

      if (existing) {
        db.prepare(
          `UPDATE article_notes
           SET section_heading = ?, anchor_json = ?, text = ?, source = ?, source_comment_id = ?, status = 'active', updated_at = ?
           WHERE id = ?`,
        ).run(
          sectionHeading ?? existing.section_heading,
          anchorJson ?? existing.anchor_json,
          text,
          source,
          sourceCommentId ?? existing.source_comment_id,
          ts,
          id,
        );
      } else {
        db.prepare(
          `INSERT INTO article_notes (id, scope, doc_key, section_heading, anchor_json, text, source, source_comment_id, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
        ).run(
          id,
          scope,
          docKey,
          sectionHeading,
          anchorJson,
          text,
          source,
          sourceCommentId,
          ts,
          ts,
        );
      }

      const row = db.prepare("SELECT * FROM article_notes WHERE id = ?").get(id);
      return formatNoteRow(row);
    });
  }

  function removeNote(scope, docKey, noteId) {
    const res = db
      .prepare("DELETE FROM article_notes WHERE id = ? AND scope = ? AND doc_key = ?")
      .run(String(noteId), scope, docKey);
    return Number(res.changes ?? 0) > 0;
  }

  function markNoteStatus(scope, docKey, noteId, status) {
    const nextStatus = status === "detached" ? "detached" : "active";
    db.prepare(
      "UPDATE article_notes SET status = ?, updated_at = ? WHERE id = ? AND scope = ? AND doc_key = ?",
    ).run(nextStatus, nowIso(), String(noteId), scope, docKey);
  }

  function resolveActiveNotesForMarkdown(scope, docKey, markdown) {
    const activeNotes = listNotes(scope, docKey, { status: "active" });
    if (activeNotes.length === 0) return [];
    const outline = extractMarkdownOutline(markdown);
    /** @type {Array<{ note: any, startLine: number, endLine: number, startOffset: number, endOffset: number, headingIndex: number | null }>} */
    const resolved = [];
    /** @type {string[]} */
    const detachedIds = [];

    const findHeadingIndexForLine = (lineNo) => {
      let matched = null;
      for (const h of outline) {
        if (lineNo >= h.startLine && lineNo <= h.endLine) {
          matched = h.index;
        }
      }
      return matched;
    };

    for (const note of activeNotes) {
      if (note.anchor?.exact) {
        const hit = resolveAnchorInMarkdown(markdown, note.anchor);
        if (hit.status === "attached") {
          resolved.push({
            note,
            startLine: hit.startLine,
            endLine: hit.endLine,
            startOffset: hit.startOffset,
            endOffset: hit.endOffset,
            headingIndex: findHeadingIndexForLine(hit.startLine),
          });
        } else {
          detachedIds.push(note.id);
        }
      } else if (note.sectionHeading) {
        const target = note.sectionHeading.trim().toLowerCase();
        const heading =
          outline.find((h) => h.text.toLowerCase() === target) ??
          outline.find((h) => h.text.toLowerCase().includes(target));
        if (heading) {
          resolved.push({
            note,
            startLine: heading.startLine,
            endLine: heading.endLine,
            startOffset: -1,
            endOffset: -1,
            headingIndex: heading.index,
          });
        } else {
          detachedIds.push(note.id);
        }
      } else {
        resolved.push({
          note,
          startLine: 1,
          endLine: 1,
          startOffset: 0,
          endOffset: 0,
          headingIndex: null,
        });
      }
    }

    if (detachedIds.length > 0) {
      const ts = nowIso();
      runInTransaction(() => {
        const stmt = db.prepare(
          "UPDATE article_notes SET status = 'detached', updated_at = ? WHERE id = ? AND scope = ? AND doc_key = ?",
        );
        for (const id of detachedIds) {
          stmt.run(ts, id, scope, docKey);
        }
      });
    }

    return resolved;
  }

  // ---- Comment Threads, Session Entries & Proposals ----

  function createThread(scope, docKey, input) {
    const id = input?.id ? String(input.id) : makeId("cmt");
    const scopeType = input?.scopeType === "document" ? "document" : "selection";
    const title = typeof input?.title === "string" ? input.title.trim() : "";
    const anchorJson = input?.anchor ? JSON.stringify(input.anchor) : null;
    const editPermission = normalizeEditPermission(input?.editPermission);
    const thinkingLevel = normalizeThinkingLevel(input?.thinkingLevel);
    const modelSource = normalizeModelSource(input?.modelSource);
    const modelProvider = normalizeOptionalString(input?.modelProvider);
    const modelId = normalizeOptionalString(input?.modelId);
    const lastSeenDocRevision = Number(input?.lastSeenDocRevision ?? 0);
    const lastSeenBody =
      typeof input?.lastSeenBody === "string" ? input.lastSeenBody : "";
    const ts = nowIso();
    const emptyUsage = JSON.stringify({
      turns: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });

    db.prepare(
      `INSERT INTO comment_threads (
        id, scope, doc_key, scope_type, status, title, anchor_json, anchor_status,
        edit_permission, thinking_level, model_source, model_provider, model_id,
        injected_memory_version, known_memory_version, last_seen_doc_revision, last_seen_body,
        last_llm_call_at, usage_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'open', ?, ?, 'attached', ?, ?, ?, ?, ?, 0, 0, ?, ?, NULL, ?, ?, ?)`,
    ).run(
      id,
      scope,
      docKey,
      scopeType,
      title,
      anchorJson,
      editPermission,
      thinkingLevel,
      modelSource,
      modelProvider,
      modelId,
      lastSeenDocRevision,
      lastSeenBody,
      emptyUsage,
      ts,
      ts,
    );

    return getThread(scope, docKey, id);
  }

  function getThread(scope, docKey, commentId) {
    const row = db
      .prepare(
        "SELECT * FROM comment_threads WHERE id = ? AND scope = ? AND doc_key = ?",
      )
      .get(String(commentId), scope, docKey);
    return formatThreadRow(row);
  }

  function listThreads(scope, docKey) {
    const rows = db
      .prepare(
        "SELECT * FROM comment_threads WHERE scope = ? AND doc_key = ? ORDER BY updated_at DESC, created_at DESC",
      )
      .all(scope, docKey);
    return rows.map(formatThreadRow);
  }

  function updateThread(scope, docKey, commentId, patch) {
    const current = getThread(scope, docKey, commentId);
    if (!current) return null;

    const nextStatus =
      patch.status === "resolved" || patch.status === "open"
        ? patch.status
        : current.status;
    const nextTitle =
      typeof patch.title === "string" ? patch.title : current.title;
    const nextAnchor =
      patch.anchor !== undefined ? patch.anchor : current.anchor;
    const nextAnchorStatus =
      patch.anchorStatus === "detached" || patch.anchorStatus === "attached"
        ? patch.anchorStatus
        : current.anchorStatus;
    const nextEditPermission =
      patch.editPermission !== undefined
        ? normalizeEditPermission(patch.editPermission)
        : current.editPermission;
    const nextThinkingLevel =
      patch.thinkingLevel !== undefined
        ? normalizeThinkingLevel(patch.thinkingLevel)
        : current.thinkingLevel;
    const nextModelSource =
      patch.modelSource !== undefined
        ? normalizeModelSource(patch.modelSource)
        : current.modelSource;
    const nextModelProvider =
      patch.modelProvider !== undefined
        ? normalizeOptionalString(patch.modelProvider)
        : current.modelProvider;
    const nextModelId =
      patch.modelId !== undefined
        ? normalizeOptionalString(patch.modelId)
        : current.modelId;
    const nextInjected =
      typeof patch.injectedMemoryVersion === "number"
        ? patch.injectedMemoryVersion
        : current.injectedMemoryVersion;
    const nextKnown =
      typeof patch.knownMemoryVersion === "number"
        ? patch.knownMemoryVersion
        : current.knownMemoryVersion;
    const nextDocRev =
      typeof patch.lastSeenDocRevision === "number"
        ? patch.lastSeenDocRevision
        : current.lastSeenDocRevision;
    const nextBody =
      typeof patch.lastSeenBody === "string"
        ? patch.lastSeenBody
        : current.lastSeenBody;
    const nextCallAt =
      patch.lastLlmCallAt !== undefined
        ? patch.lastLlmCallAt
        : current.lastLlmCallAt;
    const nextUsage = patch.usageStats ?? current.usageStats;
    const updatedAt = patch.touchUpdatedAt === false ? current.updatedAt : nowIso();

    db.prepare(
      `UPDATE comment_threads SET
        status = ?, title = ?, anchor_json = ?, anchor_status = ?, edit_permission = ?,
        thinking_level = ?, model_source = ?, model_provider = ?, model_id = ?,
        injected_memory_version = ?, known_memory_version = ?,
        last_seen_doc_revision = ?, last_seen_body = ?,
        last_llm_call_at = ?, usage_json = ?, updated_at = ?
       WHERE id = ? AND scope = ? AND doc_key = ?`,
    ).run(
      nextStatus,
      nextTitle,
      nextAnchor ? JSON.stringify(nextAnchor) : null,
      nextAnchorStatus,
      nextEditPermission,
      nextThinkingLevel,
      nextModelSource,
      nextModelProvider,
      nextModelId,
      nextInjected,
      nextKnown,
      nextDocRev,
      nextBody,
      nextCallAt,
      JSON.stringify(nextUsage),
      updatedAt,
      current.id,
      scope,
      docKey,
    );

    return getThread(scope, docKey, current.id);
  }

  function deleteThread(scope, docKey, commentId) {
    const res = db
      .prepare("DELETE FROM comment_threads WHERE id = ? AND scope = ? AND doc_key = ?")
      .run(String(commentId), scope, docKey);
    return Number(res.changes ?? 0) > 0;
  }

  function appendSessionEntries(commentId, messages) {
    if (!Array.isArray(messages) || messages.length === 0) return [];
    return runInTransaction(() => {
      const last = db
        .prepare(
          "SELECT id, seq FROM session_entries WHERE comment_id = ? ORDER BY seq DESC LIMIT 1",
        )
        .get(commentId);
      let parentId = last ? String(last.id) : null;
      let seq = last ? Number(last.seq) : 0;
      const inserted = [];
      const stmt = db.prepare(
        `INSERT INTO session_entries (id, comment_id, parent_id, seq, entry_type, payload_json, created_at)
         VALUES (?, ?, ?, ?, 'message', ?, ?)`,
      );
      const ts = nowIso();
      for (const message of messages) {
        seq += 1;
        const entryId = makeId("msg");
        stmt.run(entryId, commentId, parentId, seq, JSON.stringify(message), ts);
        inserted.push({ id: entryId, parentId, seq, message });
        parentId = entryId;
      }
      return inserted;
    });
  }

  /**
   * @param {string} commentId
   * @param {string} summaryText
   * @param {string | null} compactedUntilId
   * @param {{ keptTailCount?: number }} [meta] number of messages re-appended
   *   verbatim right after this entry (their stored usage predates compaction)
   */
  function appendCompaction(commentId, summaryText, compactedUntilId, meta) {
    return runInTransaction(() => {
      const last = db
        .prepare(
          "SELECT id, seq FROM session_entries WHERE comment_id = ? ORDER BY seq DESC LIMIT 1",
        )
        .get(commentId);
      const parentId = last ? String(last.id) : null;
      const seq = (last ? Number(last.seq) : 0) + 1;
      const entryId = makeId("cmp");
      const payload = {
        summary: String(summaryText ?? ""),
        compactedUntilId: compactedUntilId ?? null,
        ...(Number.isInteger(meta?.keptTailCount)
          ? { keptTailCount: meta.keptTailCount }
          : {}),
      };
      db.prepare(
        `INSERT INTO session_entries (id, comment_id, parent_id, seq, entry_type, payload_json, created_at)
         VALUES (?, ?, ?, ?, 'compaction', ?, ?)`,
      ).run(entryId, commentId, parentId, seq, JSON.stringify(payload), nowIso());
      return entryId;
    });
  }

  function loadSessionMessages(commentId) {
    const rows = db
      .prepare(
        "SELECT id, seq, entry_type, payload_json FROM session_entries WHERE comment_id = ? ORDER BY seq ASC",
      )
      .all(commentId);

    if (rows.length === 0) return [];

    let lastCompactionIdx = -1;
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      if (rows[i]?.entry_type === "compaction") {
        lastCompactionIdx = i;
        break;
      }
    }

    /** @type {any[]} */
    const messages = [];
    if (lastCompactionIdx >= 0) {
      const cmp = parseJson(rows[lastCompactionIdx]?.payload_json, null);
      if (cmp?.summary) {
        messages.push({
          role: "custom",
          customType: "compaction-summary",
          summary: String(cmp.summary),
          ...(Number.isInteger(cmp.keptTailCount)
            ? { keptTailCount: cmp.keptTailCount }
            : {}),
          timestamp: Date.now(),
        });
      }
    }

    const startIdx = lastCompactionIdx >= 0 ? lastCompactionIdx + 1 : 0;
    for (let i = startIdx; i < rows.length; i += 1) {
      const row = rows[i];
      if (!row || row.entry_type !== "message") continue;
      const parsed = parseJson(row.payload_json, null);
      if (parsed) messages.push(parsed);
    }
    return messages;
  }

  /**
   * Full, uncompacted transcript for UI display.
   *
   * `loadSessionMessages` returns the LLM context (summary + post-compaction
   * tail), which drops every turn before the last compaction. Rendering from it
   * orphans older proposals from their tool-call turns, so they fall into the
   * "unlinked" bucket at the bottom of the thread. Compaction re-appends the
   * kept tail after the compaction entry, so de-duplicate that re-appended
   * prefix against the suffix of what we already collected.
   */
  function loadDisplayMessages(commentId) {
    const rows = db
      .prepare(
        "SELECT entry_type, payload_json FROM session_entries WHERE comment_id = ? ORDER BY seq ASC",
      )
      .all(commentId);

    /** @type {any[]} */
    const messages = [];
    /** @type {string[]} */
    const serialized = [];
    /** @type {string[] | null} */
    let segment = null;
    /** @type {any[]} */
    let segmentParsed = [];

    const flushSegment = () => {
      if (!segment) return;
      let overlap = 0;
      const max = Math.min(segment.length, serialized.length);
      for (let k = max; k > 0; k -= 1) {
        const start = serialized.length - k;
        let match = true;
        for (let j = 0; j < k; j += 1) {
          if (serialized[start + j] !== segment[j]) {
            match = false;
            break;
          }
        }
        if (match) {
          overlap = k;
          break;
        }
      }
      for (let j = overlap; j < segment.length; j += 1) {
        serialized.push(segment[j]);
        messages.push(segmentParsed[j]);
      }
      segment = null;
      segmentParsed = [];
    };

    for (const row of rows) {
      if (row?.entry_type === "compaction") {
        flushSegment();
        segment = [];
        continue;
      }
      if (row?.entry_type !== "message") continue;
      const parsed = parseJson(row.payload_json, null);
      if (!parsed) continue;
      const key = JSON.stringify(parsed);
      if (segment) {
        segment.push(key);
        segmentParsed.push(parsed);
      } else {
        serialized.push(key);
        messages.push(parsed);
      }
    }
    flushSegment();
    return messages;
  }

  function createProposal(commentId, input) {
    const id = input?.id ? String(input.id) : makeId("prop");
    const ts = nowIso();
    const bibtex =
      typeof input?.bibtex === "string" && input.bibtex.trim()
        ? input.bibtex.trim()
        : null;
    db.prepare(
      `INSERT INTO edit_proposals (
        id, comment_id, tool_call_id, base_doc_revision,
        target_text, replacement, context_before, context_after,
        bibtex, rationale, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    ).run(
      id,
      commentId,
      input?.toolCallId ? String(input.toolCallId) : null,
      Number(input?.baseDocRevision ?? 0),
      String(input?.targetText ?? ""),
      String(input?.replacement ?? ""),
      typeof input?.contextBefore === "string" ? input.contextBefore : null,
      typeof input?.contextAfter === "string" ? input.contextAfter : null,
      bibtex,
      String(input?.rationale ?? ""),
      ts,
      ts,
    );
    const row = db.prepare("SELECT * FROM edit_proposals WHERE id = ?").get(id);
    return formatProposalRow(row);
  }

  function listProposals(commentId) {
    const rows = db
      .prepare(
        "SELECT * FROM edit_proposals WHERE comment_id = ? ORDER BY created_at ASC, rowid ASC",
      )
      .all(commentId);
    return rows.map(formatProposalRow);
  }

  function updateProposalStatus(commentId, proposalId, status) {
    const valid =
      status === "accepted" ||
      status === "rejected" ||
      status === "outdated" ||
      status === "pending"
        ? status
        : "pending";
    db.prepare(
      "UPDATE edit_proposals SET status = ?, updated_at = ? WHERE id = ? AND comment_id = ?",
    ).run(valid, nowIso(), String(proposalId), String(commentId));
    const row = db
      .prepare("SELECT * FROM edit_proposals WHERE id = ? AND comment_id = ?")
      .get(String(proposalId), String(commentId));
    return row ? formatProposalRow(row) : null;
  }

  // ---- Atomic Document Key Migration ----

  function migrateDoc(scope, fromKey, toKey) {
    if (!fromKey || !toKey || fromKey === toKey) return false;
    return runInTransaction(() => {
      const fromMem = db
        .prepare("SELECT * FROM article_memories WHERE scope = ? AND doc_key = ?")
        .get(scope, fromKey);
      const toMem = db
        .prepare("SELECT * FROM article_memories WHERE scope = ? AND doc_key = ?")
        .get(scope, toKey);

      if (fromMem && !toMem) {
        db.prepare(
          "UPDATE article_memories SET doc_key = ? WHERE scope = ? AND doc_key = ?",
        ).run(toKey, scope, fromKey);
      } else if (fromMem && toMem) {
        const aSlots = normalizeSlots(parseJson(fromMem.slots_json, emptySlots()));
        const bSlots = normalizeSlots(parseJson(toMem.slots_json, emptySlots()));
        const mergedSlots = enforceMemoryBudget({
          thesisAndAudience:
            bSlots.thesisAndAudience || aSlots.thesisAndAudience,
          toneAndStyleRules: mergeSlotArrays(
            bSlots.toneAndStyleRules,
            aSlots.toneAndStyleRules,
          ),
          structureDecisions: mergeSlotArrays(
            bSlots.structureDecisions,
            aSlots.structureDecisions,
          ),
          terminologyAndFacts: mergeSlotArrays(
            bSlots.terminologyAndFacts,
            aSlots.terminologyAndFacts,
          ),
        });
        const nextVersion =
          Math.max(Number(fromMem.version), Number(toMem.version)) + 1;
        const nextHash = computeMemoryContentHash(mergedSlots);
        db.prepare(
          `UPDATE article_memories
           SET version = ?, content_hash = ?, slots_json = ?, updated_at = ?
           WHERE scope = ? AND doc_key = ?`,
        ).run(nextVersion, nextHash, JSON.stringify(mergedSlots), nowIso(), scope, toKey);
        db.prepare(
          "DELETE FROM article_memories WHERE scope = ? AND doc_key = ?",
        ).run(scope, fromKey);
      }

      db.prepare(
        "UPDATE memory_logs SET doc_key = ? WHERE scope = ? AND doc_key = ?",
      ).run(toKey, scope, fromKey);
      db.prepare(
        "UPDATE article_notes SET doc_key = ? WHERE scope = ? AND doc_key = ?",
      ).run(toKey, scope, fromKey);
      db.prepare(
        "UPDATE comment_threads SET doc_key = ? WHERE scope = ? AND doc_key = ?",
      ).run(toKey, scope, fromKey);

      return true;
    });
  }

  let closed = false;

  return {
    db,
    getMemory,
    applyMemoryPatch,
    listMemoryLogs,
    listNotes,
    upsertNote,
    removeNote,
    markNoteStatus,
    resolveActiveNotesForMarkdown,
    createThread,
    getThread,
    listThreads,
    updateThread,
    deleteThread,
    appendSessionEntries,
    appendCompaction,
    loadSessionMessages,
    loadDisplayMessages,
    createProposal,
    listProposals,
    updateProposalStatus,
    migrateDoc,
    close() {
      if (closed) return;
      closed = true;
      try {
        db.close();
      } catch (err) {
        if (
          err &&
          typeof err === "object" &&
          String(err.message || "").includes("database is not open")
        ) {
          return;
        }
        throw err;
      }
    },
  };
}
