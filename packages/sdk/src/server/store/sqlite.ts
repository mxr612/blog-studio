import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  decodePostId,
  generateObjectId,
  type AdminComment,
  type BlogPost,
  type CitationStyle,
  type CommentSpamRule,
  type CommentStatus,
  type FriendLink,
  type Locale,
  type PostDraftRevision,
  type PostStatus,
  type PostTranslation,
  type PublicComment,
  type SpamRuleKind,
} from "../../protocol/index.js";
import { publicCommentStatuses } from "../comment-filter.js";
import {
  buildSpamRuleLookup,
  matchesSpamRules,
} from "../comment-spam.js";
import { ApiHttpError, isLivePostStatus, localizePost } from "../post-utils.js";
import type {
  AdminCommentsQuery,
  AdminCommentsResult,
  BlogStorageAdapter,
  StoredCommentCreateInput,
  StoredFriendLinkInput,
  StoredPostCreateInput,
  StoredPostUpdateInput,
  StoredSpamRuleInput,
} from "../types.js";

function parseJsonObject<T>(raw: unknown): T | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return Object.keys(parsed).length > 0 ? (parsed as T) : null;
  } catch {
    return null;
  }
}

function parseJsonArray(raw: unknown): string[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string")
      : [];
  } catch {
    return [];
  }
}

function formatYearMonthLabel(iso: string | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return `${String(date.getUTCFullYear()).slice(-2)}/${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function hydratePost(row: Record<string, unknown>): BlogPost {
  return {
    id: String(row.id),
    slug: String(row.slug),
    title: String(row.title ?? ""),
    summary: String(row.summary ?? ""),
    body: String(row.body ?? ""),
    sourceLocale:
      typeof row.source_locale === "string" && row.source_locale
        ? (row.source_locale as Locale)
        : null,
    translations: parseJsonObject<Partial<Record<Locale, PostTranslation>>>(
      row.translations_json,
    ),
    draft: parseJsonObject<PostDraftRevision>(row.draft_json),
    bibliography:
      typeof row.bibliography === "string" && row.bibliography !== ""
        ? row.bibliography
        : null,
    citationStyle:
      typeof row.citation_style === "string" && row.citation_style !== ""
        ? (row.citation_style as CitationStyle)
        : null,
    status: String(row.status ?? "draft") as PostStatus,
    tags: parseJsonArray(row.tags_json),
    publishedAt:
      typeof row.published_at === "string" && row.published_at !== ""
        ? row.published_at
        : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    contentUpdatedAt:
      typeof row.content_updated_at === "string" &&
      row.content_updated_at !== ""
        ? row.content_updated_at
        : null,
  };
}

function hydrateLink(row: Record<string, unknown>): FriendLink {
  return {
    id: String(row.id),
    name: String(row.name),
    url: String(row.url),
    description:
      typeof row.description === "string" && row.description !== ""
        ? row.description
        : null,
    image:
      typeof row.image === "string" && row.image !== "" ? row.image : null,
    sort: Number(row.sort ?? 0),
    isActive: Number(row.is_active ?? 1) !== 0,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function encodeNullableObject(val: unknown): string | null {
  if (!val || typeof val !== "object" || Array.isArray(val)) return null;
  if (Object.keys(val).length === 0) return null;
  return JSON.stringify(val);
}

export class SqliteBlogStore implements BlogStorageAdapter {
  private readonly db: DatabaseSync;
  private readonly siteKey: string;

  constructor(
    dbPath: string,
    options: { siteKey?: string } = {},
  ) {
    if (dbPath !== ":memory:") {
      mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.siteKey = options.siteKey?.trim() || "default";
    this.db.exec("PRAGMA foreign_keys = ON;");
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
    }
    this.ensureSchema();
  }

  close(): void {
    this.db.close();
  }

  private ensureSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS blog_meta (
        key TEXT PRIMARY KEY,
        value TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS blog_posts (
        id TEXT PRIMARY KEY,
        site_key TEXT NOT NULL DEFAULT 'default',
        slug TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL DEFAULT '',
        source_locale TEXT,
        translations_json TEXT,
        draft_json TEXT,
        bibliography TEXT,
        citation_style TEXT,
        status TEXT NOT NULL DEFAULT 'draft',
        tags_json TEXT NOT NULL DEFAULT '[]',
        published_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        content_updated_at TEXT,
        UNIQUE(site_key, slug)
      );
      CREATE INDEX IF NOT EXISTS idx_blog_posts_site_status_pub ON blog_posts(site_key, status, published_at);
      CREATE INDEX IF NOT EXISTS idx_blog_posts_site_updated ON blog_posts(site_key, updated_at);

      CREATE TABLE IF NOT EXISTS blog_comments (
        id TEXT PRIMARY KEY,
        site_key TEXT NOT NULL DEFAULT 'default',
        post_id TEXT NOT NULL,
        author TEXT,
        email TEXT,
        url TEXT,
        body TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        parent_id TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (post_id) REFERENCES blog_posts(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_blog_comments_post_status_created ON blog_comments(post_id, status, created_at);
      CREATE INDEX IF NOT EXISTS idx_blog_comments_site_status_created ON blog_comments(site_key, status, created_at);

      CREATE TABLE IF NOT EXISTS blog_comment_spam_rules (
        id TEXT PRIMARY KEY,
        site_key TEXT NOT NULL DEFAULT 'default',
        rule_key TEXT NOT NULL,
        kind TEXT NOT NULL,
        value TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(site_key, rule_key)
      );
      CREATE INDEX IF NOT EXISTS idx_blog_spam_rules_site_kind ON blog_comment_spam_rules(site_key, kind);

      CREATE TABLE IF NOT EXISTS blog_friend_links (
        id TEXT PRIMARY KEY,
        site_key TEXT NOT NULL DEFAULT 'default',
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        description TEXT,
        image TEXT,
        sort INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(site_key, url)
      );
      CREATE INDEX IF NOT EXISTS idx_blog_friend_links_site_sort ON blog_friend_links(site_key, sort, name);

      CREATE TABLE IF NOT EXISTS blog_pow_replays (
        signature TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_blog_pow_replays_expires ON blog_pow_replays(expires_at);

      CREATE TABLE IF NOT EXISTS blog_rate_limits (
        bucket TEXT NOT NULL,
        hit_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_blog_rate_limits_bucket_hit ON blog_rate_limits(bucket, hit_at);
    `);
  }

  async getMeta(key: string): Promise<string | null> {
    const row = this.db
      .prepare("SELECT value FROM blog_meta WHERE key = ? LIMIT 1")
      .get(key) as { value?: string | null } | undefined;
    return row?.value ?? null;
  }

  async setMetaIfMissing(key: string, value: string): Promise<string> {
    this.db
      .prepare(
        "INSERT INTO blog_meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING",
      )
      .run(key, value, new Date().toISOString());
    return (await this.getMeta(key)) ?? value;
  }

  async listAdminPosts(): Promise<BlogPost[]> {
    const rows = this.db
      .prepare(
        "SELECT * FROM blog_posts WHERE site_key = ? ORDER BY updated_at DESC, id DESC",
      )
      .all(this.siteKey) as Array<Record<string, unknown>>;
    return rows.map(hydratePost);
  }

  async getPostById(id: string): Promise<BlogPost | null> {
    const row = this.db
      .prepare(
        "SELECT * FROM blog_posts WHERE id = ? AND site_key = ? LIMIT 1",
      )
      .get(id, this.siteKey) as Record<string, unknown> | undefined;
    return row ? hydratePost(row) : null;
  }

  async listPublishedPosts(
    options: { now?: Date; locale?: string; take?: number } = {},
  ): Promise<BlogPost[]> {
    const nowIso = (options.now ?? new Date()).toISOString();
    const limitClause =
      options.take && options.take > 0 ? ` LIMIT ${Math.trunc(options.take)}` : "";
    const rows = this.db
      .prepare(
        `SELECT * FROM blog_posts
         WHERE site_key = ? AND status = 'published' AND published_at IS NOT NULL AND published_at <= ?
         ORDER BY published_at DESC, id DESC${limitClause}`,
      )
      .all(this.siteKey, nowIso) as Array<Record<string, unknown>>;
    return rows.map((row) => localizePost(hydratePost(row), options.locale));
  }

  async findPublicPost(
    identifier: string,
    options: { now?: Date; includeScheduled?: boolean } = {},
  ): Promise<BlogPost | null> {
    const encodedId = identifier.split("-", 1)[0] ?? identifier;
    const decoded = decodePostId(encodedId);
    const row = (
      decoded
        ? this.db
            .prepare(
              "SELECT * FROM blog_posts WHERE id = ? AND site_key = ? LIMIT 1",
            )
            .get(decoded, this.siteKey)
        : this.db
            .prepare(
              "SELECT * FROM blog_posts WHERE slug = ? AND site_key = ? LIMIT 1",
            )
            .get(identifier, this.siteKey)
    ) as Record<string, unknown> | undefined;
    if (!row) return null;
    const post = hydratePost(row);
    if (!isLivePostStatus(post.status)) return null;
    if (!options.includeScheduled) {
      if (!post.publishedAt) return null;
      const nowMs = (options.now ?? new Date()).getTime();
      if (new Date(post.publishedAt).getTime() > nowMs) return null;
    }
    return post;
  }

  async createPost(input: StoredPostCreateInput): Promise<BlogPost> {
    const id = input.id ?? generateObjectId();
    try {
      this.db
        .prepare(
          `INSERT INTO blog_posts (
            id, site_key, slug, title, summary, body, source_locale, translations_json,
            draft_json, bibliography, citation_style, status, tags_json,
            published_at, created_at, updated_at, content_updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          this.siteKey,
          input.slug,
          input.title,
          input.summary,
          input.body,
          input.sourceLocale,
          encodeNullableObject(input.translations),
          encodeNullableObject(input.draft),
          input.bibliography,
          input.citationStyle,
          input.status,
          JSON.stringify(input.tags),
          input.publishedAt,
          input.createdAt,
          input.updatedAt,
          input.contentUpdatedAt,
        );
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes("UNIQUE constraint failed")
      ) {
        throw new ApiHttpError(409, "duplicate post slug");
      }
      throw error;
    }
    return (await this.getPostById(id))!;
  }

  async updatePost(
    id: string,
    input: StoredPostUpdateInput,
  ): Promise<BlogPost | null> {
    try {
      const info = this.db
        .prepare(
          `UPDATE blog_posts SET
            title = ?, body = ?, summary = ?, status = ?, tags_json = ?,
            bibliography = ?, citation_style = ?, slug = ?, source_locale = ?,
            translations_json = ?, draft_json = NULL, published_at = ?,
            updated_at = ?, content_updated_at = ?
           WHERE id = ? AND site_key = ?`,
        )
        .run(
          input.title,
          input.body,
          input.summary,
          input.status,
          JSON.stringify(input.tags),
          input.bibliography,
          input.citationStyle,
          input.slug,
          input.sourceLocale,
          encodeNullableObject(input.translations),
          input.publishedAt,
          input.updatedAt,
          input.contentUpdatedAt,
          id,
          this.siteKey,
        );
      if (info.changes === 0) return null;
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes("UNIQUE constraint failed")
      ) {
        throw new ApiHttpError(409, "duplicate post slug");
      }
      throw error;
    }
    return this.getPostById(id);
  }

  async savePostDraft(
    id: string,
    draft: PostDraftRevision | null,
    updatedAt: string,
    contentUpdatedAt: string | null,
  ): Promise<BlogPost | null> {
    const info = this.db
      .prepare(
        "UPDATE blog_posts SET draft_json = ?, updated_at = ?, content_updated_at = ? WHERE id = ? AND site_key = ?",
      )
      .run(
        encodeNullableObject(draft),
        updatedAt,
        contentUpdatedAt,
        id,
        this.siteKey,
      );
    if (info.changes === 0) return null;
    return this.getPostById(id);
  }

  async archivePost(id: string, updatedAt: string) {
    const info = this.db
      .prepare(
        "UPDATE blog_posts SET status = 'archived', published_at = NULL, draft_json = NULL, updated_at = ? WHERE id = ? AND site_key = ?",
      )
      .run(updatedAt, id, this.siteKey);
    if (info.changes === 0) return null;
    return {
      ok: true as const,
      id,
      status: "archived" as const,
      updatedAt,
    };
  }

  async updatePostEnrichment(
    id: string,
    input: {
      sourceLocale: Locale;
      summary?: string;
      translations: NonNullable<BlogPost["translations"]>;
      updatedAt: string;
      contentUpdatedAt?: string | null;
    },
  ): Promise<BlogPost | null> {
    const existing = await this.getPostById(id);
    if (!existing) return null;
    this.db
      .prepare(
        `UPDATE blog_posts SET
          source_locale = ?,
          summary = ?,
          translations_json = ?,
          updated_at = ?,
          content_updated_at = ?
         WHERE id = ? AND site_key = ?`,
      )
      .run(
        input.sourceLocale,
        input.summary !== undefined ? input.summary : existing.summary,
        encodeNullableObject(input.translations),
        input.updatedAt,
        (input.contentUpdatedAt !== undefined
          ? input.contentUpdatedAt
          : existing.contentUpdatedAt) ?? null,
        id,
        this.siteKey,
      );
    return this.getPostById(id);
  }

  async listPublicComments(postId: string): Promise<PublicComment[]> {
    const placeholders = publicCommentStatuses.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `SELECT id, author, url, body, created_at, parent_id
         FROM blog_comments
         WHERE post_id = ? AND site_key = ? AND status IN (${placeholders})
         ORDER BY created_at ASC`,
      )
      .all(postId, this.siteKey, ...publicCommentStatuses) as Array<
      Record<string, unknown>
    >;
    return rows.map((row) => ({
      id: String(row.id),
      author:
        typeof row.author === "string" && row.author ? row.author : "Anonymous",
      url: typeof row.url === "string" && row.url !== "" ? row.url : null,
      body: String(row.body ?? ""),
      createdAt: String(row.created_at),
      parentId:
        typeof row.parent_id === "string" && row.parent_id !== ""
          ? row.parent_id
          : null,
    }));
  }

  async countCommentsByStatus(status: CommentStatus): Promise<number> {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM blog_comments WHERE site_key = ? AND status = ?",
      )
      .get(this.siteKey, status) as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  async listAdminComments(
    query: AdminCommentsQuery,
  ): Promise<AdminCommentsResult> {
    const whereParts = ["c.site_key = ?"];
    const params: Array<string | number> = [this.siteKey];
    if (query.statuses && query.statuses.length > 0) {
      whereParts.push(
        `c.status IN (${query.statuses.map(() => "?").join(", ")})`,
      );
      params.push(...query.statuses);
    }
    const whereSql = whereParts.join(" AND ");
    const orderSql =
      query.orderBy === "status_desc_created_desc"
        ? "c.status DESC, c.created_at DESC"
        : "c.created_at DESC";

    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM blog_comments c WHERE ${whereSql}`)
      .get(...params) as { cnt?: number } | undefined;
    const total = Number(countRow?.cnt ?? 0);
    const pendingCount = await this.countCommentsByStatus("pending");
    const totalPages = Math.max(1, Math.ceil(total / query.pageSize));
    const offset = (query.page - 1) * query.pageSize;

    const dateRows = this.db
      .prepare(
        `SELECT c.created_at FROM blog_comments c WHERE ${whereSql} ORDER BY ${orderSql} LIMIT ?`,
      )
      .all(...params, totalPages * query.pageSize) as Array<{
      created_at?: string;
    }>;

    const rows = this.db
      .prepare(
        `SELECT c.*, p.id AS p_id, p.title AS p_title, p.slug AS p_slug
         FROM blog_comments c
         LEFT JOIN blog_posts p ON p.id = c.post_id AND p.site_key = c.site_key
         WHERE ${whereSql}
         ORDER BY ${orderSql}
         LIMIT ? OFFSET ?`,
      )
      .all(...params, query.pageSize, offset) as Array<Record<string, unknown>>;

    const items: AdminComment[] = rows.map((row) => ({
      id: String(row.id),
      author:
        typeof row.author === "string" && row.author !== "" ? row.author : null,
      email:
        typeof row.email === "string" && row.email !== "" ? row.email : null,
      url: typeof row.url === "string" && row.url !== "" ? row.url : null,
      body: String(row.body ?? ""),
      status: String(row.status) as CommentStatus,
      parentId:
        typeof row.parent_id === "string" && row.parent_id !== ""
          ? row.parent_id
          : null,
      createdAt: String(row.created_at),
      post:
        typeof row.p_id === "string" && row.p_id !== ""
          ? {
              id: row.p_id,
              title: String(row.p_title ?? ""),
              slug: String(row.p_slug ?? ""),
            }
          : null,
    }));

    const labels = Array.from({ length: totalPages }, (_, index) =>
      formatYearMonthLabel(dateRows[index * query.pageSize]?.created_at),
    );

    return {
      items,
      mode: query.mode,
      pendingCount,
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages,
      labels,
    };
  }

  async getCommentById(
    id: string,
  ): Promise<(AdminComment & { postId: string }) | null> {
    const row = this.db
      .prepare(
        `SELECT c.*, p.id AS p_id, p.title AS p_title, p.slug AS p_slug
         FROM blog_comments c
         LEFT JOIN blog_posts p ON p.id = c.post_id AND p.site_key = c.site_key
         WHERE c.id = ? AND c.site_key = ? LIMIT 1`,
      )
      .get(id, this.siteKey) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      postId: String(row.post_id),
      author:
        typeof row.author === "string" && row.author !== "" ? row.author : null,
      email:
        typeof row.email === "string" && row.email !== "" ? row.email : null,
      url: typeof row.url === "string" && row.url !== "" ? row.url : null,
      body: String(row.body ?? ""),
      status: String(row.status) as CommentStatus,
      parentId:
        typeof row.parent_id === "string" && row.parent_id !== ""
          ? row.parent_id
          : null,
      createdAt: String(row.created_at),
      post:
        typeof row.p_id === "string" && row.p_id !== ""
          ? {
              id: row.p_id,
              title: String(row.p_title ?? ""),
              slug: String(row.p_slug ?? ""),
            }
          : null,
    };
  }

  async createComment(input: StoredCommentCreateInput): Promise<AdminComment> {
    const id = input.id ?? generateObjectId();
    const createdAt = input.createdAt ?? new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO blog_comments (
          id, site_key, post_id, author, email, url, body, status, parent_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        this.siteKey,
        input.postId,
        input.author ?? null,
        input.email ?? null,
        input.url ?? null,
        input.body,
        input.status,
        input.parentId ?? null,
        createdAt,
      );
    const created = await this.getCommentById(id);
    if (!created) {
      throw new Error("Failed to read created comment");
    }
    return created;
  }

  async updateCommentStatus(
    id: string,
    status: CommentStatus,
  ): Promise<boolean> {
    const info = this.db
      .prepare(
        "UPDATE blog_comments SET status = ? WHERE id = ? AND site_key = ?",
      )
      .run(status, id, this.siteKey);
    return info.changes > 0;
  }

  async listSpamRules(): Promise<CommentSpamRule[]> {
    const rows = this.db
      .prepare(
        "SELECT id, rule_key, kind, value, created_at FROM blog_comment_spam_rules WHERE site_key = ? ORDER BY created_at DESC",
      )
      .all(this.siteKey) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      key: String(row.rule_key),
      kind: String(row.kind) as SpamRuleKind,
      value: String(row.value),
      createdAt: String(row.created_at),
    }));
  }

  async upsertSpamRules(
    rules: StoredSpamRuleInput[],
  ): Promise<CommentSpamRule[]> {
    const saved: CommentSpamRule[] = [];
    const insertStmt = this.db.prepare(
      `INSERT INTO blog_comment_spam_rules (id, site_key, rule_key, kind, value, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(site_key, rule_key) DO NOTHING`,
    );
    const selectStmt = this.db.prepare(
      "SELECT id, rule_key, kind, value, created_at FROM blog_comment_spam_rules WHERE site_key = ? AND rule_key = ? LIMIT 1",
    );
    for (const rule of rules) {
      insertStmt.run(
        generateObjectId(),
        this.siteKey,
        rule.key,
        rule.kind,
        rule.value,
        new Date().toISOString(),
      );
      const row = selectStmt.get(this.siteKey, rule.key) as
        | Record<string, unknown>
        | undefined;
      if (row) {
        saved.push({
          id: String(row.id),
          key: String(row.rule_key),
          kind: String(row.kind) as SpamRuleKind,
          value: String(row.value),
          createdAt: String(row.created_at),
        });
      }
    }
    return saved;
  }

  async deleteSpamRule(id: string): Promise<boolean> {
    const info = this.db
      .prepare(
        "DELETE FROM blog_comment_spam_rules WHERE id = ? AND site_key = ?",
      )
      .run(id, this.siteKey);
    return info.changes > 0;
  }

  async sweepMatchingComments(
    rules: Iterable<StoredSpamRuleInput>,
    options?: { excludeCommentId?: string },
  ): Promise<number> {
    const lookup = buildSpamRuleLookup(rules);
    if (lookup.emails.size === 0 && lookup.domains.size === 0) return 0;

    let sql =
      "SELECT id, email, url, body FROM blog_comments WHERE site_key = ? AND status IN ('pending', 'rejected')";
    const params: string[] = [this.siteKey];
    if (options?.excludeCommentId) {
      sql += " AND id != ?";
      params.push(options.excludeCommentId);
    }

    const candidates = this.db.prepare(sql).all(...params) as Array<{
      id: string;
      email: string | null;
      url: string | null;
      body: string;
    }>;

    const matchedIds = candidates
      .filter((row) => matchesSpamRules(row, lookup))
      .map((row) => row.id);
    if (matchedIds.length === 0) return 0;

    const placeholders = matchedIds.map(() => "?").join(", ");
    const info = this.db
      .prepare(
        `UPDATE blog_comments SET status = 'spam' WHERE site_key = ? AND id IN (${placeholders})`,
      )
      .run(this.siteKey, ...matchedIds);
    return Number(info.changes ?? 0);
  }

  async listAdminLinks(): Promise<FriendLink[]> {
    const rows = this.db
      .prepare(
        "SELECT * FROM blog_friend_links WHERE site_key = ? ORDER BY sort ASC, name ASC",
      )
      .all(this.siteKey) as Array<Record<string, unknown>>;
    return rows.map(hydrateLink);
  }

  async listPublicLinks(): Promise<FriendLink[]> {
    const rows = this.db
      .prepare(
        "SELECT * FROM blog_friend_links WHERE site_key = ? AND is_active = 1 ORDER BY sort ASC, name ASC",
      )
      .all(this.siteKey) as Array<Record<string, unknown>>;
    return rows.map(hydrateLink);
  }

  async createLink(input: StoredFriendLinkInput): Promise<FriendLink> {
    const id = generateObjectId();
    const now = new Date().toISOString();
    try {
      this.db
        .prepare(
          `INSERT INTO blog_friend_links (
            id, site_key, name, url, description, image, sort, is_active, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          this.siteKey,
          input.name,
          input.url,
          input.description,
          input.image,
          input.sort,
          input.isActive ? 1 : 0,
          now,
          now,
        );
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes("UNIQUE constraint failed")
      ) {
        throw new ApiHttpError(409, "link url already exists");
      }
      throw error;
    }
    const row = this.db
      .prepare("SELECT * FROM blog_friend_links WHERE id = ? LIMIT 1")
      .get(id) as Record<string, unknown>;
    return hydrateLink(row);
  }

  async updateLink(
    id: string,
    input: StoredFriendLinkInput,
  ): Promise<FriendLink | null> {
    const now = new Date().toISOString();
    try {
      const info = this.db
        .prepare(
          `UPDATE blog_friend_links SET
            name = ?, url = ?, description = ?, image = ?, sort = ?, is_active = ?, updated_at = ?
           WHERE id = ? AND site_key = ?`,
        )
        .run(
          input.name,
          input.url,
          input.description,
          input.image,
          input.sort,
          input.isActive ? 1 : 0,
          now,
          id,
          this.siteKey,
        );
      if (info.changes === 0) return null;
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes("UNIQUE constraint failed")
      ) {
        throw new ApiHttpError(409, "link url already exists");
      }
      throw error;
    }
    const row = this.db
      .prepare("SELECT * FROM blog_friend_links WHERE id = ? LIMIT 1")
      .get(id) as Record<string, unknown>;
    return hydrateLink(row);
  }

  async deleteLink(id: string): Promise<boolean> {
    const info = this.db
      .prepare(
        "DELETE FROM blog_friend_links WHERE id = ? AND site_key = ?",
      )
      .run(id, this.siteKey);
    return info.changes > 0;
  }

  async hasPowReplay(signature: string, now = Date.now()): Promise<boolean> {
    const row = this.db
      .prepare(
        "SELECT expires_at FROM blog_pow_replays WHERE signature = ? LIMIT 1",
      )
      .get(signature) as { expires_at?: number } | undefined;
    if (!row || row.expires_at === undefined) return false;
    if (Number(row.expires_at) < now) {
      this.db
        .prepare("DELETE FROM blog_pow_replays WHERE signature = ?")
        .run(signature);
      return false;
    }
    return true;
  }

  async consumePowReplay(
    signature: string,
    expiresAt: number,
    now = Date.now(),
  ): Promise<boolean> {
    this.db
      .prepare("DELETE FROM blog_pow_replays WHERE expires_at < ?")
      .run(now);
    const info = this.db
      .prepare(
        "INSERT OR IGNORE INTO blog_pow_replays (signature, expires_at) VALUES (?, ?)",
      )
      .run(signature, expiresAt);
    return Number(info.changes ?? 0) === 1;
  }

  async hitRateLimit(
    bucket: string,
    windowMs: number,
    max: number,
    now = Date.now(),
  ): Promise<boolean> {
    const cutoff = now - windowMs;
    this.db
      .prepare(
        "DELETE FROM blog_rate_limits WHERE bucket = ? AND hit_at < ?",
      )
      .run(bucket, cutoff);
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM blog_rate_limits WHERE bucket = ? AND hit_at >= ?",
      )
      .get(bucket, cutoff) as { cnt?: number } | undefined;
    if (Number(row?.cnt ?? 0) >= max) {
      return false;
    }
    this.db
      .prepare("INSERT INTO blog_rate_limits (bucket, hit_at) VALUES (?, ?)")
      .run(bucket, now);
    return true;
  }

  async clearRateLimit(bucket: string): Promise<void> {
    this.db
      .prepare("DELETE FROM blog_rate_limits WHERE bucket = ?")
      .run(bucket);
  }
}
