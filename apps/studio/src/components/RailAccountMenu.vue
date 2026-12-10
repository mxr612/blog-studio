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
      <span v-if="config.sites.length > 1" class="rail-site-count">
        {{ triggerCountBadge }}
      </span>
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
                    aria-hidden="true"
                  />
                  <div style="min-width: 0; flex: 1">
                    <div class="rail-site-name truncate" :title="site.url">
                      {{ siteDisplayName(site.url, site.alias) }}
                    </div>
                    <div class="rail-site-sub truncate">
                      {{ siteSubtitle(site) }}
                    </div>
                  </div>
                </div>
                <span
                  class="badge"
                  :class="siteStatusBadgeClass(site)"
                >
                  {{ siteStatusLabel(site) }}
                </span>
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

              <form
                v-if="editingAliasUrl === site.url"
                class="rail-alias-form"
                @submit.prevent="saveAlias(site.url)"
              >
                <input
                  :ref="(el) => setAliasInputRef(site.url, el)"
                  v-model="aliasDraft"
                  class="field-input rail-alias-input"
                  placeholder="输入别名（留空清除）"
                  :disabled="savingAlias"
                  @keydown.esc.stop.prevent="cancelAliasEdit"
                />
                <button
                  class="btn btn-primary btn-xs"
                  type="submit"
                  :disabled="savingAlias"
                >
                  {{ savingAlias ? "保存中" : "保存" }}
                </button>
                <button
                  class="btn btn-quiet btn-xs"
                  type="button"
                  :disabled="savingAlias"
                  @click="cancelAliasEdit"
                >
                  取消
                </button>
              </form>

              <div class="rail-site-actions">
                <button
                  v-if="getSiteState(site).state === 'offline'"
                  class="btn btn-quiet btn-xs"
                  type="button"
                  @click="retrySiteConnection(site)"
                >
                  重试
                </button>
                <button
                  class="btn btn-quiet btn-xs"
                  type="button"
                  @click="startAliasEdit(site)"
                >
                  {{ site.alias ? "别名" : "设置别名" }}
                </button>
                <button
                  class="btn btn-xs"
                  :class="site.authType === 'none' ? 'btn-primary' : 'btn-quiet'"
                  type="button"
                  @click="reAuthSite(site)"
                >
                  {{ site.authType === "none" ? "去登录" : "重新登录" }}
                </button>
                <button
                  class="btn btn-quiet btn-xs"
                  type="button"
                  :disabled="removingUrl === site.url"
                  @click="logoutSite(site.url)"
                >
                  {{ removingUrl === site.url ? "移除中..." : "移除" }}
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
              跟随系统
            </button>
            <button
              :class="{ active: theme === 'light' }"
              :aria-pressed="theme === 'light'"
              type="button"
              @click="emit('set-theme', 'light')"
            >
              ☀ 浅色
            </button>
            <button
              :class="{ active: theme === 'dark' }"
              :aria-pressed="theme === 'dark'"
              type="button"
              @click="emit('set-theme', 'dark')"
            >
              ☾ 深色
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
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
  type ComponentPublicInstance,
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
  "add-site": [initial?: { url?: string; alias?: string; username?: string }];
  "open-agent-settings": [];
  "check-updates": [];
  toast: [message: string, kind?: "info" | "error"];
}>();

const wrapRef = ref<HTMLElement | null>(null);
const hovered = ref(false);
const removingUrl = ref<string | null>(null);
const installing = ref(false);
const installStatus = ref<InstallStatusView | null>(null);

const editingAliasUrl = ref<string | null>(null);
const aliasDraft = ref("");
const savingAlias = ref(false);
const aliasInputRefs = new Map<string, HTMLInputElement>();

const siteStatuses = reactive<Record<string, SiteConnectionStatus>>({});
let closeTimer: ReturnType<typeof setTimeout> | null = null;
let verifySeq = 0;

function setAliasInputRef(
  siteUrl: string,
  el: Element | ComponentPublicInstance | null,
) {
  if (el instanceof HTMLInputElement) {
    aliasInputRefs.set(siteUrl, el);
  } else {
    aliasInputRefs.delete(siteUrl);
  }
}

const sitesAuthSignature = computed(() =>
  props.config.sites.map((s) => `${s.url}\0${s.authType}`).join("|"),
);

watch(sitesAuthSignature, () => {
  editingAliasUrl.value = null;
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
    return `${props.config.sites.length} 站点`;
  }
  return `${connectedCount.value}/${props.config.sites.length} 站点`;
});

const triggerCountBadge = computed(() => `${props.config.sites.length}`);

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

function siteStatusBadgeClass(site: StudioSiteEntry): string {
  const state = getSiteState(site).state;
  if (state === "connected") return "badge-published";
  if (state === "needs-auth") return "badge-modified";
  return "";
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
  else parts.push(site.url.replace(/^https?:\/\//i, ""));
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
  emit("update:pinned", false);
  hovered.value = false;
}

function onMouseEnter() {
  clearCloseTimer();
  hovered.value = true;
}

function onMouseLeave() {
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

async function startAliasEdit(site: StudioSiteEntry) {
  aliasDraft.value = site.alias ?? "";
  editingAliasUrl.value = site.url;
  emit("update:pinned", true);
  await nextTick();
  const input = aliasInputRefs.get(site.url);
  input?.focus();
  input?.select();
}

function cancelAliasEdit() {
  editingAliasUrl.value = null;
  aliasDraft.value = "";
}

async function saveAlias(siteUrl: string) {
  if (savingAlias.value) return;
  let normalized: string | undefined;
  try {
    normalized = normalizeSiteAlias(aliasDraft.value);
  } catch (err) {
    emit("toast", err instanceof Error ? err.message : String(err), "error");
    return;
  }
  savingAlias.value = true;
  try {
    const next = await window.studio.renameSite({
      url: siteUrl,
      alias: normalized ?? null,
    });
    editingAliasUrl.value = null;
    emit("updated", next);
    emit(
      "toast",
      normalized ? `已设置站点别名「${normalized}」` : "已清除站点别名",
    );
  } catch (err) {
    emit("toast", err instanceof Error ? err.message : String(err), "error");
  } finally {
    savingAlias.value = false;
  }
}

function openAddSite(initial?: {
  url?: string;
  alias?: string;
  username?: string;
}) {
  closePopover();
  emit("add-site", initial);
}

function reAuthSite(site: StudioSiteEntry) {
  openAddSite({
    url: site.url,
    alias: site.alias ?? undefined,
    username: site.username ?? undefined,
  });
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
  if (editingAliasUrl.value) {
    cancelAliasEdit();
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
