import path from "node:path";
import { Agent } from "@mariozechner/pi-agent-core";
import { completeSimple, streamSimple } from "@mariozechner/pi-ai";
import {
  extractCitationFrontmatter,
  mergeBibtexPools,
  removeBibtexEntries,
  upsertBibtexEntries,
} from "@mxr612/blog-cli/bibtex";
import {
  DEFAULT_COMPACTION_SETTINGS,
  estimateContextTokens,
  findTokenBudgetSplitIndex,
  resolveCompactionBudget,
  shouldCompact,
} from "./compaction.mjs";
import {
  buildWritingSystemPrompt,
  convertWritingMessagesToLlm,
  prepareTurnMessages,
  stripMemoryForCompaction,
  transformWritingContext,
} from "./context-pipeline.mjs";
import { openAgentDatabase, renderArticleMemory } from "./db.mjs";
import {
  buildCompactDocDiff,
  extractMarkdownOutline,
  rebaseAnchorForMarkdownEdit,
  resolveAnchorInMarkdown,
} from "./document-utils.mjs";
import {
  createLocalHarnessTools,
  createSensitivePathChecker,
} from "./local-tools.mjs";
import {
  extractMarkdownImageRefs,
  loadAgentImage,
  prepareUserAttachments,
} from "./media-utils.mjs";
import {
  defaultAgentSettingsPath,
  isRegistryModel,
  listUpstreamModels,
  lookupModelContextWindow,
  modelContextCachePath,
  normalizeAgentSettings,
  readAgentSettings,
  rememberModelContextWindows,
  resolveEffectiveAgentRuntime,
  resolvePiModel,
  toPublicAgentSettings,
  writeAgentSettings,
} from "./settings.mjs";
import { discoverLocalSkills } from "./skills.mjs";
import {
  defaultPiAgentDir,
  readLocalPiConfig,
  resolveActivePiSelection,
} from "./pi-config.mjs";
import { createWritingTools } from "./tools.mjs";

const SILENT_INTERNAL_TOOLS = new Set([
  "update_memory",
  "upsert_inline_note",
  "remove_inline_note",
]);

const TOOL_LABELS = {
  read_article: "阅读文章",
  search_article: "检索正文",
  read_image: "查看图片",
  read_citations: "检索文献",
  fetch_reference: "抓取文献",
  manage_citations: "管理文献库",
  list_comments: "查看其他评论",
  propose_edit: "生成修改建议",
  edit_article: "编辑正文",
  read_file: "读取文件",
  bash: "执行命令",
};


function clipText(value, maxLen) {
  const clean = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}

export function summarizeToolArgs(toolName, rawArgs) {
  const args =
    rawArgs && typeof rawArgs === "object"
      ? /** @type {Record<string, unknown>} */ (rawArgs)
      : {};
  if (toolName === "read_article") {
    if (typeof args.sectionHeading === "string" && args.sectionHeading.trim()) {
      return `章节「${clipText(args.sectionHeading, 32)}」`;
    }
    if (args.startLine || args.endLine) {
      return `L${args.startLine ?? 1}–L${args.endLine ?? "末"}`;
    }
    return "正文前段";
  }
  if (toolName === "search_article") {
    const q = clipText(args.query, 32);
    return q ? `「${q}」` : "";
  }
  if (toolName === "read_image") {
    return clipText(args.source, 48);
  }
  if (toolName === "read_citations") {
    const q = clipText(args.query, 32);
    return q ? `「${q}」` : "全部文献";
  }
  if (toolName === "fetch_reference") {
    return clipText(args.urlOrDoi, 48);
  }
  if (toolName === "manage_citations") {
    if (args.action === "remove") {
      const keys = Array.isArray(args.keys) ? args.keys : [];
      return keys.length > 0 ? `移除 ${keys.slice(0, 3).join(", ")}` : "移除文献";
    }
    return clipText(args.rationale, 40) || "写入文献条目";
  }
  if (toolName === "list_comments") {
    const st = String(args.status ?? "all");
    return st === "open" ? "进行中" : st === "resolved" ? "已解决" : "全部";
  }
  if (toolName === "propose_edit") {
    const r = clipText(args.rationale, 40);
    return r || (!args.targetText ? "写入正文" : "正文改写");
  }
  if (toolName === "edit_article") {
    const r = clipText(args.rationale, 40);
    return r || (!args.targetText ? "写入正文" : "直接修改正文");
  }
  if (toolName === "read_file") {
    const rawPath = String(args.path ?? "").trim();
    if (!rawPath) return "";
    const normalized = rawPath.replace(/\\/g, "/");
    const base = path.posix.basename(normalized);
    const display =
      base === "SKILL.md"
        ? `${path.posix.basename(path.posix.dirname(normalized))}/SKILL.md`
        : base || normalized;
    if (args.offset) {
      return `${clipText(display, 32)} L${args.offset}`;
    }
    return clipText(display, 36);
  }
  if (toolName === "bash") {
    return clipText(args.command, 56);
  }
  return "";
}

function extractToolResultText(result) {
  if (!result || !Array.isArray(result.content)) return "";
  return result.content
    .filter((b) => b && b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
}

export function summarizeToolResult(toolName, result, isError) {
  const rawText = extractToolResultText(result).trim();
  const preview =
    rawText.length > 1200 ? `${rawText.slice(0, 1200)}\n…` : rawText;

  if (isError) {
    return {
      summary: clipText(rawText, 48) || "执行失败",
      preview,
    };
  }

  const details =
    result?.details && typeof result.details === "object"
      ? result.details
      : {};

  if (toolName === "read_article") {
    const s = Number(details.startLine ?? 0);
    const e = Number(details.endLine ?? 0);
    if (s > 0 && e >= s) {
      return {
        summary: `已读 L${s}–L${e}${details.truncated ? "（已截断）" : ""}`,
        preview,
      };
    }
    return { summary: "已读取", preview };
  }
  if (toolName === "search_article") {
    const n = Number(details.matchCount ?? 0);
    return { summary: n > 0 ? `${n} 处匹配` : "无匹配", preview };
  }
  if (toolName === "read_image") {
    return {
      summary: details.ok === false ? "读取失败" : "已加载图片",
      preview,
    };
  }
  if (toolName === "read_citations") {
    const n = Number(details.count ?? 0);
    return { summary: `${n} 条文献`, preview };
  }
  if (toolName === "fetch_reference") {
    if (details.ok === false) {
      return { summary: "抓取失败", preview };
    }
    return {
      summary: details.suggestedKey ? `已提取 @${details.suggestedKey}` : "已提取文献",
      preview,
    };
  }
  if (toolName === "manage_citations") {
    if (details.ok === false) {
      return { summary: "文献更新失败", preview };
    }
    const added = Array.isArray(details.addedKeys) ? details.addedKeys.length : 0;
    const updated = Array.isArray(details.updatedKeys) ? details.updatedKeys.length : 0;
    const removed = Array.isArray(details.removedKeys) ? details.removedKeys.length : 0;
    const parts = [];
    if (added > 0) parts.push(`+${added}`);
    if (updated > 0) parts.push(`~${updated}`);
    if (removed > 0) parts.push(`-${removed}`);
    return {
      summary: parts.length > 0 ? `已更新 (${parts.join(" ")})` : "无变更",
      preview,
    };
  }
  if (toolName === "list_comments") {
    const n = Number(details.count ?? 0);
    return { summary: `${n} 条评论`, preview };
  }
  if (toolName === "propose_edit") {
    return {
      summary: details.ok === false ? "未匹配原文" : "已生成卡片",
      preview,
    };
  }
  if (toolName === "edit_article") {
    return {
      summary: details.ok === false ? "编辑未应用" : "已直接应用",
      preview,
    };
  }
  if (toolName === "read_file") {
    if (details.isImage) {
      return {
        summary: "已读取图片",
        preview,
      };
    }
    if (details.isDirectory) {
      return {
        summary: `${Number(details.entryCount ?? 0)} 项`,
        preview,
      };
    }
    const s = Number(details.startLine ?? 0);
    const e = Number(details.endLine ?? 0);
    if (s > 0 && e >= s) {
      return {
        summary: `已读 L${s}–L${e}${details.truncated ? "（已截断）" : ""}`,
        preview,
      };
    }
    return { summary: "已读取", preview };
  }
  if (toolName === "bash") {
    if (details.timedOut) {
      return { summary: "已超时", preview };
    }
    if (details.aborted) {
      return { summary: "已中止", preview };
    }
    const code = details.exitCode;
    return {
      summary: typeof code === "number" ? `退出码 ${code}` : "已执行",
      preview,
    };
  }
  return { summary: "已完成", preview };
}

function extractAssistantText(message) {
  if (!message || !Array.isArray(message.content)) return "";
  return message.content
    .filter((block) => block && block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("");
}

function summarizeTitleFromPrompt(prompt, anchor, attachments = []) {
  const cleanPrompt = String(prompt ?? "").trim().replace(/\s+/g, " ");
  if (cleanPrompt) {
    return cleanPrompt.length > 36
      ? `${cleanPrompt.slice(0, 36)}…`
      : cleanPrompt;
  }
  const firstAttachment = Array.isArray(attachments) ? attachments[0] : null;
  if (firstAttachment && typeof firstAttachment.name === "string" && firstAttachment.name.trim()) {
    const prefix = firstAttachment.kind === "image" ? "图片：" : "附件：";
    const full = `${prefix}${firstAttachment.name.trim()}`;
    return full.length > 32 ? `${full.slice(0, 32)}…` : full;
  }
  const cleanQuote = String(anchor?.exact ?? "").trim().replace(/\s+/g, " ");
  if (cleanQuote) {
    return cleanQuote.length > 28 ? `${cleanQuote.slice(0, 28)}…` : cleanQuote;
  }
  return "新评论";
}

function extractUserDisplayData(msg) {
  const rawText =
    typeof msg?.displayText === "string"
      ? msg.displayText
      : typeof msg?.content === "string"
        ? msg.content
        : Array.isArray(msg?.content)
          ? msg.content
              .filter((b) => b && b.type === "text" && typeof b.text === "string")
              .map((b) => b.text)
              .join("\n")
          : "";

  const metaList = Array.isArray(msg?.attachments) ? msg.attachments : [];
  if (metaList.length === 0) {
    return { text: rawText, attachments: [] };
  }

  const imageBlocks = Array.isArray(msg?.content)
    ? msg.content.filter(
        (b) =>
          b &&
          b.type === "image" &&
          typeof b.data === "string" &&
          typeof b.mimeType === "string",
      )
    : [];
  const anchorImageCount = Math.max(0, Number(msg?.anchorImageCount ?? 0));
  const userImageBlocks = imageBlocks.slice(anchorImageCount);
  let imageCursor = 0;

  const attachments = metaList.map((meta) => {
    if (meta && meta.kind === "image") {
      const matched = userImageBlocks[imageCursor];
      imageCursor += 1;
      return {
        ...meta,
        ...(matched
          ? { previewUrl: `data:${matched.mimeType};base64,${matched.data}` }
          : {}),
      };
    }
    return meta;
  });

  return { text: rawText, attachments };
}

export function buildDisplayMessages(rawMessages, proposals) {
  const proposalsByToolCall = new Map();
  for (const p of proposals ?? []) {
    if (p.toolCallId) proposalsByToolCall.set(p.toolCallId, p);
  }

  const toolResultsByCallId = new Map();
  for (const msg of rawMessages ?? []) {
    if (msg && msg.role === "toolResult" && msg.toolCallId) {
      toolResultsByCallId.set(msg.toolCallId, msg);
    }
  }

  /** @type {any[]} */
  const display = [];
  for (let i = 0; i < (rawMessages ?? []).length; i += 1) {
    const msg = rawMessages[i];
    if (!msg || typeof msg !== "object") continue;

    if (msg.role === "user") {
      const { text, attachments } = extractUserDisplayData(msg);
      if (text.trim() || attachments.length > 0) {
        display.push({
          id: `u_${i}`,
          role: "user",
          text,
          ...(attachments.length > 0 ? { attachments } : {}),
          timestamp: Number(msg.timestamp ?? Date.now()),
        });
      }
      continue;
    }

    if (msg.role === "assistant") {
      const text = extractAssistantText(msg);
      const contentList = Array.isArray(msg.content) ? msg.content : [];
      /** @type {any[]} */
      const visibleTools = [];
      /** @type {any[]} */
      const stepBlocks = [];

      for (let bIdx = 0; bIdx < contentList.length; bIdx += 1) {
        const block = contentList[bIdx];
        if (!block || typeof block !== "object") continue;

        if (
          block.type === "thinking" &&
          typeof block.thinking === "string" &&
          block.thinking.trim()
        ) {
          stepBlocks.push({
            type: "thinking",
            id: `blk_th_${i}_${bIdx}`,
            text: block.thinking,
          });
          continue;
        }

        if (
          block.type === "text" &&
          typeof block.text === "string" &&
          block.text.trim()
        ) {
          stepBlocks.push({
            type: "text",
            id: `blk_tx_${i}_${bIdx}`,
            text: block.text,
          });
          continue;
        }

        if (block.type === "toolCall") {
          if (SILENT_INTERNAL_TOOLS.has(block.name)) continue;
          const resultMsg = toolResultsByCallId.get(block.id);
          const isError = Boolean(resultMsg?.isError);
          const summaryInfo = resultMsg
            ? summarizeToolResult(block.name, resultMsg, isError)
            : { summary: "已完成", preview: "" };
          const proposal = proposalsByToolCall.get(block.id) ?? null;
          const argSummary = summarizeToolArgs(block.name, block.arguments);
          const durationMs =
            resultMsg &&
            typeof resultMsg.timestamp === "number" &&
            typeof msg.timestamp === "number" &&
            resultMsg.timestamp >= msg.timestamp
              ? resultMsg.timestamp - msg.timestamp
              : undefined;
          const label = TOOL_LABELS[block.name] ?? block.name;

          const toolEntry = {
            toolCallId: block.id,
            name: block.name,
            label,
            argSummary,
            status: isError ? "error" : "done",
            resultSummary: summaryInfo.summary,
            resultPreview: summaryInfo.preview,
            ...(durationMs !== undefined ? { durationMs } : {}),
            proposalId: proposal?.id ?? null,
          };
          visibleTools.push(toolEntry);
          stepBlocks.push({
            type: "tool",
            id: `blk_tl_${i}_${bIdx}`,
            ...toolEntry,
          });
          if (proposal) {
            stepBlocks.push({
              type: "proposal",
              id: `blk_pr_${i}_${bIdx}`,
              proposalId: proposal.id,
            });
          }
        }
      }

      if (stepBlocks.length === 0) continue;

      const lastDisplay = display[display.length - 1];
      // Merge multi-step tool loop assistant messages of the same turn visually
      if (lastDisplay && lastDisplay.role === "assistant") {
        if (text.trim()) {
          lastDisplay.text = lastDisplay.text
            ? `${lastDisplay.text}\n\n${text}`
            : text;
        }
        lastDisplay.tools.push(...visibleTools);
        lastDisplay.blocks.push(...stepBlocks);
        lastDisplay.timestamp = Number(msg.timestamp ?? lastDisplay.timestamp);
      } else {
        display.push({
          id: `a_${i}`,
          role: "assistant",
          text,
          tools: visibleTools,
          blocks: stepBlocks,
          stopReason: msg.stopReason ?? "stop",
          timestamp: Number(msg.timestamp ?? Date.now()),
        });
      }
    }
  }
  return display;
}

/**
 * Create the main-process writing agent coordinator backed by Pi (`pi-agent-core`
 * + `pi-ai`) and built-in `node:sqlite`.
 *
 * @param {{
 *   dbPath?: string,
 *   db?: ReturnType<typeof openAgentDatabase>,
 *   settingsPath?: string,
 *   piAgentDir?: string,
 *   homeDir?: string,
 *   getWorkspaceDir?: () => string,
 *   getAssetCandidateDirs?: (localFilePath?: string | null) => string[],
 *   probeLoginShell?: boolean,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   readBibPool?: (doc: any) => Promise<string>,
 *   writeBibPool?: (doc: any, bibtex: string) => Promise<void>,
 *   getLiveDocument?: (docKey: string) => Promise<any>,
 *   applyLiveDocumentEdit?: (payload: any) => Promise<any>,
 *   applyLiveBibliography?: (payload: any) => Promise<any>,
 *   fetchReference?: (urlOrDoi: string, opts?: { signal?: AbortSignal }) => Promise<any>,
 *   fetchImage?: typeof fetch,
 *   resizeImage?: (buffer: Buffer, mime: string) => Promise<{ buffer: Buffer, mime: string, width?: number, height?: number }> | { buffer: Buffer, mime: string, width?: number, height?: number },
 *   onEvent?: (event: any) => void,
 *   streamFn?: import("@mariozechner/pi-agent-core").StreamFn,
 *   completeFn?: typeof completeSimple,
 *   fetchFn?: typeof fetch,
 *   modelResolver?: (settings: any) => import("@mariozechner/pi-ai").Model<any>,
 *   now?: () => number,
 * }} [options]
 */
export function createWritingAgentCoordinator(options = {}) {
  const db = options.db ?? openAgentDatabase(options.dbPath ?? ":memory:");
  const ownsDb = !options.db;
  let dbClosed = false;
  const settingsPath = options.settingsPath ?? defaultAgentSettingsPath();
  const env = options.env ?? process.env;
  const piAgentDir = options.piAgentDir ?? defaultPiAgentDir(env);
  const homeDir = options.homeDir;
  const getWorkspaceDir = options.getWorkspaceDir;
  const getAssetCandidateDirs = options.getAssetCandidateDirs;
  const probeLoginShell = options.probeLoginShell;
  const fetchImage = options.fetchImage;
  const resizeImage = options.resizeImage;
  const isSensitivePath = createSensitivePathChecker({
    homeDir,
    piAgentDir,
    settingsPath,
  });
  const baseStreamFn = options.streamFn ?? streamSimple;
  const completeFn = options.completeFn ?? completeSimple;
  const modelResolver = options.modelResolver ?? resolvePiModel;
  const now = options.now ?? (() => Date.now());

  /** @type {Map<string, { agent: Agent | null, docKey: string, scopeType: string, liveDocumentRef: { current: any }, modelSupportsImage?: boolean, sessionAutoApprove?: boolean, editPermission?: string, acceptingSteers: boolean, aborted: boolean, earlySteerMessages: any[], queuedSteers: Array<{ steerId: string, text: string, attachments?: any[], timestamp: number }>, injectedSteerCount: number, donePromise: Promise<void>, resolveDone: () => void }>} */
  const activeRuns = new Map();
  /** @type {Map<string, { commentId: string, docKey: string, resolve: (decision: { approved: boolean, alwaysAllow?: boolean, reason?: string }) => void }>} */
  const pendingApprovals = new Map();
  /** @type {Set<Promise<unknown>>} */
  const pendingConsolidations = new Set();
  /** @type {"propose" | "ask" | "auto"} */
  let lastKnownDefaultPermission = "propose";
  /** @type {"off" | "minimal" | "low" | "medium" | "high" | "xhigh"} */
  let lastKnownDefaultThinkingLevel = "off";

  function normalizeEditPermission(value) {
    return value === "ask" || value === "auto" || value === "propose"
      ? value
      : null;
  }

  function normalizeThinkingLevelOrNull(value) {
    return value === "off" ||
      value === "minimal" ||
      value === "low" ||
      value === "medium" ||
      value === "high" ||
      value === "xhigh"
      ? value
      : null;
  }

  function normalizeOptionalString(value) {
    return typeof value === "string" && value.trim() ? value.trim() : "";
  }

  function syncLastKnownDefaults(settings) {
    lastKnownDefaultPermission =
      normalizeEditPermission(settings?.editPermission) ??
      lastKnownDefaultPermission;
    lastKnownDefaultThinkingLevel =
      normalizeThinkingLevelOrNull(settings?.thinkingLevel) ??
      lastKnownDefaultThinkingLevel;
  }

  /**
   * Resolve the concrete vendor model the current settings point at, as
   * `{ source, provider, model }`, so a new thread can freeze it.
   */
  function resolveDefaultThreadModel(settings) {
    if (settings.source === "pi") {
      const selection = resolveActivePiSelection(
        readLocalPiConfig({ piAgentDir, env }),
        { piProvider: settings.piProvider, piModel: settings.piModel },
      );
      return {
        source: "pi",
        provider:
          normalizeOptionalString(selection.providerId) ||
          normalizeOptionalString(settings.piProvider),
        model:
          normalizeOptionalString(selection.model?.id) ||
          normalizeOptionalString(settings.piModel),
      };
    }
    return {
      source: "app",
      provider: settings.provider,
      model: normalizeOptionalString(settings.model),
    };
  }

  /**
   * Overlay a thread's frozen model onto settings in-memory (never persisted).
   * Falls back to global settings when the thread belongs to another vendor.
   */
  function overlayThreadModel(settings, thread) {
    const provider = normalizeOptionalString(thread?.modelProvider);
    const model = normalizeOptionalString(thread?.modelId);
    if (!provider || !model || thread?.modelSource !== settings.source) {
      return settings;
    }
    if (settings.source === "pi") {
      return { ...settings, piProvider: provider, piModel: model };
    }
    if (provider === settings.provider) {
      return { ...settings, model };
    }
    return settings;
  }

  function rebaseDocAnchorsAfterEdit(scope, docKey, commentId, appliedEdit) {
    if (
      !appliedEdit ||
      typeof appliedEdit.prevBody !== "string" ||
      typeof appliedEdit.nextBody !== "string" ||
      appliedEdit.prevBody === appliedEdit.nextBody
    ) {
      return 0;
    }
    let updatedCount = 0;
    const threads = db.listThreads(scope, docKey);
    for (const t of threads) {
      if (t.status !== "open" || t.scopeType !== "selection" || !t.anchor) {
        continue;
      }
      const rebased = rebaseAnchorForMarkdownEdit(
        appliedEdit.prevBody,
        appliedEdit.nextBody,
        appliedEdit,
        t.anchor,
      );
      if (rebased.changed) {
        db.updateThread(scope, docKey, t.id, {
          anchor: rebased.anchor,
          anchorStatus: rebased.status,
          touchUpdatedAt: Boolean(commentId && t.id === commentId),
        });
        updatedCount += 1;
      }
    }

    const activeNotes = db.listNotes(scope, docKey, { status: "active" });
    for (const note of activeNotes) {
      if (!note.anchor) continue;
      const rebased = rebaseAnchorForMarkdownEdit(
        appliedEdit.prevBody,
        appliedEdit.nextBody,
        appliedEdit,
        note.anchor,
      );
      // Inline notes are line hints, not boundaries; drop them with their text
      if (
        rebased.changed &&
        rebased.status === "attached" &&
        rebased.anchor?.exact?.trim()
      ) {
        db.upsertNote(scope, docKey, {
          id: note.id,
          sectionHeading: note.sectionHeading,
          anchor: rebased.anchor,
          text: note.text,
          source: note.source,
          sourceCommentId: note.sourceCommentId,
        });
      }
    }
    return updatedCount;
  }

  function rebaseDocAnchors(scope, docKey, appliedEdit) {
    const updatedCount = rebaseDocAnchorsAfterEdit(
      scope,
      docKey,
      null,
      appliedEdit,
    );
    if (updatedCount > 0) {
      emit({ type: "comments_changed", docKey });
    }
    return { ok: true, updatedCount };
  }

  function emit(event) {
    try {
      options.onEvent?.(event);
    } catch {
      // Renderer listeners must never break agent loops
    }
  }

  function toThreadSummary(thread, proposals, currentMarkdown) {
    let anchorStatus = thread.anchorStatus;
    if (
      thread.scopeType === "selection" &&
      thread.anchor &&
      typeof currentMarkdown === "string"
    ) {
      anchorStatus = resolveAnchorInMarkdown(
        currentMarkdown,
        thread.anchor,
      ).status;
    }
    const list = proposals ?? db.listProposals(thread.id);
    const pendingProposalCount = list.filter(
      (p) => p.status === "pending",
    ).length;

    return {
      id: thread.id,
      docKey: thread.docKey,
      scopeType: thread.scopeType,
      status: thread.status,
      title: thread.title,
      anchor: thread.anchor,
      anchorStatus,
      editPermission:
        normalizeEditPermission(thread.editPermission) ??
        lastKnownDefaultPermission,
      thinkingLevel:
        normalizeThinkingLevelOrNull(thread.thinkingLevel) ??
        lastKnownDefaultThinkingLevel,
      modelSource: thread.modelSource ?? "",
      modelProvider: normalizeOptionalString(thread.modelProvider),
      modelId: normalizeOptionalString(thread.modelId),
      pendingProposalCount,
      isStreaming: activeRuns.has(thread.id),
      usageStats: thread.usageStats,
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
    };
  }

  async function getSettings() {
    const raw = await readAgentSettings(settingsPath);
    const localPi = readLocalPiConfig({ piAgentDir, env });
    syncLastKnownDefaults(raw);
    return toPublicAgentSettings(raw, { localPi, piAgentDir, env });
  }

  async function saveSettings(patch) {
    const saved = await writeAgentSettings(settingsPath, patch);
    const localPi = readLocalPiConfig({ piAgentDir, env });
    syncLastKnownDefaults(saved);
    const view = toPublicAgentSettings(saved, { localPi, piAgentDir, env });
    emit({ type: "settings_changed", settings: view });
    return view;
  }

  async function listRemoteModels(overridePatch) {
    const stored = await readAgentSettings(settingsPath);
    const typedKey =
      typeof overridePatch?.apiKey === "string" ? overridePatch.apiKey.trim() : "";
    const candidate = normalizeAgentSettings({
      ...stored,
      ...(overridePatch ?? {}),
      apiKey: typedKey || (overridePatch?.clearApiKey ? "" : stored.apiKey),
    });
    const result = await listUpstreamModels(candidate, {
      fetchFn: options.fetchFn,
    });
    if (result.ok && result.contextWindows) {
      await rememberModelContextWindows(
        modelContextCachePath(settingsPath),
        { provider: candidate.provider, baseUrl: candidate.baseUrl },
        result.contextWindows,
      ).catch(() => {});
    }
    return result;
  }

  /**
   * Compaction settings and effective context window for this turn. The window
   * comes from the `pi-ai` registry / Pi `models.json` when known, otherwise
   * from what the upstream `/models` endpoint reported, otherwise a fallback.
   */
  async function resolveTurnCompaction(runtime, turnSettings) {
    const settings =
      runtime.source === "pi" && runtime.localPi?.compaction
        ? runtime.localPi.compaction
        : { ...DEFAULT_COMPACTION_SETTINGS };
    let model = runtime.model;
    if (
      runtime.source === "app" &&
      !isRegistryModel(turnSettings.provider, turnSettings.model)
    ) {
      const upstream = await lookupModelContextWindow(
        modelContextCachePath(settingsPath),
        {
          provider: turnSettings.provider,
          baseUrl: turnSettings.baseUrl,
          model: turnSettings.model,
        },
      ).catch(() => null);
      if (upstream) model = { ...model, contextWindow: upstream };
    }
    return { settings, ...resolveCompactionBudget(model, settings) };
  }

  async function testSettings(overridePatch) {
    const stored = await readAgentSettings(settingsPath);
    const candidate = overridePatch
      ? {
          ...stored,
          ...overridePatch,
          apiKey:
            typeof overridePatch.apiKey === "string" &&
            overridePatch.apiKey.trim()
              ? overridePatch.apiKey.trim()
              : overridePatch.clearApiKey === true
                ? ""
                : stored.apiKey,
        }
      : stored;

    const runtime = resolveEffectiveAgentRuntime(candidate, {
      piAgentDir,
      env,
      modelResolver,
    });
    if (!runtime.model || (!runtime.configured && !options.completeFn)) {
      return {
        ok: false,
        error:
          runtime.error ||
          "请先填写完整的模型和 API Key（自定义接口还需填写 Base URL）。",
      };
    }

    try {
      const reply = await completeFn(
        runtime.model,
        {
          systemPrompt: "Reply with OK.",
          messages: [
            {
              role: "user",
              content: "Reply OK",
              timestamp: now(),
            },
          ],
        },
        {
          apiKey: runtime.apiKey,
          maxTokens: 16,
          temperature: 0,
        },
      );
      if (reply.stopReason === "error") {
        return {
          ok: false,
          error: reply.errorMessage || "模型请求失败",
        };
      }
      return {
        ok: true,
        model: runtime.model.id,
        provider: runtime.displayProvider,
      };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  function listComments(scope, docKey, currentMarkdown) {
    const threads = db.listThreads(scope, docKey);
    return threads.map((t) =>
      toThreadSummary(t, db.listProposals(t.id), currentMarkdown),
    );
  }

  function getComment(scope, docKey, commentId, currentMarkdown) {
    const thread = db.getThread(scope, docKey, commentId);
    if (!thread) return null;
    const rawMessages = db.loadDisplayMessages(commentId);
    const proposals = db.listProposals(commentId);
    return {
      ...toThreadSummary(thread, proposals, currentMarkdown),
      messages: buildDisplayMessages(rawMessages, proposals),
      proposals,
    };
  }

  async function maybeCompactSession({
    scope,
    docKey,
    commentId,
    thread,
    existingMessages,
    apiKey,
    model,
    compaction,
  }) {
    const contextTokens = estimateContextTokens(existingMessages);
    if (
      !shouldCompact(contextTokens, compaction.contextWindow, compaction.settings)
    ) {
      return { messages: existingMessages, thread };
    }

    const splitIdx = findTokenBudgetSplitIndex(
      existingMessages,
      compaction.keepRecentTokens,
    );
    if (splitIdx <= 0 || splitIdx >= existingMessages.length) {
      return { messages: existingMessages, thread };
    }

    const headToCompact = stripMemoryForCompaction(
      existingMessages.slice(0, splitIdx),
    );
    const llmHead = convertWritingMessagesToLlm(headToCompact);
    if (llmHead.length === 0) {
      return { messages: existingMessages, thread };
    }

    try {
      const summaryMsg = await completeFn(
        model,
        {
          systemPrompt:
            "Summarize this editorial discussion concisely, preserving unresolved questions, stylistic choices, and edit rationale. Output plain bullet points.",
          messages: [
            ...llmHead,
            {
              role: "user",
              content: "Summarize the conversation above concisely.",
              timestamp: now(),
            },
          ],
        },
        {
          apiKey,
          maxTokens: 600,
          temperature: 0.1,
        },
      );
      if (summaryMsg.stopReason === "error") {
        return { messages: existingMessages, thread };
      }
      const summaryText = extractAssistantText(summaryMsg).trim();
      if (!summaryText) {
        return { messages: existingMessages, thread };
      }
      const tail = existingMessages.slice(splitIdx);
      db.appendCompaction(commentId, summaryText, null, {
        keptTailCount: tail.length,
      });
      db.appendSessionEntries(commentId, tail);
      // Reset memory injection cursor so latest global memory is re-injected cleanly after compaction
      const resetThread = db.updateThread(scope, docKey, commentId, {
        injectedMemoryVersion: 0,
        knownMemoryVersion: 0,
      });
      return {
        messages: db.loadSessionMessages(commentId),
        thread: resetThread ?? thread,
      };
    } catch {
      return { messages: existingMessages, thread };
    }
  }

  async function executeTurn({
    scope,
    docKey,
    commentId,
    prompt,
    attachments,
    preparedAttachments,
    document,
  }) {
    const cleanPrompt = String(prompt ?? "").trim();
    const hasRawAttachments =
      Array.isArray(attachments) && attachments.length > 0;
    const hasPreparedAttachments =
      Boolean(preparedAttachments?.contentBlocks?.length);
    if (!cleanPrompt && !hasRawAttachments && !hasPreparedAttachments) {
      throw new Error("评论内容不能为空");
    }
    if (activeRuns.has(commentId)) {
      throw new Error("该评论正在生成回复，请等待完成或先停止当前生成。");
    }

    let thread = db.getThread(scope, docKey, commentId);
    if (!thread) {
      throw new Error("找不到对应的评论会话。");
    }

    const preparedUserAttachments =
      preparedAttachments ??
      (hasRawAttachments
        ? await prepareUserAttachments(attachments, {
            resizeImage,
            isSensitivePath,
          })
        : null);

    const settings = await readAgentSettings(settingsPath);
    syncLastKnownDefaults(settings);

    const threadThinking =
      normalizeThinkingLevelOrNull(thread.thinkingLevel) ??
      normalizeThinkingLevelOrNull(settings.thinkingLevel) ??
      lastKnownDefaultThinkingLevel;

    // Overlay per-thread settings in-memory for this turn without mutating global defaults
    const turnSettings = {
      ...overlayThreadModel(settings, thread),
      thinkingLevel: threadThinking,
    };

    const runtime = resolveEffectiveAgentRuntime(turnSettings, {
      piAgentDir,
      env,
      modelResolver,
    });
    if (!runtime.model || (!runtime.configured && !options.streamFn)) {
      throw new Error(
        runtime.error || "尚未配置写作助手模型或 API Key，请先打开设置完成配置。",
      );
    }

    const threadPermission =
      normalizeEditPermission(thread.editPermission) ??
      normalizeEditPermission(runtime.editPermission) ??
      "propose";

    const model = runtime.model;
    const modelSupportsImage = Boolean(model?.input?.includes("image"));
    const docSnapshot = {
      title: String(document?.title ?? ""),
      summary: typeof document?.summary === "string" ? document.summary : "",
      tags: Array.isArray(document?.tags) ? document.tags.map(String) : [],
      body: String(document?.body ?? ""),
      docRevision: Number(document?.docRevision ?? 0),
      bibliography:
        typeof document?.bibliography === "string" ? document.bibliography : "",
      postId: document?.postId ?? null,
      localFilePath: document?.localFilePath ?? null,
      siteUrl: typeof document?.siteUrl === "string" ? document.siteUrl : null,
    };

    let resolveDone = () => {};
    const donePromise = new Promise((resolve) => {
      resolveDone = resolve;
    });
    const liveDocumentRef = { current: docSnapshot };
    const runState = {
      agent: null,
      docKey,
      scopeType: thread.scopeType,
      liveDocumentRef,
      modelSupportsImage,
      sessionAutoApprove: false,
      editPermission: threadPermission,
      acceptingSteers: true,
      aborted: false,
      earlySteerMessages: [],
      queuedSteers: [],
      injectedSteerCount: 0,
      donePromise,
      resolveDone,
    };
    activeRuns.set(commentId, runState);

    try {
      let existingMessages = db.loadSessionMessages(commentId);
      if (existingMessages.length > 0 && (runtime.configured || options.completeFn)) {
        const compacted = await maybeCompactSession({
          scope,
          docKey: runState.docKey,
          commentId,
          thread,
          existingMessages,
          apiKey: runtime.apiKey,
          model,
          compaction: await resolveTurnCompaction(runtime, turnSettings),
        });
        existingMessages = compacted.messages;
        thread = compacted.thread;
      }

      if (runState.aborted) {
        runState.acceptingSteers = false;
        activeRuns.delete(commentId);
        const detail = getComment(scope, runState.docKey, commentId, docSnapshot.body);
        emit({
          type: "turn_end",
          docKey: runState.docKey,
          commentId,
          thread: detail,
          aborted: true,
        });
        emit({
          type: "comments_changed",
          docKey: runState.docKey,
        });
        return detail ?? thread;
      }

      // Turn-boundary snapshot: resolve memory + active virtual inline notes once
      const latestMemory = db.getMemory(scope, runState.docKey);
      const activeNotes = db.resolveActiveNotesForMarkdown(
        scope,
        runState.docKey,
        docSnapshot.body,
      );

      // Turn 1 selection anchor images: automatically attach referenced images when model supports vision
      /** @type {any[]} */
      const anchorImageBlocks = [];
      if (
        existingMessages.length === 0 &&
        thread.scopeType === "selection" &&
        thread.anchor &&
        modelSupportsImage
      ) {
        const resolvedAnchor = resolveAnchorInMarkdown(
          docSnapshot.body,
          thread.anchor,
        );
        const anchorSource =
          resolvedAnchor.status === "attached"
            ? resolvedAnchor.matchedText
            : String(thread.anchor.exact ?? "");
        const imgRefs = extractMarkdownImageRefs(anchorSource);
        if (imgRefs.length > 0) {
          const seenSrcs = new Set();
          for (const ref of imgRefs) {
            if (!ref.src || seenSrcs.has(ref.src)) continue;
            seenSrcs.add(ref.src);
            if (seenSrcs.size > 3) break;
            const loaded = await loadAgentImage(ref.src, {
              localFilePath: docSnapshot.localFilePath,
              siteUrl: docSnapshot.siteUrl,
              workspaceDir: getWorkspaceDir?.(),
              candidateDirs: getAssetCandidateDirs?.(docSnapshot.localFilePath),
              fetchImpl: fetchImage,
              resizeImage,
              isSensitivePath,
            }).catch(() => null);
            if (loaded?.ok) {
              anchorImageBlocks.push({
                type: "text",
                text: `[选区包含图片：${ref.alt || ref.src}]`,
              });
              anchorImageBlocks.push({
                type: "image",
                data: loaded.data,
                mimeType: loaded.mimeType,
              });
            }
          }
        }
      }

      const turnPrep = prepareTurnMessages({
        existingMessages,
        thread,
        latestMemory,
        docSnapshot,
        activeNotes,
        userText: cleanPrompt,
        userAttachments: preparedUserAttachments,
        anchorImageBlocks,
        modelSupportsImage,
        editPermission: runState.editPermission,
        now: now(),
      });

      // Self-write cache optimization: track whether only this session bumped memory
      let sessionKnownMemoryVersion = turnPrep.nextKnownMemoryVersion;
      let sessionInjectedMemoryVersion = turnPrep.nextInjectedMemoryVersion;

      const refreshLiveDocument = async () => {
        if (typeof options.getLiveDocument !== "function") return;
        try {
          const live = await options.getLiveDocument(runState.docKey);
          if (!live || typeof live !== "object") return;
          if (live.handled === false || live.activeDocMatched === false) return;
          const nextRev = Number(live.docRevision ?? -1);
          const prevRev = Number(liveDocumentRef.current.docRevision ?? 0);
          const nextBody =
            typeof live.body === "string" ? live.body : liveDocumentRef.current.body;
          if (
            nextRev > prevRev ||
            (nextRev >= prevRev && nextBody !== liveDocumentRef.current.body)
          ) {
            liveDocumentRef.current = {
              ...liveDocumentRef.current,
              ...(typeof live.title === "string" ? { title: live.title } : {}),
              ...(typeof live.summary === "string" ? { summary: live.summary } : {}),
              ...(Array.isArray(live.tags) ? { tags: live.tags.map(String) } : {}),
              body: nextBody,
              docRevision: nextRev >= 0 ? nextRev : prevRev,
              ...(typeof live.bibliography === "string"
                ? { bibliography: live.bibliography }
                : {}),
              ...(typeof live.siteUrl === "string" ? { siteUrl: live.siteUrl } : {}),
            };
          } else if (
            typeof live.bibliography === "string" &&
            live.bibliography !== liveDocumentRef.current.bibliography
          ) {
            liveDocumentRef.current = {
              ...liveDocumentRef.current,
              bibliography: live.bibliography,
            };
          }
        } catch {
          // Keep last known snapshot when live pull fails
        }
      };

      const applyLiveDocumentEdit =
        typeof options.applyLiveDocumentEdit === "function"
          ? async (payload) => {
              const res = await options.applyLiveDocumentEdit({
                docKey: runState.docKey,
                commentId,
                ...payload,
              });
              if (!res || res.handled === false || res.activeDocMatched === false) {
                return {
                  ok: false,
                  reason: "inactive_doc",
                  message:
                    "当前编辑器已切换到其他文章或关闭了该文档，无法直接修改原正文。",
                };
              }
              if (!res.ok && typeof res.latestBody === "string") {
                const nextRev = Number(res.latestDocRevision ?? -1);
                const prevRev = Number(liveDocumentRef.current.docRevision ?? 0);
                liveDocumentRef.current = {
                  ...liveDocumentRef.current,
                  body: res.latestBody,
                  docRevision: nextRev > prevRev ? nextRev : prevRev + 1,
                  ...(typeof res.latestBibliography === "string"
                    ? { bibliography: res.latestBibliography }
                    : {}),
                };
              }
              return res;
            }
          : undefined;

      const applyLiveBibliography =
        typeof options.applyLiveBibliography === "function"
          ? async (payload) => {
              const res = await options.applyLiveBibliography({
                docKey: runState.docKey,
                commentId,
                ...payload,
              });
              if (res && res.handled !== false && res.activeDocMatched !== false) {
                return res;
              }
              const doc = liveDocumentRef.current;
              const extracted = extractCitationFrontmatter(doc.body);
              const poolBib = options.readBibPool
                ? await options.readBibPool(doc)
                : "";
              const currentPool = mergeBibtexPools(
                doc.bibliography,
                extracted.bibliography,
                poolBib,
              );
              if (payload.action === "upsert") {
                const up = upsertBibtexEntries(currentPool, payload.bibtex ?? "");
                if (options.writeBibPool) {
                  await options.writeBibPool(doc, up.bibtex);
                }
                return {
                  ok: true,
                  addedKeys: up.addedKeys,
                  updatedKeys: up.updatedKeys,
                  removedKeys: [],
                  notFoundKeys: [],
                  nextPool: up.bibtex,
                  appliedInRenderer: false,
                };
              }
              const rm = removeBibtexEntries(currentPool, payload.keys ?? []);
              if (options.writeBibPool) {
                await options.writeBibPool(doc, rm.bibtex);
              }
              return {
                ok: true,
                addedKeys: [],
                updatedKeys: [],
                removedKeys: rm.removedKeys,
                notFoundKeys: rm.notFoundKeys,
                nextPool: rm.bibtex,
                appliedInRenderer: false,
              };
            }
          : undefined;

      const writingTools = createWritingTools({
        db,
        scope,
        docKey: runState.docKey,
        getDocKey: () => runState.docKey,
        commentId,
        getDocument: () => liveDocumentRef.current,
        getWorkspaceDir,
        getAssetCandidateDirs: () =>
          getAssetCandidateDirs?.(liveDocumentRef.current?.localFilePath ?? null) ?? [],
        refreshLiveDocument,
        applyLiveDocumentEdit,
        applyLiveBibliography,
        readBibPool: options.readBibPool,
        writeBibPool: options.writeBibPool,
        fetchReference: options.fetchReference,
        fetchImage,
        resizeImage,
        isSensitivePath,
        supportsImageInput: () => Boolean(model?.input?.includes("image")),
        onProposalCreated: (proposal) => {
          emit({
            type: "proposal_created",
            docKey: runState.docKey,
            commentId,
            proposal,
          });
        },
        onDocumentEdited: (editPayload) => {
          const prevRev = Number(liveDocumentRef.current.docRevision ?? 0);
          liveDocumentRef.current = {
            ...liveDocumentRef.current,
            body: editPayload.nextBody,
            docRevision:
              typeof editPayload.docRevision === "number" &&
              editPayload.docRevision > prevRev
                ? editPayload.docRevision
                : prevRev + 1,
          };
          rebaseDocAnchorsAfterEdit(scope, runState.docKey, commentId, editPayload);
          emit({
            type: "document_edited",
            docKey: runState.docKey,
            commentId,
            toolCallId: editPayload.toolCallId,
            prevBody: editPayload.prevBody,
            nextBody: editPayload.nextBody,
            startOffset: editPayload.startOffset,
            endOffset: editPayload.endOffset,
            rationale: editPayload.rationale,
            appliedInRenderer: Boolean(editPayload.appliedInRenderer),
          });
          emit({
            type: "comments_changed",
            docKey: runState.docKey,
          });
        },
        onBibliographyUpdated: (bibPayload) => {
          if (typeof bibPayload.nextPool === "string") {
            liveDocumentRef.current = {
              ...liveDocumentRef.current,
              bibliography: bibPayload.nextPool,
            };
          }
          emit({
            type: "bibliography_updated",
            docKey: runState.docKey,
            commentId,
            toolCallId: bibPayload.toolCallId,
            action: bibPayload.action,
            addedKeys: bibPayload.addedKeys,
            updatedKeys: bibPayload.updatedKeys,
            removedKeys: bibPayload.removedKeys,
            nextPool: bibPayload.nextPool,
            appliedInRenderer: bibPayload.appliedInRenderer,
            rationale: bibPayload.rationale,
          });
        },
        onSelfMemoryWrite: (prevVersion, newVersion) => {
          if (prevVersion === sessionKnownMemoryVersion) {
            sessionKnownMemoryVersion = newVersion;
          }
        },
      });
      const harnessTools = createLocalHarnessTools({
        getWorkspaceDir,
        getActiveArticlePath: () => liveDocumentRef.current?.localFilePath ?? null,
        settingsPath,
        piAgentDir,
        homeDir,
        env,
        probeLoginShell,
        resizeImage,
        isSensitivePath,
        supportsImageInput: () => Boolean(model?.input?.includes("image")),
      });
      const tools = [...writingTools, ...harnessTools];
      const discoveredSkills = discoverLocalSkills({
        piAgentDir,
        workspaceDir: getWorkspaceDir?.() || "",
        homeDir,
      });
      const systemPrompt = buildWritingSystemPrompt(discoveredSkills);

      const wrappedStreamFn = (reqModel, reqContext, reqOptions) =>
        baseStreamFn(reqModel, reqContext, {
          ...reqOptions,
          cacheRetention: runtime.cacheRetention,
        });

      const agent = new Agent({
        initialState: {
          systemPrompt,
          model,
          thinkingLevel: runtime.thinkingLevel,
          tools,
          messages: existingMessages,
        },
        steeringMode: "all",
        transformContext: transformWritingContext,
        convertToLlm: convertWritingMessagesToLlm,
        streamFn: wrappedStreamFn,
        getApiKey: () => runtime.apiKey,
        sessionId: `${docKey}:${commentId}`,
        beforeToolCall: async ({ toolCall, args }, signal) => {
          if (
            toolCall.name !== "edit_article" &&
            toolCall.name !== "bash" &&
            toolCall.name !== "manage_citations"
          ) {
            return undefined;
          }
          const latestThread = db.getThread(scope, runState.docKey, commentId);
          const effectivePerm =
            normalizeEditPermission(latestThread?.editPermission) ??
            runState.editPermission ??
            "propose";
          if (effectivePerm === "auto" || runState.sessionAutoApprove) {
            return undefined;
          }
          if (effectivePerm === "propose") {
            const reason =
              toolCall.name === "bash"
                ? "当前授权策略为「建议」，不允许执行本地 CLI 命令（bash）。请向作者说明需要运行的命令，或请作者将授权切换为「询问」或「自动」。"
                : toolCall.name === "manage_citations"
                  ? "当前授权策略为「建议」，不允许直接修改文献库（manage_citations）。请在调用 propose_edit 时通过 bibtex 参数附带新增文献，或请作者将授权切换为「询问」或「自动」。"
                  : "当前授权策略为「建议」，不允许直接编辑正文。请改用 propose_edit 提交修改建议卡片供作者审阅。";
            return { block: true, reason };
          }
          if (signal?.aborted) {
            return { block: true, reason: "已停止生成" };
          }

          const requestId = `appr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          const typedArgs =
            args && typeof args === "object"
              ? /** @type {Record<string, unknown>} */ (args)
              : {};
          const isBash = toolCall.name === "bash";
          const isBib = toolCall.name === "manage_citations";
          const kind = isBash ? "bash" : isBib ? "bibliography" : "edit";
          const bibAction = isBib
            ? typedArgs.action === "remove"
              ? "remove"
              : "upsert"
            : undefined;
          const bibKeys =
            isBib && Array.isArray(typedArgs.keys)
              ? typedArgs.keys.map((k) => String(k))
              : undefined;
          emit({
            type: "edit_approval_request",
            docKey: runState.docKey,
            commentId,
            requestId,
            toolCallId: toolCall.id,
            kind,
            toolName: toolCall.name,
            command: isBash ? String(typedArgs.command ?? "") : undefined,
            cwd: isBash && typedArgs.cwd ? String(typedArgs.cwd) : undefined,
            bibAction,
            bibtex:
              isBib && typeof typedArgs.bibtex === "string"
                ? typedArgs.bibtex
                : undefined,
            bibKeys,
            targetText: isBash || isBib ? "" : String(typedArgs.targetText ?? ""),
            replacement: isBash || isBib ? "" : String(typedArgs.replacement ?? ""),
            rationale: isBash ? "" : String(typedArgs.rationale ?? ""),
          });

          const decision = await new Promise((resolve) => {
            const onAbort = () => {
              if (pendingApprovals.delete(requestId)) {
                resolve({ approved: false, reason: "已停止生成" });
              }
            };
            const finish = (res) => {
              signal?.removeEventListener("abort", onAbort);
              pendingApprovals.delete(requestId);
              resolve(res);
            };
            pendingApprovals.set(requestId, {
              commentId,
              docKey: runState.docKey,
              resolve: finish,
            });
            signal?.addEventListener("abort", onAbort, { once: true });
          });

          if (decision.alwaysAllow) {
            runState.sessionAutoApprove = true;
          }
          emit({
            type: "edit_approval_resolved",
            docKey: runState.docKey,
            commentId,
            requestId,
            approved: Boolean(decision.approved),
          });
          if (decision.approved) {
            return undefined;
          }
          return {
            block: true,
            reason:
              decision.reason ||
              (isBash
                ? "作者拒绝执行此次本地命令请求。"
                : isBib
                  ? "作者拒绝了此次直接修改文献库请求，可改用 propose_edit（附带 bibtex）提交建议。"
                  : "作者拒绝了此次直接编辑请求，请改用 propose_edit 提交建议或仅给出文字说明。"),
          };
        },
      });

      runState.agent = agent;
      if (runState.earlySteerMessages.length > 0) {
        for (const earlyMsg of runState.earlySteerMessages) {
          agent.steer(earlyMsg);
        }
        runState.earlySteerMessages.length = 0;
      }
      emit({
        type: "turn_start",
        docKey: runState.docKey,
        commentId,
        userText: cleanPrompt,
      });

      let turnError = null;
      const toolStartTimes = new Map();
      const unsubscribe = agent.subscribe((ev) => {
        if (
          ev.type === "message_start" &&
          ev.message?.role === "user" &&
          typeof ev.message.steerId === "string"
        ) {
          const sid = ev.message.steerId;
          runState.queuedSteers = runState.queuedSteers.filter(
            (q) => q.steerId !== sid,
          );
          runState.injectedSteerCount += 1;
          const steerDisplay = extractUserDisplayData(ev.message);
          emit({
            type: "steer_injected",
            docKey: runState.docKey,
            commentId,
            steerId: sid,
            text: steerDisplay.text,
            ...(steerDisplay.attachments.length > 0
              ? { attachments: steerDisplay.attachments }
              : {}),
            timestamp: Number(ev.message.timestamp ?? now()),
          });
        } else if (ev.type === "message_update") {
          const sub = ev.assistantMessageEvent;
          if (sub.type === "thinking_delta") {
            emit({
              type: "thinking_delta",
              docKey: runState.docKey,
              commentId,
              delta: sub.delta,
            });
          } else if (sub.type === "text_delta") {
            emit({
              type: "text_delta",
              docKey: runState.docKey,
              commentId,
              delta: sub.delta,
            });
          }
        } else if (ev.type === "tool_execution_start") {
          if (!SILENT_INTERNAL_TOOLS.has(ev.toolName)) {
            toolStartTimes.set(ev.toolCallId, Date.now());
            emit({
              type: "tool_start",
              docKey: runState.docKey,
              commentId,
              toolCallId: ev.toolCallId,
              toolName: ev.toolName,
              label: TOOL_LABELS[ev.toolName] ?? ev.toolName,
              argSummary: summarizeToolArgs(ev.toolName, ev.args),
            });
          }
        } else if (ev.type === "tool_execution_end") {
          if (!SILENT_INTERNAL_TOOLS.has(ev.toolName)) {
            const startedAt = toolStartTimes.get(ev.toolCallId);
            toolStartTimes.delete(ev.toolCallId);
            const durationMs =
              typeof startedAt === "number"
                ? Math.max(0, Date.now() - startedAt)
                : undefined;
            const summaryInfo = summarizeToolResult(
              ev.toolName,
              ev.result,
              ev.isError,
            );
            emit({
              type: "tool_end",
              docKey: runState.docKey,
              commentId,
              toolCallId: ev.toolCallId,
              toolName: ev.toolName,
              isError: ev.isError,
              ...(durationMs !== undefined ? { durationMs } : {}),
              resultSummary: summaryInfo.summary,
              resultPreview: summaryInfo.preview,
            });
          }
        } else if (
          ev.type === "turn_end" &&
          ev.message.role === "assistant" &&
          (ev.message.stopReason === "error" ||
            ev.message.stopReason === "aborted")
        ) {
          turnError =
            ev.message.errorMessage ||
            (ev.message.stopReason === "aborted" ? "已停止生成" : "请求失败");
        }
      });

      try {
        await agent.prompt(turnPrep.appendedMessages);
        await agent.waitForIdle();
        while (!runState.aborted && agent.hasQueuedMessages()) {
          const lastMsg = agent.state.messages[agent.state.messages.length - 1];
          if (
            !lastMsg ||
            (lastMsg.role === "assistant" &&
              (lastMsg.stopReason === "error" || lastMsg.stopReason === "aborted"))
          ) {
            agent.clearAllQueues();
            break;
          }
          await agent.continue();
          await agent.waitForIdle();
        }
        runState.acceptingSteers = false;
      } catch (error) {
        runState.acceptingSteers = false;
        turnError = error instanceof Error ? error.message : String(error);
      } finally {
        runState.acceptingSteers = false;
        unsubscribe();
      }

      const addedMessages = agent.state.messages.slice(existingMessages.length);
      const assistantReplies = addedMessages.filter((m) => m.role === "assistant");
      const lastAssistant = assistantReplies[assistantReplies.length - 1];
      const hasUsableContent = addedMessages.some(
        (m) =>
          m.role === "toolResult" ||
          (m.role === "assistant" && extractAssistantText(m).trim().length > 0),
      );

      if (
        !hasUsableContent &&
        (runState.aborted || lastAssistant?.stopReason === "aborted")
      ) {
        runState.acceptingSteers = false;
        activeRuns.delete(commentId);
        const detail = getComment(scope, runState.docKey, commentId, docSnapshot.body);
        emit({
          type: "turn_end",
          docKey: runState.docKey,
          commentId,
          thread: detail,
          aborted: true,
        });
        emit({
          type: "comments_changed",
          docKey: runState.docKey,
        });
        return detail ?? thread;
      }

      if (!hasUsableContent) {
        const msg =
          turnError ||
          lastAssistant?.errorMessage ||
          "模型未返回有效回复内容（可能因上下文异常或服务端空响应），请重试。";
        runState.acceptingSteers = false;
        activeRuns.delete(commentId);
        emit({
          type: "turn_error",
          docKey: runState.docKey,
          commentId,
          error: msg,
        });
        throw new Error(msg);
      }

      // Persist added messages to SQLite
      db.appendSessionEntries(commentId, addedMessages);

      const prevUsage = thread.usageStats ?? {
        turns: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      };
      let turnInput = 0;
      let turnOutput = 0;
      let turnCacheRead = 0;
      let turnCacheWrite = 0;
      for (const msg of assistantReplies) {
        turnInput += Number(msg.usage?.input ?? 0);
        turnOutput += Number(msg.usage?.output ?? 0);
        turnCacheRead += Number(msg.usage?.cacheRead ?? 0);
        turnCacheWrite += Number(msg.usage?.cacheWrite ?? 0);
      }

      const finalDocBody = liveDocumentRef.current.body;
      const finalDocRevision = liveDocumentRef.current.docRevision;
      const refreshedThread = db.getThread(scope, runState.docKey, commentId);
      const finalAnchorStatus =
        finalDocBody !== docSnapshot.body && refreshedThread
          ? refreshedThread.anchorStatus
          : turnPrep.nextAnchorStatus;

      const updatedThread = db.updateThread(scope, runState.docKey, commentId, {
        injectedMemoryVersion: sessionInjectedMemoryVersion,
        knownMemoryVersion: sessionKnownMemoryVersion,
        lastSeenDocRevision: finalDocRevision,
        lastSeenBody: finalDocBody,
        anchorStatus: finalAnchorStatus,
        lastLlmCallAt: now(),
        usageStats: {
          turns: prevUsage.turns + 1 + runState.injectedSteerCount,
          inputTokens: prevUsage.inputTokens + turnInput,
          outputTokens: prevUsage.outputTokens + turnOutput,
          cacheReadTokens: prevUsage.cacheReadTokens + turnCacheRead,
          cacheWriteTokens: prevUsage.cacheWriteTokens + turnCacheWrite,
        },
      });

      runState.acceptingSteers = false;
      activeRuns.delete(commentId);
      const detail = getComment(scope, runState.docKey, commentId, finalDocBody);
      emit({
        type: "turn_end",
        docKey: runState.docKey,
        commentId,
        thread: detail,
        aborted: lastAssistant?.stopReason === "aborted",
      });
      emit({
        type: "comments_changed",
        docKey: runState.docKey,
      });
      return detail ?? updatedThread;
    } finally {
      runState.acceptingSteers = false;
      activeRuns.delete(commentId);
      resolveDone();
    }
  }

  async function createComment(scope, docKey, input) {
    const scopeType = input?.scopeType === "document" ? "document" : "selection";
    const anchor = scopeType === "selection" ? (input?.anchor ?? null) : null;
    const prompt = String(input?.prompt ?? "").trim();
    const rawAttachments = Array.isArray(input?.attachments)
      ? input.attachments
      : [];
    if (!prompt && rawAttachments.length === 0) {
      throw new Error("请输入评论内容或添加附件");
    }
    const prepared =
      rawAttachments.length > 0
        ? await prepareUserAttachments(rawAttachments, {
            resizeImage,
            isSensitivePath,
          })
        : null;

    const settings = await readAgentSettings(settingsPath);
    syncLastKnownDefaults(settings);
    const threadPerm =
      normalizeEditPermission(input?.editPermission) ??
      normalizeEditPermission(settings.editPermission) ??
      "propose";
    const threadThinking =
      normalizeThinkingLevelOrNull(input?.thinkingLevel) ??
      normalizeThinkingLevelOrNull(settings.thinkingLevel) ??
      lastKnownDefaultThinkingLevel;

    const reqModelProvider = normalizeOptionalString(input?.modelProvider);
    const reqModelId = normalizeOptionalString(input?.modelId);
    const threadModel =
      reqModelProvider && reqModelId
        ? {
            source: settings.source,
            provider: reqModelProvider,
            model: reqModelId,
          }
        : resolveDefaultThreadModel(settings);

    const thread = db.createThread(scope, docKey, {
      scopeType,
      anchor,
      editPermission: threadPerm,
      thinkingLevel: threadThinking,
      modelSource: threadModel.source,
      modelProvider: threadModel.provider || null,
      modelId: threadModel.model || null,
      title: summarizeTitleFromPrompt(
        prompt,
        anchor,
        prepared?.displayMeta ?? [],
      ),
      lastSeenDocRevision: Number(input?.document?.docRevision ?? 0),
      lastSeenBody: String(input?.document?.body ?? ""),
    });
    emit({
      type: "comment_created",
      docKey,
      commentId: thread.id,
      clientRequestId: input?.clientRequestId ?? null,
      thread: {
        ...toThreadSummary(thread, [], input?.document?.body),
        isStreaming: true,
        messages: [
          {
            id: `pending_u_${thread.id}`,
            role: "user",
            text: prompt,
            ...(prepared?.previewAttachments?.length
              ? { attachments: prepared.previewAttachments }
              : {}),
            timestamp: now(),
          },
        ],
        proposals: [],
      },
    });
    emit({
      type: "comments_changed",
      docKey,
    });
    try {
      return await executeTurn({
        scope,
        docKey,
        commentId: thread.id,
        prompt,
        attachments: rawAttachments,
        preparedAttachments: prepared,
        document: input?.document ?? {},
      });
    } catch (error) {
      // Remove empty brand-new thread if initial call errored before producing anything
      const msgs = db.loadSessionMessages(thread.id);
      if (msgs.length === 0) {
        db.deleteThread(scope, docKey, thread.id);
        emit({ type: "comments_changed", docKey });
      }
      throw error;
    }
  }

  async function replyComment(scope, docKey, input) {
    return executeTurn({
      scope,
      docKey,
      commentId: String(input?.commentId ?? ""),
      prompt: input?.prompt,
      attachments: input?.attachments,
      document: input?.document ?? {},
    });
  }

  async function steerComment(_scope, _docKey, input) {
    const commentId = String(input?.commentId ?? "");
    const cleanPrompt = String(input?.prompt ?? "").trim();
    const rawAttachments = Array.isArray(input?.attachments)
      ? input.attachments
      : [];
    if (!cleanPrompt && rawAttachments.length === 0) {
      throw new Error("评论内容或附件不能为空");
    }

    const run = activeRuns.get(commentId);
    if (!run) {
      return { ok: false, status: "not_running" };
    }
    if (!run.acceptingSteers) {
      await run.donePromise;
      return { ok: false, status: "not_running" };
    }

    const prepared =
      rawAttachments.length > 0
        ? await prepareUserAttachments(rawAttachments, {
            resizeImage,
            isSensitivePath,
          })
        : null;
    if (!run.acceptingSteers || run.aborted) {
      return { ok: false, status: "not_running" };
    }

    const ts = now();
    const steerId = `steer_${ts}_${Math.random().toString(36).slice(2, 8)}`;
    /** @type {any[]} */
    const messagesToEnqueue = [];

    const incomingDoc = input?.document;
    if (incomingDoc && typeof incomingDoc.body === "string") {
      const nextRev = Number(incomingDoc.docRevision ?? -1);
      const prevRev = Number(run.liveDocumentRef.current.docRevision ?? 0);
      const prevBody = String(run.liveDocumentRef.current.body ?? "");
      if (nextRev > prevRev && incomingDoc.body !== prevBody) {
        const diff = buildCompactDocDiff(prevBody, incomingDoc.body, {
          maxChars: 2000,
        });
        run.liveDocumentRef.current = {
          ...run.liveDocumentRef.current,
          title:
            typeof incomingDoc.title === "string"
              ? incomingDoc.title
              : run.liveDocumentRef.current.title,
          summary:
            typeof incomingDoc.summary === "string"
              ? incomingDoc.summary
              : run.liveDocumentRef.current.summary,
          tags: Array.isArray(incomingDoc.tags)
            ? incomingDoc.tags.map(String)
            : run.liveDocumentRef.current.tags,
          body: incomingDoc.body,
          docRevision: nextRev,
          bibliography:
            typeof incomingDoc.bibliography === "string"
              ? incomingDoc.bibliography
              : run.liveDocumentRef.current.bibliography,
          ...(typeof incomingDoc.siteUrl === "string"
            ? { siteUrl: incomingDoc.siteUrl }
            : {}),
        };
        if (diff) {
          messagesToEnqueue.push({
            role: "custom",
            customType: "turn-context",
            docRevision: nextRev,
            scope: run.scopeType,
            editPermission: run.editPermission,
            renderedText: `<article_update doc_revision="${nextRev}">\n作者在插话前修改了文章正文：\n${diff}\n</article_update>`,
            timestamp: ts,
          });
        }
      }
    }

    if (prepared && prepared.contentBlocks.length > 0) {
      const contentBlocks = [
        ...(cleanPrompt ? [{ type: "text", text: cleanPrompt }] : []),
        ...prepared.contentBlocks,
      ];
      if (
        !run.modelSupportsImage &&
        contentBlocks.some((b) => b && b.type === "image")
      ) {
        contentBlocks.push({
          type: "text",
          text: "（提示：当前所选模型不支持视觉输入，上述图片像素无法直接传入模型。）",
        });
      }
      messagesToEnqueue.push({
        role: "user",
        content: contentBlocks,
        displayText: cleanPrompt,
        ...(prepared.displayMeta.length > 0
          ? { attachments: prepared.displayMeta }
          : {}),
        timestamp: ts,
        steerId,
      });
    } else {
      messagesToEnqueue.push({
        role: "user",
        content: cleanPrompt,
        timestamp: ts,
        steerId,
      });
    }

    run.queuedSteers.push({
      steerId,
      text: cleanPrompt,
      ...(prepared?.previewAttachments?.length
        ? { attachments: prepared.previewAttachments }
        : {}),
      timestamp: ts,
    });
    if (run.agent) {
      for (const m of messagesToEnqueue) {
        run.agent.steer(m);
      }
    } else {
      run.earlySteerMessages.push(...messagesToEnqueue);
    }

    emit({
      type: "steer_queued",
      docKey: run.docKey,
      commentId,
      steerId,
      text: cleanPrompt,
      ...(prepared?.previewAttachments?.length
        ? { attachments: prepared.previewAttachments }
        : {}),
      timestamp: ts,
    });
    return { ok: true, status: "queued", steerId };
  }

  function respondEditApproval(requestId, decision) {
    const id = String(requestId ?? "");
    const pending = pendingApprovals.get(id);
    if (!pending) return { ok: false };
    pending.resolve({
      approved: Boolean(decision?.approved),
      alwaysAllow: Boolean(decision?.alwaysAllow),
      reason:
        typeof decision?.reason === "string" ? decision.reason : undefined,
    });
    return { ok: true };
  }

  function abortTurn(commentId) {
    const cid = String(commentId);
    for (const [reqId, pending] of pendingApprovals.entries()) {
      if (pending.commentId === cid) {
        pending.resolve({ approved: false, reason: "已停止生成" });
        pendingApprovals.delete(reqId);
      }
    }
    const run = activeRuns.get(cid);
    if (!run) return { ok: false };
    run.aborted = true;
    run.acceptingSteers = false;
    run.earlySteerMessages.length = 0;
    run.queuedSteers.length = 0;
    run.agent?.clearAllQueues();
    if (!run.agent) return { ok: true };
    run.agent.abort();
    return { ok: true };
  }

  async function consolidateResolvedThread(scope, docKey, commentId, document) {
    const thread = db.getThread(scope, docKey, commentId);
    if (!thread || thread.status !== "resolved") return;
    if ((thread.usageStats?.turns ?? 0) === 0) return;

    const settings = await readAgentSettings(settingsPath);
    const runtime = resolveEffectiveAgentRuntime(
      overlayThreadModel(settings, thread),
      {
        piAgentDir,
        env,
        modelResolver,
      },
    );
    if (!runtime.model || (!runtime.configured && !options.completeFn)) return;

    const rawMessages = db.loadSessionMessages(commentId);
    const display = buildDisplayMessages(rawMessages, []);
    if (display.length < 2) return;

    const memory = db.getMemory(scope, docKey);
    const outline = extractMarkdownOutline(String(document?.body ?? ""));
    const transcriptText = display
      .slice(-8)
      .map((m) => `${m.role === "user" ? "作者" : "助手"}: ${m.text}`)
      .join("\n\n");

    const response = await completeFn(
      runtime.model,
      {
        systemPrompt:
          'You extract ONLY high-signal, durable editorial decisions from a resolved comment thread. Return strict JSON: {"globalOps": [], "inlineNotes": []}. Use globalOps (same schema as update_memory: set_thesis | upsert_item with slot toneAndStyleRules/structureDecisions/terminologyAndFacts) ONLY for article-wide rules not already in current memory. Use inlineNotes ([{sectionHeading, text}]) ONLY for concise section-specific decisions worth remembering later. If nothing new needs saving, return empty arrays.',
        messages: [
          {
            role: "user",
            content: [
              renderArticleMemory(memory) || "<article_memory empty=\"true\" />",
              `Outline:\n${outline.map((h) => `${"#".repeat(h.level)} ${h.text}`).join("\n")}`,
              `Thread (${thread.scopeType}):\n${transcriptText}`,
            ].join("\n\n"),
            timestamp: now(),
          },
        ],
      },
      {
        apiKey: runtime.apiKey,
        maxTokens: 500,
        temperature: 0,
      },
    );

    if (response.stopReason === "error") return;
    const rawText = extractAssistantText(response).trim();
    const jsonMatch = /\{[\s\S]*\}/.exec(rawText);
    if (!jsonMatch?.[0]) return;
    const parsed = JSON.parse(jsonMatch[0]);

    if (Array.isArray(parsed.globalOps) && parsed.globalOps.length > 0) {
      db.applyMemoryPatch(scope, docKey, {
        ops: parsed.globalOps,
        source: "consolidator",
        sourceCommentId: commentId,
        reason: "post-resolve consolidation",
        basedOnDocRevision: Number(document?.docRevision ?? 0),
      });
    }
    if (Array.isArray(parsed.inlineNotes)) {
      for (const note of parsed.inlineNotes) {
        if (note && typeof note.text === "string" && note.text.trim()) {
          db.upsertNote(scope, docKey, {
            sectionHeading:
              typeof note.sectionHeading === "string"
                ? note.sectionHeading
                : null,
            text: note.text.trim(),
            source: "consolidator",
            sourceCommentId: commentId,
          });
        }
      }
    }
  }

  function resolveComment(scope, docKey, commentId, input) {
    const nextStatus = input?.resolved === false ? "open" : "resolved";
    const updated = db.updateThread(scope, docKey, commentId, {
      status: nextStatus,
    });
    if (!updated) return null;

    if (nextStatus === "resolved" && input?.document) {
      const task = consolidateResolvedThread(
        scope,
        docKey,
        commentId,
        input.document,
      )
        .catch(() => {})
        .finally(() => {
          pendingConsolidations.delete(task);
        });
      pendingConsolidations.add(task);
    }

    emit({ type: "comments_changed", docKey });
    return toThreadSummary(
      updated,
      db.listProposals(commentId),
      input?.document?.body,
    );
  }

  async function updateCommentPermission(
    scope,
    docKey,
    commentId,
    permissionOrPatch,
  ) {
    const rawPatch =
      typeof permissionOrPatch === "string"
        ? { editPermission: permissionOrPatch }
        : permissionOrPatch && typeof permissionOrPatch === "object"
          ? permissionOrPatch
          : {};

    /** @type {Record<string, any>} */
    const dbPatch = {};
    /** @type {Record<string, any>} */
    const settingsPatch = {};

    if (rawPatch.editPermission !== undefined) {
      const perm = normalizeEditPermission(rawPatch.editPermission);
      if (!perm) {
        throw new Error("无效的编辑授权级别");
      }
      dbPatch.editPermission = perm;
      settingsPatch.editPermission = perm;
    }

    if (rawPatch.thinkingLevel !== undefined) {
      const thinking = normalizeThinkingLevelOrNull(rawPatch.thinkingLevel);
      if (!thinking) {
        throw new Error("无效的深度思考等级");
      }
      dbPatch.thinkingLevel = thinking;
      settingsPatch.thinkingLevel = thinking;
    }

    if (
      rawPatch.modelProvider !== undefined ||
      rawPatch.modelId !== undefined
    ) {
      const provider = normalizeOptionalString(rawPatch.modelProvider);
      const model = normalizeOptionalString(rawPatch.modelId);
      if (!provider || !model) {
        throw new Error("无效的模型配置");
      }
      const current = await readAgentSettings(settingsPath);
      dbPatch.modelSource = current.source;
      dbPatch.modelProvider = provider;
      dbPatch.modelId = model;
      if (current.source === "pi") {
        settingsPatch.piProvider = provider;
        settingsPatch.piModel = model;
      } else if (provider === current.provider) {
        settingsPatch.model = model;
      }
    }

    if (Object.keys(dbPatch).length === 0) {
      throw new Error("缺少有效的会话设置项");
    }

    const cid = String(commentId ?? "");
    const updated = db.updateThread(scope, docKey, cid, {
      ...dbPatch,
      touchUpdatedAt: false,
    });
    if (!updated) return null;

    const saved = await writeAgentSettings(settingsPath, settingsPatch);
    syncLastKnownDefaults(saved);
    const localPi = readLocalPiConfig({ piAgentDir, env });
    const publicView = toPublicAgentSettings(saved, { localPi, piAgentDir, env });

    if (dbPatch.editPermission) {
      const run = activeRuns.get(cid);
      if (run) {
        run.editPermission = dbPatch.editPermission;
        if (dbPatch.editPermission !== "auto") {
          run.sessionAutoApprove = false;
        }
      }
    }

    emit({ type: "settings_changed", settings: publicView });
    emit({ type: "comments_changed", docKey });
    return toThreadSummary(updated, db.listProposals(cid));
  }

  function deleteComment(scope, docKey, commentId) {
    abortTurn(commentId);
    const deleted = db.deleteThread(scope, docKey, commentId);
    if (deleted) {
      emit({ type: "comments_changed", docKey });
    }
    return { ok: deleted };
  }

  function updateProposalStatus(
    scope,
    docKey,
    commentId,
    proposalId,
    status,
    appliedEdit,
  ) {
    const thread = db.getThread(scope, docKey, commentId);
    if (!thread) return null;
    const updated = db.updateProposalStatus(commentId, proposalId, status);

    if (status === "accepted" && appliedEdit) {
      rebaseDocAnchorsAfterEdit(scope, docKey, commentId, appliedEdit);
    }

    emit({ type: "comments_changed", docKey });
    return updated;
  }

  function updateCommentAnchors(scope, docKey, updates) {
    let updatedCount = 0;
    for (const item of Array.isArray(updates) ? updates : []) {
      const cid = String(item?.commentId ?? "");
      if (!cid || !item?.anchor || typeof item.anchor !== "object") continue;
      const existing = db.getThread(scope, docKey, cid);
      if (
        !existing ||
        existing.status !== "open" ||
        existing.scopeType !== "selection"
      ) {
        continue;
      }
      db.updateThread(scope, docKey, cid, {
        anchor: item.anchor,
        anchorStatus: item.anchorStatus === "detached" ? "detached" : "attached",
        touchUpdatedAt: false,
      });
      updatedCount += 1;
    }
    return { ok: true, updatedCount };
  }

  function migrateDoc(scope, fromKey, toKey) {
    const migrated = db.migrateDoc(scope, fromKey, toKey);
    for (const run of activeRuns.values()) {
      if (run.docKey === fromKey) {
        run.docKey = toKey;
      }
    }
    return { ok: migrated };
  }

  function syncLiveDocument(docKey, docPatch) {
    if (!docKey || !docPatch || typeof docPatch !== "object") {
      return { ok: false, updated: 0 };
    }
    let updated = 0;
    for (const run of activeRuns.values()) {
      if (run.docKey !== docKey) continue;
      const prevRev = Number(run.liveDocumentRef.current?.docRevision ?? 0);
      const nextRev = Number(docPatch.docRevision ?? -1);
      const nextBody =
        typeof docPatch.body === "string"
          ? docPatch.body
          : run.liveDocumentRef.current?.body;
      const bodyMoved =
        nextRev > prevRev ||
        (nextRev >= prevRev && nextBody !== run.liveDocumentRef.current?.body);
      const bibMoved =
        nextRev >= prevRev &&
        typeof docPatch.bibliography === "string" &&
        docPatch.bibliography !== run.liveDocumentRef.current?.bibliography;
      if (bodyMoved || bibMoved) {
        run.liveDocumentRef.current = {
          ...run.liveDocumentRef.current,
          ...(typeof docPatch.title === "string" ? { title: docPatch.title } : {}),
          ...(Array.isArray(docPatch.tags)
            ? { tags: docPatch.tags.map(String) }
            : {}),
          ...(typeof nextBody === "string" ? { body: nextBody } : {}),
          docRevision: nextRev >= 0 ? nextRev : prevRev,
          ...(typeof docPatch.bibliography === "string"
            ? { bibliography: docPatch.bibliography }
            : {}),
        };
        updated += 1;
      }
    }
    return { ok: true, updated };
  }

  async function flushConsolidations() {
    await Promise.allSettled([...pendingConsolidations]);
  }

  function close() {
    for (const [reqId, pending] of pendingApprovals.entries()) {
      pending.resolve({ approved: false, reason: "已停止生成" });
      pendingApprovals.delete(reqId);
    }
    for (const run of activeRuns.values()) {
      try {
        run.aborted = true;
        run.acceptingSteers = false;
        run.earlySteerMessages.length = 0;
        run.queuedSteers.length = 0;
        run.agent?.clearAllQueues();
        run.agent?.abort();
      } catch {
        // Ignore abort failures on shutdown
      }
    }
    activeRuns.clear();
    if (ownsDb && !dbClosed) {
      dbClosed = true;
      db.close();
    }
  }

  return {
    db,
    getSettings,
    saveSettings,
    testSettings,
    listRemoteModels,
    listComments,
    getComment,
    createComment,
    replyComment,
    steerComment,
    abortTurn,
    respondEditApproval,
    resolveComment,
    updateCommentPermission,
    updateCommentSettings: updateCommentPermission,
    deleteComment,
    updateProposalStatus,
    updateCommentAnchors,
    rebaseDocAnchors,
    migrateDoc,
    syncLiveDocument,
    flushConsolidations,
    close,
  };
}
