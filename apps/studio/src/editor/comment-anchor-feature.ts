import { editorViewCtx, type Editor } from "@milkdown/kit/core";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, TextSelection } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import type { SelectionAnchor } from "../types/studio";

export const STUDIO_COMMENT_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill-rule="evenodd" clip-rule="evenodd" d="M4 3.5H20A1.5 1.5 0 0 1 21.5 5V16A1.5 1.5 0 0 1 20 17.5H7L3.2 20.6A0.45 0.45 0 0 1 2.5 20.25V5A1.5 1.5 0 0 1 4 3.5ZM4.1 5.1H19.9V15.9H6.45L4.1 17.85V5.1Z"/><path d="M11.25 7.25H12.75V9.75H15.25V11.25H12.75V13.75H11.25V11.25H8.75V9.75H11.25V7.25Z"/></svg>`;

export interface CommentHighlightInput {
  id: string;
  anchor: SelectionAnchor | null;
  status: "open" | "resolved";
}

export interface CommentAnchorUpdate {
  commentId: string;
  anchor: SelectionAnchor;
  anchorStatus: "attached" | "detached";
}

export interface EditorSelectionBubbleState {
  anchor: SelectionAnchor;
  coords: { left: number; right: number; top: number; bottom: number };
}

export interface CommentAnchorFeatureActions {
  refreshHighlights: (
    comments: CommentHighlightInput[],
    activeCommentId: string | null,
  ) => void;
  scrollToComment: (commentId: string) => boolean;
  getCurrentSelectionAnchor: () => SelectionAnchor | null;
}

export interface CommentAnchorController {
  onSelectionChange?: (state: EditorSelectionBubbleState | null) => void;
  onSelectComment: (commentId: string) => void;
  onCreateBlockComment?: (anchor: SelectionAnchor, viewportTop?: number) => void;
  onAnchorsChanged?: (updates: CommentAnchorUpdate[]) => void;
  isReadonly: () => boolean;
  setActionsCallback?: (actions: CommentAnchorFeatureActions) => void;
}

interface PluginState {
  comments: CommentHighlightInput[];
  activeCommentId: string | null;
  decorations: DecorationSet;
  rangeByCommentId: Map<string, { from: number; to: number }>;
  pendingUpdates: CommentAnchorUpdate[];
}

export interface StepMapLike {
  map: (pos: number, assoc?: number) => number;
  forEach: (
    f: (
      oldStart: number,
      oldEnd: number,
      newStart: number,
      newEnd: number,
    ) => void,
  ) => void;
}

const COMMENT_ANCHOR_KEY = new PluginKey<PluginState>("STUDIO_COMMENT_ANCHOR");

interface IndexedDocText {
  text: string;
  /** Maps character index `i` in `text` -> ProseMirror doc position. */
  pmPos: number[];
}

function buildIndexedDocText(doc: ProseNode): IndexedDocText {
  let text = "";
  const pmPos: number[] = [];

  doc.descendants((node, pos) => {
    if (node.isText && node.text) {
      for (let i = 0; i < node.text.length; i += 1) {
        text += node.text[i];
        pmPos.push(pos + i);
      }
      return false;
    }
    if (node.isBlock && pos > 0 && text.length > 0 && !text.endsWith("\n")) {
      text += "\n";
      pmPos.push(pos);
    }
    return true;
  });

  return { text, pmPos };
}

export function stripMarkdownForAnchorMatch(raw: string): string {
  const withoutFenceLines = String(raw ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((line) => !/^\s*(?:```+|~~~+)[^\n]*$/.test(line))
    .join("\n");
  const withoutLinks = withoutFenceLines.replace(
    /\[([^\]\n]+)\]\(([^()\n]*(?:\([^()\n]*\)[^()\n]*)*)\)/g,
    "$1",
  );
  return withoutLinks
    .split("\n")
    .map((line) =>
      line
        .replace(
          /^(?:\s*#{1,6}\s+|\s*>\s?|\s*[-*+]\s+(?:\[[ xX]\]\s+)?|\s*\d+[.)]\s+)/,
          "",
        )
        .replace(/\\([\\`*_{}[\]()#+\-.!&<>~|])|[*_`~]/g, (_m, escaped) =>
          escaped ?? "",
        ),
    )
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeIndexedTextWithMap(text: string): {
  normalized: string;
  origIndexMap: number[];
} {
  let normalized = "";
  const origIndexMap: number[] = [];
  let inSpace = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? "";
    if (/\s/.test(ch)) {
      if (!inSpace && normalized.length > 0) {
        normalized += " ";
        origIndexMap.push(i);
      }
      inSpace = true;
    } else {
      normalized += ch;
      origIndexMap.push(i);
      inSpace = false;
    }
  }

  return { normalized: normalized.trimEnd(), origIndexMap };
}

/**
 * A comment whose selected text was deleted keeps an empty `exact` and is
 * located by the junction of its `prefix` and `suffix`, so any anchor counts.
 */
function isLocatableAnchor(
  anchor: SelectionAnchor | null | undefined,
): anchor is SelectionAnchor {
  return Boolean(anchor);
}

function indexToPmPos(indexed: IndexedDocText, idx: number, preferLeft: boolean) {
  if (preferLeft && idx > 0) {
    const prev = indexed.pmPos[idx - 1];
    if (prev !== undefined && indexed.text[idx - 1] !== "\n") return prev + 1;
  }
  const at = indexed.pmPos[idx];
  if (at !== undefined) return at;
  const last = indexed.pmPos[indexed.pmPos.length - 1];
  return last === undefined ? null : last + 1;
}

function findCollapsedRange(
  indexed: IndexedDocText,
  anchor: SelectionAnchor,
): { from: number; to: number } | null {
  const text = indexed.text;
  const prefix = String(anchor.prefix ?? "").replace(/\r\n?/g, "\n");
  const suffix = String(anchor.suffix ?? "").replace(/\r\n?/g, "\n");
  const approx = Number(anchor.approxCharOffset ?? 0);

  if (!prefix.trim() && !suffix.trim()) {
    if (text.length === 0) return null;
    const idx = Math.max(0, Math.min(text.length, approx));
    const pos = indexToPmPos(indexed, idx, true);
    return pos === null ? null : { from: pos, to: pos };
  }

  for (const len of [64, 24, 8]) {
    const pTail = prefix.slice(-len).trimStart();
    const sHead = suffix.slice(0, len).trimEnd();
    let best: { idx: number; score: number; viaPrefix: boolean } | null = null;
    const consider = (idx: number, viaPrefix: boolean) => {
      let score = 0;
      if (pTail && text.slice(Math.max(0, idx - pTail.length), idx) === pTail) {
        score += pTail.length * 2;
      }
      if (sHead && text.startsWith(sHead, idx)) score += sHead.length * 2;
      score -= Math.abs(idx - approx) * 0.001;
      if (!best || score > best.score) best = { idx, score, viaPrefix };
    };
    if (pTail) {
      let i = text.indexOf(pTail);
      while (i >= 0) {
        consider(i + pTail.length, true);
        i = text.indexOf(pTail, i + 1);
      }
    }
    if (sHead) {
      let i = text.indexOf(sHead);
      while (i >= 0) {
        consider(i, false);
        i = text.indexOf(sHead, i + 1);
      }
    }
    if (best) {
      const hit = best as { idx: number; viaPrefix: boolean };
      const pos = indexToPmPos(indexed, hit.idx, hit.viaPrefix);
      return pos === null ? null : { from: pos, to: pos };
    }
  }
  return null;
}

function findBestMatchRange(
  indexed: IndexedDocText,
  anchor: SelectionAnchor,
): { from: number; to: number } | null {
  const exact = String(anchor.exact ?? "").replace(/\r\n?/g, "\n");
  if (!exact.trim()) return findCollapsedRange(indexed, anchor);

  const approx = Number(anchor.approxCharOffset ?? 0);
  const occurrences: number[] = [];
  let idx = indexed.text.indexOf(exact);
  while (idx >= 0) {
    occurrences.push(idx);
    idx = indexed.text.indexOf(exact, idx + Math.max(1, exact.length));
  }

  if (occurrences.length > 0) {
    const prefix = String(anchor.prefix ?? "");
    const suffix = String(anchor.suffix ?? "");

    let bestIdx = occurrences[0] ?? 0;
    let bestScore = -Infinity;
    for (const cand of occurrences) {
      let score = 0;
      if (prefix) {
        const actualBefore = indexed.text.slice(
          Math.max(0, cand - prefix.length),
          cand,
        );
        if (actualBefore === prefix) score += prefix.length * 4;
        else if (actualBefore.endsWith(prefix.slice(-16))) score += 32;
      }
      if (suffix) {
        const end = cand + exact.length;
        const actualAfter = indexed.text.slice(end, end + suffix.length);
        if (actualAfter === suffix) score += suffix.length * 4;
        else if (actualAfter.startsWith(suffix.slice(0, 16))) score += 32;
      }
      score -= Math.abs(cand - approx) * 0.001;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = cand;
      }
    }

    const from = indexed.pmPos[bestIdx];
    const lastCharPos = indexed.pmPos[bestIdx + exact.length - 1];
    if (from === undefined || lastCharPos === undefined) return null;
    const to = lastCharPos + 1;
    return to > from ? { from, to } : null;
  }

  // Tier 3 fallback: match stripped Markdown + normalized whitespace (e.g. rebased **bold** or multi-paragraph anchors)
  const needle = stripMarkdownForAnchorMatch(exact);
  if (!needle) return null;

  const { normalized, origIndexMap } = normalizeIndexedTextWithMap(indexed.text);
  const normMatches: number[] = [];
  let normIdx = normalized.indexOf(needle);
  while (normIdx >= 0) {
    normMatches.push(normIdx);
    normIdx = normalized.indexOf(needle, normIdx + Math.max(1, needle.length));
  }
  if (normMatches.length === 0) return null;

  let bestNormStart = normMatches[0] ?? 0;
  let bestDist = Infinity;
  for (const cand of normMatches) {
    const origPos = origIndexMap[cand] ?? 0;
    const dist = Math.abs(origPos - approx);
    if (dist < bestDist) {
      bestDist = dist;
      bestNormStart = cand;
    }
  }

  const startIndexedPos = origIndexMap[bestNormStart];
  const endIndexedPos = origIndexMap[bestNormStart + needle.length - 1];
  if (startIndexedPos === undefined || endIndexedPos === undefined) return null;
  const from = indexed.pmPos[startIndexedPos];
  const lastCharPos = indexed.pmPos[endIndexedPos];
  if (from === undefined || lastCharPos === undefined) return null;
  const to = lastCharPos + 1;
  return to > from ? { from, to } : null;
}

/**
 * Map a comment range through edits as if it were delimited by two "open"
 * tags: insertions touching either boundary extend the range, and deleting
 * everything inside collapses it to a point instead of losing it.
 *
 * `from` sticks left (assoc -1) and `to` sticks right (assoc 1), matching
 * ProseMirror semantics: a pure insertion at a boundary is absorbed, while a
 * replacement of text that merely touches the boundary is not.
 */
/** Locate a stored anchor (text quote or collapsed point) in a document. */
export function resolveCommentRangeInDoc(
  doc: ProseNode,
  anchor: SelectionAnchor,
): { from: number; to: number } | null {
  return findBestMatchRange(buildIndexedDocText(doc), anchor);
}

export function mapProseMirrorRangeThroughStepMaps(
  from: number,
  to: number,
  maps: ReadonlyArray<StepMapLike>,
): { from: number; to: number } | null {
  let curFrom = from;
  let curTo = to;
  if (curTo < curFrom) return null;

  for (const stepMap of maps) {
    const nextFrom = stepMap.map(curFrom, -1);
    const nextTo = stepMap.map(curTo, 1);
    curFrom = nextFrom;
    curTo = Math.max(nextFrom, nextTo);
  }

  return { from: curFrom, to: curTo };
}

export function findEnclosingCodeBlock(
  doc: ProseNode,
  pos: number,
): { pos: number; node: ProseNode } | null {
  const clamped = Math.max(0, Math.min(pos, doc.content.size));
  const $pos = doc.resolve(clamped);
  for (let d = $pos.depth; d >= 1; d -= 1) {
    const node = $pos.node(d);
    if (node.type.name === "code_block") {
      return { pos: $pos.before(d), node };
    }
  }
  return null;
}

export function findCodeBlocksInRange(
  doc: ProseNode,
  from: number,
  to: number,
): Array<{ pos: number; node: ProseNode }> {
  const safeFrom = Math.max(0, Math.min(from, doc.content.size));
  const safeTo = Math.max(safeFrom, Math.min(to, doc.content.size));
  const byPos = new Map<number, ProseNode>();

  const enclosingFrom = findEnclosingCodeBlock(doc, safeFrom);
  if (enclosingFrom) {
    byPos.set(enclosingFrom.pos, enclosingFrom.node);
  }
  if (safeTo > safeFrom) {
    doc.nodesBetween(safeFrom, safeTo, (node, pos) => {
      if (node.type.name === "code_block") {
        byPos.set(pos, node);
        return false;
      }
      return true;
    });
  }

  return Array.from(byPos.entries()).map(([pos, node]) => ({ pos, node }));
}

export function buildCommentDecorations(
  doc: ProseNode,
  entries: ReadonlyArray<{ id: string; range: { from: number; to: number } }>,
  activeCommentId: string | null,
): Decoration[] {
  const decos: Decoration[] = [];
  const codeBlockMeta = new Map<
    number,
    { pos: number; end: number; ids: string[]; isActive: boolean }
  >();

  for (const { id, range } of entries) {
    const isActive = id === activeCommentId;
    const startCb = findEnclosingCodeBlock(doc, range.from);
    const overlappedCbs = findCodeBlocksInRange(doc, range.from, range.to);

    if (startCb) {
      // CodeMirror code_block NodeViews have no contentDOM, so Decoration.inline
      // produces no DOM element inside them. Emit a zero-height widget anchor at
      // startCb.pos so DOM measurements locate the block margin slot reliably.
      decos.push(
        Decoration.widget(
          startCb.pos,
          () => {
            const el = document.createElement("div");
            el.className = "studio-comment-block-anchor";
            el.setAttribute("data-comment-id", id);
            el.setAttribute("aria-hidden", "true");
            return el;
          },
          {
            side: 1,
            ignoreSelection: true,
            key: `studio-code-anchor:${id}`,
          },
        ),
      );
    }

    if (range.to <= range.from) {
      // Collapsed comment (its text was deleted): keep a point marker where the
      // two boundaries now meet so typing there re-fills the range.
      if (!startCb) {
        decos.push(
          Decoration.widget(
            range.from,
            () => {
              const el = document.createElement("span");
              el.className = isActive
                ? "studio-comment-point is-active"
                : "studio-comment-point";
              el.setAttribute("data-comment-id", id);
              el.setAttribute("contenteditable", "false");
              el.title = "批注原文已删除，在此处输入的内容会归入该批注";
              return el;
            },
            {
              side: -1,
              ignoreSelection: true,
              key: `studio-comment-point:${id}:${isActive ? 1 : 0}`,
            },
          ),
        );
      }
    } else if (!startCb || range.to > startCb.pos + startCb.node.nodeSize - 1) {
      decos.push(
        Decoration.inline(range.from, range.to, {
          class: isActive
            ? "studio-comment-highlight is-active"
            : "studio-comment-highlight",
          "data-comment-id": id,
        }),
      );
    }

    for (const cb of overlappedCbs) {
      const existing = codeBlockMeta.get(cb.pos);
      if (existing) {
        if (!existing.ids.includes(id)) existing.ids.push(id);
        if (isActive) existing.isActive = true;
      } else {
        codeBlockMeta.set(cb.pos, {
          pos: cb.pos,
          end: cb.pos + cb.node.nodeSize,
          ids: [id],
          isActive,
        });
      }
    }
  }

  for (const meta of codeBlockMeta.values()) {
    decos.push(
      Decoration.node(meta.pos, meta.end, {
        class: meta.isActive
          ? "studio-code-block-comment-highlight is-active"
          : "studio-code-block-comment-highlight",
        "data-code-comment-ids": meta.ids.join(" "),
      }),
    );
  }

  return decos;
}

function resolveCodeBlockLineElement(
  view: EditorView,
  cb: { pos: number; node: ProseNode },
  targetPos: number,
): { blockEl: HTMLElement; lineEl: HTMLElement | null } | null {
  const blockDom = view.nodeDOM(cb.pos);
  if (!(blockDom instanceof HTMLElement)) return null;
  const clampedTarget = Math.max(
    cb.pos + 1,
    Math.min(targetPos, cb.pos + cb.node.nodeSize - 1),
  );
  const lineIdx = Math.max(
    0,
    view.state.doc.textBetween(cb.pos + 1, clampedTarget, "\n").split("\n")
      .length - 1,
  );
  const lines = blockDom.querySelectorAll<HTMLElement>(".cm-content > .cm-line");
  return {
    blockEl: blockDom,
    lineEl: lines[lineIdx] ?? null,
  };
}

export function getSelectionViewportTop(view: EditorView): number | undefined {
  const { from } = view.state.selection;
  const cb = findEnclosingCodeBlock(view.state.doc, from);
  if (cb) {
    const resolved = resolveCodeBlockLineElement(view, cb, from);
    if (resolved) {
      if (resolved.lineEl) {
        const lineRect = resolved.lineEl.getBoundingClientRect();
        if (lineRect.height > 0 || lineRect.top > 0) {
          return lineRect.top;
        }
      }
      const blockRect = resolved.blockEl.getBoundingClientRect();
      if (blockRect.height > 0 || blockRect.top > 0) {
        return blockRect.top;
      }
    }
  }
  try {
    return view.coordsAtPos(from).top;
  } catch {
    return undefined;
  }
}

function computeDecorations(
  doc: ProseNode,
  comments: CommentHighlightInput[],
  activeCommentId: string | null,
): {
  decorations: DecorationSet;
  rangeByCommentId: Map<string, { from: number; to: number }>;
} {
  const openComments = comments.filter(
    (c) => c.status === "open" && isLocatableAnchor(c.anchor),
  );
  const rangeByCommentId = new Map<string, { from: number; to: number }>();
  if (openComments.length === 0) {
    return { decorations: DecorationSet.empty, rangeByCommentId };
  }

  const indexed = buildIndexedDocText(doc);
  const entries: Array<{ id: string; range: { from: number; to: number } }> = [];

  for (const item of openComments) {
    if (!item.anchor) continue;
    const range = findBestMatchRange(indexed, item.anchor);
    if (!range) continue;
    rangeByCommentId.set(item.id, range);
    entries.push({ id: item.id, range });
  }

  return {
    decorations: DecorationSet.create(
      doc,
      buildCommentDecorations(doc, entries, activeCommentId),
    ),
    rangeByCommentId,
  };
}

function extractHeadingPathAt(doc: ProseNode, targetPos: number): string[] {
  const stack: Array<{ level: number; text: string }> = [];
  doc.descendants((node, pos) => {
    if (pos > targetPos) return false;
    if (node.type.name === "heading") {
      const level = Number(node.attrs.level) || 1;
      const text = node.textContent.trim();
      while (stack.length > 0 && (stack[stack.length - 1]?.level ?? 0) >= level) {
        stack.pop();
      }
      if (text) stack.push({ level, text });
      return false;
    }
    return true;
  });
  return stack.map((item) => item.text);
}

export function buildSelectionAnchorFromDoc(
  doc: ProseNode,
  from: number,
  to: number,
): SelectionAnchor | null {
  const safeFrom = Math.max(0, Math.min(from, doc.content.size));
  const safeTo = Math.max(safeFrom, Math.min(to, doc.content.size));
  if (safeTo <= safeFrom) return null;

  const exact = doc.textBetween(safeFrom, safeTo, "\n", " ");
  if (!exact.trim()) return null;

  const prefix = doc
    .textBetween(Math.max(0, safeFrom - 96), safeFrom, "\n", " ")
    .slice(-64);
  const suffix = doc
    .textBetween(safeTo, Math.min(doc.content.size, safeTo + 96), "\n", " ")
    .slice(0, 64);
  const headingPath = extractHeadingPathAt(doc, safeFrom);
  const approxCharOffset = doc.textBetween(0, safeFrom, "\n", " ").length;

  return {
    exact,
    prefix,
    suffix,
    headingPath,
    approxCharOffset,
  };
}

/** Anchor for a comment whose range collapsed to a single position. */
export function buildCollapsedAnchorFromDoc(
  doc: ProseNode,
  pos: number,
): SelectionAnchor {
  const safe = Math.max(0, Math.min(pos, doc.content.size));
  return {
    exact: "",
    prefix: doc
      .textBetween(Math.max(0, safe - 96), safe, "\n", " ")
      .slice(-64),
    suffix: doc
      .textBetween(safe, Math.min(doc.content.size, safe + 96), "\n", " ")
      .slice(0, 64),
    headingPath: extractHeadingPathAt(doc, safe),
    approxCharOffset: doc.textBetween(0, safe, "\n", " ").length,
  };
}

export function buildSelectionAnchorFromView(
  view: EditorView,
): SelectionAnchor | null {
  const { state } = view;
  const { from, to, empty } = state.selection;
  if (empty || to <= from) return null;
  return buildSelectionAnchorFromDoc(state.doc, from, to);
}

export function buildBlockAnchorFromDoc(
  doc: ProseNode,
  blockPos: number,
  node: ProseNode,
): SelectionAnchor | null {
  if (!node || node.isLeaf) return null;
  const from = Math.max(0, Math.min(blockPos + 1, doc.content.size));
  const to = Math.max(
    from,
    Math.min(blockPos + node.nodeSize - 1, doc.content.size),
  );
  if (to <= from) return null;
  return buildSelectionAnchorFromDoc(doc, from, to);
}

function areCommentListsEquivalent(
  a: CommentHighlightInput[],
  b: CommentHighlightInput[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const ca = a[i];
    const cb = b[i];
    if (!ca || !cb) return false;
    if (ca.id !== cb.id || ca.status !== cb.status) return false;
    if ((ca.anchor?.exact ?? "") !== (cb.anchor?.exact ?? "")) return false;
    if (
      Number(ca.anchor?.approxCharOffset ?? 0) !==
      Number(cb.anchor?.approxCharOffset ?? 0)
    ) {
      return false;
    }
  }
  return true;
}

export function createCommentAnchorFeature(controller: CommentAnchorController) {
  let latestComments: CommentHighlightInput[] = [];
  let latestActiveId: string | null = null;
  let boundView: EditorView | null = null;

  const anchorPlugin = $prose(() => {
    return new Plugin<PluginState>({
      key: COMMENT_ANCHOR_KEY,
      state: {
        init: (_config, state) => {
          const computed = computeDecorations(
            state.doc,
            latestComments,
            latestActiveId,
          );
          return {
            comments: latestComments,
            activeCommentId: latestActiveId,
            ...computed,
            pendingUpdates: [],
          };
        },
        apply: (tr, prev, _oldState, newState) => {
          const meta = tr.getMeta(COMMENT_ANCHOR_KEY) as
            | {
                comments: CommentHighlightInput[];
                activeCommentId: string | null;
              }
            | undefined;
          if (meta) {
            latestComments = meta.comments;
            latestActiveId = meta.activeCommentId;
            const computed = computeDecorations(
              newState.doc,
              meta.comments,
              meta.activeCommentId,
            );
            return {
              comments: meta.comments,
              activeCommentId: meta.activeCommentId,
              ...computed,
              pendingUpdates: [],
            };
          }
          if (tr.docChanged) {
            const isUserEdit = tr.getMeta("addToHistory") !== false;
            const nextComments: CommentHighlightInput[] = [];
            const renderedEntries: Array<{
              id: string;
              range: { from: number; to: number };
            }> = [];
            const rangeByCommentId = new Map<string, { from: number; to: number }>();
            const pendingUpdates: CommentAnchorUpdate[] = [];
            let indexedDoc: IndexedDocText | null = null;
            const docSize = newState.doc.content.size;

            for (const item of prev.comments) {
              if (item.status !== "open" || !isLocatableAnchor(item.anchor)) {
                nextComments.push(item);
                continue;
              }

              const prevRange = prev.rangeByCommentId.get(item.id);
              if (prevRange) {
                let mapped = mapProseMirrorRangeThroughStepMaps(
                  prevRange.from,
                  prevRange.to,
                  tr.mapping.maps,
                );
                let anchorSnapshot: SelectionAnchor | null = null;
                if (mapped) {
                  const clampedFrom = Math.max(0, Math.min(mapped.from, docSize));
                  const clampedTo = Math.max(clampedFrom, Math.min(mapped.to, docSize));
                  mapped = { from: clampedFrom, to: clampedTo };
                  // Deleted (or whitespace-only) content collapses to a point
                  anchorSnapshot =
                    (clampedTo > clampedFrom
                      ? buildSelectionAnchorFromDoc(newState.doc, clampedFrom, clampedTo)
                      : null) ??
                    buildCollapsedAnchorFromDoc(newState.doc, clampedFrom);
                }

                if (!mapped || !anchorSnapshot) {
                  if (isUserEdit) {
                    pendingUpdates.push({
                      commentId: item.id,
                      anchor: item.anchor,
                      anchorStatus: "detached",
                    });
                  }
                  nextComments.push(item);
                  continue;
                }

                rangeByCommentId.set(item.id, mapped);
                renderedEntries.push({ id: item.id, range: mapped });

                const nextTrimmed = anchorSnapshot.exact.trim();
                const prevTrimmed = item.anchor.exact.trim();
                const prevStripped = stripMarkdownForAnchorMatch(item.anchor.exact);
                // A collapsed anchor is identified only by its surroundings, so
                // keep them fresh while the text around the point is edited.
                const collapsedContextChanged =
                  !nextTrimmed &&
                  !prevTrimmed &&
                  (anchorSnapshot.prefix.slice(-24) !==
                    String(item.anchor.prefix ?? "").slice(-24) ||
                    anchorSnapshot.suffix.slice(0, 24) !==
                      String(item.anchor.suffix ?? "").slice(0, 24));
                if (
                  isUserEdit &&
                  ((nextTrimmed !== prevTrimmed && nextTrimmed !== prevStripped) ||
                    collapsedContextChanged)
                ) {
                  nextComments.push({ ...item, anchor: anchorSnapshot });
                  pendingUpdates.push({
                    commentId: item.id,
                    anchor: anchorSnapshot,
                    anchorStatus: "attached",
                  });
                } else {
                  nextComments.push(item);
                }
              } else {
                // Previously untracked (e.g. Undo restored deleted selection)
                indexedDoc ??= buildIndexedDocText(newState.doc);
                const recovered = findBestMatchRange(indexedDoc, item.anchor);
                if (recovered) {
                  rangeByCommentId.set(item.id, recovered);
                  renderedEntries.push({ id: item.id, range: recovered });
                  if (isUserEdit) {
                    pendingUpdates.push({
                      commentId: item.id,
                      anchor: item.anchor,
                      anchorStatus: "attached",
                    });
                  }
                }
                nextComments.push(item);
              }
            }

            latestComments = nextComments;
            return {
              comments: nextComments,
              activeCommentId: prev.activeCommentId,
              decorations: DecorationSet.create(
                newState.doc,
                buildCommentDecorations(
                  newState.doc,
                  renderedEntries,
                  prev.activeCommentId,
                ),
              ),
              rangeByCommentId,
              pendingUpdates,
            };
          }
          return prev.pendingUpdates.length > 0
            ? { ...prev, pendingUpdates: [] }
            : prev;
        },
      },
      props: {
        decorations: (state) =>
          COMMENT_ANCHOR_KEY.getState(state)?.decorations ?? DecorationSet.empty,
        handleClick: (_view, _pos, event) => {
          const target = event.target;
          if (!(target instanceof Element)) return false;
          const span = target.closest("[data-comment-id]");
          const commentId = span?.getAttribute("data-comment-id");
          if (commentId) {
            controller.onSelectComment(commentId);
            return false;
          }
          return false;
        },
      },
      view: (editorView) => {
        boundView = editorView;

        const notifySelection = () => {
          if (!controller.onSelectionChange) return;
          if (controller.isReadonly()) {
            controller.onSelectionChange(null);
            return;
          }
          const anchor = buildSelectionAnchorFromView(editorView);
          if (!anchor) {
            controller.onSelectionChange(null);
            return;
          }
          const { from, to } = editorView.state.selection;
          const enclosingCb = findEnclosingCodeBlock(editorView.state.doc, from);
          if (enclosingCb) {
            const startInfo = resolveCodeBlockLineElement(
              editorView,
              enclosingCb,
              from,
            );
            if (startInfo) {
              const endInfo = resolveCodeBlockLineElement(
                editorView,
                enclosingCb,
                to,
              );
              const fallbackRect = startInfo.blockEl.getBoundingClientRect();
              const rawStart = startInfo.lineEl?.getBoundingClientRect();
              const startRect =
                rawStart && (rawStart.height > 0 || rawStart.top > 0)
                  ? rawStart
                  : fallbackRect;
              const rawEnd = endInfo?.lineEl?.getBoundingClientRect();
              const endRect =
                rawEnd && (rawEnd.height > 0 || rawEnd.top > 0)
                  ? rawEnd
                  : startRect;
              controller.onSelectionChange({
                anchor,
                coords: {
                  left: Math.min(startRect.left, endRect.left),
                  right: Math.max(startRect.right, endRect.right),
                  top: Math.min(startRect.top, endRect.top),
                  bottom: Math.max(startRect.bottom, endRect.bottom),
                },
              });
              return;
            }
          }
          try {
            const startCoords = editorView.coordsAtPos(from);
            const endCoords = editorView.coordsAtPos(to);
            controller.onSelectionChange({
              anchor,
              coords: {
                left: Math.min(startCoords.left, endCoords.left),
                right: Math.max(startCoords.right, endCoords.right),
                top: Math.min(startCoords.top, endCoords.top),
                bottom: Math.max(startCoords.bottom, endCoords.bottom),
              },
            });
          } catch {
            controller.onSelectionChange(null);
          }
        };

        interface HoveredBlockInfo {
          pos: number;
          node: ProseNode;
          el: HTMLElement;
        }

        let handleEl: HTMLDivElement | null = null;
        let hoveredBlock: HoveredBlockInfo | null = null;
        let pointerRaf = 0;
        let hideTimer: ReturnType<typeof setTimeout> | null = null;
        let lastPointerY: number | null = null;

        const clearHideTimer = () => {
          if (hideTimer !== null) {
            clearTimeout(hideTimer);
            hideTimer = null;
          }
        };

        const hideHandleNow = () => {
          clearHideTimer();
          hoveredBlock = null;
          if (handleEl) {
            handleEl.dataset.show = "false";
          }
        };

        const scheduleHideHandle = () => {
          clearHideTimer();
          hideTimer = setTimeout(() => {
            hideTimer = null;
            hoveredBlock = null;
            if (handleEl) {
              handleEl.dataset.show = "false";
            }
          }, 140);
        };

        const resolveHoveredBlock = (
          view: EditorView,
          clientY: number,
        ): HoveredBlockInfo | null => {
          if (
            !view.editable ||
            controller.isReadonly() ||
            view.composing ||
            view.dom.dataset.dragging === "true"
          ) {
            return null;
          }
          const editorRect = view.dom.getBoundingClientRect();
          if (clientY < editorRect.top || clientY > editorRect.bottom) {
            return null;
          }
          const x = editorRect.left + editorRect.width / 2;
          const hitEl = view.root.elementFromPoint(x, clientY);
          if (!(hitEl instanceof Element)) {
            return null;
          }
          const hoveredCodeBlockEl = hitEl.closest(".milkdown-code-block");
          if (
            hoveredCodeBlockEl instanceof HTMLElement &&
            view.dom.contains(hoveredCodeBlockEl)
          ) {
            let matchedCodeBlock: HoveredBlockInfo | null = null;
            view.state.doc.descendants((node, pos) => {
              if (matchedCodeBlock) return false;
              if (
                node.type.name === "code_block" &&
                view.nodeDOM(pos) === hoveredCodeBlockEl
              ) {
                if (buildBlockAnchorFromDoc(view.state.doc, pos, node)) {
                  matchedCodeBlock = { pos, node, el: hoveredCodeBlockEl };
                }
                return false;
              }
              return true;
            });
            if (matchedCodeBlock) return matchedCodeBlock;
          }
          try {
            const coordsResult = view.posAtCoords({ left: x, top: clientY });
            if (!coordsResult) return null;
            const doc = view.state.doc;
            let pos = coordsResult.inside;
            if (pos == null || pos < 0) {
              const clamped = Math.max(0, Math.min(coordsResult.pos, doc.content.size));
              const $r = doc.resolve(clamped);
              if ($r.depth < 1) return null;
              pos = $r.before(1);
            }

            let resolvedPos = pos;
            let $pos = doc.resolve(resolvedPos);
            let node = doc.nodeAt(resolvedPos);
            let el = view.nodeDOM(resolvedPos);

            const hasFilteredAncestor = ($p: ReturnType<ProseNode["resolve"]>) => {
              for (let d = $p.depth; d > 0; d -= 1) {
                if (
                  ["table", "blockquote", "math_inline"].includes(
                    $p.node(d).type.name,
                  )
                ) {
                  return true;
                }
              }
              return false;
            };

            const stepUp = (needLookup: boolean) => {
              if ($pos.depth < 1) return;
              const checkDepth = $pos.depth >= 1 && $pos.index($pos.depth) === 0;
              if (!(needLookup || checkDepth)) return;
              const ancestorPos = $pos.before($pos.depth);
              resolvedPos = ancestorPos;
              node = doc.nodeAt(ancestorPos);
              el = view.nodeDOM(ancestorPos);
              $pos = doc.resolve(ancestorPos);
              if ($pos.depth >= 1 && hasFilteredAncestor($pos)) {
                stepUp(true);
              }
            };
            stepUp(hasFilteredAncestor($pos));

            if (!(el instanceof HTMLElement) || !node) return null;
            const nodeRect = el.getBoundingClientRect();
            if (clientY < nodeRect.top - 4 || clientY > nodeRect.bottom + 4) {
              return null;
            }
            if (!buildBlockAnchorFromDoc(doc, resolvedPos, node)) return null;
            return { pos: resolvedPos, node, el };
          } catch {
            return null;
          }
        };

        const positionHandle = (view: EditorView, active: HoveredBlockInfo) => {
          if (!handleEl) return;
          const containerEl = handleEl.parentElement;
          if (!containerEl) return;
          const containerRect = containerEl.getBoundingClientRect();
          const editorRect = view.dom.getBoundingClientRect();
          const domRect = active.el.getBoundingClientRect();
          const handleRect = handleEl.getBoundingClientRect();
          const handleHeight = handleRect.height > 0 ? handleRect.height : 32;

          const style = window.getComputedStyle(active.el);
          const paddingTop = Number.parseInt(style.paddingTop, 10) || 0;
          const paddingBottom = Number.parseInt(style.paddingBottom, 10) || 0;
          const contentHeight = domRect.height - paddingTop - paddingBottom;
          let totalDescendant = 0;
          active.node.descendants((desc) => {
            totalDescendant += desc.childCount;
          });
          const topAlign =
            active.node.type.name !== "heading" &&
            (totalDescendant > 2 || handleHeight < contentHeight);
          const top = topAlign
            ? domRect.top - containerRect.top
            : domRect.top - containerRect.top + (domRect.height - handleHeight) / 2;
          const left = editorRect.right - containerRect.left + 8;

          handleEl.style.left = `${left}px`;
          handleEl.style.top = `${top}px`;
          handleEl.dataset.show = "true";
        };

        const onEditorPointerMove = (event: PointerEvent) => {
          if (event.buttons !== 0) return;
          clearHideTimer();
          lastPointerY = event.clientY;
          if (pointerRaf) return;
          pointerRaf = requestAnimationFrame(() => {
            pointerRaf = 0;
            if (!boundView || lastPointerY === null) return;
            const resolved = resolveHoveredBlock(boundView, lastPointerY);
            if (!resolved) {
              hideHandleNow();
              return;
            }
            hoveredBlock = resolved;
            positionHandle(boundView, resolved);
          });
        };

        const onEditorPointerLeave = (event: PointerEvent) => {
          lastPointerY = null;
          if (
            handleEl &&
            event.relatedTarget instanceof Node &&
            handleEl.contains(event.relatedTarget)
          ) {
            return;
          }
          scheduleHideHandle();
        };

        const onHandlePointerEnter = () => {
          clearHideTimer();
        };

        const onHandlePointerLeave = (event: PointerEvent) => {
          if (
            boundView &&
            event.relatedTarget instanceof Node &&
            boundView.dom.contains(event.relatedTarget)
          ) {
            return;
          }
          scheduleHideHandle();
        };

        const onEditorHideEvent = () => {
          lastPointerY = null;
          hideHandleNow();
        };

        const onButtonPointerDown = (event: PointerEvent) => {
          event.preventDefault();
          event.stopPropagation();
        };

        const onButtonClick = (event: MouseEvent) => {
          event.preventDefault();
          event.stopPropagation();
          if (!boundView || !hoveredBlock || controller.isReadonly()) return;
          const doc = boundView.state.doc;
          const liveNode = doc.nodeAt(hoveredBlock.pos);
          if (!liveNode || liveNode.type !== hoveredBlock.node.type) {
            hideHandleNow();
            return;
          }
          const anchor = buildBlockAnchorFromDoc(doc, hoveredBlock.pos, liveNode);
          if (!anchor) {
            hideHandleNow();
            return;
          }
          const viewportTop = hoveredBlock.el.getBoundingClientRect().top;
          hideHandleNow();
          controller.onCreateBlockComment?.(anchor, viewportTop);
        };

        let commentBtnEl: HTMLButtonElement | null = null;
        if (controller.onCreateBlockComment) {
          handleEl = document.createElement("div");
          handleEl.className = "studio-block-comment-handle";
          handleEl.dataset.show = "false";
          commentBtnEl = document.createElement("button");
          commentBtnEl.type = "button";
          commentBtnEl.className = "operation-item";
          commentBtnEl.title = "针对该段添加批注";
          commentBtnEl.setAttribute("aria-label", "针对该段添加批注");
          commentBtnEl.innerHTML = STUDIO_COMMENT_ICON_SVG;
          handleEl.appendChild(commentBtnEl);

          const hostParent = editorView.dom.parentElement ?? document.body;
          hostParent.appendChild(handleEl);

          editorView.dom.addEventListener("pointermove", onEditorPointerMove);
          editorView.dom.addEventListener("pointerleave", onEditorPointerLeave);
          editorView.dom.addEventListener("keydown", onEditorHideEvent);
          editorView.dom.addEventListener("dragstart", onEditorHideEvent);
          handleEl.addEventListener("pointerenter", onHandlePointerEnter);
          handleEl.addEventListener("pointerleave", onHandlePointerLeave);
          commentBtnEl.addEventListener("pointerdown", onButtonPointerDown);
          commentBtnEl.addEventListener("click", onButtonClick);
        }

        const onCodeBlockClick = (event: MouseEvent) => {
          const target = event.target;
          if (!(target instanceof Element)) return;
          const cbEl = target.closest(
            ".milkdown-code-block[data-code-comment-ids]",
          );
          if (!cbEl) return;
          const ids = (cbEl.getAttribute("data-code-comment-ids") ?? "")
            .split(/\s+/)
            .filter((id) => id && id !== "__pending_selection__");
          if (
            ids.length > 0 &&
            (!latestActiveId || !ids.includes(latestActiveId))
          ) {
            controller.onSelectComment(ids[0]!);
          }
        };
        editorView.dom.addEventListener("click", onCodeBlockClick);

        controller.setActionsCallback?.({
          refreshHighlights: (comments, activeCommentId) => {
            latestComments = comments;
            latestActiveId = activeCommentId;
            if (!boundView) return;
            const current = COMMENT_ANCHOR_KEY.getState(boundView.state);
            if (
              current &&
              current.activeCommentId === activeCommentId &&
              areCommentListsEquivalent(current.comments, comments)
            ) {
              return;
            }
            const tr = boundView.state.tr
              .setMeta(COMMENT_ANCHOR_KEY, {
                comments,
                activeCommentId,
              })
              .setMeta("addToHistory", false);
            boundView.dispatch(tr);
          },
          scrollToComment: (commentId) => {
            if (!boundView) return false;
            const pluginState = COMMENT_ANCHOR_KEY.getState(boundView.state);
            const range = pluginState?.rangeByCommentId.get(commentId);
            if (!range) return false;
            try {
              const tr = boundView.state.tr
                .setSelection(
                  TextSelection.create(boundView.state.doc, range.from, range.to),
                )
                .setMeta("addToHistory", false);
              boundView.dispatch(tr);
            } catch {
              // Selection may not map directly into an uninitialized NodeView
            }
            const cb = findEnclosingCodeBlock(boundView.state.doc, range.from);
            if (cb) {
              const resolved = resolveCodeBlockLineElement(
                boundView,
                cb,
                range.from,
              );
              const scrollTarget = resolved?.lineEl ?? resolved?.blockEl ?? null;
              scrollTarget?.scrollIntoView({
                block: "center",
                behavior: "smooth",
              });
              return true;
            }
            try {
              const dom = boundView.domAtPos(range.from).node;
              const el =
                dom instanceof Element ? dom : dom.parentElement ?? null;
              el?.scrollIntoView({ block: "center", behavior: "smooth" });
            } catch {
              // Ignore DOM positioning edge cases
            }
            return true;
          },
          getCurrentSelectionAnchor: () =>
            boundView ? buildSelectionAnchorFromView(boundView) : null,
        });

        return {
          update: (view, prevState) => {
            boundView = view;
            const nextPluginState = COMMENT_ANCHOR_KEY.getState(view.state);
            const prevPluginState = COMMENT_ANCHOR_KEY.getState(prevState);
            if (
              nextPluginState &&
              nextPluginState.pendingUpdates.length > 0 &&
              nextPluginState.pendingUpdates !== prevPluginState?.pendingUpdates
            ) {
              controller.onAnchorsChanged?.(nextPluginState.pendingUpdates);
            }
            if (!view.editable || controller.isReadonly() || view.state.doc !== prevState.doc) {
              hideHandleNow();
            }
            if (
              !view.state.selection.eq(prevState.selection) ||
              view.state.doc !== prevState.doc
            ) {
              notifySelection();
            }
          },
          destroy: () => {
            if (pointerRaf) {
              cancelAnimationFrame(pointerRaf);
              pointerRaf = 0;
            }
            clearHideTimer();
            editorView.dom.removeEventListener("click", onCodeBlockClick);
            editorView.dom.removeEventListener("pointermove", onEditorPointerMove);
            editorView.dom.removeEventListener("pointerleave", onEditorPointerLeave);
            editorView.dom.removeEventListener("keydown", onEditorHideEvent);
            editorView.dom.removeEventListener("dragstart", onEditorHideEvent);
            if (handleEl) {
              handleEl.removeEventListener("pointerenter", onHandlePointerEnter);
              handleEl.removeEventListener("pointerleave", onHandlePointerLeave);
              commentBtnEl?.removeEventListener("pointerdown", onButtonPointerDown);
              commentBtnEl?.removeEventListener("click", onButtonClick);
              handleEl.remove();
              handleEl = null;
            }
            boundView = null;
            controller.onSelectionChange?.(null);
          },
        };
      },
    });
  });

  return (editor: Editor) => {
    editor.use(anchorPlugin);
  };
}
