export interface MarkdownProposalInput {
  targetText: string;
  replacement: string;
  contextBefore?: string | null;
  contextAfter?: string | null;
}

export type MarkdownProposalApplyResult =
  | {
      ok: true;
      nextBody: string;
      startOffset: number;
      endOffset: number;
    }
  | {
      ok: false;
      reason: "not_found" | "ambiguous";
      message: string;
    };

function findAllOccurrences(haystack: string, needle: string): number[] {
  if (!needle) return [];
  const offsets: number[] = [];
  let idx = haystack.indexOf(needle);
  while (idx >= 0) {
    offsets.push(idx);
    idx = haystack.indexOf(needle, idx + Math.max(1, needle.length));
  }
  return offsets;
}

function scoreSurroundings(
  text: string,
  offset: number,
  length: number,
  prefix: string,
  suffix: string,
): number {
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

export function applyMarkdownEditProposal(
  markdown: string,
  proposal: MarkdownProposalInput,
): MarkdownProposalApplyResult {
  const body = String(markdown ?? "").replace(/\r\n?/g, "\n");
  const target = String(proposal.targetText ?? "").replace(/\r\n?/g, "\n");
  const replacement = String(proposal.replacement ?? "").replace(/\r\n?/g, "\n");
  const contextBefore =
    typeof proposal.contextBefore === "string"
      ? proposal.contextBefore.replace(/\r\n?/g, "\n")
      : "";
  const contextAfter =
    typeof proposal.contextAfter === "string"
      ? proposal.contextAfter.replace(/\r\n?/g, "\n")
      : "";

  if (!target) {
    if (body.trim().length === 0) {
      if (!replacement) {
        return {
          ok: false,
          reason: "not_found",
          message: "建议写入的正文内容为空。",
        };
      }
      return {
        ok: true,
        nextBody: replacement,
        startOffset: 0,
        endOffset: body.length,
      };
    }
    return {
      ok: false,
      reason: "not_found",
      message: "当前正文已非空，无法直接应用空白正文写入建议（避免覆盖已有内容）。",
    };
  }

  const occurrences = findAllOccurrences(body, target);
  if (occurrences.length === 0) {
    return {
      ok: false,
      reason: "not_found",
      message: "正文相关段落已变动，未找到原文片段。",
    };
  }

  let chosenOffset = occurrences[0] ?? 0;
  if (occurrences.length > 1) {
    if (!contextBefore && !contextAfter) {
      return {
        ok: false,
        reason: "ambiguous",
        message: `正文中存在 ${occurrences.length} 处相同片段，缺少上下文定位信息。`,
      };
    }

    const scored = occurrences
      .map((offset) => ({
        offset,
        score: scoreSurroundings(
          body,
          offset,
          target.length,
          contextBefore,
          contextAfter,
        ),
      }))
      .sort((a, b) => b.score - a.score);

    const top = scored[0];
    const second = scored[1];
    if (!top || top.score === 0 || (second && second.score === top.score)) {
      return {
        ok: false,
        reason: "ambiguous",
        message: "正文中存在多处相同片段且上下文匹配不唯一。",
      };
    }
    chosenOffset = top.offset;
  }

  const endOffset = chosenOffset + target.length;
  const nextBody = `${body.slice(0, chosenOffset)}${replacement}${body.slice(endOffset)}`;
  return {
    ok: true,
    nextBody,
    startOffset: chosenOffset,
    endOffset,
  };
}
