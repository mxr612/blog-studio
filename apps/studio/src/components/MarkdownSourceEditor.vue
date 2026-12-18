<template>
  <div class="markdown-source-wrap">
    <textarea
      ref="textareaRef"
      class="markdown-source-input"
      :value="modelValue"
      :readonly="readonly"
      spellcheck="false"
      autocomplete="off"
      autocorrect="off"
      autocapitalize="off"
      :placeholder="t('editor.sourcePlaceholder')"
      @input="onInput"
      @keydown="onKeydown"
      @paste="onPaste"
      @dragover="onDragOver"
      @drop="onDrop"
    />
  </div>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { CommentHighlightInput } from "../editor/comment-anchor-feature";
import type { CitationStyle, SelectionAnchor } from "../types/studio";
import {
  formatStudioCitations,
  normalizeCitationStyle,
} from "../utils/citations";
import {
  findTextMatchesInString,
  type EditorFindResult,
} from "../utils/editor-find";
import {
  applySourceTabIndent,
  buildSelectionAnchorFromMarkdownOffset,
  extractMarkdownCitationClusters,
  extractMarkdownHeadingsWithOffsets,
  locateAnchorOffsetInMarkdown,
} from "../utils/markdown-source";
import { t } from "../i18n";
import type { CitationStatsPayload, HeadingItem } from "./CrepeEditor.vue";

const props = defineProps<{
  modelValue: string;
  docKey: string | number;
  uploadSiteUrl?: string | null;
  localFilePath?: string | null;
  bibliography?: string;
  citationStyle?: CitationStyle;
  commentAnchors?: CommentHighlightInput[];
  readonly?: boolean;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: string];
  headings: [items: HeadingItem[]];
  "citation-stats": [payload: CitationStatsPayload];
  "image-uploaded": [
    payload: { url: string; offline: boolean; stagedLocal?: boolean },
  ];
  "image-upload-error": [error: unknown];
  "create-selection-comment": [anchor: SelectionAnchor, viewportTop?: number];
}>();

const textareaRef = ref<HTMLTextAreaElement | null>(null);
let resizeObserver: ResizeObserver | null = null;
let citeTimer: ReturnType<typeof setTimeout> | null = null;
let unmounted = false;

function findScrollParent(el: HTMLElement | null): HTMLElement | null {
  let cur: HTMLElement | null = el?.parentElement ?? null;
  while (cur) {
    const style = window.getComputedStyle(cur);
    if (
      /(auto|scroll)/.test(style.overflowY) &&
      cur.scrollHeight >= cur.clientHeight
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

function syncTextareaHeight() {
  const el = textareaRef.value;
  if (!el) return;
  const scrollEl = findScrollParent(el);
  const prevScrollTop = scrollEl?.scrollTop ?? 0;
  el.style.height = "auto";
  el.style.height = `${Math.max(460, el.scrollHeight)}px`;
  if (scrollEl) {
    scrollEl.scrollTop = prevScrollTop;
  }
}

function scrollOffsetIntoView(el: HTMLTextAreaElement, offset: number) {
  const scrollEl = findScrollParent(el);
  if (!scrollEl) return;
  const style = window.getComputedStyle(el);
  const lineHeight = Number.parseFloat(style.lineHeight) || 24.5;
  const paddingTop = Number.parseFloat(style.paddingTop) || 0;
  const lineIdx =
    el.value.slice(0, Math.max(0, offset)).split(/\r\n?|\n/).length - 1;
  const textareaRect = el.getBoundingClientRect();
  const scrollRect = scrollEl.getBoundingClientRect();
  const approxLineYInScroll =
    textareaRect.top -
    scrollRect.top +
    scrollEl.scrollTop +
    paddingTop +
    lineIdx * lineHeight;
  const targetTop = Math.max(
    0,
    Math.round(approxLineYInScroll - scrollEl.clientHeight * 0.25),
  );
  scrollEl.scrollTo({ top: targetTop, behavior: "smooth" });
}

function emitHeadingsNow(markdown: string) {
  const items = extractMarkdownHeadingsWithOffsets(markdown).map((h) => ({
    level: h.level,
    text: h.text,
  }));
  emit("headings", items);
}

function emitCitationStatsNow(markdown: string) {
  const clusters = extractMarkdownCitationClusters(markdown);
  const result = formatStudioCitations(
    clusters,
    props.bibliography ?? "",
    normalizeCitationStyle(props.citationStyle),
  );
  emit("citation-stats", {
    citedCounts: Object.fromEntries(result.citedCounts.entries()),
    missingKeys: result.missingKeys,
    referenceHtmls: result.referenceHtmls,
    referenceLayout: result.referenceLayout,
  });
}

function scheduleCitationStats(markdown: string) {
  if (citeTimer) clearTimeout(citeTimer);
  citeTimer = setTimeout(() => {
    citeTimer = null;
    if (!unmounted) {
      emitCitationStatsNow(markdown);
    }
  }, 120);
}

function onInput(event: Event) {
  const target = event.target;
  if (!(target instanceof HTMLTextAreaElement)) return;
  const next = target.value;
  syncTextareaHeight();
  emitHeadingsNow(next);
  scheduleCitationStats(next);
  emit("update:modelValue", next);
}

function onKeydown(event: KeyboardEvent) {
  const el = textareaRef.value;
  if (!el || props.readonly) return;

  if (event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey) {
    event.preventDefault();
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? start;
    const res = applySourceTabIndent(el.value, start, end, event.shiftKey);
    el.value = res.value;
    emitHeadingsNow(res.value);
    scheduleCitationStats(res.value);
    emit("update:modelValue", res.value);
    void nextTick().then(() => {
      if (!textareaRef.value) return;
      textareaRef.value.setSelectionRange(res.selectionStart, res.selectionEnd);
      syncTextareaHeight();
    });
    return;
  }

  if (
    (event.metaKey || event.ctrlKey) &&
    event.shiftKey &&
    event.key.toLowerCase() === "m"
  ) {
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? start;
    if (end <= start) return;
    const anchor = buildSelectionAnchorFromMarkdownOffset(el.value, start, end);
    if (!anchor) return;
    event.preventDefault();
    const style = window.getComputedStyle(el);
    const lineHeight = Number.parseFloat(style.lineHeight) || 24.5;
    const paddingTop = Number.parseFloat(style.paddingTop) || 0;
    const lineIdx = el.value.slice(0, start).split(/\r\n?|\n/).length - 1;
    const approxViewportTop =
      el.getBoundingClientRect().top + paddingTop + lineIdx * lineHeight;
    emit("create-selection-comment", anchor, approxViewportTop);
  }
}

function extractImageFiles(dataTransfer: DataTransfer | null | undefined): File[] {
  if (!dataTransfer) return [];
  const files: File[] = [];
  if (dataTransfer.items && dataTransfer.items.length > 0) {
    for (let i = 0; i < dataTransfer.items.length; i += 1) {
      const item = dataTransfer.items[i];
      if (!item || item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  const sourceList = files.length > 0 ? files : Array.from(dataTransfer.files ?? []);
  return sourceList.filter(
    (file) =>
      file.type.startsWith("image/") ||
      /\.(?:png|jpe?g|gif|webp)$/i.test(file.name ?? ""),
  );
}

async function uploadAndInsertImages(
  images: File[],
  insertStart: number,
  insertEnd: number,
) {
  const docKeySnap = props.docKey;
  const snippets: string[] = [];

  for (const file of images) {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const res = await window.studio.uploadImageBytes({
        bytes,
        filename: file.name || "pasted-image.png",
        siteUrl: props.uploadSiteUrl ?? null,
        localFilePath: props.localFilePath ?? null,
      });
      if (unmounted || docKeySnap !== props.docKey) return;
      emit("image-uploaded", {
        url: res.url,
        offline: Boolean(res.offline),
        stagedLocal: Boolean(res.stagedLocal),
      });
      snippets.push(`![](${res.url})`);
    } catch (err) {
      emit("image-upload-error", err);
    }
  }

  if (unmounted || docKeySnap !== props.docKey || snippets.length === 0) return;

  const el = textareaRef.value;
  const base = el ? el.value : props.modelValue;
  const safeStart = Math.max(0, Math.min(insertStart, base.length));
  const safeEnd = Math.max(safeStart, Math.min(insertEnd, base.length));
  const inserted = snippets.join("\n");
  const nextValue = `${base.slice(0, safeStart)}${inserted}${base.slice(safeEnd)}`;
  const nextCursor = safeStart + inserted.length;

  if (el) {
    el.value = nextValue;
  }
  emitHeadingsNow(nextValue);
  scheduleCitationStats(nextValue);
  emit("update:modelValue", nextValue);

  await nextTick();
  if (textareaRef.value) {
    textareaRef.value.focus({ preventScroll: true });
    textareaRef.value.setSelectionRange(nextCursor, nextCursor);
    syncTextareaHeight();
  }
}

function onPaste(event: ClipboardEvent) {
  if (props.readonly) return;
  const images = extractImageFiles(event.clipboardData);
  if (images.length === 0) return;
  event.preventDefault();
  const el = textareaRef.value;
  const start = el?.selectionStart ?? props.modelValue.length;
  const end = el?.selectionEnd ?? start;
  void uploadAndInsertImages(images, start, end);
}

function onDragOver(event: DragEvent) {
  if (props.readonly) return;
  const types = Array.from(event.dataTransfer?.types ?? []);
  if (types.includes("Files")) {
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "copy";
    }
  }
}

function onDrop(event: DragEvent) {
  if (props.readonly) return;
  const images = extractImageFiles(event.dataTransfer);
  if (images.length === 0) return;
  event.preventDefault();
  const el = textareaRef.value;
  const start = el?.selectionStart ?? props.modelValue.length;
  const end = el?.selectionEnd ?? start;
  void uploadAndInsertImages(images, start, end);
}

function scrollToHeading(index: number) {
  const el = textareaRef.value;
  if (!el) return;
  const target = extractMarkdownHeadingsWithOffsets(el.value)[index];
  if (!target) return;
  el.focus({ preventScroll: true });
  el.setSelectionRange(target.endOffset, target.endOffset);
  scrollOffsetIntoView(el, target.startOffset);
}

function scrollToComment(commentId: string): boolean {
  const el = textareaRef.value;
  if (!el) return false;
  const target = props.commentAnchors?.find((item) => item.id === commentId);
  if (!target?.anchor) return false;
  const span = locateAnchorOffsetInMarkdown(el.value, target.anchor);
  if (!span) return false;
  el.focus({ preventScroll: true });
  el.setSelectionRange(span.start, span.end);
  scrollOffsetIntoView(el, span.start);
  return true;
}

function insertCitation(key: string) {
  const el = textareaRef.value;
  const base = el ? el.value : props.modelValue;
  const start = el ? (el.selectionStart ?? base.length) : base.length;
  const end = el ? (el.selectionEnd ?? start) : start;
  const snippet = `[@${key}]`;
  const nextValue = `${base.slice(0, start)}${snippet}${base.slice(end)}`;
  const nextCursor = start + snippet.length;
  if (el) {
    el.value = nextValue;
  }
  emitHeadingsNow(nextValue);
  emitCitationStatsNow(nextValue);
  emit("update:modelValue", nextValue);
  void nextTick().then(() => {
    if (!textareaRef.value) return;
    textareaRef.value.focus({ preventScroll: true });
    textareaRef.value.setSelectionRange(nextCursor, nextCursor);
    syncTextareaHeight();
  });
}

function focus() {
  textareaRef.value?.focus();
}

function setFindState(params: {
  query: string;
  caseSensitive: boolean;
  activeIndex: number;
  scrollToActive?: boolean;
}): EditorFindResult {
  const el = textareaRef.value;
  const source = el ? el.value : props.modelValue;
  const matches = findTextMatchesInString(source, params.query, {
    caseSensitive: params.caseSensitive,
  });
  const activeIndex =
    matches.length === 0
      ? -1
      : (((params.activeIndex % matches.length) + matches.length) %
          matches.length);
  if (params.scrollToActive && el && activeIndex >= 0) {
    const match = matches[activeIndex];
    if (match) {
      el.setSelectionRange(match.start, match.end);
      scrollOffsetIntoView(el, match.start);
    }
  }
  return { total: matches.length, activeIndex };
}

function clearFindState() {
  // No persistent ProseMirror decorations to clean up in source textarea.
}

function getSelectedText(): string {
  const el = textareaRef.value;
  if (!el) return "";
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? start;
  if (end <= start) return "";
  return el.value.slice(start, end);
}

watch(
  () => props.docKey,
  () => {
    emitHeadingsNow(props.modelValue);
    emitCitationStatsNow(props.modelValue);
    void nextTick().then(syncTextareaHeight);
  },
);

watch(
  () => props.modelValue,
  (next) => {
    emitHeadingsNow(next);
    scheduleCitationStats(next);
    void nextTick().then(syncTextareaHeight);
  },
);

watch([() => props.bibliography, () => props.citationStyle], () => {
  emitCitationStatsNow(props.modelValue);
});

onMounted(() => {
  emitHeadingsNow(props.modelValue);
  emitCitationStatsNow(props.modelValue);
  syncTextareaHeight();
  if (textareaRef.value && typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => {
      syncTextareaHeight();
    });
    resizeObserver.observe(textareaRef.value);
  }
});

onBeforeUnmount(() => {
  unmounted = true;
  if (citeTimer) {
    clearTimeout(citeTimer);
    citeTimer = null;
  }
  resizeObserver?.disconnect();
  resizeObserver = null;
});

defineExpose({
  scrollToHeading,
  scrollToComment,
  insertCitation,
  focus,
  setFindState,
  clearFindState,
  getSelectedText,
});
</script>
