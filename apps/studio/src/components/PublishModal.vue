<template>
  <div
    v-if="open"
    class="modal-backdrop"
    @click.self="onClose"
  >
    <div
      class="modal-card publish-modal-card"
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
            v-if="postTitle"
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

      <form class="modal-body publish-modal-body" @submit.prevent="onSubmit">
        <!-- 1. 发布站点 -->
        <div class="field-group">
          <div class="publish-section-head">
            <label class="field-label">
              {{ t("publish.sites") }}
              <span v-if="postCapableSites.length > 0" class="muted">
                {{ t("publish.selectedCount", { checked: checkedUrls.length, total: postCapableSites.length }) }}
              </span>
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

          <div v-else class="publish-site-list">
            <div
              v-for="site in postCapableSites"
              :key="site.url"
              class="publish-site-row"
              :class="{
                checked: checkedSet.has(site.url),
                disabled: site.authType === 'none',
                'has-error': Boolean(siteError(site.url)),
              }"
            >
              <label class="publish-site-check">
                <input
                  type="checkbox"
                  :checked="checkedSet.has(site.url)"
                  :disabled="submitting || site.authType === 'none'"
                  @change="toggleSite(site.url)"
                />
                <div class="publish-site-info">
                  <div class="publish-site-name">
                    <span>{{ siteDisplayName(site.url, site.alias) }}</span>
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
                      class="muted"
                      style="font-size: 11px; font-weight: 400"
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
                <template v-if="site.authType === 'none'">
                  <span class="badge badge-modified">{{ t("publish.needsAuth") }}</span>
                  <button
                    class="btn btn-quiet btn-xs"
                    type="button"
                    :disabled="submitting"
                    @click="reAuthSite(site)"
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

        <!-- 2. Visibility (blog sites only) -->
        <div v-if="hasBlogTarget" class="field-group">
          <label class="field-label">
            {{ t("publish.visibility") }}
            <span
              v-if="hasWechatTarget"
              class="muted"
              style="font-weight: 400"
            >{{ t("publish.blogSitesOnly") }}</span>
          </label>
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

        <!-- 3. Publish time (blog sites only) -->
        <div v-if="hasBlogTarget" class="field-group">
          <label class="field-label">
            {{ t("publish.time") }}
            <span
              v-if="hasWechatTarget"
              class="muted"
              style="font-weight: 400"
            >{{ t("publish.blogSitesOnly") }}</span>
          </label>
          <div
            class="segmented segmented-full"
            role="group"
            :aria-label="t('publish.timeModeAria')"
          >
            <button
              v-if="hasCheckedLiveBindings"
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
              {{ hasCheckedLiveBindings ? t("publish.currentTime") : t("publish.publishNow") }}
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
              <span v-if="hasOpenApiWechatTarget">
                {{ t("publish.wechatNoSchedule") }}
              </span>
            </div>
          </div>
        </div>

        <!-- 4. WeChat Official Account publishing -->
        <div v-if="hasWechatTarget" class="publish-wechat-section">
          <div class="publish-section-head">
            <span class="field-label" style="color: var(--text)">
              {{ t("publish.wechatSection") }}
            </span>
            <button
              class="btn btn-quiet btn-xs"
              type="button"
              :disabled="submitting"
              @click="emit('open-wechat-preview')"
            >
              {{ t("publish.styleAndMeta") }}
            </button>
          </div>

          <div v-if="hasOpenApiWechatTarget" class="field-group">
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
                @click="emit('open-wechat-bundle')"
              >
                {{ t("publish.openWechatBundleTip") }}
              </button>
            </div>
            <div
              v-if="checkedWebWechatUrls.length > 0"
              class="muted"
              style="font-size: 11px; line-height: 1.45"
            >
              {{ t("publish.wechatMixedWebNote") }}
            </div>
          </div>
          <div v-else class="muted" style="font-size: 11.5px; line-height: 1.45">
            {{ t("publish.wechatWebOnlyNote") }}
          </div>

          <div
            v-if="hasCheckedPublishedWechat"
            class="publish-wechat-danger-box"
            style="font-size: 11.5px; line-height: 1.45"
          >
            {{ t("publish.wechatRepublishNote") }}
          </div>

          <div class="publish-wechat-summary">
            <span
              v-for="item in wechatSettingsSummary"
              :key="item"
              class="publish-wechat-summary-item"
            >
              {{ item }}
            </span>
          </div>

          <div class="muted" style="font-size: 11.5px; line-height: 1.45">
            <template
              v-if="hasOpenApiWechatTarget && wechatPublishMode === 'freepublish'"
            >
              {{ t("publish.wechatTipFreepublish") }}
            </template>
            <template
              v-else-if="hasOpenApiWechatTarget && wechatPublishMode === 'mass'"
            >
              {{ t("publish.wechatTipMass") }}
            </template>
            <template v-else>
              {{ t("publish.wechatTipDraft") }}
            </template>
            <button
              class="field-link-btn field-link-inline"
              type="button"
              :title="t('publish.openMpBackendTitle')"
              @click="openExternalHttpUrl(WECHAT_MP_CONSOLE_URL)"
            >
              <span>{{ t("common.wechatConsole") }}</span>
              <ArrowUpRight :size="11" aria-hidden="true" />
            </button>
            <template
              v-if="hasOpenApiWechatTarget && wechatPublishMode === 'freepublish'"
            >
              {{ t("publish.wechatTipFreepublishEnd") }}
            </template>
            <template
              v-else-if="hasOpenApiWechatTarget && wechatPublishMode === 'mass'"
            >
              {{ t("publish.wechatTipMassEnd") }}
            </template>
            <template v-else>
              {{ t("publish.wechatTipDraftEnd") }}
            </template>
          </div>
        </div>

        <div class="modal-footer publish-modal-footer">
          <div class="publish-footer-left">
            <button
              v-if="hasCheckedUnpublishedDraft"
              class="btn btn-quiet btn-sm"
              type="button"
              :disabled="submitting"
              @click="emit('discard-draft', checkedLiveSiteUrls)"
            >
              {{ t("publish.discardChanges") }}
            </button>
            <button
              v-if="hasCheckedLiveBindings"
              class="btn btn-quiet btn-sm"
              type="button"
              :disabled="submitting"
              @click="emit('revert-to-draft', checkedLiveSiteUrls)"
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
              :class="{ 'btn-danger': hasOpenApiWechatTarget && wechatPublishMode === 'mass' }"
              type="submit"
              :disabled="submitting || checkedUrls.length === 0 || needsMassConfirm"
            >
              {{ submitLabel }}
            </button>
          </div>
        </div>
      </form>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ArrowUpRight, X } from "lucide-vue-next";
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
  normalizeWechatThemeId,
  siteDisplayName,
  siteHostLabel,
} from "@mxr612/blog-cli/site-utils";
import { t, wechatThemeLabel } from "../i18n";
import type {
  PostSiteBinding,
  PostStatus,
  PostWechatMeta,
  PublishMultiSiteResult,
  PublishTimeMode,
  StudioSiteEntry,
  StudioSiteStatus,
  WechatMassTarget,
  WechatPublishMode,
  WechatUserTag,
} from "../types/studio";
import {
  openExternalHttpUrl,
  WECHAT_MP_CONSOLE_URL,
} from "../utils/external-links";

const props = defineProps<{
  open: boolean;
  postTitle?: string;
  initialWechatMeta?: PostWechatMeta | null;
  sites: StudioSiteEntry[];
  siteStatuses?: StudioSiteStatus[];
  selectedSiteUrls: string[];
  siteBindings: PostSiteBinding[];
  focusSiteUrl?: string | null;
  currentStatus: PostStatus;
  currentExcludeFromRss?: boolean;
  currentPublishedAt: string | null;
  hasUnpublishedDraft: boolean;
  submitting: boolean;
  results: PublishMultiSiteResult[] | null;
  recentlyAddedSiteUrl?: string | null;
  recentlyAddedSiteSeq?: number;
}>();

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
  "open-wechat-preview": [];
  "open-wechat-bundle": [];
}>();

const checkedUrls = ref<string[]>([]);
const targetStatus = ref<"published" | "hidden">("published");
const excludeFromRss = ref(false);
const timeMode = ref<PublishTimeMode>("now");
const customTimeInput = ref("");
const timeError = ref("");
const timeInputRef = ref<HTMLInputElement | null>(null);

const wechatPublishMode = ref<"freepublish" | "mass">("freepublish");
const wechatMassConfirmed = ref(false);
const wechatSendIgnoreReprint = ref(false);
const wechatSelectedTagValue = ref("all");
const wechatTags = ref<WechatUserTag[]>([]);

const selectedWechatTagLabel = computed(() => {
  if (wechatSelectedTagValue.value === "all") return t("publish.massAllFollowers");
  const hit = wechatTags.value.find(
    (tg) => String(tg.id) === wechatSelectedTagValue.value,
  );
  return hit ? hit.name : wechatSelectedTagValue.value;
});

const postCapableSites = computed(() =>
  props.sites.filter((site) => site.features?.posts !== false),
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

const checkedSet = computed(() => new Set(checkedUrls.value));

const checkedBlogUrls = computed(() =>
  checkedUrls.value.filter((url) => !isWechatSiteUrl(url)),
);
const checkedWechatUrls = computed(() =>
  checkedUrls.value.filter((url) => isWechatSiteUrl(url)),
);
const checkedOpenApiWechatUrls = computed(() =>
  checkedWechatUrls.value.filter((url) => {
    const site = props.sites.find((s) => s.url === url);
    return site?.wechat?.authMode === "openapi";
  }),
);
const checkedWebWechatUrls = computed(() =>
  checkedWechatUrls.value.filter((url) => {
    const site = props.sites.find((s) => s.url === url);
    return site?.wechat?.authMode !== "openapi";
  }),
);
const hasBlogTarget = computed(() => checkedBlogUrls.value.length > 0);
const hasWechatTarget = computed(() => checkedWechatUrls.value.length > 0);
const hasOpenApiWechatTarget = computed(
  () => checkedOpenApiWechatUrls.value.length > 0,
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
const hasCheckedPublishedWechat = computed(() =>
  checkedWechatUrls.value.some((u) => isWechatBindingPublished(u)),
);
const needsMassConfirm = computed(
  () =>
    hasOpenApiWechatTarget.value &&
    wechatPublishMode.value === "mass" &&
    !wechatMassConfirmed.value,
);

const firstCheckedWechatSite = computed(() => {
  const firstUrl = checkedWechatUrls.value[0];
  return firstUrl
    ? props.sites.find((s) => s.url === firstUrl)
    : props.sites.find((s) => isWechatSiteUrl(s.url));
});

const wechatSettingsSummary = computed(() => {
  const meta = props.initialWechatMeta ?? null;
  const siteDefaults = firstCheckedWechatSite.value?.wechat ?? null;
  const themeId = normalizeWechatThemeId(
    meta?.theme ?? siteDefaults?.defaultTheme ?? "classic",
  );
  const themeLabel = wechatThemeLabel(themeId);
  const author =
    meta?.author?.trim() || siteDefaults?.defaultAuthor?.trim() || "";
  const cover = meta?.coverImage?.trim() || siteDefaults?.defaultCoverImage?.trim() || "";
  const hasCustomCover = Boolean(cover && cover !== "auto");
  const sourceRaw = String(meta?.contentSourceUrl ?? "").trim();
  const sourceLabel =
    !sourceRaw || sourceRaw === "auto"
      ? t("publish.sourceAuto")
      : t("publish.sourceCustom");
  const footnoteEnabled =
    typeof meta?.footnoteLinks === "boolean" ? meta.footnoteLinks : true;
  const openComment =
    typeof meta?.needOpenComment === "boolean"
      ? meta.needOpenComment
      : Boolean(siteDefaults?.needOpenComment);
  const fansOnly =
    typeof meta?.onlyFansCanComment === "boolean"
      ? meta.onlyFansCanComment
      : Boolean(siteDefaults?.onlyFansCanComment);
  const commentLabel = !openComment
    ? t("publish.commentOff")
    : fansOnly
      ? t("publish.commentFans")
      : t("publish.commentOn");

  return [
    t("publish.metaTheme", { theme: themeLabel }),
    author ? t("publish.metaAuthor", { author }) : t("publish.metaAuthorDefault"),
    hasCustomCover ? t("publish.metaCoverCustom") : t("publish.metaCoverAuto"),
    sourceLabel,
    footnoteEnabled ? t("publish.metaFootnotesOn") : t("publish.metaFootnotesOff"),
    commentLabel,
  ];
});

const checkedLiveBindings = computed(() =>
  checkedBlogUrls.value
    .map((url) => bindingMap.value.get(url))
    .filter(
      (b): b is PostSiteBinding =>
        Boolean(b && (b.status === "published" || b.status === "hidden")),
    ),
);

const checkedLiveSiteUrls = computed(() =>
  checkedLiveBindings.value.map((b) => b.siteUrl),
);

const hasCheckedLiveBindings = computed(
  () =>
    hasBlogTarget.value &&
    (checkedLiveBindings.value.length > 0 ||
      (props.siteBindings.filter((b) => !isWechatSiteUrl(b.siteUrl)).length ===
        0 &&
        (props.currentStatus === "published" ||
          props.currentStatus === "hidden"))),
);

const hasCheckedUnpublishedDraft = computed(() => {
  if (!hasBlogTarget.value) return false;
  if (props.siteBindings.filter((b) => !isWechatSiteUrl(b.siteUrl)).length > 0) {
    return checkedLiveBindings.value.some(
      (b) => Boolean(b.hasDraft) || b.syncState === "modified",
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
  wechatPublishMode.value = "freepublish";
  wechatMassConfirmed.value = false;
  wechatSendIgnoreReprint.value = false;
  wechatSelectedTagValue.value = "all";
  wechatTags.value = [];
}

watch(
  [wechatPublishMode, checkedOpenApiWechatUrls],
  async ([mode, urls]) => {
    if (mode !== "mass" || urls.length === 0) return;
    if (typeof window.studio?.listWechatTags !== "function") return;
    const targetUrl = urls[0];
    if (!targetUrl) return;
    try {
      const res = await window.studio.listWechatTags(targetUrl);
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
  if (props.focusSiteUrl && authedSet.has(props.focusSiteUrl)) {
    checkedUrls.value = [props.focusSiteUrl];
    const focusedBinding = bindingMap.value.get(props.focusSiteUrl);
    targetStatus.value =
      focusedBinding?.status === "hidden" ? "hidden" : "published";
    excludeFromRss.value = Boolean(focusedBinding?.excludeFromRss);
    if (
      !isWechatSiteUrl(props.focusSiteUrl) &&
      focusedBinding &&
      (focusedBinding.status === "published" ||
        focusedBinding.status === "hidden")
    ) {
      timeMode.value = "keep";
    } else if (focusedBinding?.publishedAt) {
      timeMode.value = "custom";
    } else {
      timeMode.value = "now";
    }
    if (focusedBinding?.publishedAt) {
      const parsed = new Date(focusedBinding.publishedAt);
      customTimeInput.value = !Number.isNaN(parsed.getTime())
        ? formatLocalDatetimeInput(parsed)
        : defaultCustomInputValue();
    } else {
      customTimeInput.value = defaultCustomInputValue();
    }
    initWechatFields();
    return;
  }

  const initialSelected: string[] = [];
  for (const url of [...props.selectedSiteUrls, ...props.siteBindings.map((b) => b.siteUrl)]) {
    if (
      authedSet.has(url) &&
      !initialSelected.includes(url) &&
      !isWechatBindingPublished(url)
    ) {
      initialSelected.push(url);
    }
  }
  if (initialSelected.length === 0) {
    const onlineAuthed = postCapableSites.value.filter(
      (s) =>
        s.authType !== "none" &&
        !isSiteOffline(s.url) &&
        !isWechatBindingPublished(s.url),
    );
    if (onlineAuthed.length === 1 && onlineAuthed[0]) {
      initialSelected.push(onlineAuthed[0].url);
    } else if (onlineAuthed.length === 0 && authedSet.size === 1) {
      const only = [...authedSet][0];
      if (only && !isWechatBindingPublished(only)) initialSelected.push(only);
    }
  }
  checkedUrls.value = initialSelected;
  targetStatus.value = props.currentStatus === "hidden" ? "hidden" : "published";
  const firstLiveBlogBinding = initialSelected
    .filter((url) => !isWechatSiteUrl(url))
    .map((url) => bindingMap.value.get(url))
    .find((b) => b && (b.status === "published" || b.status === "hidden"));
  excludeFromRss.value = firstLiveBlogBinding
    ? Boolean(firstLiveBlogBinding.excludeFromRss)
    : Boolean(props.currentExcludeFromRss);

  const checkedHasLive = initialSelected.some((url) => {
    if (isWechatSiteUrl(url)) return false;
    const b = bindingMap.value.get(url);
    return b && (b.status === "published" || b.status === "hidden");
  });
  if (checkedHasLive) {
    timeMode.value = "keep";
  } else if (props.currentPublishedAt) {
    timeMode.value = "custom";
  } else {
    timeMode.value = "now";
  }
  customTimeInput.value = defaultCustomInputValue();
  initWechatFields();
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
    checkedUrls.value = checkedUrls.value.filter((url) => authedSet.has(url));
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
    if (site && site.authType !== "none" && !checkedUrls.value.includes(url)) {
      checkedUrls.value = [...checkedUrls.value, url];
    }
  },
);

watch(hasCheckedLiveBindings, (hasLive) => {
  if (!hasLive && timeMode.value === "keep") {
    timeMode.value = props.currentPublishedAt ? "custom" : "now";
  }
});

watch(wechatPublishMode, () => {
  wechatMassConfirmed.value = false;
});

function toggleSite(url: string) {
  if (checkedSet.value.has(url)) {
    checkedUrls.value = checkedUrls.value.filter((u) => u !== url);
  } else {
    checkedUrls.value = [...checkedUrls.value, url];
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
  if (checkedUrls.value.length === 0) return t("publish.selectSiteCta");

  if (!hasBlogTarget.value && hasWechatTarget.value) {
    if (hasOpenApiWechatTarget.value) {
      return wechatPublishMode.value === "mass"
        ? t("publish.ctaMassConfirm")
        : t("publish.ctaFreepublish");
    }
    if (checkedWechatUrls.value.length > 1) {
      return t("publish.ctaSyncWechatMany", { count: checkedWechatUrls.value.length });
    }
    const onlyWx = checkedWechatUrls.value[0];
    const wxBinding = onlyWx ? bindingMap.value.get(onlyWx) : undefined;
    return wxBinding &&
      wxBinding.status === "draft" &&
      !/^(?:pub:|pub-pending:|mass:)/.test(String(wxBinding.postId))
      ? t("publish.ctaUpdateWechatDraft")
      : t("publish.ctaPushWechatDraft");
  }

  if (hasBlogTarget.value && hasWechatTarget.value) {
    if (hasOpenApiWechatTarget.value && wechatPublishMode.value === "mass") {
      return t("publish.ctaPubAndMassMany", { count: checkedUrls.value.length });
    }
    return t("publish.ctaPublishMany", { count: checkedUrls.value.length });
  }

  let liveCount = 0;
  for (const url of checkedBlogUrls.value) {
    const b = bindingMap.value.get(url);
    if (b && (b.status === "published" || b.status === "hidden")) {
      liveCount += 1;
    }
  }
  const newCount = checkedBlogUrls.value.length - liveCount;

  if (newCount > 0 && liveCount > 0) {
    return t("publish.ctaPubNewAndUpdate", { newCount, liveCount });
  }
  if (newCount > 1) {
    return t("publish.ctaPublishMany", { count: newCount });
  }
  if (liveCount > 1) {
    return t("publish.ctaUpdateMany", { count: liveCount });
  }
  if (liveCount === 1 && checkedBlogUrls.value.length === 1) {
    const onlyUrl = checkedBlogUrls.value[0];
    const only = onlyUrl ? bindingMap.value.get(onlyUrl) : undefined;
    if (targetStatus.value === "hidden" && only?.status !== "hidden") {
      return t("publish.rowUpdateHidden");
    }
    if (targetStatus.value === "published" && only?.status === "hidden") {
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
  if (props.submitting || checkedUrls.value.length === 0 || needsMassConfirm.value) {
    return;
  }
  let publishedAt: string | null = null;
  if (hasBlogTarget.value && timeMode.value === "custom") {
    const parsed = parsedCustomDate.value;
    if (!parsed) {
      timeError.value = t("publish.invalidDateTime");
      return;
    }
    publishedAt = parsed.toISOString();
  }
  emit("submit", {
    siteUrls: [...checkedUrls.value],
    status: targetStatus.value,
    excludeFromRss:
      hasBlogTarget.value && targetStatus.value === "published"
        ? excludeFromRss.value
        : false,
    timeMode: hasBlogTarget.value ? timeMode.value : "now",
    publishedAt,
    ...(hasOpenApiWechatTarget.value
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
