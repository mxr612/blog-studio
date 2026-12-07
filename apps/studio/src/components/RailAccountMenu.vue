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
        :class="statusDotClass"
        aria-hidden="true"
      />
      <span class="rail-trigger-host">{{
        siteDisplayName(config.baseUrl, config.siteAlias)
      }}</span>
      <span v-if="config.sites.length > 1" class="rail-site-count">
        {{ config.sites.length }} 站点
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
      aria-label="站点状态、切换、主题与集成"
    >
      <div class="rail-popover-card">
        <!-- 1. 当前站点状态、别名编辑与退出 -->
        <div class="rail-popover-section">
          <div class="field-row" style="justify-content: space-between">
            <div class="field-row" style="gap: 6px; min-width: 0">
              <span class="rail-status-dot" :class="statusDotClass" />
              <strong style="font-size: 13px; white-space: nowrap">
                {{
                  connectionState === "connected"
                    ? "已连接站点"
                    : connectionState === "checking"
                      ? "正在连接..."
                      : "离线模式"
                }}
              </strong>
            </div>
            <span class="badge">{{ statusBadge }}</span>
          </div>

          <div class="muted rail-auth-meta">
            <span>{{ config.baseUrl }}</span>
            <span
              v-if="
                connectionState === 'connected' &&
                connectedPostCount !== null &&
                config.features.posts
              "
            >
              {{ connectedPostCount }} 篇文章
            </span>
            <span v-if="installStatus"> CLI v{{ installStatus.version }} </span>
          </div>

          <div v-if="!editingAlias" class="rail-alias-row">
            <span class="muted" style="font-size: 12px">
              {{ config.siteAlias ? `别名：${config.siteAlias}` : "未设置别名" }}
            </span>
            <button
              class="btn btn-quiet btn-xs"
              type="button"
              @click="startAliasEdit"
            >
              {{ config.siteAlias ? "编辑别名" : "设置别名" }}
            </button>
          </div>
          <form
            v-else
            class="rail-alias-form"
            @submit.prevent="saveAlias"
          >
            <input
              ref="aliasInputRef"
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

          <div
            v-if="connectionState === 'offline' && connectionError"
            class="rail-check-note error"
          >
            {{ connectionError }}
          </div>

          <div class="field-row" style="justify-content: space-between">
            <span class="muted" style="font-size: 12px">
              {{
                config.authType === "bearer"
                  ? "Bearer Token"
                  : `已登录${config.username ? `（${config.username}）` : ""}`
              }}
            </span>
            <button
              class="btn btn-danger btn-sm"
              type="button"
              :disabled="loggingOut"
              @click="logoutSite(config.baseUrl)"
            >
              {{ loggingOut ? "退出中..." : "退出登录" }}
            </button>
          </div>
        </div>

        <!-- 2. 多站点切换与添加 -->
        <div class="rail-popover-section">
          <div class="field-row" style="justify-content: space-between">
            <div class="field-row" style="gap: 6px">
              <span style="font-size: 13px; font-weight: 500">站点</span>
              <span
                v-if="config.sites.length > 1"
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

          <div v-if="otherSites.length > 0" class="rail-saved-sites">
            <div
              v-for="site in otherSites"
              :key="site.url"
              class="rail-saved-row"
            >
              <button
                class="btn btn-quiet btn-sm rail-site-switch"
                type="button"
                :title="site.url"
                @click="onSelectOtherSite(site)"
              >
                <span class="rail-site-item">
                  <span class="rail-site-name">
                    {{ siteDisplayName(site.url, site.alias) }}
                    <span
                      v-if="site.authType === 'none'"
                      class="badge badge-modified"
                    >
                      需登录
                    </span>
                  </span>
                  <span
                    v-if="site.alias || site.username"
                    class="rail-site-sub"
                  >
                    {{
                      [site.alias ? siteHostLabel(site.url) : "", site.username]
                        .filter(Boolean)
                        .join(" · ")
                    }}
                  </span>
                </span>
              </button>
              <button
                class="btn btn-quiet btn-sm"
                type="button"
                @click="logoutSite(site.url)"
              >
                移除
              </button>
            </div>
          </div>
        </div>

        <!-- 3. 外观主题 -->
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

        <!-- 4. CLI & Skill 自检安装（已自动同步且无冲突时隐藏） -->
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
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  normalizeSiteAlias,
  siteDisplayName,
  siteHostLabel,
} from "@mxr612/blog-cli/site-utils";
import type {
  InstallStatusView,
  StudioConfigView,
  StudioSiteEntry,
  ThemePreference,
} from "../types/studio";

const props = defineProps<{
  config: StudioConfigView;
  theme: ThemePreference;
  pinned: boolean;
}>();

const emit = defineEmits<{
  "update:pinned": [value: boolean];
  updated: [config: StudioConfigView];
  "set-theme": [theme: ThemePreference];
  "add-site": [initial?: { url?: string; alias?: string; username?: string }];
  toast: [message: string, kind?: "info" | "error"];
}>();

const wrapRef = ref<HTMLElement | null>(null);
const hovered = ref(false);
const loggingOut = ref(false);
const installing = ref(false);
const installStatus = ref<InstallStatusView | null>(null);

const editingAlias = ref(false);
const aliasDraft = ref(props.config.siteAlias ?? "");
const savingAlias = ref(false);
const aliasInputRef = ref<HTMLInputElement | null>(null);

const connectionState = ref<"checking" | "connected" | "offline">("checking");
const connectedPostCount = ref<number | null>(null);
const connectionError = ref("");
let closeTimer: ReturnType<typeof setTimeout> | null = null;
let verifySeq = 0;

watch(
  () => [props.config.baseUrl, props.config.authType, props.config.authSource],
  ([nextUrl], [prevUrl]) => {
    if (nextUrl !== prevUrl) {
      connectionState.value = "checking";
      connectedPostCount.value = null;
      connectionError.value = "";
      editingAlias.value = false;
      aliasDraft.value = props.config.siteAlias ?? "";
    }
    void verifyConnection();
  },
);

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

const otherSites = computed(() =>
  props.config.sites.filter((site) => site.url !== props.config.baseUrl),
);

const statusDotClass = computed(() => {
  if (connectionState.value === "connected") return "ok";
  if (connectionState.value === "offline") return "error";
  return "idle";
});

const statusBadge = computed(() => {
  if (connectionState.value === "checking") return "自动验证中";
  if (connectionState.value === "connected") {
    return `${props.config.authType} · ${props.config.authSource}`;
  }
  return "离线模式";
});

const triggerTitle = computed(() => {
  const label =
    connectionState.value === "connected"
      ? `已连接 (${props.config.authType})`
      : connectionState.value === "checking"
        ? "正在验证连接"
        : "离线模式";
  const aliasPart = props.config.siteAlias ? ` (${props.config.siteAlias})` : "";
  return `${props.config.baseUrl}${aliasPart} · ${label}`;
});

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

async function startAliasEdit() {
  aliasDraft.value = props.config.siteAlias ?? "";
  editingAlias.value = true;
  emit("update:pinned", true);
  await nextTick();
  aliasInputRef.value?.focus();
  aliasInputRef.value?.select();
}

function cancelAliasEdit() {
  editingAlias.value = false;
  aliasDraft.value = props.config.siteAlias ?? "";
}

async function saveAlias() {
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
      url: props.config.baseUrl,
      alias: normalized ?? null,
    });
    editingAlias.value = false;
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

function onSelectOtherSite(site: StudioSiteEntry) {
  if (site.authType === "none") {
    openAddSite({
      url: site.url,
      alias: site.alias ?? undefined,
      username: site.username ?? undefined,
    });
    return;
  }
  void switchSite(site.url);
}

async function checkInstallStatus() {
  try {
    installStatus.value = await window.studio.getInstallStatus();
  } catch {
    // Non-fatal during startup/focus self-check
  }
}

async function verifyConnection() {
  const seq = ++verifySeq;
  if (connectionState.value !== "connected") {
    connectionState.value = "checking";
  }
  try {
    const res = await window.studio.testConnection(props.config.baseUrl);
    if (seq !== verifySeq) return;
    connectionState.value = "connected";
    connectedPostCount.value = res.postCount;
    connectionError.value = "";
  } catch (err) {
    if (seq !== verifySeq) return;
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("AUTH_REQUIRED")) return;
    connectionState.value = "offline";
    connectedPostCount.value = null;
    connectionError.value = msg;
  }
}

async function switchSite(url: string) {
  closePopover();
  try {
    const next = await window.studio.switchSite(url);
    emit("updated", next);
    emit("toast", `已切换到 ${siteDisplayName(next.baseUrl, next.siteAlias)}`);
  } catch (err) {
    emit("toast", err instanceof Error ? err.message : String(err), "error");
  }
}

async function logoutSite(url: string) {
  if (loggingOut.value) return;
  loggingOut.value = true;
  try {
    const next = await window.studio.logout(url);
    emit("updated", next);
    emit("toast", `已退出 ${siteHostLabel(url)}`);
  } catch (err) {
    emit("toast", err instanceof Error ? err.message : String(err), "error");
  } finally {
    loggingOut.value = false;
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
  if (event.key === "Escape" && isOpen.value && !editingAlias.value) {
    closePopover();
  }
}

function onRefreshCheck() {
  void checkInstallStatus();
  void verifyConnection();
}

onMounted(() => {
  void checkInstallStatus();
  void verifyConnection();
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
