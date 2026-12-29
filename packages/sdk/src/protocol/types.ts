export type PostStatus = "draft" | "published" | "hidden" | "archived";
export type Locale = "zh" | "en";
export type SummarySource = "author" | "ai";

export const POST_STATUSES = [
  "draft",
  "published",
  "hidden",
  "archived",
] as const;

export const CITATION_STYLES = [
  "apa",
  "ieee",
  "gb-t-7714",
  "chicago",
] as const;
export type CitationStyle = (typeof CITATION_STYLES)[number];

export const SITE_FEATURE_KEYS = ["posts", "comments", "links"] as const;
export type SiteFeatureKey = (typeof SITE_FEATURE_KEYS)[number];
export type SiteFeatures = Record<SiteFeatureKey, boolean>;

export const COMMENT_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "spam",
] as const;
export type CommentStatus = (typeof COMMENT_STATUSES)[number];

export interface PostTranslation {
  title: string;
  summary: string;
  summarySource?: SummarySource;
  body: string;
  source: "author" | "ai";
  status: "missing" | "ready" | "stale" | "failed";
  contentHash: string;
  updatedAt: string;
  error?: string;
}

export interface PostDraftRevision {
  title: string;
  summary?: string;
  body: string;
  tags: string[];
  publishedAt: string | null;
  updatedAt: string;
}

export interface BlogPost {
  id: string;
  sourceId?: number | null;
  slug: string;
  title: string;
  summary: string;
  body: string;
  status: PostStatus;
  excludeFromRss?: boolean;
  tags: string[];
  categories?: string[];
  termIds?: string[];
  publishedAt: string | null;
  createdAt?: string;
  updatedAt: string;
  contentUpdatedAt?: string | null;
  sourceLocale?: Locale | null;
  translations?: Partial<Record<Locale, PostTranslation>> | null;
  draft?: PostDraftRevision | null;
  typechoType?: string | null;
}

export interface PublicBlogPost {
  id: string;
  slug: string;
  publicSlug?: string;
  title: string;
  summary: string;
  body: string;
  status: PostStatus;
  excludeFromRss?: boolean;
  tags: string[];
  publishedAt: string | null;
  createdAt?: string;
  updatedAt: string;
  contentUpdatedAt?: string | null;
  sourceLocale?: Locale | null;
}

export interface BlogPage<T = PublicBlogPost> {
  items: T[];
  page: number;
  pageSize: number;
  pageCount: number;
  label: string | null;
  pages: Array<{ page: number; label: string | null }>;
}

export interface PublicComment {
  id: string;
  author: string | null;
  url: string | null;
  body: string;
  createdAt: string;
  parentId: string | null;
}

export interface AdminComment {
  id: string;
  postId?: string;
  author: string | null;
  email: string | null;
  url: string | null;
  body: string;
  status: CommentStatus;
  parentId: string | null;
  createdAt: string;
  post: { id: string; title: string; slug: string } | null;
}

export type SpamRuleKind = "email" | "domain";

export interface CommentSpamRule {
  id: string;
  key: string;
  kind: SpamRuleKind;
  value: string;
  createdAt: string;
}

export interface FriendLink {
  id: string;
  sourceId?: number | null;
  name: string;
  url: string;
  description: string | null;
  image: string | null;
  sort: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SubmitCommentInput {
  author: string;
  body: string;
  email?: string;
  url?: string;
  subject?: string;
  [key: string]: unknown;
}

export interface SubmitCommentResult {
  ok: boolean;
  status: CommentStatus | string;
}

export interface CliVersionInfo {
  version: string;
  protocolVersion: number;
  minCliVersion: string;
  capabilities: string[];
}

export interface CliBundleFileMeta {
  path: string;
  sha256: string;
  size: number;
  executable: boolean;
}

export interface AdminPostSummary {
  id: string;
  sourceId?: number | null;
  slug: string;
  title: string;
  summary: string;
  status: PostStatus;
  excludeFromRss: boolean;
  tags: string[];
  publishedAt: string | null;
  createdAt?: string;
  updatedAt: string;
  contentUpdatedAt?: string | null;
  sourceLocale?: Locale | null;
  publicPath: string;
  translationStatus: string;
  hasDraft: boolean;
  draftUpdatedAt: string | null;
  metadataOnly: true;
}

export interface CliManifest extends CliVersionInfo {
  features?: SiteFeatures;
  postCount?: number;
  bundleSha256: string;
  skillSha256: string;
  files: CliBundleFileMeta[];
}
