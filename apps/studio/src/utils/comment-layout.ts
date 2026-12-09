export interface AnchoredCommentLayoutItem {
  id: string;
  desiredTop: number;
  height: number;
  priority?: boolean;
}

export interface AnchoredCommentLayoutResult {
  tops: Record<string, number>;
  totalHeight: number;
}

/**
 * Resolve vertical offsets for margin-anchored comment cards inside the
 * document stage so cards sit beside their text anchors without overlapping.
 * When a card has `priority: true` (expanded thread or active composer),
 * it stays at its desired anchor offset and pushes neighbors above/below.
 */
export function computeAnchoredCommentLayout(
  items: ReadonlyArray<AnchoredCommentLayoutItem>,
  options: { minTop?: number; gap?: number } = {},
): AnchoredCommentLayoutResult {
  const minTop = Number.isFinite(options.minTop) ? Number(options.minTop) : 0;
  const gap = Math.max(0, Number.isFinite(options.gap) ? Number(options.gap) : 12);

  if (!items || items.length === 0) {
    return { tops: {}, totalHeight: minTop };
  }

  const normalized = items.map((item, origIdx) => ({
    id: item.id,
    desiredTop: Number.isFinite(item.desiredTop)
      ? Math.max(minTop, item.desiredTop)
      : minTop,
    height: Math.max(0, Number.isFinite(item.height) ? item.height : 0),
    priority: Boolean(item.priority),
    origIdx,
  }));

  normalized.sort((a, b) => {
    if (a.desiredTop !== b.desiredTop) return a.desiredTop - b.desiredTop;
    return a.origIdx - b.origIdx;
  });

  const tops = new Array<number>(normalized.length).fill(minTop);
  const priorityIdx = normalized.findIndex((item) => item.priority);

  if (priorityIdx >= 0) {
    const active = normalized[priorityIdx]!;
    tops[priorityIdx] = Math.max(minTop, active.desiredTop);

    for (let i = priorityIdx + 1; i < normalized.length; i += 1) {
      const prevBottom = tops[i - 1]! + normalized[i - 1]!.height + gap;
      tops[i] = Math.max(normalized[i]!.desiredTop, prevBottom);
    }

    for (let i = priorityIdx - 1; i >= 0; i -= 1) {
      const nextTop = tops[i + 1]!;
      tops[i] = Math.min(
        normalized[i]!.desiredTop,
        nextTop - normalized[i]!.height - gap,
      );
    }

    if (tops[0]! < minTop) {
      let cursor = minTop;
      for (let i = 0; i < normalized.length; i += 1) {
        const nextTop = Math.max(tops[i]!, cursor);
        tops[i] = nextTop;
        cursor = nextTop + normalized[i]!.height + gap;
      }
    }
  } else {
    let cursor = minTop;
    for (let i = 0; i < normalized.length; i += 1) {
      const top = Math.max(minTop, normalized[i]!.desiredTop, cursor);
      tops[i] = top;
      cursor = top + normalized[i]!.height + gap;
    }
  }

  const resultTops: Record<string, number> = {};
  let totalHeight = minTop;
  for (let i = 0; i < normalized.length; i += 1) {
    const item = normalized[i]!;
    const top = Math.round(tops[i]!);
    resultTops[item.id] = top;
    totalHeight = Math.max(totalHeight, top + Math.ceil(item.height) + gap);
  }

  return {
    tops: resultTops,
    totalHeight,
  };
}
