<template>
  <Teleport to="body" :disabled="embedded">
    <div
      v-if="open"
      :class="embedded ? 'wechat-preview-embedded-backdrop' : 'modal-backdrop'"
      @click.self="onBackdropClick"
    >
      <div
        :class="embedded ? 'wechat-preview-embedded' : 'modal-card wechat-preview-modal-card'"
        :role="embedded ? undefined : 'dialog'"
        :aria-modal="embedded ? undefined : 'true'"
        :aria-labelledby="embedded ? undefined : 'wechat-preview-title'"
      >
        <div v-if="!embedded" class="modal-header">
          <div style="min-width: 0">
            <h3 id="wechat-preview-title" class="modal-title">
              {{ t("wechat.title") }}
            </h3>
            <div v-if="title" class="muted truncate" style="font-size: 12px; margin-top: 2px">
              {{ title }}
            </div>
          </div>
          <button
            class="btn btn-quiet btn-sm modal-close"
            type="button"
            :aria-label="t('common.close')"
            @click="onClose"
          >
            <X :size="16" aria-hidden="true" />
          </button>
        </div>

        <div class="wechat-preview-body">
          <div class="wechat-preview-stage">
            <div class="wechat-phone-frame">
              <div class="wechat-phone-notch" aria-hidden="true">
                <span class="wechat-phone-speaker" />
              </div>
              <div class="wechat-phone-screen">
                <div class="wechat-article-sheet">
                  <h1 class="wechat-article-title">
                    {{ title.trim() || t("common.untitledArticle") }}
                  </h1>
                  <div v-if="rendering" class="wechat-render-loading">
                    {{ t("wechat.rendering") }}
                  </div>
                  <div
                    class="wechat-article-content"
                    v-html="renderedHtml"
                  />
                </div>
              </div>
            </div>
          </div>

          <div class="wechat-preview-settings">
            <div class="wechat-preview-settings-scroll">
            <div
              v-if="hasWechatSites"
              class="wechat-preview-settings-head"
            >
              <div
                v-if="!embedded && (wechatSites?.length ?? 0) > 1"
                class="field-group"
                style="flex: 1; min-width: 0"
              >
                <label class="field-label">{{ t("wechat.targetAccount") }}</label>
                <select
                  v-model="selectedWechatSiteUrl"
                  class="field-input field-input-sm"
                  :disabled="syncingDraft"
                >
                  <option
                    v-for="site in wechatSites"
                    :key="site.url"
                    :value="site.url"
                  >
                    {{ siteDisplayName(site.url, site.alias) }} ({{
                      site.wechat?.authMode === "web" ? t("common.qrShort") : t("common.apiShort")
                    }})
                  </option>
                </select>
              </div>
              <div
                v-if="activeDraftBinding"
                class="wechat-preview-status-pill"
              >
                {{
                  activeWechatSite?.wechat?.autoSyncDraft !== false
                    ? t("wechat.linkedAutoSync")
                    : t("wechat.linkedDraftBox")
                }}
              </div>
              <div
                v-else-if="activePublishedBinding"
                class="wechat-preview-status-pill"
              >
                {{ t("wechat.publishedImmutablePill") }}
              </div>
            </div>

            <div class="field-group">
              <label class="field-label">{{ t("wechat.themeLabel") }}</label>
              <div class="wechat-theme-chips" role="group" :aria-label="t('wechat.themeLabel')">
                <button
                  v-for="themeItem in WECHAT_THEMES"
                  :key="themeItem.id"
                  class="wechat-theme-chip"
                  :class="{ active: selectedTheme === themeItem.id }"
                  type="button"
                  @click="selectTheme(themeItem.id)"
                >
                  <span
                    class="wechat-theme-swatch"
                    :style="{ backgroundColor: themeItem.accentColor }"
                    aria-hidden="true"
                  />
                  <span>{{ wechatThemeLabel(themeItem.id) }}</span>
                </button>
              </div>
            </div>

            <div class="field-group">
              <label class="field-label">{{ t("wechat.coverLabel") }}</label>
              <div class="publish-wechat-cover-row">
                <div class="publish-wechat-cover-thumb">
                  <img
                    v-if="coverPreviewUrl"
                    :src="coverPreviewUrl"
                    :alt="t('wechat.coverAlt')"
                  />
                  <span v-else class="muted" style="font-size: 11px">
                    {{ t("wechat.autoCover") }}
                  </span>
                </div>
                <div class="publish-wechat-cover-info">
                  <div class="field-row" style="gap: 6px; flex-wrap: wrap">
                    <button
                      class="btn btn-xs"
                      type="button"
                      :disabled="pickingCover"
                      @click="pickCoverImage"
                    >
                      {{
                        pickingCover
                          ? t("wechat.importing")
                          : wechatCoverImage
                            ? t("wechat.changeCover")
                            : t("wechat.chooseCover")
                      }}
                    </button>
                    <button
                      v-if="coverPreviewUrl"
                      class="btn btn-xs"
                      type="button"
                      @click="cropperOpen = !cropperOpen"
                    >
                      {{ t("wechat.cropCoverBtn") }}
                    </button>
                    <button
                      v-if="isOpenApiActiveSite"
                      class="btn btn-xs"
                      type="button"
                      :disabled="loadingMaterials"
                      @click="toggleMaterialPicker"
                    >
                      {{ t("wechat.pickMaterialBtn") }}
                    </button>
                    <button
                      v-if="wechatCoverImage"
                      class="btn btn-quiet btn-xs"
                      type="button"
                      @click="clearCoverImage"
                    >
                      {{ t("wechat.autoPickCover") }}
                    </button>
                  </div>
                  <div class="muted" style="font-size: 11px; line-height: 1.45">
                    {{ t("wechat.coverHint") }}
                  </div>
                </div>
              </div>
              <WechatCoverCropper
                v-if="cropperOpen && coverPreviewUrl"
                :image-url="coverPreviewUrl"
                :crop235_1="wechatCoverCrop235_1"
                :crop1_1="wechatCoverCrop1_1"
                @update:crop235_1="onCropUpdate('2.35_1', $event)"
                @update:crop1_1="onCropUpdate('1_1', $event)"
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
                  @click="selectMaterialCover(mat)"
                >
                  <img :src="mat.url" :alt="mat.name" />
                  <span class="truncate">{{ mat.name || mat.mediaId }}</span>
                </button>
              </div>
            </div>

            <div class="field-group">
              <label class="field-label">{{ t("wechat.authorLabel") }}</label>
              <input
                v-model="wechatAuthor"
                class="field-input field-input-sm"
                maxlength="16"
                :placeholder="defaultWechatSiteAuthor || t('wechat.authorPlaceholder')"
                @input="scheduleMetaEmit()"
                @blur="flushPendingMetaEmit()"
              />
            </div>

            <div class="field-group">
              <label class="field-label">{{ t("wechat.sourceUrlLabel") }}</label>
              <div class="publish-wechat-source">
                <label class="publish-wechat-check">
                  <input
                    v-model="wechatAutoSourceUrl"
                    type="checkbox"
                    @change="emitMetaNow()"
                  />
                  <span>{{ t("wechat.autoSourceUrl") }}</span>
                </label>
                <div
                  v-if="!wechatAutoSourceUrl"
                  class="field-row"
                  style="gap: 6px"
                >
                  <input
                    v-model="wechatCustomSourceUrl"
                    class="field-input field-input-sm"
                    style="flex: 1; min-width: 0"
                    :placeholder="t('wechat.customSourceUrlPlaceholder')"
                    @input="scheduleMetaEmit()"
                    @blur="flushPendingMetaEmit()"
                  />
                  <button
                    v-if="validCustomSourceUrl"
                    class="btn btn-quiet btn-xs"
                    type="button"
                    :title="t('wechat.openSourceUrlTitle')"
                    @click="openExternalHttpUrl(validCustomSourceUrl)"
                  >
                    <span>{{ t("common.open") }}</span>
                    <ArrowUpRight :size="12" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>

            <div class="field-group">
              <label class="field-label">{{ t("wechat.bodyAndComments") }}</label>
              <div class="publish-wechat-toggles">
                <label class="publish-wechat-check">
                  <input
                    v-model="footnoteLinks"
                    type="checkbox"
                    @change="emitMetaNow()"
                  />
                  <span>{{ t("wechat.footnoteLinks") }}</span>
                </label>
                <label class="publish-wechat-check">
                  <input
                    v-model="wechatNeedOpenComment"
                    type="checkbox"
                    @change="onNeedOpenCommentChange()"
                  />
                  <span>{{ t("wechat.openComments") }}</span>
                </label>
                <label class="publish-wechat-check">
                  <input
                    v-model="wechatOnlyFansCanComment"
                    type="checkbox"
                    :disabled="!wechatNeedOpenComment"
                    @change="emitMetaNow()"
                  />
                  <span>{{ t("wechat.onlyFansComment") }}</span>
                </label>
                <div class="muted" style="font-size: 10.5px; line-height: 1.45">
                  {{ t("wechat.commentAutoElectNote") }}
                </div>
                <div
                  v-if="renderedHtml"
                  class="muted"
                  style="font-size: 10.5px; line-height: 1.45"
                  :style="contentOverLimit ? { color: 'var(--danger)' } : undefined"
                >
                  {{
                    t("wechat.contentSizeLabel", {
                      chars: contentCharCount,
                      kb: Math.max(1, Math.round(contentByteCount / 1024)),
                    })
                  }}
                  <span v-if="contentOverLimit"> — {{ t("wechat.contentSizeOver") }}</span>
                </div>
              </div>
            </div>

            <div
              v-if="isOpenApiActiveSite && activeDraftBinding"
              class="field-group"
            >
              <label class="field-label">{{ t("wechat.quickPreviewBtn") }}</label>
              <div class="field-row" style="gap: 6px">
                <input
                  v-model="quickPreviewWxname"
                  class="field-input field-input-sm"
                  style="flex: 1; min-width: 0"
                  :placeholder="t('wechat.quickPreviewPlaceholder')"
                  :disabled="sendingPreview"
                />
                <button
                  class="btn btn-xs"
                  type="button"
                  :disabled="sendingPreview || !quickPreviewWxname.trim()"
                  @click="sendQuickPreview"
                >
                  {{ t("wechat.quickPreviewSend") }}
                </button>
              </div>
            </div>

            <slot name="publish-controls" />

            <div class="muted" style="font-size: 11px; line-height: 1.5; margin-top: auto">
              {{ t("wechat.footerOpenPrefix") }}
              <button
                class="field-link-btn field-link-inline"
                type="button"
                :title="t('publish.openMpBackendTitle')"
                @click="openExternalHttpUrl(WECHAT_MP_CONSOLE_URL)"
              >
                <span>{{ t("common.wechatConsole") }}</span>
                <ArrowUpRight :size="11" aria-hidden="true" />
              </button>
              {{ t("wechat.footerOpenSuffix") }}
            </div>
            </div>

            <div class="wechat-preview-footer">
              <div class="wechat-preview-footer-secondary">
                <button
                  class="btn btn-sm"
                  type="button"
                  :disabled="rendering || copying"
                  @click="copyRichHtml"
                >
                  <Copy :size="14" aria-hidden="true" />
                  <span>{{ copied ? t("wechat.copiedRich") : copying ? t("wechat.copying") : t("wechat.copyRich") }}</span>
                </button>
                <button
                  v-if="hasWechatSites && selectedWechatSiteUrl && (!embedded || isOpenApiActiveSite)"
                  class="btn btn-sm"
                  type="button"
                  :disabled="rendering || syncingDraft"
                  @click="onSyncDraftClick"
                >
                  {{
                    syncingDraft
                      ? t("common.syncing")
                      : activePublishedBinding
                        ? t("wechat.createNewDraftCopy")
                        : activeDraftBinding
                          ? t("wechat.updateDraftBox")
                          : t("wechat.syncDraftBox")
                  }}
                </button>
              </div>
              <button
                v-if="!embedded && hasWechatSites"
                class="btn btn-primary btn-sm wechat-preview-primary-btn"
                type="button"
                :disabled="rendering"
                @click="onOpenPublishClick"
              >
                {{ fromPublishModal ? t("wechat.backToPublish") : t("wechat.goPublish") }}
              </button>
              <div v-else-if="embedded" class="wechat-preview-primary-slot">
                <slot name="primary-action" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { ArrowUpRight, Copy, X } from "lucide-vue-next";
import { t, wechatThemeLabel } from "../i18n";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import {
  isPublishedWechatPostId,
  normalizeWechatThemeId,
  siteDisplayName,
  WECHAT_LIMITS,
  WECHAT_THEMES,
} from "@mxr612/blog-cli/site-utils";
import { extractWechatRenderAssets } from "@mxr612/blog-cli/wechat-render";
import type {
  PostSiteBinding,
  PostWechatMeta,
  StudioSiteEntry,
  WechatImageMaterial,
  WechatThemeId,
} from "../types/studio";
import {
  normalizeExternalHttpUrl,
  openExternalHttpUrl,
  WECHAT_MP_CONSOLE_URL,
} from "../utils/external-links";
import { renderStudioPostForWechat } from "../utils/wechat-preview";
import WechatCoverCropper from "./WechatCoverCropper.vue";

const props = withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    body: string;
    bibliography?: string | null;
    citationStyle?: string | null;
    referencesHeading?: string;
    baseUrl?: string | null;
    localFilePath?: string | null;
    initialWechatMeta?: PostWechatMeta | null;
    wechatSites?: StudioSiteEntry[];
    siteBindings?: PostSiteBinding[];
    hasWechatSites?: boolean;
    syncingDraft?: boolean;
    fromPublishModal?: boolean;
    embedded?: boolean;
    fixedSiteUrl?: string | null;
  }>(),
  {
    bibliography: "",
    citationStyle: "apa",
    referencesHeading: undefined,
    baseUrl: null,
    localFilePath: null,
    initialWechatMeta: null,
    wechatSites: () => [],
    siteBindings: () => [],
    hasWechatSites: false,
    syncingDraft: false,
    fromPublishModal: false,
    embedded: false,
    fixedSiteUrl: null,
  },
);

const emit = defineEmits<{
  close: [];
  "update:wechatMeta": [meta: PostWechatMeta];
  "sync-draft": [payload: { siteUrl: string; wechatMeta: PostWechatMeta }];
  "open-publish": [wechatMeta: PostWechatMeta];
  toast: [message: string, kind?: "info" | "error"];
}>();

const selectedWechatSiteUrl = ref("");
const selectedTheme = ref<WechatThemeId>("classic");
const footnoteLinks = ref<boolean>(true);
const wechatAuthor = ref("");
const wechatCoverImage = ref("");
const wechatAutoSourceUrl = ref(true);
const wechatCustomSourceUrl = ref("");
const wechatNeedOpenComment = ref(false);
const wechatOnlyFansCanComment = ref(false);
const wechatCoverCrop235_1 = ref("");
const wechatCoverCrop1_1 = ref("");
const cropperOpen = ref(false);
const materialPickerOpen = ref(false);
const loadingMaterials = ref(false);
const materials = ref<WechatImageMaterial[]>([]);
const materialUrlById = ref<Record<string, string>>({});
const quickPreviewWxname = ref("");
const sendingPreview = ref(false);
const pickingCover = ref(false);

const renderedHtml = ref("");
const renderedPlain = ref("");
const rendering = ref(false);
const copying = ref(false);
const copied = ref(false);
let renderSeq = 0;
let copiedTimer: ReturnType<typeof setTimeout> | null = null;
let metaEmitTimer: ReturnType<typeof setTimeout> | null = null;
let hasPendingMetaEmit = false;

const activeWechatSite = computed(() => {
  const sites = props.wechatSites ?? [];
  if (selectedWechatSiteUrl.value) {
    return (
      sites.find((s) => s.url === selectedWechatSiteUrl.value) ??
      sites[0] ??
      null
    );
  }
  return sites[0] ?? null;
});

const defaultWechatSiteAuthor = computed(
  () => activeWechatSite.value?.wechat?.defaultAuthor ?? "",
);

const isOpenApiActiveSite = computed(
  () => activeWechatSite.value?.wechat?.authMode === "openapi",
);

const contentCharCount = computed(() => [...renderedHtml.value].length);
const contentByteCount = computed(
  () => new TextEncoder().encode(renderedHtml.value).length,
);
const contentOverLimit = computed(
  () =>
    contentCharCount.value >= WECHAT_LIMITS.contentMaxChars ||
    contentByteCount.value >= WECHAT_LIMITS.contentMaxBytes,
);

const activeDraftBinding = computed(() => {
  const url = selectedWechatSiteUrl.value;
  if (!url) return null;
  const binding = (props.siteBindings ?? []).find((b) => b.siteUrl === url);
  if (
    binding &&
    binding.status === "draft" &&
    !/^(?:pub:|pub-pending:|mass:)/.test(String(binding.postId))
  ) {
    return binding;
  }
  return null;
});

const activePublishedBinding = computed(() => {
  const url = selectedWechatSiteUrl.value;
  if (!url) return null;
  const binding = (props.siteBindings ?? []).find((b) => b.siteUrl === url);
  if (
    binding &&
    (binding.status === "published" ||
      binding.remoteKind === "published" ||
      isPublishedWechatPostId(binding.postId))
  ) {
    return binding;
  }
  return null;
});

const validCustomSourceUrl = computed(() =>
  normalizeExternalHttpUrl(wechatCustomSourceUrl.value),
);

const coverPreviewUrl = computed(() => {
  const rawInput = wechatCoverImage.value.trim();
  let raw =
    rawInput || activeWechatSite.value?.wechat?.defaultCoverImage?.trim() || "";
  if (!raw || raw === "auto") {
    raw = extractWechatRenderAssets(props.body ?? "").images[0]?.rawSrc?.trim() ?? "";
  }
  if (!raw || raw === "auto") return "";
  if (raw.startsWith("wechat-media://")) {
    const mediaId = raw.slice("wechat-media://".length).trim();
    return mediaId ? (materialUrlById.value[mediaId] ?? "") : "";
  }
  if (/^(?:https?:\/\/|data:image\/|studio-asset:\/\/)/i.test(raw)) {
    return raw;
  }
  if (raw.startsWith("/uploads/")) {
    const base = props.baseUrl?.trim() ?? "";
    return /^https?:\/\//i.test(base) ? `${base.replace(/\/+$/, "")}${raw}` : "";
  }
  const normalizedRel = raw.replace(/^(?:\.\/)+/, "");
  const encoded = normalizedRel
    .split("/")
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return encoded ? `studio-asset://local/${encoded}` : "";
});

function initSettingsFromProps() {
  const sites = props.wechatSites ?? [];
  const siteUrlSet = new Set(sites.map((s) => s.url));
  const boundSite = (props.siteBindings ?? []).find((b) =>
    siteUrlSet.has(b.siteUrl),
  );
  selectedWechatSiteUrl.value =
    props.fixedSiteUrl || boundSite?.siteUrl || sites[0]?.url || "";

  const meta = props.initialWechatMeta ?? null;
  const wxSite =
    (selectedWechatSiteUrl.value
      ? sites.find((s) => s.url === selectedWechatSiteUrl.value)
      : null) ?? sites[0];
  const siteDefaults = wxSite?.wechat ?? null;

  selectedTheme.value = normalizeWechatThemeId(
    meta?.theme ?? siteDefaults?.defaultTheme ?? "classic",
  );
  footnoteLinks.value =
    typeof meta?.footnoteLinks === "boolean" ? meta.footnoteLinks : true;
  wechatAuthor.value = meta?.author ?? siteDefaults?.defaultAuthor ?? "";
  wechatCoverImage.value =
    meta?.coverImage ?? siteDefaults?.defaultCoverImage ?? "";
  wechatCoverCrop235_1.value = meta?.coverCrop235_1 ?? "";
  wechatCoverCrop1_1.value = meta?.coverCrop1_1 ?? "";
  quickPreviewWxname.value = siteDefaults?.defaultPreviewWxname ?? "";
  cropperOpen.value = false;
  materialPickerOpen.value = false;
  wechatNeedOpenComment.value =
    typeof meta?.needOpenComment === "boolean"
      ? meta.needOpenComment
      : Boolean(siteDefaults?.needOpenComment);
  wechatOnlyFansCanComment.value =
    typeof meta?.onlyFansCanComment === "boolean"
      ? meta.onlyFansCanComment
      : Boolean(siteDefaults?.onlyFansCanComment);

  const savedSource = String(meta?.contentSourceUrl ?? "").trim();
  if (!savedSource || savedSource === "auto") {
    wechatAutoSourceUrl.value = true;
    wechatCustomSourceUrl.value = "";
  } else {
    wechatAutoSourceUrl.value = false;
    wechatCustomSourceUrl.value = savedSource;
  }
  if (metaEmitTimer) {
    clearTimeout(metaEmitTimer);
    metaEmitTimer = null;
  }
  hasPendingMetaEmit = false;
}

function currentWechatMeta(): PostWechatMeta {
  const sourceUrl = wechatAutoSourceUrl.value
    ? "auto"
    : wechatCustomSourceUrl.value.trim();
  return {
    ...(wechatAuthor.value.trim() ? { author: wechatAuthor.value.trim() } : {}),
    ...(wechatCoverImage.value.trim()
      ? { coverImage: wechatCoverImage.value.trim() }
      : {}),
    ...(wechatCoverCrop235_1.value.trim()
      ? { coverCrop235_1: wechatCoverCrop235_1.value.trim() }
      : {}),
    ...(wechatCoverCrop1_1.value.trim()
      ? { coverCrop1_1: wechatCoverCrop1_1.value.trim() }
      : {}),
    theme: selectedTheme.value,
    ...(sourceUrl ? { contentSourceUrl: sourceUrl } : {}),
    needOpenComment: wechatNeedOpenComment.value,
    onlyFansCanComment:
      wechatNeedOpenComment.value && wechatOnlyFansCanComment.value,
    footnoteLinks: footnoteLinks.value,
  };
}

function emitMetaNow() {
  if (metaEmitTimer) {
    clearTimeout(metaEmitTimer);
    metaEmitTimer = null;
  }
  hasPendingMetaEmit = false;
  emit("update:wechatMeta", currentWechatMeta());
}

function scheduleMetaEmit() {
  hasPendingMetaEmit = true;
  if (metaEmitTimer) clearTimeout(metaEmitTimer);
  metaEmitTimer = setTimeout(() => {
    metaEmitTimer = null;
    if (hasPendingMetaEmit) {
      hasPendingMetaEmit = false;
      emit("update:wechatMeta", currentWechatMeta());
    }
  }, 250);
}

function flushPendingMetaEmit() {
  if (metaEmitTimer) {
    clearTimeout(metaEmitTimer);
    metaEmitTimer = null;
  }
  if (hasPendingMetaEmit) {
    hasPendingMetaEmit = false;
    emit("update:wechatMeta", currentWechatMeta());
  }
}

async function pickCoverImage() {
  if (pickingCover.value) return;
  pickingCover.value = true;
  try {
    const res = await window.studio.pickWechatCoverImage({
      localFilePath: props.localFilePath ?? null,
    });
    if (res.ok) {
      wechatCoverImage.value = res.coverImage;
      emitMetaNow();
    }
  } finally {
    pickingCover.value = false;
  }
}

function clearCoverImage() {
  wechatCoverImage.value = "";
  wechatCoverCrop235_1.value = "";
  wechatCoverCrop1_1.value = "";
  emitMetaNow();
}

function onCropUpdate(ratio: "2.35_1" | "1_1", spec: string) {
  if (ratio === "2.35_1") {
    wechatCoverCrop235_1.value = spec;
  } else {
    wechatCoverCrop1_1.value = spec;
  }
  emitMetaNow();
}

async function toggleMaterialPicker() {
  if (!selectedWechatSiteUrl.value || typeof window.studio?.listWechatImageMaterials !== "function") {
    return;
  }
  materialPickerOpen.value = !materialPickerOpen.value;
  if (!materialPickerOpen.value) return;
  loadingMaterials.value = true;
  try {
    const res = await window.studio.listWechatImageMaterials({
      siteUrl: selectedWechatSiteUrl.value,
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

function selectMaterialCover(mat: WechatImageMaterial) {
  if (mat.mediaId && mat.url) {
    materialUrlById.value = {
      ...materialUrlById.value,
      [mat.mediaId]: mat.url,
    };
  }
  wechatCoverImage.value = `wechat-media://${mat.mediaId}`;
  materialPickerOpen.value = false;
  emitMetaNow();
}

async function sendQuickPreview() {
  const binding = activeDraftBinding.value;
  const wxname = quickPreviewWxname.value.trim();
  if (!binding || !wxname || !selectedWechatSiteUrl.value) return;
  if (typeof window.studio?.previewWechatDraft !== "function") return;
  sendingPreview.value = true;
  try {
    const res = await window.studio.previewWechatDraft({
      siteUrl: selectedWechatSiteUrl.value,
      mediaId: binding.postId,
      wxname,
      saveDefaultWxname: true,
    });
    if (!res.ok) {
      emit("toast", res.error || "Preview failed", "error");
      return;
    }
    emit("toast", t("wechat.quickPreviewSent", { target: wxname }));
  } finally {
    sendingPreview.value = false;
  }
}

function onNeedOpenCommentChange() {
  if (!wechatNeedOpenComment.value) {
    wechatOnlyFansCanComment.value = false;
  }
  emitMetaNow();
}

async function refreshPreview() {
  if (!props.open) return;
  const seq = ++renderSeq;
  rendering.value = true;
  try {
    const res = await renderStudioPostForWechat({
      title: props.title,
      body: props.body,
      bibliography: props.bibliography,
      citationStyle: props.citationStyle,
      referencesHeading: props.referencesHeading,
      baseUrl: props.baseUrl,
      theme: selectedTheme.value,
      footnoteLinks: footnoteLinks.value,
      includeTitleHeading: false,
      inlineLocalImages: true,
    });
    if (seq !== renderSeq) return;
    renderedHtml.value = res.html;
    renderedPlain.value = res.plainText;
  } catch (err) {
    if (seq !== renderSeq) return;
    emit("toast", err instanceof Error ? err.message : String(err), "error");
  } finally {
    if (seq === renderSeq) {
      rendering.value = false;
    }
  }
}

watch(
  () => [
    props.open,
    props.title,
    props.body,
    props.bibliography,
    props.citationStyle,
    selectedTheme.value,
    footnoteLinks.value,
  ],
  () => {
    if (props.open) {
      void refreshPreview();
    }
  },
  { immediate: true },
);

function selectTheme(themeId: WechatThemeId) {
  selectedTheme.value = themeId;
  emitMetaNow();
}

function onSyncDraftClick() {
  flushPendingMetaEmit();
  if (!selectedWechatSiteUrl.value || props.syncingDraft) return;
  emit("sync-draft", {
    siteUrl: selectedWechatSiteUrl.value,
    wechatMeta: currentWechatMeta(),
  });
}

function onOpenPublishClick() {
  flushPendingMetaEmit();
  emit("open-publish", currentWechatMeta());
}

function onClose() {
  flushPendingMetaEmit();
  emit("close");
}

async function copyRichHtml() {
  if (copying.value || !renderedHtml.value) return;
  copying.value = true;
  try {
    if (typeof window.studio?.writeRichClipboard === "function") {
      await window.studio.writeRichClipboard({
        html: renderedHtml.value,
        text: renderedPlain.value || props.title,
      });
    } else if (
      typeof ClipboardItem !== "undefined" &&
      typeof navigator.clipboard?.write === "function"
    ) {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([renderedHtml.value], { type: "text/html" }),
          "text/plain": new Blob([renderedPlain.value || props.title], {
            type: "text/plain",
          }),
        }),
      ]);
    } else {
      await navigator.clipboard.writeText(renderedPlain.value || props.title);
    }
    copied.value = true;
    if (copiedTimer) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copied.value = false;
    }, 2000);
    emit("toast", t("wechat.copiedToast"));
  } catch (err) {
    emit("toast", err instanceof Error ? err.message : String(err), "error");
  } finally {
    copying.value = false;
  }
}

function onBackdropClick() {
  if (props.embedded) return;
  onClose();
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape" && props.open && !props.embedded) {
    onClose();
  }
}

watch(
  () => props.fixedSiteUrl,
  (nextUrl, prevUrl) => {
    if (!props.embedded || !nextUrl || nextUrl === prevUrl) return;
    flushPendingMetaEmit();
    selectedWechatSiteUrl.value = nextUrl;
    const wxSite = (props.wechatSites ?? []).find((s) => s.url === nextUrl);
    const meta = props.initialWechatMeta ?? null;
    const siteDefaults = wxSite?.wechat ?? null;
    if (!meta?.theme) {
      selectedTheme.value = normalizeWechatThemeId(
        siteDefaults?.defaultTheme ?? "classic",
      );
    }
    if (!meta?.author) {
      wechatAuthor.value = siteDefaults?.defaultAuthor ?? "";
    }
    if (!meta?.coverImage) {
      wechatCoverImage.value = siteDefaults?.defaultCoverImage ?? "";
    }
    if (typeof meta?.needOpenComment !== "boolean") {
      wechatNeedOpenComment.value = Boolean(siteDefaults?.needOpenComment);
    }
    if (typeof meta?.onlyFansCanComment !== "boolean") {
      wechatOnlyFansCanComment.value = Boolean(
        siteDefaults?.onlyFansCanComment,
      );
    }
    quickPreviewWxname.value = siteDefaults?.defaultPreviewWxname ?? "";
    materials.value = [];
    materialUrlById.value = {};
    materialPickerOpen.value = false;
    cropperOpen.value = false;
  },
);

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      initSettingsFromProps();
      if (!props.embedded) {
        window.addEventListener("keydown", onKeyDown);
      }
    } else if (!props.embedded) {
      window.removeEventListener("keydown", onKeyDown);
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  flushPendingMetaEmit();
  if (!props.embedded) {
    window.removeEventListener("keydown", onKeyDown);
  }
  if (copiedTimer) clearTimeout(copiedTimer);
  if (metaEmitTimer) clearTimeout(metaEmitTimer);
});

defineExpose({
  flushMeta: flushPendingMetaEmit,
});
</script>
