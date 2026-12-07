const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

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
  // Preferences & Theme
  getPreferences: () => ipcRenderer.invoke("prefs:get"),
  setTheme: (theme) => ipcRenderer.invoke("prefs:setTheme", theme),

  // Config & Connection
  getConfig: () => ipcRenderer.invoke("config:get"),
  probeSite: (url) => ipcRenderer.invoke("config:probeSite", url),
  loginWithPassword: (payload) =>
    ipcRenderer.invoke("config:loginWithPassword", payload),
  loginWithToken: (payload) =>
    ipcRenderer.invoke("config:loginWithToken", payload),
  logout: (url) => ipcRenderer.invoke("config:logout", url),
  switchSite: (url) => ipcRenderer.invoke("config:switchSite", url),
  renameSite: (payload) => ipcRenderer.invoke("config:renameSite", payload),
  testConnection: (url) => ipcRenderer.invoke("config:testConnection", url),
  getBridgeStatus: () => ipcRenderer.invoke("bridge:status"),
  getInstallStatus: () => ipcRenderer.invoke("install:status"),
  installCli: (options) => ipcRenderer.invoke("install:cli", options),
  installSkill: (options) => ipcRenderer.invoke("install:skill", options),

  // Posts & Local Workspace
  listPosts: () => ipcRenderer.invoke("posts:list"),
  getPost: (id) => ipcRenderer.invoke("posts:get", id),
  saveRemotePost: (payload) => ipcRenderer.invoke("posts:saveRemote", payload),
  savePostDraft: (payload) => ipcRenderer.invoke("posts:saveDraft", payload),
  discardPostDraft: (payload) =>
    ipcRenderer.invoke("posts:discardDraft", payload),
  archivePost: (payload) => ipcRenderer.invoke("posts:archive", payload),
  translatePost: (id) => ipcRenderer.invoke("posts:translate", id),
  summarizePost: (id) => ipcRenderer.invoke("posts:summarize", id),
  readLocalFile: (filePath) => ipcRenderer.invoke("posts:readLocal", filePath),
  saveLocalFile: (payload) => ipcRenderer.invoke("posts:saveLocal", payload),
  deleteLocalFile: (filePath) =>
    ipcRenderer.invoke("posts:deleteLocal", filePath),
  uploadImageBytes: (payload) =>
    ipcRenderer.invoke("posts:uploadImageBytes", payload),
  setActiveDraft: (draft) => ipcRenderer.invoke("bridge:setActiveDraft", draft),
  openExternal: (url) => ipcRenderer.invoke("shell:openExternal", url),

  // Comments & Links
  listComments: (query) => ipcRenderer.invoke("comments:list", query),
  moderateComment: (id, payload) =>
    ipcRenderer.invoke("comments:moderate", { id, payload }),
  listLinks: () => ipcRenderer.invoke("links:list"),
  saveLink: (payload) => ipcRenderer.invoke("links:save", payload),
  deleteLink: (id) => ipcRenderer.invoke("links:delete", id),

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

  // Push events from main process
  onConfigChanged: (cb) => subscribe("config:changed", cb),
  onThemeUpdated: (cb) => subscribe("theme:updated", cb),
  onWorkspaceChanged: (cb) => subscribe("workspace:changed", cb),
  onBridgeDraftPatch: (cb) => subscribe("bridge:draft-patch", cb),
  onBridgeRefresh: (cb) => subscribe("bridge:refresh", cb),
  onMenuCommand: (cb) => subscribe("menu:command", cb),
  /** Run (and await) `cb` before the window closes, e.g. to flush saves. */
  onFlushBeforeClose: (cb) => {
    flushBeforeCloseHandlers.add(cb);
    return () => flushBeforeCloseHandlers.delete(cb);
  },
});
