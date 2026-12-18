import { t } from "../i18n";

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
          message: t("proposal.emptyBody"),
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
      message: t("proposal.nonEmptyGuard"),
    };
  }

  const occurrences = findAllOccurrences(body, target);
  if (occurrences.length === 0) {
    return {
      ok: false,
      reason: "not_found",
      message: t("proposal.targetNotFound"),
    };
  }

  let chosenOffset = occurrences[0] ?? 0;
  if (occurrences.length > 1) {
    if (!contextBefore && !contextAfter) {
      return {
        ok: false,
        reason: "ambiguous",
        message: t("proposal.multipleNoContext", { count: occurrences.length }),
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
        message: t("proposal.multipleAmbiguous"),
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

export type BridgeBodyPatchResult =
  | { ok: true; changed: boolean; nextBody: string }
  | { ok: false; code: "VALIDATION_ERROR" | "CONFLICT"; status: 400 | 409; error: string };

export function applyBridgeBodyPatch(
  prevBody: string,
  patch: Record<string, unknown>,
): BridgeBodyPatchResult {
  const hasEditsArray = Array.isArray(patch?.edits);
  const hasSingleTarget = typeof patch?.targetText === "string";
  const hasBody = typeof patch?.body === "string";

  if ((hasEditsArray || hasSingleTarget) && hasBody) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      status: 400,
      error: t("proposal.mutuallyExclusive"),
    };
  }

  if (hasEditsArray || hasSingleTarget) {
    const editsList = hasEditsArray
      ? (patch.edits as unknown[])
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
          error: t("proposal.invalidEditAt", { index: i + 1 }),
        };
      }
      const rec = item as Record<string, unknown>;
      const res = applyMarkdownEditProposal(working, {
        targetText: typeof rec.targetText === "string" ? rec.targetText : "",
        replacement: typeof rec.replacement === "string" ? rec.replacement : "",
        contextBefore:
          typeof rec.contextBefore === "string" ? rec.contextBefore : null,
        contextAfter:
          typeof rec.contextAfter === "string" ? rec.contextAfter : null,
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
        ? `${prevBody.replace(/\n+$/, "")}\n\n${String(patch.body)}`
        : String(patch.body);
    return {
      ok: true,
      changed: nextBody !== prevBody,
      nextBody,
    };
  }

  return { ok: true, changed: false, nextBody: prevBody };
}
