import { Slice, type Node as ProseNode } from "@milkdown/kit/prose/model";
import { Selection, TextSelection } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";

export interface MinimalProseMirrorDiff {
  from: number;
  oldTo: number;
  newTo: number;
}

interface KeyDiffOp {
  type: "equal" | "replace";
  aStart: number;
  aEnd: number;
  bStart: number;
  bEnd: number;
}

interface InlinePatchToken {
  key: string;
  start: number;
  end: number;
  isPunctOrSpace: boolean;
  charLen: number;
}

interface PatchOperation {
  from: number;
  to: number;
  slice: Slice;
}

/**
 * Bounded O(ND) Myers diff over string key arrays. Returns `null` when the
 * edit script exceeds `maxD` so callers can fall back to a coarse replace.
 */
function myersKeyDiffOps(
  a: ReadonlyArray<string>,
  b: ReadonlyArray<string>,
  maxD: number,
): KeyDiffOp[] | null {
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

  const result: KeyDiffOp[] = [];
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
      const trace: Int32Array[] = [];
      let solvedD = -1;

      outer: for (let d = 0; d <= max; d += 1) {
        trace.push(v.slice());
        for (let k = -d; k <= d; k += 2) {
          let x: number;
          if (
            k === -d ||
            (k !== d && (v[k - 1 + offset] ?? 0) < (v[k + 1 + offset] ?? 0))
          ) {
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

      if (solvedD < 0) return null;

      const revOps: KeyDiffOp[] = [];
      const pushRev = (
        type: "equal" | "replace",
        aS: number,
        aE: number,
        bS: number,
        bE: number,
      ) => {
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
          revOps.push({
            type,
            aStart: absAS,
            aEnd: absAE,
            bStart: absBS,
            bEnd: absBE,
          });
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
          (k !== d &&
            (prevV[k - 1 + offset] ?? 0) < (prevV[k + 1 + offset] ?? 0))
            ? k + 1
            : k - 1;
        const prevX = prevV[prevK + offset] ?? 0;
        const prevY = prevX - prevK;

        if (x > prevX && y > prevY) {
          const snakeLen = Math.min(x - prevX, y - prevY);
          const sX = x - snakeLen;
          const sY = y - snakeLen;
          pushRev("equal", sX, x, sY, y);
          x = sX;
          y = sY;
        }

        if (prevX < x || prevY < y) {
          pushRev("replace", prevX, x, prevY, y);
        }
        x = prevX;
        y = prevY;
      }

      if (x > 0 && y > 0) {
        pushRev("equal", 0, x, 0, y);
      }

      for (let i = revOps.length - 1; i >= 0; i -= 1) {
        const op = revOps[i];
        if (!op) continue;
        const last = result[result.length - 1];
        if (
          last &&
          last.type === op.type &&
          last.aEnd === op.aStart &&
          last.bEnd === op.bStart
        ) {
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

function tokenizeInlineContent(blockNode: ProseNode): InlinePatchToken[] {
  const tokens: InlinePatchToken[] = [];
  blockNode.forEach((child, offset) => {
    if (child.isText && child.text) {
      const markKey =
        child.marks.length > 0
          ? JSON.stringify(child.marks.map((m) => m.toJSON()))
          : "";
      const pieces = child.text.match(/[A-Za-z0-9_]+|[ \t]+|./gu) ?? [
        child.text,
      ];
      let curOff = offset;
      for (const piece of pieces) {
        tokens.push({
          key: markKey ? `T:${markKey}:${piece}` : `T:${piece}`,
          start: curOff,
          end: curOff + piece.length,
          isPunctOrSpace: /^[\s.,;:!?，。；：！？、'"()（）[\]【】—–-]+$/.test(
            piece,
          ),
          charLen: piece.length,
        });
        curOff += piece.length;
      }
    } else {
      tokens.push({
        key: `N:${JSON.stringify(child.toJSON())}`,
        start: offset,
        end: offset + child.nodeSize,
        isPunctOrSpace: false,
        charLen: 1,
      });
    }
  });
  return tokens;
}

function buildTextblockInlineOps(
  oldBlockPos: number,
  oldBlock: ProseNode,
  newBlock: ProseNode,
): PatchOperation[] | null {
  const oldTokens = tokenizeInlineContent(oldBlock);
  const newTokens = tokenizeInlineContent(newBlock);
  if (oldTokens.length > 1500 || newTokens.length > 1500) {
    return null;
  }

  const rawOps = myersKeyDiffOps(
    oldTokens.map((t) => t.key),
    newTokens.map((t) => t.key),
    160,
  );
  if (!rawOps) return null;

  const replaceOps = rawOps.filter((op) => op.type === "replace");
  if (replaceOps.length === 0) return [];

  // Coalesce spurious 1-2 char coincidences between two adjacent replacement runs
  const merged: KeyDiffOp[] = [];
  for (const next of replaceOps) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.aEnd > prev.aStart &&
      prev.bEnd > prev.bStart &&
      next.aEnd > next.aStart &&
      next.bEnd > next.bStart
    ) {
      const gapTokens = oldTokens.slice(prev.aEnd, next.aStart);
      const gapChars = gapTokens.reduce((sum, t) => sum + t.charLen, 0);
      const allPunct = gapTokens.every((t) => t.isPunctOrSpace);
      const changeMass =
        prev.aEnd -
        prev.aStart +
        (prev.bEnd - prev.bStart) +
        (next.aEnd - next.aStart) +
        (next.bEnd - next.bStart);
      if (allPunct || (gapChars <= 2 && changeMass >= gapChars * 6)) {
        prev.aEnd = next.aEnd;
        prev.bEnd = next.bEnd;
        continue;
      }
    }
    merged.push({ ...next });
  }

  const contentBase = oldBlockPos + 1;
  const oldContentLen = oldBlock.content.size;
  const newContentLen = newBlock.content.size;

  return merged.map((op) => {
    const oldStartTok = oldTokens[op.aStart];
    const oldEndTok = oldTokens[op.aEnd - 1];
    const oldPrevTok = op.aStart > 0 ? oldTokens[op.aStart - 1] : undefined;
    const oldRelFrom = oldStartTok
      ? oldStartTok.start
      : oldPrevTok
        ? oldPrevTok.end
        : 0;
    const oldRelTo =
      op.aEnd > op.aStart && oldEndTok ? oldEndTok.end : oldRelFrom;

    const newStartTok = newTokens[op.bStart];
    const newEndTok = newTokens[op.bEnd - 1];
    const newPrevTok = op.bStart > 0 ? newTokens[op.bStart - 1] : undefined;
    const newRelFrom = newStartTok
      ? newStartTok.start
      : newPrevTok
        ? newPrevTok.end
        : 0;
    const newRelTo =
      op.bEnd > op.bStart && newEndTok ? newEndTok.end : newRelFrom;

    const clampedOldFrom = Math.max(0, Math.min(oldContentLen, oldRelFrom));
    const clampedOldTo = Math.max(
      clampedOldFrom,
      Math.min(oldContentLen, oldRelTo),
    );
    const clampedNewFrom = Math.max(0, Math.min(newContentLen, newRelFrom));
    const clampedNewTo = Math.max(
      clampedNewFrom,
      Math.min(newContentLen, newRelTo),
    );

    return {
      from: contentBase + clampedOldFrom,
      to: contentBase + clampedOldTo,
      slice: newBlock.slice(clampedNewFrom, clampedNewTo),
    };
  });
}

function collectFineGrainedDocOps(
  oldDoc: ProseNode,
  nextDoc: ProseNode,
): PatchOperation[] | null {
  const extractBlocks = (doc: ProseNode) => {
    const list: Array<{ pos: number; end: number; node: ProseNode; key: string }> =
      [];
    let pos = 0;
    for (let i = 0; i < doc.childCount; i += 1) {
      const node = doc.child(i);
      const end = pos + node.nodeSize;
      list.push({ pos, end, node, key: JSON.stringify(node.toJSON()) });
      pos = end;
    }
    return list;
  };

  const oldBlocks = extractBlocks(oldDoc);
  const newBlocks = extractBlocks(nextDoc);
  if (oldBlocks.length > 512 || newBlocks.length > 512) return null;

  const blockOps = myersKeyDiffOps(
    oldBlocks.map((b) => b.key),
    newBlocks.map((b) => b.key),
    128,
  );
  if (!blockOps) return null;

  const ops: PatchOperation[] = [];
  for (const run of blockOps) {
    if (run.type !== "replace") continue;
    const oldLen = run.aEnd - run.aStart;
    const newLen = run.bEnd - run.bStart;

    let refinedAll = oldLen > 0 && oldLen === newLen;
    if (refinedAll) {
      const pairedOps: PatchOperation[] = [];
      for (let k = 0; k < oldLen; k += 1) {
        const ob = oldBlocks[run.aStart + k];
        const nb = newBlocks[run.bStart + k];
        if (
          !ob ||
          !nb ||
          !ob.node.isTextblock ||
          !nb.node.isTextblock ||
          !ob.node.sameMarkup(nb.node)
        ) {
          refinedAll = false;
          break;
        }
        const inlineOps = buildTextblockInlineOps(ob.pos, ob.node, nb.node);
        if (!inlineOps) {
          refinedAll = false;
          break;
        }
        pairedOps.push(...inlineOps);
      }
      if (refinedAll) {
        ops.push(...pairedOps);
        continue;
      }
    }

    const oldRunFrom =
      run.aStart < oldBlocks.length
        ? (oldBlocks[run.aStart]?.pos ?? oldDoc.content.size)
        : oldDoc.content.size;
    const oldRunTo =
      oldLen > 0
        ? (oldBlocks[run.aEnd - 1]?.end ?? oldRunFrom)
        : oldRunFrom;
    const newRunFrom =
      run.bStart < newBlocks.length
        ? (newBlocks[run.bStart]?.pos ?? nextDoc.content.size)
        : nextDoc.content.size;
    const newRunTo =
      newLen > 0
        ? (newBlocks[run.bEnd - 1]?.end ?? newRunFrom)
        : newRunFrom;

    ops.push({
      from: oldRunFrom,
      to: oldRunTo,
      slice: new Slice(nextDoc.content.cut(newRunFrom, newRunTo), 0, 0),
    });
  }

  return ops;
}

/**
 * Compute the minimal ProseMirror range where `oldDoc` and `nextDoc` differ,
 * clamping any overlap that occurs when editing repeated text spans.
 */
export function computeMinimalProseMirrorDiff(
  oldDoc: ProseNode,
  nextDoc: ProseNode,
): MinimalProseMirrorDiff | null {
  const diffStart = oldDoc.content.findDiffStart(nextDoc.content);
  if (diffStart === null) return null;
  const diffEnd = oldDoc.content.findDiffEnd(nextDoc.content);
  if (!diffEnd) return null;

  const from = Math.min(diffStart, diffEnd.a, diffEnd.b);
  return {
    from,
    oldTo: Math.max(from, diffEnd.a),
    newTo: Math.max(from, diffEnd.b),
  };
}

/**
 * Apply `nextDoc` to a live ProseMirror `EditorView` via multi-hunk block +
 * intra-block fine-grained `tr.replace` steps inside a single transaction so
 * untouched paragraphs, intermediate sentences, comment ranges, and single-step
 * undo history remain intact. Falls back to minimal single-span / full-doc
 * replacement while guaranteeing `view.state.doc.eq(nextDoc)` on success.
 */
export function applyMinimalDocPatch(
  view: EditorView,
  nextDoc: ProseNode,
): boolean {
  if (view.state.doc.eq(nextDoc)) return true;

  try {
    const fineOps = collectFineGrainedDocOps(view.state.doc, nextDoc);
    if (fineOps && fineOps.length > 0) {
      const fineTr = view.state.tr;
      const descending = [...fineOps].sort((a, b) => b.from - a.from);
      let stepOk = true;
      for (const op of descending) {
        try {
          fineTr.replace(op.from, op.to, op.slice);
        } catch {
          stepOk = false;
          break;
        }
      }
      if (stepOk && fineTr.doc.eq(nextDoc)) {
        view.dispatch(fineTr);
        return true;
      }
    }

    const diff = computeMinimalProseMirrorDiff(view.state.doc, nextDoc);
    if (!diff) return true;

    const tr = view.state.tr.replace(
      diff.from,
      diff.oldTo,
      nextDoc.slice(diff.from, diff.newTo),
    );
    if (tr.doc.eq(nextDoc)) {
      view.dispatch(tr);
      return true;
    }

    const prevAnchor = view.state.selection.anchor;
    const prevHead = view.state.selection.head;
    const fullTr = view.state.tr.replace(
      0,
      view.state.doc.content.size,
      new Slice(nextDoc.content, 0, 0),
    );
    const maxPos = fullTr.doc.content.size;
    const clampedAnchor = Math.max(0, Math.min(maxPos, prevAnchor));
    const clampedHead = Math.max(0, Math.min(maxPos, prevHead));
    try {
      fullTr.setSelection(
        TextSelection.between(
          fullTr.doc.resolve(clampedAnchor),
          fullTr.doc.resolve(clampedHead),
        ),
      );
    } catch {
      fullTr.setSelection(Selection.near(fullTr.doc.resolve(clampedAnchor)));
    }
    view.dispatch(fullTr);
    return view.state.doc.eq(nextDoc);
  } catch {
    return false;
  }
}
