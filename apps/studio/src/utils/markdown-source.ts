import type { SelectionAnchor } from "../types/studio";
import { parseCitationCluster } from "./citations";

export interface MarkdownHeadingWithOffset {
  level: number;
  text: string;
  startOffset: number;
  endOffset: number;
  line: number;
}

interface LineSpan {
  lineNo: number;
  start: number;
  end: number;
  text: string;
  inFence: boolean;
}

function splitLinesWithExactOffsets(markdown: string): LineSpan[] {
  const spans: LineSpan[] = [];
  let offset = 0;
  let lineNo = 1;
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  while (offset <= markdown.length) {
    let sepIdx = -1;
    let sepLen = 0;
    for (let i = offset; i < markdown.length; i += 1) {
      const ch = markdown[i];
      if (ch === "\n") {
        sepIdx = i;
        sepLen = 1;
        break;
      }
      if (ch === "\r") {
        sepIdx = i;
        sepLen = markdown[i + 1] === "\n" ? 2 : 1;
        break;
      }
    }

    const lineEnd = sepIdx >= 0 ? sepIdx : markdown.length;
    const lineText = markdown.slice(offset, lineEnd);

    let lineInFence = inFence;
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(lineText);
    if (fenceMatch?.[1]) {
      const marker = fenceMatch[1][0] ?? "";
      const len = fenceMatch[1].length;
      if (!inFence) {
        inFence = true;
        fenceChar = marker;
        fenceLen = len;
        lineInFence = true;
      } else if (marker === fenceChar && len >= fenceLen) {
        inFence = false;
        fenceChar = "";
        fenceLen = 0;
        lineInFence = true;
      }
    }

    spans.push({
      lineNo,
      start: offset,
      end: lineEnd,
      text: lineText,
      inFence: lineInFence,
    });

    if (sepIdx < 0) break;
    offset = sepIdx + sepLen;
    lineNo += 1;
  }

  return spans;
}

/**
 * Extract Markdown headings (`#`..`####`) with exact character offsets
 * on the raw string (preserving CRLF vs LF offsets), skipping fenced blocks.
 */
export function extractMarkdownHeadingsWithOffsets(
  markdown: string,
): MarkdownHeadingWithOffset[] {
  const source = String(markdown ?? "");
  const lines = splitLinesWithExactOffsets(source);
  const headings: MarkdownHeadingWithOffset[] = [];

  for (const line of lines) {
    if (line.inFence) continue;
    const match = /^(#{1,4})\s+(.+?)\s*$/.exec(line.text);
    if (!match?.[1] || !match[2]) continue;
    const text = match[2].replace(/\s+#+\s*$/, "").trim();
    if (!text) continue;
    headings.push({
      level: match[1].length,
      text,
      startOffset: line.start,
      endOffset: line.end,
      line: line.lineNo,
    });
  }

  return headings;
}

/**
 * Extract citation clusters (e.g. `@smith2020`, `see @a, p. 12; -@b`) from
 * Markdown source while skipping fenced code blocks, inline code spans, and links.
 */
export function extractMarkdownCitationClusters(markdown: string): string[] {
  const source = String(markdown ?? "");
  const lines = splitLinesWithExactOffsets(source);
  const clusters: string[] = [];

  for (const line of lines) {
    if (line.inFence) continue;
    const text = line.text;
    let i = 0;
    while (i < text.length) {
      const ch = text[i] ?? "";
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "`") {
        let tickLen = 1;
        while (text[i + tickLen] === "`") tickLen += 1;
        let closeIdx = -1;
        let searchPos = i + tickLen;
        while (searchPos < text.length) {
          const hit = text.indexOf("`", searchPos);
          if (hit < 0) break;
          let runLen = 1;
          while (text[hit + runLen] === "`") runLen += 1;
          if (runLen === tickLen) {
            closeIdx = hit + runLen;
            break;
          }
          searchPos = hit + runLen;
        }
        i = closeIdx >= 0 ? closeIdx : i + tickLen;
        continue;
      }
      if (ch === "[") {
        const precededByBang = i > 0 && text[i - 1] === "!";
        if (precededByBang) {
          let backslashes = 0;
          for (let k = i - 2; k >= 0 && text[k] === "\\"; k -= 1) {
            backslashes += 1;
          }
          if (backslashes % 2 === 0) {
            i += 1;
            continue;
          }
        }

        let closeBracket = -1;
        for (let j = i + 1; j < text.length; j += 1) {
          const innerCh = text[j] ?? "";
          if (innerCh === "\\") {
            j += 1;
            continue;
          }
          if (innerCh === "`") {
            let tickLen = 1;
            while (text[j + tickLen] === "`") tickLen += 1;
            j += tickLen - 1;
            continue;
          }
          if (innerCh === "]") {
            closeBracket = j;
            break;
          }
        }

        if (closeBracket > i + 1) {
          if (text[closeBracket + 1] === "(") {
            i = closeBracket + 1;
            continue;
          }
          const inner = text.slice(i + 1, closeBracket);
          if (parseCitationCluster(inner)) {
            clusters.push(inner);
            i = closeBracket + 1;
            continue;
          }
        }
      }
      i += 1;
    }
  }

  return clusters;
}

function splitNonEmptyBlocksWithOffsets(
  markdown: string,
): Array<{ start: number; end: number; text: string }> {
  const blocks: Array<{ start: number; end: number; text: string }> = [];
  const blankLineRe = /\r?\n(?:[ \t]*\r?\n)+/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = blankLineRe.exec(markdown)) !== null) {
    const raw = markdown.slice(lastIdx, match.index);
    const trimmed = raw.trim();
    if (trimmed) {
      blocks.push({ start: lastIdx, end: match.index, text: trimmed });
    }
    lastIdx = match.index + match[0].length;
  }

  if (lastIdx < markdown.length) {
    const raw = markdown.slice(lastIdx);
    const trimmed = raw.trim();
    if (trimmed) {
      blocks.push({ start: lastIdx, end: markdown.length, text: trimmed });
    }
  }

  return blocks;
}

/**
 * Construct a comment SelectionAnchor directly from raw Markdown offsets.
 */
export function buildSelectionAnchorFromMarkdownOffset(
  markdown: string,
  start: number,
  end: number,
): SelectionAnchor | null {
  const source = String(markdown ?? "");
  const safeStart = Math.max(0, Math.min(start, source.length));
  const safeEnd = Math.max(safeStart, Math.min(end, source.length));
  if (safeEnd <= safeStart) return null;

  const exact = source.slice(safeStart, safeEnd);
  if (!exact.trim()) return null;

  const prefix = source.slice(Math.max(0, safeStart - 64), safeStart);
  const suffix = source.slice(safeEnd, Math.min(source.length, safeEnd + 64));

  const headings = extractMarkdownHeadingsWithOffsets(source);
  const headingStack: Array<{ level: number; text: string }> = [];
  for (const h of headings) {
    if (h.startOffset > safeStart) break;
    while (
      headingStack.length > 0 &&
      (headingStack[headingStack.length - 1]?.level ?? 0) >= h.level
    ) {
      headingStack.pop();
    }
    headingStack.push({ level: h.level, text: h.text });
  }
  const headingPath = headingStack.map((item) => item.text);

  const blocks = splitNonEmptyBlocksWithOffsets(source);
  let blockBefore = "";
  let blockAfter = "";
  if (blocks.length > 0) {
    let firstIdx = -1;
    let lastIdx = -1;
    for (let i = 0; i < blocks.length; i += 1) {
      const b = blocks[i];
      if (!b) continue;
      if (Math.max(safeStart, b.start) < Math.min(safeEnd, b.end)) {
        if (firstIdx === -1) firstIdx = i;
        lastIdx = i;
      }
    }
    if (firstIdx >= 0) {
      blockBefore =
        firstIdx > 0 ? (blocks[firstIdx - 1]?.text ?? "").slice(-80) : "";
      blockAfter =
        lastIdx + 1 < blocks.length
          ? (blocks[lastIdx + 1]?.text ?? "").slice(0, 80)
          : "";
    } else {
      let beforeIdx = -1;
      let afterIdx = -1;
      for (let i = 0; i < blocks.length; i += 1) {
        const b = blocks[i];
        if (!b) continue;
        if (b.end <= safeStart) beforeIdx = i;
        else if (b.start >= safeEnd && afterIdx === -1) afterIdx = i;
      }
      blockBefore =
        beforeIdx >= 0 ? (blocks[beforeIdx]?.text ?? "").slice(-80) : "";
      blockAfter =
        afterIdx >= 0 ? (blocks[afterIdx]?.text ?? "").slice(0, 80) : "";
    }
  }

  const docRatio =
    source.length > 0 ? Number((safeStart / source.length).toFixed(4)) : 0;

  return {
    exact,
    prefix,
    suffix,
    headingPath,
    approxCharOffset: safeStart,
    blockBefore,
    blockAfter,
    docRatio,
  };
}

function findAllSubstrings(haystack: string, needle: string): number[] {
  if (!needle) return [];
  const offsets: number[] = [];
  let idx = haystack.indexOf(needle);
  while (idx >= 0) {
    offsets.push(idx);
    idx = haystack.indexOf(needle, idx + Math.max(1, needle.length));
  }
  return offsets;
}

function scoreContextMatch(
  text: string,
  offset: number,
  length: number,
  prefix: string,
  suffix: string,
): number {
  let score = 0;
  if (prefix) {
    const before = text.slice(Math.max(0, offset - prefix.length), offset);
    if (before === prefix) {
      score += prefix.length * 4;
    } else {
      const tailLen = Math.min(24, prefix.length);
      if (before.endsWith(prefix.slice(-tailLen))) score += tailLen * 2;
    }
  }
  if (suffix) {
    const end = offset + length;
    const after = text.slice(end, end + suffix.length);
    if (after === suffix) {
      score += suffix.length * 4;
    } else {
      const headLen = Math.min(24, suffix.length);
      if (after.startsWith(suffix.slice(0, headLen))) score += headLen * 2;
    }
  }
  return score;
}

/**
 * Locate an anchor's character span `[start, end]` inside raw Markdown source,
 * supporting both exact quotes and collapsed point anchors.
 */
export function locateAnchorOffsetInMarkdown(
  markdown: string,
  anchor: SelectionAnchor | null | undefined,
): { start: number; end: number } | null {
  if (!anchor) return null;
  const source = String(markdown ?? "");
  const exact = String(anchor.exact ?? "");
  const prefix = String(anchor.prefix ?? "");
  const suffix = String(anchor.suffix ?? "");
  const approx =
    typeof anchor.approxCharOffset === "number" &&
    Number.isFinite(anchor.approxCharOffset)
      ? anchor.approxCharOffset
      : 0;

  if (exact.trim()) {
    const candidates: Array<{ needle: string }> = [{ needle: exact }];
    if (exact.includes("\n")) {
      const crlf = exact.replace(/\r?\n/g, "\r\n");
      if (crlf !== exact) candidates.push({ needle: crlf });
      const lf = exact.replace(/\r\n?/g, "\n");
      if (lf !== exact) candidates.push({ needle: lf });
    }
    const trimmed = exact.trim();
    if (trimmed !== exact) candidates.push({ needle: trimmed });

    for (const cand of candidates) {
      const matches = findAllSubstrings(source, cand.needle);
      if (matches.length === 0) continue;
      let best = matches[0] ?? 0;
      let bestScore = -Infinity;
      for (const pos of matches) {
        const total =
          scoreContextMatch(source, pos, cand.needle.length, prefix, suffix) -
          Math.abs(pos - approx) * 0.001;
        if (total > bestScore) {
          bestScore = total;
          best = pos;
        }
      }
      return { start: best, end: best + cand.needle.length };
    }
    return null;
  }

  // Collapsed anchor
  if (!prefix.trim() && !suffix.trim()) {
    const pos = Math.max(0, Math.min(source.length, Math.round(approx)));
    return { start: pos, end: pos };
  }

  const attemptCollapsed = (usePrefix: string, useSuffix: string) => {
    for (const len of [64, 24, 8]) {
      const pTail = usePrefix.slice(-len).trimStart();
      const sHead = useSuffix.slice(0, len).trimEnd();
      let bestPos = -1;
      let bestScore = -Infinity;
      const consider = (pos: number) => {
        let score = 0;
        if (
          pTail &&
          source.slice(Math.max(0, pos - pTail.length), pos) === pTail
        ) {
          score += pTail.length * 2;
        }
        if (sHead && source.startsWith(sHead, pos)) {
          score += sHead.length * 2;
        }
        score -= Math.abs(pos - approx) * 0.001;
        if (score > bestScore) {
          bestScore = score;
          bestPos = pos;
        }
      };

      if (pTail) {
        for (const occ of findAllSubstrings(source, pTail)) {
          consider(occ + pTail.length);
        }
      }
      if (sHead) {
        for (const occ of findAllSubstrings(source, sHead)) {
          consider(occ);
        }
      }
      if (bestPos >= 0) {
        return { start: bestPos, end: bestPos };
      }
    }
    return null;
  };

  return (
    attemptCollapsed(prefix, suffix) ??
    attemptCollapsed(prefix.replace(/\n+$/, ""), suffix.replace(/^\n+/, ""))
  );
}

/**
 * Apply 2-space Tab / Shift+Tab indentation to a Markdown source textarea value
 * and return the updated value + selection offsets.
 */
export function applySourceTabIndent(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  shiftKey: boolean,
): { value: string; selectionStart: number; selectionEnd: number } {
  const s = Math.max(0, Math.min(selectionStart, value.length));
  const e = Math.max(s, Math.min(selectionEnd, value.length));

  if (!shiftKey && s === e) {
    return {
      value: `${value.slice(0, s)}  ${value.slice(e)}`,
      selectionStart: s + 2,
      selectionEnd: s + 2,
    };
  }

  const lineStart = s === 0 ? 0 : value.lastIndexOf("\n", s - 1) + 1;
  const searchEndFrom = e > lineStart && value[e - 1] === "\n" ? e - 1 : e;
  const nlAfter = value.indexOf("\n", searchEndFrom);
  const lineEnd = nlAfter >= 0 ? nlAfter : value.length;

  const block = value.slice(lineStart, lineEnd);
  const lines = block.split("\n");

  if (!shiftKey) {
    const indented = lines.map((line) => `  ${line}`).join("\n");
    return {
      value: `${value.slice(0, lineStart)}${indented}${value.slice(lineEnd)}`,
      selectionStart: s + 2,
      selectionEnd: e + lines.length * 2,
    };
  }

  let shiftS = 0;
  let shiftE = 0;
  let curLineOffset = lineStart;
  const unindentedLines = lines.map((line) => {
    let removed = 0;
    if (line.startsWith("  ")) removed = 2;
    else if (line.startsWith("\t") || line.startsWith(" ")) removed = 1;

    if (s > curLineOffset) {
      shiftS += Math.min(removed, s - curLineOffset);
    }
    if (e > curLineOffset) {
      shiftE += Math.min(removed, e - curLineOffset);
    }
    curLineOffset += line.length + 1;
    return removed > 0 ? line.slice(removed) : line;
  });

  const nextBlock = unindentedLines.join("\n");
  return {
    value: `${value.slice(0, lineStart)}${nextBlock}${value.slice(lineEnd)}`,
    selectionStart: Math.max(lineStart, s - shiftS),
    selectionEnd: Math.max(Math.max(lineStart, s - shiftS), e - shiftE),
  };
}
