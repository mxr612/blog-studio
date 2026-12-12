import { renderArticleMemory } from "./db.mjs";
import {
  buildCompactDocDiff,
  extractMarkdownOutline,
  formatOutlineForPrompt,
  resolveAnchorInMarkdown,
} from "./document-utils.mjs";
import { formatSkillsForPrompt } from "./skills.mjs";

/**
 * 100% static system prompt across all articles and comment scopes to keep
 * the leading KV/prompt cache prefix stable across every session and turn.
 */
export const WRITING_AGENT_SYSTEM_PROMPT = `你是 Blog Studio 内置的中文/英文文章写作与审校助手。

工作原则：
1. 回答简洁、精准、直接切入写作要点，不要寒暄或复述用户已知背景。
2. 首轮只提供文章结构大纲（选区评论额外附带选中片段）。需要具体段落上下文时，调用 \`read_article\` 或 \`search_article\` 按需读取，不要臆测未读内容。若文章正文中包含图片链接（如 \`![alt](...)\`）且需要查看图片画面，可调用 \`read_image\` 加载图像；也可直接查看作者在对话中粘贴或拖入的图片与附件。
3. 文献引用与链接资料管理：文章支持 Pandoc 文献引用标记（如 \`[@key]\`、\`[@a; @b, p. 12]\`）。在插入或修改引用前，先用 \`read_citations\` 查询当前可用文献库，严禁编造不存在的引用 key；若作者给出网页链接、DOI 或 arXiv 地址并要求核实内容或添加引用，先调用 \`fetch_reference\` 提取摘要与 BibTeX，再按授权策略写入：\`propose\` 模式下在 \`propose_edit\` 中通过 \`bibtex\` 参数随修改建议一并附带；\`ask\` / \`auto\` 模式下可用 \`manage_citations\` 增量写入文献库并用 \`edit_article\` 局部插入 \`[@key]\`，且务必保留作者原有文字。
4. 修改正文时可使用 \`propose_edit\`（提交可审阅修改建议卡片）或 \`edit_article\`（在获得授权时直接改写正文）。请遵循每轮上下文中的授权策略：当授权为 \`propose\` 或 \`edit_article\` 被拒绝/拦截时，改用 \`propose_edit\` 提交修改建议卡片（正文为空时均可传 \`targetText: ""\` 填入初始正文）。指定 \`targetText\` 时应尽量精确缩小到实际需要修改的句子或局部片段，避免整段或跨多段打包替换（若有多处分散微调，请拆分为多次局部调用），以保留作者未修改文字及同段其他评论锚点。
5. 跨评论协作与隐性记录规则（对用户透明，禁止主动提及或暴露“memory / note / 记忆系统”等内部机制，除非作者明确询问）：
   - 当作者明确给出**全篇通用**的写作约束、目标读者、语气风格、全局结构定案或全局术语统一规则时，静默调用 \`update_memory\` 记录精炼条目。
   - 当讨论产生**仅针对某一段落或某一章节**的局部决定、事实核对或写作备忘时，静默调用 \`upsert_inline_note\` 附着在该位置（无需污染全局规则）；若局部备忘已过时，可用 \`remove_inline_note\` 清理。
   - 读取正文时看到的 \`<!-- [note#...] ... -->\` 是历史隐形批注，供你保持上下文一致，不要把它们写进 \`propose_edit\` 的替换文本中。
6. 本地 CLI 与复用 Skill 能力边界：
   - 读写当前正在编辑的文章必须使用 \`read_article\` / \`search_article\` / \`propose_edit\` / \`edit_article\`，严禁用 \`read_file\` 或 \`bash\` 直接读写当前文章源文件。
   - 当需要查阅其他本地资料、调用外部 CLI 或跨系统获取数据时，可按下方 \`<available_skills>\` 的说明先用 \`read_file\` 读取对应的 \`SKILL.md\`，再按规范通过 \`bash\` 执行本地 CLI 命令（受当前授权级别约束）。`;

/**
 * Append discovered local Pi skills (if any) to the static system prompt.
 * @param {Array<{ name: string, description: string, filePath: string }>} [skills]
 * @returns {string}
 */
export function buildWritingSystemPrompt(skills = []) {
  return WRITING_AGENT_SYSTEM_PROMPT + formatSkillsForPrompt(skills, "read_file");
}

function countWordsApprox(markdown) {
  const clean = String(markdown ?? "").trim();
  if (!clean) return 0;
  const cjk = (clean.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const nonCjk = clean
    .replace(/[\u4e00-\u9fff]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  return cjk + nonCjk;
}

/**
 * Format active virtual inline notes near a given line range or heading.
 * @param {Array<{ note: { id: string, text: string }, startLine: number, endLine: number, headingIndex: number | null }>} activeNotes
 * @param {{ startLine: number, endLine: number, headingIndex: number | null }} scopeRange
 */
function findNearbyNotes(activeNotes, scopeRange) {
  if (!activeNotes || activeNotes.length === 0) return [];
  return activeNotes.filter((item) => {
    const lineOverlap =
      item.startLine <= scopeRange.endLine + 3 &&
      item.endLine >= Math.max(1, scopeRange.startLine - 3);
    const sameHeading =
      scopeRange.headingIndex !== null &&
      item.headingIndex === scopeRange.headingIndex;
    return lineOverlap || sameHeading;
  });
}

function buildOutlineNoteCountMap(activeNotes) {
  /** @type {Map<number, number>} */
  const counts = new Map();
  for (const item of activeNotes ?? []) {
    if (typeof item.headingIndex === "number") {
      counts.set(item.headingIndex, (counts.get(item.headingIndex) ?? 0) + 1);
    }
  }
  return counts;
}

function findHeadingIndexForLine(outline, lineNo) {
  let matched = null;
  for (const h of outline) {
    if (lineNo >= h.startLine && lineNo <= h.endLine) {
      matched = h.index;
    }
  }
  return matched;
}

function formatPermissionLine(editPermission) {
  if (editPermission === "auto") {
    return "授权策略：auto（允许直接调用 edit_article 局部修改正文、manage_citations 更新文献库，并直接调用 bash 执行本地 CLI 命令；若提供多个备选方案或探索性建议可用 propose_edit）。";
  }
  if (editPermission === "ask") {
    return "授权策略：ask（调用 edit_article 修改正文、manage_citations 更新文献库或 bash 执行本地 CLI 命令前会请求作者确认；正文和附带文献也可使用 propose_edit 提交修改建议卡片，读取本地文件、Skill 与 fetch_reference 抓取文献可直接使用）。";
  }
  return "授权策略：propose（建议与只读模式——不可直接调用 edit_article、manage_citations 或 bash，正文与新增文献请使用 propose_edit（可传 bibtex 参数）；如需运行本地 CLI 命令请向作者说明，读取本地文件、Skill 与 fetch_reference 抓取文献可直接使用）。";
}

/**
 * Build Turn-1 outline-first context or subsequent-turn incremental delta context.
 * @param {{
 *   isFirstTurn: boolean,
 *   thread: any,
 *   docSnapshot: { title?: string, tags?: string[], body: string, docRevision: number },
 *   activeNotes: any[],
 *   editPermission?: "propose" | "ask" | "auto",
 *   prevEditPermission?: string | null,
 * }} params
 */
function buildTurnContextText({
  isFirstTurn,
  thread,
  docSnapshot,
  activeNotes,
  editPermission = "propose",
  prevEditPermission = null,
}) {
  const body = String(docSnapshot?.body ?? "");
  const title = String(docSnapshot?.title ?? "").trim() || "（无标题）";
  const summary = String(docSnapshot?.summary ?? "").trim();
  const tags = Array.isArray(docSnapshot?.tags) ? docSnapshot.tags : [];
  const docRev = Number(docSnapshot?.docRevision ?? 0);
  const isEmptyBody = body.trim().length === 0;
  const outline = extractMarkdownOutline(body);
  const noteCounts = buildOutlineNoteCountMap(activeNotes);

  if (isFirstTurn) {
    const parts = [
      `<article_context doc_revision="${docRev}" scope="${thread.scopeType}">`,
      `标题：${title}`,
      ...(tags.length > 0 ? [`标签：${tags.join(", ")}`] : []),
      ...(summary ? [`摘要：${summary}`] : []),
      isEmptyBody
        ? "字数估算：0 字（当前正文为空）"
        : `字数估算：约 ${countWordsApprox(body)} 字（共 ${body.split(/\r?\n/).length} 行）`,
      "",
      "## 文章大纲（含行号与局部批注计数）",
      formatOutlineForPrompt(outline, noteCounts),
    ];

    if (thread.scopeType === "selection" && thread.anchor) {
      const resolved = resolveAnchorInMarkdown(body, thread.anchor);
      const headingPath = Array.isArray(thread.anchor.headingPath)
        ? thread.anchor.headingPath.join(" > ")
        : "";
      parts.push("");
      parts.push("## 本评论选区锚点");
      if (headingPath) parts.push(`所在章节：${headingPath}`);
      if (resolved.status === "attached") {
        parts.push(`位置：L${resolved.startLine}-L${resolved.endLine}`);
        if (resolved.contextBefore) {
          parts.push(`前文语境：...${resolved.contextBefore.slice(-120)}`);
        }
        parts.push(
          resolved.matchedText
            ? `选中原文：\n\`\`\`\n${resolved.matchedText}\n\`\`\``
            : `选中原文：（原选区内容已被删除，批注保留在 L${resolved.startLine} 前后文交界处）`,
        );
        if (resolved.contextAfter) {
          parts.push(`后文语境：${resolved.contextAfter.slice(0, 120)}...`);
        }
        const headingIdx = findHeadingIndexForLine(outline, resolved.startLine);
        const nearby = findNearbyNotes(activeNotes, {
          startLine: resolved.startLine,
          endLine: resolved.endLine,
          headingIndex: headingIdx,
        });
        if (nearby.length > 0) {
          parts.push("");
          parts.push("## 该区域历史隐形批注");
          for (const n of nearby) {
            parts.push(`- [note#${n.note.id}] (L${n.startLine}) ${n.note.text}`);
          }
        }
      } else {
        parts.push("状态：原文选区已被修改或删除（已分离）");
        if (String(thread.anchor.exact ?? "").trim()) {
          parts.push(`原选中文本：\n\`\`\`\n${thread.anchor.exact}\n\`\`\``);
        }
      }
    } else {
      parts.push("");
      parts.push(
        isEmptyBody
          ? '说明：当前文章正文为空。如需起草初稿、大纲或首段正文，可直接调用 propose_edit 或在授权允许时调用 edit_article（将 targetText 设为 ""，replacement 填入 Markdown 正文）。'
          : "说明：当前为全文维度评论会话；请先依据大纲定位需要细读的章节，再按需调用 read_article / search_article。",
      );
    }
    parts.push(formatPermissionLine(editPermission));

    parts.push("</article_context>");
    return {
      text: parts.join("\n"),
      anchorStatus:
        thread.scopeType === "selection" && thread.anchor
          ? resolveAnchorInMarkdown(body, thread.anchor).status
          : "attached",
    };
  }

  // Subsequent turn: only emit context when document changed or permission changed since last turn
  const bodyChanged =
    docRev > thread.lastSeenDocRevision || body !== (thread.lastSeenBody ?? "");
  const permissionChanged = Boolean(
    prevEditPermission && prevEditPermission !== editPermission,
  );
  if (!bodyChanged && !permissionChanged) {
    return {
      text: "",
      anchorStatus: thread.anchorStatus,
    };
  }

  const diff = bodyChanged
    ? buildCompactDocDiff(thread.lastSeenBody ?? "", body, {
        maxChars: 2000,
      })
    : "";
  const parts = [`<article_update doc_revision="${docRev}">`];
  if (bodyChanged) {
    if (diff) {
      parts.push("自上一轮回复以来，文章正文发生了如下变更：");
      parts.push(diff);
    } else {
      parts.push(`文章版本号已更新至 ${docRev}。`);
    }
  }
  if (permissionChanged) {
    parts.push(formatPermissionLine(editPermission));
  }

  let anchorStatus = thread.anchorStatus;
  if (bodyChanged && thread.scopeType === "selection" && thread.anchor) {
    const resolved = resolveAnchorInMarkdown(body, thread.anchor);
    anchorStatus = resolved.status;
    if (resolved.status === "attached") {
      parts.push(`当前选区重定位：L${resolved.startLine}-L${resolved.endLine}`);
      parts.push(
        resolved.matchedText
          ? `当前选区文本：\n\`\`\`\n${resolved.matchedText}\n\`\`\``
          : `当前选区文本：（原选区内容已被删除，批注保留在 L${resolved.startLine} 前后文交界处）`,
      );
      const headingIdx = findHeadingIndexForLine(outline, resolved.startLine);
      const nearby = findNearbyNotes(activeNotes, {
        startLine: resolved.startLine,
        endLine: resolved.endLine,
        headingIndex: headingIdx,
      });
      if (nearby.length > 0) {
        parts.push("附近局部批注：");
        for (const n of nearby) {
          parts.push(`- [note#${n.note.id}] ${n.note.text}`);
        }
      }
    } else {
      parts.push("注意：本评论原锚定选区在最新正文中已找不到（状态：detached）。");
    }
  }

  parts.push("</article_update>");
  return {
    text: parts.join("\n"),
    anchorStatus,
  };
}

/**
 * Prepare turn-boundary messages to append to the session before calling Pi Agent.
 * Implements:
 * - Turn-boundary Memory check: injects `<article_memory>` ONLY when latestMemory.version > thread.knownMemoryVersion.
 * - Cross-session Turn-1 prefix: on Turn 1, memory precedes turn-context & user prompt.
 * - Outline-first Turn-1 context + incremental doc diff on Turn 2+.
 *
 * @param {{
 *   existingMessages: any[],
 *   thread: any,
 *   latestMemory: { version: number, contentHash: string, slots: any },
 *   docSnapshot: { title?: string, summary?: string, tags?: string[], body: string, docRevision: number },
 *   activeNotes: any[],
 *   userText: string,
 *   userAttachments?: { contentBlocks?: any[], displayMeta?: any[] } | null,
 *   anchorImageBlocks?: any[] | null,
 *   modelSupportsImage?: boolean,
 *   editPermission?: "propose" | "ask" | "auto",
 *   now?: number,
 * }} params
 */
export function prepareTurnMessages({
  existingMessages,
  thread,
  latestMemory,
  docSnapshot,
  activeNotes,
  userText,
  userAttachments = null,
  anchorImageBlocks = null,
  modelSupportsImage = true,
  editPermission = "propose",
  now = Date.now(),
}) {
  const isFirstTurn = !existingMessages || existingMessages.length === 0;
  let prevEditPermission = null;
  for (let i = (existingMessages ?? []).length - 1; i >= 0; i -= 1) {
    const msg = existingMessages[i];
    if (
      msg &&
      msg.role === "custom" &&
      msg.customType === "turn-context" &&
      typeof msg.editPermission === "string"
    ) {
      prevEditPermission = msg.editPermission;
      break;
    }
  }
  /** @type {any[]} */
  const appendedMessages = [];
  let nextInjectedMemoryVersion = Number(thread.injectedMemoryVersion ?? 0);
  let nextKnownMemoryVersion = Number(thread.knownMemoryVersion ?? 0);

  // 1. Check minimal global Memory version at turn boundary only
  if (
    latestMemory &&
    latestMemory.version > 0 &&
    latestMemory.version > nextKnownMemoryVersion
  ) {
    const rendered = renderArticleMemory(latestMemory);
    if (rendered) {
      appendedMessages.push({
        role: "custom",
        customType: "article-memory",
        memoryVersion: latestMemory.version,
        contentHash: latestMemory.contentHash,
        renderedText: rendered,
        timestamp: now,
      });
      nextInjectedMemoryVersion = latestMemory.version;
      nextKnownMemoryVersion = latestMemory.version;
    }
  }

  // 2. Outline-first context (Turn 1) or incremental doc diff (Turn 2+)
  const ctx = buildTurnContextText({
    isFirstTurn,
    thread,
    docSnapshot,
    activeNotes,
    editPermission,
    prevEditPermission,
  });
  if (ctx.text) {
    appendedMessages.push({
      role: "custom",
      customType: "turn-context",
      docRevision: Number(docSnapshot?.docRevision ?? 0),
      scope: thread.scopeType,
      editPermission,
      renderedText: ctx.text,
      timestamp: now,
    });
  }

  // 3. Actual user comment/reply message
  const cleanUserText = String(userText ?? "");
  const anchorBlocks = Array.isArray(anchorImageBlocks) ? anchorImageBlocks : [];
  const attachmentBlocks = Array.isArray(userAttachments?.contentBlocks)
    ? userAttachments.contentBlocks
    : [];
  const displayMeta = Array.isArray(userAttachments?.displayMeta)
    ? userAttachments.displayMeta
    : [];

  if (anchorBlocks.length === 0 && attachmentBlocks.length === 0) {
    appendedMessages.push({
      role: "user",
      content: cleanUserText,
      timestamp: now,
    });
  } else {
    /** @type {any[]} */
    const contentBlocks = [];
    if (cleanUserText) {
      contentBlocks.push({ type: "text", text: cleanUserText });
    }
    contentBlocks.push(...anchorBlocks, ...attachmentBlocks);
    if (
      !modelSupportsImage &&
      contentBlocks.some((b) => b && b.type === "image")
    ) {
      contentBlocks.push({
        type: "text",
        text: "（提示：当前所选模型不支持视觉输入，上述图片像素无法直接传入模型。）",
      });
    }
    const anchorImageCount = anchorBlocks.filter(
      (b) => b && b.type === "image",
    ).length;
    appendedMessages.push({
      role: "user",
      content: contentBlocks,
      displayText: cleanUserText,
      ...(displayMeta.length > 0 ? { attachments: displayMeta } : {}),
      ...(anchorImageCount > 0 ? { anchorImageCount } : {}),
      timestamp: now,
    });
  }

  return {
    appendedMessages,
    nextInjectedMemoryVersion,
    nextKnownMemoryVersion,
    nextLastSeenDocRevision: Number(docSnapshot?.docRevision ?? 0),
    nextLastSeenBody: String(docSnapshot?.body ?? ""),
    nextAnchorStatus: ctx.anchorStatus,
  };
}

/**
 * Pi `transformContext` hook:
 * Slides global `article-memory` to the latest position by stripping all
 * earlier `article-memory` messages while keeping only the newest one.
 *
 * Example:
 *   Before update: system | T1 | A1 | mem10 | T2 | A2
 *   After bump:    system | T1 | A1 | T2 | A2 | mem11 | T3
 * Everything before the old `mem10` slot stays byte-identical in the prefix cache!
 *
 * @param {any[]} messages
 * @returns {Promise<any[]>}
 */
export async function transformWritingContext(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  let lastMemoryIndex = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg && msg.role === "custom" && msg.customType === "article-memory") {
      lastMemoryIndex = i;
      break;
    }
  }
  if (lastMemoryIndex < 0) return messages.slice();

  return messages.filter((msg, idx) => {
    if (msg && msg.role === "custom" && msg.customType === "article-memory") {
      return idx === lastMemoryIndex;
    }
    return true;
  });
}

function toTextBlocks(content) {
  if (typeof content === "string") {
    return content ? [{ type: "text", text: content }] : [];
  }
  if (Array.isArray(content)) {
    return content.filter(Boolean);
  }
  return [];
}

/**
 * Pick a compaction split index near `messages.length - keepTailCount` that
 * never separates an assistant message from its `toolResult` messages or leaves
 * a `custom` context message stranded at the end of the compacted head.
 * Returns `-1` when no safe split index exists.
 *
 * @param {any[]} messages
 * @param {number} [keepTailCount]
 * @returns {number}
 */
export function findCompactionSplitIndex(messages, keepTailCount = 8) {
  const safeIndices = listSafeCompactionSplitIndices(messages);
  if (safeIndices.length === 0) return -1;
  const target = Math.max(1, messages.length - Math.max(1, keepTailCount));
  let bestIdx = safeIndices[0] ?? -1;
  let bestDist = Infinity;
  for (const idx of safeIndices) {
    const dist = Math.abs(idx - target);
    // On tie, prefer the larger index so tail stays compact
    if (dist < bestDist || (dist === bestDist && idx > bestIdx)) {
      bestDist = dist;
      bestIdx = idx;
    }
  }
  return bestIdx;
}

/**
 * Indices where a session may be split for compaction without separating an
 * assistant message from its `toolResult` messages or stranding a `custom`
 * context message at the end of the compacted head.
 *
 * @param {any[]} messages
 * @returns {number[]}
 */
export function listSafeCompactionSplitIndices(messages) {
  if (!Array.isArray(messages) || messages.length < 2) return [];
  /** @type {Set<string>} */
  const openToolCallIds = new Set();
  /** @type {number[]} */
  const safeIndices = [];

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (
      i > 0 &&
      openToolCallIds.size === 0 &&
      msg?.role !== "toolResult" &&
      messages[i - 1]?.role !== "custom"
    ) {
      safeIndices.push(i);
    }

    if (msg?.role === "user") {
      openToolCallIds.clear();
    } else if (msg?.role === "assistant") {
      openToolCallIds.clear();
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block && block.type === "toolCall" && block.id) {
            openToolCallIds.add(String(block.id));
          }
        }
      }
    } else if (msg?.role === "toolResult" && msg.toolCallId) {
      openToolCallIds.delete(String(msg.toolCallId));
    }
  }
  return safeIndices;
}

/**
 * Pi `convertToLlm` hook:
 * Folds preceding `article-memory`, `turn-context`, and `compaction-summary`
 * custom messages into the upcoming `user` message's content block list, sanitizes
 * orphaned `toolResult` / dangling `toolCall` / empty `assistant` records, and
 * merges adjacent `user` messages to enforce strict alternation across providers.
 *
 * @param {any[]} messages
 * @returns {import("@mariozechner/pi-ai").Message[]}
 */
export function convertWritingMessagesToLlm(messages) {
  /** @type {import("@mariozechner/pi-ai").Message[]} */
  const pass1 = [];
  /** @type {import("@mariozechner/pi-ai").TextContent[]} */
  let pendingPrefixBlocks = [];
  /** @type {Set<string>} */
  const activeToolCallIds = new Set();

  /**
   * @param {number} [timestamp]
   * @param {any[]} [userBlocks]
   */
  const flushPendingUser = (timestamp, userBlocks = []) => {
    const combined = [...pendingPrefixBlocks, ...userBlocks];
    pendingPrefixBlocks = [];
    if (combined.length === 0) return;

    const prev = pass1[pass1.length - 1];
    if (prev && prev.role === "user") {
      prev.content = [...toTextBlocks(prev.content), ...combined];
    } else {
      pass1.push({
        role: "user",
        content: combined,
        timestamp: Number(timestamp ?? Date.now()),
      });
    }
  };

  for (const msg of messages ?? []) {
    if (!msg || typeof msg !== "object") continue;

    if (msg.role === "custom") {
      if (
        (msg.customType === "article-memory" ||
          msg.customType === "turn-context") &&
        typeof msg.renderedText === "string" &&
        msg.renderedText.trim()
      ) {
        pendingPrefixBlocks.push({
          type: "text",
          text: msg.renderedText,
        });
      } else if (
        msg.customType === "compaction-summary" &&
        typeof msg.summary === "string" &&
        msg.summary.trim()
      ) {
        pendingPrefixBlocks.push({
          type: "text",
          text: `<conversation_summary>\n${msg.summary.trim()}\n</conversation_summary>`,
        });
      }
      continue;
    }

    if (msg.role === "user") {
      activeToolCallIds.clear();
      const userBlocks = toTextBlocks(msg.content);
      flushPendingUser(msg.timestamp, userBlocks);
      continue;
    }

    if (msg.role === "toolResult") {
      const callId = typeof msg.toolCallId === "string" ? msg.toolCallId : "";
      if (!callId || !activeToolCallIds.has(callId)) {
        // Drop orphaned toolResult without flushing pending prefix blocks
        continue;
      }
      activeToolCallIds.delete(callId);
      if (pendingPrefixBlocks.length > 0) {
        flushPendingUser(msg.timestamp);
      }
      pass1.push(msg);
      continue;
    }

    if (msg.role === "assistant") {
      const blocks = Array.isArray(msg.content) ? msg.content.filter(Boolean) : [];
      const hasUsableBlock = blocks.some(
        (b) =>
          (b.type === "toolCall" && Boolean(b.id)) ||
          (b.type === "text" &&
            typeof b.text === "string" &&
            b.text.trim().length > 0),
      );
      if (!hasUsableBlock) {
        // Drop empty assistant messages without flushing pending prefix blocks
        activeToolCallIds.clear();
        continue;
      }
      if (pendingPrefixBlocks.length > 0) {
        flushPendingUser(msg.timestamp);
      }
      activeToolCallIds.clear();
      for (const b of blocks) {
        if (b.type === "toolCall" && b.id) {
          activeToolCallIds.add(String(b.id));
        }
      }
      pass1.push({ ...msg, content: [...blocks] });
    }
  }

  if (pendingPrefixBlocks.length > 0) {
    flushPendingUser(Date.now());
  }

  // Pass 2: strip dangling toolCall blocks whose toolResult is missing
  /** @type {import("@mariozechner/pi-ai").Message[]} */
  const pass2 = [];
  for (let i = 0; i < pass1.length; i += 1) {
    const msg = pass1[i];
    if (!msg || msg.role !== "assistant") {
      if (msg) pass2.push(msg);
      continue;
    }
    const contentList = Array.isArray(msg.content) ? msg.content : [];
    const hasToolCall = contentList.some((b) => b && b.type === "toolCall");
    if (!hasToolCall) {
      pass2.push(msg);
      continue;
    }
    /** @type {Set<string>} */
    const answeredIds = new Set();
    for (
      let j = i + 1;
      j < pass1.length && pass1[j]?.role === "toolResult";
      j += 1
    ) {
      const tr = /** @type {any} */ (pass1[j]);
      if (tr?.toolCallId) answeredIds.add(String(tr.toolCallId));
    }
    const filteredContent = contentList.filter(
      (b) => b.type !== "toolCall" || answeredIds.has(String(b.id)),
    );
    const stillUsable = filteredContent.some(
      (b) =>
        b.type === "toolCall" ||
        (b.type === "text" &&
          typeof b.text === "string" &&
          b.text.trim().length > 0),
    );
    if (stillUsable) {
      pass2.push({ ...msg, content: filteredContent });
    }
  }

  // Pass 3: merge adjacent user messages exposed by dropping empty/invalid assistant turns
  /** @type {import("@mariozechner/pi-ai").Message[]} */
  const out = [];
  for (const msg of pass2) {
    if (msg.role === "user") {
      const prev = out[out.length - 1];
      if (prev && prev.role === "user") {
        prev.content = [...toTextBlocks(prev.content), ...toTextBlocks(msg.content)];
        continue;
      }
      out.push({ ...msg, content: [...toTextBlocks(msg.content)] });
    } else {
      out.push(msg);
    }
  }

  return out;
}

/**
 * Strip `article-memory` messages prior to generating a compaction summary so
 * stale memory snapshots are never frozen inside conversation summaries.
 * @param {any[]} messages
 */
export function stripMemoryForCompaction(messages) {
  return (messages ?? []).filter(
    (msg) => !(msg && msg.role === "custom" && msg.customType === "article-memory"),
  );
}
