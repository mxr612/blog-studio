export type PostStatus = "draft" | "published" | "hidden" | "archived";
export type Locale = "zh" | "en";
export type SyncState = "synced" | "modified" | "local-only" | "remote-only";
export type ThemePreference = "system" | "light" | "dark";
export const CITATION_STYLES = ["apa", "ieee", "gb-t-7714", "chicago"] as const;
export type CitationStyle = (typeof CITATION_STYLES)[number];

export interface StudioPreferencesView {
  theme: ThemePreference;
  shouldUseDarkColors: boolean;
}

export interface PostTranslation {
  title: string;
  summary: string;
  body: string;
  source: "author" | "ai";
  status: "missing" | "ready" | "stale" | "failed";
  contentHash: string;
  updatedAt: string;
  error?: string;
}

export interface PostDraftRevision {
  title: string;
  body: string;
  tags: string[];
  publishedAt: string | null;
  bibliography?: string | null;
  citationStyle?: CitationStyle | null;
  updatedAt: string;
}

export interface ZoteroCollectionItem {
  id: string;
  libraryType: "user" | "group";
  libraryId: string;
  libraryName: string;
  collectionKey: string;
  name: string;
  path: string;
  bbtLibraryId?: number;
  itemCount?: number;
  subcollectionCount?: number;
}

export interface ZoteroCollectionBinding {
  port: number;
  libraryType: "user" | "group";
  libraryId: string;
  libraryName: string;
  collectionKey: string;
  collectionPath: string;
  bbtLibraryId?: number;
  lastSyncedAt?: string;
}

export interface StudioPostItem {
  id?: string;
  slug: string;
  title: string;
  summary: string;
  body: string;
  status: PostStatus;
  tags: string[];
  bibliography?: string | null;
  citationStyle?: CitationStyle | null;
  publishedAt: string | null;
  createdAt?: string;
  updatedAt: string;
  sourceLocale?: Locale;
  translationStatus: string;
  translations?: Partial<Record<Locale, PostTranslation>>;
  draft?: PostDraftRevision | null;
  hasDraft?: boolean;
  draftUpdatedAt?: string | null;
  publicPath: string;
  key: string;
  localFilePath: string | null;
  localFilename: string | null;
  syncState: SyncState;
  hasPendingLocalImages?: boolean;
  parseError?: string;
}

export type SiteFeatureKey = "posts" | "comments" | "links";

export type SiteFeatures = Record<SiteFeatureKey, boolean>;

export type PartialSiteFeatures = Partial<SiteFeatures>;

export interface StudioSiteEntry {
  url: string;
  alias: string | null;
  authType: "bearer" | "cookie" | "none" | string;
  username: string | null;
  updatedAt: string | null;
  isDefault: boolean;
  features: SiteFeatures;
  detectedFeatures: PartialSiteFeatures | null;
}

export interface StudioConfigView {
  baseUrl: string;
  siteAlias: string | null;
  authSource: "flag" | "env" | "config" | "dotenv" | "none";
  authType: "bearer" | "cookie" | "credentials" | "none";
  username: string | null;
  sessionExpired?: boolean;
  configPath: string;
  features: SiteFeatures;
  detectedFeatures: PartialSiteFeatures | null;
  sites: StudioSiteEntry[];
  bridge: {
    running: boolean;
    bridgeFilePath: string;
  };
}

export interface InstallStatusView {
  version: string;
  protocolVersion: number;
  minCliVersion: string;
  capabilities: string[];
  installMode: "app" | "managed" | "repo" | "custom";
  managedRoot: string;
  assets: {
    assetsRoot: string;
    binEntry: string;
    coreDir: string;
    skillDir: string;
    skillFile: string;
  };
  cli: {
    targetPath: string;
    binDir: string;
    inPath: boolean;
    installed: boolean;
    isSymlink: boolean;
    broken: boolean;
    pointsToBundled: boolean;
    linkTarget: string | null;
    installedVersion: string | null;
    isNewerThanBundled: boolean;
  };
  skill: {
    skillName: string;
    sourceFile: string;
    sourceExists: boolean;
    sha256: string;
    targets: {
      parentDir: string;
      dir: string;
      file: string;
      installed: boolean;
      upToDate: boolean;
      installedVersion: string | null;
      installedSha256: string | null;
    }[];
  };
}

export interface CommentItem {
  id: string;
  author: string | null;
  email?: string | null;
  url: string | null;
  body: string;
  status: "pending" | "approved" | "rejected" | "spam";
  createdAt: string;
  post: { id: string; title: string; slug: string } | null;
}

export interface LinkItem {
  id: string;
  name: string;
  url: string;
  description: string | null;
  image: string | null;
  sort: number;
  isActive: boolean;
}

export interface ActiveDraftMirror {
  id?: string;
  slug?: string;
  title: string;
  summary: string;
  body: string;
  status: PostStatus;
  tags: string[];
  publishedAt: string | null;
  hasUnpublishedDraft?: boolean;
  draftUpdatedAt?: string | null;
  sourceLocale?: string | null;
  bibliography?: string | null;
  citationStyle?: CitationStyle | null;
  publicPath?: string;
  localFilePath: string | null;
  dirty: boolean;
}

export type EditHistoryReason =
  | "open"
  | "edit"
  | "before-external"
  | "before-bridge"
  | "before-restore"
  | "before-discard"
  | "before-remote"
  | "before-close";

export interface EditHistoryInput {
  reason: EditHistoryReason;
  title: string;
  body: string;
  tags: string[];
  bibliography: string;
  citationStyle: string;
}

export interface EditHistoryEntry extends EditHistoryInput {
  id: string;
  at: string;
  since: string;
}

export interface StudioApi {
  getPreferences: () => Promise<StudioPreferencesView>;
  setTheme: (theme: ThemePreference) => Promise<StudioPreferencesView>;
  getConfig: () => Promise<StudioConfigView>;
  probeSite: (url: string) => Promise<{ ok: boolean; baseUrl: string }>;
  loginWithPassword: (payload: {
    url: string;
    username: string;
    password: string;
    alias?: string | null;
    setDefault?: boolean;
  }) => Promise<{ ok: boolean; postCount: number | null; config: StudioConfigView }>;
  loginWithToken: (payload: {
    url: string;
    token: string;
    alias?: string | null;
    setDefault?: boolean;
  }) => Promise<{ ok: boolean; postCount: number | null; config: StudioConfigView }>;
  logout: (url?: string) => Promise<StudioConfigView>;
  switchSite: (url: string) => Promise<StudioConfigView>;
  renameSite: (payload: {
    url: string;
    alias: string | null;
  }) => Promise<StudioConfigView>;
  testConnection: (url?: string) => Promise<{
    ok: boolean;
    baseUrl: string;
    authType: string;
    postCount: number | null;
    features: SiteFeatures;
  }>;
  getBridgeStatus: () => Promise<{
    running: boolean;
    bridgeFilePath: string;
    activeDraft: ActiveDraftMirror | null;
  }>;
  getInstallStatus: () => Promise<InstallStatusView>;
  installCli: (options?: { force?: boolean }) => Promise<{
    installed: boolean;
    targetPath: string;
    sourcePath: string;
    binDir: string;
    inPath: boolean;
  }>;
  installSkill: () => Promise<{
    skillName: string;
    sourceDir: string;
    sourceFile: string;
    version: string;
    protocolVersion: number;
    sha256: string;
    installedDirs: string[];
    installedFiles: string[];
  }>;

  listPosts: () => Promise<{
    items: StudioPostItem[];
    remoteOk: boolean;
    authenticated: boolean;
    authInvalid?: boolean;
    remoteError: string | null;
    workspaceDir: string;
    baseUrl: string;
  }>;
  getPost: (id: string) => Promise<StudioPostItem>;
  saveRemotePost: (payload: {
    id?: string;
    title: string;
    summary?: string;
    body: string;
    status: PostStatus;
    tags: string[];
    publishedAt: string | null;
    hasPublishedAt: boolean;
    clearPublishedAt?: boolean;
    bibliography?: string | null;
    citationStyle?: CitationStyle | null;
    localFilePath?: string | null;
    writeLocal?: boolean;
  }) => Promise<{
    post: StudioPostItem;
    localFilePath: string;
    uploadedImageCount?: number;
    /** The editor saved newer content locally while this request ran. */
    localWriteSkipped?: boolean;
  }>;
  savePostDraft: (payload: {
    id: string;
    title: string;
    body: string;
    tags: string[];
    publishedAt: string | null;
    hasPublishedAt: boolean;
    bibliography?: string | null;
    citationStyle?: CitationStyle | null;
    localFilePath?: string | null;
    writeLocal?: boolean;
  }) => Promise<{
    post: StudioPostItem;
    localFilePath: string;
    uploadedImageCount?: number;
    /** The editor saved newer content locally while this request ran. */
    localWriteSkipped?: boolean;
  }>;
  discardPostDraft: (payload: {
    id: string;
    localFilePath?: string | null;
  }) => Promise<{ post: StudioPostItem; localFilePath: string }>;
  archivePost: (
    payload: string | { id: string; localFilePath?: string | null },
  ) => Promise<{ ok: boolean; id: string; status: string }>;
  translatePost: (id: string) => Promise<StudioPostItem>;
  summarizePost: (id: string) => Promise<StudioPostItem>;
  readLocalFile: (filePath: string) => Promise<{
    filePath: string;
    id?: string;
    slug?: string;
    updatedAt?: string;
    title?: string;
    summary?: string;
    status?: PostStatus;
    tags?: string[];
    publishedAt?: string | null;
    bibliography?: string;
    citationStyle?: CitationStyle;
    body: string;
  }>;
  saveLocalFile: (payload: {
    filePath?: string | null;
    post: {
      id?: string;
      slug?: string;
      title: string;
      summary: string;
      body: string;
      status: PostStatus;
      tags: string[];
      publishedAt: string | null;
      bibliography?: string | null;
      citationStyle?: CitationStyle | null;
      sourceLocale?: string;
      translationStatus?: string;
      updatedAt?: string;
    };
  }) => Promise<{ filePath: string; id?: string | null }>;
  deleteLocalFile: (filePath: string) => Promise<{ ok: boolean }>;
  uploadImageBytes: (payload: {
    bytes: Uint8Array;
    filename: string;
  }) => Promise<{ url: string; offline?: boolean }>;
  setActiveDraft: (draft: ActiveDraftMirror | null) => Promise<{ ok: boolean }>;
  openExternal: (url: string) => Promise<{ ok: boolean }>;

  listComments: (query?: { page?: number; status?: string }) => Promise<{
    items: CommentItem[];
    mode: "pending" | "all";
    pendingCount?: number;
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  }>;
  moderateComment: (
    id: string,
    payload: { status: string; reply?: string },
  ) => Promise<{
    ok: boolean;
    status: string;
    replied: boolean;
    cascadedCount?: number;
    addedRules?: { kind: string; value: string }[];
  }>;

  listLinks: () => Promise<LinkItem[]>;
  saveLink: (payload: {
    id?: string;
    payload: Record<string, unknown>;
  }) => Promise<LinkItem>;
  deleteLink: (id: string) => Promise<{ ok: boolean }>;

  listEditHistory: (payload: { docKey: string }) => Promise<EditHistoryEntry[]>;
  recordEditHistory: (payload: {
    docKey: string;
    entry: EditHistoryInput;
  }) => Promise<EditHistoryEntry[]>;
  migrateEditHistory: (payload: {
    fromKey: string;
    toKey: string;
  }) => Promise<EditHistoryEntry[]>;

  listZoteroCollections: (payload?: {
    port?: number;
    autoDiscover?: boolean;
  }) => Promise<{
    ok: boolean;
    port?: number;
    reason?: "offline" | "error";
    hasBbt: boolean;
    hasLocalApi: boolean;
    collections: ZoteroCollectionItem[];
  }>;
  syncZoteroCollection: (payload: {
    port?: number;
    autoDiscover?: boolean;
    binding: Pick<
      ZoteroCollectionBinding,
      "libraryType" | "libraryId" | "collectionKey" | "bbtLibraryId" | "port"
    >;
  }) => Promise<{
    ok: boolean;
    port?: number;
    reason?: "offline" | "not_found" | "error";
    bibtex?: string;
    source?: "bbt" | "zotero-api";
  }>;
  getZoteroBinding: (payload: {
    postId?: string | null;
    localFilePath?: string | null;
  }) => Promise<ZoteroCollectionBinding | null>;
  setZoteroBinding: (payload: {
    postId?: string | null;
    localFilePath?: string | null;
    binding: ZoteroCollectionBinding;
  }) => Promise<ZoteroCollectionBinding>;
  clearZoteroBinding: (payload: {
    postId?: string | null;
    localFilePath?: string | null;
  }) => Promise<{ ok: boolean }>;
  migrateZoteroBinding: (payload: {
    fromLocalFilePath?: string | null;
    toPostId?: string | null;
  }) => Promise<ZoteroCollectionBinding | null>;

  getBibPool: (payload: {
    postId?: string | null;
    localFilePath?: string | null;
  }) => Promise<string>;
  setBibPool: (payload: {
    postId?: string | null;
    localFilePath?: string | null;
    bibtex: string;
  }) => Promise<void>;
  clearBibPool: (payload: {
    postId?: string | null;
    localFilePath?: string | null;
  }) => Promise<{ ok: boolean }>;
  migrateBibPool: (payload: {
    fromLocalFilePath?: string | null;
    toPostId?: string | null;
  }) => Promise<boolean>;

  onConfigChanged: (cb: (config: StudioConfigView) => void) => () => void;
  onThemeUpdated: (cb: (prefs: StudioPreferencesView) => void) => () => void;
  onWorkspaceChanged: (
    cb: (payload: { type: string; filePath: string; filename: string }) => void,
  ) => () => void;
  onBridgeDraftPatch: (
    cb: (patch: Record<string, unknown>) => void,
  ) => () => void;
  onBridgeRefresh: (cb: (payload: { at: string }) => void) => () => void;
  onMenuCommand: (cb: (command: string) => void) => () => void;
  onFlushBeforeClose: (cb: () => Promise<void> | void) => () => void;
}

declare global {
  interface Window {
    studio: StudioApi;
  }
}
