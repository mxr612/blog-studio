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
            发布设置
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
          aria-label="关闭"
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
              发布站点
              <span v-if="postCapableSites.length > 0" class="muted">
                （已选 {{ checkedUrls.length }} / {{ postCapableSites.length }}）
              </span>
            </label>
            <button
              class="btn btn-quiet btn-xs"
              type="button"
              :disabled="submitting"
              @click="emit('add-site')"
            >
              + 添加站点
            </button>
          </div>

          <div v-if="postCapableSites.length === 0" class="publish-empty-sites">
            <div class="muted" style="font-size: 12px; line-height: 1.5">
              当前还没有已连接的博客站点。添加站点后即可一键发布或同步到多个站点。
            </div>
            <button
              class="btn btn-primary btn-sm"
              type="button"
              :disabled="submitting"
              @click="emit('add-site')"
            >
              + 添加站点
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
                      v-if="site.alias"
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
                  </div>
                </div>
              </label>

              <div class="publish-site-right">
                <template v-if="site.authType === 'none'">
                  <span class="badge badge-modified">需登录</span>
                  <button
                    class="btn btn-quiet btn-xs"
                    type="button"
                    :disabled="submitting"
                    @click="reAuthSite(site)"
                  >
                    去登录
                  </button>
                </template>
                <template v-else>
                  <span
                    v-if="isSiteOffline(site.url)"
                    class="badge badge-modified"
                    :title="siteStatusMap.get(site.url)?.remoteError || '无法连接到站点'"
                  >
                    离线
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

        <!-- 2. 可见性 -->
        <div class="field-group">
          <label class="field-label">可见性</label>
          <div
            class="segmented segmented-full"
            role="group"
            aria-label="文章可见性"
          >
            <button
              :class="{ active: targetStatus === 'published' }"
              :aria-pressed="targetStatus === 'published'"
              type="button"
              :disabled="submitting"
              @click="targetStatus = 'published'"
            >
              公开发布
            </button>
            <button
              :class="{ active: targetStatus === 'hidden' }"
              :aria-pressed="targetStatus === 'hidden'"
              type="button"
              :disabled="submitting"
              @click="targetStatus = 'hidden'"
            >
              隐藏发布
            </button>
          </div>
          <div class="muted" style="font-size: 11.5px; margin-top: 2px">
            {{
              targetStatus === "hidden"
                ? "隐藏文章不会出现在首页与列表，仅可通过直链访问。"
                : "公开文章将显示在所选站点的文章列表中。"
            }}
          </div>
        </div>

        <!-- 3. 发布时间 -->
        <div class="field-group">
          <label class="field-label">发布时间</label>
          <div
            class="segmented segmented-full"
            role="group"
            aria-label="发布时间模式"
          >
            <button
              v-if="hasCheckedLiveBindings"
              :class="{ active: timeMode === 'keep' }"
              :aria-pressed="timeMode === 'keep'"
              type="button"
              :disabled="submitting"
              @click="selectTimeMode('keep')"
            >
              保留原时间
            </button>
            <button
              :class="{ active: timeMode === 'now' }"
              :aria-pressed="timeMode === 'now'"
              type="button"
              :disabled="submitting"
              @click="selectTimeMode('now')"
            >
              {{ hasCheckedLiveBindings ? "当前时间" : "立即发布" }}
            </button>
            <button
              :class="{ active: timeMode === 'custom' }"
              :aria-pressed="timeMode === 'custom'"
              type="button"
              :disabled="submitting"
              @click="selectTimeMode('custom')"
            >
              指定 / 定时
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
                1 小时后
              </button>
              <button
                class="pill-btn"
                type="button"
                :disabled="submitting"
                @click="applyPreset('tomorrow-morning')"
              >
                明天 09:00
              </button>
              <button
                class="pill-btn"
                type="button"
                :disabled="submitting"
                @click="applyPreset('next-monday')"
              >
                下周一 09:00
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

        <div class="modal-footer publish-modal-footer">
          <div class="publish-footer-left">
            <button
              v-if="hasCheckedUnpublishedDraft"
              class="btn btn-quiet btn-sm"
              type="button"
              :disabled="submitting"
              @click="emit('discard-draft', checkedLiveSiteUrls)"
            >
              放弃未发布修改
            </button>
            <button
              v-if="hasCheckedLiveBindings"
              class="btn btn-quiet btn-sm"
              type="button"
              :disabled="submitting"
              @click="emit('revert-to-draft', checkedLiveSiteUrls)"
            >
              转为草稿
            </button>
          </div>
          <div class="publish-footer-right">
            <button
              class="btn btn-sm"
              type="button"
              :disabled="submitting"
              @click="onClose"
            >
              取消
            </button>
            <button
              class="btn btn-primary btn-sm"
              type="submit"
              :disabled="submitting || checkedUrls.length === 0"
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
import { X } from "lucide-vue-next";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";
import { siteDisplayName, siteHostLabel } from "@mxr612/blog-cli/site-utils";
import type {
  PostSiteBinding,
  PostStatus,
  PublishMultiSiteResult,
  PublishTimeMode,
  StudioSiteEntry,
  StudioSiteStatus,
} from "../types/studio";

const props = defineProps<{
  open: boolean;
  postTitle?: string;
  sites: StudioSiteEntry[];
  siteStatuses?: StudioSiteStatus[];
  selectedSiteUrls: string[];
  siteBindings: PostSiteBinding[];
  focusSiteUrl?: string | null;
  currentStatus: PostStatus;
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
      timeMode: PublishTimeMode;
      publishedAt: string | null;
    },
  ];
  "discard-draft": [siteUrls: string[]];
  "revert-to-draft": [siteUrls: string[]];
  "add-site": [initial?: { url?: string; alias?: string; username?: string }];
}>();

const checkedUrls = ref<string[]>([]);
const targetStatus = ref<"published" | "hidden">("published");
const timeMode = ref<PublishTimeMode>("now");
const customTimeInput = ref("");
const timeError = ref("");
const timeInputRef = ref<HTMLInputElement | null>(null);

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

const checkedLiveBindings = computed(() =>
  checkedUrls.value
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
    checkedLiveBindings.value.length > 0 ||
    (props.siteBindings.length === 0 &&
      (props.currentStatus === "published" || props.currentStatus === "hidden")),
);

const hasCheckedUnpublishedDraft = computed(() => {
  if (props.siteBindings.length > 0) {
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
    if (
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
    return;
  }

  const initialSelected: string[] = [];
  for (const url of [...props.selectedSiteUrls, ...props.siteBindings.map((b) => b.siteUrl)]) {
    if (authedSet.has(url) && !initialSelected.includes(url)) {
      initialSelected.push(url);
    }
  }
  if (initialSelected.length === 0) {
    const onlineAuthed = postCapableSites.value.filter(
      (s) => s.authType !== "none" && !isSiteOffline(s.url),
    );
    if (onlineAuthed.length === 1 && onlineAuthed[0]) {
      initialSelected.push(onlineAuthed[0].url);
    } else if (onlineAuthed.length === 0 && authedSet.size === 1) {
      const only = [...authedSet][0];
      if (only) initialSelected.push(only);
    }
  }
  checkedUrls.value = initialSelected;
  targetStatus.value = props.currentStatus === "hidden" ? "hidden" : "published";

  const checkedHasLive = initialSelected.some((url) => {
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
    alias: site.alias ?? undefined,
    username: site.username ?? undefined,
  });
}

function siteError(siteUrl: string): string {
  const res = resultMap.value.get(siteUrl);
  return res && !res.ok && res.error ? res.error : "";
}

function siteActionLabel(siteUrl: string): string {
  const b = bindingMap.value.get(siteUrl);
  if (b && (b.status === "published" || b.status === "hidden")) {
    if (b.status === "published") {
      return targetStatus.value === "hidden" ? "更新为隐藏" : "更新已发布";
    }
    return targetStatus.value === "published" ? "转为公开发布" : "更新隐藏";
  }
  if (b?.status === "draft") {
    return targetStatus.value === "hidden" ? "隐藏发布" : "发布草稿";
  }
  return targetStatus.value === "hidden" ? "新建隐藏" : "新建发布";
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
      ? `将使用时间 ${formatted} 隐藏发布`
      : `将于 ${formatted} 自动公开（定时发布）`;
  }
  return `将使用指定时间 ${formatted} 发布`;
});

const submitLabel = computed(() => {
  if (props.submitting) return "发布中...";
  if (checkedUrls.value.length === 0) return "请选择站点";

  let liveCount = 0;
  for (const url of checkedUrls.value) {
    const b = bindingMap.value.get(url);
    if (b && (b.status === "published" || b.status === "hidden")) {
      liveCount += 1;
    }
  }
  const newCount = checkedUrls.value.length - liveCount;

  if (newCount > 0 && liveCount > 0) {
    return `发布 ${newCount} 个并更新 ${liveCount} 个站点`;
  }
  if (newCount > 1) {
    return `发布到 ${newCount} 个站点`;
  }
  if (liveCount > 1) {
    return `更新 ${liveCount} 个站点`;
  }
  if (liveCount === 1 && checkedUrls.value.length === 1) {
    const onlyUrl = checkedUrls.value[0];
    const only = onlyUrl ? bindingMap.value.get(onlyUrl) : undefined;
    if (targetStatus.value === "hidden" && only?.status !== "hidden") {
      return "更新为隐藏";
    }
    if (targetStatus.value === "published" && only?.status === "hidden") {
      return "转为公开发布";
    }
    return "保存并更新";
  }
  if (
    timeMode.value === "custom" &&
    parsedCustomDate.value &&
    parsedCustomDate.value.getTime() > Date.now() &&
    targetStatus.value === "published"
  ) {
    return "定时发布";
  }
  return targetStatus.value === "hidden" ? "隐藏发布" : "立即发布";
});

function onClose() {
  if (props.submitting) return;
  emit("close");
}

function onSubmit() {
  if (props.submitting || checkedUrls.value.length === 0) return;
  let publishedAt: string | null = null;
  if (timeMode.value === "custom") {
    const parsed = parsedCustomDate.value;
    if (!parsed) {
      timeError.value = "请选择有效的日期和时间";
      return;
    }
    publishedAt = parsed.toISOString();
  }
  emit("submit", {
    siteUrls: [...checkedUrls.value],
    status: targetStatus.value,
    timeMode: timeMode.value,
    publishedAt,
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
