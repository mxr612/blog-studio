<template>
  <Teleport to="body" :disabled="embedded">
    <div
      v-if="open"
      :class="embedded ? 'wechat-bundle-embedded-host' : 'modal-backdrop'"
      @click.self="onBackdropClick"
    >
      <div
        :class="embedded ? 'wechat-bundle-embedded' : 'modal-card wechat-bundle-modal-card'"
        :role="embedded ? undefined : 'dialog'"
        :aria-modal="embedded ? undefined : 'true'"
        :aria-labelledby="embedded ? undefined : 'wechat-bundle-title'"
      >
        <div v-if="!embedded" class="modal-header">
          <div style="min-width: 0">
            <h3 id="wechat-bundle-title" class="modal-title">
              {{ t("wechatBundle.title") }}
            </h3>
            <div class="segmented" style="margin-top: 8px" role="tablist">
              <button
                :class="{ active: activeTab === 'composer' }"
                role="tab"
                :aria-selected="activeTab === 'composer'"
                type="button"
                @click="setActiveTab('composer')"
              >
                {{ t("wechatBundle.tabComposer") }}
              </button>
              <button
                :class="{ active: activeTab === 'history' }"
                role="tab"
                :aria-selected="activeTab === 'history'"
                type="button"
                @click="setActiveTab('history')"
              >
                {{ t("wechatBundle.tabHistory") }}
              </button>
            </div>
          </div>
          <button
            class="btn btn-quiet btn-sm modal-close"
            type="button"
            :disabled="busy"
            :aria-label="t('common.close')"
            @click="onClose"
          >
            <X :size="16" aria-hidden="true" />
          </button>
        </div>

        <div class="wechat-bundle-body">
          <!-- Account bar -->
          <div v-if="!embedded || activeTab === 'composer'" class="wechat-bundle-toolbar">
            <label v-if="!embedded" class="wechat-bundle-account-select">
              <span class="field-label" style="margin: 0">{{ t("wechatBundle.account") }}</span>
              <select
                v-model="selectedSiteUrl"
                class="field-input field-input-sm"
                :disabled="busy"
              >
                <option
                  v-for="site in wechatSites"
                  :key="site.url"
                  :value="site.url"
                >
                  {{ siteDisplayName(site.url, site.alias) }} ({{
                    site.wechat?.authMode === "web"
                      ? t("common.qrShort")
                      : t("common.apiShort")
                  }})
                </option>
              </select>
            </label>
            <input
              v-if="activeTab === 'composer'"
              v-model="bundleLabel"
              class="field-input field-input-sm"
              style="flex: 1; min-width: 180px"
              :placeholder="t('wechatBundle.labelPlaceholder')"
              :disabled="busy"
            />
          </div>

          <!-- TAB 1: COMPOSER -->
          <div v-if="activeTab === 'composer'" class="wechat-bundle-grid">
            <!-- Left: Authentic WeChat multi-article card preview -->
            <div class="wechat-bundle-stage">
              <div class="field-label" style="margin-bottom: 8px">
                {{ t("wechatBundle.cardPreviewTitle") }}
              </div>

              <div v-if="slots.length === 0" class="wechat-bundle-empty">
                {{ t("wechatBundle.emptySlots") }}
              </div>

              <div v-else class="wechat-bundle-card-frame">
                <div
                  v-for="(slot, idx) in slots"
                  :key="slot.key"
                  class="wechat-bundle-slot"
                  :class="{
                    'is-head': idx === 0,
                    'is-sub': idx > 0,
                    active: selectedSlotIndex === idx,
                    'is-dragging': dragFromIndex === idx,
                  }"
                  draggable="true"
                  @click="selectedSlotIndex = idx"
                  @dragstart="onDragStart(idx)"
                  @dragover.prevent
                  @drop.prevent="onDrop(idx)"
                  @dragend="dragFromIndex = null"
                >
                  <template v-if="idx === 0">
                    <div class="wechat-bundle-hero">
                      <img
                        v-if="slotCoverUrl(slot)"
                        :src="slotCoverUrl(slot)"
                        :style="slotCoverImgStyle(slot, '2.35_1')"
                        alt=""
                      />
                      <div v-else class="wechat-bundle-hero-placeholder">
                        {{ t("wechat.autoCover") }}
                      </div>
                      <div class="wechat-bundle-hero-overlay">
                        <span class="badge badge-wechat-site">{{ t("wechatBundle.headBadge") }}</span>
                        <div class="wechat-bundle-hero-title">
                          {{ slot.title || t("common.untitledArticle") }}
                        </div>
                      </div>
                    </div>
                  </template>
                  <template v-else>
                    <div class="wechat-bundle-sub-row">
                      <div class="wechat-bundle-sub-meta">
                        <span class="muted" style="font-size: 10.5px">
                          {{ t("wechatBundle.subBadge", { n: idx + 1 }) }}
                        </span>
                        <div class="wechat-bundle-sub-title">
                          {{ slot.title || t("common.untitledArticle") }}
                        </div>
                      </div>
                      <div class="wechat-bundle-sub-thumb">
                        <img
                          v-if="slotCoverUrl(slot)"
                          :src="slotCoverUrl(slot)"
                          :style="slotCoverImgStyle(slot, '1_1')"
                          alt=""
                        />
                        <span v-else class="muted" style="font-size: 10px">1:1</span>
                      </div>
                    </div>
                  </template>

                  <div class="wechat-bundle-slot-actions" @click.stop>
                    <button
                      class="btn btn-quiet btn-xs"
                      type="button"
                      :disabled="idx === 0 || busy"
                      :aria-label="t('wechatBundle.moveUp')"
                      @click="moveSlot(idx, -1)"
                    >
                      <ArrowUp :size="12" aria-hidden="true" />
                    </button>
                    <button
                      class="btn btn-quiet btn-xs"
                      type="button"
                      :disabled="idx === slots.length - 1 || busy"
                      :aria-label="t('wechatBundle.moveDown')"
                      @click="moveSlot(idx, 1)"
                    >
                      <ArrowDown :size="12" aria-hidden="true" />
                    </button>
                    <button
                      class="btn btn-quiet btn-xs"
                      type="button"
                      :disabled="busy"
                      :aria-label="t('wechatBundle.remove')"
                      @click="removeSlot(idx)"
                    >
                      <Trash2 :size="12" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>

              <!-- Selected slot inspector & cropper -->
              <div v-if="activeSlot" class="wechat-bundle-slot-inspector">
                <div class="publish-section-head">
                  <span class="field-label" style="margin: 0">
                    {{ t("wechatBundle.slotSettings", { n: selectedSlotIndex + 1 }) }}
                  </span>
                  <span
                    class="muted"
                    style="font-size: 11px"
                    :style="activeSlotOverLimit ? { color: 'var(--danger)' } : undefined"
                  >
                    {{
                      t("wechat.contentSizeLabel", {
                        chars: activeSlotStats.chars,
                        kb: Math.max(1, Math.round(activeSlotStats.bytes / 1024)),
                      })
                    }}
                  </span>
                </div>
                <div class="field-row" style="gap: 6px; flex-wrap: wrap; margin-top: 6px">
                  <button
                    v-if="slotCoverUrl(activeSlot)"
                    class="btn btn-xs"
                    type="button"
                    @click="cropperOpen = !cropperOpen"
                  >
                    {{ t("wechat.cropCoverBtn") }}
                  </button>
                  <button
                    v-if="isOpenApi"
                    class="btn btn-xs"
                    type="button"
                    :disabled="loadingMaterials"
                    @click="openMaterialPicker"
                  >
                    {{ t("wechat.pickMaterialBtn") }}
                  </button>
                </div>

                <WechatCoverCropper
                  v-if="cropperOpen && slotCoverUrl(activeSlot)"
                  :image-url="slotCoverUrl(activeSlot)"
                  :crop235_1="activeSlot.wechatMeta.coverCrop235_1"
                  :crop1_1="activeSlot.wechatMeta.coverCrop1_1"
                  :initial-ratio="selectedSlotIndex === 0 ? '2.35_1' : '1_1'"
                  @update:crop235_1="updateActiveSlotCrop('2.35_1', $event)"
                  @update:crop1_1="updateActiveSlotCrop('1_1', $event)"
                />

                <div v-if="materialPickerOpen" class="wechat-material-grid">
                  <div v-if="materials.length === 0" class="muted" style="font-size: 11.5px">
                    {{ t("wechat.materialEmpty") }}
                  </div>
                  <button
                    v-for="mat in materials"
                    :key="mat.mediaId"
                    class="wechat-material-item"
                    type="button"
                    @click="applyMaterialCover(mat)"
                  >
                    <img :src="mat.url" :alt="mat.name" />
                    <span class="truncate">{{ mat.name || mat.mediaId }}</span>
                  </button>
                </div>
              </div>
            </div>

            <!-- Right: Post picker + draft/preview/mass controls -->
            <div class="wechat-bundle-controls">
              <div class="field-group">
                <div class="publish-section-head">
                  <label class="field-label" style="margin: 0">
                    {{ t("wechatBundle.addPost") }} ({{ slots.length }} / 8)
                  </label>
                </div>
                <input
                  v-model="postSearch"
                  class="field-input field-input-sm"
                  :placeholder="t('wechatBundle.searchPlaceholder')"
                />
                <div class="wechat-bundle-picker-list">
                  <div
                    v-if="candidatePosts.length === 0"
                    class="muted"
                    style="font-size: 11.5px; padding: 8px"
                  >
                    {{ t("wechatBundle.noCandidatePosts") }}
                  </div>
                  <div
                    v-for="entry in candidatePosts"
                    :key="entry.post.key"
                    class="wechat-bundle-picker-row"
                  >
                    <span class="truncate" style="flex: 1; font-size: 12.5px">
                      {{ entry.post.title || t("common.untitled") }}
                    </span>
                    <span
                      class="badge"
                      :class="entry.synced ? 'badge-wechat-site' : ''"
                      style="flex-shrink: 0"
                    >
                      {{
                        entry.synced
                          ? t("wechatBundle.badgeWechatDraft")
                          : t("wechatBundle.badgeUnsynced")
                      }}
                    </span>
                    <button
                      class="btn btn-xs"
                      type="button"
                      :disabled="
                        busy ||
                        loadingSlotKey === entry.post.key ||
                        slots.length >= 8 ||
                        isPostInSlots(entry.post)
                      "
                      @click="addPost(entry.post)"
                    >
                      {{
                        isPostInSlots(entry.post)
                          ? t("wechatBundle.alreadyAdded")
                          : slots.length >= 8
                            ? t("wechatBundle.maxReached")
                            : "+"
                      }}
                    </button>
                  </div>
                </div>
              </div>

              <!-- Step 1: Sync multi-article draft -->
              <div class="field-group">
                <button
                  class="btn btn-sm"
                  type="button"
                  :disabled="busy || slots.length === 0"
                  @click="syncDraft"
                >
                  {{
                    syncingDraft
                      ? t("wechatBundle.syncingDraft")
                      : t("wechatBundle.syncDraft")
                  }}
                </button>
                <div v-if="currentMediaId" class="muted" style="font-size: 11px">
                  media_id: {{ currentMediaId }}
                </div>
              </div>

              <!-- Step 2: Mobile preview (OpenAPI) -->
              <div v-if="isOpenApi" class="field-group wechat-bundle-panel">
                <label class="field-label">{{ t("wechatBundle.previewTitle") }}</label>
                <div class="field-row" style="gap: 6px">
                  <input
                    v-model="previewWxname"
                    class="field-input field-input-sm"
                    style="flex: 1; min-width: 0"
                    :placeholder="t('wechat.quickPreviewPlaceholder')"
                    :disabled="busy"
                  />
                  <button
                    class="btn btn-sm"
                    type="button"
                    :disabled="busy || !currentMediaId || !previewWxname.trim()"
                    @click="sendPreview"
                  >
                    {{ t("wechatBundle.sendPreview") }}
                  </button>
                </div>
                <div v-if="!currentMediaId" class="muted" style="font-size: 11px">
                  {{ t("wechatBundle.previewNeedDraft") }}
                </div>
              </div>

              <!-- Step 3: Free-publish or mass send (OpenAPI) -->
              <div v-if="isOpenApi" class="field-group wechat-bundle-panel">
                <label class="field-label">{{ t("wechatBundle.publishSection") }}</label>
                <div class="segmented segmented-full" role="group">
                  <button
                    :class="{ active: publishMode === 'freepublish' }"
                    type="button"
                    :disabled="busy"
                    @click="publishMode = 'freepublish'"
                  >
                    {{ t("wechatBundle.modeFreepublish") }}
                  </button>
                  <button
                    :class="{ active: publishMode === 'mass' }"
                    type="button"
                    :disabled="busy"
                    @click="publishMode = 'mass'"
                  >
                    {{ t("wechatBundle.modeMass") }}
                  </button>
                </div>

                <template v-if="publishMode === 'mass'">
                  <div class="field-group" style="margin-top: 6px">
                    <label class="field-label">{{ t("publish.massAudience") }}</label>
                    <select
                      v-model="selectedTagValue"
                      class="field-input field-input-sm"
                      :disabled="busy"
                    >
                      <option value="all">{{ t("publish.massAllFollowers") }}</option>
                      <option
                        v-for="tag in tags"
                        :key="tag.id"
                        :value="String(tag.id)"
                      >
                        {{ t("publish.massTagOption", { name: tag.name, count: tag.count }) }}
                      </option>
                    </select>
                  </div>
                  <div class="publish-wechat-danger-box">
                    <label class="publish-wechat-check">
                      <input
                        v-model="sendIgnoreReprint"
                        type="checkbox"
                        :disabled="busy"
                      />
                      <span>{{ t("publish.ignoreReprint") }}</span>
                    </label>
                    <label class="publish-wechat-check">
                      <input
                        v-model="massConfirmed"
                        type="checkbox"
                        :disabled="busy"
                      />
                      <span>
                        {{
                          t("wechatBundle.confirmMass", {
                            count: slots.length,
                            target: massTargetLabel,
                          })
                        }}
                      </span>
                    </label>
                  </div>
                </template>

                <button
                  class="btn btn-primary btn-sm"
                  :class="{ 'btn-danger': publishMode === 'mass' }"
                  type="button"
                  :disabled="
                    busy ||
                    slots.length === 0 ||
                    (publishMode === 'mass' && !massConfirmed)
                  "
                  @click="submitPublish"
                >
                  {{
                    publishMode === "mass"
                      ? t("wechatBundle.ctaMass", { count: slots.length })
                      : t("wechatBundle.ctaFreepublish", { count: slots.length })
                  }}
                </button>
              </div>
              <div v-else class="muted" style="font-size: 11.5px; line-height: 1.5">
                {{ t("wechatBundle.webModeNote") }}
              </div>

              <div class="muted" style="font-size: 11px; line-height: 1.5">
                {{ t("wechatBundle.platformLimitNote") }}
              </div>
            </div>
          </div>

          <!-- TAB 2: HISTORY & STATS -->
          <div v-else class="wechat-bundle-history">
            <div v-if="bundles.length === 0" class="muted" style="padding: 16px 0">
              {{ t("wechatBundle.historyEmpty") }}
            </div>
            <div v-else class="wechat-bundle-history-list">
              <div
                v-for="b in bundles"
                :key="b.bundleId"
                class="wechat-bundle-history-card"
              >
                <div class="publish-section-head">
                  <div class="field-row" style="gap: 8px; flex-wrap: wrap">
                    <strong>{{ b.label || b.items[0]?.remoteTitle || b.bundleId }}</strong>
                    <span class="badge">{{ bundleStatusLabel(b.status) }}</span>
                    <span v-if="b.remoteDiscovered" class="badge badge-wechat-site">
                      {{ t("wechatBundle.remoteDiscovered") }}
                    </span>
                  </div>
                  <div class="field-row" style="gap: 6px; flex-wrap: wrap">
                    <button
                      v-if="b.status === 'draft' || b.status === 'freepublish-failed'"
                      class="btn btn-xs"
                      type="button"
                      @click="loadBundleIntoComposer(b)"
                    >
                      {{ t("wechatBundle.loadDraft") }}
                    </button>
                    <button
                      v-if="isOpenApi && b.msgId && (b.status === 'mass-sending' || b.status === 'mass-sent')"
                      class="btn btn-xs"
                      type="button"
                      @click="refreshMassStatus(b)"
                    >
                      {{ t("wechatBundle.refreshStatus") }}
                    </button>
                    <button
                      v-if="isOpenApi && (b.msgId || b.remoteArticleId) && b.status !== 'deleted'"
                      class="btn btn-xs"
                      type="button"
                      @click="deleteRemote(b, null)"
                    >
                      {{ t("wechatBundle.deleteBundle") }}
                    </button>
                  </div>
                </div>
                <div class="wechat-bundle-history-items">
                  <div
                    v-for="it in b.items"
                    :key="`${b.bundleId}-${it.slotIndex}`"
                    class="wechat-bundle-history-item"
                  >
                    <span class="muted" style="font-size: 11px; min-width: 44px">
                      {{
                        it.slotIndex === 0
                          ? t("wechatBundle.headBadge")
                          : t("wechatBundle.subBadge", { n: it.slotIndex + 1 })
                      }}
                    </span>
                    <span
                      class="truncate"
                      style="flex: 1"
                      :style="it.isDeleted ? { textDecoration: 'line-through', opacity: 0.6 } : undefined"
                    >
                      {{ it.remoteTitle }}
                    </span>
                    <span
                      v-if="it.failReason"
                      class="muted"
                      style="font-size: 11px; color: var(--danger)"
                    >
                      {{ it.failReason }}
                    </span>
                    <span v-if="it.isDeleted" class="badge">{{ t("wechatBundle.deletedBadge") }}</span>
                    <button
                      v-if="isOpenApi && !it.isDeleted && (b.msgId || b.remoteArticleId) && b.status !== 'deleted'"
                      class="btn btn-quiet btn-xs"
                      type="button"
                      @click="deleteRemote(b, it.slotIndex)"
                    >
                      {{ t("wechatBundle.deleteSlot") }}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <!-- OpenAPI DataCube Stats -->
            <div v-if="isOpenApi" class="wechat-bundle-stats-section">
              <div class="publish-section-head">
                <span class="field-label" style="margin: 0">
                  {{ t("wechatBundle.statsTitle") }}
                </span>
              </div>
              <div class="field-row" style="gap: 8px; flex-wrap: wrap; margin: 8px 0">
                <input
                  v-model="statsDate"
                  type="date"
                  class="field-input field-input-sm"
                  style="width: 150px"
                />
                <select
                  v-model="statsKind"
                  class="field-input field-input-sm"
                  style="width: 140px"
                >
                  <option value="total">{{ t("wechatBundle.statsKindTotal") }}</option>
                  <option value="summary">{{ t("wechatBundle.statsKindSummary") }}</option>
                  <option value="read">{{ t("wechatBundle.statsKindRead") }}</option>
                  <option value="share">{{ t("wechatBundle.statsKindShare") }}</option>
                </select>
                <button
                  class="btn btn-sm"
                  type="button"
                  :disabled="loadingStats"
                  @click="queryStats"
                >
                  {{ t("wechatBundle.statsQuery") }}
                </button>
              </div>
              <div v-if="statsRows.length === 0" class="muted" style="font-size: 11.5px">
                {{ t("wechatBundle.statsEmpty") }}
              </div>
              <table v-else class="wechat-stats-table">
                <thead>
                  <tr>
                    <th>{{ t("wechatBundle.statsColTitle") }}</th>
                    <th>{{ t("wechatBundle.statsColRead") }}</th>
                    <th>{{ t("wechatBundle.statsColShare") }}</th>
                    <th>{{ t("wechatBundle.statsColFav") }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(row, rIdx) in statsRows" :key="rIdx">
                    <td>{{ row.title || row.ref_date || "-" }}</td>
                    <td>{{ statReadText(row) }}</td>
                    <td>{{ row.share_user ?? 0 }} / {{ row.share_count ?? 0 }}</td>
                    <td>{{ row.add_to_fav_count ?? row.add_to_fav_user ?? 0 }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { ArrowDown, ArrowUp, Trash2, X } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import {
  formatWechatDraftPostId,
  isPublishedWechatPostId,
  parseWechatCropSpec,
  siteDisplayName,
  WECHAT_LIMITS,
} from "@mxr612/blog-cli/site-utils";
import { extractWechatRenderAssets } from "@mxr612/blog-cli/wechat-render";
import { t } from "../i18n";
import type {
  PostWechatMeta,
  StudioPostItem,
  StudioSiteEntry,
  WechatBundleRecord,
  WechatImageMaterial,
  WechatUserTag,
} from "../types/studio";
import { renderStudioPostForWechat } from "../utils/wechat-preview";
import WechatCoverCropper from "./WechatCoverCropper.vue";

interface ComposerSlot {
  key: string;
  docId: string | null;
  localFilePath: string | null;
  title: string;
  summary: string;
  body: string;
  bibliography: string;
  citationStyle: string;
  wechatMeta: PostWechatMeta;
  renderedHtml: string;
  renderedPlainText: string;
  baseUrl: string | null;
}

const props = withDefaults(
  defineProps<{
    open: boolean;
    wechatSites: StudioSiteEntry[];
    posts: StudioPostItem[];
    initialSiteUrl?: string | null;
    initialDocId?: string | null;
    embedded?: boolean;
    fixedSiteUrl?: string | null;
    tab?: "composer" | "history" | null;
  }>(),
  {
    initialSiteUrl: null,
    initialDocId: null,
    embedded: false,
    fixedSiteUrl: null,
    tab: null,
  },
);

const emit = defineEmits<{
  close: [];
  updated: [];
  "update:tab": [tab: "composer" | "history"];
  toast: [message: string, kind?: "info" | "error"];
}>();

const activeTab = ref<"composer" | "history">(props.tab ?? "composer");

function setActiveTab(next: "composer" | "history") {
  activeTab.value = next;
  emit("update:tab", next);
}
const selectedSiteUrl = ref("");
const bundleId = ref<string | null>(null);
const currentMediaId = ref("");
const bundleLabel = ref("");
const slots = ref<ComposerSlot[]>([]);
const selectedSlotIndex = ref(0);
const postSearch = ref("");
const loadingSlotKey = ref<string | null>(null);
const dragFromIndex = ref<number | null>(null);

const syncingDraft = ref(false);
const publishing = ref(false);
const busy = computed(() => syncingDraft.value || publishing.value);

const previewWxname = ref("");
const publishMode = ref<"freepublish" | "mass">("freepublish");
const selectedTagValue = ref("all");
const tags = ref<WechatUserTag[]>([]);
const sendIgnoreReprint = ref(false);
const massConfirmed = ref(false);

const cropperOpen = ref(false);
const materialPickerOpen = ref(false);
const loadingMaterials = ref(false);
const materials = ref<WechatImageMaterial[]>([]);
const materialUrlById = ref<Record<string, string>>({});

const bundles = ref<WechatBundleRecord[]>([]);
let auxLoadSeq = 0;
const statsDate = ref(yesterdayIsoDate());
const statsKind = ref<"total" | "summary" | "read" | "share">("total");
const loadingStats = ref(false);
const statsRows = ref<Array<Record<string, unknown>>>([]);

function yesterdayIsoDate(): string {
  const d = new Date(Date.now() - 86_400_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const activeSite = computed(
  () =>
    props.wechatSites.find((s) => s.url === selectedSiteUrl.value) ??
    props.wechatSites[0] ??
    null,
);
const isOpenApi = computed(() => activeSite.value?.wechat?.authMode === "openapi");
const activeSlot = computed(() => slots.value[selectedSlotIndex.value] ?? null);

const massTargetLabel = computed(() => {
  if (selectedTagValue.value === "all") return t("publish.massAllFollowers");
  const hit = tags.value.find((tg) => String(tg.id) === selectedTagValue.value);
  return hit ? hit.name : selectedTagValue.value;
});

function isPostEligibleForSelectedSite(post: StudioPostItem): boolean {
  const targetSite = selectedSiteUrl.value;
  if (!targetSite || post.status === "archived") return false;
  const wxBinding = (post.siteBindings ?? []).find(
    (b) => b.siteUrl === targetSite,
  );
  const targetsCurrent =
    (post.targetSites ?? []).includes(targetSite) ||
    Boolean(wxBinding) ||
    post.siteUrl === targetSite;
  if (!targetsCurrent) return false;
  const sentOnCurrent =
    Boolean(
      wxBinding &&
        (wxBinding.status === "published" ||
          wxBinding.remoteKind === "published" ||
          isPublishedWechatPostId(wxBinding.postId)),
    ) ||
    Boolean(!wxBinding && post.siteUrl === targetSite && post.status === "published");
  return !sentOnCurrent;
}

const candidatePosts = computed(() => {
  const q = postSearch.value.trim().toLowerCase();
  const targetSite = selectedSiteUrl.value;
  if (!targetSite) return [];
  const entries: Array<{ post: StudioPostItem; synced: boolean; idx: number }> = [];
  for (let idx = 0; idx < props.posts.length; idx += 1) {
    const post = props.posts[idx];
    if (!post || !isPostEligibleForSelectedSite(post)) continue;
    if (q && !(post.title || "").toLowerCase().includes(q)) continue;
    const wxBinding = (post.siteBindings ?? []).find(
      (b) => b.siteUrl === targetSite,
    );
    const synced = Boolean(
      wxBinding || (post.siteUrl === targetSite && post.status === "draft"),
    );
    entries.push({ post, synced, idx });
  }
  entries.sort((a, b) => {
    if (a.synced !== b.synced) return a.synced ? -1 : 1;
    return a.idx - b.idx;
  });
  return entries.slice(0, 40);
});

const activeSlotStats = computed(() => {
  const html = activeSlot.value?.renderedHtml ?? "";
  return {
    chars: [...html].length,
    bytes: new TextEncoder().encode(html).length,
  };
});

const activeSlotOverLimit = computed(
  () =>
    activeSlotStats.value.chars >= WECHAT_LIMITS.contentMaxChars ||
    activeSlotStats.value.bytes >= WECHAT_LIMITS.contentMaxBytes,
);

function isPostInSlots(post: StudioPostItem): boolean {
  return slots.value.some(
    (s) =>
      s.key === post.key ||
      (Boolean(post.docId) && s.docId === post.docId) ||
      (Boolean(post.localFilePath) && s.localFilePath === post.localFilePath),
  );
}

function slotCoverUrl(slot: ComposerSlot): string {
  let raw =
    slot.wechatMeta.coverImage?.trim() ||
    activeSite.value?.wechat?.defaultCoverImage?.trim() ||
    "";
  if (!raw || raw === "auto") {
    raw = extractWechatRenderAssets(slot.body ?? "").images[0]?.rawSrc?.trim() ?? "";
  }
  if (!raw || raw === "auto") return "";
  if (raw.startsWith("wechat-media://")) {
    const mediaId = raw.slice("wechat-media://".length).trim();
    return mediaId ? (materialUrlById.value[mediaId] ?? "") : "";
  }
  if (/^(?:https?:\/\/|data:image\/|studio-asset:\/\/)/i.test(raw)) return raw;
  const rel = raw.replace(/^(?:\.\/)+/, "");
  return `studio-asset://local/${rel.split("/").filter(Boolean).map(encodeURIComponent).join("/")}`;
}

function slotCoverImgStyle(slot: ComposerSlot, ratio: "2.35_1" | "1_1") {
  const spec =
    ratio === "2.35_1" ? slot.wechatMeta.coverCrop235_1 : slot.wechatMeta.coverCrop1_1;
  const box = parseWechatCropSpec(spec);
  if (!box) {
    return { width: "100%", height: "100%", objectFit: "cover" as const };
  }
  const cx = ((box.x1 + box.x2) / 2) * 100;
  const cy = ((box.y1 + box.y2) / 2) * 100;
  return {
    width: "100%",
    height: "100%",
    objectFit: "cover" as const,
    objectPosition: `${cx.toFixed(1)}% ${cy.toFixed(1)}%`,
  };
}

async function renderSlot(slot: ComposerSlot) {
  try {
    const res = await renderStudioPostForWechat({
      title: slot.title,
      body: slot.body,
      bibliography: slot.bibliography,
      citationStyle: slot.citationStyle,
      baseUrl: slot.baseUrl,
      theme: slot.wechatMeta.theme ?? activeSite.value?.wechat?.defaultTheme ?? "classic",
      footnoteLinks: slot.wechatMeta.footnoteLinks !== false,
      includeTitleHeading: false,
      inlineLocalImages: false,
    });
    slot.renderedHtml = res.html;
    slot.renderedPlainText = res.plainText;
  } catch {
    slot.renderedHtml = "";
    slot.renderedPlainText = "";
  }
}

async function addPost(post: StudioPostItem) {
  if (slots.value.length >= WECHAT_LIMITS.maxArticlesPerBundle || isPostInSlots(post)) {
    return;
  }
  let resolvedPost = post;
  if (post.metadataOnly && !post.body?.trim()) {
    if (
      post.id &&
      post.siteUrl &&
      typeof window.studio?.getPost === "function"
    ) {
      loadingSlotKey.value = post.key;
      try {
        const fetched = await window.studio.getPost({
          siteUrl: post.siteUrl,
          id: post.id,
        });
        if (fetched) {
          resolvedPost = { ...post, ...fetched };
        }
      } catch {
        // Keep metadataOnly post so empty-body check below reports the error cleanly
      } finally {
        loadingSlotKey.value = null;
      }
    }
    if (!resolvedPost.body?.trim()) {
      emit("toast", t("wechatBundle.emptyBodyError"), "error");
      return;
    }
  }
  const slot: ComposerSlot = {
    key: resolvedPost.key || resolvedPost.docId || resolvedPost.localFilePath || "",
    docId: resolvedPost.docId ?? null,
    localFilePath: resolvedPost.localFilePath ?? null,
    title: resolvedPost.title || "",
    summary: resolvedPost.summary || "",
    body: resolvedPost.body || "",
    bibliography: resolvedPost.bibliography || "",
    citationStyle: resolvedPost.citationStyle || "apa",
    wechatMeta: { ...(resolvedPost.wechatMeta ?? {}) },
    renderedHtml: "",
    renderedPlainText: "",
    baseUrl: resolvedPost.siteUrl ?? null,
  };
  slots.value.push(slot);
  selectedSlotIndex.value = slots.value.length - 1;
  await renderSlot(slot);
}

function moveSlot(idx: number, delta: number) {
  const nextIdx = idx + delta;
  if (nextIdx < 0 || nextIdx >= slots.value.length) return;
  const copy = [...slots.value];
  const [moved] = copy.splice(idx, 1);
  if (!moved) return;
  copy.splice(nextIdx, 0, moved);
  slots.value = copy;
  selectedSlotIndex.value = nextIdx;
}

function removeSlot(idx: number) {
  slots.value.splice(idx, 1);
  if (selectedSlotIndex.value >= slots.value.length) {
    selectedSlotIndex.value = Math.max(0, slots.value.length - 1);
  }
}

function onDragStart(idx: number) {
  dragFromIndex.value = idx;
}

function onDrop(targetIdx: number) {
  if (dragFromIndex.value === null || dragFromIndex.value === targetIdx) return;
  const copy = [...slots.value];
  const [moved] = copy.splice(dragFromIndex.value, 1);
  if (!moved) return;
  copy.splice(targetIdx, 0, moved);
  slots.value = copy;
  selectedSlotIndex.value = targetIdx;
  dragFromIndex.value = null;
}

function persistSlotWechatMeta(slot: ComposerSlot) {
  if (
    (slot.docId || slot.localFilePath) &&
    typeof window.studio?.saveWechatPostMeta === "function"
  ) {
    void window.studio
      .saveWechatPostMeta({
        docId: slot.docId,
        localFilePath: slot.localFilePath,
        wechatMeta: { ...slot.wechatMeta },
      })
      .catch(() => {});
  }
}

function updateActiveSlotCrop(ratio: "2.35_1" | "1_1", spec: string) {
  const slot = activeSlot.value;
  if (!slot) return;
  if (ratio === "2.35_1") {
    slot.wechatMeta = { ...slot.wechatMeta, coverCrop235_1: spec };
  } else {
    slot.wechatMeta = { ...slot.wechatMeta, coverCrop1_1: spec };
  }
  persistSlotWechatMeta(slot);
}

async function openMaterialPicker() {
  if (!selectedSiteUrl.value || typeof window.studio?.listWechatImageMaterials !== "function") {
    return;
  }
  materialPickerOpen.value = !materialPickerOpen.value;
  if (!materialPickerOpen.value) return;
  loadingMaterials.value = true;
  try {
    const res = await window.studio.listWechatImageMaterials({
      siteUrl: selectedSiteUrl.value,
      offset: 0,
      count: 20,
    });
    if (res.ok) {
      materials.value = res.items;
      const nextMap = { ...materialUrlById.value };
      for (const mat of res.items) {
        if (mat.mediaId && mat.url) {
          nextMap[mat.mediaId] = mat.url;
        }
      }
      materialUrlById.value = nextMap;
    } else if (res.error) {
      emit("toast", res.error, "error");
    }
  } finally {
    loadingMaterials.value = false;
  }
}

function applyMaterialCover(mat: WechatImageMaterial) {
  const slot = activeSlot.value;
  if (!slot) return;
  if (mat.mediaId && mat.url) {
    materialUrlById.value = {
      ...materialUrlById.value,
      [mat.mediaId]: mat.url,
    };
  }
  slot.wechatMeta = {
    ...slot.wechatMeta,
    coverImage: `wechat-media://${mat.mediaId}`,
  };
  persistSlotWechatMeta(slot);
  materialPickerOpen.value = false;
}

function resetComposerState() {
  bundleId.value = null;
  currentMediaId.value = "";
  bundleLabel.value = "";
  slots.value = [];
  selectedSlotIndex.value = 0;
  massConfirmed.value = false;
  cropperOpen.value = false;
  materialPickerOpen.value = false;
}

function findOverLimitSlotIndex(): number {
  const encoder = new TextEncoder();
  for (let i = 0; i < slots.value.length; i += 1) {
    const html = slots.value[i]?.renderedHtml ?? "";
    const chars = [...html].length;
    const bytes = encoder.encode(html).length;
    if (
      chars >= WECHAT_LIMITS.contentMaxChars ||
      bytes >= WECHAT_LIMITS.contentMaxBytes
    ) {
      return i;
    }
  }
  return -1;
}

async function loadSiteAuxiliaryData() {
  const siteUrl = selectedSiteUrl.value;
  if (!siteUrl) return;
  const seq = ++auxLoadSeq;
  previewWxname.value = activeSite.value?.wechat?.defaultPreviewWxname ?? "";
  if (typeof window.studio?.listWechatBundles === "function") {
    const bRes = await window.studio.listWechatBundles(siteUrl);
    if (seq !== auxLoadSeq) return;
    if (bRes.ok) bundles.value = bRes.bundles;
  }
  if (isOpenApi.value && typeof window.studio?.listWechatTags === "function") {
    const tRes = await window.studio.listWechatTags(siteUrl);
    if (seq !== auxLoadSeq) return;
    if (tRes.ok) tags.value = tRes.tags;
  } else if (seq === auxLoadSeq) {
    tags.value = [];
  }
}

function buildPushPayload(mode: "draft" | "freepublish" | "mass") {
  const chosenTag =
    mode === "mass" && selectedTagValue.value !== "all"
      ? tags.value.find((tg) => String(tg.id) === selectedTagValue.value)
      : null;
  return {
    siteUrl: selectedSiteUrl.value,
    bundleId: bundleId.value,
    remoteMediaId: currentMediaId.value || null,
    label: bundleLabel.value.trim() || undefined,
    items: slots.value.map((s) => ({
      docId: s.docId,
      localFilePath: s.localFilePath,
      title: s.title,
      summary: s.summary,
      body: s.body,
      html: s.renderedHtml,
      plainText: s.renderedPlainText,
      bibliography: s.bibliography,
      citationStyle: s.citationStyle as any,
      wechatMeta: s.wechatMeta,
    })),
    publishMode: mode,
    massTarget:
      mode === "mass"
        ? chosenTag
          ? { isToAll: false, tagId: chosenTag.id, tagName: chosenTag.name }
          : { isToAll: true }
        : null,
    sendIgnoreReprint: mode === "mass" && sendIgnoreReprint.value,
  };
}

async function syncDraft() {
  if (busy.value || slots.value.length === 0 || !selectedSiteUrl.value) return;
  if (typeof window.studio?.pushWechatBundle !== "function") return;
  syncingDraft.value = true;
  try {
    for (const s of slots.value) {
      if (!s.renderedHtml) await renderSlot(s);
    }
    const overIdx = findOverLimitSlotIndex();
    if (overIdx >= 0) {
      emit("toast", t("wechatBundle.overLimitBlocked", { n: overIdx + 1 }), "error");
      return;
    }
    const res = await window.studio.pushWechatBundle(buildPushPayload("draft"));
    if (!res.ok) {
      emit("toast", res.error || "Failed to sync bundle draft", "error");
      return;
    }
    if (res.bundle) {
      bundleId.value = res.bundle.bundleId;
      currentMediaId.value = res.bundle.remoteMediaId ?? "";
      emit(
        "toast",
        t("wechatBundle.draftSaved", {
          count: res.bundle.items.length,
          mediaId: res.bundle.remoteMediaId ?? "-",
        }),
      );
    }
    await loadSiteAuxiliaryData();
    emit("updated");
  } finally {
    syncingDraft.value = false;
  }
}

async function sendPreview() {
  if (!currentMediaId.value || !previewWxname.value.trim()) return;
  if (typeof window.studio?.previewWechatDraft !== "function") return;
  syncingDraft.value = true;
  try {
    const res = await window.studio.previewWechatDraft({
      siteUrl: selectedSiteUrl.value,
      mediaId: currentMediaId.value,
      wxname: previewWxname.value.trim(),
      saveDefaultWxname: true,
    });
    if (!res.ok) {
      emit("toast", res.error || "Preview failed", "error");
      return;
    }
    emit(
      "toast",
      t("wechatBundle.previewSent", {
        count: slots.value.length,
        target: previewWxname.value.trim(),
      }),
    );
  } finally {
    syncingDraft.value = false;
  }
}

async function submitPublish() {
  if (busy.value || slots.value.length === 0) return;
  if (publishMode.value === "mass" && !massConfirmed.value) return;
  if (typeof window.studio?.pushWechatBundle !== "function") return;
  publishing.value = true;
  try {
    for (const s of slots.value) {
      if (!s.renderedHtml) await renderSlot(s);
    }
    const overIdx = findOverLimitSlotIndex();
    if (overIdx >= 0) {
      emit("toast", t("wechatBundle.overLimitBlocked", { n: overIdx + 1 }), "error");
      return;
    }
    const mode = publishMode.value;
    const res = await window.studio.pushWechatBundle(buildPushPayload(mode));
    if (res.savedBundle) {
      bundleId.value = res.savedBundle.bundleId;
      currentMediaId.value = res.savedBundle.remoteMediaId ?? "";
    }
    if (!res.ok) {
      emit("toast", res.error || "Publish failed", "error");
      return;
    }
    const submittedCount = slots.value.length;
    if (mode === "mass") {
      emit(
        "toast",
        t("wechatBundle.massSubmitted", {
          msgId: res.wechatPublish?.msgId ?? "-",
        }),
      );
    } else {
      emit(
        "toast",
        t("wechatBundle.publishSubmitted", { count: submittedCount }),
      );
    }
    resetComposerState();
    setActiveTab("history");
    await loadSiteAuxiliaryData();
    emit("updated");
  } finally {
    publishing.value = false;
  }
}

function bundleStatusLabel(status: WechatBundleRecord["status"]): string {
  switch (status) {
    case "draft":
      return t("wechatBundle.statusDraft");
    case "freepublish-pending":
      return t("wechatBundle.statusPending");
    case "freepublish-failed":
      return t("wechatBundle.statusPublishFailed");
    case "published":
      return t("wechatBundle.statusPublished");
    case "mass-sending":
      return t("wechatBundle.statusMassSending");
    case "mass-sent":
      return t("wechatBundle.statusMassSent");
    case "mass-failed":
      return t("wechatBundle.statusMassFailed");
    case "deleted":
      return t("wechatBundle.statusDeleted");
    default:
      return status;
  }
}

async function refreshMassStatus(bundle: WechatBundleRecord) {
  if (!bundle.msgId || typeof window.studio?.getWechatMassStatus !== "function") return;
  const res = await window.studio.getWechatMassStatus({
    siteUrl: bundle.siteUrl,
    msgId: bundle.msgId,
    bundleId: bundle.bundleId,
  });
  if (!res.ok) {
    emit("toast", res.error || "Failed to refresh mass status", "error");
    return;
  }
  await loadSiteAuxiliaryData();
  emit("updated");
  emit(
    "toast",
    t("wechatBundle.massStatusRefreshed", {
      status: res.bundle
        ? bundleStatusLabel(res.bundle.status)
        : (res.msgStatus || "-"),
    }),
  );
}

async function deleteRemote(
  bundle: WechatBundleRecord,
  articleIndex: number | null,
) {
  if (typeof window.studio?.deleteWechatRemotePublished !== "function") return;
  const confirmText =
    articleIndex === null
      ? t("wechatBundle.deleteConfirmWhole")
      : t("wechatBundle.deleteConfirmSlot", { n: articleIndex + 1 });
  if (typeof window.confirm === "function" && !window.confirm(confirmText)) {
    return;
  }
  const mode = bundle.msgId ? "mass" : "freepublish";
  const res = await window.studio.deleteWechatRemotePublished({
    siteUrl: bundle.siteUrl,
    mode,
    msgId: bundle.msgId,
    articleId: bundle.remoteArticleId,
    articleIndex,
    bundleId: bundle.bundleId,
  });
  if (!res.ok) {
    emit("toast", res.error || "Delete failed", "error");
    return;
  }
  await loadSiteAuxiliaryData();
  emit("updated");
}

async function loadBundleIntoComposer(bundle: WechatBundleRecord) {
  bundleId.value = bundle.remoteDiscovered ? null : bundle.bundleId;
  currentMediaId.value = bundle.remoteMediaId ?? "";
  bundleLabel.value = bundle.label ?? "";
  const totalCount = bundle.items.length;
  const nextMaterialUrls = { ...materialUrlById.value };
  for (const it of bundle.items) {
    if (it.thumbMediaId && it.thumbUrl) {
      nextMaterialUrls[it.thumbMediaId] = it.thumbUrl;
    }
  }
  materialUrlById.value = nextMaterialUrls;

  const hydratedSlots = await Promise.all(
    bundle.items.map(async (it) => {
      const compositeId = bundle.remoteMediaId
        ? formatWechatDraftPostId(bundle.remoteMediaId, it.slotIndex, totalCount)
        : "";
      const matched = props.posts.find(
        (p) =>
          (it.docId && p.docId === it.docId) ||
          (it.localFilePath && p.localFilePath === it.localFilePath) ||
          (compositeId && p.siteUrl === bundle.siteUrl && p.id === compositeId),
      );
      let title = matched?.title ?? it.remoteTitle;
      let summary = matched?.summary ?? "";
      let body = matched?.body ?? "";
      let fetchedMeta: PostWechatMeta | null = null;

      if (
        !body.trim() &&
        compositeId &&
        typeof window.studio?.getPost === "function"
      ) {
        try {
          const fetched = await window.studio.getPost({
            siteUrl: bundle.siteUrl,
            id: compositeId,
          });
          if (fetched) {
            title = fetched.title || title;
            summary = fetched.summary ?? summary;
            body = fetched.body ?? body;
            fetchedMeta = fetched.wechatMeta ?? null;
          }
        } catch {
          // Keep metadata-only fallback if remote slot cannot be fetched
        }
      }

      return {
        key: matched?.key || `${bundle.bundleId}-${it.slotIndex}`,
        docId: it.docId ?? matched?.docId ?? null,
        localFilePath: it.localFilePath ?? matched?.localFilePath ?? null,
        title,
        summary,
        body,
        bibliography: matched?.bibliography ?? "",
        citationStyle: matched?.citationStyle ?? "apa",
        wechatMeta: {
          ...(fetchedMeta ?? {}),
          ...(matched?.wechatMeta ?? {}),
          ...(it.coverCrop235_1 ? { coverCrop235_1: it.coverCrop235_1 } : {}),
          ...(it.coverCrop1_1 ? { coverCrop1_1: it.coverCrop1_1 } : {}),
        },
        renderedHtml: "",
        renderedPlainText: "",
        baseUrl: matched?.siteUrl ?? bundle.siteUrl ?? null,
      };
    }),
  );

  slots.value = hydratedSlots;
  selectedSlotIndex.value = 0;
  setActiveTab("composer");
  await Promise.all(slots.value.map((s) => renderSlot(s)));
}

function statReadText(row: Record<string, unknown>): string {
  const details = Array.isArray(row.details) ? row.details : [];
  if (details.length > 0) {
    const latest = details[details.length - 1] as Record<string, unknown>;
    return `${latest.int_page_read_user ?? 0} / ${latest.int_page_read_count ?? 0}`;
  }
  return `${row.int_page_read_user ?? 0} / ${row.int_page_read_count ?? 0}`;
}

async function queryStats() {
  if (!selectedSiteUrl.value || typeof window.studio?.getWechatStats !== "function") {
    return;
  }
  loadingStats.value = true;
  try {
    const res = await window.studio.getWechatStats({
      siteUrl: selectedSiteUrl.value,
      beginDate: statsDate.value,
      endDate: statsDate.value,
      kind: statsKind.value,
    });
    if (!res.ok) {
      emit("toast", res.error || "Failed to fetch stats", "error");
      statsRows.value = [];
      return;
    }
    statsRows.value = res.list;
  } finally {
    loadingStats.value = false;
  }
}

function onBackdropClick() {
  if (props.embedded) return;
  onClose();
}

function onClose() {
  if (busy.value) return;
  emit("close");
}

watch(
  () => props.tab,
  (nextTab) => {
    if (nextTab === "composer" || nextTab === "history") {
      activeTab.value = nextTab;
    }
  },
  { immediate: true },
);

watch(
  () => props.fixedSiteUrl,
  (next) => {
    if (props.embedded && props.open && next && next !== selectedSiteUrl.value) {
      selectedSiteUrl.value = next;
    }
  },
);

watch(selectedSiteUrl, (next, prev) => {
  if (!props.open || !prev || next === prev) return;
  resetComposerState();
  selectedTagValue.value = "all";
  materials.value = [];
  materialUrlById.value = {};
  statsRows.value = [];
  void loadSiteAuxiliaryData();
});

watch(
  () => props.open,
  async (isOpen) => {
    if (!isOpen) {
      selectedSiteUrl.value = "";
      return;
    }
    const preferredOpenApi = props.wechatSites.find(
      (s) => s.wechat?.authMode === "openapi",
    );
    selectedSiteUrl.value =
      props.fixedSiteUrl ||
      props.initialSiteUrl ||
      preferredOpenApi?.url ||
      props.wechatSites[0]?.url ||
      "";
    resetComposerState();
    selectedTagValue.value = "all";
    activeTab.value = props.tab ?? "composer";
    if (props.initialDocId) {
      const seed = props.posts.find(
        (p) => p.docId === props.initialDocId || p.key === props.initialDocId,
      );
      if (seed && isPostEligibleForSelectedSite(seed)) await addPost(seed);
    }
    await loadSiteAuxiliaryData();
  },
  { immediate: true },
);
</script>
