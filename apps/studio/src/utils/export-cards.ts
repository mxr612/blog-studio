import {
  buildArticleHeaderHtml,
  escapeHtmlText,
  exportFontFamilyForTheme,
  formatExportDateLabel,
  type CardAspectPreset,
  type RenderedExportArticle,
} from "./export-document";
import type { ExportArticleInput } from "./export-markdown";
import { getInlinedKatexCss } from "./katex-inline-css";

export const CARD_ASPECT_DIMENSIONS: Record<
  CardAspectPreset,
  { width: number; height: number; label: string }
> = {
  "3:4": { width: 540, height: 720, label: "3:4" },
  "4:5": { width: 540, height: 675, label: "4:5" },
  "1:1": { width: 540, height: 540, label: "1:1" },
};

/**
 * Shared card body typography applied identically during DOM pagination probing
 * and final exported card rendering so measured heights match output pixels.
 */
export const CARD_BODY_TYPOGRAPHY_CSS = `
    .export-card-body > :first-child { margin-top: 0 !important; }
    .export-card-body > :last-child { margin-bottom: 0 !important; }
    .export-card-body .export-article-header { margin-bottom: 14px; }
    .export-card-body .export-article-title { margin: 0 0 8px; font-size: 22px; line-height: 1.35; font-weight: 700; word-break: break-word; }
    .export-card-body .export-article-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 5px 7px; margin-bottom: 10px; font-size: 12px; }
    .export-card-body .export-meta-tag { display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px; border: 1px solid transparent; font-size: 11px; line-height: 1.4; }
    .export-card-body .export-article-summary { margin: 0; padding: 9px 12px; border-left: 3px solid; border-radius: 0 6px 6px 0; font-size: 13.5px; line-height: 1.6; }
    .export-card-body p { margin: 0 0 12px !important; font-size: 15.5px !important; line-height: 1.75 !important; }
    .export-card-body h1 { margin: 18px 0 10px !important; font-size: 20px !important; line-height: 1.38 !important; }
    .export-card-body h2 { margin: 18px 0 10px !important; font-size: 17.5px !important; line-height: 1.4 !important; }
    .export-card-body h3 { margin: 14px 0 8px !important; font-size: 16px !important; line-height: 1.45 !important; }
    .export-card-body ul, .export-card-body ol { margin: 8px 0 12px !important; padding-left: 20px !important; }
    .export-card-body li { margin: 4px 0 !important; font-size: 15px !important; line-height: 1.7 !important; }
    .export-card-body blockquote { margin: 12px 0 !important; padding: 10px 14px !important; }
    .export-card-body blockquote p { margin: 0 !important; font-size: 14.5px !important; line-height: 1.68 !important; }
    .export-card-body section { margin: 12px 0 !important; }
    .export-card-body pre, .export-card-body pre code { white-space: pre-wrap !important; word-break: break-word !important; overflow-x: visible !important; }
    .export-card-body pre { padding: 11px 13px !important; font-size: 12.5px !important; line-height: 1.55 !important; }
    .export-card-body th, .export-card-body td { padding: 6px 8px !important; font-size: 13px !important; min-width: 0 !important; white-space: normal !important; word-break: normal !important; overflow-wrap: break-word !important; }
    .export-card-body .export-card-ref-heading { margin: 14px 0 8px !important; padding-top: 10px !important; border-top: 1px solid #e5e7eb; font-size: 14px !important; font-weight: 700 !important; line-height: 1.4 !important; }
    .export-card-body > .export-card-ref-heading:first-child { margin-top: 0 !important; padding-top: 0 !important; border-top: 0 !important; }
    .export-card-body p.export-card-ref-item { margin: 0 0 7px !important; font-size: 12.5px !important; line-height: 1.55 !important; overflow-wrap: anywhere !important; word-break: break-word !important; }
    .export-card-body p.export-card-ref-item a { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
    .export-card-body img, .export-card-body svg { max-width: 100%; max-height: 300px; height: auto; display: block; margin: 0 auto; }
`;

export interface CardBlockItem {
  html: string;
  isHeading: boolean;
  tagName: string;
}

export interface CardUnit extends CardBlockItem {
  listGroup?: number;
  listTag?: "ul" | "ol";
  listStyle?: string;
  listStart?: number;
  liHtml?: string;
  isHeader?: boolean;
  isRefItem?: boolean;
}

export interface MeasuredCardBlock extends CardBlockItem {
  height: number;
}

export interface ExportCardPage {
  index: number;
  kind: "cover" | "body";
  html: string;
  hasRunningHead?: boolean;
}

export interface PaginatedCardsResult {
  aspect: CardAspectPreset;
  width: number;
  height: number;
  pages: ExportCardPage[];
}

export interface CardPaginationOptions {
  aspect: CardAspectPreset;
  includeCoverCard: boolean;
  includeTitle?: boolean;
  includeMeta?: boolean;
  includeSummary?: boolean;
  footerText?: string;
}

const HEADING_TAG_RE = /^H[1-6]$/i;
const ABBREVIATION_RE =
  /(?:^|[\s(（[【“"'])(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|eg|ie|e\.g|i\.e|al|vol|no|pp|ch|fig|eq|inc|ltd|co|cf|ca|approx|eds?)$/i;
const SHORT_CITATION_RE = /^\[\d+(?:\s*[-–,]\s*\d+)*\]$/;
const CLOSING_AFTER_TERM_RE = /^[”’」』"'）)]$/;
const VALID_NEXT_START_RE = /^[A-Z\u3400-\u9fff“‘「『《【（("']/;

/**
 * Pure greedy block paginator with orphan-heading protection and oversized-block safety.
 */
export function paginateMeasuredBlocks(
  blocks: Array<{ html: string; height: number; isHeading: boolean }>,
  maxBodyHeight: number,
): string[][] {
  const safeMax = Math.max(120, maxBodyHeight);
  const pages: string[][] = [];
  let current: string[] = [];
  let currentHeight = 0;

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i]!;
    const next = blocks[i + 1];
    const h = Math.max(0, block.height);

    const headingOrphaned =
      block.isHeading &&
      next !== undefined &&
      current.length > 0 &&
      currentHeight + h + Math.max(0, next.height) > safeMax;

    if (
      current.length > 0 &&
      (currentHeight + h > safeMax || headingOrphaned)
    ) {
      pages.push(current);
      current = [];
      currentHeight = 0;
    }

    current.push(block.html);
    currentHeight += h;
  }

  if (current.length > 0) {
    pages.push(current);
  }
  return pages;
}

function unwrapThemeSection(bodyHtml: string): string {
  if (typeof DOMParser === "undefined") {
    return bodyHtml;
  }
  const doc = new DOMParser().parseFromString(bodyHtml, "text/html");
  const themed = doc.body.querySelector("section[data-blog-studio-theme]");
  return themed ? themed.innerHTML : doc.body.innerHTML;
}

/**
 * Extract top-level block elements from rendered article HTML.
 */
export function splitBodyIntoCardBlocks(bodyHtml: string): CardBlockItem[] {
  if (typeof DOMParser === "undefined") {
    const trimmed = bodyHtml.trim();
    return trimmed
      ? [{ html: trimmed, isHeading: false, tagName: "DIV" }]
      : [];
  }
  const inner = unwrapThemeSection(bodyHtml);
  const doc = new DOMParser().parseFromString(`<div>${inner}</div>`, "text/html");
  const root = doc.body.firstElementChild;
  if (!root) return [];

  const blocks: CardBlockItem[] = [];
  for (const child of [...root.children]) {
    const tagName = child.tagName.toUpperCase();
    blocks.push({
      html: child.outerHTML,
      isHeading: HEADING_TAG_RE.test(tagName),
      tagName,
    });
  }
  return blocks;
}

/**
 * Decompose top-level blocks into splittable units: every multi-item `<ul>` / `<ol>`
 * becomes per-item units tagged with `listGroup` so consecutive items on the same page
 * can be re-merged into a single list element without artificial vertical gaps.
 */
export function decomposeBlocksIntoUnits(blocks: CardBlockItem[]): CardUnit[] {
  if (typeof DOMParser === "undefined") {
    return blocks.map((b) => ({ ...b }));
  }
  const units: CardUnit[] = [];
  let listSeq = 0;

  for (const block of blocks) {
    if (block.tagName === "UL" || block.tagName === "OL") {
      const doc = new DOMParser().parseFromString(block.html, "text/html");
      const listEl = doc.body.firstElementChild;
      if (listEl) {
        const lis = [...listEl.children].filter(
          (c) => c.tagName.toUpperCase() === "LI",
        );
        if (lis.length > 1) {
          const listGroup = ++listSeq;
          const listTag = block.tagName.toLowerCase() as "ul" | "ol";
          const listStyle = listEl.getAttribute("style") ?? "";
          const startBase =
            listTag === "ol"
              ? Number.parseInt(listEl.getAttribute("start") ?? "1", 10) || 1
              : 1;
          lis.forEach((li, idx) => {
            const listStart = startBase + idx;
            const startAttr = listTag === "ol" ? ` start="${listStart}"` : "";
            const styleAttr = listStyle
              ? ` style="${escapeHtmlText(listStyle)}"`
              : "";
            units.push({
              html: `<${listTag}${startAttr}${styleAttr}>${li.outerHTML}</${listTag}>`,
              isHeading: false,
              tagName: "LI",
              listGroup,
              listTag,
              listStyle,
              listStart,
              liHtml: li.outerHTML,
            });
          });
          continue;
        }
      }
    }
    if (block.tagName === "SECTION") {
      const doc = new DOMParser().parseFromString(block.html, "text/html");
      const sectionEl = doc.body.firstElementChild;
      if (sectionEl) {
        const children = [...sectionEl.children];
        const isRefOrFootnoteSection =
          sectionEl.hasAttribute("data-blog-studio-references") ||
          sectionEl.hasAttribute("data-blog-studio-footnotes") ||
          (children.length >= 2 &&
            children[0]?.tagName.toUpperCase() === "H3" &&
            children.slice(1).every((c) => c.tagName.toUpperCase() === "P"));
        if (isRefOrFootnoteSection && children.length > 0) {
          for (const child of children) {
            const childTag = child.tagName.toUpperCase();
            if (childTag === "H3") {
              const headingStyle = child.getAttribute("style") ?? "";
              const styleAttr = headingStyle
                ? ` style="${escapeHtmlText(headingStyle)}"`
                : "";
              units.push({
                html: `<h3 class="export-card-ref-heading"${styleAttr}>${child.innerHTML}</h3>`,
                isHeading: true,
                tagName: "H3",
              });
            } else if (childTag === "P") {
              const existingClass = child.getAttribute("class") ?? "";
              child.setAttribute(
                "class",
                existingClass
                  ? `${existingClass} export-card-ref-item`
                  : "export-card-ref-item",
              );
              units.push({
                html: child.outerHTML,
                isHeading: false,
                tagName: "P",
                isRefItem: true,
              });
            } else {
              units.push({
                html: child.outerHTML,
                isHeading: HEADING_TAG_RE.test(childTag),
                tagName: childTag,
              });
            }
          }
          continue;
        }
      }
    }
    units.push({ ...block });
  }

  return units;
}

/**
 * Re-merge consecutive item units sharing the same `listGroup` back into a single
 * `<ul>` or `<ol start="...">` element for seamless rendering and measurement.
 */
export function mergeCardUnitsToHtml(units: CardUnit[]): string {
  const out: string[] = [];
  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i]!;
    if (unit.listGroup && unit.listTag && unit.liHtml) {
      const group: CardUnit[] = [unit];
      while (
        i + 1 < units.length &&
        units[i + 1]!.listGroup === unit.listGroup &&
        units[i + 1]!.liHtml
      ) {
        group.push(units[++i]!);
      }
      const startAttr =
        unit.listTag === "ol" && unit.listStart
          ? ` start="${unit.listStart}"`
          : "";
      const styleAttr = unit.listStyle
        ? ` style="${escapeHtmlText(unit.listStyle)}"`
        : "";
      out.push(
        `<${unit.listTag}${startAttr}${styleAttr}>${group.map((g) => g.liHtml!).join("")}</${unit.listTag}>`,
      );
    } else {
      out.push(unit.html);
    }
  }
  return out.join("");
}

/**
 * Split a prose `<p>` element into complete, natural HTML sentences while keeping
 * inline tags (`<code>`, `<strong>`, `<a>`, `<span>`, etc.) intact, never breaking
 * inside paired brackets/quotes, and never splitting after initials/abbreviations.
 */
export function tokenizeParagraphHtml(
  paragraphHtml: string,
): { openTag: string; tokens: string[] } | null {
  if (typeof DOMParser === "undefined") return null;
  const doc = new DOMParser().parseFromString(paragraphHtml, "text/html");
  const p = doc.body.firstElementChild;
  if (!p || p.tagName.toUpperCase() !== "P") return null;
  if (p.querySelector("img, svg, [data-blog-studio-math], math")) {
    return null;
  }

  const attrs = [...p.attributes]
    .map((a) => ` ${a.name}="${escapeHtmlText(a.value)}"`)
    .join("");
  const openTag = `<p${attrs}>`;

  let parenDepth = 0;
  let bracketDepth = 0;
  let bookDepth = 0;
  let quoteDepth = 0;
  let asciiDoubleQuoteOpen = false;

  const updateDepthForChar = (ch: string, prevCh: string) => {
    if (ch === "(" || ch === "（") parenDepth += 1;
    else if ((ch === ")" || ch === "）") && parenDepth > 0) parenDepth -= 1;
    else if (ch === "[" || ch === "【") bracketDepth += 1;
    else if ((ch === "]" || ch === "】") && bracketDepth > 0) bracketDepth -= 1;
    else if (ch === "《" || ch === "「" || ch === "『") bookDepth += 1;
    else if ((ch === "》" || ch === "」" || ch === "』") && bookDepth > 0) {
      bookDepth -= 1;
    } else if (ch === "“" || ch === "‘") quoteDepth += 1;
    else if ((ch === "”" || ch === "’") && quoteDepth > 0) quoteDepth -= 1;
    else if (ch === '"' && prevCh !== "\\") {
      asciiDoubleQuoteOpen = !asciiDoubleQuoteOpen;
    }
  };

  const isTopLevelBalanced = () =>
    parenDepth === 0 &&
    bracketDepth === 0 &&
    bookDepth === 0 &&
    quoteDepth === 0 &&
    !asciiDoubleQuoteOpen;

  const updateDepthForText = (text: string) => {
    for (let k = 0; k < text.length; k += 1) {
      updateDepthForChar(text[k]!, text[k - 1] ?? "");
    }
  };

  const nodes = [...p.childNodes];
  const tokens: string[] = [];
  let currentSentence = "";

  const flushSentence = () => {
    const trimmed = currentSentence.trim();
    if (trimmed) tokens.push(trimmed);
    currentSentence = "";
  };

  const nextNodeNonSpaceFirstChar = (nodeIdx: number): string | null => {
    for (let j = nodeIdx + 1; j < nodes.length; j += 1) {
      const t = (nodes[j]?.textContent ?? "").trimStart();
      if (t.length > 0) return t[0]!;
    }
    return null;
  };

  for (let nodeIdx = 0; nodeIdx < nodes.length; nodeIdx += 1) {
    const node = nodes[nodeIdx]!;
    if (node.nodeType === 1) {
      const el = node as Element;
      currentSentence += el.outerHTML;
      updateDepthForText(el.textContent ?? "");
      continue;
    }
    if (node.nodeType !== 3) continue;

    const raw = node.textContent ?? "";
    if (!raw) continue;

    let segStart = 0;
    let i = 0;
    while (i < raw.length) {
      const ch = raw[i]!;
      const prevCh = raw[i - 1] ?? "";
      updateDepthForChar(ch, prevCh);

      const isCjkTerm = ch === "。" || ch === "！" || ch === "？";
      const isAsciiTerm = ch === "." || ch === "!" || ch === "?";

      if (isCjkTerm || isAsciiTerm) {
        let shouldBreak = isCjkTerm;

        if (isAsciiTerm) {
          const nextCh = raw[i + 1] ?? "";
          if (ch === ".") {
            const before = raw.slice(0, i);
            const after = raw.slice(i + 1);
            const isEllipsis = prevCh === "." || nextCh === ".";
            const isDecimalOrDomain =
              /\d$/.test(before) || /^[a-z0-9]/i.test(after);
            const isSingleInitial =
              i >= 1 &&
              /[A-Za-z]/.test(raw[i - 1]!) &&
              (i === 1 || /[\s(（[【“"']/.test(raw[i - 2]!));
            const isAbbrev = ABBREVIATION_RE.test(before);
            shouldBreak =
              !isEllipsis &&
              !isDecimalOrDomain &&
              !isSingleInitial &&
              !isAbbrev;
          } else {
            shouldBreak = true;
          }
        }

        if (shouldBreak) {
          // Absorb immediately adjacent closing quotes/brackets
          let endIdx = i + 1;
          while (
            endIdx < raw.length &&
            CLOSING_AFTER_TERM_RE.test(raw[endIdx]!)
          ) {
            updateDepthForChar(raw[endIdx]!, raw[endIdx - 1] ?? "");
            endIdx += 1;
          }

          if (isTopLevelBalanced()) {
            const afterRest = raw.slice(endIdx);
            let boundaryValid = isCjkTerm;
            if (!boundaryValid) {
              if (afterRest === "") {
                const nextFirst = nextNodeNonSpaceFirstChar(nodeIdx);
                boundaryValid =
                  nextFirst === null || VALID_NEXT_START_RE.test(nextFirst);
              } else if (/^\s/.test(afterRest)) {
                const trimmedAfter = afterRest.trimStart();
                boundaryValid =
                  trimmedAfter === "" ||
                  VALID_NEXT_START_RE.test(trimmedAfter[0]!);
              } else {
                boundaryValid = false;
              }
            }

            if (boundaryValid) {
              let chunk = raw.slice(segStart, endIdx);
              if (currentSentence === "") chunk = chunk.trimStart();
              currentSentence += escapeHtmlText(chunk);

              // Absorb a trailing inline citation immediately after sentence end
              if (endIdx === raw.length && nodeIdx + 1 < nodes.length) {
                const nextNode = nodes[nodeIdx + 1]!;
                if (nextNode.nodeType === 1) {
                  const nextEl = nextNode as Element;
                  const tag = nextEl.tagName.toUpperCase();
                  if (
                    (tag === "SUP" || tag === "SPAN") &&
                    SHORT_CITATION_RE.test((nextEl.textContent ?? "").trim())
                  ) {
                    currentSentence += nextEl.outerHTML;
                    updateDepthForText(nextEl.textContent ?? "");
                    nodeIdx += 1;
                  }
                }
              }

              flushSentence();
              while (endIdx < raw.length && /\s/.test(raw[endIdx]!)) {
                endIdx += 1;
              }
              segStart = endIdx;
              i = endIdx;
              continue;
            }
          }

          i = endIdx;
          continue;
        }
      }

      i += 1;
    }

    if (segStart < raw.length) {
      let rest = raw.slice(segStart);
      if (currentSentence === "") rest = rest.trimStart();
      currentSentence += escapeHtmlText(rest);
    }
  }

  flushSentence();

  const nonEmptyCount = tokens.filter((tk) => tk.trim().length > 0).length;
  if (nonEmptyCount < 2) return null;
  return { openTag, tokens };
}

function buildParagraphSplitUnit(
  openTag: string,
  tokens: string[],
): CardUnit {
  return {
    html: `${openTag}${tokens.join("")}</p>`,
    isHeading: false,
    tagName: "P",
  };
}

function splitParagraphAtIndex(
  openTag: string,
  tokens: string[],
  cutIndex: number,
): [CardUnit, CardUnit] | null {
  const headTokens = tokens.slice(0, cutIndex);
  const tailTokens = [...tokens.slice(cutIndex)];
  if (tailTokens[0]) {
    tailTokens[0] = tailTokens[0].replace(/^\s+/, "");
  }
  const headText = headTokens.join("").replace(/<[^>]+>/g, "").trim();
  const tailText = tailTokens.join("").replace(/<[^>]+>/g, "").trim();
  if (headText.length < 12 || tailText.length < 12) return null;
  return [
    buildParagraphSplitUnit(openTag, headTokens),
    buildParagraphSplitUnit(openTag, tailTokens),
  ];
}

function estimateFallbackHeight(block: CardBlockItem): number {
  if (typeof DOMParser === "undefined") return 64;
  const doc = new DOMParser().parseFromString(block.html, "text/html");
  const textLen = (doc.body.textContent ?? "").trim().length;
  if (block.isHeading) return 48;
  if (block.html.includes("export-card-ref-item")) {
    const lines = Math.max(1, Math.ceil(textLen / 34));
    return lines * 20 + 8;
  }
  if (block.html.includes("<img") || block.html.includes("<svg")) return 220;
  if (block.html.includes("<pre")) {
    const lines = (doc.body.textContent ?? "").split("\n").length;
    return Math.min(440, Math.max(84, lines * 20 + 40));
  }
  const lines = Math.max(1, Math.ceil(textLen / 28));
  return lines * 26 + 12;
}

function paginateUnitsWithDomProbe(
  units: CardUnit[],
  contentWidth: number,
  fontFamily: string,
  firstPageMaxH: number,
  bodyMaxH: number,
): CardUnit[][] | null {
  if (typeof document === "undefined" || !document.body) {
    return null;
  }

  const styleEl = document.createElement("style");
  styleEl.setAttribute("data-card-probe-style", "1");
  styleEl.textContent = CARD_BODY_TYPOGRAPHY_CSS;
  document.head.appendChild(styleEl);

  const probe = document.createElement("div");
  probe.className = "export-card-body";
  probe.style.position = "fixed";
  probe.style.left = "-100000px";
  probe.style.top = "0";
  probe.style.width = `${contentWidth}px`;
  probe.style.boxSizing = "border-box";
  probe.style.visibility = "hidden";
  probe.style.pointerEvents = "none";
  probe.style.fontFamily = fontFamily;
  probe.style.fontSize = "15.5px";
  probe.style.lineHeight = "1.75";
  document.body.appendChild(probe);

  const measurePageHeight = (items: CardUnit[]): number => {
    if (items.length === 0) return 0;
    probe.innerHTML = mergeCardUnitsToHtml(items);
    const first = probe.firstElementChild as HTMLElement | null;
    const last = probe.lastElementChild as HTMLElement | null;
    if (!first || !last) return 0;
    const r1 = first.getBoundingClientRect();
    const r2 = last.getBoundingClientRect();
    return Math.ceil(r2.bottom - r1.top);
  };

  try {
    // Detect non-layout DOM environments (e.g. happy-dom) where rects collapse to 0
    probe.innerHTML = "<p>Measure</p>";
    const sampleH =
      probe.firstElementChild?.getBoundingClientRect().height ?? 0;
    if (sampleH <= 0) {
      return null;
    }

    const findBestSplit = (
      existing: CardUnit[],
      paragraphUnit: CardUnit,
      maxH: number,
      requireMinTailHeight = false,
    ): [CardUnit, CardUnit] | null => {
      const tokenized = tokenizeParagraphHtml(paragraphUnit.html);
      if (!tokenized) return null;
      const { openTag, tokens } = tokenized;
      let bestCut = -1;
      for (let cut = tokens.length - 1; cut >= 1; cut -= 1) {
        const pair = splitParagraphAtIndex(openTag, tokens, cut);
        if (!pair) continue;
        const hWithHead = measurePageHeight([...existing, pair[0]]);
        if (hWithHead <= maxH) {
          if (requireMinTailHeight) {
            const addedH = hWithHead - measurePageHeight(existing);
            if (addedH < 72) continue;
          }
          bestCut = cut;
          break;
        }
      }
      if (bestCut < 1) return null;
      return splitParagraphAtIndex(openTag, tokens, bestCut);
    };

    const runPack = (
      firstCap: number,
      bodyCap: number,
      targetPageCount?: number,
    ): CardUnit[][] => {
      const queue: CardUnit[] = [...units];
      const pages: CardUnit[][] = [];
      let cur: CardUnit[] = [];

      const currentMaxH = () => {
        if (
          targetPageCount !== undefined &&
          pages.length === targetPageCount - 1
        ) {
          return pages.length === 0 ? firstPageMaxH : bodyMaxH;
        }
        return pages.length === 0 ? firstCap : bodyCap;
      };

      while (queue.length > 0) {
        const unit = queue.shift()!;
        const next = queue[0];
        const maxH = currentMaxH();
        const curH = measurePageHeight(cur);
        const hWithUnit = measurePageHeight([...cur, unit]);

        // Orphan-heading guard: keep heading paired with its following block (or a meaningful start of a paragraph)
        if (unit.isHeading && next && cur.length > 0) {
          const hWithNext = measurePageHeight([...cur, unit, next]);
          if (hWithNext > maxH) {
            const remainingWithHeading = maxH - hWithUnit;
            const canStartNextParagraph =
              next.tagName === "P" &&
              !next.isRefItem &&
              remainingWithHeading >= 72 &&
              findBestSplit([...cur, unit], next, maxH, true) !== null;
            if (!canStartNextParagraph) {
              pages.push(cur);
              cur = [unit];
              continue;
            }
          }
        }

        if (cur.length > 0 && hWithUnit > maxH) {
          const remaining = maxH - curH;
          if (unit.tagName === "P" && !unit.isRefItem && remaining >= 110) {
            const split = findBestSplit(cur, unit, maxH, false);
            if (split) {
              cur.push(split[0]);
              pages.push(cur);
              cur = [];
              queue.unshift(split[1]);
              continue;
            }
          }
          pages.push(cur);
          cur = [unit];
          continue;
        }

        // Single oversized paragraph on an empty page: split cleanly across cards
        if (
          cur.length === 0 &&
          hWithUnit > maxH &&
          unit.tagName === "P" &&
          !unit.isRefItem
        ) {
          const split = findBestSplit([], unit, maxH, false);
          if (split) {
            pages.push([split[0]]);
            queue.unshift(split[1]);
            continue;
          }
        }

        cur.push(unit);
      }

      if (cur.length > 0) {
        pages.push(cur);
      }
      return pages;
    };

    const scorePages = (candidate: CardUnit[][]) => {
      let minFill = Infinity;
      let maxFill = -Infinity;
      for (let idx = 0; idx < candidate.length; idx += 1) {
        const cap = idx === 0 ? firstPageMaxH : bodyMaxH;
        const fill = measurePageHeight(candidate[idx]!) / cap;
        if (fill < minFill) minFill = fill;
        if (fill > maxFill) maxFill = fill;
      }
      return { minFill, spread: maxFill - minFill };
    };

    let bestPages = runPack(firstPageMaxH, bodyMaxH);

    // Multi-page soft-cap balance pass: maximize minimum fill without adding extra cards
    if (bestPages.length >= 2) {
      let bestScore = scorePages(bestPages);
      if (bestScore.minFill < 0.58) {
        for (const ratio of [0.6, 0.66, 0.72, 0.78, 0.84, 0.9]) {
          const candidate = runPack(
            Math.max(180, Math.floor(firstPageMaxH * ratio)),
            Math.max(180, Math.floor(bodyMaxH * ratio)),
            bestPages.length,
          );
          if (candidate.length !== bestPages.length) continue;
          const overflows = candidate.some(
            (page, idx) =>
              measurePageHeight(page) > (idx === 0 ? firstPageMaxH : bodyMaxH),
          );
          if (overflows) continue;
          const score = scorePages(candidate);
          if (
            score.minFill > bestScore.minFill + 0.02 ||
            (Math.abs(score.minFill - bestScore.minFill) <= 0.02 &&
              score.spread < bestScore.spread - 0.03)
          ) {
            bestPages = candidate;
            bestScore = score;
          }
        }
      }
    }

    return bestPages;
  } finally {
    probe.remove();
    styleEl.remove();
  }
}

/**
 * Paginate a rendered article into editorial social-media PNG cards (`3:4`, `4:5`, `1:1`).
 */
export function paginateArticleIntoCards(
  rendered: RenderedExportArticle,
  article: ExportArticleInput,
  options: CardPaginationOptions,
): PaginatedCardsResult {
  const dims =
    CARD_ASPECT_DIMENSIONS[options.aspect] ?? CARD_ASPECT_DIMENSIONS["3:4"];
  const t = rendered.themeTokens;
  const fontFamily = exportFontFamilyForTheme(t.id);
  const padX = 32;
  const padTop = 26;
  const padBottom = 22;
  const headerReserve = 42;
  const footerReserve = 38;
  const contentWidth = dims.width - padX * 2;
  const maxBodyHeight = dims.height - padTop - padBottom - headerReserve - footerReserve;

  const rawBlocks = splitBodyIntoCardBlocks(rendered.bodyHtml);
  const units = decomposeBlocksIntoUnits(rawBlocks);

  const inlineHeaderHtml =
    !options.includeCoverCard &&
    (options.includeTitle !== false ||
      options.includeMeta !== false ||
      options.includeSummary !== false)
      ? buildArticleHeaderHtml(article, t, {
          includeTitle: options.includeTitle,
          includeMeta: options.includeMeta,
          includeSummary: options.includeSummary,
        })
      : "";

  if (inlineHeaderHtml) {
    units.unshift({
      html: inlineHeaderHtml,
      isHeading: false,
      tagName: "HEADER",
      isHeader: true,
    });
  }

  const firstPageMaxH = inlineHeaderHtml
    ? maxBodyHeight + headerReserve
    : maxBodyHeight;

  let unitPages = paginateUnitsWithDomProbe(
    units,
    contentWidth,
    fontFamily,
    firstPageMaxH,
    maxBodyHeight,
  );

  if (!unitPages) {
    const measured = units.map((u) => ({
      ...u,
      height: u.isHeader ? 120 : estimateFallbackHeight(u),
    }));
    const rawChunks = paginateMeasuredBlocks(measured, maxBodyHeight);
    // Map HTML chunks back to unit slices in order so list grouping stays intact
    unitPages = [];
    let cursor = 0;
    for (const chunk of rawChunks) {
      unitPages.push(units.slice(cursor, cursor + chunk.length));
      cursor += chunk.length;
    }
  }

  const pages: ExportCardPage[] = [];
  const titleText = escapeHtmlText(article.title?.trim() || "Untitled");
  const dateLabel = formatExportDateLabel(
    article.publishedAt ?? article.updatedAt,
  );
  const tags = (article.tags ?? []).map((tag) => tag.trim()).filter(Boolean);
  const summary = String(article.summary ?? "").trim();
  const footerLabel = escapeHtmlText(String(options.footerText ?? "").trim());

  if (options.includeCoverCard) {
    const tagHtml =
      options.includeMeta !== false && tags.length > 0
        ? `<div class="export-card-cover-tags">${tags
            .slice(0, 5)
            .map(
              (tag) =>
                `<span style="color:${t.accent};background:${t.softBg};border:1px solid ${t.border};padding:3px 10px;border-radius:999px;font-size:12px;"># ${escapeHtmlText(tag)}</span>`,
            )
            .join("")}</div>`
        : "";
    const dateHtml =
      options.includeMeta !== false && dateLabel
        ? `<div class="export-card-cover-top"><span class="export-card-cover-date" style="color:${t.muted};">${escapeHtmlText(dateLabel)}</span></div>`
        : "";
    const summaryHtml =
      options.includeSummary !== false && summary
        ? `<p class="export-card-cover-summary" style="color:${t.muted};border-left:3px solid ${t.quoteBorder};">${escapeHtmlText(summary)}</p>`
        : "";
    pages.push({
      index: 0,
      kind: "cover",
      html: `<div class="export-card-inner export-card-cover" style="border-top:6px solid ${t.accent};">
        ${dateHtml}
        <div class="export-card-cover-main">
          <h1 class="export-card-cover-title" style="color:${t.text};">${titleText}</h1>
          ${summaryHtml}
          ${tagHtml}
        </div>
        <div class="export-card-footer" style="color:${t.muted};border-top-color:${t.border};">
          <span>${footerLabel}</span>
          <span class="export-card-page-num">1 / ${unitPages.length + 1}</span>
        </div>
      </div>`,
    });
  }

  const totalPages = pages.length + unitPages.length;
  unitPages.forEach((chunkUnits, idx) => {
    const pageNum = pages.length + 1;
    const hideRunningHead = Boolean(inlineHeaderHtml && idx === 0);
    const runningTitle =
      options.includeTitle !== false && article.title?.trim()
        ? titleText
        : "";
    const headHtml = hideRunningHead
      ? ""
      : `<div class="export-card-head" style="color:${t.muted};border-bottom-color:${t.border};">
          <span class="export-card-running-title">${runningTitle}</span>
        </div>`;
    pages.push({
      index: pages.length,
      kind: "body",
      hasRunningHead: !hideRunningHead,
      html: `<div class="export-card-inner">
        ${headHtml}
        <div class="export-card-body">${mergeCardUnitsToHtml(chunkUnits)}</div>
        <div class="export-card-footer" style="color:${t.muted};border-top-color:${t.border};">
          <span>${footerLabel}</span>
          <span class="export-card-page-num">${pageNum} / ${totalPages}</span>
        </div>
      </div>`,
    });
  });

  if (pages.length === 0) {
    pages.push({
      index: 0,
      kind: "body",
      hasRunningHead: true,
      html: `<div class="export-card-inner">
        <div class="export-card-head" style="color:${t.muted};border-bottom-color:${t.border};">
          <span class="export-card-running-title">${titleText}</span>
        </div>
        <div class="export-card-body"></div>
        <div class="export-card-footer" style="color:${t.muted};border-top-color:${t.border};">
          <span>${footerLabel}</span>
          <span class="export-card-page-num">1 / 1</span>
        </div>
      </div>`,
    });
  }

  return {
    aspect: options.aspect,
    width: dims.width,
    height: dims.height,
    pages,
  };
}

/**
 * Emit a standalone HTML document stacking every `.export-card[data-card-index]`
 * vertically at exact card dimensions for Chromium CDP batch screenshotting.
 */
export function buildCardsExportHtmlDocument(
  cards: PaginatedCardsResult,
  rendered: RenderedExportArticle,
  title?: string,
  options?: { previewMode?: boolean },
): string {
  const t = rendered.themeTokens;
  const fontFamily = exportFontFamilyForTheme(t.id);
  const previewMode = Boolean(options?.previewMode);
  const katexStyle = rendered.hasMath
    ? `<style>${getInlinedKatexCss()}</style>`
    : "";
  const cardsMarkup = cards.pages
    .map(
      (page) =>
        `<section class="export-card" data-card-index="${page.index}" style="width:${cards.width}px;height:${cards.height}px;">${page.html}</section>`,
    )
    .join("\n");

  const bodyLayoutCss = previewMode
    ? `
      background: transparent;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 18px;
      padding: 4px 0 12px;`
    : `
      background: #ffffff;`;

  const cardPreviewCss = previewMode
    ? `
      border-radius: 10px;
      box-shadow: 0 6px 20px rgba(15, 23, 42, 0.12);`
    : "";

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtmlText(title?.trim() || "Cards")}</title>
  ${katexStyle}
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: ${previewMode ? "transparent" : "#ffffff"};
      font-family: ${fontFamily};
      color: ${t.text};
      -webkit-font-smoothing: antialiased;
    }
    body {${bodyLayoutCss}
    }
    .export-card {
      position: relative;
      display: block;
      background: #ffffff;
      overflow: hidden;${cardPreviewCss}
    }
    .export-card-inner {
      display: flex;
      flex-direction: column;
      width: 100%;
      height: 100%;
      padding: 26px 32px 22px;
      background: #ffffff;
    }
    .export-card-cover {
      justify-content: space-between;
      padding: 34px 36px 24px;
      background: linear-gradient(180deg, ${t.softBg} 0%, #ffffff 46%);
    }
    .export-card-cover-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 12.5px;
      letter-spacing: 0.04em;
    }
    .export-card-cover-main {
      flex: 1;
      display: flex;
      flex-direction: column;
      justify-content: center;
      gap: 20px;
      padding: 16px 0;
    }
    .export-card-cover-date {
      font-size: 13px;
      letter-spacing: 0.04em;
    }
    .export-card-cover-title {
      margin: 0;
      font-size: 30px;
      line-height: 1.36;
      font-weight: 700;
      letter-spacing: -0.015em;
      word-break: break-word;
    }
    .export-card-cover-summary {
      margin: 0;
      padding-left: 14px;
      font-size: 15.5px;
      line-height: 1.75;
    }
    .export-card-cover-tags {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .export-card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      height: 28px;
      margin-bottom: 14px;
      padding-bottom: 8px;
      border-bottom: 1px solid;
      font-size: 12px;
      flex-shrink: 0;
    }
    .export-card-running-title {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .export-card-body {
      flex: 1;
      min-height: 0;
      overflow: hidden;
      font-size: 15.5px;
      line-height: 1.75;
    }
    ${CARD_BODY_TYPOGRAPHY_CSS}
    .export-card-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      height: 26px;
      margin-top: 12px;
      padding-top: 8px;
      border-top: 1px solid;
      font-size: 11.5px;
      flex-shrink: 0;
    }
    .export-card-page-num {
      font-variant-numeric: tabular-nums;
      font-weight: 500;
    }
  </style>
</head>
<body>
  ${cardsMarkup}
</body>
</html>`;
}
