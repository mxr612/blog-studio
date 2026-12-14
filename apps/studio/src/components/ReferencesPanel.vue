<template>
  <div
    class="modal-card references-modal-card"
    :class="{ 'is-drag-over': dragOver }"
    role="dialog"
    aria-modal="true"
    aria-labelledby="references-modal-title"
    @dragover.prevent="dragOver = true"
    @dragleave="onDragLeave"
    @drop.prevent="onFileDrop"
  >
    <div class="modal-header">
      <h3 id="references-modal-title" class="modal-title">
        参考文献<span class="modal-title-count">({{
          citedTotal > 0 && entries.length > citedTotal
            ? `已引 ${citedTotal} / ${entries.length} 条`
            : `${entries.length} 条`
        }})</span>
      </h3>
      <button
        class="btn btn-quiet btn-sm modal-close"
        type="button"
        aria-label="关闭"
        @click="emit('close')"
      >
        <X :size="16" aria-hidden="true" />
      </button>
    </div>

    <div class="references-modal-body">

    <div class="references-controls">
      <label class="references-field">
        <span class="references-field-label">引用样式</span>
        <select
          class="references-select"
          :value="citationStyle"
          @change="onStyleChange"
        >
          <option
            v-for="style in CITATION_STYLES"
            :key="style"
            :value="style"
          >
            {{ CITATION_STYLE_LABELS[style] }}
          </option>
        </select>
      </label>

      <div class="references-bib-actions">
        <input
          ref="fileInputRef"
          type="file"
          accept=".bib,.bibtex"
          style="display: none"
          @change="onFilePicked"
        />
        <button
          type="button"
          class="btn btn-sm"
          style="flex: 1"
          @click="fileInputRef?.click()"
        >
          {{ entries.length > 0 ? "上传覆盖 .bib" : "上传 .bib 文件" }}
        </button>
        <button
          v-if="(bibliography ?? '').trim()"
          type="button"
          class="btn btn-quiet btn-sm"
          title="清空当前文章的 .bib 数据"
          @click="emit('clear-bib')"
        >
          清空
        </button>
      </div>
      <p v-if="uploadError" class="references-error">{{ uploadError }}</p>
      <p v-else-if="entries.length > 0" class="references-hint">
        仅正文实际引用的条目会随文章保存至同目录 .bib 与站点
      </p>
    </div>

    <div class="zotero-box">
      <div class="zotero-box-head">
        <span class="zotero-box-title">
          <span
            class="zotero-dot"
            :class="{
              synced: zoteroBinding && zoteroStatus === 'synced',
              syncing: zoteroBinding && zoteroStatus === 'syncing',
              offline:
                zoteroBinding &&
                (zoteroStatus === 'offline' || zoteroStatus === 'error'),
            }"
          />
          Zotero 本地联动
        </span>
        <button
          type="button"
          class="btn btn-quiet btn-xs"
          @click="portEditorOpen = !portEditorOpen"
        >
          端口 {{ portInput }}
        </button>
      </div>

      <div v-if="portEditorOpen" class="zotero-port-row">
        <label class="zotero-port-label">
          <span>本地端口</span>
          <input
            v-model.number="portInput"
            type="number"
            min="1"
            max="65535"
            class="zotero-port-input"
          />
        </label>
        <button
          type="button"
          class="btn btn-quiet btn-xs"
          @click="loadCollections({ autoDiscover: true, ignoreManualPort: true })"
        >
          自动检测
        </button>
      </div>

      <template v-if="zoteroBinding && !pickerOpen">
        <div class="zotero-bound-path" :title="zoteroBinding.collectionPath">
          {{ zoteroBinding.collectionPath || zoteroBinding.collectionKey }}
        </div>
        <div class="zotero-status-line">
          <span v-if="zoteroStatus === 'syncing'">同步中…</span>
          <span v-else-if="zoteroStatus === 'synced'">
            已同步{{ syncedTimeLabel ? ` · ${syncedTimeLabel}` : "" }}
          </span>
          <span v-else-if="zoteroStatus === 'offline'">
            Zotero 未运行
          </span>
          <span v-else-if="zoteroStatus === 'error'">
            未找到该文件夹
          </span>
          <span v-else>已绑定</span>
        </div>
        <div class="zotero-actions">
          <button
            type="button"
            class="btn btn-xs"
            :disabled="zoteroStatus === 'syncing'"
            @click="emit('sync-zotero')"
          >
            同步
          </button>
          <button
            type="button"
            class="btn btn-quiet btn-xs"
            @click="openZoteroPicker"
          >
            更换
          </button>
          <button
            type="button"
            class="btn btn-quiet btn-xs"
            @click="emit('unbind-zotero')"
          >
            解绑
          </button>
        </div>
      </template>

      <template v-else-if="!pickerOpen">
        <button
          type="button"
          class="btn btn-sm"
          style="width: 100%"
          @click="openZoteroPicker"
        >
          选择 Zotero 文件夹同步…
        </button>
      </template>

      <div v-else class="zotero-picker">
        <div v-if="loadingCollections" class="muted" style="font-size: 12px">
          正在读取本地 Zotero 文件夹…
        </div>
        <template v-else-if="zoteroOffline">
          <p class="references-hint" style="margin: 0">
            未连接到本地 Zotero（127.0.0.1:{{ validPort }}），请确认已启动并开启本地 API。
          </p>
          <div class="zotero-actions">
            <button
              type="button"
              class="btn btn-xs"
              @click="loadCollections()"
            >
              重试
            </button>
            <button
              type="button"
              class="btn btn-quiet btn-xs"
              @click="pickerOpen = false"
            >
              收起
            </button>
          </div>
        </template>
        <template v-else>
          <input
            v-model="collectionQuery"
            class="references-search"
            placeholder="筛选 Zotero 文件夹..."
          />
          <div class="zotero-collection-list">
            <button
              v-for="col in filteredCollections"
              :key="col.id"
              type="button"
              class="zotero-collection-item"
              :class="{
                active:
                  zoteroBinding?.libraryType === col.libraryType &&
                  zoteroBinding?.libraryId === col.libraryId &&
                  zoteroBinding?.collectionKey === col.collectionKey,
              }"
              @click="pickCollection(col)"
            >
              <span class="zotero-collection-name">{{ col.path }}</span>
              <span
                v-if="col.itemCount !== undefined || col.subcollectionCount"
                class="zotero-collection-count"
              >
                <template v-if="col.itemCount !== undefined && col.itemCount > 0">
                  {{ col.itemCount }} 篇
                </template>
                <template v-else-if="col.subcollectionCount">
                  {{ col.subcollectionCount }} 子目录
                </template>
              </span>
            </button>
            <div
              v-if="filteredCollections.length === 0"
              class="muted"
              style="font-size: 12px; padding: 6px"
            >
              无匹配文件夹
            </div>
          </div>
          <div class="zotero-actions">
            <button
              type="button"
              class="btn btn-quiet btn-xs"
              @click="loadCollections()"
            >
              刷新
            </button>
            <button
              type="button"
              class="btn btn-quiet btn-xs"
              @click="pickerOpen = false"
            >
              取消
            </button>
          </div>
        </template>
      </div>
    </div>

    <div v-if="(missingKeys ?? []).length > 0" class="references-missing-box">
      <div class="references-missing-title">未找到引用</div>
      <div class="references-missing-keys">
        <span
          v-for="k in missingKeys"
          :key="k"
          class="references-missing-tag"
        >
          @{{ k }}
        </span>
      </div>
    </div>

    <div class="references-list-subhead">文献列表</div>

    <div class="references-list-wrap">
      <input
        v-if="entries.length > 0"
        v-model="entryQuery"
        class="references-search"
        placeholder="搜索 key、标题、作者、年份..."
      />
      <div v-if="entries.length === 0" class="muted references-empty">
        暂无文献
      </div>
      <div v-else-if="filteredEntries.length === 0" class="muted references-empty">
        无匹配文献
      </div>
      <div v-else class="references-entry-list">
        <button
          v-for="entry in filteredEntries"
          :key="entry.key"
          type="button"
          class="references-entry-card"
          title="点击插入到编辑器光标处"
          @click="emit('insert-citation', entry.key)"
        >
          <div class="references-entry-top">
            <span class="citation-autocomplete-key">@{{ entry.key }}</span>
            <span
              class="references-usage-badge"
              :class="{ cited: (citedCounts?.[entry.key] ?? 0) > 0 }"
            >
              {{
                (citedCounts?.[entry.key] ?? 0) > 0
                  ? `已引用 ×${citedCounts?.[entry.key]}`
                  : "未引用"
              }}
            </span>
          </div>
          <div class="references-entry-title">{{ entry.title }}</div>
          <div
            v-if="entry.authorShort || entry.year || entry.venue"
            class="references-entry-meta"
          >
            {{
              [entry.authorShort, entry.year, entry.venue]
                .filter(Boolean)
                .join(" · ")
            }}
          </div>
        </button>
      </div>
    </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { X } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import {
  CITATION_STYLES,
  type CitationStyle,
  type ZoteroCollectionBinding,
  type ZoteroCollectionItem,
} from "../types/studio";
import {
  CITATION_STYLE_LABELS,
  normalizeCitationStyle,
  parseBibtexEntries,
} from "../utils/citations";

const props = defineProps<{
  bibliography: string;
  citationStyle: CitationStyle;
  citedCounts: Record<string, number>;
  missingKeys: string[];
  zoteroBinding: ZoteroCollectionBinding | null;
  zoteroStatus: "idle" | "syncing" | "synced" | "offline" | "error";
  zoteroLastSyncAt: string | null;
}>();

const emit = defineEmits<{
  "update:citationStyle": [style: CitationStyle];
  "upload-bib": [bibtex: string];
  "clear-bib": [];
  "insert-citation": [key: string];
  "bind-zotero": [payload: { collection: ZoteroCollectionItem; port: number }];
  "unbind-zotero": [];
  "sync-zotero": [];
  close: [];
}>();

const fileInputRef = ref<HTMLInputElement | null>(null);
const dragOver = ref(false);
const uploadError = ref("");
const entryQuery = ref("");

const pickerOpen = ref(false);
const portEditorOpen = ref(false);
const portInput = ref(props.zoteroBinding?.port ?? 23119);
const loadingCollections = ref(false);
const zoteroOffline = ref(false);
const collections = ref<ZoteroCollectionItem[]>([]);
const collectionQuery = ref("");

watch(
  () => props.zoteroBinding?.port,
  (nextPort) => {
    if (typeof nextPort === "number" && nextPort >= 1 && nextPort <= 65535) {
      portInput.value = nextPort;
    }
  },
);

const validPort = computed(() => {
  const n = Number(portInput.value);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : 23119;
});

const parsedBib = computed(() => parseBibtexEntries(props.bibliography));
const entries = computed(() => parsedBib.value.entries);
const citedTotal = computed(() =>
  entries.value.reduce(
    (sum, entry) => sum + ((props.citedCounts?.[entry.key] ?? 0) > 0 ? 1 : 0),
    0,
  ),
);

const filteredEntries = computed(() => {
  const q = entryQuery.value.trim().toLowerCase();
  const list = q
    ? entries.value.filter((e) => e.searchText.includes(q))
    : entries.value;
  return [...list].sort((a, b) => {
    const countDiff =
      (props.citedCounts?.[b.key] ?? 0) - (props.citedCounts?.[a.key] ?? 0);
    if (countDiff !== 0) return countDiff;
    return a.key.localeCompare(b.key);
  });
});

const filteredCollections = computed(() => {
  const q = collectionQuery.value.trim().toLowerCase();
  if (!q) return collections.value;
  return collections.value.filter((c) => c.path.toLowerCase().includes(q));
});

const syncedTimeLabel = computed(() => {
  if (!props.zoteroLastSyncAt) return "";
  const d = new Date(props.zoteroLastSyncAt);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
});

function onStyleChange(event: Event) {
  const target = event.target as HTMLSelectElement;
  emit("update:citationStyle", normalizeCitationStyle(target.value));
}

async function handleBibText(rawText: string) {
  uploadError.value = "";
  const normalized = rawText.replace(/\r\n?/g, "\n");
  if (!normalized.trim()) {
    uploadError.value = "所选 .bib 文件为空";
    return;
  }
  const check = parseBibtexEntries(normalized);
  if (check.error || check.entries.length === 0) {
    uploadError.value = "未能从该文件解析出有效 BibTeX 条目";
    return;
  }
  emit("upload-bib", normalized);
}

async function onFilePicked(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  try {
    await handleBibText(await file.text());
  } catch {
    uploadError.value = "读取 .bib 文件失败";
  }
}

function onDragLeave(event: DragEvent) {
  const current = event.currentTarget as HTMLElement | null;
  const related = event.relatedTarget as Node | null;
  if (!current || !related || !current.contains(related)) {
    dragOver.value = false;
  }
}

async function onFileDrop(event: DragEvent) {
  dragOver.value = false;
  const file = event.dataTransfer?.files?.[0];
  if (!file) return;
  if (!/\.(?:bib|bibtex)$/i.test(file.name)) {
    uploadError.value = "请拖入 .bib 或 .bibtex 文件";
    return;
  }
  try {
    await handleBibText(await file.text());
  } catch {
    uploadError.value = "读取拖入的 .bib 文件失败";
  }
}

async function loadCollections(options?: {
  autoDiscover?: boolean;
  ignoreManualPort?: boolean;
}) {
  loadingCollections.value = true;
  zoteroOffline.value = false;
  try {
    const res = await window.studio.listZoteroCollections({
      port: options?.ignoreManualPort ? undefined : validPort.value,
      autoDiscover: options?.autoDiscover ?? true,
    });
    if (!res.ok) {
      zoteroOffline.value = true;
      collections.value = [];
      return;
    }
    if (typeof res.port === "number") {
      portInput.value = res.port;
    }
    collections.value = res.collections;
  } catch {
    zoteroOffline.value = true;
    collections.value = [];
  } finally {
    loadingCollections.value = false;
  }
}

function openZoteroPicker() {
  pickerOpen.value = true;
  collectionQuery.value = "";
  void loadCollections();
}

function pickCollection(col: ZoteroCollectionItem) {
  pickerOpen.value = false;
  emit("bind-zotero", { collection: col, port: validPort.value });
}
</script>
