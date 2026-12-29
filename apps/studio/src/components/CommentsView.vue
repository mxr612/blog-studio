<template>
  <WorkspaceShell>
    <template #sidebar-header>
      <span class="sidebar-title">{{ t("comments.title") }}</span>
      <span class="badge" :class="pendingCount > 0 ? 'badge-modified' : ''">
        {{
          pendingCount > 0
            ? t("comments.pendingCount", { count: pendingCount })
            : t("comments.totalCount", { count: total })
        }}
      </span>
    </template>

    <template #sidebar-top>
      <input
        v-model="search"
        class="search-input"
        :placeholder="t('comments.searchPlaceholder')"
      />
    </template>

    <template #sidebar-list>
      <div v-if="loading" class="muted" style="padding: 16px">
        {{ t("comments.loading") }}
      </div>
      <div
        v-else-if="filteredComments.length === 0"
        class="muted"
        style="padding: 16px"
      >
        {{ search.trim() ? t("comments.noMatch") : t("comments.empty") }}
      </div>
      <button
        v-for="item in filteredComments"
        :key="item.key"
        class="post-item"
        :class="{ active: selected?.key === item.key }"
        type="button"
        @click="selectedKey = item.key"
      >
        <div class="post-item-title">{{ item.author || t("comments.anonymous") }}</div>
        <div class="post-item-excerpt">{{ item.body }}</div>
        <div class="post-item-meta">
          <span class="badge badge-site">{{ item.siteName }}</span>
          <span class="badge" :class="statusBadgeClass(item.status)">
            {{ statusLabel(item.status) }}
          </span>
          <span>{{ formatShortDate(item.createdAt) }}</span>
          <span v-if="item.post" class="truncate">{{ item.post.title }}</span>
        </div>
      </button>
    </template>

    <template #sidebar-footer>
      <div v-if="totalPages > 1" class="sidebar-footer">
        <button
          class="btn btn-sm"
          type="button"
          :disabled="page <= 1"
          @click="changePage(page - 1)"
        >
          {{ t("comments.prevPage") }}
        </button>
        <span class="muted" style="font-size: 12px"
          >{{ page }} / {{ totalPages }}</span
        >
        <button
          class="btn btn-sm"
          type="button"
          :disabled="page >= totalPages"
          @click="changePage(page + 1)"
        >
          {{ t("comments.nextPage") }}
        </button>
      </div>
    </template>

    <template #topbar-left>
      <template v-if="selected">
        <span class="topbar-title">{{ selected.author || t("comments.anonymous") }}</span>
        <span class="badge badge-site">{{ selected.siteName }}</span>
        <span class="badge" :class="statusBadgeClass(selected.status)">
          {{ statusLabel(selected.status) }}
        </span>
        <span v-if="selected.post" class="muted topbar-meta">
          {{ t("comments.postPrefix", { title: selected.post.title }) }}
        </span>
      </template>
      <span v-else class="topbar-title">{{ t("comments.title") }}</span>
    </template>

    <template #topbar-right>
      <template v-if="selected && selected.status === 'pending'">
        <button
          class="btn btn-primary btn-sm"
          type="button"
          :disabled="saving"
          @click="process('approved')"
        >
          {{ reply.trim() ? t("comments.approveReply") : t("comments.approve") }}
        </button>
        <button
          class="btn btn-sm"
          type="button"
          :disabled="saving"
          @click="process('rejected')"
        >
          {{ t("comments.reject") }}
        </button>
        <button
          class="btn btn-danger btn-sm"
          type="button"
          :disabled="saving"
          @click="process('spam')"
        >
          {{ t("comments.markSpam") }}
        </button>
      </template>
      <button
        v-else-if="selected"
        class="btn btn-sm"
        type="button"
        :disabled="saving"
        @click="restorePending(selected)"
      >
        {{ t("comments.backToPending") }}
      </button>
    </template>

    <div v-if="!selected" class="empty-state">
      <div style="font-size: 15px; color: var(--text)">
        {{
          loading
            ? t("comments.loading")
            : search.trim()
              ? t("comments.noMatch")
              : t("comments.empty")
        }}
      </div>
    </div>

    <div v-else class="document-scroll">
      <div class="document-sheet detail-sheet">
        <div class="detail-meta-bar">
          <span>{{ formatDate(selected.createdAt) }}</span>
          <span v-if="selected.email">· {{ selected.email }}</span>
          <span v-if="selected.post">· {{ t("comments.postPrefix", { title: selected.post.title }) }}</span>
          <a
            v-if="selected.url"
            href="#"
            style="color: var(--accent)"
            @click.prevent="openUrl(selected.url)"
          >
            {{ selected.url }}
          </a>
        </div>

        <div class="comment-body-box">{{ selected.body }}</div>

        <div v-if="selected.status === 'pending'" class="field-group">
          <label class="field-label"
            >{{ t("comments.quickReplyLabel") }}</label
          >
          <textarea
            v-model="reply"
            class="field-textarea"
            rows="6"
            :placeholder="t('comments.quickReplyPlaceholder')"
          />
        </div>
      </div>
    </div>
  </WorkspaceShell>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { dateLocale, t } from "../i18n";
import type { CommentItem, StudioSiteEntry } from "../types/studio";
import WorkspaceShell from "./WorkspaceShell.vue";

const props = defineProps<{
  sites: StudioSiteEntry[];
  /** Whether the tab is currently shown; the view stays mounted while hidden. */
  active?: boolean;
}>();

const emit = defineEmits<{
  toast: [message: string, kind?: "info" | "error"];
}>();

const loading = ref(true);
const saving = ref(false);
const comments = ref<CommentItem[]>([]);
const pendingCount = ref(0);
const page = ref(1);
const total = ref(0);
const totalPages = ref(1);
const selectedKey = ref("");
const search = ref("");
const reply = ref("");
let loadSeq = 0;

const sitesSignature = computed(() =>
  props.sites.map((s) => `${s.url}\0${s.authType}\0${s.alias ?? ""}`).join("|"),
);

const filteredComments = computed(() => {
  const q = search.value.trim().toLowerCase();
  return comments.value
    .filter((item) => item.status === "pending" || item.status === "approved")
    .filter((item) => {
      if (!q) return true;
      return [
        item.author,
        item.body,
        item.post?.title,
        item.url,
        item.siteName,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(q);
    })
    .sort((a, b) => {
      const rank = (status: CommentItem["status"]) =>
        status === "pending" ? 0 : 1;
      const rankDiff = rank(a.status) - rank(b.status);
      if (rankDiff !== 0) return rankDiff;
      return (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0);
    });
});

const selected = computed(
  () =>
    filteredComments.value.find((c) => c.key === selectedKey.value) ??
    filteredComments.value[0] ??
    null,
);

watch(
  () => selected.value?.key ?? "",
  () => {
    reply.value = "";
  },
);

function statusLabel(status: string) {
  if (status === "approved") return t("comments.statusApproved");
  if (status === "rejected") return t("comments.statusRejected");
  if (status === "spam") return t("comments.statusSpam");
  return t("comments.statusPending");
}

function statusBadgeClass(status: string) {
  if (status === "approved") return "badge-published";
  if (status === "pending") return "badge-modified";
  if (status === "rejected" || status === "spam") return "badge-danger";
  return "";
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleString(dateLocale.value);
}

function formatShortDate(iso: string) {
  return iso.slice(0, 10);
}

function openUrl(url: string) {
  void window.studio.openExternal(url);
}

function isAuthError(err: unknown) {
  return err instanceof Error && err.message.includes("AUTH_REQUIRED");
}

async function load(silent = false, allowClamp = true) {
  if (props.sites.length === 0) {
    comments.value = [];
    pendingCount.value = 0;
    total.value = 0;
    totalPages.value = 1;
    loading.value = false;
    return;
  }
  const seq = ++loadSeq;
  const reqSig = sitesSignature.value;
  loadInFlight = true;
  if (!silent && comments.value.length === 0) {
    loading.value = true;
  }
  try {
    const res = await window.studio.listComments({
      page: page.value,
      status: "pending,approved",
    });
    if (seq !== loadSeq || sitesSignature.value !== reqSig) {
      return;
    }
    if (allowClamp && res.totalPages >= 1 && page.value > res.totalPages) {
      page.value = res.totalPages;
      await load(silent, false);
      return;
    }
    comments.value = res.items;
    pendingCount.value =
      res.pendingCount ??
      res.items.filter((item) => item.status === "pending").length;
    page.value = res.page;
    total.value = res.total;
    totalPages.value = res.totalPages;
    lastLoadedAtMs = Date.now();
    if (
      !filteredComments.value.some((item) => item.key === selectedKey.value)
    ) {
      selectedKey.value = filteredComments.value[0]?.key ?? "";
    }
  } catch (err) {
    if (seq === loadSeq && !silent && !isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  } finally {
    if (seq === loadSeq) {
      loadInFlight = false;
      loading.value = false;
    }
  }
}

async function process(status: string) {
  if (!selected.value) return;
  saving.value = true;
  try {
    const res = await window.studio.moderateComment(selected.value.id, {
      status,
      reply: reply.value,
      siteUrl: selected.value.siteUrl,
    });
    reply.value = "";
    if (status === "spam") {
      const cascadedCount = res.cascadedCount ?? 0;
      const rulesCount = res.addedRules?.length ?? 0;
      if (cascadedCount > 0 && rulesCount > 0) {
        emit(
          "toast",
          t("comments.spamBoth", {
            cascaded: cascadedCount,
            rules: rulesCount,
          }),
        );
      } else if (cascadedCount > 0) {
        emit("toast", t("comments.spamCascaded", { cascaded: cascadedCount }));
      } else if (rulesCount > 0) {
        emit("toast", t("comments.spamRules", { rules: rulesCount }));
      } else {
        emit("toast", t("comments.spamDone"));
      }
    } else {
      emit("toast", t("comments.saved"));
    }
    await load();
  } catch (err) {
    if (!isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  } finally {
    saving.value = false;
  }
}

async function restorePending(item: CommentItem) {
  saving.value = true;
  try {
    await window.studio.moderateComment(item.id, {
      status: "pending",
      siteUrl: item.siteUrl,
    });
    emit("toast", t("comments.returnedPending"));
    await load();
  } catch (err) {
    if (!isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  } finally {
    saving.value = false;
  }
}

function changePage(next: number) {
  page.value = next;
  void load();
}

const unsubscribers: (() => void)[] = [];

const FOCUS_LOAD_COOLDOWN_MS = 15_000;
const HIDDEN_FOCUS_LOAD_COOLDOWN_MS = 60_000;
let loadInFlight = false;
let lastLoadedAtMs = 0;

function onWindowFocus() {
  if (loadInFlight) return;
  const cooldown = props.active
    ? FOCUS_LOAD_COOLDOWN_MS
    : HIDDEN_FOCUS_LOAD_COOLDOWN_MS;
  if (Date.now() - lastLoadedAtMs < cooldown) return;
  void load(true);
}

// Mounted at startup to prefetch; refresh in place (no spinner once rows
// exist) each time the tab is shown.
watch(
  () => props.active,
  (active) => {
    if (active) void load();
  },
);

watch(sitesSignature, () => {
  comments.value = [];
  pendingCount.value = 0;
  page.value = 1;
  total.value = 0;
  totalPages.value = 1;
  selectedKey.value = "";
  search.value = "";
  reply.value = "";
  loading.value = true;
  void load(false);
});

onMounted(() => {
  void load();
  window.addEventListener("focus", onWindowFocus);
  unsubscribers.push(
    () => window.removeEventListener("focus", onWindowFocus),
    window.studio.onBridgeRefresh(() => {
      void load(true);
    }),
    window.studio.onConfigChanged(() => {
      if (props.sites.length > 0) {
        void load(true);
      }
    }),
  );
});

onBeforeUnmount(() => {
  for (const unsub of unsubscribers) unsub();
});
</script>
