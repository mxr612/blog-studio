<template>
  <div
    ref="wrapRef"
    class="rail-menu-wrap"
    @mouseenter="onMouseEnter"
    @mouseleave="onMouseLeave"
  >
    <button
      class="rail-menu-trigger"
      :class="{ active: isOpen }"
      type="button"
      :title="triggerTitle"
      @click="togglePinned"
    >
      <span
        class="rail-status-dot"
        :class="triggerDotClass"
        aria-hidden="true"
      />
      <span class="rail-trigger-host">{{ triggerLabel }}</span>
      <span
        v-if="needsInstall"
        class="rail-badge-dot"
        :title="t('rail.cliBadgeTitle')"
      />
    </button>

    <div
      v-if="isOpen"
      class="rail-popover-shell"
      role="dialog"
      :aria-label="t('rail.popoverAria')"
    >
      <div class="rail-popover-card">
        <!-- 1. 站点管理 -->
        <div class="rail-popover-section">
          <div class="field-row" style="justify-content: space-between">
            <div class="field-row" style="gap: 6px">
              <span style="font-size: 13px; font-weight: 500">{{ t("rail.sitesTitle") }}</span>
              <span
                v-if="config.sites.length > 0"
                class="muted"
                style="font-size: 11px"
              >
                ({{ config.sites.length }})
              </span>
            </div>
            <button
              class="btn btn-quiet btn-sm"
              type="button"
              @click="openAddSite()"
            >
              {{ t("common.addSite") }}
            </button>
          </div>

          <div v-if="config.sites.length === 0" class="rail-empty-sites">
            <div class="muted" style="font-size: 12px; line-height: 1.5">
              {{ t("rail.emptySites") }}
            </div>
            <button
              class="btn btn-primary btn-sm"
              type="button"
              style="width: 100%"
              @click="openAddSite()"
            >
              {{ t("common.addSite") }}
            </button>
          </div>

          <div v-else class="rail-saved-sites">
            <div
              v-for="site in config.sites"
              :key="site.url"
              class="rail-site-card"
            >
              <div class="rail-site-card-head">
                <div class="rail-site-title-wrap">
                  <span
                    class="rail-status-dot"
                    :class="siteDotClass(site)"
                    role="img"
                    :title="siteStatusLabel(site)"
                    :aria-label="siteStatusLabel(site)"
                  />
                  <div style="min-width: 0; flex: 1">
                    <div
                      v-if="editingSiteUrl === site.url"
                      class="rail-site-rename-row"
                    >
                      <input
                        ref="renameInputRef"
                        v-model="renameInput"
                        class="rail-site-rename-input"
                        type="text"
                        :placeholder="siteHostLabel(site.url)"
                        :disabled="renamingUrl === site.url"
                        maxlength="80"
                        :aria-label="t('rail.renameAria')"
                        @compositionstart="isRenameComposing = true"
                        @compositionend="isRenameComposing = false"
                        @keydown="onRenameKeyDown($event, site)"
                        @blur="onRenameBlur(site)"
                      />
                      <button
                        class="btn btn-quiet btn-xs rail-site-rename-btn"
                        type="button"
                        :title="t('rail.saveNameTitle')"
                        :aria-label="t('rail.saveNameTitle')"
                        :disabled="renamingUrl === site.url"
                        @mousedown.prevent
                        @click="commitRename(site)"
                      >
                        <Check :size="12" aria-hidden="true" />
                      </button>
                      <button
                        class="btn btn-quiet btn-xs rail-site-rename-btn"
                        type="button"
                        :title="t('common.cancel')"
                        :aria-label="t('rail.cancelRenameAria')"
                        :disabled="renamingUrl === site.url"
                        @mousedown.prevent
                        @click="cancelRename()"
                      >
                        <X :size="12" aria-hidden="true" />
                      </button>
                    </div>
                    <button
                      v-else
                      class="rail-site-name-btn"
                      type="button"
                      :title="t('rail.clickToRenameTitle', { url: site.url })"
                      @click="startRename(site)"
                    >
                      <span class="rail-site-name truncate">
                        {{ siteDisplayName(site.url, site.alias) }}
                      </span>
                      <span
                        v-if="isWechatSiteUrl(site.url)"
                        class="badge badge-wechat-site"
                      >
                        {{
                          site.wechat?.authMode === "web"
                            ? t("common.wechatQrBadge")
                            : t("common.wechatApiBadge")
                        }}
                      </span>
                      <Pencil
                        class="rail-site-edit-icon"
                        :size="11"
                        aria-hidden="true"
                      />
                    </button>
                    <div
                      v-if="siteSubtitle(site)"
                      class="rail-site-sub truncate"
                    >
                      {{ siteSubtitle(site) }}
                    </div>
                  </div>
                </div>
                <div
                  v-if="editingSiteUrl !== site.url"
                  class="field-row"
                  style="gap: 4px; flex-shrink: 0"
                >
                  <button
                    v-if="isWechatSiteUrl(site.url)"
                    class="btn btn-quiet btn-xs"
                    type="button"
                    @click="toggleWechatSettings(site)"
                  >
                    {{ wechatSettingsUrl === site.url ? t("common.collapse") : t("rail.defaultSettings") }}
                  </button>
                  <button
                    class="btn btn-quiet btn-xs"
                    type="button"
                    :disabled="removingUrl === site.url"
                    @click="logoutSite(site.url)"
                  >
                    {{ removingUrl === site.url ? t("rail.removing") : t("rail.remove") }}
                  </button>
                </div>
              </div>

              <div
                v-if="
                  isWechatSiteUrl(site.url) && wechatSettingsUrl === site.url
                "
                class="rail-wechat-settings"
              >
                <div class="field-row">
                  <div class="field-group" style="flex: 1">
                    <label class="field-label">{{ t("rail.defaultAuthor") }}</label>
                    <input
                      v-model="wechatSettingsForm.defaultAuthor"
                      class="field-input field-input-sm"
                      maxlength="16"
                      :placeholder="t('common.max16Chars')"
                      :disabled="savingWechatSettings"
                    />
                  </div>
                  <div class="field-group" style="flex: 1">
                    <label class="field-label">{{ t("rail.defaultTheme") }}</label>
                    <select
                      v-model="wechatSettingsForm.defaultTheme"
                      class="field-input field-input-sm"
                      :disabled="savingWechatSettings"
                    >
                      <option
                        v-for="themeItem in WECHAT_THEMES"
                        :key="themeItem.id"
                        :value="themeItem.id"
                      >
                        {{ wechatThemeLabel(themeItem.id) }}
                      </option>
                    </select>
                  </div>
                </div>
                <div
                  v-if="site.wechat?.authMode === 'openapi'"
                  class="field-group"
                >
                  <div class="field-label-row">
                    <label class="field-label">{{ t("rail.proxyOptional") }}</label>
                    <div class="field-link-group">
                      <button
                        v-if="validWechatSettingsProxyUrl"
                        class="field-link-btn"
                        type="button"
                        :title="t('rail.visitProxyTitle')"
                        @click="openExternalHttpUrl(validWechatSettingsProxyUrl)"
                      >
                        <span>{{ t("rail.visit") }}</span>
                        <ArrowUpRight :size="11" aria-hidden="true" />
                      </button>
                      <button
                        class="field-link-btn"
                        type="button"
                        :title="t('rail.configWhitelistTitle')"
                        @click="openExternalHttpUrl(WECHAT_DEV_PLATFORM_URL)"
                      >
                        <span>{{ t("rail.configWhitelist") }}</span>
                        <ArrowUpRight :size="11" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  <input
                    v-model="wechatSettingsForm.proxyUrl"
                    class="field-input field-input-sm"
                    placeholder="https://relay.example.com"
                    :disabled="savingWechatSettings"
                  />
                </div>
                <div
                  v-if="site.wechat?.authMode === 'openapi'"
                  class="field-group"
                >
                  <label class="field-label">{{ t("rail.defaultPreviewWxname") }}</label>
                  <input
                    v-model="wechatSettingsForm.defaultPreviewWxname"
                    class="field-input field-input-sm"
                    :placeholder="t('rail.defaultPreviewWxnamePlaceholder')"
                    :disabled="savingWechatSettings"
                  />
                </div>
                <div class="rail-wechat-checks">
                  <label class="rail-wechat-check-item">
                    <input
                      v-model="wechatSettingsForm.autoSyncDraft"
                      type="checkbox"
                      :disabled="savingWechatSettings"
                    />
                    <span>{{ t("rail.autoSyncDraft") }}</span>
                  </label>
                  <label class="rail-wechat-check-item">
                    <input
                      v-model="wechatSettingsForm.needOpenComment"
                      type="checkbox"
                      :disabled="savingWechatSettings"
                    />
                    <span>{{ t("rail.defaultOpenComment") }}</span>
                  </label>
                  <label class="rail-wechat-check-item">
                    <input
                      v-model="wechatSettingsForm.onlyFansCanComment"
                      type="checkbox"
                      :disabled="
                        savingWechatSettings ||
                        !wechatSettingsForm.needOpenComment
                      "
                    />
                    <span>{{ t("rail.onlyFansComment") }}</span>
                  </label>
                </div>
                <div class="field-row" style="justify-content: space-between">
                  <button
                    class="field-link-btn"
                    type="button"
                    :title="t('rail.openWechatMpTitle')"
                    @click="openExternalHttpUrl(WECHAT_MP_CONSOLE_URL)"
                  >
                    <span>{{ t("common.wechatConsoleShort") }}</span>
                    <ArrowUpRight :size="11" aria-hidden="true" />
                  </button>
                  <button
                    class="btn btn-primary btn-xs"
                    type="button"
                    :disabled="savingWechatSettings"
                    @click="saveWechatSettings(site)"
                  >
                    {{ savingWechatSettings ? t("common.saving") : t("rail.saveSettings") }}
                  </button>
                </div>
              </div>

              <div
                v-if="editingSiteUrl === site.url && renameError"
                class="rail-check-note error"
              >
                {{ renameError }}
              </div>

              <div
                v-if="
                  getSiteState(site).state === 'offline' &&
                  getSiteState(site).error
                "
                class="rail-check-note error"
              >
                {{ getSiteState(site).error }}
              </div>

              <div
                v-if="
                  getSiteState(site).state === 'offline' ||
                  getSiteState(site).state === 'needs-auth'
                "
                class="rail-site-actions"
              >
                <button
                  v-if="getSiteState(site).state === 'offline'"
                  class="btn btn-quiet btn-xs"
                  type="button"
                  @click="retrySiteConnection(site)"
                >
                  {{ t("common.retry") }}
                </button>
                <button
                  v-if="getSiteState(site).state === 'needs-auth'"
                  class="btn btn-primary btn-xs"
                  type="button"
                  @click="reAuthSite(site)"
                >
                  {{ t("common.signIn") }}
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- 2. 外观主题 -->
        <div class="rail-popover-section">
          <span style="font-size: 13px; font-weight: 500">{{ t("rail.themeTitle") }}</span>
          <div
            class="segmented segmented-full"
            role="group"
            :aria-label="t('rail.themeTitle')"
          >
            <button
              :class="{ active: theme === 'system' }"
              :aria-pressed="theme === 'system'"
              type="button"
              @click="emit('set-theme', 'system')"
            >
              <SunMoon :size="14" aria-hidden="true" /> {{ t("rail.themeSystem") }}
            </button>
            <button
              :class="{ active: theme === 'light' }"
              :aria-pressed="theme === 'light'"
              type="button"
              @click="emit('set-theme', 'light')"
            >
              <Sun :size="14" aria-hidden="true" /> {{ t("rail.themeLight") }}
            </button>
            <button
              :class="{ active: theme === 'dark' }"
              :aria-pressed="theme === 'dark'"
              type="button"
              @click="emit('set-theme', 'dark')"
            >
              <Moon :size="14" aria-hidden="true" /> {{ t("rail.themeDark") }}
            </button>
          </div>
        </div>

        <!-- 3. 界面语言 -->
        <div class="rail-popover-section">
          <span style="font-size: 13px; font-weight: 500">{{ t("rail.languageTitle") }}</span>
          <div
            class="segmented segmented-full"
            role="group"
            :aria-label="t('rail.languageTitle')"
          >
            <button
              :class="{ active: locale === 'system' }"
              :aria-pressed="locale === 'system'"
              type="button"
              @click="emit('set-locale', 'system')"
            >
              {{ t("rail.languageSystem") }}
            </button>
            <button
              :class="{ active: locale === 'zh' }"
              :aria-pressed="locale === 'zh'"
              type="button"
              @click="emit('set-locale', 'zh')"
            >
              {{ t("rail.languageZh") }}
            </button>
            <button
              :class="{ active: locale === 'en' }"
              :aria-pressed="locale === 'en'"
              type="button"
              @click="emit('set-locale', 'en')"
            >
              {{ t("rail.languageEn") }}
            </button>
          </div>
        </div>

        <!-- 4. 写作助手配置 -->
        <div class="rail-popover-section rail-popover-row">
          <div style="min-width: 0; flex: 1">
            <div style="font-size: 13px; font-weight: 500">{{ t("rail.agentTitle") }}</div>
            <div class="muted truncate" style="font-size: 11px">
              {{
                agentSettings?.configured
                  ? `${agentSettings.source === "pi" ? "Pi · " : ""}${agentSettings.activeProviderLabel} · ${agentSettings.activeModelLabel}`
                  : t("rail.agentUnconfigured")
              }}
            </div>
          </div>
          <button
            class="btn btn-quiet btn-sm"
            type="button"
            @click="openAgentSettings"
          >
            {{ agentSettings?.configured ? t("rail.agentSettings") : t("rail.agentConfigure") }}
          </button>
        </div>

        <!-- 5. 版本与更新 -->
        <div class="rail-popover-section rail-popover-row">
          <div style="min-width: 0; flex: 1">
            <div style="font-size: 13px; font-weight: 500">Blog Studio</div>
            <div class="muted truncate" style="font-size: 11px">
              {{ appVersion ? t("rail.versionCurrent", { version: appVersion }) : t("rail.versionFallback") }}
            </div>
          </div>
          <button
            class="btn btn-quiet btn-sm"
            type="button"
            @click="checkForUpdates"
          >
            {{ t("rail.checkUpdates") }}
          </button>
        </div>

        <!-- 6. CLI & Skill 自检安装（已自动同步且无冲突时隐藏） -->
        <div v-if="needsInstall" class="rail-popover-section rail-popover-row">
          <div>
            <div style="font-size: 13px; font-weight: 500">CLI &amp; Skill</div>
            <div class="muted" style="font-size: 11px">
              {{ installHint }}
            </div>
          </div>
          <button
            class="btn btn-primary btn-sm"
            type="button"
            :disabled="installing"
            @click="installBundle"
          >
            {{ installing ? t("rail.installing") : t("rail.fixNow") }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ArrowUpRight, Check, Moon, Pencil, Sun, SunMoon, X } from "lucide-vue-next";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from "vue";
import {
  isWechatSiteUrl,
  normalizeSiteAlias,
  siteDisplayName,
  siteHostLabel,
  WECHAT_THEMES,
} from "@mxr612/blog-cli/site-utils";
import { t, wechatThemeLabel } from "../i18n";
import type {
  AgentSettingsView,
  InstallStatusView,
  LocalePreference,
  StudioConfigView,
  StudioSiteEntry,
  ThemePreference,
  WechatThemeId,
} from "../types/studio";
import {
  normalizeExternalHttpUrl,
  openExternalHttpUrl,
  WECHAT_DEV_PLATFORM_URL,
  WECHAT_MP_CONSOLE_URL,
} from "../utils/external-links";

type SiteConnectionStatus = {
  state: "checking" | "connected" | "offline" | "needs-auth";
  postCount: number | null;
  error: string;
};

const props = defineProps<{
  config: StudioConfigView;
  theme: ThemePreference;
  locale?: LocalePreference;
  pinned: boolean;
  agentSettings?: AgentSettingsView | null;
}>();

const locale = computed<LocalePreference>(() => props.locale ?? "system");

const emit = defineEmits<{
  "update:pinned": [value: boolean];
  updated: [config: StudioConfigView];
  "set-theme": [theme: ThemePreference];
  "set-locale": [locale: LocalePreference];
  "add-site": [initial?: { url?: string; username?: string }];
  "open-agent-settings": [];
  "check-updates": [];
  toast: [message: string, kind?: "info" | "error"];
}>();

const wrapRef = ref<HTMLElement | null>(null);
const hovered = ref(false);
const removingUrl = ref<string | null>(null);
const editingSiteUrl = ref<string | null>(null);
const renameInput = ref("");
const renameError = ref("");
const renamingUrl = ref<string | null>(null);
const isRenameComposing = ref(false);
const renameInputRef = ref<HTMLInputElement | HTMLInputElement[] | null>(null);
const wechatSettingsUrl = ref<string | null>(null);
const savingWechatSettings = ref(false);
const wechatSettingsForm = reactive({
  defaultAuthor: "",
  defaultTheme: "classic" as WechatThemeId,
  proxyUrl: "",
  defaultPreviewWxname: "",
  needOpenComment: false,
  onlyFansCanComment: false,
  autoSyncDraft: true,
});
const validWechatSettingsProxyUrl = computed(() =>
  normalizeExternalHttpUrl(wechatSettingsForm.proxyUrl),
);
const installing = ref(false);
const installStatus = ref<InstallStatusView | null>(null);

const siteStatuses = reactive<Record<string, SiteConnectionStatus>>({});
const checkingUrls = new Set<string>();
const lastCheckedAtMs = new Map<string, number>();
const VERIFY_COOLDOWN_MS = 30_000;
let closeTimer: ReturnType<typeof setTimeout> | null = null;
let verifySeq = 0;

const sitesAuthSignature = computed(() =>
  props.config.sites.map((s) => `${s.url}\0${s.authType}`).join("|"),
);

watch(sitesAuthSignature, () => {
  void verifyAllConnections({ force: true });
});

const isOpen = computed(() => props.pinned || hovered.value);

const needsInstall = computed(() => {
  const status = installStatus.value;
  if (!status || status.cli.isNewerThanBundled) return false;
  return (
    !status.cli.pointsToBundled ||
    status.skill.targets.some((target) => !target.upToDate)
  );
});

const installHint = computed(() => {
  const status = installStatus.value;
  if (!status) return t("rail.installMissing");
  if (status.cli.installed && !status.cli.isSymlink) {
    return t("rail.installConflict");
  }
  return t("rail.installSync", { version: status.version });
});

function getSiteState(site: StudioSiteEntry): SiteConnectionStatus {
  if (site.authType === "none") {
    return { state: "needs-auth", postCount: null, error: "" };
  }
  return (
    siteStatuses[site.url] ?? {
      state: "checking",
      postCount: null,
      error: "",
    }
  );
}

const authenticatedSites = computed(() =>
  props.config.sites.filter((s) => s.authType !== "none"),
);

const connectedCount = computed(
  () =>
    authenticatedSites.value.filter(
      (s) => getSiteState(s).state === "connected",
    ).length,
);

const anyChecking = computed(() =>
  authenticatedSites.value.some((s) => getSiteState(s).state === "checking"),
);

const triggerDotClass = computed(() => {
  if (props.config.sites.length === 0) return "idle";
  if (connectedCount.value > 0) return "ok";
  if (anyChecking.value) return "idle";
  return "error";
});

const triggerLabel = computed(() => {
  if (props.config.sites.length === 0) return t("common.addSitePlain");
  const only = props.config.sites[0];
  if (props.config.sites.length === 1 && only) {
    return siteDisplayName(only.url, only.alias);
  }
  if (anyChecking.value && connectedCount.value === 0) {
    return `…/${props.config.sites.length}`;
  }
  return `${connectedCount.value}/${props.config.sites.length}`;
});

const triggerTitle = computed(() => {
  if (props.config.sites.length === 0) {
    return t("rail.emptySitesTriggerTitle");
  }
  return props.config.sites
    .map((site) => {
      const state = getSiteState(site);
      const label =
        state.state === "connected"
          ? t("rail.statusConnected")
          : state.state === "checking"
            ? t("rail.statusChecking")
            : state.state === "needs-auth"
              ? t("rail.statusNeedsAuth")
              : t("rail.statusOffline");
      return `${siteDisplayName(site.url, site.alias)} (${label})`;
    })
    .join("\n");
});

function siteDotClass(site: StudioSiteEntry): string {
  const state = getSiteState(site).state;
  if (state === "connected") return "ok";
  if (state === "offline") return "error";
  return "idle";
}

function siteStatusLabel(site: StudioSiteEntry): string {
  const state = getSiteState(site).state;
  if (state === "connected") return t("rail.statusConnected");
  if (state === "checking") return t("rail.statusChecking");
  if (state === "needs-auth") return t("rail.statusNeedsAuth");
  return t("rail.statusOffline");
}

function siteSubtitle(site: StudioSiteEntry): string {
  const state = getSiteState(site);
  const parts: string[] = [];
  if (isWechatSiteUrl(site.url)) {
    const idLabel = site.wechat?.accountId || site.wechat?.appId || siteHostLabel(site.url);
    if (site.wechat?.accountName && site.alias && site.alias !== site.wechat.accountName) {
      parts.push(site.wechat.accountName);
    }
    if (idLabel && idLabel !== siteDisplayName(site.url, site.alias)) {
      parts.push(idLabel);
    }
  } else {
    if (site.alias) parts.push(siteHostLabel(site.url));
    if (site.username) parts.push(site.username);
  }
  if (
    state.state === "connected" &&
    state.postCount !== null &&
    site.features.posts
  ) {
    parts.push(t("rail.postCount", { count: state.postCount }));
  }
  return parts.join(" · ");
}

function clearCloseTimer() {
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
}

function closePopover() {
  clearCloseTimer();
  cancelRename();
  wechatSettingsUrl.value = null;
  emit("update:pinned", false);
  hovered.value = false;
}

function onMouseEnter() {
  clearCloseTimer();
  hovered.value = true;
}

function onMouseLeave() {
  if (editingSiteUrl.value !== null || wechatSettingsUrl.value !== null) return;
  clearCloseTimer();
  closeTimer = setTimeout(() => {
    hovered.value = false;
  }, 180);
}

function toggleWechatSettings(site: StudioSiteEntry) {
  if (wechatSettingsUrl.value === site.url) {
    wechatSettingsUrl.value = null;
    return;
  }
  clearCloseTimer();
  emit("update:pinned", true);
  wechatSettingsUrl.value = site.url;
  wechatSettingsForm.defaultAuthor = site.wechat?.defaultAuthor ?? "";
  wechatSettingsForm.defaultTheme = site.wechat?.defaultTheme ?? "classic";
  wechatSettingsForm.proxyUrl = site.wechat?.proxyUrl ?? "";
  wechatSettingsForm.defaultPreviewWxname =
    site.wechat?.defaultPreviewWxname ?? "";
  wechatSettingsForm.needOpenComment = Boolean(site.wechat?.needOpenComment);
  wechatSettingsForm.onlyFansCanComment = Boolean(
    site.wechat?.onlyFansCanComment,
  );
  wechatSettingsForm.autoSyncDraft = site.wechat?.autoSyncDraft !== false;
}

async function saveWechatSettings(site: StudioSiteEntry) {
  if (savingWechatSettings.value) return;
  savingWechatSettings.value = true;
  try {
    const res = await window.studio.updateWechatSite({
      siteUrl: site.url,
      defaultAuthor: wechatSettingsForm.defaultAuthor.trim(),
      defaultTheme: wechatSettingsForm.defaultTheme,
      ...(site.wechat?.authMode === "openapi"
        ? {
            proxyUrl: wechatSettingsForm.proxyUrl.trim(),
            defaultPreviewWxname: wechatSettingsForm.defaultPreviewWxname.trim(),
          }
        : {}),
      needOpenComment: wechatSettingsForm.needOpenComment,
      onlyFansCanComment:
        wechatSettingsForm.needOpenComment &&
        wechatSettingsForm.onlyFansCanComment,
      autoSyncDraft: wechatSettingsForm.autoSyncDraft,
    });
    emit("updated", res.config);
    wechatSettingsUrl.value = null;
    emit("toast", t("rail.wechatSettingsSaved"));
  } catch (err) {
    emit("toast", err instanceof Error ? err.message : String(err), "error");
  } finally {
    savingWechatSettings.value = false;
  }
}

function togglePinned() {
  clearCloseTimer();
  const next = !props.pinned;
  emit("update:pinned", next);
  if (!next) {
    hovered.value = false;
  }
}

function openAddSite(initial?: {
  url?: string;
  username?: string;
}) {
  closePopover();
  emit("add-site", initial);
}

function reAuthSite(site: StudioSiteEntry) {
  openAddSite({
    url: site.url,
    username: site.username ?? undefined,
  });
}

async function startRename(site: StudioSiteEntry) {
  if (renamingUrl.value) return;
  clearCloseTimer();
  emit("update:pinned", true);
  editingSiteUrl.value = site.url;
  renameInput.value = site.alias ?? "";
  renameError.value = "";
  isRenameComposing.value = false;
  await nextTick();
  const rawRef = renameInputRef.value;
  const inputEl = Array.isArray(rawRef) ? rawRef[0] : rawRef;
  inputEl?.focus();
  inputEl?.select();
}

function cancelRename() {
  editingSiteUrl.value = null;
  renameInput.value = "";
  renameError.value = "";
  isRenameComposing.value = false;
}

function mapRenameError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/already assigned/i.test(msg)) {
    return t("rail.renameDuplicate");
  }
  if (/at most 40/i.test(msg)) {
    return t("rail.renameTooLong");
  }
  if (/cannot start with "-"/i.test(msg)) {
    return t("rail.renameStartsWithDash");
  }
  if (/cannot contain ":\/\/"/i.test(msg)) {
    return t("rail.renameHasScheme");
  }
  if (/control characters/i.test(msg)) {
    return t("rail.renameInvalidChar");
  }
  return msg;
}

async function commitRename(site: StudioSiteEntry) {
  if (editingSiteUrl.value !== site.url || renamingUrl.value === site.url) {
    return;
  }
  let normalized: string | undefined;
  try {
    normalized = normalizeSiteAlias(renameInput.value);
  } catch (err) {
    renameError.value = mapRenameError(err);
    return;
  }
  const currentAlias = site.alias?.trim() || undefined;
  if (normalized === currentAlias) {
    cancelRename();
    return;
  }
  renameError.value = "";
  renamingUrl.value = site.url;
  try {
    const next = await window.studio.renameSite({
      url: site.url,
      alias: normalized ?? "",
    });
    emit("updated", next);
    cancelRename();
    emit(
      "toast",
      normalized
        ? t("rail.renamedToast", { name: normalized })
        : t("rail.renameResetToast", { name: siteHostLabel(site.url) }),
    );
  } catch (err) {
    renameError.value = mapRenameError(err);
  } finally {
    renamingUrl.value = null;
  }
}

function isImeComposingEvent(event: KeyboardEvent): boolean {
  return (
    isRenameComposing.value ||
    event.isComposing ||
    event.keyCode === 229
  );
}

function onRenameKeyDown(event: KeyboardEvent, site: StudioSiteEntry) {
  if (isImeComposingEvent(event)) return;
  if (event.key === "Enter") {
    event.preventDefault();
    void commitRename(site);
  } else if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    cancelRename();
  }
}

function onRenameBlur(site: StudioSiteEntry) {
  if (
    isRenameComposing.value ||
    editingSiteUrl.value !== site.url ||
    renamingUrl.value === site.url
  ) {
    return;
  }
  void commitRename(site);
}

function openAgentSettings() {
  closePopover();
  emit("open-agent-settings");
}

const appVersion = ref("");
onMounted(async () => {
  if (typeof window.studio?.getUpdateState !== "function") return;
  try {
    appVersion.value = (await window.studio.getUpdateState()).currentVersion;
  } catch {
    // ignore
  }
});

function checkForUpdates() {
  closePopover();
  emit("check-updates");
}

async function checkInstallStatus() {
  try {
    installStatus.value = await window.studio.getInstallStatus();
  } catch {
    // Non-fatal during startup/focus self-check
  }
}

async function checkSingleSiteConnection(siteUrl: string, seq: number) {
  if (checkingUrls.has(siteUrl)) return;
  checkingUrls.add(siteUrl);
  try {
    const res = await window.studio.testConnection(siteUrl);
    if (seq !== verifySeq) return;
    if (res.ok) {
      siteStatuses[siteUrl] = {
        state: "connected",
        postCount: res.postCount,
        error: "",
      };
      return;
    }
    if (res.authRequired) {
      siteStatuses[siteUrl] = {
        state: "needs-auth",
        postCount: null,
        error: "",
      };
      return;
    }
    siteStatuses[siteUrl] = {
      state: "offline",
      postCount: null,
      error: res.error || t("common.unreachable"),
    };
  } catch (err) {
    if (seq !== verifySeq) return;
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("AUTH_REQUIRED")) {
      siteStatuses[siteUrl] = {
        state: "needs-auth",
        postCount: null,
        error: "",
      };
      return;
    }
    siteStatuses[siteUrl] = {
      state: "offline",
      postCount: null,
      error: msg,
    };
  } finally {
    if (seq === verifySeq) {
      lastCheckedAtMs.set(siteUrl, Date.now());
    }
    checkingUrls.delete(siteUrl);
  }
}

async function retrySiteConnection(site: StudioSiteEntry) {
  if (checkingUrls.has(site.url)) return;
  const seq = verifySeq;
  siteStatuses[site.url] = {
    state: "checking",
    postCount: null,
    error: "",
  };
  await checkSingleSiteConnection(site.url, seq);
}

async function verifyAllConnections(options: { force?: boolean } = {}) {
  const force = Boolean(options.force);
  if (force) {
    verifySeq += 1;
    checkingUrls.clear();
  }
  const seq = verifySeq;
  const now = Date.now();
  const activeUrls = new Set(props.config.sites.map((s) => s.url));
  for (const key of Object.keys(siteStatuses)) {
    if (!activeUrls.has(key)) {
      delete siteStatuses[key];
      lastCheckedAtMs.delete(key);
      checkingUrls.delete(key);
    }
  }
  const toCheck: StudioSiteEntry[] = [];
  for (const site of props.config.sites) {
    if (site.authType === "none") {
      siteStatuses[site.url] = {
        state: "needs-auth",
        postCount: null,
        error: "",
      };
      continue;
    }
    if (!force) {
      if (checkingUrls.has(site.url)) continue;
      const prev = siteStatuses[site.url];
      const lastMs = lastCheckedAtMs.get(site.url) ?? 0;
      if (prev?.state === "connected" && now - lastMs < VERIFY_COOLDOWN_MS) {
        continue;
      }
    }
    const prev = siteStatuses[site.url];
    if (!prev || prev.state !== "connected") {
      siteStatuses[site.url] = {
        state: "checking",
        postCount: prev?.postCount ?? null,
        error: "",
      };
    }
    toCheck.push(site);
  }

  await Promise.allSettled(
    toCheck.map((site) => checkSingleSiteConnection(site.url, seq)),
  );
}

async function logoutSite(url: string) {
  if (removingUrl.value) return;
  if (editingSiteUrl.value === url) {
    cancelRename();
  }
  removingUrl.value = url;
  try {
    const next = await window.studio.logout(url);
    emit("updated", next);
    emit("toast", t("rail.removedToast", { name: siteHostLabel(url) }));
  } catch (err) {
    emit("toast", err instanceof Error ? err.message : String(err), "error");
  } finally {
    removingUrl.value = null;
  }
}

async function installBundle() {
  if (installing.value) return;
  installing.value = true;
  try {
    const current =
      installStatus.value ?? (await window.studio.getInstallStatus());
    if (!current.cli.pointsToBundled) {
      try {
        await window.studio.installCli({ force: false });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (
          msg.includes("--force") &&
          window.confirm(t("rail.overwriteSymlinkConfirm", { msg }))
        ) {
          await window.studio.installCli({ force: true });
        } else {
          throw err;
        }
      }
    }
    if (current.skill.targets.some((target) => !target.upToDate)) {
      await window.studio.installSkill();
    }
    await checkInstallStatus();
    emit("toast", t("rail.installedToast"));
  } catch (err) {
    emit("toast", err instanceof Error ? err.message : String(err), "error");
  } finally {
    installing.value = false;
  }
}

function onPointerDown(event: PointerEvent) {
  if (!isOpen.value) return;
  const target = event.target;
  if (target instanceof Node && !wrapRef.value?.contains(target)) {
    closePopover();
  }
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key !== "Escape") return;
  if (editingSiteUrl.value !== null) {
    if (isImeComposingEvent(event)) return;
    cancelRename();
    return;
  }
  if (isOpen.value) {
    closePopover();
  }
}

function onRefreshCheck() {
  void checkInstallStatus();
  void verifyAllConnections();
}

onMounted(() => {
  void checkInstallStatus();
  void verifyAllConnections();
  document.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("focus", onRefreshCheck);
  window.addEventListener("online", onRefreshCheck);
});

onBeforeUnmount(() => {
  clearCloseTimer();
  document.removeEventListener("pointerdown", onPointerDown);
  window.removeEventListener("keydown", onKeyDown);
  window.removeEventListener("focus", onRefreshCheck);
  window.removeEventListener("online", onRefreshCheck);
});
</script>
