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

/**
 * Strip lightweight Markdown emphasis/inline-code/link/escape markers while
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
        const linePrefix = /^(?:[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|\d+[.)][ \t]+))+/.exec(
          text.slice(i, endIdx),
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
        /[\\`*_{}[\]()#+\-.!&<>~|]/.test(text[i + 1] ?? "")
      ) {
        stripped += text[i + 1];
        map.push(i + 1);
        inSpace = false;
        i += 1;
        continue;
      }

      if (ch === "*" || ch === "_" || ch === "`" || ch === "~") {
        continue;
      }
      if (/\s/.test(ch)) {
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
  for (const len of [64, 24, 8]) {
    const pTail = prefix.slice(-len).trimStart();
    const sHead = suffix.slice(0, len).trimEnd();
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
}

export function resolveAnchorInMarkdown(markdown, anchor) {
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
  if (strippedExact.length >= 2) {
    const { stripped, map: fmtMap, linkSpans } = stripFormattingWithIndexMap(text);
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
      return buildAttached(startOffset, endOffset);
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

  const startOffset = Math.max(0, Math.min(normalizedPrev.length, Number(edit?.startOffset ?? 0)));
  const endOffset = Math.max(startOffset, Math.min(normalizedPrev.length, Number(edit?.endOffset ?? startOffset)));
  const rawOld = normalizedPrev.slice(startOffset, endOffset);
  const rawNew =
    typeof edit?.replacement === "string"
      ? edit.replacement.replace(/\r\n?/g, "\n")
      : normalizedNext.slice(
          startOffset,
          Math.max(startOffset, normalizedNext.length - (normalizedPrev.length - endOffset)),
        );

  let p = 0;
  const minPS = Math.min(rawOld.length, rawNew.length);
  while (p < minPS && rawOld[p] === rawNew[p]) {
    p += 1;
  }

  let s = 0;
  while (
    s < rawOld.length - p &&
    s < rawNew.length - p &&
    rawOld[rawOld.length - 1 - s] === rawNew[rawNew.length - 1 - s]
  ) {
    s += 1;
  }

  const effStart = startOffset + p;
  const effEnd = endOffset - s;
  const effReplacement = rawNew.slice(p, rawNew.length - s);
  const delta = effReplacement.length - (effEnd - effStart);

  if (effStart === effEnd && effReplacement.length === 0) {
    return {
      changed: false,
      status: /** @type {const} */ ("attached"),
      anchor,
    };
  }

  let newStart = anchorStart;
  let newEnd = anchorEnd;

  // The anchor behaves like two open tags: a pure insertion touching either
  // boundary is absorbed into the range, and deleting everything inside
  // collapses it to a point instead of detaching it.
  const isPureInsertion = effStart === effEnd;

  if (isPureInsertion && effStart >= anchorStart && effStart <= anchorEnd) {
    newStart = anchorStart;
    newEnd = anchorEnd + delta;
  } else if (effStart >= anchorEnd) {
    // Disjoint edit after anchor
    newStart = anchorStart;
    newEnd = anchorEnd;
  } else if (effEnd <= anchorStart) {
    // Disjoint edit before anchor
    newStart = anchorStart + delta;
    newEnd = anchorEnd + delta;
  } else if (effReplacement.length === 0) {
    // Overlapping pure deletion
    newStart = anchorStart <= effStart ? anchorStart : effStart;
    newEnd = anchorEnd <= effEnd ? effStart : anchorEnd + delta;
  } else {
    // Overlapping non-empty replacement
    newStart = Math.min(anchorStart, effStart);
    newEnd = Math.max(anchorEnd, effEnd) + delta;
  }

  newStart = Math.max(0, Math.min(normalizedNext.length, newStart));
  newEnd = Math.max(newStart, Math.min(normalizedNext.length, newEnd));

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

  const nextAnchor = {
    exact: nextExact,
    prefix: nextPrefix,
    suffix: nextSuffix,
    headingPath: finalHeadingPath,
    approxCharOffset: newStart,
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
    headingChanged;

  return {
    changed,
    status: /** @type {const} */ ("attached"),
    anchor: nextAnchor,
  };
}
