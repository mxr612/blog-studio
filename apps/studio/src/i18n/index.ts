import { computed, ref } from "vue";
import type {
  LocalePreference,
  StudioPreferencesView,
  UiLocale,
  WechatThemeId,
} from "../types/studio";
import { en } from "./messages.en";
import { zh, type MessageKey } from "./messages.zh";

export type { MessageKey };

export const STUDIO_LOCALE_CACHE_KEY = "blog-studio:locale";

export function normalizeLocalePreference(raw: unknown): LocalePreference {
  const norm = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (norm === "zh" || norm.startsWith("zh-") || norm.startsWith("zh_")) {
    return "zh";
  }
  if (norm === "en" || norm.startsWith("en-") || norm.startsWith("en_")) {
    return "en";
  }
  return "system";
}

export function resolveUiLocale(
  pref: LocalePreference,
  systemLocale?: string,
): UiLocale {
  if (pref === "zh" || pref === "en") return pref;
  const fallback =
    systemLocale ??
    (typeof globalThis.navigator !== "undefined"
      ? globalThis.navigator.language
      : "");
  return String(fallback || "").trim().toLowerCase().startsWith("zh")
    ? "zh"
    : "en";
}

function readCachedLocale(): LocalePreference {
  try {
    return normalizeLocalePreference(
      globalThis.localStorage?.getItem(STUDIO_LOCALE_CACHE_KEY),
    );
  } catch {
    return "system";
  }
}

function saveCachedLocale(pref: LocalePreference) {
  try {
    globalThis.localStorage?.setItem(STUDIO_LOCALE_CACHE_KEY, pref);
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function syncDocumentLang(locale: UiLocale) {
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
  }
}

export const localePreference = ref<LocalePreference>(readCachedLocale());
const systemLocaleOverride = ref<UiLocale | null>(null);

export const uiLocale = computed<UiLocale>(() =>
  localePreference.value === "system"
    ? (systemLocaleOverride.value ?? resolveUiLocale("system"))
    : localePreference.value,
);

export const dateLocale = computed<"zh-CN" | "en-US">(() =>
  uiLocale.value === "zh" ? "zh-CN" : "en-US",
);

export function t(
  key: MessageKey,
  params?: Record<string, string | number>,
): string {
  const dict = uiLocale.value === "zh" ? zh : en;
  let value: string = dict[key] ?? en[key] ?? String(key);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      value = value.replaceAll(`{${k}}`, String(v));
    }
  }
  return value;
}

export function applyLocalePreference(
  pref: LocalePreference,
  resolvedFromMain?: UiLocale | null,
) {
  const normalized = normalizeLocalePreference(pref);
  localePreference.value = normalized;
  if (resolvedFromMain === "zh" || resolvedFromMain === "en") {
    systemLocaleOverride.value = resolvedFromMain;
  } else if (normalized !== "system") {
    systemLocaleOverride.value = null;
  }
  saveCachedLocale(normalized);
  syncDocumentLang(uiLocale.value);
}

export function syncLocaleFromPreferences(
  prefs: Partial<StudioPreferencesView> | null | undefined,
) {
  if (!prefs) return;
  const hasLocale = Object.prototype.hasOwnProperty.call(prefs, "locale");
  const hasResolved = Object.prototype.hasOwnProperty.call(
    prefs,
    "resolvedLocale",
  );
  if (!hasLocale && !hasResolved) return;
  const nextPref = hasLocale
    ? normalizeLocalePreference(prefs.locale)
    : localePreference.value;
  const nextResolved =
    prefs.resolvedLocale === "zh" || prefs.resolvedLocale === "en"
      ? prefs.resolvedLocale
      : null;
  applyLocalePreference(nextPref, nextResolved);
}

export function resetLocaleState(pref: LocalePreference = "system") {
  try {
    globalThis.localStorage?.removeItem(STUDIO_LOCALE_CACHE_KEY);
  } catch {
    // Ignore storage errors
  }
  systemLocaleOverride.value = null;
  localePreference.value = normalizeLocalePreference(pref);
  syncDocumentLang(uiLocale.value);
}

const WECHAT_THEME_LABEL_KEYS: Record<WechatThemeId, MessageKey> = {
  classic: "wechat.theme.classic.label",
  lapis: "wechat.theme.lapis.label",
  warm: "wechat.theme.warm.label",
  minimal: "wechat.theme.minimal.label",
  academic: "wechat.theme.academic.label",
};

const WECHAT_THEME_DESC_KEYS: Record<WechatThemeId, MessageKey> = {
  classic: "wechat.theme.classic.desc",
  lapis: "wechat.theme.lapis.desc",
  warm: "wechat.theme.warm.desc",
  minimal: "wechat.theme.minimal.desc",
  academic: "wechat.theme.academic.desc",
};

export function wechatThemeLabel(id: WechatThemeId | string): string {
  const key = WECHAT_THEME_LABEL_KEYS[id as WechatThemeId];
  return key ? t(key) : id;
}

export function wechatThemeDescription(id: WechatThemeId | string): string {
  const key = WECHAT_THEME_DESC_KEYS[id as WechatThemeId];
  return key ? t(key) : "";
}

const AGENT_TOOL_KEYS: Record<string, MessageKey> = {
  read_article: "agent.tool.read_article",
  search_article: "agent.tool.search_article",
  read_image: "agent.tool.read_image",
  read_citations: "agent.tool.read_citations",
  fetch_reference: "agent.tool.fetch_reference",
  manage_citations: "agent.tool.manage_citations",
  list_comments: "agent.tool.list_comments",
  propose_edit: "agent.tool.propose_edit",
  edit_article: "agent.tool.edit_article",
  update_memory: "agent.tool.update_memory",
  upsert_inline_note: "agent.tool.upsert_inline_note",
  remove_inline_note: "agent.tool.remove_inline_note",
  read_file: "agent.tool.read_file",
  bash: "agent.tool.bash",
};

export function agentToolLabel(toolName: string, fallback?: string): string {
  const key = AGENT_TOOL_KEYS[toolName];
  return key ? t(key) : fallback || toolName;
}

export function agentProviderLabel(
  providerId: string,
  fallback?: string,
): string {
  if (providerId === "openai-compatible") {
    return t("agentSettings.providerOpenAiCompatible");
  }
  return fallback || providerId;
}
