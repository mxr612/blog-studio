export type PostStatus = "draft" | "published" | "hidden" | "archived";
export type Locale = "zh" | "en";
export type SyncState = "synced" | "modified" | "local-only" | "remote-only";
export type ThemePreference = "system" | "light" | "dark";
export type LocalePreference = "system" | "zh" | "en";
export type UiLocale = "zh" | "en";
export const CITATION_STYLES = ["apa", "ieee", "gb-t-7714", "chicago"] as const;
export type CitationStyle = (typeof CITATION_STYLES)[number];

export type SiteProvider = "blog-studio" | "wechat";
export type WechatAuthMode = "openapi" | "web";
export type WechatPublishMode = "draft" | "freepublish" | "mass";
export type WechatThemeId =
  | "classic"
  | "lapis"
  | "warm"
  | "minimal"
  | "academic";

export interface WechatSitePublicMeta {
  authMode: WechatAuthMode;
  appId?: string;
  proxyUrl?: string;
  accountId?: string;
  accountName?: string;
  avatarUrl?: string;
  defaultAuthor?: string;
  defaultTheme?: WechatThemeId;
  defaultCoverImage?: string;
  defaultPreviewWxname?: string;
  needOpenComment?: boolean;
  onlyFansCanComment?: boolean;
  autoSyncDraft?: boolean;
  hasSecret: boolean;
  hasWebSession: boolean;
}

export interface PostWechatMeta {
  author?: string;
  digest?: string;
  coverImage?: string;
  coverCrop235_1?: string;
  coverCrop1_1?: string;
  theme?: WechatThemeId;
  contentSourceUrl?: string;
  needOpenComment?: boolean;
  onlyFansCanComment?: boolean;
  footnoteLinks?: boolean;
}

export interface WechatMassTarget {
  isToAll: boolean;
  tagId?: number;
  tagName?: string;
}

export interface PublishWechatPayload {
  html: string;
  plainText?: string;
  meta?: PostWechatMeta | null;
  publishMode?: WechatPublishMode;
  sendIgnoreReprint?: boolean;
  massTarget?: WechatMassTarget | null;
  createStandaloneDraftCopy?: boolean;
}

export interface WechatPublishResultInfo {
  mode: WechatPublishMode;
  mediaId?: string;
  articleCount?: number;
  publishId?: string;
  publishState?: "published" | "pending" | "failed";
  articleId?: string;
  articleUrl?: string;
  articles?: Array<{ idx: number; index: number; articleUrl: string }>;
  msgId?: string;
  msgDataId?: string;
  clientMsgId?: string;
  replacedMediaId?: string;
  oldDraftDeleted?: boolean;
  oldDraftDeleteError?: string;
}

export interface WechatBundleSlot {
  slotIndex: number;
  docId: string | null;
  localFilePath?: string | null;
  remoteTitle: string;
  syncedLocalHash?: string;
  thumbMediaId?: string;
  thumbUrl?: string;
  coverHash?: string;
  coverCrop235_1?: string;
  coverCrop1_1?: string;
  articleUrl?: string;
  isDeleted?: boolean;
  failReason?: string;
}

export type WechatBundleStatus =
  | "draft"
  | "freepublish-pending"
  | "freepublish-failed"
  | "published"
  | "mass-sending"
  | "mass-sent"
  | "mass-failed"
  | "deleted";

export interface WechatBundleRecord {
  bundleId: string;
  siteUrl: string;
  label?: string;
  status: WechatBundleStatus;
  remoteMediaId?: string;
  remoteArticleId?: string;
  publishId?: string;
  msgId?: string;
  msgDataId?: string;
  clientMsgId?: string;
  massTarget?: WechatMassTarget;
  items: WechatBundleSlot[];
  createdAt: string;
  updatedAt: string;
  remoteDiscovered?: boolean;
}

export interface WechatUserTag {
  id: number;
  name: string;
  count: number;
}

export interface WechatImageMaterial {
  mediaId: string;
  name: string;
  url: string;
  updatedAt: string;
}

export interface WechatBundlePushPayload {
  siteUrl: string;
  bundleId?: string | null;
  remoteMediaId?: string | null;
  label?: string;
  previousItems?: WechatBundleSlot[];
  items: Array<{
    docId?: string | null;
    localFilePath?: string | null;
    title: string;
    summary?: string;
    body: string;
    html?: string;
    plainText?: string;
    bibliography?: string | null;
    citationStyle?: CitationStyle | null;
    wechatMeta?: PostWechatMeta | null;
  }>;
  publishMode?: WechatPublishMode;
  massTarget?: WechatMassTarget | null;
  sendIgnoreReprint?: boolean;
  clientMsgId?: string;
}

export interface WechatBundlePushResult {
  ok: boolean;
  error?: string;
  authInvalid?: boolean;
  offline?: boolean;
  permissionDenied?: boolean;
  bundle?: WechatBundleRecord;
  savedBundle?: WechatBundleRecord;
  wechatPublish?: WechatPublishResultInfo;
  totalUploadedImages?: number;
  slotBindings?: Array<{
    slotIndex: number;
    docId: string | null;
    binding: PostSiteBinding;
  }>;
}

export interface StudioPreferencesView {
  theme: ThemePreference;
  shouldUseDarkColors: boolean;
  locale?: LocalePreference;
  resolvedLocale?: UiLocale;
}

export interface PostTranslation {
  title: string;
  summary: string;
  summarySource?: "author" | "ai";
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

export interface PostSiteBinding {
  siteUrl: string;
  siteAlias: string | null;
  siteName: string;
  postId: string;
  slug: string;
  status: PostStatus;
  excludeFromRss?: boolean;
  publishedAt: string | null;
  updatedAt: string;
  publicPath: string;
  hasDraft: boolean;
  draftUpdatedAt: string | null;
  syncState: SyncState;
  remoteKind?: "draft" | "published";
  remoteUrl?: string;
  bundleId?: string;
  articleIndex?: number;
  articleCount?: number;
  msgId?: string;
  msgDataId?: string;
  offline?: boolean;
}

export interface StudioSiteStatus {
  url: string;
  alias: string | null;
  name: string;
  authenticated: boolean;
  authInvalid?: boolean;
  remoteOk: boolean;
  remoteError: string | null;
  postsEnabled: boolean;
}

export interface ExistingPostBindingInput {
  siteUrl: string;
  postId: string;
  slug?: string;
  status?: PostStatus;
  excludeFromRss?: boolean;
  publishedAt?: string | null;
  publicPath?: string;
  updatedAt?: string;
}

export interface BindPostSitePayload {
  docId?: string | null;
  localFilePath?: string | null;
  siteUrl: string;
  title: string;
  summary?: string;
  body: string;
  tags: string[];
  publishedAt?: string | null;
  bibliography?: string | null;
  citationStyle?: CitationStyle | null;
  existingBindings?: ExistingPostBindingInput[];
  originSiteUrl?: string | null;
  wechatPayload?: PublishWechatPayload | null;
}

export interface BindPostSiteResult {
  ok: boolean;
  alreadyBound?: boolean;
  offline?: boolean;
  authInvalid?: boolean;
  permissionDenied?: boolean;
  error?: string;
  docId: string | null;
  localFilePath: string;
  targetSites: string[];
  siteBindings: PostSiteBinding[];
  binding?: PostSiteBinding;
  uploadedImageCount?: number;
  rewrittenBody?: string;
}

export interface UnbindPostSitePayload {
  docId?: string | null;
  localFilePath?: string | null;
  siteUrl: string;
  postId?: string | null;
  existingBindings?: ExistingPostBindingInput[];
}

export interface UnbindPostSiteResult {
  ok: boolean;
  authInvalid?: boolean;
  error?: string;
  docId: string | null;
  localFilePath: string | null;
  previousLocalFilePath?: string | null;
  targetSites: string[];
  siteBindings: PostSiteBinding[];
  status?: PostStatus;
  publishedAt?: string | null;
}

export type PublishTimeMode = "keep" | "now" | "custom";

export interface PublishMultiPayload {
  docId?: string | null;
  localFilePath?: string | null;
  title: string;
  summary?: string;
  body: string;
  status: PostStatus;
  excludeFromRss?: boolean;
  tags: string[];
  timeMode: PublishTimeMode;
  publishedAt: string | null;
  bibliography?: string | null;
  citationStyle?: CitationStyle | null;
  siteUrls: string[];
  existingBindings?: Array<{
    siteUrl: string;
    postId: string;
    publishedAt?: string | null;
  }>;
  originSiteUrl?: string | null;
  wechatPayload?: PublishWechatPayload | null;
}

export interface PublishMultiSiteResult {
  siteUrl: string;
  ok: boolean;
  error?: string;
  authInvalid?: boolean;
  offline?: boolean;
  permissionDenied?: boolean;
  standaloneDraftCopy?: boolean;
  wechatPublish?: WechatPublishResultInfo;
  post?: StudioPostItem;
  binding?: PostSiteBinding;
  uploadedImageCount?: number;
}

export interface PublishMultiResult {
  ok: boolean;
  docId: string;
  localFilePath: string;
  targetSites: string[];
  siteBindings: PostSiteBinding[];
  results: PublishMultiSiteResult[];
  post?: StudioPostItem;
  uploadedImageCount: number;
  localWriteSkipped?: boolean;
}

export interface SaveDraftMultiPayload {
  docId?: string | null;
  localFilePath?: string | null;
  title: string;
  summary?: string;
  body: string;
  tags: string[];
  publishedAt: string | null;
  hasPublishedAt?: boolean;
  bibliography?: string | null;
  citationStyle?: CitationStyle | null;
  targetSites?: string[];
  bindings: Array<{
    siteUrl: string;
    postId: string;
    status: PostStatus;
  }>;
  existingBindings?: ExistingPostBindingInput[];
  originSiteUrl?: string | null;
}

export interface SaveDraftMultiSiteResult {
  siteUrl: string;
  ok: boolean;
  error?: string;
  authInvalid?: boolean;
  offline?: boolean;
  binding?: PostSiteBinding;
  uploadedImageCount?: number;
  rewrittenBody?: string;
}

export interface SaveDraftMultiResult {
  ok: boolean;
  docId?: string | null;
  localFilePath: string;
  targetSites?: string[];
  siteBindings: PostSiteBinding[];
  results: SaveDraftMultiSiteResult[];
  uploadedImageCount: number;
  localWriteSkipped?: boolean;
  post?: StudioPostItem;
}

export interface WechatQuotaItem {
  key: string;
  label: string;
  cgiPath: string;
  ok: boolean;
  dailyLimit?: number;
  used?: number;
  remain?: number;
  rateLimit?: { callCount: number; refreshSecond: number } | null;
  error?: string;
}

export interface WechatQuotaView {
  ok: boolean;
  fetchedAt?: string;
  items: WechatQuotaItem[];
  note?: string;
  unsupported?: boolean;
  authInvalid?: boolean;
  error?: string;
}

export interface SyncWechatDraftsPayload {
  docId?: string | null;
  localFilePath?: string | null;
  title: string;
  summary?: string;
  body: string;
  bibliography?: string | null;
  citationStyle?: CitationStyle | null;
  siteUrls?: string[];
  existingBindings?: ExistingPostBindingInput[];
  originSiteUrl?: string | null;
  wechatPayload?: PublishWechatPayload | null;
  force?: boolean;
}

export interface SyncWechatDraftSiteResult {
  siteUrl: string;
  ok: boolean;
  skipped?: boolean;
  reason?: "disabled" | "unchanged";
  error?: string;
  authInvalid?: boolean;
  offline?: boolean;
  permissionDenied?: boolean;
  binding?: PostSiteBinding;
  uploadedImageCount?: number;
}

export interface SyncWechatDraftsResult {
  ok: boolean;
  docId: string | null;
  localFilePath?: string;
  targetSites?: string[];
  siteBindings: PostSiteBinding[];
  results: SyncWechatDraftSiteResult[];
}

export interface StudioPostItem {
  id?: string;
  docId?: string | null;
  siteUrl: string | null;
  targetSites: string[];
  siteBindings: PostSiteBinding[];
  slug: string;
  title: string;
  summary: string;
  body: string;
  status: PostStatus;
  excludeFromRss?: boolean;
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
  metadataOnly?: boolean;
  wechatMeta?: PostWechatMeta | null;
  parseError?: string;
}

export type SiteFeatureKey = "posts" | "comments" | "links";

export type SiteFeatures = Record<SiteFeatureKey, boolean>;

export type PartialSiteFeatures = Partial<SiteFeatures>;

export interface StudioSiteEntry {
  url: string;
  alias: string | null;
  provider?: SiteProvider;
  authType:
    | "bearer"
    | "cookie"
    | "wechat-openapi"
    | "wechat-web"
    | "none"
    | string;
  username: string | null;
  updatedAt: string | null;
  features: SiteFeatures;
  detectedFeatures: PartialSiteFeatures | null;
  wechat?: WechatSitePublicMeta | null;
}

export interface StudioConfigView {
  configPath: string;
  features: SiteFeatures;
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
  key: string;
  id: string;
  siteUrl: string;
  siteAlias: string | null;
  siteName: string;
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
  docId?: string | null;
  siteUrl?: string | null;
  targetSites?: string[];
  siteBindings?: PostSiteBinding[];
  slug?: string;
  title: string;
  summary: string;
  body: string;
  status: PostStatus;
  excludeFromRss?: boolean;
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
  | "before-agent"
  | "before-restore"
  | "before-discard"
  | "before-remote"
  | "before-close";

export interface EditHistoryInput {
  reason: EditHistoryReason;
  title: string;
  summary?: string;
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

export type AgentSettingsSource = "app" | "pi";

export type AgentProviderId =
  | "anthropic"
  | "openai"
  | "google"
  | "deepseek"
  | "openai-compatible";

export type AgentCacheRetention = "short" | "long" | "none";
export type AgentThinkingLevel =
  | "off"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh";
export type AgentEditPermission = "propose" | "ask" | "auto";

export interface AgentProviderPreset {
  id: AgentProviderId;
  label: string;
  defaultModel: string;
  defaultBaseUrl: string;
  models: string[];
}

export interface LocalPiModelView {
  id: string;
  name: string;
  reasoning: boolean;
  supportedThinkingLevels?: AgentThinkingLevel[];
}

export interface LocalPiProviderView {
  id: string;
  label: string;
  api: string;
  baseUrl: string;
  hasAuth: boolean;
  authSource: "auth.json" | "models.json" | "env" | "none";
  models: LocalPiModelView[];
}

export interface LocalPiConfigView {
  detected: boolean;
  dirPath: string;
  defaultProvider: string;
  defaultModel: string;
  providers: LocalPiProviderView[];
}

export interface AgentSettingsView {
  source: AgentSettingsSource;
  provider: AgentProviderId;
  model: string;
  models: string[];
  modelThinkingLevels?: Record<string, AgentThinkingLevel[]>;
  baseUrl: string;
  piProvider: string;
  piModel: string;
  cacheRetention: AgentCacheRetention;
  thinkingLevel: AgentThinkingLevel;
  editPermission: AgentEditPermission;
  configured: boolean;
  hasApiKey: boolean;
  apiKeyMask: string;
  activeProviderLabel: string;
  activeModelLabel: string;
  presets: AgentProviderPreset[];
  localPi: LocalPiConfigView | null;
}

export interface AgentSettingsInput {
  source?: AgentSettingsSource;
  provider?: AgentProviderId;
  model?: string;
  models?: string[];
  apiKey?: string;
  clearApiKey?: boolean;
  baseUrl?: string;
  piProvider?: string;
  piModel?: string;
  cacheRetention?: AgentCacheRetention;
  thinkingLevel?: AgentThinkingLevel;
  editPermission?: AgentEditPermission;
}

export interface SelectionAnchor {
  exact: string;
  prefix: string;
  suffix: string;
  headingPath: string[];
  approxCharOffset: number;
  blockBefore?: string;
  blockAfter?: string;
  docRatio?: number;
}

export interface AgentEditProposal {
  id: string;
  commentId: string;
  toolCallId: string | null;
  baseDocRevision: number;
  targetText: string;
  replacement: string;
  contextBefore: string | null;
  contextAfter: string | null;
  bibtex?: string | null;
  rationale: string;
  status: "pending" | "accepted" | "rejected" | "outdated";
  createdAt: string;
  updatedAt: string;
}

export interface AgentVisibleToolActivity {
  toolCallId: string;
  name: string;
  label: string;
  argSummary?: string;
  status?: "running" | "done" | "error";
  resultSummary?: string;
  resultPreview?: string;
  durationMs?: number;
  proposalId: string | null;
}

export type AgentTurnBlock =
  | {
      type: "thinking";
      id: string;
      text: string;
    }
  | {
      type: "text";
      id: string;
      text: string;
    }
  | {
      type: "tool";
      id: string;
      toolCallId: string;
      name: string;
      label: string;
      argSummary: string;
      status: "running" | "done" | "error";
      resultSummary?: string;
      resultPreview?: string;
      durationMs?: number;
      proposalId?: string | null;
    }
  | {
      type: "proposal";
      id: string;
      proposalId: string;
    };

export interface AgentComposerAttachmentInput {
  id?: string;
  kind: "image" | "file";
  name: string;
  mimeType: string;
  size: number;
  dataBase64?: string;
  textContent?: string;
  localPath?: string | null;
}

export interface AgentMessageAttachmentView {
  id: string;
  kind: "image" | "file";
  name: string;
  mimeType: string;
  size: number;
  localPath?: string;
  previewUrl?: string;
}

export interface AgentDisplayMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  attachments?: AgentMessageAttachmentView[];
  tools?: AgentVisibleToolActivity[];
  blocks?: AgentTurnBlock[];
  stopReason?: string;
  timestamp: number;
}

export interface AgentThreadUsageStats {
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface AgentCommentThreadSummary {
  id: string;
  docKey: string;
  scopeType: "selection" | "document";
  status: "open" | "resolved";
  title: string;
  anchor: SelectionAnchor | null;
  anchorStatus: "attached" | "detached";
  editPermission: AgentEditPermission;
  thinkingLevel?: AgentThinkingLevel;
  modelSource?: AgentSettingsSource | "";
  modelProvider?: string;
  modelId?: string;
  pendingProposalCount: number;
  isStreaming: boolean;
  usageStats: AgentThreadUsageStats;
  createdAt: string;
  updatedAt: string;
}

export interface AgentCommentThreadDetail extends AgentCommentThreadSummary {
  messages: AgentDisplayMessage[];
  proposals: AgentEditProposal[];
}

export interface AgentDocumentSnapshotInput {
  title: string;
  summary?: string;
  tags: string[];
  body: string;
  docRevision: number;
  bibliography?: string;
  postId?: string | null;
  localFilePath?: string | null;
  siteUrl?: string | null;
}

export type AgentStreamEvent =
  | {
      type: "comment_created";
      docKey: string;
      commentId: string;
      clientRequestId: string | null;
      thread: AgentCommentThreadDetail;
    }
  | { type: "turn_start"; docKey: string; commentId: string; userText: string }
  | {
      type: "steer_queued";
      docKey: string;
      commentId: string;
      steerId: string;
      text: string;
      attachments?: AgentMessageAttachmentView[];
      timestamp: number;
    }
  | {
      type: "steer_injected";
      docKey: string;
      commentId: string;
      steerId: string;
      text: string;
      attachments?: AgentMessageAttachmentView[];
      timestamp: number;
    }
  | { type: "thinking_delta"; docKey: string; commentId: string; delta: string }
  | { type: "text_delta"; docKey: string; commentId: string; delta: string }
  | {
      type: "tool_start";
      docKey: string;
      commentId: string;
      toolCallId: string;
      toolName: string;
      label: string;
      argSummary?: string;
    }
  | {
      type: "tool_end";
      docKey: string;
      commentId: string;
      toolCallId: string;
      toolName: string;
      isError: boolean;
      durationMs?: number;
      resultSummary?: string;
      resultPreview?: string;
    }
  | {
      type: "proposal_created";
      docKey: string;
      commentId: string;
      proposal: AgentEditProposal;
    }
  | {
      type: "edit_approval_request";
      docKey: string;
      commentId: string;
      requestId: string;
      toolCallId: string;
      kind?: "edit" | "bash" | "bibliography";
      toolName?: string;
      command?: string;
      cwd?: string;
      bibAction?: "upsert" | "remove";
      bibtex?: string;
      bibKeys?: string[];
      targetText: string;
      replacement: string;
      rationale: string;
    }
  | {
      type: "edit_approval_resolved";
      docKey: string;
      commentId: string;
      requestId: string;
      approved: boolean;
    }
  | {
      type: "document_edited";
      docKey: string;
      commentId: string;
      toolCallId: string;
      prevBody: string;
      nextBody: string;
      startOffset: number;
      endOffset: number;
      rationale: string;
      appliedInRenderer?: boolean;
    }
  | {
      type: "bibliography_updated";
      docKey: string;
      commentId: string;
      toolCallId: string;
      action: "upsert" | "remove";
      addedKeys: string[];
      updatedKeys: string[];
      removedKeys: string[];
      nextPool: string;
      appliedInRenderer: boolean;
      rationale: string;
    }
  | {
      type: "turn_end";
      docKey: string;
      commentId: string;
      thread: AgentCommentThreadDetail | null;
      aborted?: boolean;
    }
  | { type: "turn_error"; docKey: string; commentId: string; error: string }
  | { type: "comments_changed"; docKey: string }
  | { type: "settings_changed"; settings: AgentSettingsView };

export type UpdateStatus =
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "staging"
  | "ready"
  | "downloaded"
  | "error";

export interface UpdateState {
  status: UpdateStatus;
  currentVersion: string;
  latestVersion: string | null;
  releaseName: string | null;
  releaseNotes: string | null;
  releaseUrl: string;
  publishedAt: string | null;
  asset: { name: string; size: number } | null;
  progress: { received: number; total: number } | null;
  filePath: string | null;
  canAutoInstall?: boolean;
  background?: boolean;
  error: string | null;
  checkedAt: string | null;
}

export interface StudioApi {
  getPreferences: () => Promise<StudioPreferencesView>;
  setTheme: (theme: ThemePreference) => Promise<StudioPreferencesView>;
  setLocale?: (locale: LocalePreference) => Promise<StudioPreferencesView>;
  getConfig: () => Promise<StudioConfigView>;
  probeSite: (url: string) => Promise<{ ok: boolean; baseUrl: string }>;
  loginWithPassword: (payload: {
    url: string;
    username: string;
    password: string;
    alias?: string | null;
  }) => Promise<{
    ok: boolean;
    siteUrl: string;
    postCount: number | null;
    config: StudioConfigView;
  }>;
  loginWithToken: (payload: {
    url: string;
    token: string;
    alias?: string | null;
  }) => Promise<{
    ok: boolean;
    siteUrl: string;
    postCount: number | null;
    config: StudioConfigView;
  }>;
  loginWechatOpenApi: (payload: {
    appId: string;
    appSecret: string;
    proxyUrl?: string | null;
    alias?: string | null;
    defaultAuthor?: string | null;
    defaultTheme?: WechatThemeId | null;
  }) => Promise<{
    ok: boolean;
    siteUrl: string;
    postCount: number | null;
    config: StudioConfigView;
  }>;
  loginWechatWeb: (payload?: {
    siteUrl?: string | null;
    alias?: string | null;
    defaultAuthor?: string | null;
    defaultTheme?: WechatThemeId | null;
  }) => Promise<
    | {
        ok: true;
        siteUrl: string;
        postCount: number | null;
        config: StudioConfigView;
      }
    | { ok: false; cancelled: true }
  >;
  updateWechatSite: (payload: {
    siteUrl: string;
    defaultAuthor?: string | null;
    defaultTheme?: WechatThemeId | null;
    defaultCoverImage?: string | null;
    defaultPreviewWxname?: string | null;
    proxyUrl?: string | null;
    needOpenComment?: boolean;
    onlyFansCanComment?: boolean;
    autoSyncDraft?: boolean;
  }) => Promise<{ ok: boolean; config: StudioConfigView }>;
  getWechatQuota: (siteUrl: string) => Promise<WechatQuotaView>;
  syncWechatDrafts: (
    payload: SyncWechatDraftsPayload,
  ) => Promise<SyncWechatDraftsResult>;
  listWechatBundles?: (
    siteUrl?: string | null,
  ) => Promise<{ ok: boolean; bundles: WechatBundleRecord[]; error?: string }>;
  saveWechatBundle?: (payload: {
    bundleId?: string | null;
    siteUrl: string;
    label?: string;
    status?: WechatBundleStatus;
    remoteMediaId?: string;
    items: WechatBundleSlot[];
  }) => Promise<{ ok: boolean; bundle?: WechatBundleRecord; error?: string }>;
  deleteLocalWechatBundle?: (payload: {
    bundleId: string;
    deleteRemoteDraft?: boolean;
  }) => Promise<{ ok: boolean; bundleId?: string; error?: string }>;
  pushWechatBundle?: (
    payload: WechatBundlePushPayload,
  ) => Promise<WechatBundlePushResult>;
  previewWechatDraft?: (payload: {
    siteUrl: string;
    mediaId: string;
    wxname?: string;
    openid?: string;
    saveDefaultWxname?: boolean;
  }) => Promise<{ ok: boolean; msgId?: string; target?: string; error?: string }>;
  listWechatTags?: (
    siteUrl: string,
  ) => Promise<{ ok: boolean; tags: WechatUserTag[]; error?: string }>;
  getWechatMassStatus?: (payload: {
    siteUrl: string;
    msgId: string;
    bundleId?: string;
  }) => Promise<{
    ok: boolean;
    msgId?: string;
    msgStatus?: string;
    bundle?: WechatBundleRecord;
    error?: string;
  }>;
  deleteWechatRemotePublished?: (payload: {
    siteUrl: string;
    mode: "mass" | "freepublish";
    msgId?: string;
    articleId?: string;
    articleIndex?: number | null;
    bundleId?: string;
  }) => Promise<{
    ok: boolean;
    bundle?: WechatBundleRecord;
    error?: string;
  }>;
  listWechatImageMaterials?: (payload: {
    siteUrl: string;
    offset?: number;
    count?: number;
  }) => Promise<{
    ok: boolean;
    totalCount: number;
    itemCount: number;
    items: WechatImageMaterial[];
    error?: string;
  }>;
  getWechatStats?: (payload: {
    siteUrl: string;
    beginDate: string;
    endDate?: string;
    kind?: "total" | "summary" | "read" | "share";
  }) => Promise<{
    ok: boolean;
    kind?: string;
    beginDate?: string;
    endDate?: string;
    list: Array<Record<string, unknown>>;
    error?: string;
  }>;
  linkWechatRemoteArticle?: (payload: {
    siteUrl: string;
    remotePostId: string;
    docId: string;
  }) => Promise<{
    ok: boolean;
    docId?: string;
    siteUrl?: string;
    postId?: string;
    error?: string;
  }>;
  pickWechatCoverImage: (payload?: {
    localFilePath?: string | null;
  }) => Promise<
    | { ok: true; coverImage: string; previewUrl: string }
    | { ok: false; cancelled: true }
  >;
  getWechatPostMeta: (payload: {
    docId?: string | null;
    localFilePath?: string | null;
  }) => Promise<{ ok: boolean; wechatMeta: PostWechatMeta | null }>;
  saveWechatPostMeta: (payload: {
    docId?: string | null;
    localFilePath?: string | null;
    wechatMeta: PostWechatMeta | null;
  }) => Promise<{
    ok: boolean;
    docId: string | null;
    wechatMeta: PostWechatMeta | null;
  }>;
  logout: (url?: string) => Promise<StudioConfigView>;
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
    offline?: boolean;
    authRequired?: boolean;
    error?: string;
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

  listPosts: (options?: { localOnly?: boolean }) => Promise<{
    items: StudioPostItem[];
    localOnly?: boolean;
    remoteOk: boolean;
    authenticated: boolean;
    authInvalid?: boolean;
    remoteError: string | null;
    siteStatuses: StudioSiteStatus[];
    workspaceDir: string;
  }>;
  getPost: (
    payload: string | { siteUrl?: string | null; id: string },
  ) => Promise<StudioPostItem | null>;
  publishMulti: (payload: PublishMultiPayload) => Promise<PublishMultiResult>;
  setPostTargets: (payload: {
    docId?: string | null;
    localFilePath?: string | null;
    targetSites: string[];
    existingBindings?: ExistingPostBindingInput[];
  }) => Promise<{
    docId: string;
    localFilePath: string | null;
    targetSites: string[];
  }>;
  bindPostSite: (payload: BindPostSitePayload) => Promise<BindPostSiteResult>;
  unbindPostSite: (payload: UnbindPostSitePayload) => Promise<UnbindPostSiteResult>;
  saveDraftMulti: (
    payload: SaveDraftMultiPayload,
  ) => Promise<SaveDraftMultiResult>;
  discardDraftMulti: (payload: {
    docId?: string | null;
    localFilePath?: string | null;
    bindings: Array<{ siteUrl: string; postId: string }>;
  }) => Promise<{
    ok: boolean;
    post?: StudioPostItem;
    localFilePath?: string | null;
    errors?: Array<{ siteUrl: string; error: string }>;
  }>;
  archiveMulti: (payload: {
    docId?: string | null;
    localFilePath?: string | null;
    bindings: Array<{ siteUrl: string; postId: string }>;
  }) => Promise<{
    ok: boolean;
    errors?: Array<{ siteUrl: string; error: string }>;
  }>;
  saveRemotePost: (payload: {
    siteUrl?: string | null;
    id?: string;
    title: string;
    summary?: string;
    body: string;
    status: PostStatus;
    excludeFromRss?: boolean;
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
    siteUrl?: string | null;
    id: string;
    title: string;
    summary?: string;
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
    siteUrl?: string | null;
    id: string;
    localFilePath?: string | null;
  }) => Promise<{ post: StudioPostItem; localFilePath: string }>;
  archivePost: (
    payload:
      | string
      | { siteUrl?: string | null; id: string; localFilePath?: string | null },
  ) => Promise<{ ok: boolean; id: string; status: string }>;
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
    docId?: string | null;
    targetSites?: string[];
    existingBindings?: ExistingPostBindingInput[];
    post: {
      id?: string;
      slug?: string;
      title: string;
      summary: string;
      body: string;
      status: PostStatus;
      excludeFromRss?: boolean;
      tags: string[];
      publishedAt: string | null;
      bibliography?: string | null;
      citationStyle?: CitationStyle | null;
      sourceLocale?: string;
      translationStatus?: string;
      updatedAt?: string;
    };
  }) => Promise<{ filePath: string; id?: string | null; docId?: string | null }>;
  deleteLocalFile: (filePath: string) => Promise<{ ok: boolean }>;
  uploadImageBytes: (payload: {
    bytes: Uint8Array;
    filename: string;
    siteUrl?: string | null;
    localFilePath?: string | null;
  }) => Promise<{ url: string; offline?: boolean; stagedLocal?: boolean }>;
  setActiveDraft: (draft: ActiveDraftMirror | null) => Promise<{ ok: boolean }>;
  openExternal: (url: string) => Promise<{ ok: boolean }>;
  exportSaveFile?: (payload: {
    defaultFilename: string;
    filters: Array<{ name: string; extensions: string[] }>;
    data: string;
    encoding?: "utf8" | "base64";
  }) => Promise<{
    ok: boolean;
    canceled?: boolean;
    filePath?: string;
    byteLength?: number;
  }>;
  exportRenderLongImage?: (payload: {
    html: string;
    width: number;
    scale: 1 | 2;
    mode: "save" | "clipboard";
    defaultFilename?: string;
  }) => Promise<{
    ok: boolean;
    canceled?: boolean;
    filePath?: string;
    width?: number;
    height?: number;
    byteLength?: number;
  }>;
  exportRenderCards?: (payload: {
    html: string;
    baseName: string;
    cardWidth: number;
    scale: 1 | 2;
  }) => Promise<{
    ok: boolean;
    canceled?: boolean;
    dirPath?: string;
    filePaths?: string[];
    count?: number;
  }>;
  exportRenderPdf?: (payload: {
    html: string;
    defaultFilename: string;
    pageSize: "A4" | "Letter";
    margins: { top: number; bottom: number; left: number; right: number };
    showPageNumbers: boolean;
    footerText?: string;
  }) => Promise<{
    ok: boolean;
    canceled?: boolean;
    filePath?: string;
    byteLength?: number;
  }>;
  exportFetchImageDataUrl?: (payload: {
    url: string;
    localFilePath?: string | null;
  }) => Promise<{ ok: boolean; dataUrl?: string; mime?: string }>;
  exportRevealPath?: (targetPath: string) => Promise<{ ok: boolean }>;
  getUpdateState: () => Promise<UpdateState>;
  checkForUpdates: () => Promise<UpdateState>;
  downloadUpdate: () => Promise<UpdateState>;
  installUpdate?: () => Promise<UpdateState>;
  cancelUpdateDownload: () => Promise<UpdateState>;
  revealUpdateDownload: () => Promise<UpdateState>;
  writeRichClipboard?: (payload: {
    html: string;
    text: string;
    expectedPlainText?: string;
    pngBase64?: string | null;
  }) => Promise<{ ok: boolean; skipped?: boolean }>;

  listComments: (query?: {
    page?: number;
    status?: string;
    siteUrl?: string | null;
  }) => Promise<{
    items: CommentItem[];
    mode: "pending" | "all";
    pendingCount?: number;
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    siteErrors?: Array<{
      siteUrl: string;
      siteName: string;
      error: string;
      authInvalid?: boolean;
    }>;
  }>;
  moderateComment: (
    id: string,
    payload: { status: string; reply?: string; siteUrl?: string },
  ) => Promise<{
    ok: boolean;
    status: string;
    replied: boolean;
    cascadedCount?: number;
    addedRules?: { kind: string; value: string }[];
  }>;

  listLinks: (siteUrl?: string | null) => Promise<{
    ok: boolean;
    items: LinkItem[];
    offline?: boolean;
    authRequired?: boolean;
    error?: string;
  }>;
  saveLink: (payload: {
    siteUrl?: string | null;
    id?: string;
    payload: Record<string, unknown>;
  }) => Promise<LinkItem>;
  deleteLink: (
    payload: string | { siteUrl?: string | null; id: string },
  ) => Promise<{ ok: boolean }>;

  listEditHistory: (payload: {
    docKey: string;
    localFilePath?: string | null;
    siteUrl?: string | null;
  }) => Promise<EditHistoryEntry[]>;
  recordEditHistory: (payload: {
    docKey: string;
    localFilePath?: string | null;
    siteUrl?: string | null;
    entry: EditHistoryInput;
  }) => Promise<EditHistoryEntry[]>;
  migrateEditHistory: (payload: {
    fromKey: string;
    toKey: string;
    localFilePath?: string | null;
    siteUrl?: string | null;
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
    siteUrl?: string | null;
  }) => Promise<ZoteroCollectionBinding | null>;
  setZoteroBinding: (payload: {
    postId?: string | null;
    localFilePath?: string | null;
    siteUrl?: string | null;
    binding: ZoteroCollectionBinding;
  }) => Promise<ZoteroCollectionBinding>;
  clearZoteroBinding: (payload: {
    postId?: string | null;
    localFilePath?: string | null;
    siteUrl?: string | null;
  }) => Promise<{ ok: boolean }>;
  migrateZoteroBinding: (payload: {
    fromLocalFilePath?: string | null;
    toPostId?: string | null;
    siteUrl?: string | null;
  }) => Promise<ZoteroCollectionBinding | null>;

  getBibPool: (payload: {
    postId?: string | null;
    localFilePath?: string | null;
    siteUrl?: string | null;
  }) => Promise<string>;
  setBibPool: (payload: {
    postId?: string | null;
    localFilePath?: string | null;
    siteUrl?: string | null;
    bibtex: string;
  }) => Promise<void>;
  clearBibPool: (payload: {
    postId?: string | null;
    localFilePath?: string | null;
    siteUrl?: string | null;
  }) => Promise<{ ok: boolean }>;
  migrateBibPool: (payload: {
    fromLocalFilePath?: string | null;
    toPostId?: string | null;
    siteUrl?: string | null;
  }) => Promise<boolean>;

  getAgentSettings: () => Promise<AgentSettingsView>;
  saveAgentSettings: (payload: AgentSettingsInput) => Promise<AgentSettingsView>;
  testAgentSettings: (
    payload?: AgentSettingsInput,
  ) => Promise<{ ok: boolean; model?: string; provider?: string; error?: string }>;
  listAgentRemoteModels: (
    payload?: AgentSettingsInput,
  ) => Promise<{ ok: boolean; models?: string[]; error?: string }>;
  listAgentComments: (payload: {
    docKey: string;
    localFilePath?: string | null;
    siteUrl?: string | null;
    currentMarkdown?: string;
  }) => Promise<AgentCommentThreadSummary[]>;
  getAgentComment: (payload: {
    docKey: string;
    localFilePath?: string | null;
    siteUrl?: string | null;
    commentId: string;
    currentMarkdown?: string;
  }) => Promise<AgentCommentThreadDetail | null>;
  createAgentComment: (payload: {
    docKey: string;
    scopeType: "selection" | "document";
    anchor?: SelectionAnchor | null;
    editPermission?: AgentEditPermission;
    thinkingLevel?: AgentThinkingLevel;
    modelProvider?: string;
    modelId?: string;
    prompt: string;
    attachments?: AgentComposerAttachmentInput[];
    clientRequestId?: string;
    document: AgentDocumentSnapshotInput;
  }) => Promise<AgentCommentThreadDetail>;
  replyAgentComment: (payload: {
    docKey: string;
    commentId: string;
    prompt: string;
    attachments?: AgentComposerAttachmentInput[];
    document: AgentDocumentSnapshotInput;
  }) => Promise<AgentCommentThreadDetail>;
  steerAgentComment: (payload: {
    docKey: string;
    commentId: string;
    prompt: string;
    attachments?: AgentComposerAttachmentInput[];
    document: AgentDocumentSnapshotInput;
  }) => Promise<
    | { ok: true; status: "queued"; steerId: string }
    | { ok: false; status: "not_running" }
  >;
  abortAgentTurn: (payload: { commentId: string }) => Promise<{ ok: boolean }>;
  resolveAgentComment: (payload: {
    docKey: string;
    localFilePath?: string | null;
    siteUrl?: string | null;
    commentId: string;
    resolved?: boolean;
    document?: AgentDocumentSnapshotInput;
  }) => Promise<AgentCommentThreadSummary | null>;
  updateAgentCommentPermission: (payload: {
    docKey: string;
    localFilePath?: string | null;
    siteUrl?: string | null;
    commentId: string;
    editPermission?: AgentEditPermission;
    thinkingLevel?: AgentThinkingLevel;
    modelProvider?: string;
    modelId?: string;
  }) => Promise<AgentCommentThreadSummary | null>;
  deleteAgentComment: (payload: {
    docKey: string;
    localFilePath?: string | null;
    siteUrl?: string | null;
    commentId: string;
  }) => Promise<{ ok: boolean }>;
  updateAgentProposalStatus: (payload: {
    docKey: string;
    localFilePath?: string | null;
    siteUrl?: string | null;
    commentId: string;
    proposalId: string;
    status: "pending" | "accepted" | "rejected" | "outdated";
    appliedEdit?: {
      prevBody: string;
      nextBody: string;
      startOffset: number;
      endOffset: number;
      replacement?: string;
    };
  }) => Promise<AgentEditProposal | null>;
  updateAgentCommentAnchors: (payload: {
    docKey: string;
    localFilePath?: string | null;
    siteUrl?: string | null;
    updates: Array<{
      commentId: string;
      anchor: SelectionAnchor;
      anchorStatus?: "attached" | "detached";
    }>;
  }) => Promise<{ ok: boolean; updatedCount: number }>;
  rebaseAgentCommentAnchors?: (payload: {
    docKey: string;
    localFilePath?: string | null;
    siteUrl?: string | null;
    prevBody: string;
    nextBody: string;
    startOffset?: number;
    endOffset?: number;
    replacement?: string;
  }) => Promise<{ ok: boolean; updatedCount: number }>;
  respondAgentEditApproval: (payload: {
    requestId: string;
    approved: boolean;
    alwaysAllow?: boolean;
    reason?: string;
  }) => Promise<{ ok: boolean }>;
  migrateAgentDoc: (payload: {
    fromKey: string;
    toKey: string;
    localFilePath?: string | null;
    siteUrl?: string | null;
  }) => Promise<{ ok: boolean }>;
  syncAgentLiveDocument?: (payload: {
    docKey: string;
    document: AgentDocumentSnapshotInput;
  }) => Promise<{ ok: boolean; updated: number }>;
  getPathForFile?: (file: File) => string;

  onConfigChanged: (cb: (config: StudioConfigView) => void) => () => void;
  onThemeUpdated: (cb: (prefs: StudioPreferencesView) => void) => () => void;
  onPreferencesUpdated?: (
    cb: (prefs: StudioPreferencesView) => void,
  ) => () => void;
  onWorkspaceChanged: (
    cb: (payload: { type: string; filePath: string; filename: string }) => void,
  ) => () => void;
  onBridgeDraftPatch: (
    cb: (patch: Record<string, unknown>) => void,
  ) => () => void;
  onBridgeRefresh: (cb: (payload: { at: string }) => void) => () => void;
  onMenuCommand: (cb: (command: string) => void) => () => void;
  onAgentEvent: (cb: (event: AgentStreamEvent) => void) => () => void;
  onUpdateState: (cb: (state: UpdateState) => void) => () => void;
  onEnrichmentUpdated?: (cb: (event: EnrichmentUpdateEvent) => void) => () => void;
  onAgentGetLiveDoc?: (
    cb: (payload: { docKey: string }) => unknown | Promise<unknown>,
  ) => () => void;
  onAgentApplyLiveEdit?: (
    cb: (payload: {
      docKey: string;
      commentId: string;
      toolCallId: string;
      targetText: string;
      replacement: string;
      contextBefore?: string | null;
      contextAfter?: string | null;
      rationale: string;
    }) => unknown | Promise<unknown>,
  ) => () => void;
  onAgentApplyLiveBib?: (
    cb: (payload: {
      docKey: string;
      commentId: string;
      toolCallId: string;
      action: "upsert" | "remove";
      bibtex?: string;
      keys?: string[];
      rationale: string;
    }) => unknown | Promise<unknown>,
  ) => () => void;
  onBridgeApplyDraftPatch?: (
    cb: (patch: Record<string, unknown>) => unknown | Promise<unknown>,
  ) => () => void;
  onBridgeRefreshRequest?: (
    cb: (payload: { at: string }) => unknown | Promise<unknown>,
  ) => () => void;
  onFlushBeforeClose: (cb: () => Promise<void> | void) => () => void;
}

export interface EnrichmentUpdateEvent {
  type: "running" | "synced" | "failed" | "unconfigured";
  docId: string;
  localFilePath?: string | null;
  summary?: string;
  previousSummary?: string;
  summarySource?: "author" | "ai";
  sourceLocale?: Locale;
  translations?: Partial<Record<Locale, PostTranslation>>;
  bindings?: Record<
    string,
    {
      postId: string;
      slug?: string;
      publicPath?: string;
      updatedAt?: string;
    }
  >;
  updatedSites?: string[];
  error?: string;
}

declare global {
  interface Window {
    studio: StudioApi;
  }
}
