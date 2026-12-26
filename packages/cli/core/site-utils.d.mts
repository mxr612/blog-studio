export type SiteProvider = "blog-studio" | "wechat";

export type WechatAuthMode = "openapi" | "web";

export type WechatThemeId =
  | "classic"
  | "lapis"
  | "warm"
  | "minimal"
  | "academic";

export interface WechatThemeMeta {
  id: WechatThemeId;
  label: string;
  description: string;
  accentColor: string;
}

export const SITE_PROVIDERS: readonly SiteProvider[];

export const WECHAT_THEMES: readonly WechatThemeMeta[];

export const WECHAT_THEME_IDS: readonly WechatThemeId[];

export const WECHAT_LIMITS: Readonly<{
  titleMaxChars: number;
  authorMaxChars: number;
  digestMaxChars: number;
  contentMaxChars: number;
  contentMaxBytes: number;
  maxArticlesPerBundle: number;
}>;

export interface ParsedWechatPostId {
  kind: "draft" | "published" | "pending" | "mass";
  baseId: string;
  articleIndex: number;
  isComposite: boolean;
}

export interface WechatCropRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export const SITE_ALIAS_MAX_LENGTH: number;

export const SITE_ALIAS_PATTERN: RegExp;

export type SiteFeatureKey = "posts" | "comments" | "links";

export type SiteFeatures = Record<SiteFeatureKey, boolean>;

export type PartialSiteFeatures = Partial<SiteFeatures>;

export const SITE_FEATURE_KEYS: readonly SiteFeatureKey[];

export const DEFAULT_SITE_FEATURES: Readonly<SiteFeatures>;

export const WECHAT_SITE_FEATURES: Readonly<SiteFeatures>;

export interface WechatSiteConfig {
  authMode: WechatAuthMode;
  appId?: string;
  appSecret?: string;
  proxyUrl?: string;
  accountId?: string;
  accountName?: string;
  avatarUrl?: string;
  partition?: string;
  webToken?: string;
  webCookie?: string;
  defaultAuthor?: string;
  defaultTheme?: WechatThemeId;
  defaultCoverImage?: string;
  defaultPreviewWxname?: string;
  needOpenComment?: boolean;
  onlyFansCanComment?: boolean;
  autoSyncDraft?: boolean;
}

export interface WechatSitePublicMeta {
  authMode: WechatAuthMode;
  appId?: string;
  proxyUrl?: string;
  accountId?: string;
  accountName?: string;
  avatarUrl?: string;
  partition?: string;
  defaultAuthor?: string;
  defaultTheme?: WechatThemeId;
  defaultCoverImage?: string;
  defaultPreviewWxname?: string;
  needOpenComment: boolean;
  onlyFansCanComment: boolean;
  autoSyncDraft?: boolean;
  hasSecret: boolean;
  hasWebSession: boolean;
}

export interface SiteCredentials {
  provider?: SiteProvider;
  alias?: string;
  token?: string;
  cookie?: string;
  username?: string;
  updatedAt?: string;
  wechat?: WechatSiteConfig;
  features?: PartialSiteFeatures;
  detectedFeatures?: PartialSiteFeatures;
}

export interface StoredCliConfig {
  sites: Record<string, SiteCredentials>;
}

export interface SavedSiteView {
  url: string;
  provider: SiteProvider;
  alias: string | null;
  authType: "bearer" | "cookie" | "wechat-openapi" | "wechat-web" | "none";
  username: string | null;
  updatedAt: string | null;
  features: SiteFeatures;
  featureOverrides: PartialSiteFeatures | null;
  detectedFeatures: PartialSiteFeatures | null;
  wechat?: WechatSitePublicMeta | null;
}

export function isWechatSiteUrl(raw: unknown): boolean;

export function normalizeWechatSiteUrl(rawOrAccountId: string): string;

export function siteProviderOf(
  url: string,
  creds?: SiteCredentials | null,
): SiteProvider;

export function normalizeWechatThemeId(raw: unknown): WechatThemeId;

export function isPublishedWechatPostId(postId: unknown): boolean;

export function parseWechatCompositePostId(rawId: unknown): ParsedWechatPostId;

export function formatWechatDraftPostId(
  mediaId: string,
  articleIndex?: number,
  articleCount?: number,
): string;

export function formatWechatPublishedPostId(
  articleId: string,
  articleIndex?: number,
  articleCount?: number,
): string;

export function parseWechatCropSpec(raw: unknown): WechatCropRect | null;

export function normalizeWechatCropSpec(raw: unknown): string;

export function computeCenteredCropSpec(
  imgWidth: number,
  imgHeight: number,
  targetAspect: number,
): string;

export function extractCropSpecsFromCoverInfo(coverInfo: unknown): {
  coverCrop235_1?: string;
  coverCrop1_1?: string;
};

export function normalizeWechatConfig(
  raw: unknown,
): WechatSiteConfig | undefined;

export function sanitizeWechatPublicMeta(
  raw: unknown,
): WechatSitePublicMeta | null;

export function normalizeBaseUrl(raw: string): string;

export function isLoopbackUrl(raw: string): boolean;

export function normalizeSiteAlias(raw: unknown): string | undefined;

export function siteHostLabel(url: string): string;

export function siteDisplayName(
  url: string,
  alias?: string | null,
): string;

export function findSiteByAlias(
  sites: Record<string, SiteCredentials> | null | undefined,
  alias: string | null | undefined,
): { url: string; creds: SiteCredentials } | null;

export function assertUniqueAlias(
  sites: Record<string, SiteCredentials> | null | undefined,
  alias: string | null | undefined,
  excludeUrl?: string | null,
): void;

export function resolveSiteRef(
  ref: string,
  stored: StoredCliConfig | null | undefined,
  options?: { requireSaved?: boolean },
): {
  url: string;
  creds: SiteCredentials | undefined;
  matchedBy: "alias" | "url" | "host";
};

export function listSavedSites(
  stored: StoredCliConfig | null | undefined,
): SavedSiteView[];

export function upsertSiteConfig(
  stored: StoredCliConfig | null | undefined,
  rawUrl: string,
  credsPatch: SiteCredentials,
  options?: { alias?: string | null },
): {
  config: StoredCliConfig;
  url: string;
  alias: string | null;
};

export function renameSiteAlias(
  stored: StoredCliConfig | null | undefined,
  ref: string,
  nextAlias: string | null | undefined,
): {
  config: StoredCliConfig;
  url: string;
  alias: string | null;
  previousAlias: string | null;
};

export function removeSiteConfig(
  stored: StoredCliConfig | null | undefined,
  ref: string,
): {
  config: StoredCliConfig;
  removedUrl: string;
  removedAlias: string | null;
};

export function normalizePartialSiteFeatures(
  raw: unknown,
): PartialSiteFeatures | undefined;

export function parseSiteFeatureList(
  raw: string | string[] | null | undefined,
): SiteFeatureKey[];

export function resolveEffectiveSiteFeatures(
  detected: PartialSiteFeatures | null | undefined,
  overrides: PartialSiteFeatures | null | undefined,
): SiteFeatures;

export function extractManifestFeatures(
  manifest: unknown,
): PartialSiteFeatures | undefined;

export function updateSiteFeatures(
  stored: StoredCliConfig | null | undefined,
  ref: string,
  patch: PartialSiteFeatures | null,
  options?: { mode?: "override" | "detected" },
): {
  config: StoredCliConfig;
  url: string;
  features: SiteFeatures;
  featureOverrides: PartialSiteFeatures | null;
  detectedFeatures: PartialSiteFeatures | null;
};
