/**
 * Pure Markdown outline extraction, anchor resolution, bounded section reading,
 * compact diffing, and safe edit-proposal application.
 *
 * Intentionally Node/DOM-free so both Electron main and Vite renderer utilities
 * can share the exact same behavior.
 */

const MAX_READ_LINES = 250;

/**
 * Extract the heading breadcrumb stack at a given 1-based line number.
 * @param {Array<{ level: number, text: string, startLine: number }>} outline
 * @param {number} lineNo
 * @returns {string[]}
 */
function extractHeadingPathAtLine(outline, lineNo) {
  /** @type {Array<{ level: number, text: string }>} */
  const stack = [];
  for (const h of outline ?? []) {
    if (h.startLine > lineNo) break;
    while (stack.length > 0 && (stack[stack.length - 1]?.level ?? 0) >= h.level) {
      stack.pop();
    }
    if (h.text) stack.push({ level: h.level, text: h.text });
  }
  return stack.map((item) => item.text);
}

/**
 * Compute 1-based line start offsets for a Markdown document.
 * @param {string} markdown
 * @returns {{ lines: string[], lineStarts: number[] }}
 */
export function splitLinesWithOffsets(markdown) {
  const text = String(markdown ?? "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  /** @type {number[]} */
  const lineStarts = [];
  let offset = 0;
  for (const line of lines) {
    lineStarts.push(offset);
    offset += line.length + 1;
  }
  return { lines, lineStarts };
}

/**
 * Convert a 0-based character offset to a 1-based line number.
 * @param {number[]} lineStarts
 * @param {number} offset
 * @returns {number}
 */
export function offsetToLine(lineStarts, offset) {
  if (lineStarts.length === 0) return 1;
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const start = lineStarts[mid] ?? 0;
    if (start <= offset) {
      if (mid + 1 >= lineStarts.length || (lineStarts[mid + 1] ?? 0) > offset) {
        return mid + 1;
      }
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return 1;
}

/**
 * Extract Markdown headings (`#`..`####`) skipping fenced code blocks,
 * along with inclusive 1-based section line ranges `[startLine, endLine]`.
 * @param {string} markdown
 * @returns {Array<{ index: number, level: number, text: string, startLine: number, endLine: number }>}
 */
export function extractMarkdownOutline(markdown) {
  const { lines } = splitLinesWithOffsets(markdown);
  /** @type {Array<{ index: number, level: number, text: string, startLine: number, endLine: number }>} */
  const headings = [];
  let inFence = false;
  let fenceChar = "";

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch?.[1]) {
      const marker = fenceMatch[1][0] ?? "";
      if (!inFence) {
        inFence = true;
        fenceChar = marker;
      } else if (marker === fenceChar) {
        inFence = false;
        fenceChar = "";
      }
      continue;
    }
    if (inFence) continue;

    const match = /^(#{1,4})\s+(.+?)\s*$/.exec(line);
    if (match?.[1] && match[2]) {
      const text = match[2].replace(/\s+#+\s*$/, "").trim();
      if (!text) continue;
      headings.push({
        index: headings.length,
        level: match[1].length,
        text,
        startLine: i + 1,
        endLine: lines.length,
      });
    }
  }

  for (let i = 0; i < headings.length; i += 1) {
    const current = headings[i];
    if (!current) continue;
    for (let j = i + 1; j < headings.length; j += 1) {
      const next = headings[j];
      if (next && next.level <= current.level) {
        current.endLine = Math.max(current.startLine, next.startLine - 1);
        break;
      }
    }
  }

  return headings;
}

/**
 * Render an outline into compact prompt text, optionally annotating headings
 * that contain active virtual inline notes.
 * @param {Array<{ index: number, level: number, text: string, startLine: number, endLine: number }>} outline
 * @param {Map<number, number> | Record<number, number>} [noteCounts]
 * @returns {string}
 */
export function formatOutlineForPrompt(outline, noteCounts) {
  if (!outline || outline.length === 0) {
    return "（暂无标题大纲）";
  }
  const getCount = (idx) => {
    if (!noteCounts) return 0;
    if (noteCounts instanceof Map) return noteCounts.get(idx) ?? 0;
    return Number(noteCounts[idx] ?? 0);
  };

  return outline
    .map((item) => {
      const hashes = "#".repeat(item.level);
      const count = getCount(item.index);
      const noteSuffix = count > 0 ? `, ${count} note${count > 1 ? "s" : ""}` : "";
      return `- [L${item.startLine}-L${item.endLine}${noteSuffix}] ${hashes} ${item.text}`;
    })
    .join("\n");
}

/**
 * Find all exact occurrence offsets of `needle` inside `haystack`.
 * @param {string} haystack
 * @param {string} needle
 * @returns {number[]}
 */
function findAllOccurrences(haystack, needle) {
  if (!needle) return [];
  /** @type {number[]} */
  const offsets = [];
  let idx = haystack.indexOf(needle);
  while (idx >= 0) {
    offsets.push(idx);
    idx = haystack.indexOf(needle, idx + Math.max(1, needle.length));
  }
  return offsets;
}

/**
 * Score how well an occurrence at `offset` matches surrounding `prefix` / `suffix`.
 * @param {string} text
 * @param {number} offset
 * @param {number} length
 * @param {string} prefix
 * @param {string} suffix
 * @returns {number}
 */
function scoreSurroundings(text, offset, length, prefix, suffix) {
  let score = 0;
  if (prefix) {
    const actualBefore = text.slice(Math.max(0, offset - prefix.length), offset);
    if (actualBefore === prefix) {
      score += prefix.length * 4;
    } else {
      const tailLen = Math.min(24, prefix.length);
      if (actualBefore.endsWith(prefix.slice(-tailLen))) score += tailLen * 2;
    }
  }
  if (suffix) {
    const end = offset + length;
    const actualAfter = text.slice(end, end + suffix.length);
    if (actualAfter === suffix) {
      score += suffix.length * 4;
    } else {
      const headLen = Math.min(24, suffix.length);
      if (actualAfter.startsWith(suffix.slice(0, headLen))) score += headLen * 2;
    }
  }
  return score;
}

/**
 * Compute bounded O(ND) Myers diff operations over element arrays `a` and `b`.
 * Returns `null` when edit distance exceeds `maxD`.
 *
 * @template T
 * @param {T[]} a
 * @param {T[]} b
 * @param {number} [maxD]
 * @returns {Array<{ type: "equal" | "replace", aStart: number, aEnd: number, bStart: number, bEnd: number }> | null}
 */
function myersDiffOps(a, b, maxD = 200) {
  const nTotal = a.length;
  const mTotal = b.length;
  let lead = 0;
  while (lead < nTotal && lead < mTotal && a[lead] === b[lead]) {
    lead += 1;
  }
  let trail = 0;
  while (
    trail < nTotal - lead &&
    trail < mTotal - lead &&
    a[nTotal - 1 - trail] === b[mTotal - 1 - trail]
  ) {
    trail += 1;
  }

  /** @type {Array<{ type: "equal" | "replace", aStart: number, aEnd: number, bStart: number, bEnd: number }>} */
  const result = [];
  if (lead > 0) {
    result.push({ type: "equal", aStart: 0, aEnd: lead, bStart: 0, bEnd: lead });
  }

  const aMidEnd = nTotal - trail;
  const bMidEnd = mTotal - trail;
  const n = aMidEnd - lead;
  const m = bMidEnd - lead;

  if (n > 0 || m > 0) {
    if (n === 0 || m === 0) {
      result.push({
        type: "replace",
        aStart: lead,
        aEnd: aMidEnd,
        bStart: lead,
        bEnd: bMidEnd,
      });
    } else {
      const max = Math.min(maxD, n + m);
      const offset = max;
      const v = new Int32Array(2 * max + 1);
      /** @type {Int32Array[]} */
      const trace = [];
      let solvedD = -1;

      outer: for (let d = 0; d <= max; d += 1) {
        trace.push(v.slice());
        for (let k = -d; k <= d; k += 2) {
          let x;
          if (k === -d || (k !== d && (v[k - 1 + offset] ?? 0) < (v[k + 1 + offset] ?? 0))) {
            x = v[k + 1 + offset] ?? 0;
          } else {
            x = (v[k - 1 + offset] ?? 0) + 1;
          }
          let y = x - k;
          while (x < n && y < m && a[lead + x] === b[lead + y]) {
            x += 1;
            y += 1;
          }
          v[k + offset] = x;
          if (x >= n && y >= m) {
            solvedD = d;
            break outer;
          }
        }
      }

      if (solvedD < 0) {
        return null;
      }

      /** @type {Array<{ type: "equal" | "replace", aStart: number, aEnd: number, bStart: number, bEnd: number }>} */
      const revOps = [];
      const pushOp = (type, aS, aE, bS, bE) => {
        if (aS === aE && bS === bE) return;
        const absAS = lead + aS;
        const absAE = lead + aE;
        const absBS = lead + bS;
        const absBE = lead + bE;
        const top = revOps[revOps.length - 1];
        if (top && top.type === type && top.aStart === absAE && top.bStart === absBE) {
          top.aStart = absAS;
          top.bStart = absBS;
        } else {
          revOps.push({ type, aStart: absAS, aEnd: absAE, bStart: absBS, bEnd: absBE });
        }
      };

      let x = n;
      let y = m;
      for (let d = solvedD; d >= 1; d -= 1) {
        const prevV = trace[d];
        if (!prevV) return null;
        const k = x - y;
        const prevK =
          k === -d ||
          (k !== d && (prevV[k - 1 + offset] ?? 0) < (prevV[k + 1 + offset] ?? 0))
            ? k + 1
            : k - 1;
        const prevX = prevV[prevK + offset] ?? 0;
        const prevY = prevX - prevK;

        if (x > prevX && y > prevY) {
          const snakeLen = Math.min(x - prevX, y - prevY);
          const snakeStartX = x - snakeLen;
          const snakeStartY = y - snakeLen;
          pushOp("equal", snakeStartX, x, snakeStartY, y);
          x = snakeStartX;
          y = snakeStartY;
        }

        if (prevX < x || prevY < y) {
          pushOp("replace", prevX, x, prevY, y);
        }
        x = prevX;
        y = prevY;
      }

      if (x > 0 && y > 0) {
        pushOp("equal", 0, x, 0, y);
      }

      for (let i = revOps.length - 1; i >= 0; i -= 1) {
        const op = revOps[i];
        if (!op) continue;
        const last = result[result.length - 1];
        if (last && last.type === op.type && last.aEnd === op.aStart && last.bEnd === op.bStart) {
          last.aEnd = op.aEnd;
          last.bEnd = op.bEnd;
        } else {
          result.push({ ...op });
        }
      }
    }
  }

  if (trail > 0) {
    const last = result[result.length - 1];
    if (last && last.type === "equal") {
      last.aEnd = nTotal;
      last.bEnd = mTotal;
    } else {
      result.push({
        type: "equal",
        aStart: aMidEnd,
        aEnd: nTotal,
        bStart: bMidEnd,
        bEnd: mTotal,
      });
    }
  }

  return result;
}

function splitLinesKeepingNewline(text) {
  /** @type {string[]} */
  const out = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") {
      out.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) {
    out.push(text.slice(start));
  }
  return out;
}

function tokenizeDiffUnits(text) {
  return text.match(/[A-Za-z0-9_]+|[ \t]+|\n|./gu) ?? [];
}

function splitClauseUnits(text) {
  return text.match(/[^。！？.!?\n;；]+[。！？.!?\n;；]*|[。！？.!?\n;；]+/gu) ?? [text];
}

function trimHunkEdges(oldText, newText, oldStart, oldEnd, newStart, newEnd) {
  let oS = oldStart;
  let oE = oldEnd;
  let nS = newStart;
  let nE = newEnd;
  while (oS < oE && nS < nE && oldText[oS] === newText[nS]) {
    oS += 1;
    nS += 1;
  }
  while (oE > oS && nE > nS && oldText[oE - 1] === newText[nE - 1]) {
    oE -= 1;
    nE -= 1;
  }
  return {
    oldStart: oS,
    oldEnd: oE,
    newStart: nS,
    newEnd: nE,
    replacement: newText.slice(nS, nE),
  };
}

function opsToHunks(oldUnits, newUnits, ops, baseOldOffset, baseNewOffset, oldText, newText) {
  /** @type {number[]} */
  const oldOffsets = new Array(oldUnits.length + 1);
  oldOffsets[0] = baseOldOffset;
  for (let i = 0; i < oldUnits.length; i += 1) {
    oldOffsets[i + 1] = (oldOffsets[i] ?? baseOldOffset) + (oldUnits[i]?.length ?? 0);
  }
  /** @type {number[]} */
  const newOffsets = new Array(newUnits.length + 1);
  newOffsets[0] = baseNewOffset;
  for (let i = 0; i < newUnits.length; i += 1) {
    newOffsets[i + 1] = (newOffsets[i] ?? baseNewOffset) + (newUnits[i]?.length ?? 0);
  }

  /** @type {Array<{ oldStart: number, oldEnd: number, newStart: number, newEnd: number, replacement: string }>} */
  const hunks = [];
  for (const op of ops) {
    if (op.type !== "replace") continue;
    const h = trimHunkEdges(
      oldText,
      newText,
      oldOffsets[op.aStart] ?? baseOldOffset,
      oldOffsets[op.aEnd] ?? baseOldOffset,
      newOffsets[op.bStart] ?? baseNewOffset,
      newOffsets[op.bEnd] ?? baseNewOffset,
    );
    if (h.oldEnd > h.oldStart || h.newEnd > h.newStart) {
      hunks.push(h);
    }
  }
  return hunks;
}

function refineIntraBlockHunks(oldText, newText, oldStart, oldEnd, newStart, newEnd, depth = 0) {
  const subOld = oldText.slice(oldStart, oldEnd);
  const subNew = newText.slice(newStart, newEnd);
  if (!subOld && !subNew) return [];
  if (!subOld || !subNew) {
    return [{ oldStart, oldEnd, newStart, newEnd, replacement: subNew }];
  }
  if (
    subOld.length >= 6 &&
    subNew.length >= 6 &&
    diceBigramSimilarity(subOld, subNew) === 0
  ) {
    return [{ oldStart, oldEnd, newStart, newEnd, replacement: subNew }];
  }

  const oldTokens = tokenizeDiffUnits(subOld);
  const newTokens = tokenizeDiffUnits(subNew);
  if (oldTokens.length <= 1500 && newTokens.length <= 1500) {
    const ops = myersDiffOps(oldTokens, newTokens, 160);
    if (ops) {
      return opsToHunks(oldTokens, newTokens, ops, oldStart, newStart, oldText, newText);
    }
  }

  if (depth === 0) {
    const oldClauses = splitClauseUnits(subOld);
    const newClauses = splitClauseUnits(subNew);
    if (oldClauses.length > 1 || newClauses.length > 1) {
      const clauseOps = myersDiffOps(oldClauses, newClauses, 128);
      if (clauseOps) {
        const coarse = opsToHunks(
          oldClauses,
          newClauses,
          clauseOps,
          oldStart,
          newStart,
          oldText,
          newText,
        );
        /** @type {Array<{ oldStart: number, oldEnd: number, newStart: number, newEnd: number, replacement: string }>} */
        const refined = [];
        for (const h of coarse) {
          if (h.oldEnd > h.oldStart && h.newEnd > h.newStart) {
            refined.push(
              ...refineIntraBlockHunks(
                oldText,
                newText,
                h.oldStart,
                h.oldEnd,
                h.newStart,
                h.newEnd,
                1,
              ),
            );
          } else {
            refined.push(h);
          }
        }
        return refined;
      }
    }
  }

  return [{ oldStart, oldEnd, newStart, newEnd, replacement: subNew }];
}

function isSpuriousCoincidenceGap(oldText, h1, h2) {
  const isReplace1 = h1.oldEnd > h1.oldStart && h1.newEnd > h1.newStart;
  const isReplace2 = h2.oldEnd > h2.oldStart && h2.newEnd > h2.newStart;
  // Never coalesce across pure insertions or pure deletions
  if (!isReplace1 || !isReplace2) return false;

  const gap = oldText.slice(h1.oldEnd, h2.oldStart);
  if (!gap) return true;
  if (/^[\s.,;:!?，。；：！？、'"()（）[\]【】—–-]+$/.test(gap)) {
    return true;
  }
  const trimmedLen = gap.trim().length;
  if (trimmedLen <= 2) {
    const changeMass =
      h1.oldEnd -
      h1.oldStart +
      (h1.newEnd - h1.newStart) +
      (h2.oldEnd - h2.oldStart) +
      (h2.newEnd - h2.newStart);
    return changeMass >= trimmedLen * 8;
  }
  return false;
}

/**
 * Compute fine-grained ordered diff hunks between `oldText` and `newText`
 * using a two-stage (line/block -> token) bounded Myers diff so multi-paragraph
 * or whole-paragraph rewrites preserve anchors on untouched spans.
 *
 * @param {string} rawOldText
 * @param {string} rawNewText
 * @returns {Array<{ oldStart: number, oldEnd: number, newStart: number, newEnd: number, replacement: string }>}
 */
export function computeTextDiffHunks(rawOldText, rawNewText) {
  const oldText = String(rawOldText ?? "").replace(/\r\n?/g, "\n");
  const newText = String(rawNewText ?? "").replace(/\r\n?/g, "\n");
  if (oldText === newText) return [];

  let p = 0;
  const minPS = Math.min(oldText.length, newText.length);
  while (p < minPS && oldText[p] === newText[p]) {
    p += 1;
  }
  let s = 0;
  while (
    s < oldText.length - p &&
    s < newText.length - p &&
    oldText[oldText.length - 1 - s] === newText[newText.length - 1 - s]
  ) {
    s += 1;
  }

  const oldMidEnd = oldText.length - s;
  const newMidEnd = newText.length - s;
  if (oldMidEnd === p || newMidEnd === p) {
    return [
      {
        oldStart: p,
        oldEnd: oldMidEnd,
        newStart: p,
        newEnd: newMidEnd,
        replacement: newText.slice(p, newMidEnd),
      },
    ];
  }

  const oldMid = oldText.slice(p, oldMidEnd);
  const newMid = newText.slice(p, newMidEnd);

  /** @type {Array<{ oldStart: number, oldEnd: number, newStart: number, newEnd: number, replacement: string }>} */
  let rawHunks = [];

  if (oldMid.includes("\n") || newMid.includes("\n")) {
    const oldLines = splitLinesKeepingNewline(oldMid);
    const newLines = splitLinesKeepingNewline(newMid);
    const lineOps =
      oldLines.length <= 4000 && newLines.length <= 4000
        ? myersDiffOps(oldLines, newLines, 256)
        : null;

    if (lineOps) {
      const coarse = opsToHunks(oldLines, newLines, lineOps, p, p, oldText, newText);
      for (const h of coarse) {
        if (
          h.oldEnd > h.oldStart &&
          h.newEnd > h.newStart &&
          h.oldEnd - h.oldStart <= 24_000 &&
          h.newEnd - h.newStart <= 24_000
        ) {
          rawHunks.push(
            ...refineIntraBlockHunks(oldText, newText, h.oldStart, h.oldEnd, h.newStart, h.newEnd),
          );
        } else {
          rawHunks.push(h);
        }
      }
    } else {
      rawHunks = [{ oldStart: p, oldEnd: oldMidEnd, newStart: p, newEnd: newMidEnd, replacement: newMid }];
    }
  } else {
    rawHunks = refineIntraBlockHunks(oldText, newText, p, oldMidEnd, p, newMidEnd);
  }

  if (rawHunks.length === 0) return [];

  /** @type {Array<{ oldStart: number, oldEnd: number, newStart: number, newEnd: number, replacement: string }>} */
  const coalesced = [];
  for (const next of rawHunks) {
    const prev = coalesced[coalesced.length - 1];
    if (prev && isSpuriousCoincidenceGap(oldText, prev, next)) {
      prev.oldEnd = next.oldEnd;
      prev.newEnd = next.newEnd;
      prev.replacement = newText.slice(prev.newStart, prev.newEnd);
    } else {
      coalesced.push({ ...next });
    }
  }

  return coalesced
    .map((h) => trimHunkEdges(oldText, newText, h.oldStart, h.oldEnd, h.newStart, h.newEnd))
    .filter((h) => h.oldEnd > h.oldStart || h.newEnd > h.newStart);
}

/**
 * Split Markdown into blank-line-separated non-empty blocks with source offsets.
 * @param {string} markdown
 */
function splitNonEmptyBlocksWithOffsets(markdown) {
  const text = String(markdown ?? "").replace(/\r\n?/g, "\n");
  /** @type {Array<{ start: number, end: number, raw: string }>} */
  const blocks = [];
  const sepRe = /\n[ \t]*\n+/g;
  let cursor = 0;
  let match;
  while ((match = sepRe.exec(text)) !== null) {
    const chunk = text.slice(cursor, match.index);
    const trimmed = chunk.trim();
    if (trimmed) {
      const lead = chunk.length - chunk.trimStart().length;
      const trail = chunk.length - chunk.trimEnd().length;
      blocks.push({
        start: cursor + lead,
        end: match.index - trail,
        raw: trimmed,
      });
    }
    cursor = match.index + match[0].length;
  }
  const tail = text.slice(cursor);
  const tailTrimmed = tail.trim();
  if (tailTrimmed) {
    const lead = tail.length - tail.trimStart().length;
    const trail = tail.length - tail.trimEnd().length;
    blocks.push({
      start: cursor + lead,
      end: text.length - trail,
      raw: tailTrimmed,
    });
  }
  return blocks;
}

/**
 * Extract lightweight sibling block fingerprints around `[startOffset, endOffset]`
 * so comments survive complete paragraph rewrites when adjacent blocks remain intact.
 *
 * @param {string} markdown
 * @param {number} startOffset
 * @param {number} endOffset
 * @returns {{ blockBefore: string, blockAfter: string, docRatio: number }}
 */
export function extractBlockContextAt(markdown, startOffset, endOffset) {
  const text = String(markdown ?? "").replace(/\r\n?/g, "\n");
  const blocks = splitNonEmptyBlocksWithOffsets(text);
  const safeStart = Math.max(0, Math.min(text.length, Number(startOffset) || 0));
  const safeEnd = Math.max(safeStart, Math.min(text.length, Number(endOffset) || safeStart));
  const docRatio = text.length > 0 ? Number((safeStart / text.length).toFixed(4)) : 0;

  if (blocks.length === 0) {
    return { blockBefore: "", blockAfter: "", docRatio };
  }

  let firstBlockIdx = -1;
  let lastBlockIdx = -1;
  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i];
    if (!b) continue;
    const overlaps =
      safeStart === safeEnd
        ? safeStart >= b.start && safeStart <= b.end
        : Math.max(safeStart, b.start) < Math.min(safeEnd, b.end);
    if (overlaps) {
      if (firstBlockIdx === -1) firstBlockIdx = i;
      lastBlockIdx = i;
    }
  }

  if (firstBlockIdx === -1) {
    // Point lies between blocks; bracket using nearest before/after blocks
    let beforeIdx = -1;
    let afterIdx = -1;
    for (let i = 0; i < blocks.length; i += 1) {
      const b = blocks[i];
      if (!b) continue;
      if (b.end <= safeStart) beforeIdx = i;
      else if (b.start >= safeEnd && afterIdx === -1) afterIdx = i;
    }
    return {
      blockBefore: beforeIdx >= 0 ? (blocks[beforeIdx]?.raw ?? "").slice(-80) : "",
      blockAfter: afterIdx >= 0 ? (blocks[afterIdx]?.raw ?? "").slice(0, 80) : "",
      docRatio,
    };
  }

  return {
    blockBefore: firstBlockIdx > 0 ? (blocks[firstBlockIdx - 1]?.raw ?? "").slice(-80) : "",
    blockAfter:
      lastBlockIdx + 1 < blocks.length ? (blocks[lastBlockIdx + 1]?.raw ?? "").slice(0, 80) : "",
    docRatio,
  };
}

/**
 * Normalize whitespace runs while retaining a mapping back to original indices.
 * @param {string} text
 * @returns {{ normalized: string, map: number[] }}
 */
function normalizeWithIndexMap(text) {
  let normalized = "";
  /** @type {number[]} */
  const map = [];
  let inSpace = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? "";
    if (/\s/.test(ch)) {
      if (!inSpace && normalized.length > 0) {
        normalized += " ";
        map.push(i);
      }
      inSpace = true;
    } else {
      normalized += ch;
      map.push(i);
      inSpace = false;
    }
  }

  return { normalized: normalized.trimEnd(), map };
}

/**
 * Check whether `text[start]` opens an inline Markdown link `[label](url)`
 * (excluding images `![alt](src)`).
 * @param {string} text
 * @param {number} start
 * @returns {{ labelStart: number, labelEnd: number, endIndex: number } | null}
 */
function matchMarkdownLinkAt(text, start) {
  if (text[start] !== "[") return null;
  if (start > 0 && text[start - 1] === "!") {
    let backslashes = 0;
    for (let k = start - 2; k >= 0 && text[k] === "\\"; k -= 1) {
      backslashes += 1;
    }
    if (backslashes % 2 === 0) return null;
  }

  let bracketDepth = 1;
  let closeBracket = -1;
  for (let j = start + 1; j < text.length; j += 1) {
    const c = text[j] ?? "";
    if (c === "\n") return null;
    if (c === "\\") {
      j += 1;
      continue;
    }
    if (c === "[") bracketDepth += 1;
    else if (c === "]") {
      bracketDepth -= 1;
      if (bracketDepth === 0) {
        closeBracket = j;
        break;
      }
    }
  }
  if (closeBracket <= start + 1 || text[closeBracket + 1] !== "(") {
    return null;
  }

  let parenDepth = 1;
  let quote = "";
  for (let j = closeBracket + 2; j < text.length; j += 1) {
    const c = text[j] ?? "";
    if (c === "\n") return null;
    if (c === "\\") {
      j += 1;
      continue;
    }
    if (quote) {
      if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    if (c === "(") parenDepth += 1;
    else if (c === ")") {
      parenDepth -= 1;
      if (parenDepth === 0) {
        return {
          labelStart: start + 1,
          labelEnd: closeBracket,
          endIndex: j,
        };
      }
    }
  }
  return null;
}

function parseMarkdownImageDestAndTitle(innerRaw) {
  const trimmed = String(innerRaw ?? "").trim();
  if (!trimmed) return { src: "", title: "" };

  if (trimmed.startsWith("<")) {
    let endAngle = -1;
    for (let i = 1; i < trimmed.length; i += 1) {
      if (trimmed[i] === "\\") {
        i += 1;
        continue;
      }
      if (trimmed[i] === ">") {
        endAngle = i;
        break;
      }
    }
    if (endAngle > 1) {
      const src = trimmed.slice(1, endAngle).trim();
      const rest = trimmed.slice(endAngle + 1).trim();
      const titleMatch = /^(?:"([^"]*)"|'([^']*)'|\(([^)]*)\))$/.exec(rest);
      const title = titleMatch?.[1] ?? titleMatch?.[2] ?? titleMatch?.[3] ?? "";
      return { src, title };
    }
  }

  let srcEnd = trimmed.length;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i] ?? "";
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      srcEnd = i;
      break;
    }
  }
  const src = trimmed.slice(0, srcEnd).trim();
  const rest = trimmed.slice(srcEnd).trim();
  const titleMatch = /^(?:"([^"]*)"|'([^']*)'|\(([^)]*)\))$/.exec(rest);
  const title = titleMatch?.[1] ?? titleMatch?.[2] ?? titleMatch?.[3] ?? "";
  return { src, title };
}

function matchMarkdownImageAt(text, start) {
  if (text[start] !== "!" || text[start + 1] !== "[") return null;
  if (start > 0 && text[start - 1] === "\\") {
    let bs = 0;
    for (let k = start - 1; k >= 0 && text[k] === "\\"; k -= 1) bs += 1;
    if (bs % 2 === 1) return null;
  }

  let bracketDepth = 1;
  let closeBracket = -1;
  for (let i = start + 2; i < text.length; i += 1) {
    const ch = text[i] ?? "";
    if (ch === "\n") return null;
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "[") bracketDepth += 1;
    else if (ch === "]") {
      bracketDepth -= 1;
      if (bracketDepth === 0) {
        closeBracket = i;
        break;
      }
    }
  }
  if (closeBracket < 0 || text[closeBracket + 1] !== "(") return null;

  let parenDepth = 1;
  let quote = "";
  let closeParen = -1;
  for (let i = closeBracket + 2; i < text.length; i += 1) {
    const ch = text[i] ?? "";
    if (ch === "\n") return null;
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "(") parenDepth += 1;
    else if (ch === ")") {
      parenDepth -= 1;
      if (parenDepth === 0) {
        closeParen = i;
        break;
      }
    }
  }
  if (closeParen < 0) return null;

  const alt = text.slice(start + 2, closeBracket);
  const { src, title } = parseMarkdownImageDestAndTitle(
    text.slice(closeBracket + 2, closeParen),
  );
  if (!src) return null;
  return {
    start,
    end: closeParen + 1,
    raw: text.slice(start, closeParen + 1),
    alt,
    src,
    title,
  };
}

/**
 * Extract Markdown and inline HTML `<img>` image references outside fenced code blocks.
 * @param {string} markdown
 * @returns {Array<{ start: number, end: number, raw: string, alt: string, src: string, title: string }>}
 */
export function extractMarkdownImageRefs(markdown) {
  const text = String(markdown ?? "").replace(/\r\n?/g, "\n");
  /** @type {Array<{ start: number, end: number, raw: string, alt: string, src: string, title: string }>} */
  const refs = [];

  let offset = 0;
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  const nonFenceRanges = [];

  for (const line of text.split("\n")) {
    const lineStart = offset;
    const lineEnd = offset + line.length;
    offset = lineEnd + 1;

    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch?.[1]) {
      const ch = fenceMatch[1][0] ?? "";
      const len = fenceMatch[1].length;
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
        fenceLen = len;
        continue;
      }
      if (ch === fenceChar && len >= fenceLen) {
        inFence = false;
        fenceChar = "";
        fenceLen = 0;
        continue;
      }
    }
    if (!inFence) {
      nonFenceRanges.push({ start: lineStart, end: lineEnd });
    }
  }

  for (const seg of nonFenceRanges) {
    for (let i = seg.start; i < seg.end; i += 1) {
      if (text[i] === "!" && text[i + 1] === "[") {
        const mdImg = matchMarkdownImageAt(text.slice(0, seg.end), i);
        if (mdImg) {
          refs.push(mdImg);
          i = mdImg.end - 1;
          continue;
        }
      }
      if (text[i] === "<" && /^<img\b/i.test(text.slice(i, Math.min(seg.end, i + 8)))) {
        const rest = text.slice(i, seg.end);
        const tagMatch = /^<img\b([^>]*)>/i.exec(rest);
        if (tagMatch?.[0]) {
          const attrsStr = tagMatch[1] ?? "";
          const srcMatch =
            /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrsStr);
          const altMatch =
            /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrsStr);
          const titleMatch =
            /\btitle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrsStr);
          const src = (srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3] ?? "").trim();
          if (src) {
            refs.push({
              start: i,
              end: i + tagMatch[0].length,
              raw: tagMatch[0],
              alt: altMatch?.[1] ?? altMatch?.[2] ?? "",
              src,
              title: titleMatch?.[1] ?? titleMatch?.[2] ?? "",
            });
            i += tagMatch[0].length - 1;
          }
        }
      }
    }
  }

  return refs;
}

function extractSingleImageSrcFromMarkdown(exact) {
  const trimmed = String(exact ?? "").trim();
  if (!trimmed || trimmed.includes("\n")) return null;
  const refs = extractMarkdownImageRefs(trimmed);
  if (refs.length !== 1) return null;
  const only = refs[0];
  if (!only || only.start !== 0 || only.end !== trimmed.length) return null;
  return only.src || null;
}

/**
 * Strip lightweight Markdown emphasis/inline-code/link/escape/table/math markers while
 * retaining source offsets so ProseMirror plain-text selections match Markdown.
 * @param {string} text
 * @returns {{
 *   stripped: string,
 *   map: number[],
 *   linkSpans: Array<{ start: number, contentStart: number, contentEnd: number, end: number }>,
 * }}
 */
function stripFormattingWithIndexMap(text) {
  let stripped = "";
  /** @type {number[]} */
  const map = [];
  /** @type {Array<{ start: number, contentStart: number, contentEnd: number, end: number }>} */
  const linkSpans = [];
  let inSpace = false;
  let atLineStart = true;

  /**
   * @param {number} startIdx
   * @param {number} endIdx
   * @param {boolean} allowLinks
   */
  function emitRange(startIdx, endIdx, allowLinks) {
    for (let i = startIdx; i < endIdx; i += 1) {
      const ch = text[i] ?? "";
      if (allowLinks && atLineStart && ch !== "\n") {
        const nlIdx = text.indexOf("\n", i);
        const lineEnd = nlIdx >= 0 && nlIdx < endIdx ? nlIdx + 1 : endIdx;
        const remaining = text.slice(i, lineEnd);
        const skippedBlockSyntax =
          /^[ \t]*(?:```+|~~~+)[^\n]*(?:\n|$)/.exec(remaining) ??
          /^[ \t]*\$\$[ \t]*(?:\n|$)/.exec(remaining) ??
          /^[ \t]*\|?(?:[ \t]*:?-{2,}:?[ \t]*\|)+[ \t]*:?-{2,}:?[ \t]*\|?[ \t]*(?:\n|$)/.exec(
            remaining,
          ) ??
          /^[ \t]*\|[ \t]*:?-{2,}:?[ \t]*\|[ \t]*(?:\n|$)/.exec(remaining);
        if (skippedBlockSyntax?.[0]) {
          if (!inSpace && stripped.length > 0) {
            stripped += " ";
            map.push(i);
            inSpace = true;
          }
          i += skippedBlockSyntax[0].length - 1;
          atLineStart = skippedBlockSyntax[0].endsWith("\n");
          continue;
        }
        const linePrefix =
          /^(?:[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|\d+[.)][ \t]+))+/.exec(
            remaining,
          );
        if (linePrefix?.[0]) {
          i += linePrefix[0].length - 1;
          atLineStart = false;
          continue;
        }
        atLineStart = false;
      }

      if (allowLinks && ch === "[") {
        const link = matchMarkdownLinkAt(text, i);
        if (link && link.endIndex < endIdx) {
          const beforeLen = stripped.length;
          emitRange(link.labelStart, link.labelEnd, false);
          if (stripped.length > beforeLen) {
            const firstPos = map[beforeLen] ?? link.labelStart;
            const lastPos = map[stripped.length - 1] ?? link.labelEnd - 1;
            linkSpans.push({
              start: i,
              contentStart: firstPos,
              contentEnd: lastPos + 1,
              end: link.endIndex + 1,
            });
          }
          i = link.endIndex;
          continue;
        }
      }

      if (
        ch === "\\" &&
        i + 1 < endIdx &&
        /[\\`*_{}[\]()#+\-.!&<>~|$]/.test(text[i + 1] ?? "")
      ) {
        stripped += text[i + 1];
        map.push(i + 1);
        inSpace = false;
        i += 1;
        continue;
      }

      if (ch === "*" || ch === "_" || ch === "`" || ch === "~" || ch === "$") {
        continue;
      }
      if (ch === "|" || /\s/.test(ch)) {
        if (!inSpace && stripped.length > 0) {
          stripped += " ";
          map.push(i);
        }
        inSpace = true;
        if (allowLinks && ch === "\n") {
          atLineStart = true;
        }
      } else {
        stripped += ch;
        map.push(i);
        inSpace = false;
      }
    }
  }

  emitRange(0, text.length, true);
  return { stripped: stripped.trimEnd(), map, linkSpans };
}

/**
 * Resolve a SelectionAnchor against a Markdown body using 4-tier matching:
 * 1) exact match scored by prefix/suffix context
 * 2) exact match nearest to `approxCharOffset`
 * 3) whitespace-normalized match
 * 4) formatting/link/escape stripped match
 *
 * @param {string} markdown
 * @param {{
 *   exact?: string,
 *   prefix?: string,
 *   suffix?: string,
 *   headingPath?: string[],
 *   approxCharOffset?: number,
 * } | null | undefined} anchor
 */
/**
 * Find the junction of `prefix` and `suffix` for a collapsed anchor, trying
 * progressively shorter context so rendered-text anchors (from the editor)
 * still match Markdown source. Returns `null` when neither side is found.
 *
 * @param {string} text
 * @param {string} prefix
 * @param {string} suffix
 * @param {number} approx
 * @returns {number | null}
 */
function findCollapsedAnchorOffset(text, prefix, suffix, approx) {
  if (!prefix.trim() && !suffix.trim()) {
    return Math.max(0, Math.min(text.length, Math.round(approx)));
  }
  const attemptSearch = (usePrefix, useSuffix) => {
    for (const len of [64, 24, 8]) {
      const pTail = usePrefix.slice(-len).trimStart();
      const sHead = useSuffix.slice(0, len).trimEnd();
      let bestOffset = -1;
      let bestScore = -Infinity;
      const consider = (offset) => {
        let score = 0;
        if (pTail && text.slice(Math.max(0, offset - pTail.length), offset) === pTail) {
          score += pTail.length * 2;
        }
        if (sHead && text.startsWith(sHead, offset)) score += sHead.length * 2;
        score -= Math.abs(offset - approx) * 0.001;
        if (score > bestScore) {
          bestScore = score;
          bestOffset = offset;
        }
      };
      if (pTail) {
        for (const occ of findAllOccurrences(text, pTail)) consider(occ + pTail.length);
      }
      if (sHead) {
        for (const occ of findAllOccurrences(text, sHead)) consider(occ);
      }
      if (bestOffset >= 0) return bestOffset;
    }
    return null;
  };

  return (
    attemptSearch(prefix, suffix) ??
    attemptSearch(prefix.replace(/\n+$/, ""), suffix.replace(/^\n+/, ""))
  );
}

export function resolveAnchorInMarkdown(markdown, anchor, options = {}) {
  const text = String(markdown ?? "").replace(/\r\n?/g, "\n");
  const exact = typeof anchor?.exact === "string" ? anchor.exact.replace(/\r\n?/g, "\n") : "";
  const prefix = typeof anchor?.prefix === "string" ? anchor.prefix.replace(/\r\n?/g, "\n") : "";
  const suffix = typeof anchor?.suffix === "string" ? anchor.suffix.replace(/\r\n?/g, "\n") : "";
  const approx =
    typeof anchor?.approxCharOffset === "number" && Number.isFinite(anchor.approxCharOffset)
      ? anchor.approxCharOffset
      : 0;

  const { lineStarts } = splitLinesWithOffsets(text);
  const buildAttached = (startOffset, endOffset) => ({
    status: /** @type {const} */ ("attached"),
    startOffset,
    endOffset,
    startLine: offsetToLine(lineStarts, startOffset),
    endLine: offsetToLine(lineStarts, Math.max(startOffset, endOffset - 1)),
    matchedText: text.slice(startOffset, endOffset),
    contextBefore: text.slice(Math.max(0, startOffset - 96), startOffset),
    contextAfter: text.slice(endOffset, Math.min(text.length, endOffset + 96)),
  });

  if (!exact.trim()) {
    // Collapsed anchor: its text was deleted; locate the point where the
    // prefix ends and the suffix begins.
    const point = findCollapsedAnchorOffset(text, prefix, suffix, approx);
    if (point !== null) return buildAttached(point, point);
    return {
      status: /** @type {const} */ ("detached"),
      startOffset: -1,
      endOffset: -1,
      startLine: 0,
      endLine: 0,
      matchedText: "",
      contextBefore: prefix,
      contextAfter: suffix,
    };
  }

  // Tier 1 & Tier 2: exact substring match scored by surroundings + proximity
  const exactMatches = findAllOccurrences(text, exact);
  if (exactMatches.length > 0) {
    let bestOffset = exactMatches[0] ?? 0;
    let bestScore = -Infinity;
    for (const candidate of exactMatches) {
      const ctxScore = scoreSurroundings(text, candidate, exact.length, prefix, suffix);
      const distPenalty = Math.abs(candidate - approx) * 0.001;
      const total = ctxScore - distPenalty;
      if (total > bestScore) {
        bestScore = total;
        bestOffset = candidate;
      }
    }
    return buildAttached(bestOffset, bestOffset + exact.length);
  }

  // Tier 3: whitespace-normalized match
  const normExact = exact.trim().replace(/\s+/g, " ");
  if (normExact.length >= 4) {
    const { normalized, map } = normalizeWithIndexMap(text);
    const normMatches = findAllOccurrences(normalized, normExact);
    if (normMatches.length > 0) {
      let bestNormStart = normMatches[0] ?? 0;
      let bestDist = Infinity;
      for (const candidate of normMatches) {
        const origPos = map[candidate] ?? 0;
        const dist = Math.abs(origPos - approx);
        if (dist < bestDist) {
          bestDist = dist;
          bestNormStart = candidate;
        }
      }
      const startOffset = map[bestNormStart] ?? 0;
      const lastMapPos = map[bestNormStart + normExact.length - 1] ?? startOffset;
      return buildAttached(startOffset, Math.min(text.length, lastMapPos + 1));
    }
  }

  // Tier 4: inline formatting, links & escape stripped match
  const strippedExact = stripFormattingWithIndexMap(exact).stripped;
  /** @type {{ stripped: string, map: number[], linkSpans: Array<{ start: number, contentStart: number, contentEnd: number, end: number }> } | null} */
  let strippedDocFmt = null;
  if (strippedExact.length >= 2) {
    strippedDocFmt = stripFormattingWithIndexMap(text);
    const { stripped, map: fmtMap, linkSpans } = strippedDocFmt;
    const fmtMatches = findAllOccurrences(stripped, strippedExact);
    if (fmtMatches.length > 0) {
      let bestFmtStart = fmtMatches[0] ?? 0;
      let bestDist = Infinity;
      for (const candidate of fmtMatches) {
        const origPos = fmtMap[candidate] ?? 0;
        const dist = Math.abs(origPos - approx);
        if (dist < bestDist) {
          bestDist = dist;
          bestFmtStart = candidate;
        }
      }
      let startOffset = fmtMap[bestFmtStart] ?? 0;
      const lastMapPos = fmtMap[bestFmtStart + strippedExact.length - 1] ?? startOffset;
      let endOffset = Math.min(text.length, lastMapPos + 1);
      for (const span of linkSpans) {
        if (startOffset <= span.contentStart && endOffset >= span.contentEnd) {
          startOffset = Math.min(startOffset, span.start);
          endOffset = Math.max(endOffset, span.end);
        }
      }
      // Snap Markdown table boundaries so complete `| ... |` pipes stay attached
      const startLineBegin = text.lastIndexOf("\n", Math.max(0, startOffset - 1)) + 1;
      const beforeOnStartLine = text.slice(startLineBegin, startOffset);
      if (/^[ \t]*\|[ \t]*$/.test(beforeOnStartLine)) {
        startOffset = startLineBegin;
      }
      const nextNewlineAfterEnd = text.indexOf("\n", endOffset);
      const endLineFinish = nextNewlineAfterEnd >= 0 ? nextNewlineAfterEnd : text.length;
      const afterOnEndLine = text.slice(endOffset, endLineFinish);
      if (/^[ \t]*\|[ \t]*$/.test(afterOnEndLine)) {
        endOffset = endLineFinish;
      }
      return buildAttached(startOffset, endOffset);
    }
  }

  // Tier 5: match standalone image anchors by `src` when resize ratio or caption changed
  const targetImgSrc = extractSingleImageSrcFromMarkdown(exact);
  if (targetImgSrc) {
    const imgMatches = extractMarkdownImageRefs(text).filter(
      (ref) => ref.src === targetImgSrc,
    );
    if (imgMatches.length > 0) {
      let bestRef = imgMatches[0];
      let bestDist = Infinity;
      for (const ref of imgMatches) {
        const dist = Math.abs(ref.start - approx);
        if (dist < bestDist) {
          bestDist = dist;
          bestRef = ref;
        }
      }
      if (bestRef) {
        return buildAttached(bestRef.start, bestRef.end);
      }
    }
  }

  // Tier 6: fuzzy quote recovery when phrasing was locally edited or relocated
  if (strippedExact.length >= 6 && !targetImgSrc && !options?.skipFuzzy) {
    const fuzzy = findFuzzyQuoteSpan(
      text,
      strippedExact,
      prefix,
      suffix,
      approx,
      0.72,
      strippedDocFmt,
    );
    if (fuzzy) {
      return {
        ...buildAttached(fuzzy.startOffset, fuzzy.endOffset),
        matchQuality: /** @type {const} */ ("fuzzy"),
      };
    }
  }

  // Tier 7: structural block-context soft fallback when a whole paragraph was rewritten
  if (
    !options?.skipBlockFallback &&
    (typeof anchor?.blockBefore === "string" || typeof anchor?.blockAfter === "string")
  ) {
    const soft = findBlockContextFallback(text, anchor, approx);
    if (soft) {
      return {
        ...buildAttached(soft.startOffset, soft.endOffset),
        matchQuality: /** @type {const} */ ("block-fallback"),
      };
    }
  }

  return {
    status: /** @type {const} */ ("detached"),
    startOffset: -1,
    endOffset: -1,
    startLine: 0,
    endLine: 0,
    matchedText: "",
    contextBefore: prefix,
    contextAfter: suffix,
  };
}

/**
 * Encode adjacent UTF-16 code-unit pairs as 32-bit integers to avoid substring allocations.
 * @param {string} str
 * @returns {Map<number, number>}
 */
function buildBigramCodeCounts(str) {
  /** @type {Map<number, number>} */
  const counts = new Map();
  for (let i = 0; i < str.length - 1; i += 1) {
    const code = (str.charCodeAt(i) << 16) | str.charCodeAt(i + 1);
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  return counts;
}

function diceBigramSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const mapA = buildBigramCodeCounts(a);
  const mapB = buildBigramCodeCounts(b);
  let overlap = 0;
  for (const [code, countA] of mapA) {
    const countB = mapB.get(code) ?? 0;
    if (countB > 0) overlap += Math.min(countA, countB);
  }
  const total = a.length - 1 + (b.length - 1);
  return total > 0 ? (2 * overlap) / total : 0;
}

function diceRangeAgainstNeedleMap(hay, start, end, needleLen, needleMap) {
  const len = end - start;
  if (needleLen < 2 || len < 2) return 0;
  /** @type {Map<number, number>} */
  const candCounts = new Map();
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

function boundedLevenshteinDistance(a, b) {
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

function computeFuzzyContextAdjustment(hay, sIdx, eIdx, cleanPrefix, cleanSuffix, origPos, approx) {
  let ctxBonus = 0;
  if (cleanPrefix) {
    const pTail = cleanPrefix.slice(-16);
    const actualBefore = hay.slice(Math.max(0, sIdx - pTail.length - 1), sIdx).trimEnd();
    if (pTail && actualBefore.endsWith(pTail.slice(-Math.min(8, pTail.length)))) {
      ctxBonus += 0.04;
    }
  }
  if (cleanSuffix) {
    const sHead = cleanSuffix.slice(0, 16);
    const actualAfter = hay.slice(eIdx, eIdx + sHead.length + 1).trimStart();
    if (sHead && actualAfter.startsWith(sHead.slice(0, Math.min(8, sHead.length)))) {
      ctxBonus += 0.04;
    }
  }
  return ctxBonus - Math.abs(origPos - approx) * 0.00001;
}

function snapMatchedSpanOffsets(text, fmt, normStart, normEnd) {
  const { map: fmtMap, linkSpans } = fmt;
  let startOffset = fmtMap[normStart] ?? 0;
  const lastMapPos = fmtMap[normEnd - 1] ?? startOffset;
  let endOffset = Math.min(text.length, lastMapPos + 1);
  for (const span of linkSpans) {
    if (startOffset <= span.contentStart && endOffset >= span.contentEnd) {
      startOffset = Math.min(startOffset, span.start);
      endOffset = Math.max(endOffset, span.end);
    }
  }
  const startLineBegin = text.lastIndexOf("\n", Math.max(0, startOffset - 1)) + 1;
  const beforeOnStartLine = text.slice(startLineBegin, startOffset);
  if (/^[ \t]*\|[ \t]*$/.test(beforeOnStartLine)) {
    startOffset = startLineBegin;
  }
  const nextNewlineAfterEnd = text.indexOf("\n", endOffset);
  const endLineFinish = nextNewlineAfterEnd >= 0 ? nextNewlineAfterEnd : text.length;
  const afterOnEndLine = text.slice(endOffset, endLineFinish);
  if (/^[ \t]*\|[ \t]*$/.test(afterOnEndLine)) {
    endOffset = endLineFinish;
  }
  return { startOffset, endOffset };
}

const MAX_FUZZY_BOUNDARIES = 48;
const MAX_FUZZY_HINT_BOUNDARIES = 20;

function addSnippetBoundaryHits(regionStr, regionStart, snippet, maxHits, targetSet, offsetAdd, fromEnd = false) {
  if (!snippet || targetSet.size >= MAX_FUZZY_HINT_BOUNDARIES) return 0;
  let added = 0;
  if (!fromEnd) {
    let fromIdx = 0;
    while (added < maxHits && targetSet.size < MAX_FUZZY_HINT_BOUNDARIES) {
      const hit = regionStr.indexOf(snippet, fromIdx);
      if (hit < 0) break;
      targetSet.add(regionStart + hit + offsetAdd);
      added += 1;
      fromIdx = hit + 1;
    }
  } else {
    let fromIdx = regionStr.length;
    while (added < maxHits && targetSet.size < MAX_FUZZY_HINT_BOUNDARIES && fromIdx >= 0) {
      const hit = regionStr.lastIndexOf(snippet, fromIdx);
      if (hit < 0) break;
      targetSet.add(regionStart + hit + offsetAdd);
      added += 1;
      fromIdx = hit - 1;
    }
  }
  return added;
}

function mergeBoundedBoundaries(prioritySet, structSet, regionStart, regionEnd) {
  /** @type {Set<number>} */
  const out = new Set(prioritySet);
  const remainingBudget = Math.max(0, MAX_FUZZY_BOUNDARIES - out.size);
  if (remainingBudget > 0 && structSet.size > 0) {
    const structArr = [...structSet]
      .filter((p) => !out.has(p))
      .sort((a, b) => a - b);
    if (structArr.length <= remainingBudget) {
      for (const p of structArr) out.add(p);
    } else {
      const step = structArr.length / remainingBudget;
      for (let k = 0; k < remainingBudget; k += 1) {
        const val = structArr[Math.min(structArr.length - 1, Math.floor(k * step))];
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

function collectCandidateBoundaries(hay, regionStart, regionEnd, needle, cleanPrefix, cleanSuffix) {
  const regionStr = hay.slice(regionStart, regionEnd);
  /** @type {Set<number>} */
  const priorityStarts = new Set([regionStart]);
  /** @type {Set<number>} */
  const priorityEnds = new Set([regionEnd]);

  for (const len of [6, 3, 2]) {
    if (needle.length >= len) {
      addSnippetBoundaryHits(regionStr, regionStart, needle.slice(0, len), 3, priorityStarts, 0, false);
      addSnippetBoundaryHits(regionStr, regionStart, needle.slice(-len), 3, priorityEnds, len, true);
    }
  }
  for (const len of [8, 4]) {
    if (cleanPrefix.length >= len) {
      addSnippetBoundaryHits(
        regionStr,
        regionStart,
        cleanPrefix.slice(-len),
        2,
        priorityStarts,
        len,
        false,
      );
      addSnippetBoundaryHits(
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
      addSnippetBoundaryHits(
        regionStr,
        regionStart,
        cleanSuffix.slice(0, len),
        2,
        priorityEnds,
        0,
        false,
      );
      addSnippetBoundaryHits(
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

  /** @type {Set<number>} */
  const structStarts = new Set();
  /** @type {Set<number>} */
  const structEnds = new Set();
  for (let i = regionStart; i < regionEnd; i += 1) {
    const ch = hay[i] ?? "";
    if (/[\s.,;:!?，。；：！？、'"()（）[\]【】]/.test(ch)) {
      if (i > regionStart) structEnds.add(i);
      if (i + 1 < regionEnd) structStarts.add(i + 1);
      if (i + 1 <= regionEnd) structEnds.add(i + 1);
    }
  }

  return {
    starts: mergeBoundedBoundaries(priorityStarts, structStarts, regionStart, regionEnd),
    ends: mergeBoundedBoundaries(priorityEnds, structEnds, regionStart, regionEnd),
  };
}

function findFuzzyQuoteSpan(
  text,
  needle,
  prefix,
  suffix,
  approx,
  minSimilarity = 0.72,
  precomputedFmt = null,
) {
  const fmt = precomputedFmt ?? stripFormattingWithIndexMap(text);
  const hay = fmt.stripped;
  if (needle.length < 6 || hay.length < 6) return null;

  let searchStart = 0;
  let searchEnd = hay.length;
  if (hay.length > 60_000) {
    let approxNorm = Math.round((approx / Math.max(1, text.length)) * hay.length);
    for (let k = 0; k < fmt.map.length; k += 1) {
      if ((fmt.map[k] ?? 0) >= approx) {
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
  /** @type {Array<{ start: number, end: number, score: number }>} */
  const seeds = [];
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
  /** @type {Array<{ start: number, end: number, score: number }>} */
  const topSeeds = [];
  for (const seed of seeds) {
    if (topSeeds.some((s) => Math.abs(s.start - seed.start) < Math.max(8, Math.floor(needle.length / 2)))) {
      continue;
    }
    topSeeds.push(seed);
    if (topSeeds.length >= 6) break;
  }

  const cleanPrefix = prefix ? stripFormattingWithIndexMap(prefix).stripped : "";
  const cleanSuffix = suffix ? stripFormattingWithIndexMap(suffix).stripped : "";
  const minCandLen = Math.max(4, Math.floor(needle.length * 0.55));
  const maxCandLen = Math.max(needle.length + 12, Math.ceil(needle.length * 1.75));

  // Stage 1: monotonic incremental Dice scan over bounded candidate boundaries
  /** @type {Array<{ start: number, end: number, totalScore: number }>} */
  const coarseCandidates = [];
  /** @type {Set<string>} */
  const seenPairs = new Set();

  for (const seed of topSeeds) {
    const regStart = Math.max(searchStart, seed.start - 18);
    const regEnd = Math.min(searchEnd, seed.end + 18);
    const { starts, ends } = collectCandidateBoundaries(
      hay,
      regStart,
      regEnd,
      needle,
      cleanPrefix,
      cleanSuffix,
    );

    for (const sIdx of starts) {
      if ((hay[sIdx] ?? "") === " ") continue;
      /** @type {Map<number, number>} */
      const candCounts = new Map();
      let overlap = 0;
      let cursor = sIdx;

      for (const eIdx of ends) {
        const len = eIdx - sIdx;
        if (len < minCandLen) continue;
        if (len > maxCandLen) break;

        while (cursor < eIdx - 1) {
          const code = (hay.charCodeAt(cursor) << 16) | hay.charCodeAt(cursor + 1);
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

        const origApprox = fmt.map[sIdx] ?? sIdx;
        const totalScore =
          dice +
          computeFuzzyContextAdjustment(
            hay,
            sIdx,
            eIdx,
            cleanPrefix,
            cleanSuffix,
            origApprox,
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
  /** @type {Map<string, { start: number, end: number }>} */
  const finalistMap = new Map();
  for (const cand of topCoarse) {
    finalistMap.set(`${cand.start}:${cand.end}`, { start: cand.start, end: cand.end });
  }

  const polishRadius = needle.length > 300 ? 10 : 12;
  for (const seed of topCoarse.slice(0, 3)) {
    let sBest = seed.start;
    let bestStartScore = -Infinity;
    const sMin = Math.max(searchStart, seed.start - polishRadius);
    const sMax = Math.min(seed.end - minCandLen, seed.start + polishRadius);
    for (let s = sMin; s <= sMax; s += 1) {
      if ((hay[s] ?? "") === " " || seed.end - s > maxCandLen) continue;
      const dice = diceRangeAgainstNeedleMap(hay, s, seed.end, needle.length, needleMap);
      const score =
        dice +
        computeFuzzyContextAdjustment(
          hay,
          s,
          seed.end,
          cleanPrefix,
          cleanSuffix,
          fmt.map[s] ?? s,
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
    const origStart = fmt.map[sBest] ?? sBest;
    for (let e = eMin; e <= eMax; e += 1) {
      if ((hay[e - 1] ?? "") === " " || e - sBest > maxCandLen) continue;
      const dice = diceRangeAgainstNeedleMap(hay, sBest, e, needle.length, needleMap);
      const score =
        dice +
        computeFuzzyContextAdjustment(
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
  /** @type {{ start: number, end: number, totalScore: number } | null} */
  let best = null;
  for (const { start: sIdx, end: eIdx } of finalistMap.values()) {
    const dice = diceRangeAgainstNeedleMap(hay, sIdx, eIdx, needle.length, needleMap);
    if (dice < 0.45) continue;
    const maxLen = Math.max(needle.length, eIdx - sIdx);
    const sim =
      maxLen <= 320
        ? 0.45 * dice +
          0.55 * (1 - boundedLevenshteinDistance(needle, hay.slice(sIdx, eIdx)) / maxLen)
        : dice;
    if (sim < minSimilarity) continue;

    const totalScore =
      sim +
      computeFuzzyContextAdjustment(
        hay,
        sIdx,
        eIdx,
        cleanPrefix,
        cleanSuffix,
        fmt.map[sIdx] ?? sIdx,
        approx,
      );
    if (!best || totalScore > best.totalScore) {
      best = { start: sIdx, end: eIdx, totalScore };
    }
  }

  if (!best) return null;
  return snapMatchedSpanOffsets(text, fmt, best.start, best.end);
}

function matchesBlockContextHint(blockStripped, hintStripped, side) {
  if (!hintStripped || hintStripped.length < 6 || !blockStripped) return false;
  if (blockStripped === hintStripped) return true;
  if (side === "before") {
    const tail = hintStripped.slice(-36);
    return blockStripped.endsWith(tail) || blockStripped.includes(tail);
  }
  const head = hintStripped.slice(0, 36);
  return blockStripped.startsWith(head) || blockStripped.includes(head);
}

function findBlockContextFallback(text, anchor, approx) {
  const blocks = splitNonEmptyBlocksWithOffsets(text).map((b) => ({
    ...b,
    stripped: stripFormattingWithIndexMap(b.raw).stripped,
  }));
  if (blocks.length === 0) return null;

  const wantBefore = stripFormattingWithIndexMap(anchor?.blockBefore ?? "").stripped;
  const wantAfter = stripFormattingWithIndexMap(anchor?.blockAfter ?? "").stripped;
  const beforeEmpty = anchor?.blockBefore === "";
  const afterEmpty = anchor?.blockAfter === "";
  const docRatio =
    typeof anchor?.docRatio === "number" && Number.isFinite(anchor.docRatio)
      ? anchor.docRatio
      : text.length > 0
        ? approx / text.length
        : 0;

  if (wantBefore.length >= 6 && wantAfter.length >= 6) {
    /** @type {{ startOffset: number, endOffset: number, dist: number } | null} */
    let best = null;
    for (let i = 0; i < blocks.length; i += 1) {
      const bBefore = blocks[i];
      if (!bBefore || !matchesBlockContextHint(bBefore.stripped, wantBefore, "before")) continue;
      for (let j = i + 2; j <= Math.min(blocks.length - 1, i + 5); j += 1) {
        const bAfter = blocks[j];
        if (!bAfter || !matchesBlockContextHint(bAfter.stripped, wantAfter, "after")) continue;
        const firstMid = blocks[i + 1];
        const lastMid = blocks[j - 1];
        if (!firstMid || !lastMid) continue;
        if (lastMid.end - firstMid.start > 2000) continue;
        const candRatio = text.length > 0 ? firstMid.start / text.length : 0;
        const dist =
          Math.abs(firstMid.start - approx) + Math.abs(candRatio - docRatio) * 500;
        if (!best || dist < best.dist) {
          best = { startOffset: firstMid.start, endOffset: lastMid.end, dist };
        }
      }
    }
    if (best) return { startOffset: best.startOffset, endOffset: best.endOffset };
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
        matchesBlockContextHint(bAfter.stripped, wantAfter, "after") &&
        lastMid.end - firstBlock.start <= 2000
      ) {
        return { startOffset: firstBlock.start, endOffset: lastMid.end };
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
        matchesBlockContextHint(bBefore.stripped, wantBefore, "before") &&
        lastBlock.end - firstMid.start <= 2000
      ) {
        return { startOffset: firstMid.start, endOffset: lastBlock.end };
      }
    }
  }

  return null;
}

/**
 * Read a bounded slice of Markdown lines, injecting active virtual inline notes
 * directly adjacent to their anchored lines for the agent.
 *
 * @param {string} markdown
 * @param {{
 *   startLine?: number,
 *   endLine?: number,
 *   sectionHeading?: string,
 *   virtualNotes?: Array<{ id: string, text: string, startLine: number, sectionHeading?: string | null }>,
 * }} [options]
 */
export function readMarkdownLines(markdown, options = {}) {
  const { lines } = splitLinesWithOffsets(markdown);
  const totalLines = lines.length;
  const outline = extractMarkdownOutline(markdown);

  let fromLine = Number.isInteger(options.startLine) ? Number(options.startLine) : 1;
  let toLine = Number.isInteger(options.endLine)
    ? Number(options.endLine)
    : Math.min(totalLines, fromLine + MAX_READ_LINES - 1);

  if (typeof options.sectionHeading === "string" && options.sectionHeading.trim()) {
    const target = options.sectionHeading.trim().toLowerCase();
    const matchedHeading =
      outline.find((h) => h.text.toLowerCase() === target) ??
      outline.find((h) => h.text.toLowerCase().includes(target));
    if (!matchedHeading) {
      return {
        foundSection: false,
        totalLines,
        startLine: 0,
        endLine: 0,
        truncated: false,
        text: `未找到标题「${options.sectionHeading.trim()}」。当前大纲：\n${formatOutlineForPrompt(outline)}`,
      };
    }
    fromLine = matchedHeading.startLine;
    toLine = matchedHeading.endLine;
  }

  fromLine = Math.max(1, Math.min(fromLine, Math.max(1, totalLines)));
  toLine = Math.max(fromLine, Math.min(toLine, Math.max(1, totalLines)));

  let truncated = false;
  if (toLine - fromLine + 1 > MAX_READ_LINES) {
    toLine = fromLine + MAX_READ_LINES - 1;
    truncated = true;
  }

  /** @type {Map<number, Array<{ id: string, text: string }>>} */
  const notesByLine = new Map();
  for (const item of options.virtualNotes ?? []) {
    const lineNo = item.startLine >= 1 ? item.startLine : 1;
    if (lineNo < fromLine || lineNo > toLine) continue;
    const list = notesByLine.get(lineNo) ?? [];
    list.push({ id: item.id, text: item.text });
    notesByLine.set(lineNo, list);
  }

  /** @type {string[]} */
  const out = [];
  const isEmptyDoc =
    !(typeof options.sectionHeading === "string" && options.sectionHeading.trim()) &&
    String(markdown ?? "").trim().length === 0;
  if (isEmptyDoc) {
    for (const item of options.virtualNotes ?? []) {
      out.push(`  <!-- [note#${item.id}] ${item.text.replace(/-->/g, "—>")} -->`);
    }
    out.push('（当前正文为空；如需起草正文，可直接调用 propose_edit，将 targetText 设为 "" 并填入 replacement）');
  } else {
    for (let lineNo = fromLine; lineNo <= toLine; lineNo += 1) {
      const inlineNotes = notesByLine.get(lineNo);
      if (inlineNotes) {
        for (const note of inlineNotes) {
          out.push(`  <!-- [note#${note.id}] ${note.text.replace(/-->/g, "—>")} -->`);
        }
      }
      out.push(`${lineNo}| ${lines[lineNo - 1] ?? ""}`);
    }
  }

  if (truncated) {
    out.push(`... (已截断，共 ${totalLines} 行，可传 startLine=${toLine + 1} 继续读取)`);
  }

  return {
    foundSection: true,
    totalLines,
    startLine: fromLine,
    endLine: toLine,
    truncated,
    text: out.join("\n"),
  };
}

/**
 * Search Markdown lines for a substring or regular expression, returning matches
 * with surrounding context lines.
 * @param {string} markdown
 * @param {{ query: string, isRegex?: boolean, maxMatches?: number }} options
 */
export function searchMarkdown(markdown, options) {
  const query = String(options?.query ?? "");
  if (!query.trim()) {
    return { matches: [], text: "请提供非空检索词。" };
  }
  const maxMatches = Math.max(1, Math.min(25, Number(options?.maxMatches ?? 10)));
  const { lines } = splitLinesWithOffsets(markdown);

  /** @type {RegExp | null} */
  let regex = null;
  if (options?.isRegex) {
    try {
      regex = new RegExp(query, "i");
    } catch (error) {
      return {
        matches: [],
        text: `正则表达式无效：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  const lowerQuery = query.toLowerCase();
  /** @type {Array<{ line: number, snippet: string }>} */
  const matches = [];
  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i] ?? "";
    const hit = regex
      ? regex.test(lineText)
      : lineText.toLowerCase().includes(lowerQuery);
    if (!hit) continue;

    const start = Math.max(0, i - 2);
    const end = Math.min(lines.length - 1, i + 2);
    const snippetLines = [];
    for (let j = start; j <= end; j += 1) {
      const marker = j === i ? ">" : " ";
      snippetLines.push(`${marker}${j + 1}| ${lines[j] ?? ""}`);
    }
    matches.push({ line: i + 1, snippet: snippetLines.join("\n") });
    if (matches.length >= maxMatches) break;
  }

  return {
    matches,
    text:
      matches.length === 0
        ? `未在正文中找到「${query}」。`
        : matches.map((m) => m.snippet).join("\n---\n"),
  };
}

/**
 * Build a compact line-level hunk diff between two document revisions.
 * @param {string} prevBody
 * @param {string} nextBody
 * @param {{ maxChars?: number }} [options]
 * @returns {string}
 */
export function buildCompactDocDiff(prevBody, nextBody, options = {}) {
  const maxChars = Math.max(200, Number(options.maxChars ?? 2000));
  const prevLines = String(prevBody ?? "").replace(/\r\n?/g, "\n").split("\n");
  const nextLines = String(nextBody ?? "").replace(/\r\n?/g, "\n").split("\n");

  let prefix = 0;
  const minLen = Math.min(prevLines.length, nextLines.length);
  while (prefix < minLen && prevLines[prefix] === nextLines[prefix]) {
    prefix += 1;
  }

  if (prefix === prevLines.length && prefix === nextLines.length) {
    return "";
  }

  let suffix = 0;
  while (
    suffix < prevLines.length - prefix &&
    suffix < nextLines.length - prefix &&
    prevLines[prevLines.length - 1 - suffix] ===
      nextLines[nextLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const prevSliceEnd = prevLines.length - suffix;
  const nextSliceEnd = nextLines.length - suffix;

  const linesOut = [
    `@@ L${prefix + 1}..L${Math.max(prefix + 1, prevSliceEnd)} -> L${prefix + 1}..L${Math.max(prefix + 1, nextSliceEnd)} @@`,
  ];

  const contextBefore = Math.max(0, prefix - 2);
  for (let i = contextBefore; i < prefix; i += 1) {
    linesOut.push(`  ${i + 1}| ${prevLines[i] ?? ""}`);
  }
  for (let i = prefix; i < prevSliceEnd; i += 1) {
    linesOut.push(`- ${i + 1}| ${prevLines[i] ?? ""}`);
  }
  for (let i = prefix; i < nextSliceEnd; i += 1) {
    linesOut.push(`+ ${i + 1}| ${nextLines[i] ?? ""}`);
  }
  const contextAfterEnd = Math.min(nextLines.length, nextSliceEnd + 2);
  for (let i = nextSliceEnd; i < contextAfterEnd; i += 1) {
    linesOut.push(`  ${i + 1}| ${nextLines[i] ?? ""}`);
  }

  const joined = linesOut.join("\n");
  if (joined.length <= maxChars) return joined;
  return `${joined.slice(0, maxChars)}\n... (diff 已截断，可用 read_article 查看完整章节)`;
}

/**
 * Apply a structured edit proposal against Markdown safely, disambiguating
 * duplicate matches via `contextBefore` / `contextAfter`.
 * @param {string} markdown
 * @param {{
 *   targetText: string,
 *   replacement: string,
 *   contextBefore?: string | null,
 *   contextAfter?: string | null,
 * }} proposal
 */
export function applyMarkdownEditProposal(markdown, proposal) {
  const body = String(markdown ?? "").replace(/\r\n?/g, "\n");
  const target = String(proposal?.targetText ?? "").replace(/\r\n?/g, "\n");
  const replacement = String(proposal?.replacement ?? "").replace(/\r\n?/g, "\n");
  const contextBefore = typeof proposal?.contextBefore === "string"
    ? proposal.contextBefore.replace(/\r\n?/g, "\n")
    : "";
  const contextAfter = typeof proposal?.contextAfter === "string"
    ? proposal.contextAfter.replace(/\r\n?/g, "\n")
    : "";

  if (!target) {
    if (body.trim().length === 0) {
      if (!replacement) {
        return {
          ok: /** @type {const} */ (false),
          reason: /** @type {const} */ ("not_found"),
          message: "建议写入的正文内容为空。",
        };
      }
      return {
        ok: /** @type {const} */ (true),
        nextBody: replacement,
        startOffset: 0,
        endOffset: body.length,
        rebased: false,
      };
    }
    return {
      ok: /** @type {const} */ (false),
      reason: /** @type {const} */ ("not_found"),
      message: "当前正文已非空，无法直接应用空白正文写入建议（避免覆盖已有内容）。",
    };
  }

  const occurrences = findAllOccurrences(body, target);
  if (occurrences.length === 0) {
    return {
      ok: /** @type {const} */ (false),
      reason: /** @type {const} */ ("not_found"),
      message: "正文相关段落已变动，未找到原文片段。",
    };
  }

  let chosenOffset = occurrences[0] ?? 0;
  if (occurrences.length > 1) {
    if (!contextBefore && !contextAfter) {
      return {
        ok: /** @type {const} */ (false),
        reason: /** @type {const} */ ("ambiguous"),
        message: `正文中存在 ${occurrences.length} 处相同片段，缺少上下文锚点，无法确定替换位置。`,
      };
    }

    const scored = occurrences
      .map((offset) => ({
        offset,
        score: scoreSurroundings(body, offset, target.length, contextBefore, contextAfter),
      }))
      .sort((a, b) => b.score - a.score);

    const top = scored[0];
    const second = scored[1];
    if (!top || top.score === 0 || (second && second.score === top.score)) {
      return {
        ok: /** @type {const} */ (false),
        reason: /** @type {const} */ ("ambiguous"),
        message: `正文中存在多处相同片段且上下文匹配不唯一。`,
      };
    }
    chosenOffset = top.offset;
  }

  const endOffset = chosenOffset + target.length;
  const nextBody = `${body.slice(0, chosenOffset)}${replacement}${body.slice(endOffset)}`;
  return {
    ok: /** @type {const} */ (true),
    nextBody,
    startOffset: chosenOffset,
    endOffset,
    rebased: occurrences.length === 1 && (Boolean(contextBefore) || Boolean(contextAfter))
      ? body.slice(Math.max(0, chosenOffset - contextBefore.length), chosenOffset) !== contextBefore ||
        body.slice(endOffset, endOffset + contextAfter.length) !== contextAfter
      : false,
  };
}

/**
 * Apply a Studio Bridge body patch supporting `edits` array, single
 * `targetText` + `replacement`, or full/append `body`.
 * @param {string} prevBody
 * @param {Record<string, unknown>} patch
 * @returns {
 *   | { ok: true, changed: boolean, nextBody: string }
 *   | { ok: false, code: "VALIDATION_ERROR" | "CONFLICT", status: 400 | 409, error: string }
 * }
 */
export function applyBridgeBodyPatch(prevBody, patch) {
  const hasEditsArray = Array.isArray(patch?.edits);
  const hasSingleTarget = typeof patch?.targetText === "string";
  const hasBody = typeof patch?.body === "string";

  if ((hasEditsArray || hasSingleTarget) && hasBody) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      status: 400,
      error: "Cannot combine body with targeted edits or targetText.",
    };
  }

  if (hasEditsArray || hasSingleTarget) {
    const editsList = hasEditsArray
      ? patch.edits
      : [
          {
            targetText: patch.targetText,
            replacement: patch.replacement,
            contextBefore: patch.contextBefore,
            contextAfter: patch.contextAfter,
          },
        ];

    if (editsList.length === 0) {
      return { ok: true, changed: false, nextBody: prevBody };
    }

    let working = String(prevBody ?? "");
    for (let i = 0; i < editsList.length; i += 1) {
      const item = editsList[i];
      if (!item || typeof item !== "object") {
        return {
          ok: false,
          code: "VALIDATION_ERROR",
          status: 400,
          error: `Invalid edit entry at index ${i}.`,
        };
      }
      const res = applyMarkdownEditProposal(working, {
        targetText: typeof item.targetText === "string" ? item.targetText : "",
        replacement: typeof item.replacement === "string" ? item.replacement : "",
        contextBefore:
          typeof item.contextBefore === "string" ? item.contextBefore : null,
        contextAfter:
          typeof item.contextAfter === "string" ? item.contextAfter : null,
      });
      if (!res.ok) {
        return {
          ok: false,
          code: "CONFLICT",
          status: 409,
          error: res.message,
        };
      }
      working = res.nextBody;
    }

    return {
      ok: true,
      changed: working !== prevBody,
      nextBody: working,
    };
  }

  if (hasBody) {
    const nextBody =
      patch.mode === "append" && prevBody
        ? `${String(prevBody).replace(/\n+$/, "")}\n\n${patch.body}`
        : String(patch.body);
    return {
      ok: true,
      changed: nextBody !== prevBody,
      nextBody,
    };
  }

  return { ok: true, changed: false, nextBody: prevBody };
}

/**
 * Rebase a SelectionAnchor across a localized Markdown edit so that edits
 * overlapping, containing, or preceding an open selection comment update the
 * anchor cleanly instead of marking it `detached`.
 *
 * @param {string} prevBody
 * @param {string} nextBody
 * @param {{ startOffset: number, endOffset: number, replacement?: string }} edit
 * @param {{
 *   exact?: string,
 *   prefix?: string,
 *   suffix?: string,
 *   headingPath?: string[],
 *   approxCharOffset?: number,
 * } | null | undefined} anchor
 */
/**
 * Rebase a SelectionAnchor across a Markdown edit (including multi-hunk whole/multi-paragraph
 * replacements, Milkdown serialization round-trips, sentence moves, and Bridge/CLI edits)
 * so untouched neighbor anchors stay exact and rewritten spans relocate cleanly.
 *
 * @param {string} prevBody
 * @param {string} nextBody
 * @param {{ startOffset?: number, endOffset?: number, replacement?: string } | null | undefined} edit
 * @param {{
 *   exact?: string,
 *   prefix?: string,
 *   suffix?: string,
 *   headingPath?: string[],
 *   approxCharOffset?: number,
 *   blockBefore?: string,
 *   blockAfter?: string,
 *   docRatio?: number,
 * } | null | undefined} anchor
 */
export function rebaseAnchorForMarkdownEdit(prevBody, nextBody, edit, anchor) {
  if (!anchor) {
    return {
      changed: false,
      status: /** @type {const} */ ("detached"),
      anchor,
    };
  }

  const normalizedPrev = String(prevBody ?? "").replace(/\r\n?/g, "\n");
  const normalizedNext = String(nextBody ?? "").replace(/\r\n?/g, "\n");

  const resolved = resolveAnchorInMarkdown(normalizedPrev, anchor);
  if (resolved.status !== "attached") {
    return {
      changed: false,
      status: /** @type {const} */ ("detached"),
      anchor,
    };
  }

  const anchorStart = resolved.startOffset;
  const anchorEnd = resolved.endOffset;
  const origExact = normalizedPrev.slice(anchorStart, anchorEnd).trim();

  /** @type {Array<{ oldStart: number, oldEnd: number, newStart: number, newEnd: number, replacement: string }>} */
  let hunks;
  const hasExplicitOffsets =
    typeof edit?.startOffset === "number" && typeof edit?.endOffset === "number";
  if (hasExplicitOffsets) {
    const startOffset = Math.max(
      0,
      Math.min(normalizedPrev.length, Number(edit?.startOffset ?? 0)),
    );
    const endOffset = Math.max(
      startOffset,
      Math.min(normalizedPrev.length, Number(edit?.endOffset ?? startOffset)),
    );
    const rawOld = normalizedPrev.slice(startOffset, endOffset);
    const rawNew =
      typeof edit?.replacement === "string"
        ? edit.replacement.replace(/\r\n?/g, "\n")
        : normalizedNext.slice(
            startOffset,
            Math.max(
              startOffset,
              normalizedNext.length - (normalizedPrev.length - endOffset),
            ),
          );
    const exactSplice =
      `${normalizedPrev.slice(0, startOffset)}${rawNew}${normalizedPrev.slice(endOffset)}` ===
      normalizedNext;
    if (exactSplice) {
      hunks = computeTextDiffHunks(rawOld, rawNew).map((h) => ({
        oldStart: h.oldStart + startOffset,
        oldEnd: h.oldEnd + startOffset,
        newStart: h.newStart + startOffset,
        newEnd: h.newEnd + startOffset,
        replacement: h.replacement,
      }));
    } else {
      // Milkdown round-trip serialization changed offsets or formatting elsewhere in nextBody
      hunks = computeTextDiffHunks(normalizedPrev, normalizedNext);
    }
  } else {
    hunks = computeTextDiffHunks(normalizedPrev, normalizedNext);
  }

  if (hunks.length === 0) {
    return {
      changed: false,
      status: /** @type {const} */ ("attached"),
      anchor,
    };
  }

  let newStart = anchorStart;
  let newEnd = anchorEnd;
  let shift = 0;
  let touchedByReplacement = false;
  let collapsedFromNonEmpty = false;

  // Map anchor sequentially across all hunks using closed non-sticky boundaries
  for (const h of hunks) {
    const effStart = h.oldStart + shift;
    const effEnd = h.oldEnd + shift;
    const delta = h.replacement.length - (effEnd - effStart);

    if (newStart === newEnd) {
      if (effStart >= newEnd) {
        // Disjoint edit after point
      } else if (effEnd <= newStart) {
        newStart += delta;
        newEnd += delta;
      } else {
        newStart = effStart;
        newEnd = effStart;
      }
    } else if (effStart >= newEnd) {
      // Disjoint edit after anchor (including pure insertions at the right boundary)
    } else if (effEnd <= newStart) {
      // Disjoint edit before anchor (including pure insertions at the left boundary)
      newStart += delta;
      newEnd += delta;
    } else if (h.replacement.length === 0) {
      newStart = newStart <= effStart ? newStart : effStart;
      newEnd = newEnd <= effEnd ? effStart : newEnd + delta;
      if (newEnd <= newStart) {
        newEnd = newStart;
        collapsedFromNonEmpty = true;
      }
    } else {
      newStart = Math.min(newStart, effStart);
      newEnd = Math.max(newEnd, effEnd) + delta;
      touchedByReplacement = true;
    }

    shift += delta;
  }

  newStart = Math.max(0, Math.min(normalizedNext.length, newStart));
  newEnd = Math.max(newStart, Math.min(normalizedNext.length, newEnd));

  // Move recovery: if the anchored span collapsed here because the AI moved the sentence into another inserted hunk, relocate to it
  if (collapsedFromNonEmpty && newEnd <= newStart && origExact.length >= 4) {
    for (const h of hunks) {
      if (h.replacement.length < 4) continue;
      const trailingPunctLen = (
        /^[.,;:!?，。；：！？]+/.exec(normalizedNext.slice(h.newEnd))?.[0] ?? ""
      ).length;
      const insText = normalizedNext.slice(h.newStart, h.newEnd + trailingPunctLen);
      const subHit = resolveAnchorInMarkdown(
        insText,
        {
          exact: origExact,
          prefix: anchor.prefix,
          suffix: anchor.suffix,
          approxCharOffset: 0,
        },
        { skipBlockFallback: true },
      );
      if (
        subHit.status === "attached" &&
        subHit.endOffset > subHit.startOffset &&
        subHit.startOffset < h.replacement.length
      ) {
        const subLen = subHit.endOffset - subHit.startOffset;
        if (
          subHit.matchQuality !== "fuzzy" ||
          subLen >= origExact.length * 0.65
        ) {
          newStart = h.newStart + subHit.startOffset;
          newEnd = h.newStart + subHit.endOffset;
          break;
        }
      }
    }
  }

  // Tightening: if an overlapping replacement hunk swept up extra surrounding text
  // (e.g. from paragraph reordering or a large rewrite), re-center on surviving quote
  if (touchedByReplacement && origExact.length >= 4 && newEnd > newStart) {
    const hunkSpanLen = newEnd - newStart;
    const trailingPunctLen = (
      /^[.,;:!?，。；：！？]+/.exec(normalizedNext.slice(newEnd))?.[0] ?? ""
    ).length;
    const sliceWithPunct = normalizedNext.slice(
      newStart,
      newEnd + trailingPunctLen,
    );
    const strictHit = resolveAnchorInMarkdown(
      sliceWithPunct,
      {
        exact: origExact,
        prefix: anchor.prefix,
        suffix: anchor.suffix,
        approxCharOffset: 0,
      },
      { skipFuzzy: true, skipBlockFallback: true },
    );
    if (
      strictHit.status === "attached" &&
      strictHit.startOffset < hunkSpanLen &&
      strictHit.endOffset > strictHit.startOffset &&
      strictHit.endOffset - strictHit.startOffset < sliceWithPunct.length
    ) {
      const baseStart = newStart;
      newStart = baseStart + strictHit.startOffset;
      newEnd = baseStart + strictHit.endOffset;
    } else if (
      origExact.length >= 6 &&
      hunkSpanLen > origExact.length * 1.6 + 16
    ) {
      const tightHit = resolveAnchorInMarkdown(
        sliceWithPunct,
        {
          exact: origExact,
          prefix: anchor.prefix,
          suffix: anchor.suffix,
          approxCharOffset: 0,
        },
        { skipBlockFallback: true },
      );
      if (
        tightHit.status === "attached" &&
        tightHit.startOffset < hunkSpanLen &&
        tightHit.endOffset > tightHit.startOffset &&
        tightHit.endOffset - tightHit.startOffset < sliceWithPunct.length
      ) {
        const baseStart = newStart;
        newStart = baseStart + tightHit.startOffset;
        newEnd = baseStart + tightHit.endOffset;
      }
    }
  }

  while (newStart < newEnd && /\s/.test(normalizedNext[newStart] ?? "")) {
    newStart += 1;
  }
  while (newEnd > newStart && /\s/.test(normalizedNext[newEnd - 1] ?? "")) {
    newEnd -= 1;
  }

  if (newEnd <= newStart) {
    // Everything inside was deleted: collapse to a point at the deletion site
    newEnd = newStart;
  }

  const nextExact = normalizedNext.slice(newStart, newEnd);
  const nextPrefix = normalizedNext.slice(Math.max(0, newStart - 64), newStart);
  const nextSuffix = normalizedNext.slice(
    newEnd,
    Math.min(normalizedNext.length, newEnd + 64),
  );
  const outline = extractMarkdownOutline(normalizedNext);
  const { lineStarts } = splitLinesWithOffsets(normalizedNext);
  const nextHeadingPath = extractHeadingPathAtLine(
    outline,
    offsetToLine(lineStarts, newStart),
  );
  const fallbackHeadingPath = Array.isArray(anchor.headingPath)
    ? [...anchor.headingPath]
    : [];
  const finalHeadingPath =
    nextHeadingPath.length > 0 ? nextHeadingPath : fallbackHeadingPath;
  const blockContext = extractBlockContextAt(normalizedNext, newStart, newEnd);

  const nextAnchor = {
    exact: nextExact,
    prefix: nextPrefix,
    suffix: nextSuffix,
    headingPath: finalHeadingPath,
    approxCharOffset: newStart,
    blockBefore: blockContext.blockBefore,
    blockAfter: blockContext.blockAfter,
    docRatio: blockContext.docRatio,
  };

  const prevHeadingPath = Array.isArray(anchor.headingPath)
    ? anchor.headingPath
    : [];
  const headingChanged =
    finalHeadingPath.length !== prevHeadingPath.length ||
    finalHeadingPath.some((h, idx) => h !== prevHeadingPath[idx]);
  const changed =
    nextAnchor.exact !== anchor.exact ||
    nextAnchor.prefix !== anchor.prefix ||
    nextAnchor.suffix !== anchor.suffix ||
    nextAnchor.approxCharOffset !== Number(anchor.approxCharOffset ?? 0) ||
    headingChanged ||
    nextAnchor.blockBefore !== anchor.blockBefore ||
    nextAnchor.blockAfter !== anchor.blockAfter;

  return {
    changed,
    status: /** @type {const} */ ("attached"),
    anchor: nextAnchor,
  };
}
