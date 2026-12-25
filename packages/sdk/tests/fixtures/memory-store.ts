import {
  decodePostId,
  generateObjectId,
  type AdminComment,
  type BlogPost,
  type CommentSpamRule,
  type CommentStatus,
  type FriendLink,
  type Locale,
  type PostDraftRevision,
  type PostTranslation,
  type PublicComment,
} from "../../src/protocol/index.js";
import {
  ApiHttpError,
  isLivePostStatus,
  localizePost,
  matchesSpamRules,
  publicCommentStatuses,
  type AdminCommentsQuery,
  type AdminCommentsResult,
  type BlogStorageAdapter,
  type BlogUploadAdapter,
  type StoredCommentCreateInput,
  type StoredFriendLinkInput,
  type StoredPostCreateInput,
  type StoredPostUpdateInput,
  type StoredSpamRuleInput,
} from "../../src/server/index.js";

function cloneJson<T>(value: T): T {
  if (value === null || value === undefined) return value;
  return JSON.parse(JSON.stringify(value)) as T;
}

function formatYearMonthLabel(iso: string | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return `${String(date.getUTCFullYear()).slice(-2)}/${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function testRenderMarkdown(markdown: string): string {
  const blocks = markdown.trim().split(/\n{2,}/);
  return blocks
    .filter((b) => b.trim().length > 0)
    .map((block) => {
      const hm = /^(#{1,6})\s+(.+)$/.exec(block.trim());
      if (hm) {
        const level = hm[1]!.length;
        return `<h${level}>${escapeHtml(hm[2]!.trim())}</h${level}>`;
      }
      return `<p>${escapeHtml(block.trim())}</p>`;
    })
    .join("\n");
}

export class MemoryBlogStore implements BlogStorageAdapter {
  private readonly meta = new Map<string, string>();
  private readonly posts = new Map<string, BlogPost>();
  private readonly comments = new Map<
    string,
    AdminComment & { postId: string }
  >();
  private readonly spamRules = new Map<string, CommentSpamRule>();
  private readonly links = new Map<string, FriendLink>();

  async getMeta(key: string): Promise<string | null> {
    return this.meta.get(key) ?? null;
  }

  async setMetaIfMissing(key: string, value: string): Promise<string> {
    const existing = this.meta.get(key);
    if (existing !== undefined) return existing;
    this.meta.set(key, value);
    return value;
  }

  async listAdminPosts(): Promise<BlogPost[]> {
    return [...this.posts.values()]
      .sort((a, b) => {
        const cmp = b.updatedAt.localeCompare(a.updatedAt);
        return cmp !== 0 ? cmp : b.id.localeCompare(a.id);
      })
      .map(cloneJson);
  }

  async getPostById(id: string): Promise<BlogPost | null> {
    const post = this.posts.get(id);
    return post ? cloneJson(post) : null;
  }

  async listPublishedPosts(
    options: { now?: Date; locale?: string; take?: number } = {},
  ): Promise<BlogPost[]> {
    const nowMs = (options.now ?? new Date()).getTime();
    let list = [...this.posts.values()]
      .filter((post) => {
        if (post.status !== "published" || !post.publishedAt) return false;
        return new Date(post.publishedAt).getTime() <= nowMs;
      })
      .sort((a, b) => {
        const pubA = a.publishedAt ?? "";
        const pubB = b.publishedAt ?? "";
        const cmp = pubB.localeCompare(pubA);
        return cmp !== 0 ? cmp : b.id.localeCompare(a.id);
      })
      .map((post) => localizePost(cloneJson(post), options.locale));

    if (options.take && options.take > 0) {
      list = list.slice(0, options.take);
    }
    return list;
  }

  async findPublicPost(
    identifier: string,
    options: { now?: Date; includeScheduled?: boolean } = {},
  ): Promise<BlogPost | null> {
    const encodedId = identifier.split("-", 1)[0] ?? identifier;
    const id = decodePostId(encodedId);
    const nowMs = (options.now ?? new Date()).getTime();

    for (const post of this.posts.values()) {
      const matched = id ? post.id === id : post.slug === identifier;
      if (!matched) continue;
      if (!isLivePostStatus(post.status)) return null;
      if (!options.includeScheduled) {
        if (!post.publishedAt) return null;
        if (new Date(post.publishedAt).getTime() > nowMs) return null;
      }
      return cloneJson(post);
    }
    return null;
  }

  async createPost(input: StoredPostCreateInput): Promise<BlogPost> {
    const id = input.id ?? generateObjectId();
    for (const existing of this.posts.values()) {
      if (existing.slug === input.slug) {
        throw new ApiHttpError(409, "duplicate post slug");
      }
    }
    const post: BlogPost = {
      id,
      slug: input.slug,
      title: input.title,
      summary: input.summary,
      body: input.body,
      status: input.status,
      excludeFromRss: Boolean(input.excludeFromRss),
      tags: [...input.tags],
      sourceLocale: input.sourceLocale,
      translations: input.translations ? cloneJson(input.translations) : null,
      draft: input.draft ? cloneJson(input.draft) : null,
      publishedAt: input.publishedAt,
      createdAt: input.createdAt,
      updatedAt: input.updatedAt,
      contentUpdatedAt: input.contentUpdatedAt,
    };
    this.posts.set(id, post);
    return cloneJson(post);
  }

  async updatePost(
    id: string,
    input: StoredPostUpdateInput,
  ): Promise<BlogPost | null> {
    const existing = this.posts.get(id);
    if (!existing) return null;
    for (const other of this.posts.values()) {
      if (other.id !== id && other.slug === input.slug) {
        throw new ApiHttpError(409, "duplicate post slug");
      }
    }
    const updated: BlogPost = {
      ...existing,
      slug: input.slug,
      title: input.title,
      summary: input.summary,
      body: input.body,
      status: input.status,
      excludeFromRss: Boolean(input.excludeFromRss),
      tags: [...input.tags],
      sourceLocale: input.sourceLocale,
      translations: input.translations ? cloneJson(input.translations) : null,
      draft: input.draft ? cloneJson(input.draft) : null,
      publishedAt: input.publishedAt,
      updatedAt: input.updatedAt,
      contentUpdatedAt: input.contentUpdatedAt,
    };
    this.posts.set(id, updated);
    return cloneJson(updated);
  }

  async savePostDraft(
    id: string,
    draft: PostDraftRevision | null,
    updatedAt: string,
    contentUpdatedAt: string | null,
  ): Promise<BlogPost | null> {
    const existing = this.posts.get(id);
    if (!existing) return null;
    const updated: BlogPost = {
      ...existing,
      draft: draft ? cloneJson(draft) : null,
      updatedAt,
      contentUpdatedAt,
    };
    this.posts.set(id, updated);
    return cloneJson(updated);
  }

  async archivePost(id: string, updatedAt: string) {
    const existing = this.posts.get(id);
    if (!existing) return null;
    this.posts.set(id, {
      ...existing,
      status: "archived",
      publishedAt: null,
      draft: null,
      updatedAt,
    });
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
      translations: Partial<Record<Locale, PostTranslation>>;
      updatedAt: string;
      contentUpdatedAt?: string | null;
    },
  ): Promise<BlogPost | null> {
    const existing = this.posts.get(id);
    if (!existing) return null;
    const updated: BlogPost = {
      ...existing,
      sourceLocale: input.sourceLocale,
      ...(input.summary !== undefined ? { summary: input.summary } : {}),
      translations: cloneJson(input.translations),
      updatedAt: input.updatedAt,
      ...(input.contentUpdatedAt !== undefined
        ? { contentUpdatedAt: input.contentUpdatedAt }
        : {}),
    };
    this.posts.set(id, updated);
    return cloneJson(updated);
  }

  async listPublicComments(postId: string): Promise<PublicComment[]> {
    const allowed = new Set<string>(publicCommentStatuses);
    return [...this.comments.values()]
      .filter((c) => c.postId === postId && allowed.has(c.status))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((c) => ({
        id: c.id,
        author: c.author || "Anonymous",
        url: c.url,
        body: c.body,
        createdAt: c.createdAt,
        parentId: c.parentId,
      }));
  }

  async countCommentsByStatus(status: CommentStatus): Promise<number> {
    let count = 0;
    for (const c of this.comments.values()) {
      if (c.status === status) count += 1;
    }
    return count;
  }

  async listAdminComments(
    query: AdminCommentsQuery,
  ): Promise<AdminCommentsResult> {
    const statusSet = query.statuses ? new Set(query.statuses) : null;
    const filtered = [...this.comments.values()]
      .filter((c) => !statusSet || statusSet.has(c.status))
      .sort((a, b) => {
        if (query.orderBy === "status_desc_created_desc") {
          const sCmp = b.status.localeCompare(a.status);
          if (sCmp !== 0) return sCmp;
        }
        return b.createdAt.localeCompare(a.createdAt);
      });

    const pendingCount = await this.countCommentsByStatus("pending");
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / query.pageSize));
    const pageSlice = filtered.slice(
      (query.page - 1) * query.pageSize,
      query.page * query.pageSize,
    );

    const items: AdminComment[] = pageSlice.map((c) => {
      const post = this.posts.get(c.postId);
      return {
        id: c.id,
        author: c.author,
        email: c.email,
        url: c.url,
        body: c.body,
        status: c.status,
        parentId: c.parentId,
        createdAt: c.createdAt,
        post: post ? { id: post.id, title: post.title, slug: post.slug } : null,
      };
    });

    const labels = Array.from({ length: totalPages }, (_, index) =>
      formatYearMonthLabel(filtered[index * query.pageSize]?.createdAt),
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
    const found = this.comments.get(id);
    if (!found) return null;
    const post = this.posts.get(found.postId);
    return {
      ...cloneJson(found),
      post: post ? { id: post.id, title: post.title, slug: post.slug } : null,
    };
  }

  async createComment(input: StoredCommentCreateInput): Promise<AdminComment> {
    const id = input.id ?? generateObjectId();
    const createdAt = input.createdAt ?? new Date().toISOString();
    const post = this.posts.get(input.postId);
    const comment: AdminComment & { postId: string } = {
      id,
      postId: input.postId,
      author: input.author ?? null,
      email: input.email ?? null,
      url: input.url ?? null,
      body: input.body,
      status: input.status,
      parentId: input.parentId ?? null,
      createdAt,
      post: post ? { id: post.id, title: post.title, slug: post.slug } : null,
    };
    this.comments.set(id, comment);
    return cloneJson(comment);
  }

  async updateCommentStatus(
    id: string,
    status: CommentStatus,
  ): Promise<boolean> {
    const existing = this.comments.get(id);
    if (!existing) return false;
    existing.status = status;
    return true;
  }

  async listSpamRules(): Promise<CommentSpamRule[]> {
    return [...this.spamRules.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(cloneJson);
  }

  async upsertSpamRules(
    rules: StoredSpamRuleInput[],
  ): Promise<CommentSpamRule[]> {
    const saved: CommentSpamRule[] = [];
    for (const rule of rules) {
      let existing: CommentSpamRule | undefined;
      for (const candidate of this.spamRules.values()) {
        if (candidate.key === rule.key) {
          existing = candidate;
          break;
        }
      }
      if (existing) {
        saved.push(cloneJson(existing));
        continue;
      }
      const created: CommentSpamRule = {
        id: generateObjectId(),
        key: rule.key,
        kind: rule.kind,
        value: rule.value,
        createdAt: new Date().toISOString(),
      };
      this.spamRules.set(created.id, created);
      saved.push(cloneJson(created));
    }
    return saved;
  }

  async deleteSpamRule(id: string): Promise<boolean> {
    return this.spamRules.delete(id);
  }

  async sweepMatchingComments(
    rules: Iterable<StoredSpamRuleInput>,
    options?: { excludeCommentId?: string },
  ): Promise<number> {
    const ruleList = [...rules];
    if (ruleList.length === 0) return 0;
    let count = 0;
    for (const comment of this.comments.values()) {
      if (
        options?.excludeCommentId &&
        comment.id === options.excludeCommentId
      ) {
        continue;
      }
      if (comment.status !== "pending" && comment.status !== "rejected") {
        continue;
      }
      if (matchesSpamRules(comment, ruleList)) {
        comment.status = "spam";
        count += 1;
      }
    }
    return count;
  }

  async listAdminLinks(): Promise<FriendLink[]> {
    return [...this.links.values()]
      .sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name))
      .map(cloneJson);
  }

  async listPublicLinks(): Promise<FriendLink[]> {
    return [...this.links.values()]
      .filter((l) => l.isActive)
      .sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name))
      .map(cloneJson);
  }

  async createLink(input: StoredFriendLinkInput): Promise<FriendLink> {
    for (const existing of this.links.values()) {
      if (existing.url === input.url) {
        throw new ApiHttpError(409, "link url already exists");
      }
    }
    const now = new Date().toISOString();
    const link: FriendLink = {
      id: generateObjectId(),
      name: input.name,
      url: input.url,
      description: input.description,
      image: input.image,
      sort: input.sort,
      isActive: input.isActive,
      createdAt: now,
      updatedAt: now,
    };
    this.links.set(link.id, link);
    return cloneJson(link);
  }

  async updateLink(
    id: string,
    input: StoredFriendLinkInput,
  ): Promise<FriendLink | null> {
    const existing = this.links.get(id);
    if (!existing) return null;
    for (const other of this.links.values()) {
      if (other.id !== id && other.url === input.url) {
        throw new ApiHttpError(409, "link url already exists");
      }
    }
    const updated: FriendLink = {
      ...existing,
      name: input.name,
      url: input.url,
      description: input.description,
      image: input.image,
      sort: input.sort,
      isActive: input.isActive,
      updatedAt: new Date().toISOString(),
    };
    this.links.set(id, updated);
    return cloneJson(updated);
  }

  async deleteLink(id: string): Promise<boolean> {
    return this.links.delete(id);
  }
}

export class MemoryUploadStore implements BlogUploadAdapter {
  private readonly files = new Map<
    string,
    { bytes: Uint8Array; contentType: string }
  >();

  constructor(private readonly urlPrefix = "/uploads") {}

  async store(filename: string, bytes: Uint8Array, contentType: string) {
    this.files.set(filename, { bytes: new Uint8Array(bytes), contentType });
    const prefix = `/${this.urlPrefix.replace(/^\/+|\/+$/g, "")}`;
    return { url: `${prefix === "/" ? "/uploads" : prefix}/${filename}` };
  }

  async load(filename: string) {
    return this.files.get(filename) ?? null;
  }
}

export function createStoreOnlyUploadAdapter(
  baseUrl = "https://cdn.example.test",
): BlogUploadAdapter {
  return {
    async store(filename) {
      return { url: `${baseUrl.replace(/\/+$/, "")}/${filename}` };
    },
  };
}
