import type {
  AdminComment,
  BlogPost,
  CitationStyle,
  CliVersionInfo,
  CommentSpamRule,
  CommentStatus,
  FriendLink,
  Locale,
  PostDraftRevision,
  PostStatus,
  PostTranslation,
  PublicComment,
  SiteFeatureKey,
  SiteFeatures,
  SpamRuleKind,
} from "@blog-studio/protocol";

export interface StoredPostCreateInput {
  id?: string;
  slug: string;
  title: string;
  summary: string;
  body: string;
  status: PostStatus;
  tags: string[];
  bibliography: string | null;
  citationStyle: CitationStyle | null;
  sourceLocale: Locale;
  translations: Partial<Record<Locale, PostTranslation>> | null;
  draft?: PostDraftRevision | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  contentUpdatedAt: string | null;
}

export interface StoredPostUpdateInput {
  slug: string;
  title: string;
  summary: string;
  body: string;
  status: PostStatus;
  tags: string[];
  bibliography: string | null;
  citationStyle: CitationStyle | null;
  sourceLocale: Locale;
  translations: Partial<Record<Locale, PostTranslation>> | null;
  draft: PostDraftRevision | null;
  publishedAt: string | null;
  updatedAt: string;
  contentUpdatedAt: string | null;
}

export interface StoredCommentCreateInput {
  id?: string;
  postId: string;
  parentId?: string | null;
  author: string | null;
  email?: string | null;
  url?: string | null;
  body: string;
  status: CommentStatus;
  createdAt?: string;
}

export interface AdminCommentsQuery {
  statuses?: CommentStatus[];
  mode: "pending" | "all";
  orderBy: "status_desc_created_desc" | "created_desc";
  page: number;
  pageSize: number;
}

export interface AdminCommentsResult {
  items: AdminComment[];
  mode: "pending" | "all";
  pendingCount: number;
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  labels: Array<string | null>;
}

export interface StoredSpamRuleInput {
  kind: SpamRuleKind;
  value: string;
  key: string;
}

export interface StoredFriendLinkInput {
  name: string;
  url: string;
  description: string | null;
  image: string | null;
  sort: number;
  isActive: boolean;
}

export interface BlogStorageAdapter {
  // Meta (e.g. persistent session secret fallback)
  getMeta(key: string): Promise<string | null>;
  setMetaIfMissing(key: string, value: string): Promise<string>;

  // Posts
  listAdminPosts(): Promise<BlogPost[]>;
  getPostById(id: string): Promise<BlogPost | null>;
  listPublishedPosts(options?: {
    now?: Date;
    locale?: string;
    take?: number;
  }): Promise<BlogPost[]>;
  findPublicPost(
    identifier: string,
    options?: { now?: Date; includeScheduled?: boolean },
  ): Promise<BlogPost | null>;
  createPost(input: StoredPostCreateInput): Promise<BlogPost>;
  updatePost(
    id: string,
    input: StoredPostUpdateInput,
  ): Promise<BlogPost | null>;
  savePostDraft(
    id: string,
    draft: PostDraftRevision | null,
    updatedAt: string,
    contentUpdatedAt: string | null,
  ): Promise<BlogPost | null>;
  archivePost(id: string, updatedAt: string): Promise<{
    ok: true;
    id: string;
    status: "archived";
    updatedAt: string;
  } | null>;
  updatePostEnrichment(
    id: string,
    input: {
      sourceLocale: Locale;
      summary?: string;
      translations: Partial<Record<Locale, PostTranslation>>;
      updatedAt: string;
      contentUpdatedAt?: string | null;
    },
  ): Promise<BlogPost | null>;

  // Comments & Spam Rules
  listPublicComments(postId: string): Promise<PublicComment[]>;
  listAdminComments(query: AdminCommentsQuery): Promise<AdminCommentsResult>;
  countCommentsByStatus(status: CommentStatus): Promise<number>;
  getCommentById(
    id: string,
  ): Promise<(AdminComment & { postId: string }) | null>;
  createComment(input: StoredCommentCreateInput): Promise<AdminComment>;
  updateCommentStatus(id: string, status: CommentStatus): Promise<boolean>;
  listSpamRules(): Promise<CommentSpamRule[]>;
  upsertSpamRules(rules: StoredSpamRuleInput[]): Promise<CommentSpamRule[]>;
  deleteSpamRule(id: string): Promise<boolean>;
  sweepMatchingComments(
    rules: Iterable<StoredSpamRuleInput>,
    options?: { excludeCommentId?: string },
  ): Promise<number>;

  // Friend Links
  listAdminLinks(): Promise<FriendLink[]>;
  listPublicLinks(): Promise<FriendLink[]>;
  createLink(input: StoredFriendLinkInput): Promise<FriendLink>;
  updateLink(
    id: string,
    input: StoredFriendLinkInput,
  ): Promise<FriendLink | null>;
  deleteLink(id: string): Promise<boolean>;

  // PoW Replay & Rate Limit (optional — server provides in-memory defaults if omitted)
  hasPowReplay?(signature: string, now?: number): Promise<boolean>;
  consumePowReplay?(
    signature: string,
    expiresAt: number,
    now?: number,
  ): Promise<boolean>;
  hitRateLimit?(
    bucket: string,
    windowMs: number,
    max: number,
    now?: number,
  ): Promise<boolean>;
  clearRateLimit?(bucket: string): Promise<void>;
}

export interface BlogUploadAdapter {
  store(
    filename: string,
    bytes: Uint8Array,
    contentType: string,
  ): Promise<{ url: string }>;
  load(
    filename: string,
  ): Promise<{ bytes: Uint8Array; contentType: string } | null>;
}

export interface BlogAdminAuthConfig {
  username?: string;
  password?: string;
  passwordHash?: string;
  verifyCredentials?: (
    username: string,
    password: string,
  ) => boolean | Promise<boolean>;
  apiToken?: string;
  sessionSecret?: string;
}

export interface BlogAiConfig {
  provider?: string;
  apiKey: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
}

export interface BlogServerOptions {
  store: BlogStorageAdapter;
  uploads?: BlogUploadAdapter;
  auth: BlogAdminAuthConfig;
  features?: Partial<Record<SiteFeatureKey, boolean>>;
  ai?: BlogAiConfig;
  domains?: string[];
  pow?: {
    maxNumber?: number;
    ttlMs?: number;
  };
  headerPrefix?: string;
  emitLegacyHeaders?: boolean;
  cliBundle?: CliVersionInfo & {
    files?: Array<{ path: string; content: Uint8Array }>;
  };
  siteKey?: string;
  onBackgroundTask?: (promise: Promise<void>) => void;
}

export interface ResolvedSiteFeaturesResult {
  features: SiteFeatures;
}
