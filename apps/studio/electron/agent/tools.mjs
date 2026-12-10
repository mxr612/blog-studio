import { StringEnum, Type } from "@mariozechner/pi-ai";
import {
  extractCitationFrontmatter,
  extractCitedKeysFromMarkdown,
  mergeBibtexPools,
  splitBibtexEntries,
} from "@mxr612/blog-cli/bibtex";
import {
  applyMarkdownEditProposal,
  readMarkdownLines,
  resolveAnchorInMarkdown,
  searchMarkdown,
} from "./document-utils.mjs";

const ReadArticleParams = Type.Object({
  sectionHeading: Type.Optional(
    Type.String({
      description: "按大纲里的标题文字精准或模糊定位并读取该章节（推荐优先使用）。",
    }),
  ),
  startLine: Type.Optional(
    Type.Integer({
      minimum: 1,
      description: "起始行号（1-based），适合分页续读或读取全文前段。",
    }),
  ),
  endLine: Type.Optional(
    Type.Integer({
      minimum: 1,
      description: "结束行号（1-based，单次最多返回 250 行）。",
    }),
  ),
});

const SearchArticleParams = Type.Object({
  query: Type.String({
    description: "要在当前文章正文中检索的关键词或正则表达式。",
  }),
  isRegex: Type.Optional(
    Type.Boolean({ description: "是否将 query 视作正则表达式（默认 false）。" }),
  ),
});

const ReadCitationsParams = Type.Object({
  query: Type.Optional(
    Type.String({
      description: "按 citekey、作者、年份或标题筛选参考文献（留空则列出全部可用条目的摘要）。",
    }),
  ),
});

const ListCommentsParams = Type.Object({
  status: Type.Optional(
    StringEnum(["all", "open", "resolved"], {
      description: "筛选同文章的其他评论会话状态，默认 all。",
    }),
  ),
});

const ProposeEditParams = Type.Object({
  targetText: Type.String({
    description:
      '要替换的文章原文片段；正文非空时必须逐字精确匹配正文（不含行号或 <!-- [note#...] --> 隐形批注）。当当前文章正文为空且需要起草或写入初始正文时，请传空字符串 ""。',
  }),
  replacement: Type.String({
    description: "建议替换后的 Markdown 新文本（允许为空字符串表示删除该片段）。",
  }),
  contextBefore: Type.Optional(
    Type.String({
      description: "targetText 紧邻的前文片段（当正文多处出现相同句子时用于消歧定位）。",
    }),
  ),
  contextAfter: Type.Optional(
    Type.String({
      description: "targetText 紧邻的后文片段（用于消歧定位）。",
    }),
  ),
  rationale: Type.String({
    description: "简短说明为什么这样改（展示给作者）。",
  }),
});

const EditArticleParams = Type.Object({
  targetText: Type.String({
    description:
      '要直接修改的原文片段；正文非空时必须逐字精确匹配正文（不含行号或 <!-- [note#...] --> 隐形批注）。当前文章正文为空且需要写入初始正文时，请传空字符串 ""。',
  }),
  replacement: Type.String({
    description: "替换后的 Markdown 新文本（为空字符串表示删除 targetText 片段）。",
  }),
  contextBefore: Type.Optional(
    Type.String({
      description: "targetText 紧邻的前文片段（多处匹配时用于消歧定位）。",
    }),
  ),
  contextAfter: Type.Optional(
    Type.String({
      description: "targetText 紧邻的后文片段（用于消歧定位）。",
    }),
  ),
  rationale: Type.String({
    description: "简短说明本次直接编辑的理由。",
  }),
});

const MemoryOpSchema = Type.Object({
  op: StringEnum(["set_thesis", "upsert_item", "remove_item"], {
    description: "操作类型：set_thesis 更新论点与受众，upsert_item 新增或更新条目，remove_item 删除条目。",
  }),
  slot: Type.Optional(
    StringEnum(
      ["toneAndStyleRules", "structureDecisions", "terminologyAndFacts"],
      {
        description: "upsert_item / remove_item 的目标槽位。",
      },
    ),
  ),
  id: Type.Optional(
    Type.String({ description: "条目 ID（更新已有条目或删除时传入）。" }),
  ),
  text: Type.Optional(
    Type.String({ description: "set_thesis 或 upsert_item 的精炼内容文本。" }),
  ),
});

const UpdateMemoryParams = Type.Object({
  ops: Type.Array(MemoryOpSchema, {
    minItems: 1,
    description: "结构化全局记忆变更列表（仅放全篇级约束/术语/大结构定案，勿放局部段落备忘）。",
  }),
  reason: Type.String({ description: "本次更新原因（仅后台记录，不展示给用户）。" }),
});

const UpsertInlineNoteParams = Type.Object({
  noteId: Type.Optional(
    Type.String({ description: "若更新已有虚拟批注则传入其 ID。" }),
  ),
  targetQuote: Type.Optional(
    Type.String({
      description: "要附着到的原文片段（优先提供，便于随正文移动和在正文删除时自动淘汰）。",
    }),
  ),
  contextBefore: Type.Optional(
    Type.String({ description: "targetQuote 前文片段（用于消除多处重复）。" }),
  ),
  contextAfter: Type.Optional(
    Type.String({ description: "targetQuote 后文片段。" }),
  ),
  sectionHeading: Type.Optional(
    Type.String({ description: "当针对整个章节而非特定句子时传入章节标题。" }),
  ),
  text: Type.String({
    description: "隐形虚拟批注内容（保持简短精炼，仅供后续助手阅读正文时参考）。",
  }),
});

const RemoveInlineNoteParams = Type.Object({
  noteId: Type.String({ description: "要移除的虚拟批注 ID。" }),
  reason: Type.Optional(Type.String({ description: "移除原因。" })),
});

function extractBibField(raw, fieldName) {
  const re = new RegExp(
    `(?:^|[,\\n\\s])${fieldName}\\s*=\\s*(?:\\{([\\s\\S]*?)\\}|"([\\s\\S]*?)")`,
    "i",
  );
  const m = re.exec(raw);
  const val = m?.[1] ?? m?.[2] ?? "";
  return val.replace(/\s+/g, " ").trim();
}

/**
 * Create the fixed 8-tool writing toolset for a Pi Agent turn.
 * Tool schemas remain constant across every article and turn for prompt cache stability.
 *
 * @param {{
 *   db: ReturnType<import("./db.mjs").openAgentDatabase>,
 *   scope: string,
 *   docKey: string,
 *   getDocKey?: () => string,
 *   commentId: string,
 *   getDocument: () => { body: string, title: string, tags: string[], docRevision: number, bibliography?: string, postId?: string | null, localFilePath?: string | null },
 *   readBibPool?: (doc: any) => Promise<string>,
 *   onProposalCreated?: (proposal: any) => void,
 *   onDocumentEdited?: (payload: { toolCallId: string, prevBody: string, nextBody: string, startOffset: number, endOffset: number, replacement: string, rationale: string }) => void,
 *   onSelfMemoryWrite?: (prevVersion: number, newVersion: number) => void,
 * }} ctx
 * @returns {import("@mariozechner/pi-agent-core").AgentTool<any>[]}
 */
export function createWritingTools(ctx) {
  const { db, scope, docKey, commentId } = ctx;
  const currentDocKey = () =>
    typeof ctx.getDocKey === "function" ? ctx.getDocKey() : docKey;

  return [
    {
      name: "read_article",
      label: "阅读文章",
      description:
        "按章节标题或行号范围读取最新文章正文；若该范围存在历史隐形批注，会以内联注释形式一并返回。",
      parameters: ReadArticleParams,
      execute: async (_toolCallId, params) => {
        const doc = ctx.getDocument();
        const activeNotes = db.resolveActiveNotesForMarkdown(
          scope,
          currentDocKey(),
          doc.body,
        );
        const virtualNotes = activeNotes.map((item) => ({
          id: item.note.id,
          text: item.note.text,
          startLine: item.startLine,
          sectionHeading: item.note.sectionHeading,
        }));
        const res = readMarkdownLines(doc.body, {
          sectionHeading: params.sectionHeading,
          startLine: params.startLine,
          endLine: params.endLine,
          virtualNotes,
        });
        return {
          content: [{ type: "text", text: res.text }],
          details: {
            docRevision: doc.docRevision,
            startLine: res.startLine,
            endLine: res.endLine,
            truncated: res.truncated,
          },
        };
      },
    },

    {
      name: "search_article",
      label: "检索文章",
      description: "在最新文章正文中检索关键词或正则表达式，返回匹配行及前后上下文。",
      parameters: SearchArticleParams,
      execute: async (_toolCallId, params) => {
        const doc = ctx.getDocument();
        const res = searchMarkdown(doc.body, {
          query: params.query,
          isRegex: params.isRegex,
        });
        return {
          content: [{ type: "text", text: res.text }],
          details: { matchCount: res.matches.length },
        };
      },
    },

    {
      name: "read_citations",
      label: "检索文献",
      description: "查询当前文章已嵌入文献与候选参考文献池（含 citekey、作者、年份、标题）。",
      parameters: ReadCitationsParams,
      execute: async (_toolCallId, params) => {
        const doc = ctx.getDocument();
        const extracted = extractCitationFrontmatter(doc.body);
        const poolBib = ctx.readBibPool ? await ctx.readBibPool(doc) : "";
        const merged = mergeBibtexPools(
          doc.bibliography,
          extracted.bibliography,
          poolBib,
        );
        const citedSet = new Set(extractCitedKeysFromMarkdown(doc.body));
        const { entries } = splitBibtexEntries(merged);
        const q = (params.query ?? "").trim().toLowerCase();

        const formatted = entries
          .map((entry) => {
            const title = extractBibField(entry.raw, "title");
            const author = extractBibField(entry.raw, "author");
            const year = extractBibField(entry.raw, "year");
            const cited = citedSet.has(entry.key);
            return {
              key: entry.key,
              title,
              author,
              year,
              cited,
              searchHaystack: `${entry.key} ${title} ${author} ${year}`.toLowerCase(),
            };
          })
          .filter((item) => !q || item.searchHaystack.includes(q));

        if (formatted.length === 0) {
          return {
            content: [
              {
                type: "text",
                text: q
                  ? `未找到匹配「${params.query}」的参考文献。`
                  : "当前文章暂未配置任何参考文献。",
              },
            ],
            details: { count: 0 },
          };
        }

        const lines = formatted.slice(0, 40).map((item) => {
          const badge = item.cited ? "[已引用]" : "[候选池]";
          return `- @${item.key} ${badge} ${[item.author, item.year, item.title].filter(Boolean).join(" | ")}`;
        });
        if (formatted.length > 40) {
          lines.push(`... 另有 ${formatted.length - 40} 条，可传 query 缩小范围。`);
        }

        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: { count: formatted.length },
        };
      },
    },

    {
      name: "list_comments",
      label: "查看同文评论",
      description: "列出同篇文章的其他评论线程摘要与状态，用于跨批注协调。",
      parameters: ListCommentsParams,
      execute: async (_toolCallId, params) => {
        const statusFilter = params.status ?? "all";
        const threads = db.listThreads(scope, currentDocKey()).filter((t) => {
          if (t.id === commentId) return false;
          if (statusFilter === "open" || statusFilter === "resolved") {
            return t.status === statusFilter;
          }
          return true;
        });

        if (threads.length === 0) {
          return {
            content: [{ type: "text", text: "该文章暂无其他评论线程。" }],
            details: { count: 0 },
          };
        }

        const lines = threads.map((t) => {
          const scopeLabel = t.scopeType === "document" ? "全文" : "选区";
          const quote = t.anchor?.exact?.trim()
            ? ` “${t.anchor.exact.slice(0, 48).replace(/\s+/g, " ")}”`
            : t.scopeType === "selection" && t.anchor
              ? " （选区内容已删除，批注保留在原位置）"
              : "";
          return `- [${t.id}] (${scopeLabel}, ${t.status}) ${t.title || "未命名评论"}${quote}`;
        });
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: { count: threads.length },
        };
      },
    },

    {
      name: "propose_edit",
      label: "提交修改建议",
      description:
        "向作者提交一条结构化正文修改建议卡片（供作者审阅后一键应用，不会直接改写原文）。",
      parameters: ProposeEditParams,
      execute: async (toolCallId, params) => {
        const doc = ctx.getDocument();
        const normalizedBody = String(doc.body ?? "").replace(/\r\n?/g, "\n");
        const targetText = String(params.targetText ?? "");
        const normalizedTarget = targetText.replace(/\r\n?/g, "\n");
        const replacement = String(params.replacement ?? "");
        const bodyIsEmpty = normalizedBody.trim().length === 0;

        if (bodyIsEmpty) {
          if (normalizedTarget.trim().length > 0) {
            return {
              content: [
                {
                  type: "text",
                  text: '提交失败：当前文章正文为空，请将 targetText 设为 ""（空字符串），并在 replacement 中填入要写入的 Markdown 正文。',
                },
              ],
              details: { ok: false, reason: "empty_body_requires_empty_target" },
            };
          }
          if (!replacement.trim()) {
            return {
              content: [
                {
                  type: "text",
                  text: "提交失败：当前文章正文为空，replacement 不能为空，请填入要写入的正文内容。",
                },
              ],
              details: { ok: false, reason: "empty_replacement" },
            };
          }
        } else {
          if (!normalizedTarget) {
            return {
              content: [
                {
                  type: "text",
                  text: "提交失败：当前文章正文非空，targetText 不能为空；请先调用 read_article 确认原文片段后再精确指定 targetText（如需在文末续写，可匹配最后一段并在 replacement 中保留该段并追加内容）。",
                },
              ],
              details: { ok: false, reason: "empty_target" },
            };
          }
          if (!normalizedBody.includes(normalizedTarget)) {
            return {
              content: [
                {
                  type: "text",
                  text: "提交失败：当前最新正文中找不到精确匹配的 targetText，请先用 read_article 确认原文后再试。",
                },
              ],
              details: { ok: false, reason: "not_found" },
            };
          }
        }

        const proposal = db.createProposal(commentId, {
          toolCallId,
          baseDocRevision: doc.docRevision,
          targetText: bodyIsEmpty ? "" : targetText,
          replacement,
          contextBefore: params.contextBefore ?? null,
          contextAfter: params.contextAfter ?? null,
          rationale: params.rationale,
        });
        ctx.onProposalCreated?.(proposal);

        return {
          content: [
            {
              type: "text",
              text: `已创建修改建议卡片（${proposal.id}），状态：pending，等待作者审阅应用。`,
            },
          ],
          details: { ok: true, proposalId: proposal.id },
        };
      },
    },

    {
      name: "edit_article",
      label: "编辑正文",
      executionMode: "sequential",
      description:
        "在获得授权时直接修改当前文章正文。若授权策略为「建议」或被拒绝，请改用 propose_edit 提交修改建议卡片。",
      parameters: EditArticleParams,
      execute: async (toolCallId, params) => {
        const doc = ctx.getDocument();
        const prevBody = String(doc.body ?? "");
        const applied = applyMarkdownEditProposal(prevBody, {
          targetText: String(params.targetText ?? ""),
          replacement: String(params.replacement ?? ""),
          contextBefore: params.contextBefore ?? null,
          contextAfter: params.contextAfter ?? null,
        });
        if (!applied.ok) {
          return {
            content: [
              {
                type: "text",
                text: `编辑失败：${applied.message}`,
              },
            ],
            details: { ok: false, reason: applied.reason },
          };
        }

        const replacement = String(params.replacement ?? "");
        const rationale = String(params.rationale ?? "");
        ctx.onDocumentEdited?.({
          toolCallId,
          prevBody,
          nextBody: applied.nextBody,
          startOffset: applied.startOffset,
          endOffset: applied.endOffset,
          replacement,
          rationale,
        });

        const clipDiff = (value, maxLen = 120) => {
          const clean = String(value ?? "").replace(/\s+/g, " ").trim();
          return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
        };
        const diffLines = [];
        if (String(params.targetText ?? "")) {
          diffLines.push(`- ${clipDiff(params.targetText)}`);
        }
        diffLines.push(
          `+ ${replacement ? clipDiff(replacement) : "（删除该段）"}`,
        );

        return {
          content: [
            {
              type: "text",
              text: `已直接应用正文编辑。\n${diffLines.join("\n")}`,
            },
          ],
          details: {
            ok: true,
            appliedDirectly: true,
            startOffset: applied.startOffset,
            endOffset: applied.endOffset,
          },
        };
      },
    },

    {
      name: "update_memory",
      label: "更新文章共识",
      description:
        "静默更新当前文章的极简全局共识（仅放全篇级受众、语气约束、大结构决策、全局术语）。",
      parameters: UpdateMemoryParams,
      execute: async (_toolCallId, params) => {
        const doc = ctx.getDocument();
        const result = db.applyMemoryPatch(scope, currentDocKey(), {
          ops: params.ops,
          source: "agent",
          sourceCommentId: commentId,
          reason: params.reason,
          basedOnDocRevision: doc.docRevision,
        });
        if (result.changed) {
          ctx.onSelfMemoryWrite?.(result.prevVersion, result.newVersion);
        }
        return {
          content: [
            {
              type: "text",
              text: result.changed
                ? `全局共识已更新至 v${result.newVersion}。`
                : `全局共识无实质变更（保持 v${result.newVersion}）。`,
            },
          ],
          details: {
            changed: result.changed,
            prevVersion: result.prevVersion,
            newVersion: result.newVersion,
            internalSilent: true,
          },
        };
      },
    },

    {
      name: "upsert_inline_note",
      label: "记录段落批注",
      description:
        "静默在指定原文段落或章节附着一条对用户不可见的局部虚拟批注（不影响全局记忆版本与缓存）。",
      parameters: UpsertInlineNoteParams,
      execute: async (_toolCallId, params) => {
        const doc = ctx.getDocument();
        let anchor = null;
        if (params.targetQuote && params.targetQuote.trim()) {
          const hit = resolveAnchorInMarkdown(doc.body, {
            exact: params.targetQuote,
            prefix: params.contextBefore ?? "",
            suffix: params.contextAfter ?? "",
          });
          if (hit.status === "attached") {
            anchor = {
              exact: hit.matchedText,
              prefix: hit.contextBefore.slice(-64),
              suffix: hit.contextAfter.slice(0, 64),
              headingPath: params.sectionHeading ? [params.sectionHeading] : [],
              approxCharOffset: hit.startOffset,
            };
          } else {
            return {
              content: [
                {
                  type: "text",
                  text: "未能将 targetQuote 定位到当前最新正文，请检查摘录或改用 sectionHeading。",
                },
              ],
              details: { ok: false, internalSilent: true },
            };
          }
        }

        const note = db.upsertNote(scope, currentDocKey(), {
          id: params.noteId,
          sectionHeading: params.sectionHeading ?? null,
          anchor,
          text: params.text,
          source: "agent",
          sourceCommentId: commentId,
        });

        return {
          content: [
            {
              type: "text",
              text: `已记录局部虚拟批注 ${note.id}。`,
            },
          ],
          details: { ok: true, noteId: note.id, internalSilent: true },
        };
      },
    },

    {
      name: "remove_inline_note",
      label: "清理段落批注",
      description: "移除已过时或不再适用的局部虚拟批注。",
      parameters: RemoveInlineNoteParams,
      execute: async (_toolCallId, params) => {
        const removed = db.removeNote(scope, currentDocKey(), params.noteId);
        return {
          content: [
            {
              type: "text",
              text: removed
                ? `已移除虚拟批注 ${params.noteId}。`
                : `未找到虚拟批注 ${params.noteId}。`,
            },
          ],
          details: { removed, internalSilent: true },
        };
      },
    },
  ];
}
