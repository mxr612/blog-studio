<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="modal-backdrop"
      @click.self="onClose"
    >
      <div
        class="modal-card wechat-preview-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wechat-preview-title"
      >
        <div class="modal-header">
          <div style="min-width: 0">
            <h3 id="wechat-preview-title" class="modal-title">
              微信公众号排版与设置
            </h3>
            <div v-if="title" class="muted truncate" style="font-size: 12px; margin-top: 2px">
              {{ title }}
            </div>
          </div>
          <button
            class="btn btn-quiet btn-sm modal-close"
            type="button"
            aria-label="关闭"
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
                    {{ title.trim() || "无标题文章" }}
                  </h1>
                  <div v-if="rendering" class="wechat-render-loading">
                    正在渲染公式与图表...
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
            <div
              v-if="hasWechatSites"
              class="wechat-preview-settings-head"
            >
              <div
                v-if="(wechatSites?.length ?? 0) > 1"
                class="field-group"
                style="flex: 1; min-width: 0"
              >
                <label class="field-label">目标公众号</label>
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
                    {{ siteDisplayName(site.url, site.alias) }}（{{
                      site.wechat?.authMode === "web" ? "扫码" : "API"
                    }}）
                  </option>
                </select>
              </div>
              <div
                v-if="activeDraftBinding"
                class="wechat-preview-status-pill"
              >
                {{
                  activeWechatSite?.wechat?.autoSyncDraft !== false
                    ? "已关联草稿箱 · 修改自动同步"
                    : "已关联草稿箱"
                }}
              </div>
            </div>

            <div class="field-group">
              <label class="field-label">排版主题</label>
              <div class="wechat-theme-chips" role="group" aria-label="排版主题">
                <button
                  v-for="t in WECHAT_THEMES"
                  :key="t.id"
                  class="wechat-theme-chip"
                  :class="{ active: selectedTheme === t.id }"
                  type="button"
                  @click="selectTheme(t.id)"
                >
                  <span
                    class="wechat-theme-swatch"
                    :style="{ backgroundColor: t.accentColor }"
                    aria-hidden="true"
                  />
                  <span>{{ t.label }}</span>
                </button>
              </div>
            </div>

            <div class="field-group">
              <label class="field-label">文章封面</label>
              <div class="publish-wechat-cover-row">
                <div class="publish-wechat-cover-thumb">
                  <img
                    v-if="coverPreviewUrl"
                    :src="coverPreviewUrl"
                    alt="公众号封面预览"
                  />
                  <span v-else class="muted" style="font-size: 11px">
                    自动封面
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
                          ? "导入中..."
                          : wechatCoverImage
                            ? "更换封面图"
                            : "选择封面图"
                      }}
                    </button>
                    <button
                      v-if="wechatCoverImage"
                      class="btn btn-quiet btn-xs"
                      type="button"
                      @click="clearCoverImage"
                    >
                      自动选取
                    </button>
                  </div>
                  <div class="muted" style="font-size: 11px; line-height: 1.45">
                    未设置时自动提取正文首图或生成纯色封面（自动兼容 WebP 转 PNG）。
                  </div>
                </div>
              </div>
            </div>

            <div class="field-group">
              <label class="field-label">作者</label>
              <input
                v-model="wechatAuthor"
                class="field-input field-input-sm"
                maxlength="16"
                :placeholder="defaultWechatSiteAuthor || '最多 16 字（可选）'"
                @input="scheduleMetaEmit()"
                @blur="flushPendingMetaEmit()"
              />
            </div>

            <div class="field-group">
              <label class="field-label">阅读原文链接</label>
              <div class="publish-wechat-source">
                <label class="publish-wechat-check">
                  <input
                    v-model="wechatAutoSourceUrl"
                    type="checkbox"
                    @change="emitMetaNow()"
                  />
                  <span>自动填入博客原文链接（「阅读原文」）</span>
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
                    placeholder="自定义原文 URL（https://...，留空则不设置）"
                    @input="scheduleMetaEmit()"
                    @blur="flushPendingMetaEmit()"
                  />
                  <button
                    v-if="validCustomSourceUrl"
                    class="btn btn-quiet btn-xs"
                    type="button"
                    title="在浏览器中打开原文链接"
                    @click="openExternalHttpUrl(validCustomSourceUrl)"
                  >
                    <span>打开</span>
                    <ArrowUpRight :size="12" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>

            <div class="field-group">
              <label class="field-label">正文与留言</label>
              <div class="publish-wechat-toggles">
                <label class="publish-wechat-check">
                  <input
                    v-model="footnoteLinks"
                    type="checkbox"
                    @change="emitMetaNow()"
                  />
                  <span>外链转文末脚注</span>
                </label>
                <label class="publish-wechat-check">
                  <input
                    v-model="wechatNeedOpenComment"
                    type="checkbox"
                    @change="onNeedOpenCommentChange()"
                  />
                  <span>开启留言</span>
                </label>
                <label class="publish-wechat-check">
                  <input
                    v-model="wechatOnlyFansCanComment"
                    type="checkbox"
                    :disabled="!wechatNeedOpenComment"
                    @change="emitMetaNow()"
                  />
                  <span>仅粉丝可留言</span>
                </label>
              </div>
            </div>

            <div class="muted" style="font-size: 11px; line-height: 1.5; margin-top: auto">
              可在
              <button
                class="field-link-btn field-link-inline"
                type="button"
                title="在浏览器中打开微信公众平台后台"
                @click="openExternalHttpUrl(WECHAT_MP_CONSOLE_URL)"
              >
                <span>微信公众平台后台</span>
                <ArrowUpRight :size="11" aria-hidden="true" />
              </button>
              查看草稿箱、发表记录或完成群发安全确认。
            </div>
          </div>
        </div>

        <div class="modal-footer wechat-preview-footer">
          <div class="muted" style="font-size: 11.5px">
            样式与设置自动保存，正文样式已全部内联
          </div>
          <div class="field-row">
            <button
              class="btn btn-sm"
              type="button"
              :disabled="rendering || copying"
              @click="copyRichHtml"
            >
              <Copy :size="14" aria-hidden="true" />
              <span>{{ copied ? "已复制富文本" : copying ? "复制中..." : "复制微信富文本" }}</span>
            </button>
            <button
              v-if="hasWechatSites && selectedWechatSiteUrl"
              class="btn btn-sm"
              type="button"
              :disabled="rendering || syncingDraft"
              @click="onSyncDraftClick"
            >
              {{
                syncingDraft
                  ? "同步中..."
                  : activeDraftBinding
                    ? "更新草稿箱"
                    : "同步草稿箱"
              }}
            </button>
            <button
              v-if="hasWechatSites"
              class="btn btn-primary btn-sm"
              type="button"
              :disabled="rendering"
              @click="onOpenPublishClick"
            >
              {{ fromPublishModal ? "返回发布" : "去发布…" }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { ArrowUpRight, Copy, X } from "lucide-vue-next";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import {
  normalizeWechatThemeId,
  siteDisplayName,
  WECHAT_THEMES,
} from "@mxr612/blog-cli/site-utils";
import type {
  PostSiteBinding,
  PostWechatMeta,
  StudioSiteEntry,
  WechatThemeId,
} from "../types/studio";
import {
  normalizeExternalHttpUrl,
  openExternalHttpUrl,
  WECHAT_MP_CONSOLE_URL,
} from "../utils/external-links";
import { renderStudioPostForWechat } from "../utils/wechat-preview";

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
  }>(),
  {
    bibliography: "",
    citationStyle: "apa",
    referencesHeading: "参考文献",
    baseUrl: null,
    localFilePath: null,
    initialWechatMeta: null,
    wechatSites: () => [],
    siteBindings: () => [],
    hasWechatSites: false,
    syncingDraft: false,
    fromPublishModal: false,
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

const validCustomSourceUrl = computed(() =>
  normalizeExternalHttpUrl(wechatCustomSourceUrl.value),
);

const coverPreviewUrl = computed(() => {
  const raw = wechatCoverImage.value.trim();
  if (!raw || raw === "auto" || raw.startsWith("wechat-media://")) return "";
  if (/^(?:https?:\/\/|data:image\/|studio-asset:\/\/)/i.test(raw)) {
    return raw;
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
  selectedWechatSiteUrl.value = boundSite?.siteUrl ?? sites[0]?.url ?? "";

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
  emitMetaNow();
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
    emit("toast", "已复制微信富文本，可直接在公众号后台粘贴");
  } catch (err) {
    emit("toast", err instanceof Error ? err.message : String(err), "error");
  } finally {
    copying.value = false;
  }
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape" && props.open) {
    onClose();
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      initSettingsFromProps();
      window.addEventListener("keydown", onKeyDown);
    } else {
      window.removeEventListener("keydown", onKeyDown);
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeyDown);
  if (copiedTimer) clearTimeout(copiedTimer);
  if (metaEmitTimer) clearTimeout(metaEmitTimer);
});
</script>
