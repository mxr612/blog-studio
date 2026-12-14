<template>
  <div v-if="!config" class="empty-state" style="height: 100vh">
    正在加载 Blog Studio...
  </div>

  <div v-else class="studio-shell">
    <nav class="app-rail" aria-label="Blog Studio Navigation">
      <div class="rail-drag-top" aria-hidden="true" />

      <button
        v-for="item in visibleNavItems"
        :key="item.id"
        class="rail-btn"
        :class="{ active: tab === item.id }"
        type="button"
        @click="tab = item.id"
      >
        <component :is="item.icon" class="rail-icon" :size="18" :stroke-width="1.75" aria-hidden="true" />
        <span>{{ item.label }}</span>
      </button>

      <div class="rail-spacer" />

      <RailAccountMenu
        v-model:pinned="menuPinned"
        :config="config"
        :theme="themePreference"
        :agent-settings="agentSettings"
        @updated="onConfigUpdated"
        @set-theme="applyTheme"
        @add-site="openAddSiteModal"
        @open-agent-settings="agentSettingsModalOpen = true"
        @check-updates="updateBanner?.checkNow()"
        @toast="showToast"
      />
    </nav>

    <main class="studio-main">
      <PostsWorkspace
        v-show="tab === 'posts'"
        :config="config"
        :recently-added-site-url="recentlyAddedSiteUrl"
        :recently-added-site-seq="recentlyAddedSiteSeq"
        :agent-configured="Boolean(agentSettings?.configured)"
        :agent-edit-permission="agentSettings?.editPermission ?? 'propose'"
        @add-site="openAddSiteModal"
        @open-agent-settings="agentSettingsModalOpen = true"
        @update-agent-permission="onUpdateAgentPermission"
        @toast="showToast"
      />
      <!-- Mounted eagerly (hidden until selected) so their data is prefetched
           at startup instead of loading on first click. -->
      <CommentsView
        v-if="commentSites.length > 0"
        v-show="tab === 'comments'"
        :sites="commentSites"
        :active="tab === 'comments'"
        @toast="showToast"
      />
      <LinksView
        v-if="linkSites.length > 0"
        v-show="tab === 'links'"
        :sites="linkSites"
        :active="tab === 'links'"
        @toast="showToast"
      />
    </main>

    <AddSiteModal
      :open="addSiteModalOpen"
      :initial-url="addSiteInitial.url"
      :initial-alias="addSiteInitial.alias"
      :initial-username="addSiteInitial.username"
      :start-at-credentials="addSiteInitial.startAtCredentials"
      @close="addSiteModalOpen = false"
      @authenticated="onSiteAuthenticated"
    />

    <AgentSettingsModal
      :open="agentSettingsModalOpen"
      @close="agentSettingsModalOpen = false"
      @saved="onAgentSettingsSaved"
    />
  </div>

  <UpdateBanner ref="updateBanner" @toast="showToast" />

  <div v-if="toast" class="toast" :class="{ error: toast.kind === 'error' }">
    {{ toast.message }}
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, type Component } from "vue";
import { Link, MessageSquare, PenLine } from "lucide-vue-next";
import { siteDisplayName } from "@mxr612/blog-cli/site-utils";
import AddSiteModal from "./components/AddSiteModal.vue";
import AgentSettingsModal from "./components/AgentSettingsModal.vue";
import CommentsView from "./components/CommentsView.vue";
import LinksView from "./components/LinksView.vue";
import PostsWorkspace from "./components/PostsWorkspace.vue";
import RailAccountMenu from "./components/RailAccountMenu.vue";
import UpdateBanner from "./components/UpdateBanner.vue";
import type {
  AgentEditPermission,
  AgentSettingsView,
  StudioConfigView,
  ThemePreference,
} from "./types/studio";

type TabId = "posts" | "comments" | "links";

const navItems: { id: TabId; icon: Component; label: string }[] = [
  { id: "posts", icon: PenLine, label: "文章" },
  { id: "comments", icon: MessageSquare, label: "评论" },
  { id: "links", icon: Link, label: "友链" },
];

const tab = ref<TabId>("posts");
const updateBanner = ref<InstanceType<typeof UpdateBanner> | null>(null);
const config = ref<StudioConfigView | null>(null);
const menuPinned = ref(false);
const addSiteModalOpen = ref(false);
const agentSettingsModalOpen = ref(false);
const agentSettings = ref<AgentSettingsView | null>(null);
const recentlyAddedSiteUrl = ref<string | null>(null);
const recentlyAddedSiteSeq = ref(0);
const addSiteInitial = ref<{
  url?: string;
  alias?: string;
  username?: string;
  startAtCredentials?: boolean;
}>({});
const toast = ref<{ message: string; kind: "info" | "error" } | null>(null);
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let unsubMenu: (() => void) | null = null;
let unsubConfig: (() => void) | null = null;
let unsubTheme: (() => void) | null = null;
let unsubAgent: (() => void) | null = null;

const connectedSites = computed(() =>
  (config.value?.sites ?? []).filter((site) => site.authType !== "none"),
);
const commentSites = computed(() =>
  connectedSites.value.filter((site) => site.features?.comments),
);
const linkSites = computed(() =>
  connectedSites.value.filter((site) => site.features?.links),
);
const visibleNavItems = computed(() =>
  navItems.filter((item) => {
    if (item.id === "posts") return true;
    if (item.id === "comments") return commentSites.value.length > 0;
    if (item.id === "links") return linkSites.value.length > 0;
    return false;
  }),
);

watch(
  visibleNavItems,
  (items) => {
    if (!items.some((item) => item.id === tab.value)) {
      tab.value = "posts";
    }
  },
  { immediate: true },
);

function normalizeCachedTheme(value: unknown): ThemePreference {
  if (value === "light" || value === "dark" || value === "system") {
    return value;
  }
  return "system";
}

function readCachedTheme(): ThemePreference {
  try {
    return normalizeCachedTheme(localStorage.getItem("studio_theme"));
  } catch {
    return "system";
  }
}

function saveCachedTheme(theme: ThemePreference) {
  try {
    localStorage.setItem("studio_theme", theme);
  } catch {
    // Ignore storage quota / restricted errors
  }
}

function resolveDarkForTheme(
  theme: ThemePreference,
  isSystemDark: boolean,
): boolean {
  if (theme === "dark") return true;
  if (theme === "light") return false;
  return isSystemDark;
}

const colorSchemeMedia = window.matchMedia("(prefers-color-scheme: dark)");
const systemDark = ref(colorSchemeMedia.matches);
const themePreference = ref<ThemePreference>(readCachedTheme());
const resolvedDark = ref(
  resolveDarkForTheme(themePreference.value, systemDark.value),
);

function onSystemThemeChange(event: MediaQueryListEvent) {
  systemDark.value = event.matches;
  if (themePreference.value === "system") {
    resolvedDark.value = event.matches;
  }
}

watch(
  resolvedDark,
  (isDark) => {
    document.documentElement.classList.toggle("dark", isDark);
  },
  { immediate: true },
);

function onConfigUpdated(next: StudioConfigView) {
  config.value = next;
}

function openAddSiteModal(initial?: {
  url?: string;
  alias?: string;
  username?: string;
}) {
  addSiteInitial.value = initial?.url
    ? {
        url: initial.url,
        alias: initial.alias ?? "",
        username: initial.username ?? "admin",
        startAtCredentials: true,
      }
    : {};
  addSiteModalOpen.value = true;
}

function onSiteAuthenticated(
  next: StudioConfigView,
  postCount: number | null,
  siteUrl?: string,
) {
  addSiteModalOpen.value = false;
  onConfigUpdated(next);
  const addedUrl = siteUrl || next.baseUrl || null;
  if (addedUrl) {
    recentlyAddedSiteUrl.value = addedUrl;
    recentlyAddedSiteSeq.value += 1;
  }
  const matchedSite = addedUrl
    ? next.sites.find((site) => site.url === addedUrl)
    : null;
  const label = addedUrl
    ? siteDisplayName(addedUrl, matchedSite?.alias ?? next.siteAlias)
    : siteDisplayName(next.baseUrl, next.siteAlias);
  const countSuffix = typeof postCount === "number" ? `（${postCount} 篇）` : "";
  showToast(`已连接 ${label}${countSuffix}`);
}

function onAgentSettingsSaved(next: AgentSettingsView) {
  agentSettings.value = next;
  const prefix = next.source === "pi" ? "Pi · " : "";
  showToast(
    `已保存写作助手设置（${prefix}${next.activeProviderLabel} · ${next.activeModelLabel}）`,
  );
}

async function onUpdateAgentPermission(permission: AgentEditPermission) {
  if (typeof window.studio?.saveAgentSettings !== "function") return;
  try {
    agentSettings.value = await window.studio.saveAgentSettings({
      editPermission: permission,
    });
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), "error");
  }
}

function showToast(message: string, kind: "info" | "error" = "info") {
  toast.value = { message, kind };
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.value = null;
  }, 3600);
}

async function applyTheme(next: ThemePreference) {
  const normalized = normalizeCachedTheme(next);
  themePreference.value = normalized;
  resolvedDark.value = resolveDarkForTheme(normalized, systemDark.value);
  saveCachedTheme(normalized);
  if (typeof window.studio?.setTheme === "function") {
    try {
      const synced = await window.studio.setTheme(normalized);
      themePreference.value = synced.theme;
      resolvedDark.value = synced.shouldUseDarkColors;
      saveCachedTheme(synced.theme);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), "error");
    }
  }
}

onMounted(async () => {
  colorSchemeMedia.addEventListener("change", onSystemThemeChange);

  if (typeof window.studio?.onThemeUpdated === "function") {
    unsubTheme = window.studio.onThemeUpdated((prefs) => {
      themePreference.value = prefs.theme;
      resolvedDark.value = prefs.shouldUseDarkColors;
      saveCachedTheme(prefs.theme);
    });
  }

  if (typeof window.studio?.getPreferences === "function") {
    try {
      const prefs = await window.studio.getPreferences();
      themePreference.value = prefs.theme;
      resolvedDark.value = prefs.shouldUseDarkColors;
      saveCachedTheme(prefs.theme);
    } catch {
      // Keep local fallback when IPC preferences are unavailable
    }
  }

  try {
    onConfigUpdated(await window.studio.getConfig());
  } catch (err) {
    onConfigUpdated({
      baseUrl: "",
      siteAlias: null,
      authSource: "none",
      authType: "none",
      username: null,
      configPath: "",
      features: { posts: true, comments: false, links: false },
      detectedFeatures: null,
      sites: [],
      bridge: { running: false, bridgeFilePath: "" },
    });
    showToast(err instanceof Error ? err.message : String(err), "error");
  }

  if (typeof window.studio?.getAgentSettings === "function") {
    try {
      agentSettings.value = await window.studio.getAgentSettings();
    } catch {
      // Non-fatal if agent settings not initialized yet
    }
  }

  unsubMenu = window.studio.onMenuCommand((cmd) => {
    if (cmd === "check-updates") {
      void updateBanner.value?.checkNow();
      return;
    }
    if (!config.value) return;
    if (cmd === "open-settings") {
      menuPinned.value = true;
    } else if (cmd === "add-site") {
      openAddSiteModal();
    }
  });
  unsubConfig = window.studio.onConfigChanged((next) => {
    onConfigUpdated(next);
  });
  if (typeof window.studio?.onAgentEvent === "function") {
    unsubAgent = window.studio.onAgentEvent((event) => {
      if (event.type === "settings_changed") {
        agentSettings.value = event.settings;
      }
    });
  }
});

onBeforeUnmount(() => {
  colorSchemeMedia.removeEventListener("change", onSystemThemeChange);
  if (toastTimer) clearTimeout(toastTimer);
  unsubTheme?.();
  unsubMenu?.();
  unsubConfig?.();
  unsubAgent?.();
});
</script>
