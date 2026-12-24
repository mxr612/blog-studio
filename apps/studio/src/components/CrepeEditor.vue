<template>
  <div ref="hostRef" class="crepe-host" />

  <Teleport to="body">
    <div
      v-if="showAutocomplete"
      class="citation-autocomplete"
      :style="autocompleteStyle"
      role="listbox"
      :aria-label="t('editor.insertCitationAria')"
    >
      <div v-if="autocomplete?.mergeInto" class="citation-autocomplete-hint">
        {{ t("editor.appendCitationHint") }}
      </div>
      <div
        v-if="filteredAutocompleteEntries.length === 0"
        class="citation-autocomplete-empty"
      >
        {{ t("editor.noMatchingRef") }}
      </div>
      <button
        v-for="(entry, idx) in filteredAutocompleteEntries"
        :key="entry.key"
        type="button"
        class="citation-autocomplete-item"
        :class="{ active: idx === autocompleteIndex }"
        role="option"
        :aria-selected="idx === autocompleteIndex"
        @mousedown.prevent="selectAutocompleteEntry(entry.key)"
        @mouseenter="autocompleteIndex = idx"
      >
        <div class="citation-autocomplete-top">
          <span class="citation-autocomplete-key">@{{ entry.key }}</span>
          <span v-if="entry.year" class="citation-autocomplete-year">{{
            entry.year
          }}</span>
        </div>
        <div class="citation-autocomplete-title">{{ entry.title }}</div>
        <div
          v-if="entry.authorShort || entry.venue"
          class="citation-autocomplete-meta"
        >
          {{ [entry.authorShort, entry.venue].filter(Boolean).join(" · ") }}
        </div>
      </button>
    </div>

    <div
      v-if="editingChip"
      ref="popoverRef"
      class="citation-chip-popover"
      :style="popoverStyle"
      @mousedown.prevent
    >
      <div
        v-if="editingPreview"
        class="citation-popover-preview"
        :class="`is-${editingPreview.kind}`"
      >
        <span class="citation-popover-preview-text">{{
          editingPreview.text
        }}</span>
      </div>

      <div
        v-if="editingPreview && editingPreview.entries.length > 0"
        class="citation-popover-items"
      >
        <div
          v-for="item in editingPreview.entries"
          :key="item.key"
          class="citation-popover-item"
        >
          <template v-if="item.entry">
            <div class="citation-popover-item-title">
              {{ item.entry.title }}
            </div>
            <div
              v-if="item.entry.authors"
              class="citation-popover-item-authors"
            >
              {{ item.entry.authors }}
            </div>
            <div class="citation-popover-item-meta">
              <span
                v-if="item.entry.venue || item.entry.year"
                class="citation-popover-item-venue"
              >
                {{
                  [item.entry.venue, item.entry.year]
                    .filter(Boolean)
                    .join(" · ")
                }}
              </span>
              <span class="citation-popover-item-key">@{{ item.key }}</span>
            </div>
          </template>
          <div v-else class="citation-popover-item-missing">
            <span class="citation-popover-item-key">@{{ item.key }}</span>
            <span>{{ t("editor.bibEntryMissing") }}</span>
          </div>
        </div>
      </div>
    </div>

  </Teleport>
</template>

<script setup lang="ts">
import { Crepe, CrepeFeature } from "@milkdown/crepe";
import { t, uiLocale } from "../i18n";
import { codeBlockConfig } from "@milkdown/kit/component/code-block";
import { trailingConfig } from "@milkdown/kit/plugin/trailing";
import { editorViewCtx, parserCtx } from "@milkdown/kit/core";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, TextSelection } from "@milkdown/kit/prose/state";
import {
  Decoration,
  DecorationSet,
  type EditorView,
} from "@milkdown/kit/prose/view";
import { $prose, replaceAll } from "@milkdown/kit/utils";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";
import {
  createCitationFeature,
  insertCitationAtSelection,
  mergeRangeIntoCitation,
  replaceRangeWithCitation,
  type CitationAutocompleteState,
  type CitationChipEditPayload,
  type CitationFeatureActions,
} from "../editor/citation-feature";
import { createCjkEmphasisFeature } from "../editor/cjk-emphasis-feature";
import { applyMinimalDocPatch } from "../editor/patch-doc";
import { createClipboardFeature } from "../editor/clipboard-feature";
import {
  buildSelectionAnchorFromView,
  createCommentAnchorFeature,
  getSelectionViewportTop,
  STUDIO_COMMENT_ICON_SVG,
  type CommentAnchorFeatureActions,
  type CommentAnchorUpdate,
  type CommentHighlightInput,
} from "../editor/comment-anchor-feature";
import {
  findTextMatchesInProseDoc,
  type EditorFindResult,
  type ProseFindMatch,
} from "../utils/editor-find";
import type { CitationStyle, SelectionAnchor } from "../types/studio";
import {
  HTML_EMBED_LANGUAGE,
  renderHtmlEmbedPreview,
} from "../utils/html-embed";
import {
  formatMermaidErrorHtml,
  formatMermaidPreviewHtml,
  getCachedMermaidPreviewHtml,
  isMermaidLanguage,
  isStudioDark,
  MERMAID_LANGUAGE,
  refreshMermaidPreviewsIn,
  renderMermaidSvg,
} from "../utils/mermaid";
import {
  formatStudioCitations,
  normalizeCitationStyle,
  parseBibtexEntries,
  parseCitationCluster,
  resolveInlineCitationCommit,
  type BibEntry,
  type ReferenceListLayout,
} from "../utils/citations";

export interface HeadingItem {
  level: number;
  text: string;
}

export interface CitationStatsPayload {
  citedCounts: Record<string, number>;
  missingKeys: string[];
  referenceHtmls: { key: string; html: string }[];
  referenceLayout: ReferenceListLayout;
}

const props = defineProps<{
  modelValue: string;
  docKey: string | number;
  baseUrl: string;
  uploadSiteUrl?: string | null;
  localFilePath?: string | null;
  bibliography?: string;
  citationStyle?: CitationStyle;
  referencesHeading?: string;
  commentAnchors?: CommentHighlightInput[];
  activeCommentId?: string | null;
  /** Read-only viewer (e.g. history preview): no editing, no inspectors. */
  readonly?: boolean;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: string];
  ready: [];
  headings: [items: HeadingItem[]];
  "citation-stats": [payload: CitationStatsPayload];
  "image-uploaded": [
    payload: { url: string; offline: boolean; stagedLocal?: boolean },
  ];
  "image-upload-error": [error: unknown];
  "create-selection-comment": [anchor: SelectionAnchor, viewportTop?: number];
  "select-comment": [commentId: string];
  "comment-anchors-changed": [updates: CommentAnchorUpdate[]];
}>();

const hostRef = ref<HTMLElement | null>(null);
const popoverRef = ref<HTMLElement | null>(null);
let crepe: Crepe | null = null;
let lastEmittedMarkdown = props.modelValue;
let mountCounter = 0;
let citationActions: CitationFeatureActions | null = null;
let commentAnchorActions: CommentAnchorFeatureActions | null = null;
// Identity of the document the live Crepe instance was built for. Anything
// reading editor content must check it: between a parent-side document switch
// and the (async) remount, `crepe` still holds the previous document.
let mountedDocKey: string | number | null = null;
let mountedModelValue: string | null = null;
let hasUserEdited = false;
let sawUserDocChange = false;
let initialSerializedMarkdown: string | null = null;
let mermaidDocGeneration = 0;
const mermaidTimers = new Set<ReturnType<typeof setTimeout>>();
let themeObserver: MutationObserver | null = null;
let themeRefreshSeq = 0;
let lastThemeDark = isStudioDark();

function clearMermaidTimers() {
  for (const timer of mermaidTimers) {
    clearTimeout(timer);
  }
  mermaidTimers.clear();
}

function documentHasMermaidContent(doc: ProseNode, content: string): boolean {
  let matched = false;
  doc.descendants((node) => {
    if (matched) return false;
    if (
      node.type.name === "code_block" &&
      isMermaidLanguage(String(node.attrs.language ?? "")) &&
      node.textContent === content
    ) {
      matched = true;
      return false;
    }
    return true;
  });
  return matched;
}

const editOnlyTrailingPlugin = $prose(() => {
  const pluginKey = new PluginKey("STUDIO_EDIT_ONLY_TRAILING");
  return new Plugin({
    key: pluginKey,
    appendTransaction: (transactions, _oldState, newState) => {
      const hasUserDocChange = transactions.some(
        (tr) => tr.docChanged && tr.getMeta("addToHistory") !== false,
      );
      if (!hasUserDocChange) return null;
      const lastNode = newState.doc.lastChild;
      if (!lastNode || ["heading", "paragraph"].includes(lastNode.type.name)) {
        return null;
      }
      const paragraph = newState.schema.nodes.paragraph?.create();
      if (!paragraph) return null;
      return newState.tr.insert(newState.doc.content.size, paragraph);
    },
  });
});

interface FindHighlightPluginState {
  query: string;
  caseSensitive: boolean;
  activeIndex: number;
  matches: ProseFindMatch[];
  decorations: DecorationSet;
}

const STUDIO_FIND_META = "STUDIO_FIND_UPDATE";
const STUDIO_FIND_PLUGIN_KEY = new PluginKey<FindHighlightPluginState>(
  "STUDIO_FIND_HIGHLIGHT",
);

function buildFindDecorations(
  doc: ProseNode,
  matches: ProseFindMatch[],
  activeIndex: number,
): DecorationSet {
  if (matches.length === 0) return DecorationSet.empty;
  const decos = matches.map((match, idx) =>
    Decoration.inline(match.from, match.to, {
      class:
        idx === activeIndex
          ? "studio-find-match is-active"
          : "studio-find-match",
    }),
  );
  return DecorationSet.create(doc, decos);
}

const findHighlightPlugin = $prose(() => {
  return new Plugin<FindHighlightPluginState>({
    key: STUDIO_FIND_PLUGIN_KEY,
    state: {
      init: () => ({
        query: "",
        caseSensitive: false,
        activeIndex: -1,
        matches: [],
        decorations: DecorationSet.empty,
      }),
      apply: (tr, prev, _oldState, newState) => {
        const meta = tr.getMeta(STUDIO_FIND_META) as
          | { query: string; caseSensitive: boolean; activeIndex: number }
          | undefined;
        if (meta) {
          const query = meta.query;
          const caseSensitive = Boolean(meta.caseSensitive);
          const matches = query
            ? findTextMatchesInProseDoc(newState.doc, query, { caseSensitive })
            : [];
          const activeIndex =
            matches.length === 0
              ? -1
              : (((meta.activeIndex % matches.length) + matches.length) %
                  matches.length);
          return {
            query,
            caseSensitive,
            activeIndex,
            matches,
            decorations: buildFindDecorations(newState.doc, matches, activeIndex),
          };
        }
        if (tr.docChanged && prev.query) {
          const matches = findTextMatchesInProseDoc(newState.doc, prev.query, {
            caseSensitive: prev.caseSensitive,
          });
          const activeIndex =
            matches.length === 0
              ? -1
              : Math.min(Math.max(0, prev.activeIndex), matches.length - 1);
          return {
            query: prev.query,
            caseSensitive: prev.caseSensitive,
            activeIndex,
            matches,
            decorations: buildFindDecorations(newState.doc, matches, activeIndex),
          };
        }
        return prev;
      },
    },
    props: {
      decorations: (state) =>
        STUDIO_FIND_PLUGIN_KEY.getState(state)?.decorations ?? null,
    },
  });
});

const autocomplete = ref<CitationAutocompleteState | null>(null);
const autocompleteIndex = ref(0);
const editingChip = ref<CitationChipEditPayload | null>(null);

function hideCrepeToolbar(view: EditorView | null | undefined) {
  const toolbarEl =
    view?.dom.parentElement?.querySelector<HTMLElement>(".milkdown-toolbar");
  if (toolbarEl) {
    toolbarEl.dataset.show = "false";
  }
}

const parsedBib = computed(() => parseBibtexEntries(props.bibliography ?? ""));

const showAutocomplete = computed(() =>
  Boolean(autocomplete.value && parsedBib.value.entries.length > 0),
);

const filteredAutocompleteEntries = computed(() => {
  if (!autocomplete.value) return [];
  const q = autocomplete.value.query.trim().toLowerCase();
  const mergeRaw = autocomplete.value.mergeInto?.raw;
  const existingKeys = new Set(
    mergeRaw ? (parseCitationCluster(mergeRaw) ?? []).map((i) => i.key) : [],
  );
  const list = parsedBib.value.entries.filter(
    (entry) =>
      !existingKeys.has(entry.key) && (!q || entry.searchText.includes(q)),
  );
  return list.slice(0, 12);
});

const autocompleteStyle = computed(() => {
  if (!autocomplete.value) return undefined;
  const { coords } = autocomplete.value;
  const maxWidth = 340;
  const left = Math.max(
    12,
    Math.min(coords.left, window.innerWidth - maxWidth - 12),
  );
  const showAbove =
    coords.bottom + 260 > window.innerHeight && coords.top > 260;
  const top = showAbove
    ? Math.max(12, coords.top - 252)
    : Math.min(window.innerHeight - 100, coords.bottom + 6);
  return {
    left: `${left}px`,
    top: `${top}px`,
  };
});

const editingPreview = computed(() => {
  if (!editingChip.value) return null;
  const commit = resolveInlineCitationCommit(editingChip.value.liveRaw);
  const emptyEntries: Array<{ key: string; entry: BibEntry | null }> = [];
  if (commit.action === "delete") {
    return {
      kind: "empty" as const,
      text: t("editor.clearRemovesCitation"),
      entries: emptyEntries,
    };
  }
  if (commit.action === "plain") {
    return {
      kind: "invalid" as const,
      text: t("editor.invalidCitationFallback"),
      entries: emptyEntries,
    };
  }
  const items = parseCitationCluster(commit.raw) ?? [];
  const seenKeys = new Set<string>();
  const entries: Array<{ key: string; entry: BibEntry | null }> = [];
  for (const item of items) {
    if (seenKeys.has(item.key)) continue;
    seenKeys.add(item.key);
    entries.push({
      key: item.key,
      entry: parsedBib.value.byKey.get(item.key) ?? null,
    });
  }
  const formatted = formatStudioCitations(
    [commit.raw],
    props.bibliography ?? "",
    normalizeCitationStyle(props.citationStyle),
  );
  const label = formatted.labels[0] ?? `[${commit.raw}]`;
  const resolved = formatted.resolved[0] ?? false;
  return {
    kind: resolved ? ("ok" as const) : ("missing" as const),
    text: label,
    entries,
  };
});

const popoverStyle = computed(() => {
  if (!editingChip.value) return undefined;
  const { rect } = editingChip.value;
  const width = 340;
  const left = Math.max(
    12,
    Math.min(rect.left, window.innerWidth - width - 12),
  );
  const showAbove = rect.bottom + 180 > window.innerHeight && rect.top > 180;
  return showAbove
    ? {
        left: `${left}px`,
        top: `${Math.max(12, rect.top - 8)}px`,
        transform: "translateY(-100%)",
      }
    : {
        left: `${left}px`,
        top: `${Math.min(window.innerHeight - 100, rect.bottom + 8)}px`,
      };
});

function selectAutocompleteEntry(key: string) {
  if (!crepe || !autocomplete.value) return;
  const { from, to, mergeInto, inlineEdit } = autocomplete.value;
  autocomplete.value = null;
  autocompleteIndex.value = 0;
  if (inlineEdit) {
    citationActions?.applyInlineAutocomplete(key);
  } else if (mergeInto) {
    mergeRangeIntoCitation(crepe.editor, mergeInto.pos, from, to, key);
  } else {
    replaceRangeWithCitation(crepe.editor, from, to, `@${key}`);
  }
}

function onGlobalPointerDown(event: PointerEvent) {
  if (!editingChip.value) return;
  const target = event.target;
  if (!(target instanceof Node)) return;
  if (popoverRef.value?.contains(target)) return;
  if (
    target instanceof Element &&
    (target.closest(".studio-citation-chip.is-editing") ||
      target.closest(".citation-autocomplete"))
  ) {
    return;
  }
  citationActions?.flushActiveEdit();
}

function extractHeadings(markdown: string): HeadingItem[] {
  const headings: HeadingItem[] = [];
  let inFence = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^ {0,3}(?:`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^(#{1,4})\s+(.+?)\s*$/.exec(line);
    if (match?.[1] && match[2]) {
      headings.push({
        level: match[1].length,
        text: match[2].replace(/#+\s*$/, "").trim(),
      });
    }
  }
  return headings;
}

function liveView(): EditorView | null {
  if (!crepe) return null;
  try {
    return crepe.editor.ctx.get(editorViewCtx);
  } catch {
    return null;
  }
}

/** Heading nodes in document order; indexes match the emitted outline. */
function headingPositions(doc: ProseNode) {
  const out: { pos: number; node: ProseNode }[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "heading") {
      out.push({ pos, node });
      return false;
    }
    return true;
  });
  return out;
}

/**
 * Emit the outline from the live document when there is one, so outline
 * indexes line up with `scrollToHeading`; fall back to parsing markdown
 * before the editor exists.
 */
function emitHeadings(markdown: string) {
  const view = liveView();
  if (!view) {
    emit("headings", extractHeadings(markdown));
    return;
  }
  emit(
    "headings",
    headingPositions(view.state.doc).map(({ node }) => ({
      level: Number(node.attrs.level) || 1,
      text: node.textContent.trim(),
    })),
  );
}

function scrollToHeading(index: number) {
  const view = liveView();
  if (!view) return;
  const target = headingPositions(view.state.doc)[index];
  if (!target) return;
  const dom = view.nodeDOM(target.pos);
  const end = target.pos + target.node.nodeSize - 1;
  view.dispatch(
    view.state.tr.setSelection(TextSelection.create(view.state.doc, end)),
  );
  view.dom.focus({ preventScroll: true });
  if (dom instanceof HTMLElement) {
    dom.scrollIntoView({ block: "start", behavior: "smooth" });
  }
}

async function uploadImageFile(file: File): Promise<string> {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const res = await window.studio.uploadImageBytes({
      bytes,
      filename: file.name || "pasted-image.png",
      siteUrl: props.uploadSiteUrl ?? null,
      localFilePath: props.localFilePath ?? null,
    });
    emit("image-uploaded", {
      url: res.url,
      offline: Boolean(res.offline),
      stagedLocal: Boolean(res.stagedLocal),
    });
    return res.url;
  } catch (err) {
    emit("image-upload-error", err);
    throw err;
  }
}

function isLocalRelativeImageUrl(dest: string): boolean {
  if (!dest) return false;
  if (dest.startsWith("/") || dest.startsWith("#") || dest.startsWith("//")) {
    return false;
  }
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(dest)) {
    return false;
  }
  return true;
}

function decodeSegmentSafe(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function resolveDomUrl(url: string): string {
  const trimmed = url.trim();
  if (trimmed.startsWith("/uploads/") && props.baseUrl) {
    return `${props.baseUrl.replace(/\/+$/, "")}${trimmed}`;
  }
  if (isLocalRelativeImageUrl(trimmed)) {
    const normalized = trimmed.replace(/^(?:\.\/)+/, "");
    const encodedPath = normalized
      .split("/")
      .filter((segment) => segment.length > 0)
      .map((segment) => encodeURIComponent(decodeSegmentSafe(segment)))
      .join("/");
    if (encodedPath) {
      return `studio-asset://local/${encodedPath}`;
    }
  }
  return url;
}

async function destroyEditor() {
  mermaidDocGeneration += 1;
  clearMermaidTimers();
  autocomplete.value = null;
  editingChip.value = null;
  citationActions = null;
  commentAnchorActions = null;
  mountedDocKey = null;
  mountedModelValue = null;
  hasUserEdited = false;
  sawUserDocChange = false;
  initialSerializedMarkdown = null;
  if (!crepe) return;
  const instance = crepe;
  crepe = null;
  await instance.destroy().catch(() => {});
}

/**
 * Load the current props into the live editor without rebuilding Crepe.
 * Tearing down and recreating the whole editor (plugins, node views, menus)
 * on every document switch is by far the slowest part of switching posts;
 * replacing the ProseMirror state is enough and also resets undo history.
 */
function swapContent(): boolean {
  const instance = crepe;
  if (!instance || props.readonly) return false;
  const markdown = props.modelValue;
  mermaidDocGeneration += 1;
  clearMermaidTimers();
  try {
    instance.editor.action(replaceAll(markdown, true));
  } catch {
    return false;
  }
  autocomplete.value = null;
  editingChip.value = null;
  // A debounced markdownUpdated from the previous document may still fire;
  // with no user change recorded it is ignored by the listener.
  hasUserEdited = false;
  sawUserDocChange = false;
  lastEmittedMarkdown = markdown;
  mountedDocKey = props.docKey;
  mountedModelValue = markdown;
  initialSerializedMarkdown = instance.getMarkdown();
  emitHeadings(markdown);
  citationActions?.refresh();
  commentAnchorActions?.refreshHighlights(
    props.commentAnchors ?? [],
    props.activeCommentId ?? null,
  );
  emit("ready");
  return true;
}

async function mountEditor(options?: {
  forceRebuild?: boolean;
  initialMarkdown?: string;
}) {
  if (!options?.forceRebuild && swapContent()) return;
  const currentMount = ++mountCounter;
  await destroyEditor();
  await nextTick();
  if (!hostRef.value || currentMount !== mountCounter) return;

  const initialMarkdown = options?.initialMarkdown ?? props.modelValue;
  lastEmittedMarkdown = initialMarkdown;
  emit("headings", extractHeadings(initialMarkdown));

  const instance = new Crepe({
    root: hostRef.value,
    defaultValue: initialMarkdown,
    features: {
      [CrepeFeature.Cursor]: true,
      [CrepeFeature.ListItem]: true,
      [CrepeFeature.LinkTooltip]: true,
      [CrepeFeature.ImageBlock]: true,
      [CrepeFeature.BlockEdit]: true,
      [CrepeFeature.Placeholder]: true,
      [CrepeFeature.Toolbar]: true,
      [CrepeFeature.CodeMirror]: true,
      [CrepeFeature.Table]: true,
      [CrepeFeature.Latex]: true,
      [CrepeFeature.TopBar]: false,
    },
    featureConfigs: {
      [CrepeFeature.CodeMirror]: {
        // ```html-embed blocks are raw HTML on the site; ```mermaid blocks
        // render diagrams asynchronously. The LaTeX feature wraps this and
        // handles ```latex itself.
        renderPreview: (language, content, applyPreview) => {
          if (
            language.toLowerCase() === HTML_EMBED_LANGUAGE &&
            content.trim()
          ) {
            return renderHtmlEmbedPreview(content);
          }
          if (isMermaidLanguage(language)) {
            if (!content.trim()) return null;
            const dark = isStudioDark();
            const cached = getCachedMermaidPreviewHtml(content, dark);
            if (cached) return cached;

            const mountId = currentMount;
            const docGen = mermaidDocGeneration;
            const delay = props.readonly || !sawUserDocChange ? 0 : 180;
            const timer = setTimeout(() => {
              mermaidTimers.delete(timer);
              if (mountId !== mountCounter || docGen !== mermaidDocGeneration) {
                return;
              }
              const view = liveView();
              if (view && !documentHasMermaidContent(view.state.doc, content)) {
                return;
              }
              void renderMermaidSvg(content, isStudioDark())
                .then((svg) => {
                  if (
                    mountId !== mountCounter ||
                    docGen !== mermaidDocGeneration
                  ) {
                    return;
                  }
                  const activeView = liveView();
                  if (
                    activeView &&
                    !documentHasMermaidContent(activeView.state.doc, content)
                  ) {
                    return;
                  }
                  applyPreview(formatMermaidPreviewHtml(content, svg));
                })
                .catch((error) => {
                  if (
                    mountId !== mountCounter ||
                    docGen !== mermaidDocGeneration
                  ) {
                    return;
                  }
                  const activeView = liveView();
                  if (
                    activeView &&
                    !documentHasMermaidContent(activeView.state.doc, content)
                  ) {
                    return;
                  }
                  applyPreview(formatMermaidErrorHtml(content, error));
                });
            }, delay);
            mermaidTimers.add(timer);
            return undefined;
          }
          return null;
        },
      },
      [CrepeFeature.Placeholder]: {
        text: t("editor.placeholder"),
        mode: "doc",
      },
      [CrepeFeature.ImageBlock]: {
        onUpload: uploadImageFile,
        inlineOnUpload: uploadImageFile,
        blockOnUpload: uploadImageFile,
        proxyDomURL: resolveDomUrl,
        inlineUploadPlaceholderText: t("editor.inlineUploadPlaceholder"),
        blockUploadPlaceholderText: t("editor.blockUploadPlaceholder"),
      },
      [CrepeFeature.BlockEdit]: {
        blockHandle: {
          floatingUIOptions: {
            middleware: [
              {
                name: "fixedLeftOffset",
                fn: ({ x, y }) => ({ x: x - 12, y }),
              },
            ],
          },
        },
      },
      [CrepeFeature.Toolbar]: {
        buildToolbar: (builder) => {
          const isMac =
            typeof navigator !== "undefined" &&
            /mac/i.test(navigator.platform || navigator.userAgent);
          builder
            .addGroup("comment", t("editor.commentGroup"))
            .addItem("comment", {
              icon: STUDIO_COMMENT_ICON_SVG,
              label: t("editor.addComment"),
            shortcut: isMac ? "⌘⇧M" : "Ctrl+Shift+M",
            active: () => false,
            onRun: (ctx) => {
              if (props.readonly) return;
              const view = ctx.get(editorViewCtx);
              const anchor = buildSelectionAnchorFromView(view);
              if (!anchor) return;
              const topCoord = getSelectionViewportTop(view);
              hideCrepeToolbar(view);
              emit("create-selection-comment", anchor, topCoord);
            },
          });
        },
      },
    },
  });

  instance.addFeature(createCjkEmphasisFeature());

  instance.addFeature(
    createCitationFeature({
      computePresentations: (raws) => {
        const result = formatStudioCitations(
          raws,
          props.bibliography ?? "",
          normalizeCitationStyle(props.citationStyle),
        );
        emit("citation-stats", {
          citedCounts: Object.fromEntries(result.citedCounts.entries()),
          missingKeys: result.missingKeys,
          referenceHtmls: result.referenceHtmls,
          referenceLayout: result.referenceLayout,
        });
        return raws.map((_, idx) => ({
          label: result.labels[idx] ?? `[${raws[idx] ?? ""}]`,
          tooltip: result.tooltips[idx] ?? "",
          resolved: result.resolved[idx] ?? false,
        }));
      },
      onEditStateChange: (payload) => {
        editingChip.value = payload;
      },
      onAutocompleteChange: (state) => {
        autocomplete.value = state;
        if (!state) {
          autocompleteIndex.value = 0;
        } else if (
          autocompleteIndex.value >= filteredAutocompleteEntries.value.length
        ) {
          autocompleteIndex.value = 0;
        }
      },
      isAutocompleteOpen: () => showAutocomplete.value,
      onAutocompleteKey: (key) => {
        if (!showAutocomplete.value) return false;
        const list = filteredAutocompleteEntries.value;
        if (key === "Escape") {
          autocomplete.value = null;
          autocompleteIndex.value = 0;
          return true;
        }
        if (list.length === 0) return false;
        if (key === "ArrowDown") {
          autocompleteIndex.value = (autocompleteIndex.value + 1) % list.length;
          return true;
        }
        if (key === "ArrowUp") {
          autocompleteIndex.value =
            (autocompleteIndex.value - 1 + list.length) % list.length;
          return true;
        }
        if (key === "Enter" || key === "Tab") {
          const picked = list[autocompleteIndex.value] ?? list[0];
          if (picked) {
            selectAutocompleteEntry(picked.key);
            return true;
          }
        }
        return false;
      },
      setActionsCallback: (actions) => {
        citationActions = actions;
      },
    }),
  );

  instance.addFeature(
    createCommentAnchorFeature({
      onSelectComment: (commentId) => {
        emit("select-comment", commentId);
      },
      onCreateBlockComment: (anchor, viewportTop) => {
        emit("create-selection-comment", anchor, viewportTop);
      },
      onAnchorsChanged: (updates) => {
        emit("comment-anchors-changed", updates);
      },
      isReadonly: () => Boolean(props.readonly),
      setActionsCallback: (actions) => {
        commentAnchorActions = actions;
      },
    }),
  );

  instance.addFeature(
    createClipboardFeature({
      getBibliography: () => props.bibliography ?? "",
      getCitationStyle: () => normalizeCitationStyle(props.citationStyle),
      getBaseUrl: () => props.baseUrl,
      getReferencesHeading: () => props.referencesHeading,
      resolveLocalImageUrl: resolveDomUrl,
      writeRichClipboard: (payload) =>
        window.studio?.writeRichClipboard?.(payload) ??
        Promise.resolve({ ok: false }),
    }),
  );

  let ready = false;
  hasUserEdited = false;
  sawUserDocChange = false;
  initialSerializedMarkdown = null;
  const docKeyAtMount = props.docKey;
  const modelValueAtMount = initialMarkdown;

  const userEditTrackerPlugin = $prose(() => {
    return new Plugin({
      key: new PluginKey("STUDIO_USER_EDIT_TRACKER"),
      state: {
        init: () => null,
        apply: (tr) => {
          if (
            ready &&
            currentMount === mountCounter &&
            tr.docChanged &&
            tr.getMeta("addToHistory") !== false
          ) {
            sawUserDocChange = true;
          }
          return null;
        },
      },
    });
  });

  instance.addFeature((editor) => {
    editor
      .config((ctx) => {
        ctx.update(trailingConfig.key, (prev) => ({
          ...prev,
          shouldAppend: () => false,
        }));
        ctx.update(codeBlockConfig.key, (prev) => {
          const hasMermaid = prev.languages.some(
            (lang) =>
              lang.name.toLowerCase() === MERMAID_LANGUAGE ||
              lang.alias.some(
                (alias) => alias.toLowerCase() === MERMAID_LANGUAGE,
              ),
          );
          if (hasMermaid) return prev;
          const mermaidEntry = {
            name: MERMAID_LANGUAGE,
            alias: [MERMAID_LANGUAGE, "mmd"],
            extensions: ["mmd"],
            filename: undefined,
            load: () => Promise.resolve(undefined),
          } as unknown as (typeof prev.languages)[number];
          return {
            ...prev,
            languages: [...prev.languages, mermaidEntry],
          };
        });
      })
      .use(userEditTrackerPlugin)
      .use(editOnlyTrailingPlugin)
      .use(findHighlightPlugin);
  });

  instance.on((listener) => {
    listener.markdownUpdated((_ctx, markdown, prevMarkdown) => {
      if (!ready || !sawUserDocChange || currentMount !== mountCounter) return;
      if (markdown === prevMarkdown) return;
      if (
        !hasUserEdited &&
        initialSerializedMarkdown !== null &&
        markdown === initialSerializedMarkdown
      ) {
        return;
      }
      hasUserEdited = true;
      lastEmittedMarkdown = markdown;
      emit("update:modelValue", markdown);
      emitHeadings(markdown);
    });
  });

  if (props.readonly) instance.setReadonly(true);
  await instance.create();
  if (currentMount !== mountCounter) {
    await instance.destroy().catch(() => {});
    return;
  }
  crepe = instance;
  mountedDocKey = docKeyAtMount;
  mountedModelValue = modelValueAtMount;
  initialSerializedMarkdown = instance.getMarkdown();
  ready = true;
  emitHeadings(modelValueAtMount);
  citationActions?.refresh();
  commentAnchorActions?.refreshHighlights(
    props.commentAnchors ?? [],
    props.activeCommentId ?? null,
  );
  emit("ready");
}

watch(
  () => props.docKey,
  () => {
    void mountEditor();
  },
);

watch(
  () => props.modelValue,
  (next) => {
    if (next === lastEmittedMarkdown) return;
    if (crepe && next === crepe.getMarkdown()) {
      lastEmittedMarkdown = next;
      return;
    }
    void mountEditor();
  },
);

watch(uiLocale, () => {
  if (!hostRef.value) return;
  const currentMarkdown = crepe ? crepe.getMarkdown() : props.modelValue;
  if (crepe && hasUserEdited && currentMarkdown !== lastEmittedMarkdown) {
    lastEmittedMarkdown = currentMarkdown;
    emit("update:modelValue", currentMarkdown);
  }
  void mountEditor({ forceRebuild: true, initialMarkdown: currentMarkdown });
});

watch([() => props.bibliography, () => props.citationStyle], () => {
  citationActions?.refresh();
});

watch(
  [() => props.commentAnchors, () => props.activeCommentId],
  () => {
    commentAnchorActions?.refreshHighlights(
      props.commentAnchors ?? [],
      props.activeCommentId ?? null,
    );
  },
  { deep: true },
);

function onEditorKeydown(event: KeyboardEvent) {
  if (props.readonly) return;
  if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "m") {
    const view = liveView();
    if (!view) return;
    const activeEl = document.activeElement;
    const focusInEditor =
      view.hasFocus() ||
      (activeEl instanceof Node && view.dom.contains(activeEl));
    if (!focusInEditor) return;
    const anchor = commentAnchorActions?.getCurrentSelectionAnchor();
    if (anchor) {
      event.preventDefault();
      hideCrepeToolbar(view);
      const topCoord = getSelectionViewportTop(view);
      emit("create-selection-comment", anchor, topCoord);
    }
  }
}

onMounted(() => {
  window.addEventListener("pointerdown", onGlobalPointerDown);
  window.addEventListener("keydown", onEditorKeydown);
  lastThemeDark = isStudioDark();
  themeObserver = new MutationObserver(() => {
    const nextDark = isStudioDark();
    if (nextDark === lastThemeDark) return;
    lastThemeDark = nextDark;
    const seq = ++themeRefreshSeq;
    void refreshMermaidPreviewsIn(
      hostRef.value,
      nextDark,
      () => seq !== themeRefreshSeq,
    );
  });
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });
  void mountEditor();
});

onBeforeUnmount(() => {
  window.removeEventListener("pointerdown", onGlobalPointerDown);
  window.removeEventListener("keydown", onEditorKeydown);
  themeObserver?.disconnect();
  themeObserver = null;
  themeRefreshSeq += 1;
  mountCounter += 1;
  void destroyEditor();
});

/**
 * Synchronously pull user edits the debounced markdown listener has not
 * emitted yet (it lags ~200ms). Returns null when the editor holds nothing
 * newer than what the parent already has, or when it is not (yet) the editor
 * of the parent's current document.
 *
 * The parent passes its *current* doc key and body instead of relying on
 * props: props only catch up on the next render, so right after a document
 * switch they would still describe the previous document.
 */
function takePendingMarkdown(expected: {
  docKey: string | number;
  body: string;
}): string | null {
  if (!crepe || mountedDocKey !== expected.docKey) return null;
  // The parent replaced the body itself (external reload, image URL rewrite,
  // restore...) and a remount is pending: the editor content is stale.
  if (lastEmittedMarkdown !== expected.body) return null;
  citationActions?.flushActiveEdit();
  if (!sawUserDocChange && !hasUserEdited) return null;
  if (mountedModelValue !== null && lastEmittedMarkdown === mountedModelValue) {
    // Nothing emitted yet since mount: only report a real user edit, not the
    // editor's own re-serialisation of what it loaded.
    const md = crepe.getMarkdown();
    if (!hasUserEdited && md === initialSerializedMarkdown) return null;
    hasUserEdited = true;
    lastEmittedMarkdown = md;
    return md;
  }
  const md = crepe.getMarkdown();
  if (md === lastEmittedMarkdown) return null;
  hasUserEdited = true;
  lastEmittedMarkdown = md;
  return md;
}

function findScrollParent(el: HTMLElement | null): HTMLElement | null {
  let cur: HTMLElement | null = el?.parentElement ?? null;
  while (cur) {
    const style = window.getComputedStyle(cur);
    if (
      /(auto|scroll)/.test(style.overflowY) &&
      cur.scrollHeight > cur.clientHeight
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

function patchMarkdownInPlace(
  nextMarkdown: string,
): { ok: true; markdown: string } | { ok: false } {
  if (!crepe || props.readonly) return { ok: false };
  citationActions?.flushActiveEdit();
  let applied = false;

  try {
    crepe.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const parse = ctx.get(parserCtx);
      const nextDoc = parse(nextMarkdown);
      if (!nextDoc) return;
      const scrollEl = findScrollParent(view.dom);
      const prevScrollTop = scrollEl?.scrollTop ?? 0;
      applied = applyMinimalDocPatch(view, nextDoc);
      if (applied && scrollEl) {
        scrollEl.scrollTop = prevScrollTop;
      }
    });
  } catch {
    return { ok: false };
  }

  if (!applied) return { ok: false };

  const serialized = crepe.getMarkdown();
  hasUserEdited = true;
  sawUserDocChange = true;
  lastEmittedMarkdown = serialized;
  emitHeadings(serialized);
  citationActions?.refresh();
  return { ok: true, markdown: serialized };
}

function scrollElementIntoEditorView(
  target: HTMLElement,
  viewDom: HTMLElement,
) {
  const scrollEl = findScrollParent(viewDom);
  if (!scrollEl) {
    target.scrollIntoView({ block: "center", behavior: "smooth" });
    return;
  }
  const targetRect = target.getBoundingClientRect();
  const scrollRect = scrollEl.getBoundingClientRect();
  if (
    targetRect.top >= scrollRect.top + 64 &&
    targetRect.bottom <= scrollRect.bottom - 48
  ) {
    return;
  }
  const topInScroll = targetRect.top - scrollRect.top + scrollEl.scrollTop;
  const desiredTop = Math.max(
    0,
    Math.round(topInScroll - scrollEl.clientHeight * 0.35),
  );
  scrollEl.scrollTo({ top: desiredTop, behavior: "smooth" });
}

function setFindState(params: {
  query: string;
  caseSensitive: boolean;
  activeIndex: number;
  scrollToActive?: boolean;
}): EditorFindResult {
  const view = liveView();
  if (!view) return { total: 0, activeIndex: -1 };
  view.dispatch(
    view.state.tr
      .setMeta(STUDIO_FIND_META, {
        query: params.query,
        caseSensitive: params.caseSensitive,
        activeIndex: params.activeIndex,
      })
      .setMeta("addToHistory", false),
  );
  const pluginState = STUDIO_FIND_PLUGIN_KEY.getState(view.state);
  const total = pluginState?.matches.length ?? 0;
  const activeIndex = pluginState?.activeIndex ?? -1;
  if (params.scrollToActive && activeIndex >= 0) {
    const activeMatch = pluginState?.matches[activeIndex];
    const activeEl = view.dom.querySelector<HTMLElement>(
      ".studio-find-match.is-active",
    );
    if (activeEl) {
      scrollElementIntoEditorView(activeEl, view.dom);
    } else if (activeMatch) {
      try {
        const resolved = view.domAtPos(activeMatch.from);
        const targetEl =
          resolved.node instanceof HTMLElement
            ? resolved.node
            : resolved.node.parentElement;
        if (targetEl) {
          scrollElementIntoEditorView(targetEl, view.dom);
        }
      } catch {
        // Position outside mounted DOM subtree
      }
    }
  }
  return { total, activeIndex };
}

function clearFindState() {
  setFindState({
    query: "",
    caseSensitive: false,
    activeIndex: -1,
    scrollToActive: false,
  });
}

function getSelectedText(): string {
  const view = liveView();
  if (!view || view.state.selection.empty) return "";
  return view.state.doc.textBetween(
    view.state.selection.from,
    view.state.selection.to,
    " ",
  );
}

function focus() {
  liveView()?.focus();
}

defineExpose({
  takePendingMarkdown,
  patchMarkdownInPlace,
  scrollToHeading,
  scrollToComment: (commentId: string) =>
    commentAnchorActions?.scrollToComment(commentId) ?? false,
  getCurrentSelectionAnchor: () =>
    commentAnchorActions?.getCurrentSelectionAnchor() ?? null,
  insertCitation: (key: string) => {
    if (!crepe) return;
    citationActions?.flushActiveEdit();
    insertCitationAtSelection(crepe.editor, key);
  },
  setFindState,
  clearFindState,
  getSelectedText,
  focus,
});
</script>
