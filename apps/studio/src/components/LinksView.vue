<template>
  <section class="table-workspace" :aria-label="t('links.aria')">
    <header class="editor-topbar table-topbar">
      <div class="topbar-group topbar-left">
        <span class="topbar-title">{{ t("links.title") }}</span>
        <span v-if="singleSite" class="badge badge-site">
          {{ siteDisplayName(singleSite.url, singleSite.alias) }}
        </span>
        <span class="badge">{{ t("links.count", { count: persistedCount }) }}</span>
        <span
          v-if="statusNote"
          class="muted"
          style="font-size: 12px"
          role="status"
        >
          {{ statusNote }}
        </span>
      </div>

      <div class="topbar-group topbar-right">
        <div class="table-search-wrap">
          <input
            v-model="search"
            class="table-search-input"
            type="search"
            :placeholder="t('links.filterPlaceholder')"
            :aria-label="t('links.filterAria')"
          />
          <button
            v-if="search"
            class="table-search-clear"
            type="button"
            :title="t('links.clearFilter')"
            :aria-label="t('links.clearFilter')"
            @click="search = ''"
          >
            ×
          </button>
        </div>
        <button
          class="btn btn-primary btn-sm"
          type="button"
          :disabled="Boolean(loadError)"
          @click="addDraftRow"
        >
          {{ t("links.addLink") }}
        </button>
      </div>
    </header>

    <div
      v-if="sites.length > 1"
      class="links-site-bar"
      role="tablist"
      :aria-label="t('links.selectSiteAria')"
    >
      <button
        v-for="site in sites"
        :key="site.url"
        class="pill-btn"
        :class="{ active: selectedSiteUrl === site.url }"
        :aria-selected="selectedSiteUrl === site.url"
        role="tab"
        :title="site.url"
        type="button"
        @click="selectedSiteUrl = site.url"
      >
        {{ siteDisplayName(site.url, site.alias) }}
      </button>
    </div>

    <div class="table-scroll">
      <div v-if="loading" class="empty-state">{{ t("links.loading") }}</div>

      <div v-else-if="loadError" class="empty-state">
        <div style="font-size: 14px; font-weight: 500; color: var(--text)">
          {{ loadOffline ? t("links.offline") : t("links.loadFailed") }}
        </div>
        <div class="muted" style="font-size: 12.5px">
          {{ loadError }}
        </div>
        <button class="btn btn-primary btn-sm" type="button" @click="load(false)">
          {{ t("common.retry") }}
        </button>
      </div>

      <div v-else-if="rows.length === 0" class="empty-state">
        <div>{{ t("links.empty") }}</div>
        <button class="btn btn-primary" type="button" @click="addDraftRow">
          {{ t("links.addFirst") }}
        </button>
      </div>

      <div v-else-if="filteredRows.length === 0" class="empty-state">
        <div>{{ t("links.noMatch", { query: search.trim() }) }}</div>
        <button class="btn btn-quiet btn-sm" type="button" @click="search = ''">
          {{ t("links.clearFilterBtn") }}
        </button>
      </div>

      <div v-else class="links-table-card">
        <div class="links-table-wrap">
          <table class="links-table">
            <thead>
              <tr>
                <th class="col-drag" :aria-label="t('links.colSort')" />
                <th class="col-name">{{ t("links.colName") }}</th>
                <th class="col-url">{{ t("links.colUrl") }}</th>
                <th class="col-desc">{{ t("links.colDesc") }}</th>
                <th class="col-image">{{ t("links.colImage") }}</th>
                <th class="col-active">{{ t("links.colActive") }}</th>
                <th class="col-actions">{{ t("links.colActions") }}</th>
              </tr>
            </thead>
            <tbody ref="tbodyRef">
              <tr
                v-for="row in filteredRows"
                :key="row.key"
                :data-row-key="row.key"
                :data-draggable-row="
                  Boolean(row.id) && !isFiltering ? 'true' : undefined
                "
                :class="{
                  'is-draft-row': !row.id,
                  'is-dirty': isRowDirty(row),
                  'is-saving': row.saving,
                  'is-dragging': draggingKey === row.key,
                  'drop-before':
                    dropTarget?.key === row.key &&
                    dropTarget.position === 'before',
                  'drop-after':
                    dropTarget?.key === row.key &&
                    dropTarget.position === 'after',
                }"
              >
                <td class="col-drag">
                  <button
                    class="drag-handle"
                    type="button"
                    :disabled="!row.id || isFiltering || reordering"
                    :title="
                      !row.id
                        ? t('links.dragSaveFirst')
                        : isFiltering
                          ? t('links.dragClearSearch')
                          : t('links.dragHint')
                    "
                    :aria-label="t('links.dragAria')"
                    @pointerdown.prevent="startRowDrag($event, row.key)"
                  >
                    <GripVertical :size="15" aria-hidden="true" />
                  </button>
                </td>

                <td class="col-name">
                  <div class="cell-name-inner">
                    <span class="link-avatar" aria-hidden="true">
                      <img
                        v-if="hasPreviewableAvatar(row)"
                        :src="row.image.trim()"
                        alt=""
                        @error="row.avatarBroken = true"
                      />
                      <span v-else>{{ avatarInitial(row.name) }}</span>
                    </span>
                    <input
                      :ref="(el) => setNameInputRef(row.key, el)"
                      v-model="row.name"
                      class="cell-input cell-input-strong"
                      :class="{ 'cell-invalid': row.errorField === 'name' }"
                      type="text"
                      maxlength="120"
                      :placeholder="t('links.namePlaceholder')"
                      :title="
                        row.errorField === 'name' ? row.errorMsg : row.name
                      "
                      @input="clearRowError(row, 'name')"
                      @blur="onCellBlur(row)"
                      @keydown.enter.prevent="onCellEnter(row, $event)"
                      @keydown.esc.prevent="onCellEscape(row, $event)"
                    />
                  </div>
                </td>

                <td class="col-url">
                  <div class="cell-url-inner">
                    <input
                      v-model="row.url"
                      class="cell-input cell-input-mono"
                      :class="{ 'cell-invalid': row.errorField === 'url' }"
                      type="url"
                      placeholder="https://example.com *"
                      :title="row.errorField === 'url' ? row.errorMsg : row.url"
                      @input="clearRowError(row, 'url')"
                      @blur="onCellBlur(row)"
                      @keydown.enter.prevent="onCellEnter(row, $event)"
                      @keydown.esc.prevent="onCellEscape(row, $event)"
                    />
                    <button
                      v-if="isValidHttpUrl(row.url)"
                      class="cell-open-btn"
                      type="button"
                      :title="t('links.openUrlAria')"
                      :aria-label="t('links.openUrlAria')"
                      @click="openExternalUrl(row.url)"
                    >
                      <ArrowUpRight :size="15" aria-hidden="true" />
                    </button>
                  </div>
                </td>

                <td class="col-desc">
                  <input
                    v-model="row.description"
                    class="cell-input"
                    type="text"
                    maxlength="300"
                    :placeholder="t('links.descPlaceholder')"
                    :title="row.description"
                    @blur="onCellBlur(row)"
                    @keydown.enter.prevent="onCellEnter(row, $event)"
                    @keydown.esc.prevent="onCellEscape(row, $event)"
                  />
                </td>

                <td class="col-image">
                  <input
                    v-model="row.image"
                    class="cell-input cell-input-mono"
                    type="url"
                    placeholder="https://.../avatar.png"
                    :title="row.image"
                    @input="row.avatarBroken = false"
                    @blur="onCellBlur(row)"
                    @keydown.enter.prevent="onCellEnter(row, $event)"
                    @keydown.esc.prevent="onCellEscape(row, $event)"
                  />
                </td>

                <td class="col-active">
                  <button
                    class="switch-btn"
                    :class="{ active: row.isActive }"
                    type="button"
                    role="switch"
                    :aria-checked="row.isActive"
                    :disabled="row.saving"
                    :title="
                      row.isActive
                        ? t('links.toggleHide')
                        : t('links.toggleShow')
                    "
                    @click="toggleRowActive(row)"
                  >
                    <span class="switch-thumb" />
                  </button>
                </td>

                <td class="col-actions">
                  <div class="row-actions">
                    <template v-if="!row.id">
                      <button
                        class="btn btn-primary btn-xs"
                        type="button"
                        :disabled="row.saving"
                        @click="commitRow(row, { silentInvalid: false })"
                      >
                        {{ row.saving ? t("common.savingShort") : t("common.save") }}
                      </button>
                      <button
                        class="btn btn-quiet btn-xs"
                        type="button"
                        :disabled="row.saving"
                        @click="discardDraftRow(row)"
                      >
                        {{ t("common.cancel") }}
                      </button>
                    </template>
                    <template v-else>
                      <button
                        v-if="isRowDirty(row) || row.errorField"
                        class="btn btn-primary btn-xs"
                        type="button"
                        :disabled="row.saving"
                        @click="commitRow(row, { silentInvalid: false })"
                      >
                        {{ row.saving ? t("common.savingShort") : t("common.save") }}
                      </button>
                      <button
                        class="btn btn-quiet btn-xs btn-text-danger"
                        type="button"
                        :disabled="row.saving"
                        @click="removeRow(row)"
                      >
                        {{ t("common.delete") }}
                      </button>
                    </template>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <footer class="links-table-footer">
          <button
            class="btn btn-quiet btn-sm"
            type="button"
            @click="addDraftRow"
          >
            {{ t("links.addRow") }}
          </button>
          <span class="muted" style="font-size: 11px">
            {{ t("links.footerHint") }}
          </span>
        </footer>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ArrowUpRight, GripVertical } from "lucide-vue-next";
import { t } from "../i18n";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
  type ComponentPublicInstance,
} from "vue";
import { siteDisplayName } from "@mxr612/blog-cli/site-utils";
import type { LinkItem, StudioSiteEntry } from "../types/studio";

interface SavedSnapshot {
  name: string;
  url: string;
  description: string;
  image: string;
  sort: number;
  isActive: boolean;
}

interface EditableLinkRow {
  key: string;
  id: string | null;
  name: string;
  url: string;
  description: string;
  image: string;
  sort: number;
  isActive: boolean;
  saved: SavedSnapshot | null;
  saving: boolean;
  pendingSave: boolean;
  errorField: "name" | "url" | null;
  errorMsg: string;
  avatarBroken: boolean;
}

const props = defineProps<{
  sites: StudioSiteEntry[];
  /** Whether the tab is currently shown; the view stays mounted while hidden. */
  active?: boolean;
}>();

const emit = defineEmits<{
  toast: [message: string, kind?: "info" | "error"];
}>();

const selectedSiteUrl = ref<string>(props.sites[0]?.url ?? "");
const singleSite = computed(() =>
  props.sites.length === 1 ? (props.sites[0] ?? null) : null,
);
const sitesSignature = computed(() =>
  props.sites.map((s) => `${s.url}\0${s.authType}\0${s.alias ?? ""}`).join("|"),
);

watch(
  () => props.sites,
  (nextSites) => {
    if (!nextSites.some((s) => s.url === selectedSiteUrl.value)) {
      selectedSiteUrl.value = nextSites[0]?.url ?? "";
    }
  },
  { immediate: true, deep: true },
);

const rows = ref<EditableLinkRow[]>([]);
const loading = ref(true);
const loadError = ref("");
const loadOffline = ref(false);
const reordering = ref(false);
const search = ref("");
const statusNote = ref("");
const tbodyRef = ref<HTMLElement | null>(null);
const draggingKey = ref<string | null>(null);
const dropTarget = ref<{ key: string; position: "before" | "after" } | null>(
  null,
);

let draftSeq = 0;
let loadSeq = 0;
let noteTimer: ReturnType<typeof setTimeout> | null = null;
const nameInputRefs = new Map<string, HTMLInputElement>();
let activeDrag: {
  sourceKey: string;
  removeListeners: () => void;
} | null = null;

const isFiltering = computed(() => Boolean(search.value.trim()));
const persistedCount = computed(
  () => rows.value.filter((row) => Boolean(row.id)).length,
);
const filteredRows = computed(() => {
  const q = search.value.trim().toLowerCase();
  if (!q) return rows.value;
  return rows.value.filter((row) =>
    [row.name, row.url, row.description].join(" ").toLowerCase().includes(q),
  );
});

function setNameInputRef(
  key: string,
  el: Element | ComponentPublicInstance | null,
) {
  if (el instanceof HTMLInputElement) {
    nameInputRefs.set(key, el);
  } else {
    nameInputRefs.delete(key);
  }
}

function flashStatus(message: string) {
  statusNote.value = message;
  if (noteTimer) clearTimeout(noteTimer);
  noteTimer = setTimeout(() => {
    statusNote.value = "";
  }, 2200);
}

function isAuthError(err: unknown) {
  return err instanceof Error && err.message.includes("AUTH_REQUIRED");
}

function isValidHttpUrl(value: string): boolean {
  return /^https?:\/\/\S+$/i.test(value.trim());
}

function hasPreviewableAvatar(row: EditableLinkRow): boolean {
  return !row.avatarBroken && isValidHttpUrl(row.image);
}

function avatarInitial(name: string): string {
  const trimmed = name.trim();
  return trimmed ? Array.from(trimmed)[0]!.toUpperCase() : "?";
}

function snapshotFromItem(item: LinkItem): SavedSnapshot {
  return {
    name: item.name,
    url: item.url,
    description: item.description ?? "",
    image: item.image ?? "",
    sort: item.sort,
    isActive: item.isActive,
  };
}

function toEditableRow(item: LinkItem, key?: string): EditableLinkRow {
  const snap = snapshotFromItem(item);
  return {
    key: key ?? item.id,
    id: item.id,
    ...snap,
    saved: { ...snap },
    saving: false,
    pendingSave: false,
    errorField: null,
    errorMsg: "",
    avatarBroken: false,
  };
}

function isRowDirty(row: EditableLinkRow): boolean {
  if (!row.saved) {
    return Boolean(
      row.name.trim() ||
      row.url.trim() ||
      row.description.trim() ||
      row.image.trim(),
    );
  }
  return (
    row.name.trim() !== row.saved.name ||
    row.url.trim() !== row.saved.url ||
    row.description.trim() !== row.saved.description ||
    row.image.trim() !== row.saved.image ||
    row.isActive !== row.saved.isActive
  );
}

function clearRowError(row: EditableLinkRow, field: "name" | "url") {
  if (row.errorField === field) {
    row.errorField = null;
    row.errorMsg = "";
  }
}

function validateRow(
  row: EditableLinkRow,
): { ok: true } | { ok: false; field: "name" | "url"; message: string } {
  if (!row.name.trim()) {
    return { ok: false, field: "name", message: t("links.errNameRequired") };
  }
  if (!/^https?:\/\/\S+$/i.test(row.url.trim())) {
    return {
      ok: false,
      field: "url",
      message: t("links.errUrlInvalid"),
    };
  }
  return { ok: true };
}

function nextSortValue(): number {
  let maxSort = -10;
  for (const row of rows.value) {
    if (row.id && row.sort > maxSort) {
      maxSort = row.sort;
    }
  }
  return maxSort + 10;
}

function mergeRemoteLinks(remote: LinkItem[], preserveDirty: boolean) {
  const sorted = [...remote].sort(
    (a, b) => a.sort - b.sort || a.name.localeCompare(b.name),
  );
  const existingById = new Map(
    rows.value
      .filter((row): row is EditableLinkRow & { id: string } => Boolean(row.id))
      .map((row) => [row.id, row]),
  );

  const nextPersisted = sorted.map((item) => {
    const existing = existingById.get(item.id);
    if (
      preserveDirty &&
      existing &&
      (existing.saving || isRowDirty(existing))
    ) {
      existing.saved = snapshotFromItem(item);
      existing.sort = item.sort;
      return existing;
    }
    return toEditableRow(item, existing?.key);
  });

  const unsavedDrafts = preserveDirty
    ? rows.value.filter((row) => !row.id)
    : [];
  rows.value = [...nextPersisted, ...unsavedDrafts];
}

async function load(silent = false) {
  const siteUrl = selectedSiteUrl.value;
  if (!siteUrl) {
    rows.value = [];
    loadError.value = "";
    loadOffline.value = false;
    loading.value = false;
    return;
  }
  const seq = ++loadSeq;
  loadInFlight = true;
  if (!silent && rows.value.length === 0) {
    loading.value = true;
  }
  try {
    const res = await window.studio.listLinks(siteUrl);
    if (seq !== loadSeq || selectedSiteUrl.value !== siteUrl) return;
    if (!res.ok) {
      loadOffline.value = Boolean(res.offline);
      loadError.value = res.error || t("common.unreachable");
      rows.value = [];
      return;
    }
    loadError.value = "";
    loadOffline.value = false;
    lastLoadedAtMs = Date.now();
    mergeRemoteLinks(res.items, silent);
  } catch (err) {
    if (seq === loadSeq && selectedSiteUrl.value === siteUrl) {
      loadOffline.value = false;
      loadError.value = err instanceof Error ? err.message : String(err);
      rows.value = [];
    }
  } finally {
    if (seq === loadSeq) {
      loadInFlight = false;
      loading.value = false;
    }
  }
}

async function addDraftRow() {
  if (search.value) {
    search.value = "";
  }
  const key = `draft-${++draftSeq}`;
  rows.value.push({
    key,
    id: null,
    name: "",
    url: "",
    description: "",
    image: "",
    sort: nextSortValue(),
    isActive: true,
    saved: null,
    saving: false,
    pendingSave: false,
    errorField: null,
    errorMsg: "",
    avatarBroken: false,
  });
  await nextTick();
  nameInputRefs.get(key)?.focus();
}

function discardDraftRow(row: EditableLinkRow) {
  rows.value = rows.value.filter((item) => item.key !== row.key);
}

async function commitRow(
  row: EditableLinkRow,
  options: { silentInvalid?: boolean } = {},
) {
  if (row.saving) {
    row.pendingSave = true;
    return;
  }

  if (row.id && !isRowDirty(row)) {
    row.errorField = null;
    row.errorMsg = "";
    return;
  }

  const check = validateRow(row);
  if (!check.ok) {
    if (options.silentInvalid) return;
    row.errorField = check.field;
    row.errorMsg = check.message;
    emit("toast", check.message, "error");
    return;
  }

  row.errorField = null;
  row.errorMsg = "";
  row.saving = true;
  const wasNew = !row.id;
  const siteUrl = selectedSiteUrl.value;

  try {
    const saved = await window.studio.saveLink({
      siteUrl,
      id: row.id ?? undefined,
      payload: {
        name: row.name.trim(),
        url: row.url.trim(),
        description: row.description.trim(),
        image: row.image.trim(),
        sort: row.sort,
        isActive: row.isActive,
      },
    });
    if (selectedSiteUrl.value !== siteUrl) return;
    row.id = saved.id;
    row.name = saved.name;
    row.url = saved.url;
    row.description = saved.description ?? "";
    row.image = saved.image ?? "";
    row.sort = saved.sort;
    row.isActive = saved.isActive;
    row.saved = snapshotFromItem(saved);
    row.avatarBroken = false;
    flashStatus(wasNew ? t("links.created") : t("links.saved"));
  } catch (err) {
    if (!isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  } finally {
    row.saving = false;
    if (row.pendingSave) {
      row.pendingSave = false;
      void commitRow(row, options);
    }
  }
}

function onCellBlur(row: EditableLinkRow) {
  if (!row.id) {
    return;
  }
  void commitRow(row, { silentInvalid: false });
}

async function onCellEnter(row: EditableLinkRow, event: KeyboardEvent) {
  await commitRow(row, { silentInvalid: false });
  if (!row.errorField && event.target instanceof HTMLInputElement) {
    event.target.blur();
  }
}

function onCellEscape(row: EditableLinkRow, event: KeyboardEvent) {
  if (!row.id) {
    if (!isRowDirty(row)) {
      discardDraftRow(row);
    } else if (event.target instanceof HTMLInputElement) {
      event.target.blur();
    }
    return;
  }
  if (row.saved) {
    row.name = row.saved.name;
    row.url = row.saved.url;
    row.description = row.saved.description;
    row.image = row.saved.image;
    row.isActive = row.saved.isActive;
    row.avatarBroken = false;
  }
  row.errorField = null;
  row.errorMsg = "";
  if (event.target instanceof HTMLInputElement) {
    event.target.blur();
  }
}

async function toggleRowActive(row: EditableLinkRow) {
  row.isActive = !row.isActive;
  if (!row.id) return;
  const previous = row.saved?.isActive ?? !row.isActive;
  await commitRow(row, { silentInvalid: false });
  if (row.errorField) {
    row.isActive = previous;
  }
}

async function removeRow(row: EditableLinkRow) {
  if (!row.id) {
    discardDraftRow(row);
    return;
  }
  const label = row.name.trim() || row.url.trim() || t("links.fallbackLabel");
  if (!window.confirm(t("links.deleteConfirm", { label }))) return;
  const siteUrl = selectedSiteUrl.value;
  row.saving = true;
  try {
    await window.studio.deleteLink({ siteUrl, id: row.id });
    if (selectedSiteUrl.value !== siteUrl) return;
    rows.value = rows.value.filter((item) => item.key !== row.key);
    flashStatus(t("links.deleted"));
  } catch (err) {
    row.saving = false;
    if (!isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  }
}

function openExternalUrl(url: string) {
  const trimmed = url.trim();
  if (!isValidHttpUrl(trimmed)) return;
  void window.studio.openExternal(trimmed);
}

function cleanupDrag() {
  if (activeDrag) {
    activeDrag.removeListeners();
    activeDrag = null;
  }
  draggingKey.value = null;
  dropTarget.value = null;
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
}

async function persistReorderedSort() {
  const persisted = rows.value.filter((row) => Boolean(row.id));
  const drafts = rows.value.filter((row) => !row.id);
  const changed = persisted
    .map((row, index) => ({ row, nextSort: index * 10 }))
    .filter(({ row, nextSort }) => (row.saved?.sort ?? row.sort) !== nextSort);

  if (changed.length === 0) return;

  const siteUrl = selectedSiteUrl.value;
  if (!siteUrl) return;

  reordering.value = true;
  statusNote.value = t("links.savingOrder");
  for (const { row, nextSort } of changed) {
    row.sort = nextSort;
  }
  rows.value = [...persisted, ...drafts];

  try {
    await Promise.all(
      changed.map(async ({ row, nextSort }) => {
        const snap = row.saved;
        const base =
          snap ??
          snapshotFromItem({
            id: row.id!,
            name: row.name.trim() || "Untitled",
            url: row.url.trim(),
            description: row.description.trim() || null,
            image: row.image.trim() || null,
            sort: nextSort,
            isActive: row.isActive,
          });
        const saved = await window.studio.saveLink({
          siteUrl,
          id: row.id!,
          payload: {
            name: base.name,
            url: base.url,
            description: base.description,
            image: base.image,
            sort: nextSort,
            isActive: base.isActive,
          },
        });
        if (selectedSiteUrl.value !== siteUrl) return;
        row.sort = saved.sort;
        if (row.saved) {
          row.saved.sort = saved.sort;
        }
      }),
    );
    flashStatus(t("links.orderSaved"));
  } catch (err) {
    await load(true);
    if (!isAuthError(err)) {
      emit("toast", err instanceof Error ? err.message : String(err), "error");
    }
  } finally {
    reordering.value = false;
  }
}

function startRowDrag(event: PointerEvent, rowKey: string) {
  if (event.button !== 0 && event.pointerType === "mouse") return;
  if (isFiltering.value || reordering.value) return;
  const sourceRow = rows.value.find((item) => item.key === rowKey);
  if (!sourceRow?.id) return;

  cleanupDrag();
  draggingKey.value = rowKey;
  document.body.style.cursor = "grabbing";
  document.body.style.userSelect = "none";

  const persistedKeys = rows.value
    .filter((item) => Boolean(item.id))
    .map((item) => item.key);
  const fromPersistedIdx = persistedKeys.indexOf(rowKey);

  const updateTargetAtY = (clientY: number) => {
    const tbody = tbodyRef.value;
    if (!tbody) return;
    const rowEls = Array.from(
      tbody.querySelectorAll<HTMLTableRowElement>(
        'tr[data-draggable-row="true"]',
      ),
    );
    if (rowEls.length === 0) return;

    let chosen: { key: string; position: "before" | "after" } | null = null;
    for (const el of rowEls) {
      const key = el.dataset.rowKey;
      if (!key) continue;
      const rect = el.getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      if (clientY < midY) {
        chosen = { key, position: "before" };
        break;
      }
      chosen = { key, position: "after" };
    }
    if (!chosen || chosen.key === rowKey) {
      dropTarget.value = null;
      return;
    }
    const targetPersistedIdx = persistedKeys.indexOf(chosen.key);
    const isAdjacentNoop =
      (targetPersistedIdx === fromPersistedIdx - 1 &&
        chosen.position === "after") ||
      (targetPersistedIdx === fromPersistedIdx + 1 &&
        chosen.position === "before");
    dropTarget.value = isAdjacentNoop ? null : chosen;
  };

  const onPointerMove = (moveEvent: PointerEvent) => {
    updateTargetAtY(moveEvent.clientY);
  };

  const finishDrag = () => {
    const currentDrop = dropTarget.value;
    cleanupDrag();
    if (!currentDrop || currentDrop.key === rowKey) return;

    const persisted = rows.value.filter((item) => Boolean(item.id));
    const drafts = rows.value.filter((item) => !item.id);
    const fromIdx = persisted.findIndex((item) => item.key === rowKey);
    const toIdx = persisted.findIndex((item) => item.key === currentDrop.key);
    if (fromIdx < 0 || toIdx < 0) return;

    const [moved] = persisted.splice(fromIdx, 1);
    if (!moved) return;
    const adjustedTargetIdx = fromIdx < toIdx ? toIdx - 1 : toIdx;
    const insertIdx =
      currentDrop.position === "after"
        ? adjustedTargetIdx + 1
        : adjustedTargetIdx;
    persisted.splice(insertIdx, 0, moved);
    rows.value = [...persisted, ...drafts];
    void persistReorderedSort();
  };

  const onPointerCancel = () => {
    cleanupDrag();
  };

  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", finishDrag, { once: true });
  window.addEventListener("pointercancel", onPointerCancel, { once: true });

  activeDrag = {
    sourceKey: rowKey,
    removeListeners: () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", finishDrag);
      window.removeEventListener("pointercancel", onPointerCancel);
    },
  };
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
    // Silent once loaded so unsaved row edits survive switching tabs.
    if (active) void load(rows.value.length > 0);
  },
);

watch([selectedSiteUrl, sitesSignature], () => {
  cleanupDrag();
  rows.value = [];
  loadError.value = "";
  loadOffline.value = false;
  search.value = "";
  statusNote.value = "";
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
      if (selectedSiteUrl.value) {
        void load(true);
      }
    }),
  );
});

onBeforeUnmount(() => {
  cleanupDrag();
  if (noteTimer) clearTimeout(noteTimer);
  for (const unsub of unsubscribers) unsub();
});
</script>
