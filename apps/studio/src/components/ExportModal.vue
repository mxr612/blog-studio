<template>
  <Teleport to="body">
    <div v-if="open" class="modal-backdrop" @click.self="onClose">
      <div
        class="modal-card export-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-modal-title"
      >
        <div class="modal-header">
          <div style="min-width: 0">
            <h3 id="export-modal-title" class="modal-title">
              {{ t("export.title") }}
            </h3>
            <div
              v-if="title"
              class="muted truncate"
              style="font-size: 12px; margin-top: 2px"
            >
              {{ title }}
            </div>
          </div>
          <button
            class="btn btn-quiet btn-sm modal-close"
            type="button"
            :disabled="exporting"
            :aria-label="t('common.close')"
            @click="onClose"
          >
            <X :size="16" aria-hidden="true" />
          </button>
        </div>

        <div class="export-modal-body">
          <!-- Left live preview stage -->
          <div ref="previewStageRef" class="export-preview-stage">
            <div v-if="rendering" class="export-preview-meta-bar">
              {{ t("export.rendering") }}
            </div>

            <template v-if="format === 'markdown'">
              <div class="export-preview-meta-bar">
                {{
                  t("export.markdownStats", {
                    lines: markdownLineCount,
                    chars: markdownOutput.length,
                  })
                }}
              </div>
              <pre class="export-markdown-preview">{{ markdownOutput }}</pre>
            </template>

            <template v-else>
              <div
                v-if="format === 'cards' && cardsResult"
                class="export-preview-meta-bar"
              >
                {{ t("export.cardsCount", { count: cardsResult.pages.length }) }}
                · {{ cardsResult.width * 2 }}×{{ cardsResult.height * 2 }}px
              </div>
              <div
                v-else-if="format === 'long-image'"
                class="export-preview-meta-bar"
              >
                {{ previewNaturalWidth * imageScale }} × {{ previewContentHeight * imageScale }}px · {{ imageScale }}×
              </div>
              <div
                v-if="previewSrcdoc"
                class="export-preview-frame"
                :class="{ 'is-plain': format === 'cards' }"
                :style="{
                  width: `${Math.round(previewNaturalWidth * previewScale)}px`,
                  height: `${Math.round(previewContentHeight * previewScale)}px`,
                }"
              >
                <iframe
                  ref="previewIframeRef"
                  class="export-preview-iframe"
                  :srcdoc="previewSrcdoc"
                  sandbox="allow-same-origin"
                  scrolling="no"
                  :title="t('export.title')"
                  :style="{
                    width: `${previewNaturalWidth}px`,
                    height: `${previewContentHeight}px`,
                    transform: `scale(${previewScale})`,
                  }"
                  @load="measurePreviewIframe"
                />
              </div>
            </template>
          </div>

          <!-- Right settings panel -->
          <div class="export-settings-panel">
            <div class="field-group">
              <label class="field-label">{{ t("export.formatLabel") }}</label>
              <div class="export-format-grid" role="group" :aria-label="t('export.formatLabel')">
                <button
                  v-for="item in formatItems"
                  :key="item.id"
                  class="export-format-btn"
                  :class="{ active: format === item.id }"
                  :aria-pressed="format === item.id"
                  type="button"
                  :disabled="exporting"
                  @click="format = item.id"
                >
                  <component :is="item.icon" :size="14" aria-hidden="true" />
                  <span>{{ t(item.labelKey) }}</span>
                </button>
              </div>
            </div>

            <!-- Theme switcher (all visual/document formats) -->
            <div v-if="format !== 'markdown'" class="field-group">
              <label class="field-label">{{ t("export.themeLabel") }}</label>
              <div class="wechat-theme-chips" role="group" :aria-label="t('export.themeLabel')">
                <button
                  v-for="themeItem in WECHAT_THEMES"
                  :key="themeItem.id"
                  class="wechat-theme-chip"
                  :class="{ active: theme === themeItem.id }"
                  type="button"
                  :disabled="exporting"
                  @click="theme = themeItem.id"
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

            <!-- Long image controls -->
            <template v-if="format === 'long-image'">
              <div class="field-group">
                <label class="field-label">{{ t("export.widthLabel") }}</label>
                <div class="segmented segmented-full">
                  <button
                    v-for="preset in longImageWidthPresets"
                    :key="preset.value"
                    type="button"
                    :class="{ active: longImageWidth === preset.value }"
                    :disabled="exporting"
                    @click="longImageWidth = preset.value"
                  >
                    {{ t(preset.labelKey) }}
                  </button>
                </div>
              </div>
              <div class="field-group">
                <label class="field-label">{{ t("export.scaleLabel") }}</label>
                <div class="segmented segmented-full">
                  <button
                    type="button"
                    :class="{ active: imageScale === 2 }"
                    :disabled="exporting"
                    @click="imageScale = 2"
                  >
                    2× HD
                  </button>
                  <button
                    type="button"
                    :class="{ active: imageScale === 1 }"
                    :disabled="exporting"
                    @click="imageScale = 1"
                  >
                    1×
                  </button>
                </div>
              </div>
              <label class="publish-wechat-check">
                <input v-model="cardFrame" type="checkbox" :disabled="exporting" />
                <span>{{ t("export.cardFrame") }}</span>
              </label>
            </template>

            <!-- Social cards controls -->
            <template v-else-if="format === 'cards'">
              <div class="field-group">
                <label class="field-label">{{ t("export.aspectLabel") }}</label>
                <div class="segmented segmented-full">
                  <button
                    v-for="aspect in (['3:4', '4:5', '1:1'] as const)"
                    :key="aspect"
                    type="button"
                    :class="{ active: cardAspect === aspect }"
                    :disabled="exporting"
                    @click="cardAspect = aspect"
                  >
                    {{ aspect }}
                  </button>
                </div>
              </div>
              <label class="publish-wechat-check">
                <input
                  v-model="includeCoverCard"
                  type="checkbox"
                  :disabled="exporting"
                />
                <span>{{ t("export.includeCoverCard") }}</span>
              </label>
            </template>

            <!-- PDF controls -->
            <template v-else-if="format === 'pdf'">
              <div class="field-group">
                <label class="field-label">{{ t("export.pageSizeLabel") }}</label>
                <div class="segmented segmented-full">
                  <button
                    type="button"
                    :class="{ active: pageSize === 'A4' }"
                    :disabled="exporting"
                    @click="pageSize = 'A4'"
                  >
                    A4
                  </button>
                  <button
                    type="button"
                    :class="{ active: pageSize === 'Letter' }"
                    :disabled="exporting"
                    @click="pageSize = 'Letter'"
                  >
                    Letter
                  </button>
                </div>
              </div>
              <div class="field-group">
                <label class="field-label">{{ t("export.marginsLabel") }}</label>
                <div class="segmented segmented-full">
                  <button
                    type="button"
                    :class="{ active: pdfMargin === 'compact' }"
                    :disabled="exporting"
                    @click="pdfMargin = 'compact'"
                  >
                    {{ t("export.marginCompact") }}
                  </button>
                  <button
                    type="button"
                    :class="{ active: pdfMargin === 'normal' }"
                    :disabled="exporting"
                    @click="pdfMargin = 'normal'"
                  >
                    {{ t("export.marginNormal") }}
                  </button>
                  <button
                    type="button"
                    :class="{ active: pdfMargin === 'wide' }"
                    :disabled="exporting"
                    @click="pdfMargin = 'wide'"
                  >
                    {{ t("export.marginWide") }}
                  </button>
                </div>
              </div>
              <label class="publish-wechat-check">
                <input
                  v-model="showPageNumbers"
                  type="checkbox"
                  :disabled="exporting"
                />
                <span>{{ t("export.showPageNumbers") }}</span>
              </label>
            </template>

            <!-- Standalone HTML controls -->
            <template v-else-if="format === 'html'">
              <div class="export-check-list">
                <label class="publish-wechat-check">
                  <input
                    v-model="inlineImages"
                    type="checkbox"
                    :disabled="exporting"
                  />
                  <span>{{ t("export.inlineImages") }}</span>
                </label>
                <label class="publish-wechat-check">
                  <input
                    v-model="footnoteLinks"
                    type="checkbox"
                    :disabled="exporting"
                  />
                  <span>{{ t("export.footnoteLinks") }}</span>
                </label>
              </div>
            </template>

            <!-- Markdown controls -->
            <template v-else-if="format === 'markdown'">
              <div class="field-group">
                <label class="field-label">{{ t("export.mdModeLabel") }}</label>
                <div class="segmented segmented-full">
                  <button
                    type="button"
                    :class="{ active: mdMode === 'clean' }"
                    :disabled="exporting"
                    @click="mdMode = 'clean'"
                  >
                    {{ t("export.mdClean") }}
                  </button>
                  <button
                    type="button"
                    :class="{ active: mdMode === 'frontmatter' }"
                    :disabled="exporting"
                    @click="mdMode = 'frontmatter'"
                  >
                    {{ t("export.mdFrontmatter") }}
                  </button>
                </div>
              </div>
              <div v-if="hasBibliography" class="field-group">
                <label class="field-label">{{ t("export.citationModeLabel") }}</label>
                <div class="segmented segmented-full">
                  <button
                    type="button"
                    :class="{ active: mdCitationMode === 'expand' }"
                    :disabled="exporting"
                    @click="mdCitationMode = 'expand'"
                  >
                    {{ t("export.citationExpand") }}
                  </button>
                  <button
                    type="button"
                    :class="{ active: mdCitationMode === 'keep-pandoc' }"
                    :disabled="exporting"
                    @click="mdCitationMode = 'keep-pandoc'"
                  >
                    {{ t("export.citationKeep") }}
                  </button>
                </div>
              </div>
              <label v-if="baseUrl" class="publish-wechat-check">
                <input
                  v-model="mdAbsolutizeUploads"
                  type="checkbox"
                  :disabled="exporting"
                />
                <span>{{ t("export.absolutizeUploads") }}</span>
              </label>
            </template>

            <!-- Word .docx controls -->
            <template v-else-if="format === 'docx'">
              <div class="field-group">
                <label class="field-label">{{ t("export.pageSizeLabel") }}</label>
                <div class="segmented segmented-full">
                  <button
                    type="button"
                    :class="{ active: pageSize === 'A4' }"
                    :disabled="exporting"
                    @click="pageSize = 'A4'"
                  >
                    A4
                  </button>
                  <button
                    type="button"
                    :class="{ active: pageSize === 'Letter' }"
                    :disabled="exporting"
                    @click="pageSize = 'Letter'"
                  >
                    Letter
                  </button>
                </div>
              </div>
              <label class="publish-wechat-check">
                <input
                  v-model="showPageNumbers"
                  type="checkbox"
                  :disabled="exporting"
                />
                <span>{{ t("export.showPageNumbers") }}</span>
              </label>
            </template>

            <!-- Common content toggles -->
            <div class="field-group">
              <label class="field-label">{{ t("export.contentLabel") }}</label>
              <div class="export-check-list">
                <label class="publish-wechat-check">
                  <input
                    v-model="includeTitle"
                    type="checkbox"
                    :disabled="exporting"
                  />
                  <span>{{ t("export.includeTitle") }}</span>
                </label>
                <label
                  v-if="format !== 'markdown'"
                  class="publish-wechat-check"
                >
                  <input
                    v-model="includeMeta"
                    type="checkbox"
                    :disabled="exporting"
                  />
                  <span>{{ t("export.includeMeta") }}</span>
                </label>
                <label class="publish-wechat-check">
                  <input
                    v-model="includeSummary"
                    type="checkbox"
                    :disabled="exporting"
                  />
                  <span>{{ t("export.includeSummary") }}</span>
                </label>
                <label
                  v-if="hasBibliography && format !== 'markdown'"
                  class="publish-wechat-check"
                >
                  <input
                    v-model="includeReferences"
                    type="checkbox"
                    :disabled="exporting"
                  />
                  <span>{{ t("export.includeReferences") }}</span>
                </label>
              </div>
            </div>

            <div v-if="format !== 'markdown'" class="field-group">
              <label class="field-label">{{ t("export.footerTextLabel") }}</label>
              <input
                v-model="footerText"
                class="field-input field-input-sm"
                :placeholder="t('export.footerTextPlaceholder')"
                :disabled="exporting"
              />
            </div>
          </div>
        </div>

        <div class="modal-footer export-modal-footer">
          <div class="export-footer-left">
            <template v-if="lastExportPath">
              <span class="muted truncate" style="font-size: 11.5px">
                {{ t("export.hintSaved", { path: lastExportPath }) }}
              </span>
              <button
                class="btn btn-quiet btn-xs"
                type="button"
                @click="revealLastExport"
              >
                <FolderOpen :size="13" aria-hidden="true" />
                <span>{{ t("export.revealInFolder") }}</span>
              </button>
            </template>
            <span v-else class="muted" style="font-size: 11.5px">
              {{ t("export.hintLocal") }}
            </span>
          </div>
          <div class="export-footer-right">
            <button
              v-if="canCopyCurrent"
              class="btn btn-sm"
              type="button"
              :disabled="rendering || exporting || copying"
              @click="onCopy"
            >
              <Copy :size="14" aria-hidden="true" />
              <span>{{ copyButtonLabel }}</span>
            </button>
            <button
              class="btn btn-primary btn-sm"
              type="button"
              :disabled="rendering || exporting"
              @click="onExportPrimary"
            >
              {{ exporting ? t("export.exporting") : primaryCtaLabel }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import {
  Copy,
  FileCode2,
  FileText,
  FileType,
  FolderOpen,
  Image as ImageIcon,
  LayoutGrid,
  X,
} from "lucide-vue-next";
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";
import { WECHAT_THEMES } from "@mxr612/blog-cli/site-utils";
import { t, wechatThemeLabel, type MessageKey } from "../i18n";
import type { CitationStyle, PostStatus, WechatThemeId } from "../types/studio";
import {
  buildCardsExportHtmlDocument,
  paginateArticleIntoCards,
  type PaginatedCardsResult,
} from "../utils/export-cards";
import {
  buildExportHtmlDocument,
  pdfMarginInches,
  renderExportArticleBody,
  type CardAspectPreset,
  type ExportFormat,
  type LongImageWidthPreset,
  type PdfMarginPreset,
  type PdfPageSize,
  type RenderedExportArticle,
} from "../utils/export-document";
import { buildExportDocxBase64 } from "../utils/export-docx";
import {
  buildExportMarkdown,
  sanitizeExportFilename,
  type ExportArticleInput,
  type MarkdownCitationMode,
  type MarkdownExportMode,
} from "../utils/export-markdown";

const FOOTER_STORAGE_KEY = "blog-studio:export-footer-text";

const props = defineProps<{
  open: boolean;
  title: string;
  summary?: string;
  body: string;
  tags?: string[];
  status?: PostStatus;
  slug?: string;
  publishedAt?: string | null;
  updatedAt?: string | null;
  bibliography?: string | null;
  citationStyle?: CitationStyle | string | null;
  baseUrl?: string | null;
  localFilePath?: string | null;
  initialTheme?: WechatThemeId;
  excludeFromRss?: boolean;
}>();

const emit = defineEmits<{
  close: [];
  toast: [message: string, kind?: "info" | "error"];
}>();

const formatItems: Array<{
  id: ExportFormat;
  labelKey: MessageKey;
  icon: unknown;
}> = [
  { id: "long-image", labelKey: "export.formatLongImage", icon: ImageIcon },
  { id: "cards", labelKey: "export.formatCards", icon: LayoutGrid },
  { id: "pdf", labelKey: "export.formatPdf", icon: FileText },
  { id: "html", labelKey: "export.formatHtml", icon: FileCode2 },
  { id: "markdown", labelKey: "export.formatMarkdown", icon: FileType },
  { id: "docx", labelKey: "export.formatDocx", icon: FileText },
];

const longImageWidthPresets: Array<{
  value: LongImageWidthPreset;
  labelKey: MessageKey;
}> = [
  { value: 420, labelKey: "export.widthMobile" },
  { value: 560, labelKey: "export.widthMedium" },
  { value: 720, labelKey: "export.widthWide" },
];

const format = ref<ExportFormat>("long-image");
const theme = ref<WechatThemeId>("classic");
const longImageWidth = ref<LongImageWidthPreset>(420);
const imageScale = ref<1 | 2>(2);
const cardFrame = ref(true);
const cardAspect = ref<CardAspectPreset>("3:4");
const includeCoverCard = ref(true);
const pageSize = ref<PdfPageSize>("A4");
const pdfMargin = ref<PdfMarginPreset>("normal");
const showPageNumbers = ref(true);
const inlineImages = ref(true);
const footnoteLinks = ref(false);
const mdMode = ref<MarkdownExportMode>("clean");
const mdCitationMode = ref<MarkdownCitationMode>("expand");
const mdAbsolutizeUploads = ref(true);
const includeTitle = ref(true);
const includeMeta = ref(true);
const includeSummary = ref(true);
const includeReferences = ref(true);
const footerText = ref(readSavedFooterText());

const rendering = ref(false);
const exporting = ref(false);
const copying = ref(false);
const copied = ref(false);
const lastExportPath = ref("");
const renderedArticle = ref<RenderedExportArticle | null>(null);
const previewStageRef = ref<HTMLElement | null>(null);
const previewIframeRef = ref<HTMLIFrameElement | null>(null);
const stageWidth = ref(540);
const previewContentHeight = ref(640);
let previewResizeObserver: ResizeObserver | null = null;
let renderToken = 0;

function readSavedFooterText(): string {
  try {
    return globalThis.localStorage?.getItem(FOOTER_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

watch(footerText, (val) => {
  try {
    globalThis.localStorage?.setItem(FOOTER_STORAGE_KEY, val);
  } catch {
    // Ignore storage quota errors
  }
});

const articleInput = computed<ExportArticleInput>(() => ({
  title: props.title,
  summary: props.summary ?? "",
  body: props.body,
  tags: props.tags ?? [],
  status: props.status ?? "draft",
  slug: props.slug,
  publishedAt: props.publishedAt ?? null,
  updatedAt: props.updatedAt ?? null,
  bibliography: props.bibliography ?? "",
  citationStyle: props.citationStyle ?? "apa",
  baseUrl: props.baseUrl ?? null,
  localFilePath: props.localFilePath ?? null,
  excludeFromRss: props.excludeFromRss,
}));

const hasBibliography = computed(() => Boolean(props.bibliography?.trim()));

const baseFilename = computed(() =>
  sanitizeExportFilename(props.title, props.slug, "untitled"),
);

const markdownOutput = computed(() =>
  buildExportMarkdown(articleInput.value, {
    mode: mdMode.value,
    citationMode: mdCitationMode.value,
    absolutizeUploads: mdAbsolutizeUploads.value,
    includeTitle: includeTitle.value,
    includeSummary: includeSummary.value,
  }),
);

const markdownLineCount = computed(
  () => markdownOutput.value.split(/\r?\n/).length,
);

const cardsResult = computed<PaginatedCardsResult | null>(() => {
  if (format.value !== "cards" || !renderedArticle.value) return null;
  return paginateArticleIntoCards(renderedArticle.value, articleInput.value, {
    aspect: cardAspect.value,
    includeCoverCard: includeCoverCard.value,
    includeTitle: includeTitle.value,
    includeMeta: includeMeta.value,
    includeSummary: includeSummary.value,
    footerText: footerText.value,
  });
});

const previewNaturalWidth = computed(() => {
  if (format.value === "long-image") {
    return longImageWidth.value;
  }
  if (format.value === "cards") {
    return cardsResult.value?.width ?? 540;
  }
  if (format.value === "pdf" || format.value === "docx") {
    return pageSize.value === "Letter" ? 816 : 794;
  }
  return 780;
});

const previewScale = computed(() =>
  Math.min(
    1,
    Math.max(0.25, Math.max(240, stageWidth.value - 40) / previewNaturalWidth.value),
  ),
);

const previewSrcdoc = computed(() => {
  if (!renderedArticle.value || format.value === "markdown") return "";
  if (format.value === "long-image") {
    return buildExportHtmlDocument(renderedArticle.value, articleInput.value, {
      target: "long-image",
      theme: theme.value,
      width: longImageWidth.value,
      cardFrame: cardFrame.value,
      includeTitle: includeTitle.value,
      includeMeta: includeMeta.value,
      includeSummary: includeSummary.value,
      footerText: footerText.value,
    });
  }
  if (format.value === "cards") {
    return cardsResult.value
      ? buildCardsExportHtmlDocument(
          cardsResult.value,
          renderedArticle.value,
          props.title,
          { previewMode: true },
        )
      : "";
  }
  if (format.value === "pdf" || format.value === "docx") {
    return buildExportHtmlDocument(renderedArticle.value, articleInput.value, {
      target: "pdf",
      theme: theme.value,
      pageSize: pageSize.value,
      marginPreset: format.value === "pdf" ? pdfMargin.value : "normal",
      showPageNumbers: showPageNumbers.value,
      includeTitle: includeTitle.value,
      includeMeta: includeMeta.value,
      includeSummary: includeSummary.value,
      footerText: footerText.value,
      previewMode: true,
    });
  }
  return buildExportHtmlDocument(renderedArticle.value, articleInput.value, {
    target: "html",
    theme: theme.value,
    includeTitle: includeTitle.value,
    includeMeta: includeMeta.value,
    includeSummary: includeSummary.value,
    footerText: footerText.value,
  });
});

async function measurePreviewIframe() {
  const frame = previewIframeRef.value;
  const doc = frame?.contentDocument;
  if (!doc) return;
  try {
    if (doc.fonts?.ready) {
      await doc.fonts.ready;
    }
    const imgs = Array.from(doc.images ?? []);
    if (imgs.length > 0) {
      await Promise.all(
        imgs.map(
          (img) =>
            new Promise<void>((resolve) => {
              if (img.complete) return resolve();
              let done = false;
              const finish = () => {
                if (done) return;
                done = true;
                resolve();
              };
              img.addEventListener("load", finish, { once: true });
              img.addEventListener("error", finish, { once: true });
              setTimeout(finish, 3000);
            }),
        ),
      );
    }
  } catch {
    // Ignore measurement wait errors in restricted DOM environments
  }
  const latestDoc = previewIframeRef.value?.contentDocument;
  if (!latestDoc) return;
  const el =
    latestDoc.querySelector(".export-capture-root") ||
    latestDoc.querySelector(".export-doc-wrap") ||
    latestDoc.body;
  const h = Math.ceil(
    Math.max(el?.scrollHeight ?? 0, latestDoc.body?.scrollHeight ?? 0, 240),
  );
  previewContentHeight.value = h;
}

const canCopyCurrent = computed(
  () =>
    format.value === "long-image" ||
    format.value === "html" ||
    format.value === "markdown",
);

const copyButtonLabel = computed(() => {
  if (copied.value) return t("export.copied");
  if (copying.value) return t("export.copying");
  if (format.value === "long-image") return t("export.copyImage");
  if (format.value === "html") return t("export.copyHtml");
  return t("export.copyMarkdown");
});

const primaryCtaLabel = computed(() => {
  if (format.value === "long-image") return t("export.ctaSavePng");
  if (format.value === "cards") return t("export.ctaSaveCards");
  if (format.value === "pdf") return t("export.ctaSavePdf");
  if (format.value === "html") return t("export.ctaSaveHtml");
  if (format.value === "markdown") return t("export.ctaSaveMarkdown");
  return t("export.ctaSaveDocx");
});

async function refreshRenderedPreview() {
  if (!props.open || format.value === "markdown") return;
  const token = ++renderToken;
  rendering.value = true;
  try {
    const rendered = await renderExportArticleBody(articleInput.value, {
      theme: theme.value,
      footnoteLinks: format.value === "html" ? footnoteLinks.value : false,
      inlineImages: format.value === "html" ? inlineImages.value : true,
      includeReferences: includeReferences.value,
      baseUrl: props.baseUrl ?? null,
      localFilePath: props.localFilePath ?? null,
    });
    if (token === renderToken) {
      renderedArticle.value = rendered;
    }
  } finally {
    if (token === renderToken) {
      rendering.value = false;
    }
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      if (props.initialTheme) theme.value = props.initialTheme;
      lastExportPath.value = "";
      copied.value = false;
      void refreshRenderedPreview();
    } else {
      renderedArticle.value = null;
    }
  },
  { immediate: true },
);

watch(
  previewStageRef,
  (stage) => {
    previewResizeObserver?.disconnect();
    previewResizeObserver = null;
    if (!stage) return;
    const updateWidth = () => {
      if (stage.clientWidth > 0) {
        stageWidth.value = stage.clientWidth;
      }
    };
    updateWidth();
    if (typeof ResizeObserver !== "undefined") {
      previewResizeObserver = new ResizeObserver(updateWidth);
      previewResizeObserver.observe(stage);
    }
  },
  { immediate: true },
);

watch([format, theme, footnoteLinks, inlineImages, includeReferences], () => {
  copied.value = false;
  if (props.open && format.value !== "markdown") {
    void refreshRenderedPreview();
  }
});

async function ensureRendered(): Promise<RenderedExportArticle> {
  if (renderedArticle.value) return renderedArticle.value;
  const rendered = await renderExportArticleBody(articleInput.value, {
    theme: theme.value,
    footnoteLinks: format.value === "html" ? footnoteLinks.value : false,
    inlineImages: format.value === "html" ? inlineImages.value : true,
    includeReferences: includeReferences.value,
    baseUrl: props.baseUrl ?? null,
    localFilePath: props.localFilePath ?? null,
  });
  renderedArticle.value = rendered;
  return rendered;
}

function shortBasename(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}

async function onCopy() {
  if (copying.value || exporting.value) return;
  copying.value = true;
  try {
    if (format.value === "markdown") {
      await navigator.clipboard.writeText(markdownOutput.value);
      emit("toast", t("export.toastCopiedMd"));
    } else if (format.value === "html") {
      const rendered = await ensureRendered();
      const html = buildExportHtmlDocument(rendered, articleInput.value, {
        target: "html",
        theme: theme.value,
        includeTitle: includeTitle.value,
        includeMeta: includeMeta.value,
        includeSummary: includeSummary.value,
        footerText: footerText.value,
      });
      await navigator.clipboard.writeText(html);
      emit("toast", t("export.toastCopiedHtml"));
    } else if (format.value === "long-image") {
      const rendered = await ensureRendered();
      const html = buildExportHtmlDocument(rendered, articleInput.value, {
        target: "long-image",
        theme: theme.value,
        width: longImageWidth.value,
        cardFrame: cardFrame.value,
        includeTitle: includeTitle.value,
        includeMeta: includeMeta.value,
        includeSummary: includeSummary.value,
        footerText: footerText.value,
      });
      const res = await window.studio.exportRenderLongImage?.({
        html,
        width: previewNaturalWidth.value,
        scale: imageScale.value,
        mode: "clipboard",
      });
      if (!res?.ok) throw new Error("Clipboard image export failed");
      emit("toast", t("export.toastCopiedImage"));
    }
    copied.value = true;
    setTimeout(() => {
      copied.value = false;
    }, 1800);
  } catch (err) {
    emit(
      "toast",
      t("export.toastFailed", {
        error: err instanceof Error ? err.message : String(err),
      }),
      "error",
    );
  } finally {
    copying.value = false;
  }
}

async function onExportPrimary() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    if (format.value === "markdown") {
      const res = await window.studio.exportSaveFile?.({
        defaultFilename: `${baseFilename.value}.md`,
        filters: [{ name: "Markdown", extensions: ["md"] }],
        data: markdownOutput.value,
        encoding: "utf8",
      });
      if (res?.ok && res.filePath) {
        lastExportPath.value = res.filePath;
        emit("toast", t("export.toastSaved", { name: shortBasename(res.filePath) }));
      }
      return;
    }

    if (format.value === "html") {
      const rendered = await ensureRendered();
      const html = buildExportHtmlDocument(rendered, articleInput.value, {
        target: "html",
        theme: theme.value,
        includeTitle: includeTitle.value,
        includeMeta: includeMeta.value,
        includeSummary: includeSummary.value,
        footerText: footerText.value,
      });
      const res = await window.studio.exportSaveFile?.({
        defaultFilename: `${baseFilename.value}.html`,
        filters: [{ name: "HTML", extensions: ["html"] }],
        data: html,
        encoding: "utf8",
      });
      if (res?.ok && res.filePath) {
        lastExportPath.value = res.filePath;
        emit("toast", t("export.toastSaved", { name: shortBasename(res.filePath) }));
      }
      return;
    }

    if (format.value === "long-image") {
      const rendered = await ensureRendered();
      const html = buildExportHtmlDocument(rendered, articleInput.value, {
        target: "long-image",
        theme: theme.value,
        width: longImageWidth.value,
        cardFrame: cardFrame.value,
        includeTitle: includeTitle.value,
        includeMeta: includeMeta.value,
        includeSummary: includeSummary.value,
        footerText: footerText.value,
      });
      const res = await window.studio.exportRenderLongImage?.({
        html,
        width: previewNaturalWidth.value,
        scale: imageScale.value,
        mode: "save",
        defaultFilename: `${baseFilename.value}.png`,
      });
      if (res?.ok && res.filePath) {
        lastExportPath.value = res.filePath;
        emit("toast", t("export.toastSaved", { name: shortBasename(res.filePath) }));
      }
      return;
    }

    if (format.value === "cards") {
      const rendered = await ensureRendered();
      const paginated =
        cardsResult.value ??
        paginateArticleIntoCards(rendered, articleInput.value, {
          aspect: cardAspect.value,
          includeCoverCard: includeCoverCard.value,
          includeTitle: includeTitle.value,
          includeMeta: includeMeta.value,
          includeSummary: includeSummary.value,
          footerText: footerText.value,
        });
      const html = buildCardsExportHtmlDocument(
        paginated,
        rendered,
        props.title,
      );
      const res = await window.studio.exportRenderCards?.({
        html,
        baseName: baseFilename.value,
        cardWidth: paginated.width,
        scale: 2,
      });
      if (res?.ok && res.dirPath) {
        lastExportPath.value = res.dirPath;
        emit("toast", t("export.toastCardsSaved", { count: res.count ?? paginated.pages.length }));
      }
      return;
    }

    if (format.value === "pdf") {
      const rendered = await ensureRendered();
      const html = buildExportHtmlDocument(rendered, articleInput.value, {
        target: "pdf",
        theme: theme.value,
        pageSize: pageSize.value,
        marginPreset: pdfMargin.value,
        includeTitle: includeTitle.value,
        includeMeta: includeMeta.value,
        includeSummary: includeSummary.value,
        footerText: footerText.value,
      });
      const res = await window.studio.exportRenderPdf?.({
        html,
        defaultFilename: `${baseFilename.value}.pdf`,
        pageSize: pageSize.value,
        margins: pdfMarginInches(pdfMargin.value),
        showPageNumbers: showPageNumbers.value,
        footerText: footerText.value,
      });
      if (res?.ok && res.filePath) {
        lastExportPath.value = res.filePath;
        emit("toast", t("export.toastSaved", { name: shortBasename(res.filePath) }));
      }
      return;
    }

    if (format.value === "docx") {
      const base64 = await buildExportDocxBase64(articleInput.value, {
        theme: theme.value,
        pageSize: pageSize.value,
        showPageNumbers: showPageNumbers.value,
        includeTitle: includeTitle.value,
        includeMeta: includeMeta.value,
        includeSummary: includeSummary.value,
        includeReferences: includeReferences.value,
        footerText: footerText.value,
      });
      const res = await window.studio.exportSaveFile?.({
        defaultFilename: `${baseFilename.value}.docx`,
        filters: [{ name: "Word Document", extensions: ["docx"] }],
        data: base64,
        encoding: "base64",
      });
      if (res?.ok && res.filePath) {
        lastExportPath.value = res.filePath;
        emit("toast", t("export.toastSaved", { name: shortBasename(res.filePath) }));
      }
    }
  } catch (err) {
    emit(
      "toast",
      t("export.toastFailed", {
        error: err instanceof Error ? err.message : String(err),
      }),
      "error",
    );
  } finally {
    exporting.value = false;
  }
}

async function revealLastExport() {
  if (!lastExportPath.value) return;
  await window.studio.exportRevealPath?.(lastExportPath.value);
}

function onClose() {
  if (exporting.value) return;
  emit("close");
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape" && props.open && !exporting.value) {
    emit("close");
  }
}

onMounted(() => {
  window.addEventListener("keydown", onKeyDown);
});

onBeforeUnmount(() => {
  previewResizeObserver?.disconnect();
  previewResizeObserver = null;
  window.removeEventListener("keydown", onKeyDown);
});
</script>
