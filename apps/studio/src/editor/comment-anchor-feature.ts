import { editorViewCtx, type Editor } from "@milkdown/kit/core";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, TextSelection } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { t } from "../i18n";
import type { SelectionAnchor } from "../types/studio";
import {
  consumeActivePasteClipboardMeta,
  STUDIO_CLIPBOARD_COPY_ID_META,
} from "./clipboard-feature";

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

export interface PendingCutAnchorMove {
  anchor: SelectionAnchor;
  relCharOffset: number;
  cutPlainText: string;
  copyId: string | null;
}

export interface RelocatedAnchorOrigin {
  collapsedPos: number;
  cutMove: PendingCutAnchorMove;
}

export interface CommentAnchorPluginState {
  comments: CommentHighlightInput[];
  activeCommentId: string | null;
  decorations: DecorationSet;
  rangeByCommentId: Map<string, { from: number; to: number }>;
  preCollapseAnchorById: Map<string, SelectionAnchor>;
  pendingCutMovesById: Map<string, PendingCutAnchorMove>;
  relocatedOriginById: Map<string, RelocatedAnchorOrigin>;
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

export const COMMENT_ANCHOR_KEY = new PluginKey<CommentAnchorPluginState>(
  "STUDIO_COMMENT_ANCHOR",
);

interface IndexedDocText {
  text: string;
  /** Maps character index `i` in `text` -> ProseMirror doc position. */
  pmPos: number[];
}

function serializeLeafNodeForAnchor(node: ProseNode): string {
  const name = node.type.name;
  if (name === "math_inline") {
    const val = String(node.attrs?.value ?? "").trim();
    return val ? `$${val}$` : "";
  }
  if (name === "citation") {
    const raw = String(node.attrs?.raw ?? "").trim();
    return raw ? `[${raw}]` : "";
  }
  if (name === "image-block") {
    const src = String(node.attrs?.src ?? "").trim();
    if (!src) return "";
    const altAttr = node.attrs?.alt;
    const ratioNum = Number(node.attrs?.ratio ?? 1);
    const writtenRatio =
      Number.isFinite(ratioNum) && ratioNum > 0 ? ratioNum.toFixed(2) : "1.00";
    let altPart = "";
    if (altAttr === null || altAttr === undefined) {
      altPart = writtenRatio !== "1.00" ? writtenRatio : "";
    } else {
      const rawAlt = String(altAttr);
      altPart = writtenRatio !== "1.00" ? `${rawAlt}|${writtenRatio}` : rawAlt;
    }
    const caption = String(node.attrs?.caption ?? "").trim();
    const titlePart = caption ? ` "${caption.replace(/"/g, '\\"')}"` : "";
    return `![${altPart}](${src}${titlePart})`;
  }
  if (name === "image") {
    const src = String(node.attrs?.src ?? "").trim();
    if (!src) return "";
    const alt = String(node.attrs?.alt ?? "");
    const title = String(node.attrs?.title ?? "").trim();
    return title
      ? `![${alt}](${src} "${title.replace(/"/g, '\\"')}")`
      : `![${alt}](${src})`;
  }
  return "";
}

function extractSingleImageSrc(exact: string): string | null {
  const trimmed = String(exact ?? "").trim();
  if (!trimmed || trimmed.includes("\n")) return null;
  const mdMatch =
    /^!\[(?:\\.|[^\]])*\]\(\s*(?:<([^>\n]+)>|([^\s)]+(?:\([^()\n]*\)[^\s)]*)*))(?:\s+(?:"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|\([^()\n]*\)))?\s*\)$/.exec(
      trimmed,
    );
  if (mdMatch) {
    return (mdMatch[1] ?? mdMatch[2] ?? "").trim() || null;
  }
  const htmlMatch =
    /^<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>$/i.exec(
      trimmed,
    );
  if (htmlMatch) {
    return (htmlMatch[1] ?? htmlMatch[2] ?? htmlMatch[3] ?? "").trim() || null;
  }
  return null;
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
    if (node.isLeaf && !node.isText) {
      const leafText = serializeLeafNodeForAnchor(node);
      if (leafText) {
        if (node.isBlock && pos > 0 && text.length > 0 && !text.endsWith("\n")) {
          text += "\n";
          pmPos.push(pos);
        }
        for (let i = 0; i < leafText.length; i += 1) {
          text += leafText[i];
          pmPos.push(pos);
        }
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
    .filter(
      (line) =>
        !/^\s*(?:```+|~~~+)[^\n]*$/.test(line) &&
        !/^\s*\$\$\s*$/.test(line) &&
        !/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/.test(line) &&
        !/^\s*\|\s*:?-{2,}:?\s*\|\s*$/.test(line),
    )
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
        .replace(
          /\\([\\`*_{}[\]()#+\-.!&<>~|$])|[*_`~$]|(\|)/g,
          (_m, escaped, pipe) => escaped ?? (pipe ? " " : ""),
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

  const attemptSearch = (usePrefix: string, useSuffix: string) => {
    for (const len of [64, 24, 8]) {
      const pTail = usePrefix.slice(-len).trimStart();
      const sHead = useSuffix.slice(0, len).trimEnd();
      let best: { idx: number; score: number; viaPrefix: boolean } | null = null;
      const consider = (idx: number, viaPrefix: boolean) => {
        let score = 0;
        if (
          pTail &&
          text.slice(Math.max(0, idx - pTail.length), idx) === pTail
        ) {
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
  };

  return (
    attemptSearch(prefix, suffix) ??
    attemptSearch(prefix.replace(/\n+$/, ""), suffix.replace(/^\n+/, ""))
  );
}

/**
 * Encode adjacent UTF-16 code-unit pairs as 32-bit integers to avoid substring allocations.
 */
function buildBigramCodeCounts(str: string): Map<number, number> {
  const counts = new Map<number, number>();
  for (let i = 0; i < str.length - 1; i += 1) {
    const code = (str.charCodeAt(i) << 16) | str.charCodeAt(i + 1);
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  return counts;
}

function diceRangeAgainstNeedleMap(
  hay: string,
  start: number,
  end: number,
  needleLen: number,
  needleMap: Map<number, number>,
): number {
  const len = end - start;
  if (needleLen < 2 || len < 2) return 0;
  const candCounts = new Map<number, number>();
  let overlap = 0;
  for (let i = start; i < end - 1; i += 1) {
    const code = (hay.charCodeAt(i) << 16) | hay.charCodeAt(i + 1);
    const targetCount = needleMap.get(code) ?? 0;
    if (targetCount === 0) continue;
    const nextCount = (candCounts.get(code) ?? 0) + 1;
    candCounts.set(code, nextCount);
    if (nextCount <= targetCount) overlap += 1;
  }
  const total = needleLen - 1 + (len - 1);
  return total > 0 ? (2 * overlap) / total : 0;
}

function boundedLevenshteinDistance(a: string, b: string): number {
  const n = a.length;
  const m = b.length;
  let prev = new Int32Array(m + 1);
  let curr = new Int32Array(m + 1);
  for (let j = 0; j <= m; j += 1) prev[j] = j;
  for (let i = 1; i <= n; i += 1) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= m; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const del = (prev[j] ?? 0) + 1;
      const ins = (curr[j - 1] ?? 0) + 1;
      const sub = (prev[j - 1] ?? 0) + cost;
      curr[j] = Math.min(del, ins, sub);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[m] ?? Math.max(n, m);
}

function computeProseFuzzyContextAdjustment(
  hay: string,
  sIdx: number,
  eIdx: number,
  cleanPrefix: string,
  cleanSuffix: string,
  origPos: number,
  approx: number,
): number {
  let ctxBonus = 0;
  if (cleanPrefix) {
    const pTail = cleanPrefix.slice(-16);
    const actualBefore = hay
      .slice(Math.max(0, sIdx - pTail.length - 1), sIdx)
      .trimEnd();
    if (
      pTail &&
      actualBefore.endsWith(pTail.slice(-Math.min(8, pTail.length)))
    ) {
      ctxBonus += 0.04;
    }
  }
  if (cleanSuffix) {
    const sHead = cleanSuffix.slice(0, 16);
    const actualAfter = hay.slice(eIdx, eIdx + sHead.length + 1).trimStart();
    if (
      sHead &&
      actualAfter.startsWith(sHead.slice(0, Math.min(8, sHead.length)))
    ) {
      ctxBonus += 0.04;
    }
  }
  return ctxBonus - Math.abs(origPos - approx) * 0.00001;
}

const MAX_PROSE_FUZZY_BOUNDARIES = 48;
const MAX_PROSE_FUZZY_HINT_BOUNDARIES = 20;

function addProseSnippetBoundaryHits(
  regionStr: string,
  regionStart: number,
  snippet: string,
  maxHits: number,
  targetSet: Set<number>,
  offsetAdd: number,
  fromEnd = false,
): number {
  if (!snippet || targetSet.size >= MAX_PROSE_FUZZY_HINT_BOUNDARIES) return 0;
  let added = 0;
  if (!fromEnd) {
    let fromIdx = 0;
    while (added < maxHits && targetSet.size < MAX_PROSE_FUZZY_HINT_BOUNDARIES) {
      const hit = regionStr.indexOf(snippet, fromIdx);
      if (hit < 0) break;
      targetSet.add(regionStart + hit + offsetAdd);
      added += 1;
      fromIdx = hit + 1;
    }
  } else {
    let fromIdx = regionStr.length;
    while (
      added < maxHits &&
      targetSet.size < MAX_PROSE_FUZZY_HINT_BOUNDARIES &&
      fromIdx >= 0
    ) {
      const hit = regionStr.lastIndexOf(snippet, fromIdx);
      if (hit < 0) break;
      targetSet.add(regionStart + hit + offsetAdd);
      added += 1;
      fromIdx = hit - 1;
    }
  }
  return added;
}

function mergeProseBoundedBoundaries(
  prioritySet: Set<number>,
  structSet: Set<number>,
  regionStart: number,
  regionEnd: number,
): number[] {
  const out = new Set<number>(prioritySet);
  const remainingBudget = Math.max(0, MAX_PROSE_FUZZY_BOUNDARIES - out.size);
  if (remainingBudget > 0 && structSet.size > 0) {
    const structArr = [...structSet]
      .filter((p) => !out.has(p))
      .sort((a, b) => a - b);
    if (structArr.length <= remainingBudget) {
      for (const p of structArr) out.add(p);
    } else {
      const step = structArr.length / remainingBudget;
      for (let k = 0; k < remainingBudget; k += 1) {
        const val =
          structArr[Math.min(structArr.length - 1, Math.floor(k * step))];
        if (val !== undefined) out.add(val);
      }
    }
  }
  // Sparse stride fallback for long punctuation-free CJK stretches so Stage 2 polish can land
  if (out.size < 12 && regionEnd - regionStart >= 16) {
    const targetCount = 16 - out.size;
    const span = regionEnd - regionStart;
    for (let k = 1; k <= targetCount; k += 1) {
      out.add(regionStart + Math.round((span * k) / (targetCount + 1)));
    }
  }
  return [...out].sort((a, b) => a - b);
}

function collectFuzzyBoundaries(
  hay: string,
  regionStart: number,
  regionEnd: number,
  needle: string,
  cleanPrefix: string,
  cleanSuffix: string,
): { starts: number[]; ends: number[] } {
  const regionStr = hay.slice(regionStart, regionEnd);
  const priorityStarts = new Set<number>([regionStart]);
  const priorityEnds = new Set<number>([regionEnd]);

  for (const len of [6, 3, 2]) {
    if (needle.length >= len) {
      addProseSnippetBoundaryHits(
        regionStr,
        regionStart,
        needle.slice(0, len),
        3,
        priorityStarts,
        0,
        false,
      );
      addProseSnippetBoundaryHits(
        regionStr,
        regionStart,
        needle.slice(-len),
        3,
        priorityEnds,
        len,
        true,
      );
    }
  }
  for (const len of [8, 4]) {
    if (cleanPrefix.length >= len) {
      addProseSnippetBoundaryHits(
        regionStr,
        regionStart,
        cleanPrefix.slice(-len),
        2,
        priorityStarts,
        len,
        false,
      );
      addProseSnippetBoundaryHits(
        regionStr,
        regionStart,
        cleanPrefix.slice(-len),
        2,
        priorityStarts,
        len,
        true,
      );
    }
    if (cleanSuffix.length >= len) {
      addProseSnippetBoundaryHits(
        regionStr,
        regionStart,
        cleanSuffix.slice(0, len),
        2,
        priorityEnds,
        0,
        false,
      );
      addProseSnippetBoundaryHits(
        regionStr,
        regionStart,
        cleanSuffix.slice(0, len),
        2,
        priorityEnds,
        0,
        true,
      );
    }
  }

  const structStarts = new Set<number>();
  const structEnds = new Set<number>();
  for (let i = regionStart; i < regionEnd; i += 1) {
    const ch = hay[i] ?? "";
    if (/[\s.,;:!?，。；：！？、'"()（）[\]【】]/.test(ch)) {
      if (i > regionStart) structEnds.add(i);
      if (i + 1 < regionEnd) structStarts.add(i + 1);
      if (i + 1 <= regionEnd) structEnds.add(i + 1);
    }
  }

  return {
    starts: mergeProseBoundedBoundaries(
      priorityStarts,
      structStarts,
      regionStart,
      regionEnd,
    ),
    ends: mergeProseBoundedBoundaries(
      priorityEnds,
      structEnds,
      regionStart,
      regionEnd,
    ),
  };
}

function findFuzzyRangeInProseDoc(
  indexed: IndexedDocText,
  needle: string,
  prefix: string,
  suffix: string,
  approx: number,
  precomputedNormalized: { normalized: string; origIndexMap: number[] } | null = null,
): { from: number; to: number } | null {
  const { normalized: hay, origIndexMap } =
    precomputedNormalized ?? normalizeIndexedTextWithMap(indexed.text);
  if (needle.length < 6 || hay.length < 6) return null;

  let searchStart = 0;
  let searchEnd = hay.length;
  if (hay.length > 60_000) {
    let approxNorm = Math.round(
      (approx / Math.max(1, indexed.text.length)) * hay.length,
    );
    for (let k = 0; k < origIndexMap.length; k += 1) {
      if ((origIndexMap[k] ?? 0) >= approx) {
        approxNorm = k;
        break;
      }
    }
    searchStart = Math.max(0, approxNorm - 15_000);
    searchEnd = Math.min(hay.length, approxNorm + 15_000);
  }

  const needleMap = buildBigramCodeCounts(needle);
  if (needleMap.size === 0) return null;

  const winLen = Math.max(needle.length, Math.round(needle.length * 1.35) + 8);
  const stride = Math.max(4, Math.floor(needle.length / 4));
  const seeds: Array<{ start: number; end: number; score: number }> = [];
  for (let pos = searchStart; pos < searchEnd; pos += stride) {
    const end = Math.min(searchEnd, pos + winLen);
    if (end - pos < Math.max(4, Math.floor(needle.length * 0.45))) break;
    let hits = 0;
    for (let j = pos; j < end - 1; j += 1) {
      const code = (hay.charCodeAt(j) << 16) | hay.charCodeAt(j + 1);
      if (needleMap.has(code)) hits += 1;
    }
    const containment = hits / needleMap.size;
    if (containment >= 0.35) {
      seeds.push({ start: pos, end, score: containment });
    }
    if (end === searchEnd) break;
  }

  if (seeds.length === 0) return null;
  seeds.sort((a, b) => b.score - a.score);
  const topSeeds: Array<{ start: number; end: number; score: number }> = [];
  for (const seed of seeds) {
    if (
      topSeeds.some(
        (s) =>
          Math.abs(s.start - seed.start) <
          Math.max(8, Math.floor(needle.length / 2)),
      )
    ) {
      continue;
    }
    topSeeds.push(seed);
    if (topSeeds.length >= 6) break;
  }

  const cleanPrefix = prefix ? stripMarkdownForAnchorMatch(prefix) : "";
  const cleanSuffix = suffix ? stripMarkdownForAnchorMatch(suffix) : "";
  const minCandLen = Math.max(4, Math.floor(needle.length * 0.55));
  const maxCandLen = Math.max(
    needle.length + 12,
    Math.ceil(needle.length * 1.75),
  );

  // Stage 1: monotonic incremental Dice scan over bounded candidate boundaries
  const coarseCandidates: Array<{
    start: number;
    end: number;
    totalScore: number;
  }> = [];
  const seenPairs = new Set<string>();

  for (const seed of topSeeds) {
    const regStart = Math.max(searchStart, seed.start - 18);
    const regEnd = Math.min(searchEnd, seed.end + 18);
    const { starts, ends } = collectFuzzyBoundaries(
      hay,
      regStart,
      regEnd,
      needle,
      cleanPrefix,
      cleanSuffix,
    );

    for (const sIdx of starts) {
      if ((hay[sIdx] ?? "") === " ") continue;
      const candCounts = new Map<number, number>();
      let overlap = 0;
      let cursor = sIdx;

      for (const eIdx of ends) {
        const len = eIdx - sIdx;
        if (len < minCandLen) continue;
        if (len > maxCandLen) break;

        while (cursor < eIdx - 1) {
          const code =
            (hay.charCodeAt(cursor) << 16) | hay.charCodeAt(cursor + 1);
          const targetCount = needleMap.get(code) ?? 0;
          if (targetCount > 0) {
            const nextCount = (candCounts.get(code) ?? 0) + 1;
            candCounts.set(code, nextCount);
            if (nextCount <= targetCount) overlap += 1;
          }
          cursor += 1;
        }

        if ((hay[eIdx - 1] ?? "") === " ") continue;
        const pairKey = `${sIdx}:${eIdx}`;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);

        const totalBigrams = needle.length - 1 + (len - 1);
        const dice = totalBigrams > 0 ? (2 * overlap) / totalBigrams : 0;
        if (dice < 0.45) continue;

        const totalScore =
          dice +
          computeProseFuzzyContextAdjustment(
            hay,
            sIdx,
            eIdx,
            cleanPrefix,
            cleanSuffix,
            origIndexMap[sIdx] ?? sIdx,
            approx,
          );
        coarseCandidates.push({ start: sIdx, end: eIdx, totalScore });
      }
    }
  }

  if (coarseCandidates.length === 0) return null;
  coarseCandidates.sort((a, b) => b.totalScore - a.totalScore);
  const topCoarse = coarseCandidates.slice(0, 12);

  // Stage 2: coordinate-descent character boundary polish on top 3 coarse spans
  const finalistMap = new Map<string, { start: number; end: number }>();
  for (const cand of topCoarse) {
    finalistMap.set(`${cand.start}:${cand.end}`, {
      start: cand.start,
      end: cand.end,
    });
  }

  const polishRadius = needle.length > 300 ? 10 : 12;
  for (const seed of topCoarse.slice(0, 3)) {
    let sBest = seed.start;
    let bestStartScore = -Infinity;
    const sMin = Math.max(searchStart, seed.start - polishRadius);
    const sMax = Math.min(seed.end - minCandLen, seed.start + polishRadius);
    for (let s = sMin; s <= sMax; s += 1) {
      if ((hay[s] ?? "") === " " || seed.end - s > maxCandLen) continue;
      const dice = diceRangeAgainstNeedleMap(
        hay,
        s,
        seed.end,
        needle.length,
        needleMap,
      );
      const score =
        dice +
        computeProseFuzzyContextAdjustment(
          hay,
          s,
          seed.end,
          cleanPrefix,
          cleanSuffix,
          origIndexMap[s] ?? s,
          approx,
        );
      if (score > bestStartScore) {
        bestStartScore = score;
        sBest = s;
      }
    }

    let eBest = seed.end;
    let bestEndScore = -Infinity;
    const eMin = Math.max(sBest + minCandLen, seed.end - polishRadius);
    const eMax = Math.min(searchEnd, seed.end + polishRadius);
    const origStart = origIndexMap[sBest] ?? sBest;
    for (let e = eMin; e <= eMax; e += 1) {
      if ((hay[e - 1] ?? "") === " " || e - sBest > maxCandLen) continue;
      const dice = diceRangeAgainstNeedleMap(
        hay,
        sBest,
        e,
        needle.length,
        needleMap,
      );
      const score =
        dice +
        computeProseFuzzyContextAdjustment(
          hay,
          sBest,
          e,
          cleanPrefix,
          cleanSuffix,
          origStart,
          approx,
        );
      if (score > bestEndScore) {
        bestEndScore = score;
        eBest = e;
      }
    }
    finalistMap.set(`${sBest}:${eBest}`, { start: sBest, end: eBest });
  }

  // Stage 3: final ranking with bounded Levenshtein strictly on short finalists
  let best: { start: number; end: number; totalScore: number } | null = null;
  for (const { start: sIdx, end: eIdx } of finalistMap.values()) {
    const dice = diceRangeAgainstNeedleMap(
      hay,
      sIdx,
      eIdx,
      needle.length,
      needleMap,
    );
    if (dice < 0.45) continue;
    const maxLen = Math.max(needle.length, eIdx - sIdx);
    const sim =
      maxLen <= 320
        ? 0.45 * dice +
          0.55 *
            (1 -
              boundedLevenshteinDistance(needle, hay.slice(sIdx, eIdx)) /
                maxLen)
        : dice;
    if (sim < 0.72) continue;

    const totalScore =
      sim +
      computeProseFuzzyContextAdjustment(
        hay,
        sIdx,
        eIdx,
        cleanPrefix,
        cleanSuffix,
        origIndexMap[sIdx] ?? sIdx,
        approx,
      );
    if (!best || totalScore > best.totalScore) {
      best = { start: sIdx, end: eIdx, totalScore };
    }
  }

  if (!best) return null;
  const startIndexedPos = origIndexMap[best.start];
  const endIndexedPos = origIndexMap[best.end - 1];
  if (startIndexedPos === undefined || endIndexedPos === undefined) return null;
  const from = indexed.pmPos[startIndexedPos];
  const lastCharPos = indexed.pmPos[endIndexedPos];
  if (from === undefined || lastCharPos === undefined) return null;
  const to = lastCharPos + 1;
  return to > from ? { from, to } : null;
}

function matchesProseBlockHint(
  blockNorm: string,
  hintNorm: string,
  side: "before" | "after",
): boolean {
  if (!hintNorm || hintNorm.length < 6 || !blockNorm) return false;
  if (blockNorm === hintNorm) return true;
  if (side === "before") {
    const tail = hintNorm.slice(-36);
    return blockNorm.endsWith(tail) || blockNorm.includes(tail);
  }
  const head = hintNorm.slice(0, 36);
  return blockNorm.startsWith(head) || blockNorm.includes(head);
}

function findProseBlockContextFallback(
  doc: ProseNode,
  anchor: SelectionAnchor,
  totalIndexedLen: number,
): { from: number; to: number } | null {
  const leafTextFn = (leaf: ProseNode) => serializeLeafNodeForAnchor(leaf) || " ";
  const blocks: Array<{
    from: number;
    to: number;
    charStart: number;
    norm: string;
  }> = [];
  let pos = 0;
  let charCursor = 0;

  for (let i = 0; i < doc.childCount; i += 1) {
    const child = doc.child(i);
    const childEnd = pos + child.nodeSize;
    const raw = doc
      .textBetween(pos, childEnd, "\n", leafTextFn)
      .trim();
    if (raw) {
      const innerFrom = child.isLeaf ? pos : pos + 1;
      const innerTo = child.isLeaf ? childEnd : Math.max(innerFrom, childEnd - 1);
      blocks.push({
        from: innerFrom,
        to: innerTo,
        charStart: charCursor,
        norm: stripMarkdownForAnchorMatch(raw),
      });
      charCursor += raw.length + 1;
    }
    pos = childEnd;
  }

  if (blocks.length === 0) return null;

  const wantBefore = stripMarkdownForAnchorMatch(anchor.blockBefore ?? "");
  const wantAfter = stripMarkdownForAnchorMatch(anchor.blockAfter ?? "");
  const beforeEmpty = anchor.blockBefore === "";
  const afterEmpty = anchor.blockAfter === "";
  const approx = Number(anchor.approxCharOffset ?? 0);
  const docRatio =
    typeof anchor.docRatio === "number" && Number.isFinite(anchor.docRatio)
      ? anchor.docRatio
      : totalIndexedLen > 0
        ? approx / totalIndexedLen
        : 0;
  const normTotal = Math.max(1, charCursor);

  if (wantBefore.length >= 6 && wantAfter.length >= 6) {
    let best: { from: number; to: number; dist: number } | null = null;
    for (let i = 0; i < blocks.length; i += 1) {
      const bBefore = blocks[i];
      if (!bBefore || !matchesProseBlockHint(bBefore.norm, wantBefore, "before")) {
        continue;
      }
      for (let j = i + 2; j <= Math.min(blocks.length - 1, i + 5); j += 1) {
        const bAfter = blocks[j];
        if (!bAfter || !matchesProseBlockHint(bAfter.norm, wantAfter, "after")) {
          continue;
        }
        const firstMid = blocks[i + 1];
        const lastMid = blocks[j - 1];
        if (!firstMid || !lastMid || lastMid.to <= firstMid.from) continue;
        if (lastMid.to - firstMid.from > 2400) continue;
        const candRatio = firstMid.charStart / normTotal;
        const dist =
          Math.abs(firstMid.charStart - approx) +
          Math.abs(candRatio - docRatio) * 500;
        if (!best || dist < best.dist) {
          best = { from: firstMid.from, to: lastMid.to, dist };
        }
      }
    }
    if (best) return { from: best.from, to: best.to };
  }

  if (beforeEmpty && wantAfter.length >= 6 && docRatio <= 0.25) {
    for (let j = 1; j <= Math.min(blocks.length - 1, 2); j += 1) {
      const bAfter = blocks[j];
      const firstBlock = blocks[0];
      const lastMid = blocks[j - 1];
      if (
        bAfter &&
        firstBlock &&
        lastMid &&
        matchesProseBlockHint(bAfter.norm, wantAfter, "after") &&
        lastMid.to > firstBlock.from &&
        lastMid.to - firstBlock.from <= 2400
      ) {
        return { from: firstBlock.from, to: lastMid.to };
      }
    }
  }

  if (afterEmpty && wantBefore.length >= 6 && docRatio >= 0.75) {
    const startIdx = Math.max(0, blocks.length - 3);
    for (let i = blocks.length - 2; i >= startIdx; i -= 1) {
      const bBefore = blocks[i];
      const firstMid = blocks[i + 1];
      const lastBlock = blocks[blocks.length - 1];
      if (
        bBefore &&
        firstMid &&
        lastBlock &&
        matchesProseBlockHint(bBefore.norm, wantBefore, "before") &&
        lastBlock.to > firstMid.from &&
        lastBlock.to - firstMid.from <= 2400
      ) {
        return { from: firstMid.from, to: lastBlock.to };
      }
    }
  }

  return null;
}

function findBestMatchRange(
  indexed: IndexedDocText,
  anchor: SelectionAnchor,
  doc?: ProseNode,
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
  let normalizedDoc: { normalized: string; origIndexMap: number[] } | null =
    null;
  if (needle) {
    normalizedDoc = normalizeIndexedTextWithMap(indexed.text);
    const { normalized, origIndexMap } = normalizedDoc;
    const normMatches: number[] = [];
    let normIdx = normalized.indexOf(needle);
    while (normIdx >= 0) {
      normMatches.push(normIdx);
      normIdx = normalized.indexOf(needle, normIdx + Math.max(1, needle.length));
    }
    if (normMatches.length > 0) {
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
      if (startIndexedPos !== undefined && endIndexedPos !== undefined) {
        const from = indexed.pmPos[startIndexedPos];
        const lastCharPos = indexed.pmPos[endIndexedPos];
        if (from !== undefined && lastCharPos !== undefined) {
          const to = lastCharPos + 1;
          if (to > from) return { from, to };
        }
      }
    }
  }

  // Tier 4 fallback: match standalone image anchors by image `src` even when resize ratio or caption changed
  const targetImgSrc = extractSingleImageSrc(exact);
  if (targetImgSrc) {
    const escapedSrc = targetImgSrc.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const imgRe = new RegExp(
      `!\\[(?:\\\\.|[^\\]])*\\]\\(\\s*(?:<${escapedSrc}>|${escapedSrc}(?=\\s|\\)))(?:\\s+(?:"(?:\\\\.|[^"])*"|'(?:\\\\.|[^'])*'|\\([^()\\n]*\\)))?\\s*\\)`,
      "g",
    );
    const imgCandidates: Array<{ start: number; end: number }> = [];
    let m: RegExpExecArray | null;
    while ((m = imgRe.exec(indexed.text)) !== null) {
      if (m[0]) {
        imgCandidates.push({ start: m.index, end: m.index + m[0].length });
      }
    }
    if (imgCandidates.length > 0) {
      let best = imgCandidates[0]!;
      let bestDist = Math.abs(best.start - approx);
      for (const cand of imgCandidates.slice(1)) {
        const dist = Math.abs(cand.start - approx);
        if (dist < bestDist) {
          bestDist = dist;
          best = cand;
        }
      }
      const from = indexed.pmPos[best.start];
      const lastCharPos = indexed.pmPos[best.end - 1];
      if (from !== undefined && lastCharPos !== undefined) {
        const to = lastCharPos + 1;
        if (to > from) return { from, to };
      }
    }
  }

  // Tier 5: fuzzy quote recovery when phrasing was locally edited or moved
  if (needle.length >= 6 && !targetImgSrc) {
    const fuzzy = findFuzzyRangeInProseDoc(
      indexed,
      needle,
      String(anchor.prefix ?? ""),
      String(anchor.suffix ?? ""),
      approx,
      normalizedDoc,
    );
    if (fuzzy) return fuzzy;
  }

  // Tier 6: structural block-context soft fallback when a whole paragraph was rewritten
  if (
    doc &&
    (typeof anchor.blockBefore === "string" ||
      typeof anchor.blockAfter === "string")
  ) {
    const soft = findProseBlockContextFallback(doc, anchor, indexed.text.length);
    if (soft) return soft;
  }

  return null;
}

/** Locate a stored anchor (text quote or collapsed point) in a document. */
export function resolveCommentRangeInDoc(
  doc: ProseNode,
  anchor: SelectionAnchor,
): { from: number; to: number } | null {
  return findBestMatchRange(buildIndexedDocText(doc), anchor, doc);
}

/**
 * Map a comment range through edits with closed, non-sticky boundaries on
 * both ends: pure insertions at `from` shift the range right, pure insertions
 * at `to` stay outside, pure insertions strictly inside expand the range,
 * overlapping/superset replacements track the replaced span, and deleting
 * everything inside collapses it to a point that does not absorb subsequent
 * insertions.
 */
export function mapProseMirrorRangeThroughStepMaps(
  from: number,
  to: number,
  maps: ReadonlyArray<StepMapLike>,
): { from: number; to: number } | null {
  let curFrom = from;
  let curTo = to;
  if (curTo < curFrom) return null;

  for (const stepMap of maps) {
    if (curFrom === curTo) {
      const nextPos = stepMap.map(curFrom, -1);
      curFrom = nextPos;
      curTo = nextPos;
      continue;
    }

    let nextFrom = stepMap.map(curFrom, 1);
    let nextTo = stepMap.map(curTo, -1);

    stepMap.forEach((oldStart, oldEnd, newStart, newEnd) => {
      if (oldEnd <= oldStart) return;
      if (oldEnd <= curFrom || oldStart >= curTo) return;

      if (oldStart <= curFrom && oldEnd >= curTo) {
        nextFrom = newStart;
        nextTo = newEnd;
      } else if (oldStart <= curFrom && oldEnd > curFrom) {
        nextFrom = newStart;
      } else if (oldStart < curTo && oldEnd >= curTo) {
        nextTo = newEnd;
      }
    });

    curFrom = nextFrom;
    curTo = Math.max(nextFrom, nextTo);
  }

  return { from: curFrom, to: curTo };
}

function collectInsertedRanges(
  maps: ReadonlyArray<StepMapLike & { invert?: () => StepMapLike }>,
): Array<{ from: number; to: number }> {
  const rawRanges: Array<{ from: number; to: number }> = [];
  for (let i = 0; i < maps.length; i += 1) {
    const stepMap = maps[i]!;
    stepMap.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      if (newEnd <= newStart) return;
      let from = newStart;
      let to = newEnd;
      for (let j = i + 1; j < maps.length; j += 1) {
        const nextMap = maps[j]!;
        from = nextMap.map(from, 1);
        to = nextMap.map(to, -1);
      }
      if (to > from) {
        rawRanges.push({ from, to });
      }
    });
  }
  if (rawRanges.length <= 1) return rawRanges;
  rawRanges.sort((a, b) => a.from - b.from || a.to - b.to);
  const merged: Array<{ from: number; to: number }> = [rawRanges[0]!];
  for (let i = 1; i < rawRanges.length; i += 1) {
    const prev = merged[merged.length - 1]!;
    const next = rawRanges[i]!;
    if (next.from <= prev.to) {
      prev.to = Math.max(prev.to, next.to);
    } else {
      merged.push({ ...next });
    }
  }
  return merged;
}

function collectDeletedRangeInOldDoc(
  maps: ReadonlyArray<StepMapLike & { invert?: () => StepMapLike }>,
): { from: number; to: number } | null {
  let minFrom = Infinity;
  let maxTo = -Infinity;
  for (let i = 0; i < maps.length; i += 1) {
    const stepMap = maps[i]!;
    stepMap.forEach((oldStart, oldEnd) => {
      if (oldEnd <= oldStart) return;
      let from = oldStart;
      let to = oldEnd;
      for (let k = i - 1; k >= 0; k -= 1) {
        const inv = maps[k]?.invert?.();
        if (!inv) break;
        from = inv.map(from, 1);
        to = inv.map(to, -1);
      }
      if (to > from) {
        if (from < minFrom) minFrom = from;
        if (to > maxTo) maxTo = to;
      }
    });
  }
  return Number.isFinite(minFrom) && maxTo > minFrom
    ? { from: minFrom, to: maxTo }
    : null;
}

function doesAnyStepOverlapRange(
  maps: ReadonlyArray<StepMapLike>,
  range: { from: number; to: number },
): boolean {
  let curFrom = range.from;
  let curTo = range.to;
  for (const stepMap of maps) {
    let hit = false;
    stepMap.forEach((oldStart, oldEnd) => {
      if (oldEnd > curFrom && oldStart < curTo) {
        hit = true;
      }
    });
    if (hit) return true;
    curFrom = stepMap.map(curFrom, 1);
    curTo = Math.max(curFrom, stepMap.map(curTo, -1));
  }
  return false;
}

function findAnchorRangeWithinSpan(
  indexedDoc: IndexedDocText,
  spanFrom: number,
  spanTo: number,
  anchor: SelectionAnchor,
  relCharOffset: number,
): { from: number; to: number } | null {
  if (spanTo <= spanFrom) return null;
  let text = "";
  const pmPos: number[] = [];
  for (let i = 0; i < indexedDoc.text.length; i += 1) {
    const pos = indexedDoc.pmPos[i];
    if (pos === undefined || pos < spanFrom || pos >= spanTo) continue;
    const ch = indexedDoc.text[i] ?? "";
    if (text.length === 0 && ch === "\n") continue;
    text += ch;
    pmPos.push(pos);
  }
  if (!text.trim()) return null;

  const scopedAnchor: SelectionAnchor = {
    ...anchor,
    approxCharOffset: Math.max(0, Math.min(text.length, relCharOffset)),
  };
  const hit = findBestMatchRange({ text, pmPos }, scopedAnchor);
  if (!hit || hit.to <= hit.from) return null;
  if (hit.from < spanFrom || hit.to > spanTo) return null;
  return hit;
}

function normalizeComparableSnippet(text: string): string {
  return String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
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

export function findEnclosingImageBlock(
  doc: ProseNode,
  pos: number,
): { pos: number; node: ProseNode } | null {
  const clamped = Math.max(0, Math.min(pos, doc.content.size));
  const direct = doc.nodeAt(clamped);
  if (direct && direct.type.name === "image-block") {
    return { pos: clamped, node: direct };
  }
  return null;
}

export function findImageBlocksInRange(
  doc: ProseNode,
  from: number,
  to: number,
): Array<{ pos: number; node: ProseNode }> {
  const safeFrom = Math.max(0, Math.min(from, doc.content.size));
  const safeTo = Math.max(safeFrom, Math.min(to, doc.content.size));
  const found: Array<{ pos: number; node: ProseNode }> = [];
  if (safeTo > safeFrom) {
    doc.nodesBetween(safeFrom, safeTo, (node, pos) => {
      if (node.type.name === "image-block") {
        found.push({ pos, node });
        return false;
      }
      return true;
    });
  }
  return found;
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
  const imageBlockMeta = new Map<
    number,
    { pos: number; end: number; ids: string[]; isActive: boolean }
  >();

  for (const { id, range } of entries) {
    const isActive = id === activeCommentId;
    const startCb = findEnclosingCodeBlock(doc, range.from);
    const overlappedCbs = findCodeBlocksInRange(doc, range.from, range.to);
    const startImg = startCb ? null : findEnclosingImageBlock(doc, range.from);
    const overlappedImgs = findImageBlocksInRange(doc, range.from, range.to);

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
    } else if (startImg) {
      // Leaf image-block NodeViews also render no text contentDOM; emit a zero-height
      // anchor widget so margin layout locates the block cleanly.
      decos.push(
        Decoration.widget(
          startImg.pos,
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
            key: `studio-image-anchor:${id}`,
          },
        ),
      );
    }

    const coversOnlyStartCode =
      Boolean(startCb) && range.to <= startCb!.pos + startCb!.node.nodeSize - 1;
    const coversOnlyStartImg =
      Boolean(startImg) &&
      range.from === startImg!.pos &&
      range.to <= startImg!.pos + startImg!.node.nodeSize;

    if (range.to <= range.from) {
      // Collapsed comment (its text was deleted): keep a point marker where the
      // two boundaries now meet without absorbing subsequent typing.
      if (!startCb && !startImg) {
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
              el.title = t("editor.anchorDeletedTitle");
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
    } else if (!coversOnlyStartCode && !coversOnlyStartImg) {
      decos.push(
        Decoration.inline(
          range.from,
          range.to,
          {
            class: isActive
              ? "studio-comment-highlight is-active"
              : "studio-comment-highlight",
            "data-comment-id": id,
          },
          { inclusiveStart: false, inclusiveEnd: false },
        ),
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

    for (const img of overlappedImgs) {
      const existing = imageBlockMeta.get(img.pos);
      if (existing) {
        if (!existing.ids.includes(id)) existing.ids.push(id);
        if (isActive) existing.isActive = true;
      } else {
        imageBlockMeta.set(img.pos, {
          pos: img.pos,
          end: img.pos + img.node.nodeSize,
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

  for (const meta of imageBlockMeta.values()) {
    decos.push(
      Decoration.node(meta.pos, meta.end, {
        class: meta.isActive
          ? "studio-image-block-comment-highlight is-active"
          : "studio-image-block-comment-highlight",
        "data-image-comment-ids": meta.ids.join(" "),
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
    const range = findBestMatchRange(indexed, item.anchor, doc);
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

function extractProseBlockContext(
  doc: ProseNode,
  from: number,
  to: number,
): { blockBefore: string; blockAfter: string; docRatio: number } {
  const leafTextFn = (leaf: ProseNode) => serializeLeafNodeForAnchor(leaf) || " ";
  const blocks: Array<{ pos: number; end: number; text: string }> = [];
  let pos = 0;
  for (let i = 0; i < doc.childCount; i += 1) {
    const child = doc.child(i);
    const end = pos + child.nodeSize;
    const text = doc.textBetween(pos, end, "\n", leafTextFn).trim();
    if (text) {
      blocks.push({ pos, end, text });
    }
    pos = end;
  }

  const totalChars = doc.textBetween(0, doc.content.size, "\n", leafTextFn).length;
  const charOffset = doc.textBetween(0, from, "\n", leafTextFn).length;
  const docRatio = totalChars > 0 ? Number((charOffset / totalChars).toFixed(4)) : 0;

  if (blocks.length === 0) {
    return { blockBefore: "", blockAfter: "", docRatio };
  }

  let firstIdx = -1;
  let lastIdx = -1;
  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i];
    if (!b) continue;
    const overlaps =
      from === to
        ? from >= b.pos && from <= b.end
        : Math.max(from, b.pos) < Math.min(to, b.end);
    if (overlaps) {
      if (firstIdx === -1) firstIdx = i;
      lastIdx = i;
    }
  }

  if (firstIdx === -1) {
    let beforeIdx = -1;
    let afterIdx = -1;
    for (let i = 0; i < blocks.length; i += 1) {
      const b = blocks[i];
      if (!b) continue;
      if (b.end <= from) beforeIdx = i;
      else if (b.pos >= to && afterIdx === -1) afterIdx = i;
    }
    return {
      blockBefore: beforeIdx >= 0 ? (blocks[beforeIdx]?.text ?? "").slice(-80) : "",
      blockAfter: afterIdx >= 0 ? (blocks[afterIdx]?.text ?? "").slice(0, 80) : "",
      docRatio,
    };
  }

  return {
    blockBefore: firstIdx > 0 ? (blocks[firstIdx - 1]?.text ?? "").slice(-80) : "",
    blockAfter:
      lastIdx + 1 < blocks.length ? (blocks[lastIdx + 1]?.text ?? "").slice(0, 80) : "",
    docRatio,
  };
}

export function buildSelectionAnchorFromDoc(
  doc: ProseNode,
  from: number,
  to: number,
): SelectionAnchor | null {
  const safeFrom = Math.max(0, Math.min(from, doc.content.size));
  const safeTo = Math.max(safeFrom, Math.min(to, doc.content.size));
  if (safeTo <= safeFrom) return null;

  const leafTextFn = (leaf: ProseNode) => serializeLeafNodeForAnchor(leaf) || " ";
  const exact = doc.textBetween(safeFrom, safeTo, "\n", leafTextFn);
  if (!exact.trim()) return null;

  const prefix = doc
    .textBetween(Math.max(0, safeFrom - 96), safeFrom, "\n", leafTextFn)
    .slice(-64);
  const suffix = doc
    .textBetween(safeTo, Math.min(doc.content.size, safeTo + 96), "\n", leafTextFn)
    .slice(0, 64);
  const headingPath = extractHeadingPathAt(doc, safeFrom);
  const approxCharOffset = doc.textBetween(0, safeFrom, "\n", leafTextFn).length;
  const blockContext = extractProseBlockContext(doc, safeFrom, safeTo);

  return {
    exact,
    prefix,
    suffix,
    headingPath,
    approxCharOffset,
    blockBefore: blockContext.blockBefore,
    blockAfter: blockContext.blockAfter,
    docRatio: blockContext.docRatio,
  };
}

/** Anchor for a comment whose range collapsed to a single position. */
export function buildCollapsedAnchorFromDoc(
  doc: ProseNode,
  pos: number,
): SelectionAnchor {
  const safe = Math.max(0, Math.min(pos, doc.content.size));
  const leafTextFn = (leaf: ProseNode) => serializeLeafNodeForAnchor(leaf) || " ";
  const blockContext = extractProseBlockContext(doc, safe, safe);
  return {
    exact: "",
    prefix: doc
      .textBetween(Math.max(0, safe - 96), safe, "\n", leafTextFn)
      .slice(-64),
    suffix: doc
      .textBetween(safe, Math.min(doc.content.size, safe + 96), "\n", leafTextFn)
      .slice(0, 64),
    headingPath: extractHeadingPathAt(doc, safe),
    approxCharOffset: doc.textBetween(0, safe, "\n", leafTextFn).length,
    blockBefore: blockContext.blockBefore,
    blockAfter: blockContext.blockAfter,
    docRatio: blockContext.docRatio,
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
  if (!node) return null;
  if (node.isLeaf) {
    if (node.type.name === "image-block" && serializeLeafNodeForAnchor(node)) {
      const from = Math.max(0, Math.min(blockPos, doc.content.size));
      const to = Math.max(
        from,
        Math.min(blockPos + node.nodeSize, doc.content.size),
      );
      if (to <= from) return null;
      return buildSelectionAnchorFromDoc(doc, from, to);
    }
    return null;
  }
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

export function createCommentAnchorProsePlugin(
  controller: CommentAnchorController,
): Plugin<CommentAnchorPluginState> {
  let latestComments: CommentHighlightInput[] = [];
  let latestActiveId: string | null = null;
  let boundView: EditorView | null = null;

  return new Plugin<CommentAnchorPluginState>({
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
          preCollapseAnchorById: new Map(),
          pendingCutMovesById: new Map(),
          relocatedOriginById: new Map(),
          pendingUpdates: [],
        };
      },
      apply: (tr, prev, oldState, newState) => {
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
          const preCollapseAnchorById = new Map<string, SelectionAnchor>();
          const pendingCutMovesById = new Map<string, PendingCutAnchorMove>();
          const relocatedOriginById = new Map<string, RelocatedAnchorOrigin>();
          for (const item of meta.comments) {
            if (item.status !== "open" || !item.anchor) continue;
            if (!item.anchor.exact.trim()) {
              const prevSaved = prev.preCollapseAnchorById.get(item.id);
              if (prevSaved) {
                preCollapseAnchorById.set(item.id, prevSaved);
              }
              const prevCutMove = prev.pendingCutMovesById.get(item.id);
              if (prevCutMove) {
                pendingCutMovesById.set(item.id, prevCutMove);
              }
            } else {
              const prevOrigin = prev.relocatedOriginById.get(item.id);
              if (prevOrigin) {
                relocatedOriginById.set(item.id, prevOrigin);
              }
            }
          }
          return {
            comments: meta.comments,
            activeCommentId: meta.activeCommentId,
            ...computed,
            preCollapseAnchorById,
            pendingCutMovesById,
            relocatedOriginById,
            pendingUpdates: [],
          };
        }
        if (tr.docChanged) {
          const isUserEdit = tr.getMeta("addToHistory") !== false;
          const historyMeta = tr.getMeta("history$") as
            | { redo?: boolean }
            | undefined;
          const isUndo = historyMeta?.redo === false;
          const isRedo = historyMeta?.redo === true;
          const uiEvent = tr.getMeta("uiEvent");
          const isCut = uiEvent === "cut";
          const isDrop = uiEvent === "drop";
          const isPaste =
            tr.getMeta("paste") === true || uiEvent === "paste";
          const cutCopyId =
            (tr.getMeta(STUDIO_CLIPBOARD_COPY_ID_META) as string | undefined) ??
            null;
          const pasteMeta = isPaste
            ? cutCopyId
              ? { copyId: String(cutCopyId), isCut: true }
              : consumeActivePasteClipboardMeta()
            : null;
          const nextComments: CommentHighlightInput[] = [];
          const renderedEntries: Array<{
            id: string;
            range: { from: number; to: number };
          }> = [];
          const rangeByCommentId = new Map<
            string,
            { from: number; to: number }
          >();
          const nextPreCollapse = new Map<string, SelectionAnchor>();
          const nextPendingCutMoves = new Map<string, PendingCutAnchorMove>();
          const nextRelocatedOrigin = new Map<string, RelocatedAnchorOrigin>();
          const pendingUpdates: CommentAnchorUpdate[] = [];
          let indexedDoc: IndexedDocText | null = null;
          let insertedRanges: Array<{ from: number; to: number }> | null = null;
          let deletedRange: { from: number; to: number } | null | undefined =
            undefined;
          const leafTextFn = (leaf: ProseNode) =>
            serializeLeafNodeForAnchor(leaf) || " ";
          const docSize = newState.doc.content.size;

          const getInsertedRanges = () => {
            insertedRanges ??= collectInsertedRanges(
              tr.mapping.maps as ReadonlyArray<
                StepMapLike & { invert?: () => StepMapLike }
              >,
            );
            return insertedRanges;
          };
          const getDeletedRange = () => {
            if (deletedRange === undefined) {
              deletedRange = collectDeletedRangeInOldDoc(
                tr.mapping.maps as ReadonlyArray<
                  StepMapLike & { invert?: () => StepMapLike }
                >,
              );
            }
            return deletedRange;
          };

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
              let relocatedByMove = false;
              if (mapped) {
                const clampedFrom = Math.max(0, Math.min(mapped.from, docSize));
                const clampedTo = Math.max(
                  clampedFrom,
                  Math.min(mapped.to, docSize),
                );
                mapped = { from: clampedFrom, to: clampedTo };

                const undoOrigin = isUndo
                  ? prev.relocatedOriginById.get(item.id)
                  : undefined;
                if (
                  undoOrigin &&
                  doesAnyStepOverlapRange(tr.mapping.maps, prevRange)
                ) {
                  // Undo of Cut->Paste: snap back to original collapsed cut point and re-arm move
                  const restoredPos = Math.max(
                    0,
                    Math.min(
                      docSize,
                      tr.mapping.map(undoOrigin.collapsedPos, -1),
                    ),
                  );
                  mapped = { from: restoredPos, to: restoredPos };
                  nextPreCollapse.set(item.id, undoOrigin.cutMove.anchor);
                  nextPendingCutMoves.set(item.id, undoOrigin.cutMove);
                  relocatedByMove = true;
                } else if (
                  prevRange.to > prevRange.from &&
                  mapped.to === mapped.from &&
                  item.anchor.exact.trim()
                ) {
                  // Same-transaction move (Drag-and-Drop / Undo-of-Drop / Redo-of-Drop)
                  if (isDrop || isUndo || isRedo) {
                    const insList = getInsertedRanges();
                    if (insList.length > 0) {
                      indexedDoc ??= buildIndexedDocText(newState.doc);
                      const delSpan = getDeletedRange();
                      const relCharOffset = delSpan
                        ? oldState.doc.textBetween(
                            delSpan.from,
                            Math.max(delSpan.from, prevRange.from),
                            "\n",
                            leafTextFn,
                          ).length
                        : 0;
                      for (const ins of insList) {
                        const recovered = findAnchorRangeWithinSpan(
                          indexedDoc,
                          ins.from,
                          ins.to,
                          item.anchor,
                          relCharOffset,
                        );
                        if (recovered) {
                          mapped = {
                            from: Math.max(0, Math.min(recovered.from, docSize)),
                            to: Math.max(0, Math.min(recovered.to, docSize)),
                          };
                          relocatedByMove = true;
                          break;
                        }
                      }
                    }
                  }

                  if (!relocatedByMove) {
                    nextPreCollapse.set(item.id, item.anchor);
                    if (isCut) {
                      const delSpan = getDeletedRange();
                      if (delSpan) {
                        const relCharOffset = oldState.doc.textBetween(
                          delSpan.from,
                          Math.max(delSpan.from, prevRange.from),
                          "\n",
                          leafTextFn,
                        ).length;
                        const cutPlainText = normalizeComparableSnippet(
                          oldState.doc.textBetween(
                            delSpan.from,
                            delSpan.to,
                            "\n",
                            leafTextFn,
                          ),
                        );
                        nextPendingCutMoves.set(item.id, {
                          anchor: item.anchor,
                          relCharOffset,
                          cutPlainText,
                          copyId: cutCopyId,
                        });
                      }
                    }
                  }
                } else if (
                  prevRange.to === prevRange.from &&
                  mapped.to === mapped.from
                ) {
                  const saved = prev.preCollapseAnchorById.get(item.id);
                  const existingCutMove = prev.pendingCutMovesById.get(item.id);
                  if (isUndo && saved) {
                    const insList = getInsertedRanges();
                    if (insList.length > 0) {
                      indexedDoc ??= buildIndexedDocText(newState.doc);
                      for (const ins of insList) {
                        const recovered = findAnchorRangeWithinSpan(
                          indexedDoc,
                          ins.from,
                          ins.to,
                          saved,
                          existingCutMove?.relCharOffset ?? 0,
                        );
                        if (recovered) {
                          mapped = {
                            from: Math.max(0, Math.min(recovered.from, docSize)),
                            to: Math.max(0, Math.min(recovered.to, docSize)),
                          };
                          relocatedByMove = true;
                          break;
                        }
                      }
                    }
                    if (!relocatedByMove) {
                      nextPreCollapse.set(item.id, saved);
                      if (existingCutMove && !isCut) {
                        nextPendingCutMoves.set(item.id, existingCutMove);
                      }
                    }
                  } else if (
                    isPaste &&
                    existingCutMove &&
                    !(pasteMeta && !pasteMeta.isCut)
                  ) {
                    const insList = getInsertedRanges();
                    const candidateSpans =
                      pasteMeta !== null
                        ? pasteMeta.isCut &&
                          pasteMeta.copyId === existingCutMove.copyId
                          ? insList
                          : []
                        : insList.filter((ins) => {
                            if (!existingCutMove.cutPlainText) return false;
                            const insPlain = normalizeComparableSnippet(
                              newState.doc.textBetween(
                                ins.from,
                                ins.to,
                                "\n",
                                leafTextFn,
                              ),
                            );
                            return insPlain === existingCutMove.cutPlainText;
                          });
                    if (candidateSpans.length > 0) {
                      indexedDoc ??= buildIndexedDocText(newState.doc);
                      for (const ins of candidateSpans) {
                        const recovered = findAnchorRangeWithinSpan(
                          indexedDoc,
                          ins.from,
                          ins.to,
                          existingCutMove.anchor,
                          existingCutMove.relCharOffset,
                        );
                        if (recovered) {
                          const collapsedOriginPos = mapped.from;
                          mapped = {
                            from: Math.max(0, Math.min(recovered.from, docSize)),
                            to: Math.max(0, Math.min(recovered.to, docSize)),
                          };
                          relocatedByMove = true;
                          // Consume cutMove so subsequent pastes won't move it again,
                          // and keep origin so Undo of Paste restores cleanly.
                          nextRelocatedOrigin.set(item.id, {
                            collapsedPos: collapsedOriginPos,
                            cutMove: existingCutMove,
                          });
                          break;
                        }
                      }
                    }
                    if (!relocatedByMove) {
                      if (saved) nextPreCollapse.set(item.id, saved);
                      nextPendingCutMoves.set(item.id, existingCutMove);
                    }
                  } else {
                    if (saved) nextPreCollapse.set(item.id, saved);
                    if (existingCutMove && !isCut) {
                      nextPendingCutMoves.set(item.id, existingCutMove);
                    }
                  }
                } else if (mapped.to > mapped.from) {
                  const prevOrigin = prev.relocatedOriginById.get(item.id);
                  if (prevOrigin && !isCut) {
                    nextRelocatedOrigin.set(item.id, {
                      collapsedPos: Math.max(
                        0,
                        Math.min(
                          docSize,
                          tr.mapping.map(prevOrigin.collapsedPos, -1),
                        ),
                      ),
                      cutMove: prevOrigin.cutMove,
                    });
                  }
                }

                // Deleted (or whitespace-only) content collapses to a point
                anchorSnapshot =
                  (mapped.to > mapped.from
                    ? buildSelectionAnchorFromDoc(
                        newState.doc,
                        mapped.from,
                        mapped.to,
                      )
                    : null) ??
                  buildCollapsedAnchorFromDoc(newState.doc, mapped.from);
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
              const prevStripped = stripMarkdownForAnchorMatch(
                item.anchor.exact,
              );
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
                (relocatedByMove ||
                  (nextTrimmed !== prevTrimmed &&
                    nextTrimmed !== prevStripped) ||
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
              const recovered = findBestMatchRange(
                indexedDoc,
                item.anchor,
                newState.doc,
              );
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
            preCollapseAnchorById: nextPreCollapse,
            pendingCutMovesById: nextPendingCutMoves,
            relocatedOriginById: nextRelocatedOrigin,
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
          const hoveredImageBlockEl = hitEl.closest(".milkdown-image-block");
          if (
            hoveredImageBlockEl instanceof HTMLElement &&
            view.dom.contains(hoveredImageBlockEl)
          ) {
            let matchedImageBlock: HoveredBlockInfo | null = null;
            view.state.doc.descendants((node, pos) => {
              if (matchedImageBlock) return false;
              if (
                node.type.name === "image-block" &&
                view.nodeDOM(pos) === hoveredImageBlockEl
              ) {
                if (buildBlockAnchorFromDoc(view.state.doc, pos, node)) {
                  matchedImageBlock = { pos, node, el: hoveredImageBlockEl };
                }
                return false;
              }
              return true;
            });
            if (matchedImageBlock) return matchedImageBlock;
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
          commentBtnEl.title = t("editor.commentParagraphTitle");
          commentBtnEl.setAttribute("aria-label", t("editor.commentParagraphTitle"));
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

        const onBlockCommentClick = (event: MouseEvent) => {
          const target = event.target;
          if (!(target instanceof Element)) return;
          const blockEl = target.closest(
            ".milkdown-code-block[data-code-comment-ids], .milkdown-image-block[data-image-comment-ids]",
          );
          if (!blockEl) return;
          const attr = blockEl.hasAttribute("data-code-comment-ids")
            ? "data-code-comment-ids"
            : "data-image-comment-ids";
          const ids = (blockEl.getAttribute(attr) ?? "")
            .split(/\s+/)
            .filter((id) => id && id !== "__pending_selection__");
          if (
            ids.length > 0 &&
            (!latestActiveId || !ids.includes(latestActiveId))
          ) {
            controller.onSelectComment(ids[0]!);
          }
        };
        editorView.dom.addEventListener("click", onBlockCommentClick);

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
            const imgBlock = findEnclosingImageBlock(boundView.state.doc, range.from);
            if (imgBlock) {
              const imgDom = boundView.nodeDOM(imgBlock.pos);
              if (imgDom instanceof Element) {
                imgDom.scrollIntoView({ block: "center", behavior: "smooth" });
                return true;
              }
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
            editorView.dom.removeEventListener("click", onBlockCommentClick);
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
}

export function createCommentAnchorFeature(controller: CommentAnchorController) {
  const anchorPlugin = $prose(() => createCommentAnchorProsePlugin(controller));

  return (editor: Editor) => {
    editor.use(anchorPlugin);
  };
}
