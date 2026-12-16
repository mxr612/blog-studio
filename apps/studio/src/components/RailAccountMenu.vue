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
        title="CLI & Skill 待安装或更新"
      />
    </button>

    <div
      v-if="isOpen"
      class="rail-popover-shell"
      role="dialog"
      aria-label="站点管理、主题与集成"
    >
      <div class="rail-popover-card">
        <!-- 1. 站点管理 -->
        <div class="rail-popover-section">
          <div class="field-row" style="justify-content: space-between">
            <div class="field-row" style="gap: 6px">
              <span style="font-size: 13px; font-weight: 500">站点管理</span>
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
              + 添加站点
            </button>
          </div>

          <div v-if="config.sites.length === 0" class="rail-empty-sites">
            <div class="muted" style="font-size: 12px; line-height: 1.5">
              尚未添加站点。你可以直接撰写和保存本地草稿，随时添加站点后再多站点发布。
            </div>
            <button
              class="btn btn-primary btn-sm"
              type="button"
              style="width: 100%"
              @click="openAddSite()"
            >
              + 添加站点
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
                        aria-label="重命名站点"
                        @compositionstart="isRenameComposing = true"
                        @compositionend="isRenameComposing = false"
                        @keydown="onRenameKeyDown($event, site)"
                        @blur="onRenameBlur(site)"
                      />
                      <button
                        class="btn btn-quiet btn-xs rail-site-rename-btn"
                        type="button"
                        title="保存名称"
                        aria-label="保存名称"
                        :disabled="renamingUrl === site.url"
                        @mousedown.prevent
                        @click="commitRename(site)"
                      >
                        <Check :size="12" aria-hidden="true" />
                      </button>
                      <button
                        class="btn btn-quiet btn-xs rail-site-rename-btn"
                        type="button"
                        title="取消"
                        aria-label="取消重命名"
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
                      :title="`${site.url}（点击重命名）`"
                      @click="startRename(site)"
                    >
                      <span class="rail-site-name truncate">
                        {{ siteDisplayName(site.url, site.alias) }}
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
                <button
                  v-if="editingSiteUrl !== site.url"
                  class="btn btn-quiet btn-xs"
                  type="button"
                  :disabled="removingUrl === site.url"
                  @click="logoutSite(site.url)"
                >
                  {{ removingUrl === site.url ? "移除中..." : "移除" }}
                </button>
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
                  重试
                </button>
                <button
                  v-if="getSiteState(site).state === 'needs-auth'"
                  class="btn btn-primary btn-xs"
                  type="button"
                  @click="reAuthSite(site)"
                >
                  去登录
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- 2. 外观主题 -->
        <div class="rail-popover-section">
          <span style="font-size: 13px; font-weight: 500">外观主题</span>
          <div
            class="segmented segmented-full"
            role="group"
            aria-label="外观主题"
          >
            <button
              :class="{ active: theme === 'system' }"
              :aria-pressed="theme === 'system'"
              type="button"
              @click="emit('set-theme', 'system')"
            >
              <SunMoon :size="14" aria-hidden="true" /> 跟随系统
            </button>
            <button
              :class="{ active: theme === 'light' }"
              :aria-pressed="theme === 'light'"
              type="button"
              @click="emit('set-theme', 'light')"
            >
              <Sun :size="14" aria-hidden="true" /> 浅色
            </button>
            <button
              :class="{ active: theme === 'dark' }"
              :aria-pressed="theme === 'dark'"
              type="button"
              @click="emit('set-theme', 'dark')"
            >
              <Moon :size="14" aria-hidden="true" /> 深色
            </button>
          </div>
        </div>

        <!-- 3. 写作助手配置 -->
        <div class="rail-popover-section rail-popover-row">
          <div style="min-width: 0; flex: 1">
            <div style="font-size: 13px; font-weight: 500">写作助手</div>
            <div class="muted truncate" style="font-size: 11px">
              {{
                agentSettings?.configured
                  ? `${agentSettings.source === "pi" ? "Pi · " : ""}${agentSettings.activeProviderLabel} · ${agentSettings.activeModelLabel}`
                  : "未配置模型与 API Key"
              }}
            </div>
          </div>
          <button
            class="btn btn-quiet btn-sm"
            type="button"
            @click="openAgentSettings"
          >
            {{ agentSettings?.configured ? "设置…" : "配置…" }}
          </button>
        </div>

        <!-- 4. 版本与更新 -->
        <div class="rail-popover-section rail-popover-row">
          <div style="min-width: 0; flex: 1">
            <div style="font-size: 13px; font-weight: 500">Blog Studio</div>
            <div class="muted truncate" style="font-size: 11px">
              {{ appVersion ? `当前版本 v${appVersion}` : "版本信息" }}
            </div>
          </div>
          <button
            class="btn btn-quiet btn-sm"
            type="button"
            @click="checkForUpdates"
          >
            检查更新
          </button>
        </div>

        <!-- 5. CLI & Skill 自检安装（已自动同步且无冲突时隐藏） -->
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
            {{ installing ? "安装中..." : "一键解决" }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Check, Moon, Pencil, Sun, SunMoon, X } from "lucide-vue-next";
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
  normalizeSiteAlias,
  siteDisplayName,
  siteHostLabel,
} from "@mxr612/blog-cli/site-utils";
import type {
  AgentSettingsView,
  InstallStatusView,
  StudioConfigView,
  StudioSiteEntry,
  ThemePreference,
} from "../types/studio";

type SiteConnectionStatus = {
  state: "checking" | "connected" | "offline" | "needs-auth";
  postCount: number | null;
  error: string;
};

const props = defineProps<{
  config: StudioConfigView;
  theme: ThemePreference;
  pinned: boolean;
  agentSettings?: AgentSettingsView | null;
}>();

const emit = defineEmits<{
  "update:pinned": [value: boolean];
  updated: [config: StudioConfigView];
  "set-theme": [theme: ThemePreference];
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
const installing = ref(false);
const installStatus = ref<InstallStatusView | null>(null);

const siteStatuses = reactive<Record<string, SiteConnectionStatus>>({});
let closeTimer: ReturnType<typeof setTimeout> | null = null;
let verifySeq = 0;

const sitesAuthSignature = computed(() =>
  props.config.sites.map((s) => `${s.url}\0${s.authType}`).join("|"),
);

watch(sitesAuthSignature, () => {
  void verifyAllConnections();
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
  if (!status) return "检测到未安装或需更新";
  if (status.cli.installed && !status.cli.isSymlink) {
    return "CLI 目标位置存在非软链文件，需手动确认";
  }
  return `检测到 CLI/Skill 需同步 (v${status.version})`;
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
  if (props.config.sites.length === 0) return "添加站点";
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
    return "尚未添加站点 — 点击添加并连接站点";
  }
  return props.config.sites
    .map((site) => {
      const state = getSiteState(site);
      const label =
        state.state === "connected"
          ? "已连接"
          : state.state === "checking"
            ? "验证中"
            : state.state === "needs-auth"
              ? "需登录"
              : "离线";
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
  if (state === "connected") return "已连接";
  if (state === "checking") return "验证中";
  if (state === "needs-auth") return "需登录";
  return "离线";
}

function siteSubtitle(site: StudioSiteEntry): string {
  const state = getSiteState(site);
  const parts: string[] = [];
  if (site.alias) parts.push(siteHostLabel(site.url));
  if (site.username) parts.push(site.username);
  if (
    state.state === "connected" &&
    state.postCount !== null &&
    site.features.posts
  ) {
    parts.push(`${state.postCount} 篇`);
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
  emit("update:pinned", false);
  hovered.value = false;
}

function onMouseEnter() {
  clearCloseTimer();
  hovered.value = true;
}

function onMouseLeave() {
  if (editingSiteUrl.value !== null) return;
  clearCloseTimer();
  closeTimer = setTimeout(() => {
    hovered.value = false;
  }, 180);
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
    return "该站点名称已被其他站点使用";
  }
  if (/at most 40/i.test(msg)) {
    return "站点名称最多 40 个字符";
  }
  if (/cannot start with "-"/i.test(msg)) {
    return "站点名称不能以 - 开头";
  }
  if (/cannot contain ":\/\/"/i.test(msg)) {
    return "站点名称不能包含 ://";
  }
  if (/control characters/i.test(msg)) {
    return "站点名称不能包含换行或控制字符";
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
        ? `已重命名为「${normalized}」`
        : `已恢复默认站点名 ${siteHostLabel(site.url)}`,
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
      error: res.error || "无法连接到站点",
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
  }
}

async function retrySiteConnection(site: StudioSiteEntry) {
  const seq = verifySeq;
  siteStatuses[site.url] = {
    state: "checking",
    postCount: null,
    error: "",
  };
  await checkSingleSiteConnection(site.url, seq);
}

async function verifyAllConnections() {
  const seq = ++verifySeq;
  const activeUrls = new Set(props.config.sites.map((s) => s.url));
  for (const key of Object.keys(siteStatuses)) {
    if (!activeUrls.has(key)) {
      delete siteStatuses[key];
    }
  }
  for (const site of props.config.sites) {
    if (site.authType === "none") {
      siteStatuses[site.url] = {
        state: "needs-auth",
        postCount: null,
        error: "",
      };
    } else {
      const prev = siteStatuses[site.url];
      if (!prev || prev.state !== "connected") {
        siteStatuses[site.url] = {
          state: "checking",
          postCount: prev?.postCount ?? null,
          error: "",
        };
      }
    }
  }

  await Promise.allSettled(
    props.config.sites
      .filter((s) => s.authType !== "none")
      .map((site) => checkSingleSiteConnection(site.url, seq)),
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
    emit("toast", `已移除站点 ${siteHostLabel(url)}`);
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
          window.confirm(`${msg}\n\n是否覆盖现有文件为当前 CLI 软链？`)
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
    emit("toast", "已安装 CLI 与 Skill");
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
