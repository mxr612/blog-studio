import type { Node as ProseNode } from "@milkdown/kit/prose/model";

export interface FindOptions {
  caseSensitive?: boolean;
  maxMatches?: number;
}

export interface TextFindMatch {
  start: number;
  end: number;
}

export interface ProseFindMatch {
  from: number;
  to: number;
}

export interface EditorFindResult {
  total: number;
  activeIndex: number;
}

const DEFAULT_MAX_MATCHES = 5000;

/**
 * Find non-overlapping occurrences of `query` in `text`.
 * When `caseSensitive` is false, matches lowercase-folded substrings.
 */
export function findTextMatchesInString(
  text: string,
  query: string,
  options: FindOptions = {},
): TextFindMatch[] {
  if (!query || !text) return [];
  const maxMatches = Math.max(
    1,
    Math.floor(options.maxMatches ?? DEFAULT_MAX_MATCHES),
  );
  const caseSensitive = Boolean(options.caseSensitive);
  const haystack = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  if (!needle) return [];

  const matches: TextFindMatch[] = [];
  let cursor = 0;
  while (cursor <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, cursor);
    if (idx < 0) break;
    const end = idx + needle.length;
    matches.push({ start: idx, end });
    if (matches.length >= maxMatches) break;
    cursor = end;
  }
  return matches;
}

/**
 * Find non-overlapping occurrences of `query` inside ProseMirror textblocks,
 * mapping match spans cleanly across inline mark boundaries (`bold`, `italic`, `link`, etc.)
 * without falsely bridging across inline non-text leaf nodes.
 */
export function findTextMatchesInProseDoc(
  doc: ProseNode,
  query: string,
  options: FindOptions = {},
): ProseFindMatch[] {
  if (!query) return [];
  const maxMatches = Math.max(
    1,
    Math.floor(options.maxMatches ?? DEFAULT_MAX_MATCHES),
  );
  const caseSensitive = Boolean(options.caseSensitive);
  const matches: ProseFindMatch[] = [];

  doc.descendants((node, pos) => {
    if (matches.length >= maxMatches) return false;
    if (!node.isTextblock) return true;

    let blockText = "";
    const posMap: number[] = [];

    node.forEach((child, offset) => {
      if (child.isText && child.text) {
        const basePos = pos + 1 + offset;
        blockText += child.text;
        for (let i = 0; i < child.text.length; i += 1) {
          posMap.push(basePos + i);
        }
      } else if (child.isLeaf) {
        blockText += "\uFFFC";
        posMap.push(-1);
      }
    });

    if (blockText.length >= query.length) {
      const remaining = maxMatches - matches.length;
      const localMatches = findTextMatchesInString(blockText, query, {
        caseSensitive,
        maxMatches: remaining,
      });
      for (const m of localMatches) {
        let valid = m.end > m.start;
        for (let k = m.start; k < m.end; k += 1) {
          if ((posMap[k] ?? -1) < 0) {
            valid = false;
            break;
          }
        }
        if (!valid) continue;
        const from = posMap[m.start];
        const lastCharPos = posMap[m.end - 1];
        if (from === undefined || lastCharPos === undefined) continue;
        matches.push({ from, to: lastCharPos + 1 });
        if (matches.length >= maxMatches) break;
      }
    }

    return false;
  });

  return matches;
}

/**
 * Step `currentIndex` by `delta` with wrap-around within `[0, total - 1]`.
 * Returns `-1` when `total <= 0`.
 */
export function wrapMatchIndex(
  currentIndex: number,
  total: number,
  delta: number,
): number {
  if (total <= 0) return -1;
  if (currentIndex < 0) {
    return delta >= 0 ? 0 : total - 1;
  }
  return (((currentIndex + delta) % total) + total) % total;
}
