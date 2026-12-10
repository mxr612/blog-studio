import { listSafeCompactionSplitIndices } from "./context-pipeline.mjs";

/**
 * Token-budget compaction, modeled on Pi coding-agent (`core/compaction`):
 * compact once the context exceeds `contextWindow - reserveTokens`, and keep
 * roughly `keepRecentTokens` of the most recent messages verbatim.
 */
export const DEFAULT_COMPACTION_SETTINGS = Object.freeze({
  enabled: true,
  reserveTokens: 16_384,
  keepRecentTokens: 20_000,
});

/** Used when neither the model registry nor the upstream reports a window. */
export const FALLBACK_CONTEXT_WINDOW = 128_000;

/**
 * @param {unknown} raw
 * @returns {{ enabled: boolean, reserveTokens: number, keepRecentTokens: number }}
 */
export function normalizeCompactionSettings(raw) {
  const obj =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? /** @type {Record<string, unknown>} */ (raw)
      : {};
  const positiveInt = (value, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
  };
  return {
    enabled:
      typeof obj.enabled === "boolean"
        ? obj.enabled
        : DEFAULT_COMPACTION_SETTINGS.enabled,
    reserveTokens: positiveInt(
      obj.reserveTokens,
      DEFAULT_COMPACTION_SETTINGS.reserveTokens,
    ),
    keepRecentTokens: positiveInt(
      obj.keepRecentTokens,
      DEFAULT_COMPACTION_SETTINGS.keepRecentTokens,
    ),
  };
}

function contentChars(content) {
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return 0;
  let chars = 0;
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") {
      chars += block.text.length;
    } else if (block.type === "thinking" && typeof block.thinking === "string") {
      chars += block.thinking.length;
    } else if (block.type === "toolCall") {
      chars += String(block.name ?? "").length;
      try {
        chars += JSON.stringify(block.arguments ?? {}).length;
      } catch {
        // ignore unserializable arguments
      }
    } else if (block.type === "image") {
      chars += 4_800; // ~1200 tokens, same as Pi
    }
  }
  return chars;
}

/**
 * Conservative chars/4 token estimate for one stored session message.
 * @param {any} message
 * @returns {number}
 */
export function estimateMessageTokens(message) {
  if (!message || typeof message !== "object") return 0;
  let chars = 0;
  if (message.role === "custom") {
    chars =
      String(message.renderedText ?? "").length +
      String(message.summary ?? "").length;
  } else {
    chars = contentChars(message.content);
  }
  return Math.ceil(chars / 4);
}

/**
 * @param {any} usage
 * @returns {number}
 */
function usageTokens(usage) {
  if (!usage || typeof usage !== "object") return 0;
  const total = Number(usage.totalTokens);
  if (Number.isFinite(total) && total > 0) return total;
  return (
    Number(usage.input ?? 0) +
    Number(usage.output ?? 0) +
    Number(usage.cacheRead ?? 0) +
    Number(usage.cacheWrite ?? 0)
  );
}

/**
 * Estimate the current context size. Prefer the provider-reported usage of the
 * latest valid assistant message, then add estimates for messages after it.
 *
 * Assistant messages in the tail kept verbatim by a previous compaction carry
 * usage measured against the pre-compaction context, so they are ignored.
 *
 * @param {any[]} messages
 * @returns {number}
 */
export function estimateContextTokens(messages) {
  const list = Array.isArray(messages) ? messages : [];
  let usageFloor = 0;
  const first = list[0];
  if (first?.role === "custom" && first.customType === "compaction-summary") {
    const kept = Number(first.keptTailCount);
    // Legacy compactions did not record the kept tail; don't trust any usage.
    usageFloor = Number.isFinite(kept) && kept >= 0 ? 1 + kept : list.length;
  }

  for (let i = list.length - 1; i >= usageFloor; i -= 1) {
    const msg = list[i];
    if (
      msg?.role === "assistant" &&
      msg.stopReason !== "aborted" &&
      msg.stopReason !== "error"
    ) {
      const reported = usageTokens(msg.usage);
      if (reported > 0) {
        let trailing = 0;
        for (let j = i + 1; j < list.length; j += 1) {
          trailing += estimateMessageTokens(list[j]);
        }
        return reported + trailing;
      }
    }
  }

  let estimated = 0;
  for (const msg of list) estimated += estimateMessageTokens(msg);
  return estimated;
}

/**
 * @param {number} contextTokens
 * @param {number} contextWindow
 * @param {{ enabled: boolean, reserveTokens: number }} settings
 */
export function shouldCompact(contextTokens, contextWindow, settings) {
  if (!settings.enabled) return false;
  return contextTokens > contextWindow - settings.reserveTokens;
}

/**
 * Pick a safe split index that keeps at least `keepRecentTokens` of recent
 * messages verbatim. Returns `-1` when nothing older than the kept tail can be
 * summarized.
 *
 * @param {any[]} messages
 * @param {number} keepRecentTokens
 * @returns {number}
 */
export function findTokenBudgetSplitIndex(messages, keepRecentTokens) {
  const safe = listSafeCompactionSplitIndices(messages);
  if (safe.length === 0) return -1;

  let target = 0;
  let acc = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    acc += estimateMessageTokens(messages[i]);
    if (acc >= keepRecentTokens) {
      target = i;
      break;
    }
  }

  // Largest safe index at or before the target keeps >= keepRecentTokens.
  // Like Pi, prefer starting the kept tail at a turn boundary (user message or
  // the turn-context that precedes it) so the summary covers whole turns.
  const isTurnStart = (idx) => {
    const role = messages[idx]?.role;
    return role === "user" || role === "custom";
  };
  let best = -1;
  let bestTurnStart = -1;
  for (const idx of safe) {
    if (idx > target) continue;
    if (idx > best) best = idx;
    if (isTurnStart(idx) && idx > bestTurnStart) bestTurnStart = idx;
  }
  if (bestTurnStart > 0) best = bestTurnStart;
  if (best <= 0 || best >= messages.length) return -1;
  return best;
}

/**
 * Effective window to budget against. Never let the kept tail reach the
 * compaction threshold, or every turn would compact without freeing room.
 *
 * @param {{ contextWindow?: number } | null | undefined} model
 * @param {{ enabled: boolean, reserveTokens: number, keepRecentTokens: number }} settings
 */
export function resolveCompactionBudget(model, settings) {
  const window = Number(model?.contextWindow);
  const contextWindow =
    Number.isFinite(window) && window > 0 ? window : FALLBACK_CONTEXT_WINDOW;
  const threshold = Math.max(1, contextWindow - settings.reserveTokens);
  const keepRecentTokens = Math.min(
    settings.keepRecentTokens,
    Math.floor(threshold / 2),
  );
  return { contextWindow, keepRecentTokens };
}
