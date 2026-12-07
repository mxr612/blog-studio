<template>
  <div v-if="!config" class="empty-state" style="height: 100vh">
    正在加载 Blog Studio...
  </div>

  <LoginScreen
    v-else-if="!isAuthenticated"
    :config="config"
    @logged-in="onConfigUpdated"
    @toast="showToast"
  />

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
        <span class="rail-icon">{{ item.icon }}</span>
        <span>{{ item.label }}</span>
      </button>

      <div class="rail-spacer" />

      <RailAccountMenu
        v-model:pinned="menuPinned"
        :config="config"
        :theme="themePreference"
        @updated="onConfigUpdated"
        @set-theme="applyTheme"
        @add-site="openAddSiteModal"
        @toast="showToast"
      />
    </nav>

    <main class="studio-main">
      <div
        v-if="visibleNavItems.length === 0"
        class="empty-state"
        style="height: 100%"
      >
        <div style="text-align: center; max-width: 340px">
          <div style="font-size: 15px; font-weight: 600; margin-bottom: 6px">
            当前站点未启用管理模块
          </div>
          <div class="muted" style="font-size: 13px; line-height: 1.6">
            当前站点服务端未启用文章、评论或友链管理模块，请在服务端配置中开启对应功能。
          </div>
        </div>
      </div>
      <PostsWorkspace
        v-if="enabledFeatures.posts"
        v-show="tab === 'posts'"
        :config="config"
        @toast="showToast"
      />
      <KeepAlive>
        <CommentsView
          v-if="enabledFeatures.comments && tab === 'comments'"
          :site-key="siteKey"
          @toast="showToast"
        />
      </KeepAlive>
      <KeepAlive>
        <LinksView
          v-if="enabledFeatures.links && tab === 'links'"
          :site-key="siteKey"
          @toast="showToast"
        />
      </KeepAlive>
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
  </div>

  <div v-if="toast" class="toast" :class="{ error: toast.kind === 'error' }">
    {{ toast.message }}
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { siteDisplayName } from "@mxr612/blog-cli/site-utils";
import AddSiteModal from "./components/AddSiteModal.vue";
import CommentsView from "./components/CommentsView.vue";
import LinksView from "./components/LinksView.vue";
import LoginScreen from "./components/LoginScreen.vue";
import PostsWorkspace from "./components/PostsWorkspace.vue";
import RailAccountMenu from "./components/RailAccountMenu.vue";
import type {
  SiteFeatures,
  StudioConfigView,
  ThemePreference,
} from "./types/studio";

type TabId = "posts" | "comments" | "links";

const navItems: { id: TabId; icon: string; label: string }[] = [
  { id: "posts", icon: "✎", label: "文章" },
  { id: "comments", icon: "💬", label: "评论" },
  { id: "links", icon: "🔗", label: "友链" },
];

const DEFAULT_FEATURES: SiteFeatures = {
  posts: true,
  comments: true,
  links: true,
};

const tab = ref<TabId>("posts");
const config = ref<StudioConfigView | null>(null);
const menuPinned = ref(false);
const addSiteModalOpen = ref(false);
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

const isAuthenticated = computed(() =>
  Boolean(config.value && config.value.authType !== "none"),
);
const enabledFeatures = computed(
  () => config.value?.features ?? DEFAULT_FEATURES,
);
const visibleNavItems = computed(() =>
  navItems.filter((item) => enabledFeatures.value[item.id]),
);
const siteKey = computed(() =>
  config.value ? `${config.value.baseUrl}\0${config.value.username ?? ""}` : "",
);

watch(
  visibleNavItems,
  (items) => {
    if (items.length > 0 && !items.some((item) => item.id === tab.value)) {
      tab.value = items[0]!.id;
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
  if (next.authType === "none") {
    tab.value = "posts";
    menuPinned.value = false;
    addSiteModalOpen.value = false;
  }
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

function onSiteAuthenticated(next: StudioConfigView, postCount: number | null) {
  addSiteModalOpen.value = false;
  onConfigUpdated(next);
  const countSuffix = typeof postCount === "number" ? `（${postCount} 篇）` : "";
  showToast(
    `已连接 ${siteDisplayName(next.baseUrl, next.siteAlias)}${countSuffix}`,
  );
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
    showToast(err instanceof Error ? err.message : String(err), "error");
  }

  unsubMenu = window.studio.onMenuCommand((cmd) => {
    if (cmd === "open-settings" && isAuthenticated.value) {
      menuPinned.value = true;
    } else if (cmd === "add-site" && isAuthenticated.value) {
      openAddSiteModal();
    }
  });
  unsubConfig = window.studio.onConfigChanged((next) => {
    onConfigUpdated(next);
  });
});

onBeforeUnmount(() => {
  colorSchemeMedia.removeEventListener("change", onSystemThemeChange);
  if (toastTimer) clearTimeout(toastTimer);
  unsubTheme?.();
  unsubMenu?.();
  unsubConfig?.();
});
</script>
