<template>
  <div
    v-if="open"
    class="modal-backdrop"
    @click.self="onClose"
  >
    <div
      class="modal-card publish-modal-card"
      :class="{ 'is-split-layout': hasSplitLayout }"
      role="dialog"
      aria-modal="true"
      aria-labelledby="publish-modal-title"
    >
      <div class="modal-header">
        <div style="min-width: 0">
          <h3 id="publish-modal-title" class="modal-title">
            {{ t("publish.title") }}
          </h3>
          <div
            v-if="hasPost && postTitle"
            class="muted truncate publish-modal-subtitle"
          >
            {{ postTitle }}
          </div>
        </div>
        <button
          class="btn btn-quiet btn-sm modal-close"
          type="button"
          :disabled="submitting"
          :aria-label="t('common.close')"
          @click="onClose"
        >
          <X :size="16" aria-hidden="true" />
        </button>
      </div>

      <div class="publish-split-body">
        <div class="publish-site-rail">
          <div class="publish-section-head">
            <label class="field-label" style="margin: 0">
              {{ t("publish.sites") }}
            </label>
            <button
              class="btn btn-quiet btn-xs"
              type="button"
              :disabled="submitting"
              @click="emit('add-site')"
            >
              {{ t("common.addSite") }}
            </button>
          </div>

          <div v-if="postCapableSites.length === 0" class="publish-empty-sites">
            <div class="muted" style="font-size: 12px; line-height: 1.5">
              {{ t("publish.noSites") }}
            </div>
            <button
              class="btn btn-primary btn-sm"
              type="button"
              :disabled="submitting"
              @click="emit('add-site')"
            >
              {{ t("common.addSite") }}
            </button>
          </div>

          <div
            v-else
            class="publish-site-list"
            role="radiogroup"
            :aria-label="t('publish.sites')"
          >
            <div
              v-for="site in postCapableSites"
              :key="site.url"
              class="publish-site-row"
              :class="{
                checked: selectedSiteUrl === site.url,
                disabled: site.authType === 'none',
                'has-error': Boolean(siteError(site.url)),
              }"
              @click="onSiteRowClick(site)"
            >
              <label class="publish-site-check">
                <input
                  type="radio"
                  name="publish-target-site"
                  :value="site.url"
                  :checked="selectedSiteUrl === site.url"
                  :disabled="submitting || site.authType === 'none'"
                  @change="selectSite(site.url)"
                />
                <div class="publish-site-info">
                  <div class="publish-site-name">
                    <span class="publish-site-title">{{ siteDisplayName(site.url, site.alias) }}</span>
                    <span
                      v-if="!hasSplitLayout && !isWechatSiteUrl(site.url) && site.alias"
                      class="muted publish-site-host"
                    >
                      {{ siteHostLabel(site.url) }}
                    </span>
                  </div>
                  <div
                    v-if="siteError(site.url)"
                    class="publish-site-err"
                  >
                    {{ siteError(site.url) }}
                    <template v-if="sitePermissionDenied(site.url)">
                      {{ t("publish.wechatPersonalTip") }}
                    </template>
                  </div>
                </div>
              </label>

              <div class="publish-site-right">
                <template v-if="hasSplitLayout">
                  <span
                    v-if="isWechatSiteUrl(site.url)"
                    class="badge badge-wechat-site"
                  >
                    {{
                      site.wechat?.authMode === "web"
                        ? t("common.wechatQrBadge")
                        : t("common.wechatApiBadge")
                    }}
                  </span>
                  <span
                    v-else-if="site.alias"
                    class="muted publish-site-host"
                  >
                    {{ siteHostLabel(site.url) }}
                  </span>
                </template>
                <template v-if="site.authType === 'none'">
                  <span class="badge badge-modified">{{ t("publish.needsAuth") }}</span>
                  <button
                    class="btn btn-quiet btn-xs"
                    type="button"
                    :disabled="submitting"
                    @click.stop="reAuthSite(site)"
                  >
                    {{ t("common.signIn") }}
                  </button>
                </template>
                <template v-else>
                  <span
                    v-if="isSiteOffline(site.url)"
                    class="badge badge-modified"
                    :title="siteStatusMap.get(site.url)?.remoteError || t('common.unreachable')"
                  >
                    {{ t("common.offline") }}
                  </span>
                  <span
                    v-if="hasPost"
                    class="badge"
                    :class="siteActionBadgeClass(site.url)"
                  >
                    {{ siteActionLabel(site.url) }}
                  </span>
                </template>
              </div>
            </div>
          </div>
        </div>

        <div class="publish-detail-pane">
          <div v-if="!selectedSiteUrl" key="publish-none" class="publish-step-host">
            <div class="modal-body publish-modal-body">
              <div class="muted" style="font-size: 12.5px; line-height: 1.5">
                {{ t("publish.selectSiteHint") }}
              </div>
            </div>
            <div class="modal-footer publish-modal-footer">
              <div class="publish-footer-left" />
              <div class="publish-footer-right">
                <button
                  class="btn btn-sm"
                  type="button"
                  :disabled="submitting"
                  @click="onClose"
                >
                  {{ t("common.cancel") }}
                </button>
                <button
                  class="btn btn-primary btn-sm"
                  type="button"
                  disabled
                >
                  {{ t("publish.selectSiteCta") }}
                </button>
              </div>
            </div>
          </div>

          <form
            v-else-if="isBlogSelected"
            key="publish-blog"
            class="publish-blog-form"
            @submit.prevent="onSubmit"
          >
            <div v-if="hasSplitLayout && selectedSiteEntry" class="publish-detail-header">
              <div class="publish-detail-site-title">
                <strong>{{ siteDisplayName(selectedSiteEntry.url, selectedSiteEntry.alias) }}</strong>
                <span v-if="selectedSiteEntry.alias" class="muted" style="font-size: 12px">
                  {{ siteHostLabel(selectedSiteEntry.url) }}
                </span>
              </div>
              <div class="publish-detail-badges">
                <span
                  v-if="isSiteOffline(selectedSiteEntry.url)"
                  class="badge badge-modified"
                  :title="siteStatusMap.get(selectedSiteEntry.url)?.remoteError || t('common.unreachable')"
                >
                  {{ t("common.offline") }}
                </span>
                <span
                  v-if="hasPost"
                  class="badge"
                  :class="siteActionBadgeClass(selectedSiteEntry.url)"
                >
                  {{ siteActionLabel(selectedSiteEntry.url) }}
                </span>
              </div>
            </div>

            <div class="modal-body publish-modal-body">
              <div class="publish-blog-fields">
        <div class="field-group">
          <label class="field-label">{{ t("publish.visibility") }}</label>
          <div
            class="segmented segmented-full"
            role="group"
            :aria-label="t('publish.visibilityAria')"
          >
            <button
              :class="{ active: targetStatus === 'published' }"
              :aria-pressed="targetStatus === 'published'"
              type="button"
              :disabled="submitting"
              @click="targetStatus = 'published'"
            >
              {{ t("publish.public") }}
            </button>
            <button
              :class="{ active: targetStatus === 'hidden' }"
              :aria-pressed="targetStatus === 'hidden'"
              type="button"
              :disabled="submitting"
              @click="targetStatus = 'hidden'"
            >
              {{ t("publish.unlisted") }}
            </button>
          </div>
          <label v-if="targetStatus === 'published'" class="publish-rss-check">
            <input
              v-model="excludeFromRss"
              type="checkbox"
              :disabled="submitting"
            />
            <span>{{ t("publish.excludeFromRss") }}</span>
          </label>
          <div class="muted" style="font-size: 11.5px; margin-top: 2px">
            {{
              targetStatus === "hidden"
                ? t("publish.hiddenHint")
                : excludeFromRss
                  ? t("publish.publicNoRssHint")
                  : t("publish.publicHint")
            }}
          </div>
        </div>

        <div class="field-group">
          <label class="field-label">{{ t("publish.time") }}</label>
          <div
            class="segmented segmented-full"
            role="group"
            :aria-label="t('publish.timeModeAria')"
          >
            <button
              v-if="hasSelectedLiveBinding"
              :class="{ active: timeMode === 'keep' }"
              :aria-pressed="timeMode === 'keep'"
              type="button"
              :disabled="submitting"
              @click="selectTimeMode('keep')"
            >
              {{ t("publish.keepTime") }}
            </button>
            <button
              :class="{ active: timeMode === 'now' }"
              :aria-pressed="timeMode === 'now'"
              type="button"
              :disabled="submitting"
              @click="selectTimeMode('now')"
            >
              {{ hasSelectedLiveBinding ? t("publish.currentTime") : t("publish.publishNow") }}
            </button>
            <button
              :class="{ active: timeMode === 'custom' }"
              :aria-pressed="timeMode === 'custom'"
              type="button"
              :disabled="submitting"
              @click="selectTimeMode('custom')"
            >
              {{ t("publish.customTime") }}
            </button>
          </div>

          <div v-if="timeMode === 'custom'" class="publish-time-custom">
            <div class="modal-presets">
              <button
                class="pill-btn"
                type="button"
                :disabled="submitting"
                @click="applyPreset('hour')"
              >
                {{ t("publish.in1Hour") }}
              </button>
              <button
                class="pill-btn"
                type="button"
                :disabled="submitting"
                @click="applyPreset('tomorrow-morning')"
              >
                {{ t("publish.tomorrow9") }}
              </button>
              <button
                class="pill-btn"
                type="button"
                :disabled="submitting"
                @click="applyPreset('next-monday')"
              >
                {{ t("publish.nextMonday9") }}
              </button>
            </div>
            <input
              ref="timeInputRef"
              v-model="customTimeInput"
              class="field-input"
              type="datetime-local"
              :disabled="submitting"
              @input="timeError = ''"
            />
            <div v-if="timeError" class="modal-error">
              {{ timeError }}
            </div>
            <div v-else-if="customTimeNote" class="muted" style="font-size: 11.5px">
              {{ customTimeNote }}
            </div>
          </div>
        </div>

              </div>
            </div>

            <div class="modal-footer publish-modal-footer">
              <div class="publish-footer-left">
                <button
                  v-if="hasSelectedUnpublishedDraft"
                  class="btn btn-quiet btn-sm"
                  type="button"
                  :disabled="submitting"
                  @click="emit('discard-draft', [selectedSiteUrl])"
                >
                  {{ t("publish.discardChanges") }}
                </button>
                <button
                  v-if="hasSelectedLiveBinding"
                  class="btn btn-quiet btn-sm"
                  type="button"
                  :disabled="submitting"
                  @click="emit('revert-to-draft', [selectedSiteUrl])"
                >
                  {{ t("posts.revertToDraft") }}
                </button>
              </div>
              <div class="publish-footer-right">
                <button
                  class="btn btn-sm"
                  type="button"
                  :disabled="submitting"
                  @click="onClose"
                >
                  {{ t("common.cancel") }}
                </button>
                <button
                  class="btn btn-primary btn-sm"
                  type="submit"
                  :disabled="submitting"
                >
                  {{ submitLabel }}
                </button>
              </div>
            </div>
          </form>

          <div
            v-else-if="isWechatSelected"
            key="publish-wechat"
            class="publish-step-host"
          >
            <div v-if="hasPost || selectedSiteEntry" class="publish-detail-header">
              <div v-if="hasPost" class="segmented" role="tablist">
                <button
                  :class="{ active: wechatTab === 'single' }"
                  role="tab"
                  :aria-selected="wechatTab === 'single'"
                  type="button"
                  :disabled="submitting"
                  @click="wechatTab = 'single'"
                >
                  {{ t("publish.wechatTabSingle") }}
                </button>
                <button
                  :class="{ active: wechatTab === 'bundle' }"
                  role="tab"
                  :aria-selected="wechatTab === 'bundle'"
                  type="button"
                  :disabled="submitting"
                  @click="wechatTab = 'bundle'"
                >
                  {{ t("publish.wechatTabBundle") }}
                </button>
              </div>
              <div v-if="selectedSiteEntry" class="publish-detail-site-title">
                <strong>{{ siteDisplayName(selectedSiteEntry.url, selectedSiteEntry.alias) }}</strong>
                <span class="badge badge-wechat-site">
                  {{
                    selectedSiteEntry.wechat?.authMode === "web"
                      ? t("common.wechatQrBadge")
                      : t("common.wechatApiBadge")
                  }}
                </span>
              </div>
            </div>
        <form
          v-if="hasPost && wechatTab === 'single'"
          key="wechat-single"
          class="publish-wechat-form"
          @submit.prevent="onSubmit"
        >
          <WechatPreviewModal
            ref="wechatPreviewRef"
            embedded
            :open="open"
            :fixed-site-url="selectedSiteUrl"
            :title="postTitle ?? ''"
            :body="postBody"
            :bibliography="postBibliography"
            :citation-style="postCitationStyle"
            :base-url="postBaseUrl"
            :local-file-path="postLocalFilePath"
            :initial-wechat-meta="initialWechatMeta"
            :wechat-sites="authedWechatSites"
            :site-bindings="siteBindings"
            :has-wechat-sites="authedWechatSites.length > 0"
            :syncing-draft="syncingWechatDraft"
            @update:wechat-meta="emit('update:wechatMeta', $event)"
            @sync-draft="emit('sync-wechat-draft', $event)"
            @toast="(m, k) => emit('toast', m, k)"
          >
            <template #publish-controls>
              <div
                v-if="isSelectedWechatPublished"
                class="publish-wechat-danger-box"
                style="font-size: 11.5px; line-height: 1.45"
              >
                {{ t("publish.wechatRepublishNote") }}
              </div>

              <div v-if="isSelectedOpenApiWechat" class="field-group">
                <label class="field-label">{{ t("publish.wechatMode") }}</label>
                <div
                  class="segmented segmented-full"
                  role="group"
                  :aria-label="t('publish.wechatMode')"
                >
                  <button
                    :class="{ active: wechatPublishMode === 'freepublish' }"
                    :aria-pressed="wechatPublishMode === 'freepublish'"
                    type="button"
                    :disabled="submitting"
                    @click="wechatPublishMode = 'freepublish'"
                  >
                    {{ t("publish.wechatFreepublish") }}
                  </button>
                  <button
                    :class="{ active: wechatPublishMode === 'mass' }"
                    :aria-pressed="wechatPublishMode === 'mass'"
                    type="button"
                    :disabled="submitting"
                    @click="wechatPublishMode = 'mass'"
                  >
                    {{ t("publish.wechatMass") }}
                  </button>
                </div>
                <div
                  v-if="wechatPublishMode === 'freepublish'"
                  class="muted"
                  style="font-size: 11.5px; line-height: 1.5"
                >
                  {{ t("publish.wechatFreepublishDesc") }}
                </div>
                <div
                  v-else
                  class="publish-wechat-danger-box"
                >
                  <div style="font-weight: 500; color: var(--danger)">
                    {{ t("publish.wechatMassDesc") }}
                  </div>
                  <div class="field-group" style="margin-top: 4px">
                    <label class="field-label">{{ t("publish.massAudience") }}</label>
                    <select
                      v-model="wechatSelectedTagValue"
                      class="field-input field-input-sm"
                      :disabled="submitting"
                    >
                      <option value="all">{{ t("publish.massAllFollowers") }}</option>
                      <option
                        v-for="tag in wechatTags"
                        :key="tag.id"
                        :value="String(tag.id)"
                      >
                        {{ t("publish.massTagOption", { name: tag.name, count: tag.count }) }}
                      </option>
                    </select>
                  </div>
                  <label class="publish-wechat-check">
                    <input
                      v-model="wechatSendIgnoreReprint"
                      type="checkbox"
                      :disabled="submitting"
                    />
                    <span>{{ t("publish.ignoreReprint") }}</span>
                  </label>
                  <label class="publish-wechat-check">
                    <input
                      v-model="wechatMassConfirmed"
                      type="checkbox"
                      :disabled="submitting"
                    />
                    <span>
                      {{
                        wechatSelectedTagValue === "all"
                          ? t("publish.confirmMass")
                          : t("publish.confirmMassTarget", { target: selectedWechatTagLabel })
                      }}
                    </span>
                  </label>
                  <button
                    class="field-link-btn"
                    type="button"
                    style="align-self: flex-start"
                    :disabled="submitting"
                    @click="wechatTab = 'bundle'"
                  >
                    {{ t("publish.openWechatBundleTip") }}
                  </button>
                </div>
              </div>
              <div v-else class="muted" style="font-size: 11.5px; line-height: 1.45">
                {{ t("publish.wechatWebOnlyNote") }}
              </div>
            </template>

            <template #primary-action>
              <button
                class="btn btn-primary btn-sm"
                :class="{ 'btn-danger': isSelectedOpenApiWechat && wechatPublishMode === 'mass' }"
                type="submit"
                :disabled="submitting || needsMassConfirm"
              >
                {{ submitLabel }}
              </button>
            </template>
          </WechatPreviewModal>
        </form>

        <WechatBundleModal
          v-else
          key="wechat-bundle"
          embedded
          :open="open"
          :fixed-site-url="selectedSiteUrl"
          :wechat-sites="authedWechatSites"
          :posts="posts"
          :initial-doc-id="hasPost ? postDocId : null"
          @updated="emit('bundle-updated')"
          @toast="(m, k) => emit('toast', m, k)"
        />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { X } from "lucide-vue-next";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";
import {
  isPublishedWechatPostId,
  isWechatSiteUrl,
  siteDisplayName,
  siteHostLabel,
} from "@mxr612/blog-cli/site-utils";
import { t } from "../i18n";
import type {
  PostSiteBinding,
  PostStatus,
  PostWechatMeta,
  PublishMultiSiteResult,
  PublishTimeMode,
  StudioPostItem,
  StudioSiteEntry,
  StudioSiteStatus,
  WechatMassTarget,
  WechatPublishMode,
  WechatUserTag,
} from "../types/studio";
import WechatBundleModal from "./WechatBundleModal.vue";
import WechatPreviewModal from "./WechatPreviewModal.vue";

const props = withDefaults(
  defineProps<{
    open: boolean;
    postTitle?: string;
    postDocId?: string | null;
    postBody?: string;
    postBibliography?: string | null;
    postCitationStyle?: string | null;
    postBaseUrl?: string | null;
    postLocalFilePath?: string | null;
    initialWechatMeta?: PostWechatMeta | null;
    sites: StudioSiteEntry[];
    siteStatuses?: StudioSiteStatus[];
    selectedSiteUrls: string[];
    siteBindings: PostSiteBinding[];
    posts?: StudioPostItem[];
    hasPost?: boolean;
    syncingWechatDraft?: boolean;
    initialWechatTab?: "single" | "bundle";
    focusSiteUrl?: string | null;
    currentStatus: PostStatus;
    currentExcludeFromRss?: boolean;
    currentPublishedAt: string | null;
    hasUnpublishedDraft: boolean;
    submitting: boolean;
    results: PublishMultiSiteResult[] | null;
    recentlyAddedSiteUrl?: string | null;
    recentlyAddedSiteSeq?: number;
  }>(),
  {
    postTitle: "",
    postDocId: null,
    postBody: "",
    postBibliography: "",
    postCitationStyle: "apa",
    postBaseUrl: null,
    postLocalFilePath: null,
    initialWechatMeta: null,
    siteStatuses: () => [],
    posts: () => [],
    hasPost: true,
    syncingWechatDraft: false,
    initialWechatTab: "single",
    focusSiteUrl: null,
    currentExcludeFromRss: false,
    recentlyAddedSiteUrl: null,
    recentlyAddedSiteSeq: 0,
  },
);

const emit = defineEmits<{
  close: [];
  submit: [
    payload: {
      siteUrls: string[];
      status: "published" | "hidden";
      excludeFromRss: boolean;
      timeMode: PublishTimeMode;
      publishedAt: string | null;
      wechatPublishMode?: WechatPublishMode;
      wechatSendIgnoreReprint?: boolean;
      wechatMassTarget?: WechatMassTarget | null;
    },
  ];
  "discard-draft": [siteUrls: string[]];
  "revert-to-draft": [siteUrls: string[]];
  "add-site": [initial?: { url?: string; username?: string }];
  "update:wechatMeta": [meta: PostWechatMeta];
  "sync-wechat-draft": [payload: { siteUrl: string; wechatMeta: PostWechatMeta }];
  "bundle-updated": [];
  toast: [message: string, kind?: "info" | "error"];
}>();

const selectedSiteUrl = ref("");
const targetStatus = ref<"published" | "hidden">("published");
const excludeFromRss = ref(false);
const timeMode = ref<PublishTimeMode>("now");
const customTimeInput = ref("");
const timeError = ref("");
const timeInputRef = ref<HTMLInputElement | null>(null);

const wechatTab = ref<"single" | "bundle">("single");
const wechatPublishMode = ref<"freepublish" | "mass">("freepublish");
const wechatMassConfirmed = ref(false);
const wechatSendIgnoreReprint = ref(false);
const wechatSelectedTagValue = ref("all");
const wechatTags = ref<WechatUserTag[]>([]);
const wechatPreviewRef = ref<{ flushMeta?: () => void } | null>(null);

const selectedWechatTagLabel = computed(() => {
  if (wechatSelectedTagValue.value === "all") return t("publish.massAllFollowers");
  const hit = wechatTags.value.find(
    (tg) => String(tg.id) === wechatSelectedTagValue.value,
  );
  return hit ? hit.name : wechatSelectedTagValue.value;
});

const postCapableSites = computed(() =>
  props.sites.filter(
    (site) =>
      site.features?.posts !== false &&
      (props.hasPost || isWechatSiteUrl(site.url)),
  ),
);

const hasSplitLayout = computed(() =>
  postCapableSites.value.some((site) => isWechatSiteUrl(site.url)),
);

const authedWechatSites = computed(() =>
  postCapableSites.value.filter(
    (site) => isWechatSiteUrl(site.url) && site.authType !== "none",
  ),
);

const siteStatusMap = computed(() => {
  const map = new Map<string, StudioSiteStatus>();
  for (const s of props.siteStatuses ?? []) {
    map.set(s.url, s);
  }
  return map;
});

function isSiteOffline(siteUrl: string): boolean {
  const st = siteStatusMap.value.get(siteUrl);
  return Boolean(st && st.authenticated && !st.remoteOk);
}

const bindingMap = computed(() => {
  const map = new Map<string, PostSiteBinding>();
  for (const b of props.siteBindings) {
    map.set(b.siteUrl, b);
  }
  return map;
});

const resultMap = computed(() => {
  const map = new Map<string, PublishMultiSiteResult>();
  for (const r of props.results ?? []) {
    map.set(r.siteUrl, r);
  }
  return map;
});

const selectedSiteEntry = computed(
  () => postCapableSites.value.find((s) => s.url === selectedSiteUrl.value) ?? null,
);
const isWechatSelected = computed(() =>
  Boolean(selectedSiteUrl.value && isWechatSiteUrl(selectedSiteUrl.value)),
);
const isBlogSelected = computed(() =>
  Boolean(selectedSiteUrl.value && !isWechatSiteUrl(selectedSiteUrl.value)),
);
const isSelectedOpenApiWechat = computed(
  () =>
    isWechatSelected.value &&
    selectedSiteEntry.value?.wechat?.authMode === "openapi",
);

function isWechatBindingPublished(siteUrl: string): boolean {
  if (!isWechatSiteUrl(siteUrl)) return false;
  const b = bindingMap.value.get(siteUrl);
  return Boolean(
    b &&
      (b.status === "published" ||
        b.remoteKind === "published" ||
        isPublishedWechatPostId(b.postId)),
  );
}

const isSelectedWechatPublished = computed(() =>
  Boolean(selectedSiteUrl.value && isWechatBindingPublished(selectedSiteUrl.value)),
);

const needsMassConfirm = computed(
  () =>
    isSelectedOpenApiWechat.value &&
    wechatPublishMode.value === "mass" &&
    !wechatMassConfirmed.value,
);

const selectedBlogBinding = computed(() =>
  isBlogSelected.value ? bindingMap.value.get(selectedSiteUrl.value) ?? null : null,
);

const hasSelectedLiveBinding = computed(() => {
  if (!isBlogSelected.value) return false;
  const b = selectedBlogBinding.value;
  if (b && (b.status === "published" || b.status === "hidden")) return true;
  return (
    props.siteBindings.filter((item) => !isWechatSiteUrl(item.siteUrl)).length ===
      0 &&
    (props.currentStatus === "published" || props.currentStatus === "hidden")
  );
});

const hasSelectedUnpublishedDraft = computed(() => {
  if (!isBlogSelected.value) return false;
  const b = selectedBlogBinding.value;
  if (b) {
    return (
      (b.status === "published" || b.status === "hidden") &&
      (Boolean(b.hasDraft) || b.syncState === "modified")
    );
  }
  return Boolean(props.hasUnpublishedDraft);
});

function formatLocalDatetimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate(),
  )}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function defaultCustomInputValue(): string {
  if (props.currentPublishedAt) {
    const parsed = new Date(props.currentPublishedAt);
    if (!Number.isNaN(parsed.getTime())) {
      return formatLocalDatetimeInput(parsed);
    }
  }
  const d = new Date();
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  return formatLocalDatetimeInput(d);
}

function initWechatFields() {
  wechatTab.value = props.hasPost ? (props.initialWechatTab ?? "single") : "bundle";
  wechatPublishMode.value = "freepublish";
  wechatMassConfirmed.value = false;
  wechatSendIgnoreReprint.value = false;
  wechatSelectedTagValue.value = "all";
  wechatTags.value = [];
}

function syncBlogFieldsForSite(siteUrl: string) {
  const b = bindingMap.value.get(siteUrl);
  if (b && (b.status === "published" || b.status === "hidden")) {
    targetStatus.value = b.status === "hidden" ? "hidden" : "published";
    excludeFromRss.value = Boolean(b.excludeFromRss);
    timeMode.value = "keep";
    if (b.publishedAt) {
      const parsed = new Date(b.publishedAt);
      customTimeInput.value = !Number.isNaN(parsed.getTime())
        ? formatLocalDatetimeInput(parsed)
        : defaultCustomInputValue();
    } else {
      customTimeInput.value = defaultCustomInputValue();
    }
    return;
  }
  targetStatus.value = props.currentStatus === "hidden" ? "hidden" : "published";
  excludeFromRss.value = Boolean(props.currentExcludeFromRss);
  timeMode.value = props.currentPublishedAt ? "custom" : "now";
  customTimeInput.value = defaultCustomInputValue();
}

watch(
  [wechatPublishMode, isSelectedOpenApiWechat, selectedSiteUrl],
  async ([mode, isOpenApi, siteUrl]) => {
    if (mode !== "mass" || !isOpenApi || !siteUrl) return;
    if (typeof window.studio?.listWechatTags !== "function") return;
    try {
      const res = await window.studio.listWechatTags(siteUrl);
      if (res.ok) wechatTags.value = res.tags;
    } catch {
      wechatTags.value = [];
    }
  },
);

function initFromProps() {
  timeError.value = "";
  const authedSet = new Set(
    postCapableSites.value
      .filter((s) => s.authType !== "none")
      .map((s) => s.url),
  );
  const candidates = [
    ...props.selectedSiteUrls,
    ...props.siteBindings.map((b) => b.siteUrl),
  ];

  let nextSite = "";
  if (props.focusSiteUrl && authedSet.has(props.focusSiteUrl)) {
    nextSite = props.focusSiteUrl;
  } else if (!props.hasPost) {
    const preferredOpenApi = authedWechatSites.value.find(
      (s) => s.wechat?.authMode === "openapi",
    );
    nextSite = preferredOpenApi?.url ?? authedWechatSites.value[0]?.url ?? "";
  } else {
    nextSite =
      candidates.find(
        (url) =>
          authedSet.has(url) &&
          !isSiteOffline(url) &&
          !isWechatBindingPublished(url),
      ) ??
      postCapableSites.value.find(
        (s) =>
          s.authType !== "none" &&
          !isSiteOffline(s.url) &&
          !isWechatBindingPublished(s.url),
      )?.url ??
      candidates.find((url) => authedSet.has(url)) ??
      postCapableSites.value.find((s) => s.authType !== "none")?.url ??
      "";
  }

  selectedSiteUrl.value = nextSite;
  initWechatFields();
  if (nextSite && !isWechatSiteUrl(nextSite)) {
    syncBlogFieldsForSite(nextSite);
  } else {
    targetStatus.value = props.currentStatus === "hidden" ? "hidden" : "published";
    excludeFromRss.value = Boolean(props.currentExcludeFromRss);
    timeMode.value = props.currentPublishedAt ? "custom" : "now";
    customTimeInput.value = defaultCustomInputValue();
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      initFromProps();
    }
  },
  { immediate: true },
);

watch(
  () => props.sites,
  () => {
    const authedSet = new Set(
      postCapableSites.value
        .filter((s) => s.authType !== "none")
        .map((s) => s.url),
    );
    if (selectedSiteUrl.value && !authedSet.has(selectedSiteUrl.value)) {
      selectedSiteUrl.value = "";
    }
  },
  { deep: true },
);

watch(
  () => props.recentlyAddedSiteSeq,
  (nextSeq, prevSeq) => {
    if (!props.open || !nextSeq || nextSeq === prevSeq) return;
    const url = props.recentlyAddedSiteUrl;
    if (!url) return;
    const site = postCapableSites.value.find((s) => s.url === url);
    if (site && site.authType !== "none") {
      selectSite(url);
    }
  },
);

watch(hasSelectedLiveBinding, (hasLive) => {
  if (!hasLive && timeMode.value === "keep") {
    timeMode.value = props.currentPublishedAt ? "custom" : "now";
  }
});

watch(wechatPublishMode, () => {
  wechatMassConfirmed.value = false;
});

function onSiteRowClick(site: StudioSiteEntry) {
  if (props.submitting || site.authType === "none") return;
  if (selectedSiteUrl.value !== site.url) {
    selectSite(site.url);
  }
}

function selectSite(url: string) {
  selectedSiteUrl.value = url;
  timeError.value = "";
  if (isWechatSiteUrl(url)) {
    wechatMassConfirmed.value = false;
    wechatSelectedTagValue.value = "all";
    wechatTags.value = [];
    if (!props.hasPost) {
      wechatTab.value = "bundle";
    } else if (wechatTab.value !== "bundle") {
      wechatTab.value = "single";
    }
  } else {
    syncBlogFieldsForSite(url);
  }
}

function reAuthSite(site: StudioSiteEntry) {
  emit("add-site", {
    url: site.url,
    username: site.username ?? undefined,
  });
}

function siteError(siteUrl: string): string {
  const res = resultMap.value.get(siteUrl);
  return res && !res.ok && res.error ? res.error : "";
}

function sitePermissionDenied(siteUrl: string): boolean {
  return Boolean(resultMap.value.get(siteUrl)?.permissionDenied);
}

function siteActionLabel(siteUrl: string): string {
  const b = bindingMap.value.get(siteUrl);
  if (isWechatSiteUrl(siteUrl)) {
    const site = props.sites.find((s) => s.url === siteUrl);
    const alreadyPublished = isWechatBindingPublished(siteUrl);
    if (site?.wechat?.authMode === "openapi") {
      if (alreadyPublished) {
        return wechatPublishMode.value === "mass"
          ? t("publish.wechatMassNew")
          : t("publish.wechatFreepublishNew");
      }
      return wechatPublishMode.value === "mass"
        ? t("publish.wechatMass")
        : t("publish.wechatFreepublish");
    }
    if (alreadyPublished) {
      return t("publish.rowNewDraftCopy");
    }
    return b &&
      b.status === "draft" &&
      !/^(?:pub:|pub-pending:|mass:)/.test(String(b.postId))
      ? t("publish.rowUpdateDraftBox")
      : t("publish.rowPushDraftBox");
  }
  if (b && (b.status === "published" || b.status === "hidden")) {
    if (b.status === "published") {
      return targetStatus.value === "hidden"
        ? t("publish.rowUpdateHidden")
        : t("publish.rowUpdateLive");
    }
    return targetStatus.value === "published"
      ? t("publish.rowSwitchPublic")
      : t("publish.rowUpdateHidden");
  }
  if (b?.status === "draft") {
    return targetStatus.value === "hidden"
      ? t("publish.unlisted")
      : t("publish.rowPublishDraft");
  }
  return targetStatus.value === "hidden"
    ? t("publish.rowCreateHidden")
    : t("publish.rowCreatePublic");
}

function siteActionBadgeClass(siteUrl: string): string {
  const b = bindingMap.value.get(siteUrl);
  if (b?.status === "published") return "badge-published";
  if (b?.status === "hidden") return "badge-hidden";
  return "";
}

function selectTimeMode(mode: PublishTimeMode) {
  timeMode.value = mode;
  timeError.value = "";
  if (mode === "custom") {
    if (!customTimeInput.value) {
      customTimeInput.value = defaultCustomInputValue();
    }
    void nextTick(() => {
      timeInputRef.value?.focus();
    });
  }
}

function applyPreset(kind: "hour" | "tomorrow-morning" | "next-monday") {
  timeError.value = "";
  const d = new Date();
  if (kind === "hour") {
    d.setTime(d.getTime() + 60 * 60 * 1000);
    d.setSeconds(0, 0);
  } else if (kind === "tomorrow-morning") {
    d.setDate(d.getDate() + 1);
    d.setHours(9, 0, 0, 0);
  } else {
    const daysUntilMonday = (8 - d.getDay()) % 7 || 7;
    d.setDate(d.getDate() + daysUntilMonday);
    d.setHours(9, 0, 0, 0);
  }
  customTimeInput.value = formatLocalDatetimeInput(d);
}

const parsedCustomDate = computed(() => {
  if (timeMode.value !== "custom" || !customTimeInput.value.trim()) return null;
  const parsed = new Date(customTimeInput.value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
});

const customTimeNote = computed(() => {
  const parsed = parsedCustomDate.value;
  if (!parsed) return "";
  const formatted = customTimeInput.value.replace("T", " ");
  if (parsed.getTime() > Date.now()) {
    return targetStatus.value === "hidden"
      ? t("publish.scheduleHiddenSummary", { time: formatted })
      : t("publish.scheduleLiveSummary", { time: formatted });
  }
  return t("publish.scheduleCustomSummary", { time: formatted });
});

const submitLabel = computed(() => {
  if (props.submitting) return t("posts.publishingBtn");
  if (!selectedSiteUrl.value) return t("publish.selectSiteCta");

  if (isWechatSelected.value) {
    if (isSelectedOpenApiWechat.value) {
      return wechatPublishMode.value === "mass"
        ? isSelectedWechatPublished.value
          ? t("publish.wechatMassNew")
          : t("publish.ctaMassConfirm")
        : isSelectedWechatPublished.value
          ? t("publish.wechatFreepublishNew")
          : t("publish.ctaFreepublish");
    }
    const wxBinding = bindingMap.value.get(selectedSiteUrl.value);
    if (isSelectedWechatPublished.value) {
      return t("publish.rowNewDraftCopy");
    }
    return wxBinding &&
      wxBinding.status === "draft" &&
      !/^(?:pub:|pub-pending:|mass:)/.test(String(wxBinding.postId))
      ? t("publish.ctaUpdateWechatDraft")
      : t("publish.ctaPushWechatDraft");
  }

  const b = selectedBlogBinding.value;
  if (b && (b.status === "published" || b.status === "hidden")) {
    if (targetStatus.value === "hidden" && b.status !== "hidden") {
      return t("publish.rowUpdateHidden");
    }
    if (targetStatus.value === "published" && b.status === "hidden") {
      return t("publish.rowSwitchPublic");
    }
    return t("publish.ctaSaveAndUpdate");
  }
  if (
    timeMode.value === "custom" &&
    parsedCustomDate.value &&
    parsedCustomDate.value.getTime() > Date.now() &&
    targetStatus.value === "published"
  ) {
    return t("common.scheduled");
  }
  return targetStatus.value === "hidden"
    ? t("publish.unlisted")
    : t("publish.publishNow");
});

function onClose() {
  if (props.submitting) return;
  emit("close");
}

function onSubmit() {
  if (props.submitting || !selectedSiteUrl.value || needsMassConfirm.value) {
    return;
  }
  if (isWechatSelected.value && wechatTab.value === "single") {
    wechatPreviewRef.value?.flushMeta?.();
  }
  let publishedAt: string | null = null;
  if (isBlogSelected.value && timeMode.value === "custom") {
    const parsed = parsedCustomDate.value;
    if (!parsed) {
      timeError.value = t("publish.invalidDateTime");
      return;
    }
    publishedAt = parsed.toISOString();
  }
  emit("submit", {
    siteUrls: [selectedSiteUrl.value],
    status: targetStatus.value,
    excludeFromRss:
      isBlogSelected.value && targetStatus.value === "published"
        ? excludeFromRss.value
        : false,
    timeMode: isBlogSelected.value ? timeMode.value : "now",
    publishedAt,
    ...(isSelectedOpenApiWechat.value
      ? {
          wechatPublishMode: wechatPublishMode.value,
          wechatSendIgnoreReprint:
            wechatPublishMode.value === "mass"
              ? wechatSendIgnoreReprint.value
              : false,
          ...(wechatPublishMode.value === "mass"
            ? {
                wechatMassTarget:
                  wechatSelectedTagValue.value === "all"
                    ? { isToAll: true }
                    : (() => {
                        const hit = wechatTags.value.find(
                          (tg) => String(tg.id) === wechatSelectedTagValue.value,
                        );
                        return {
                          isToAll: false,
                          tagId: Number(wechatSelectedTagValue.value),
                          ...(hit ? { tagName: hit.name } : {}),
                        };
                      })(),
              }
            : {}),
        }
      : {}),
  });
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape" && props.open && !props.submitting) {
    emit("close");
  }
}

onMounted(() => {
  window.addEventListener("keydown", onKeyDown);
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeyDown);
});
</script>
