<template>
  <WorkspaceShell>
    <template #sidebar-header>
      <span class="sidebar-title">评论审核</span>
      <span class="badge" :class="pendingCount > 0 ? 'badge-modified' : ''">
        {{ pendingCount > 0 ? `${pendingCount} 条待审` : `共 ${total} 条` }}
      </span>
    </template>

    <template #sidebar-top>
      <input
        v-model="search"
        class="search-input"
        placeholder="搜索评论者、内容或文章..."
      />
    </template>

    <template #sidebar-list>
      <div v-if="loading" class="muted" style="padding: 16px">
        加载评论中...
      </div>
      <div
        v-else-if="filteredComments.length === 0"
        class="muted"
        style="padding: 16px"
      >
        {{ search.trim() ? "暂无匹配评论" : "暂无评论" }}
      </div>
      <button
        v-for="item in filteredComments"
        :key="item.key"
        class="post-item"
        :class="{ active: selected?.key === item.key }"
        type="button"
        @click="selectedKey = item.key"
      >
        <div class="post-item-title">{{ item.author || "匿名访客" }}</div>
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
          上一页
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
          下一页
        </button>
      </div>
    </template>

    <template #topbar-left>
      <template v-if="selected">
        <span class="topbar-title">{{ selected.author || "匿名访客" }}</span>
        <span class="badge badge-site">{{ selected.siteName }}</span>
        <span class="badge" :class="statusBadgeClass(selected.status)">
          {{ statusLabel(selected.status) }}
        </span>
        <span v-if="selected.post" class="muted topbar-meta">
          文章：{{ selected.post.title }}
        </span>
      </template>
      <span v-else class="topbar-title">评论审核</span>
    </template>

    <template #topbar-right>
      <template v-if="selected && selected.status === 'pending'">
        <button
          class="btn btn-primary btn-sm"
          type="button"
          :disabled="saving"
          @click="process('approved')"
        >
          {{ reply.trim() ? "批准并回复" : "批准" }}
        </button>
        <button
          class="btn btn-sm"
          type="button"
          :disabled="saving"
          @click="process('rejected')"
        >
          拒绝
        </button>
        <button
          class="btn btn-danger btn-sm"
          type="button"
          :disabled="saving"
          @click="process('spam')"
        >
          标记垃圾
        </button>
      </template>
      <button
        v-else-if="selected"
        class="btn btn-sm"
        type="button"
        :disabled="saving"
        @click="restorePending(selected)"
      >
        退回待审
      </button>
    </template>

    <div v-if="!selected" class="empty-state">
      <div style="font-size: 15px; color: var(--text)">
        {{
          loading
            ? "加载评论中..."
            : search.trim()
              ? "暂无匹配评论"
              : "暂无评论"
        }}
      </div>
    </div>

    <div v-else class="document-scroll">
      <div class="document-sheet detail-sheet">
        <div class="detail-meta-bar">
          <span>{{ formatDate(selected.createdAt) }}</span>
          <span v-if="selected.email">· {{ selected.email }}</span>
          <span v-if="selected.post">· 文章：{{ selected.post.title }}</span>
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
            >快捷回复（可选，填写后批准时同时发布回复）</label
          >
          <textarea
            v-model="reply"
            class="field-textarea"
            rows="6"
            placeholder="留空则仅执行状态变更..."
          />
        </div>
      </div>
    </div>
  </WorkspaceShell>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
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
  if (status === "approved") return "已批准";
  if (status === "rejected") return "已拒绝";
  if (status === "spam") return "垃圾";
  return "待审核";
}

function statusBadgeClass(status: string) {
  if (status === "approved") return "badge-published";
  if (status === "pending") return "badge-modified";
  if (status === "rejected" || status === "spam") return "badge-danger";
  return "";
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleString();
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
          `已标为垃圾，同步清理 ${cascadedCount} 条关联评论，更新 ${rulesCount} 条拦截规则`,
        );
      } else if (cascadedCount > 0) {
        emit("toast", `已标为垃圾，同步清理 ${cascadedCount} 条关联评论`);
      } else if (rulesCount > 0) {
        emit("toast", `已标为垃圾，已记录 ${rulesCount} 条自动拦截规则`);
      } else {
        emit("toast", "已标为垃圾");
      }
    } else {
      emit("toast", "审核结果已保存");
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
    emit("toast", "已退回待审队列");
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

function onWindowFocus() {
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
