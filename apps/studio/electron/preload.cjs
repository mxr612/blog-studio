const { contextBridge, ipcRenderer, webUtils } = require("electron");

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

function registerRequestHandler(reqChannel, resChannel) {
  let activeHandler = null;
  ipcRenderer.on(reqChannel, async (_event, payload) => {
    const requestId = payload?.requestId;
    if (!activeHandler) {
      ipcRenderer.send(resChannel, { requestId, handled: false });
      return;
    }
    try {
      const result = await activeHandler(payload?.data);
      ipcRenderer.send(resChannel, { requestId, handled: true, result });
    } catch (error) {
      ipcRenderer.send(resChannel, {
        requestId,
        handled: true,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
  return (callback) => {
    activeHandler = callback;
    return () => {
      if (activeHandler === callback) {
        activeHandler = null;
      }
    };
  };
}

const onAgentGetLiveDoc = registerRequestHandler(
  "agent:get-live-doc",
  "agent:get-live-doc-result",
);
const onAgentApplyLiveEdit = registerRequestHandler(
  "agent:apply-live-edit",
  "agent:apply-live-edit-result",
);
const onAgentApplyLiveBib = registerRequestHandler(
  "agent:apply-live-bib",
  "agent:apply-live-bib-result",
);
const onBridgeApplyDraftPatch = registerRequestHandler(
  "bridge:apply-draft-patch",
  "bridge:apply-draft-patch-result",
);
const onBridgeRefreshRequest = registerRequestHandler(
  "bridge:refresh-request",
  "bridge:refresh-result",
);

const flushBeforeCloseHandlers = new Set();
async function runFlushHandlers() {
  await Promise.allSettled(
    [...flushBeforeCloseHandlers].map((handler) => handler()),
  );
}
ipcRenderer.on("app:flush-before-close", async () => {
  await runFlushHandlers();
  ipcRenderer.send("app:flushed");
});
ipcRenderer.on("app:flush-edits", async (_event, payload) => {
  await runFlushHandlers();
  ipcRenderer.send("app:edits-flushed", {
    requestId: payload?.requestId,
  });
});

contextBridge.exposeInMainWorld("studio", {
  // Preferences, Theme & Locale
  getPreferences: () => ipcRenderer.invoke("prefs:get"),
  setTheme: (theme) => ipcRenderer.invoke("prefs:setTheme", theme),
  setLocale: (locale) => ipcRenderer.invoke("prefs:setLocale", locale),

  // Config & Connection
  getConfig: () => ipcRenderer.invoke("config:get"),
  probeSite: (url) => ipcRenderer.invoke("config:probeSite", url),
  loginWithPassword: (payload) =>
    ipcRenderer.invoke("config:loginWithPassword", payload),
  loginWithToken: (payload) =>
    ipcRenderer.invoke("config:loginWithToken", payload),
  loginWechatOpenApi: (payload) =>
    ipcRenderer.invoke("config:loginWechatOpenApi", payload),
  loginWechatWeb: (payload) =>
    ipcRenderer.invoke("config:loginWechatWeb", payload),
  updateWechatSite: (payload) =>
    ipcRenderer.invoke("config:updateWechatSite", payload),
  pickWechatCoverImage: (payload) =>
    ipcRenderer.invoke("wechat:pickCoverImage", payload),
  getWechatPostMeta: (payload) =>
    ipcRenderer.invoke("wechat:getPostMeta", payload),
  saveWechatPostMeta: (payload) =>
    ipcRenderer.invoke("wechat:savePostMeta", payload),
  getWechatQuota: (siteUrl) =>
    ipcRenderer.invoke("wechat:getQuota", siteUrl),
  syncWechatDrafts: (payload) =>
    ipcRenderer.invoke("wechat:syncDrafts", payload),
  listWechatBundles: (siteUrl) =>
    ipcRenderer.invoke("wechat:listBundles", siteUrl),
  saveWechatBundle: (payload) =>
    ipcRenderer.invoke("wechat:saveBundle", payload),
  deleteLocalWechatBundle: (payload) =>
    ipcRenderer.invoke("wechat:deleteLocalBundle", payload),
  pushWechatBundle: (payload) =>
    ipcRenderer.invoke("wechat:pushBundle", payload),
  previewWechatDraft: (payload) =>
    ipcRenderer.invoke("wechat:previewDraft", payload),
  listWechatTags: (siteUrl) =>
    ipcRenderer.invoke("wechat:listTags", siteUrl),
  getWechatMassStatus: (payload) =>
    ipcRenderer.invoke("wechat:getMassStatus", payload),
  deleteWechatRemotePublished: (payload) =>
    ipcRenderer.invoke("wechat:deleteRemotePublished", payload),
  listWechatImageMaterials: (payload) =>
    ipcRenderer.invoke("wechat:listImageMaterials", payload),
  getWechatStats: (payload) =>
    ipcRenderer.invoke("wechat:getStats", payload),
  linkWechatRemoteArticle: (payload) =>
    ipcRenderer.invoke("wechat:linkRemoteArticle", payload),
  logout: (url) => ipcRenderer.invoke("config:logout", url),
  renameSite: (payload) => ipcRenderer.invoke("config:renameSite", payload),
  testConnection: (url) => ipcRenderer.invoke("config:testConnection", url),
  getBridgeStatus: () => ipcRenderer.invoke("bridge:status"),
  getInstallStatus: () => ipcRenderer.invoke("install:status"),
  installCli: (options) => ipcRenderer.invoke("install:cli", options),
  installSkill: (options) => ipcRenderer.invoke("install:skill", options),

  // Posts & Local Workspace
  listPosts: (options) => ipcRenderer.invoke("posts:list", options),
  getPost: (payload) => ipcRenderer.invoke("posts:get", payload),
  publishMulti: (payload) => ipcRenderer.invoke("posts:publishMulti", payload),
  setPostTargets: (payload) => ipcRenderer.invoke("posts:setTargets", payload),
  bindPostSite: (payload) => ipcRenderer.invoke("posts:bindSite", payload),
  unbindPostSite: (payload) => ipcRenderer.invoke("posts:unbindSite", payload),
  saveDraftMulti: (payload) => ipcRenderer.invoke("posts:saveDraftMulti", payload),
  discardDraftMulti: (payload) =>
    ipcRenderer.invoke("posts:discardDraftMulti", payload),
  archiveMulti: (payload) => ipcRenderer.invoke("posts:archiveMulti", payload),
  saveRemotePost: (payload) => ipcRenderer.invoke("posts:saveRemote", payload),
  savePostDraft: (payload) => ipcRenderer.invoke("posts:saveDraft", payload),
  discardPostDraft: (payload) =>
    ipcRenderer.invoke("posts:discardDraft", payload),
  archivePost: (payload) => ipcRenderer.invoke("posts:archive", payload),
  readLocalFile: (filePath) => ipcRenderer.invoke("posts:readLocal", filePath),
  saveLocalFile: (payload) => ipcRenderer.invoke("posts:saveLocal", payload),
  deleteLocalFile: (filePath) =>
    ipcRenderer.invoke("posts:deleteLocal", filePath),
  uploadImageBytes: (payload) =>
    ipcRenderer.invoke("posts:uploadImageBytes", payload),
  setActiveDraft: (draft) => ipcRenderer.invoke("bridge:setActiveDraft", draft),
  openExternal: (url) => ipcRenderer.invoke("shell:openExternal", url),
  getUpdateState: () => ipcRenderer.invoke("update:getState"),
  checkForUpdates: () => ipcRenderer.invoke("update:check"),
  downloadUpdate: () => ipcRenderer.invoke("update:download"),
  installUpdate: () => ipcRenderer.invoke("update:install"),
  cancelUpdateDownload: () => ipcRenderer.invoke("update:cancel"),
  revealUpdateDownload: () => ipcRenderer.invoke("update:reveal"),
  writeRichClipboard: (payload) =>
    ipcRenderer.invoke("clipboard:writeRich", payload),

  // Comments & Links
  listComments: (query) => ipcRenderer.invoke("comments:list", query),
  moderateComment: (id, payload) =>
    ipcRenderer.invoke("comments:moderate", { id, payload }),
  listLinks: (siteUrl) => ipcRenderer.invoke("links:list", siteUrl),
  saveLink: (payload) => ipcRenderer.invoke("links:save", payload),
  deleteLink: (payload) => ipcRenderer.invoke("links:delete", payload),

  // Local-only edit history (never synced)
  listEditHistory: (payload) => ipcRenderer.invoke("history:list", payload),
  recordEditHistory: (payload) => ipcRenderer.invoke("history:record", payload),
  migrateEditHistory: (payload) =>
    ipcRenderer.invoke("history:migrate", payload),

  // Zotero local port integration
  listZoteroCollections: (payload) =>
    ipcRenderer.invoke("zotero:listCollections", payload),
  syncZoteroCollection: (payload) =>
    ipcRenderer.invoke("zotero:syncCollection", payload),
  getZoteroBinding: (payload) => ipcRenderer.invoke("zotero:getBinding", payload),
  setZoteroBinding: (payload) => ipcRenderer.invoke("zotero:setBinding", payload),
  clearZoteroBinding: (payload) =>
    ipcRenderer.invoke("zotero:clearBinding", payload),
  migrateZoteroBinding: (payload) =>
    ipcRenderer.invoke("zotero:migrateBinding", payload),

  // Local-only candidate bibliography pools
  getBibPool: (payload) => ipcRenderer.invoke("bib:getPool", payload),
  setBibPool: (payload) => ipcRenderer.invoke("bib:setPool", payload),
  clearBibPool: (payload) => ipcRenderer.invoke("bib:clearPool", payload),
  migrateBibPool: (payload) => ipcRenderer.invoke("bib:migratePool", payload),

  // Built-in Pi Writing Agent
  getAgentSettings: () => ipcRenderer.invoke("agent:getSettings"),
  saveAgentSettings: (payload) => ipcRenderer.invoke("agent:saveSettings", payload),
  testAgentSettings: (payload) => ipcRenderer.invoke("agent:testSettings", payload),
  listAgentRemoteModels: (payload) =>
    ipcRenderer.invoke("agent:listRemoteModels", payload),
  listAgentComments: (payload) => ipcRenderer.invoke("agent:listComments", payload),
  getAgentComment: (payload) => ipcRenderer.invoke("agent:getComment", payload),
  createAgentComment: (payload) =>
    ipcRenderer.invoke("agent:createComment", payload),
  replyAgentComment: (payload) => ipcRenderer.invoke("agent:replyComment", payload),
  steerAgentComment: (payload) => ipcRenderer.invoke("agent:steerComment", payload),
  abortAgentTurn: (payload) => ipcRenderer.invoke("agent:abortTurn", payload),
  resolveAgentComment: (payload) =>
    ipcRenderer.invoke("agent:resolveComment", payload),
  updateAgentCommentPermission: (payload) =>
    ipcRenderer.invoke("agent:updateCommentPermission", payload),
  deleteAgentComment: (payload) =>
    ipcRenderer.invoke("agent:deleteComment", payload),
  updateAgentProposalStatus: (payload) =>
    ipcRenderer.invoke("agent:updateProposalStatus", payload),
  updateAgentCommentAnchors: (payload) =>
    ipcRenderer.invoke("agent:updateCommentAnchors", payload),
  rebaseAgentCommentAnchors: (payload) =>
    ipcRenderer.invoke("agent:rebaseCommentAnchors", payload),
  respondAgentEditApproval: (payload) =>
    ipcRenderer.invoke("agent:respondEditApproval", payload),
  migrateAgentDoc: (payload) => ipcRenderer.invoke("agent:migrateDoc", payload),
  syncAgentLiveDocument: (payload) =>
    ipcRenderer.invoke("agent:syncLiveDocument", payload),
  exportSaveFile: (payload) => ipcRenderer.invoke("export:saveFile", payload),
  exportRenderLongImage: (payload) =>
    ipcRenderer.invoke("export:renderLongImage", payload),
  exportRenderCards: (payload) =>
    ipcRenderer.invoke("export:renderCards", payload),
  exportRenderPdf: (payload) => ipcRenderer.invoke("export:renderPdf", payload),
  exportFetchImageDataUrl: (payload) =>
    ipcRenderer.invoke("export:fetchImageDataUrl", payload),
  exportRevealPath: (targetPath) =>
    ipcRenderer.invoke("export:revealPath", targetPath),
  getPathForFile: (file) => {
    try {
      return typeof webUtils?.getPathForFile === "function"
        ? webUtils.getPathForFile(file) || ""
        : "";
    } catch {
      return "";
    }
  },

  // Push events from main process
  onConfigChanged: (cb) => subscribe("config:changed", cb),
  onThemeUpdated: (cb) => subscribe("theme:updated", cb),
  onPreferencesUpdated: (cb) => subscribe("prefs:updated", cb),
  onWorkspaceChanged: (cb) => subscribe("workspace:changed", cb),
  onBridgeDraftPatch: (cb) => subscribe("bridge:draft-patch", cb),
  onBridgeRefresh: (cb) => subscribe("bridge:refresh", cb),
  onMenuCommand: (cb) => subscribe("menu:command", cb),
  onAgentEvent: (cb) => subscribe("agent:event", cb),
  onUpdateState: (cb) => subscribe("update:state", cb),
  onEnrichmentUpdated: (cb) => subscribe("posts:enrichmentUpdated", cb),
  onAgentGetLiveDoc,
  onAgentApplyLiveEdit,
  onAgentApplyLiveBib,
  onBridgeApplyDraftPatch,
  onBridgeRefreshRequest,
  /** Run (and await) `cb` before the window closes, e.g. to flush saves. */
  onFlushBeforeClose: (cb) => {
    flushBeforeCloseHandlers.add(cb);
    return () => flushBeforeCloseHandlers.delete(cb);
  },
});
