/**
 * Lightweight main-process localization helper for Electron menus, window titles,
 * and IPC error messages. Zero external dependencies.
 */

const MESSAGES = {
  zh: {
    "menu.settings": "设置…",
    "menu.checkUpdates": "检查更新…",
    "menu.file": "文件",
    "menu.newPost": "新建文章",
    "menu.addSite": "添加站点…",
    "menu.saveLocal": "保存本地草稿",
    "menu.publish": "发布…",
    "menu.export": "导出…",
    "menu.edit": "编辑",
    "menu.find": "查找…",
    "menu.view": "视图",
    "menu.help": "帮助",
    "title.sites": "{appName} — {count} 个站点",
    "err.authExpired": "站点登录已失效，请重新登录",
    "err.authExpiredShort": "站点登录已失效",
    "err.authExpiredNoDelete": "站点登录已失效，无法删除远端文章",
    "err.notAuthenticated": "站点未登录或凭证已失效",
    "err.notAuthenticatedNoDelete": "站点未登录或凭证已失效，无法删除远端文章",
    "err.offline": "无法连接到站点（离线或服务未启动）",
    "err.outsideWorkspace": "文件路径不属于当前工作区",
    "err.emptyToken": "API Token 不能为空",
    "err.emptyWechatCreds": "AppID 和 AppSecret 不能为空",
    "err.notWechatSite": "目标站点不是微信公众号",
    "err.wechatConfigMissing": "未找到对应的微信公众号配置",
    "err.wechatWebQuotaUnsupported": "扫码登录模式不支持 OpenAPI 额度查询",
    "err.wechatWebOpenApiOnly": "扫码登录模式不支持此官方 API 操作，请使用官方 API 接入",
    "err.missingTestSite": "请指定要测试的站点",
    "err.selectAtLeastOneSite": "请至少选择一个发布站点",
    "err.noDiscardBindings": "没有可放弃草稿的远程文章绑定",
    "err.unknown": "未知错误",
  },
  en: {
    "menu.settings": "Settings...",
    "menu.checkUpdates": "Check for Updates...",
    "menu.file": "File",
    "menu.newPost": "New Post",
    "menu.addSite": "Add Site...",
    "menu.saveLocal": "Save Local Draft",
    "menu.publish": "Publish...",
    "menu.export": "Export...",
    "menu.edit": "Edit",
    "menu.find": "Find...",
    "menu.view": "View",
    "menu.help": "Help",
    "title.sites": "{appName} — {count} {unit}",
    "err.authExpired": "Session expired. Please sign in again.",
    "err.authExpiredShort": "Session expired",
    "err.authExpiredNoDelete": "Session expired; cannot delete remote post",
    "err.notAuthenticated": "Site is not signed in or credentials have expired",
    "err.notAuthenticatedNoDelete":
      "Site is not signed in or credentials expired; cannot delete remote post",
    "err.offline": "Unable to reach the site (offline or server not running)",
    "err.outsideWorkspace": "File path is outside the current workspace",
    "err.emptyToken": "API token cannot be empty",
    "err.emptyWechatCreds": "AppID and AppSecret cannot be empty",
    "err.notWechatSite": "Target site is not a WeChat Official Account",
    "err.wechatConfigMissing": "WeChat Official Account configuration not found",
    "err.wechatWebQuotaUnsupported":
      "OpenAPI quota checks are not available for QR-code web login",
    "err.wechatWebOpenApiOnly":
      "This OpenAPI action is not available for QR-code web login",
    "err.missingTestSite": "Please specify a site to test",
    "err.selectAtLeastOneSite": "Select at least one site to publish to",
    "err.noDiscardBindings": "No remote post bindings have a draft to discard",
    "err.unknown": "Unknown error",
  },
};

/**
 * Resolve a `"system" | "zh" | "en"` preference against the OS locale string.
 * @param {unknown} preference
 * @param {string} [systemLocale]
 * @returns {"zh" | "en"}
 */
export function resolveMainUiLocale(preference, systemLocale = "") {
  const norm =
    typeof preference === "string" ? preference.trim().toLowerCase() : "";
  if (norm === "zh" || norm.startsWith("zh-") || norm.startsWith("zh_")) {
    return "zh";
  }
  if (norm === "en" || norm.startsWith("en-") || norm.startsWith("en_")) {
    return "en";
  }
  const sys = String(systemLocale || "").trim().toLowerCase();
  return sys.startsWith("zh") ? "zh" : "en";
}

/**
 * Format a localized main-process message.
 * @param {"zh" | "en"} locale
 * @param {keyof typeof MESSAGES.zh} key
 * @param {Record<string, string | number>} [params]
 * @returns {string}
 */
export function mainT(locale, key, params = {}) {
  const dict = locale === "zh" ? MESSAGES.zh : MESSAGES.en;
  let template = dict[key] ?? MESSAGES.en[key] ?? String(key);
  for (const [k, v] of Object.entries(params)) {
    template = template.replaceAll(`{${k}}`, String(v));
  }
  return template;
}
