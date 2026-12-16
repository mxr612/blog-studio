export const SITE_ALIAS_MAX_LENGTH: number;

export const SITE_ALIAS_PATTERN: RegExp;

export type SiteFeatureKey = "posts" | "comments" | "links";

export type SiteFeatures = Record<SiteFeatureKey, boolean>;

export type PartialSiteFeatures = Partial<SiteFeatures>;

export const SITE_FEATURE_KEYS: readonly SiteFeatureKey[];

export const DEFAULT_SITE_FEATURES: Readonly<SiteFeatures>;

export interface SiteCredentials {
  alias?: string;
  token?: string;
  cookie?: string;
  username?: string;
  updatedAt?: string;
  features?: PartialSiteFeatures;
  detectedFeatures?: PartialSiteFeatures;
}

export interface StoredCliConfig {
  defaultUrl?: string;
  sites: Record<string, SiteCredentials>;
}

export interface SavedSiteView {
  url: string;
  alias: string | null;
  authType: "bearer" | "cookie" | "none";
  username: string | null;
  updatedAt: string | null;
  isDefault: boolean;
  features: SiteFeatures;
  featureOverrides: PartialSiteFeatures | null;
  detectedFeatures: PartialSiteFeatures | null;
}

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
  options?: { alias?: string | null; setDefault?: boolean },
): {
  config: StoredCliConfig;
  url: string;
  alias: string | null;
  isDefault: boolean;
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

export function switchDefaultSite(
  stored: StoredCliConfig | null | undefined,
  ref: string,
): {
  config: StoredCliConfig;
  url: string;
  alias: string | null;
  previousDefaultUrl: string | null;
};

export function removeSiteConfig(
  stored: StoredCliConfig | null | undefined,
  ref: string,
): {
  config: StoredCliConfig;
  removedUrl: string;
  removedAlias: string | null;
  nextDefaultUrl: string | null;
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
