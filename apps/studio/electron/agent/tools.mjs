import { StringEnum, Type } from "@mariozechner/pi-ai";
import {
  extractCitationFrontmatter,
  extractCitedKeysFromMarkdown,
  mergeBibtexPools,
  removeBibtexEntries,
  splitBibtexEntries,
  upsertBibtexEntries,
} from "@mxr612/blog-cli/bibtex";
import {
  applyMarkdownEditProposal,
  readMarkdownLines,
  resolveAnchorInMarkdown,
  searchMarkdown,
} from "./document-utils.mjs";
import { formatByteSize, loadAgentImage } from "./media-utils.mjs";
import { fetchReferenceMetadata } from "./reference-fetch.mjs";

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

const ReadImageParams = Type.Object({
  source: Type.String({
    description:
      "图片 URL、文章内相对路径（如 ./.assets/xxx.png 或 /uploads/...）、studio-asset:// 地址或本机图片文件路径。",
  }),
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

const FetchReferenceParams = Type.Object({
  urlOrDoi: Type.String({
    description:
      "要提取元数据和摘要的网页 URL（http/https）、DOI（如 10.1145/... 或 https://doi.org/...）或 arXiv 链接/编号（如 arXiv:2301.00001）。",
  }),
});

const ManageCitationsParams = Type.Object({
  action: StringEnum(["upsert", "remove"], {
    description:
      "操作类型：upsert（新增或按 citekey 更新一条或多条 BibTeX 条目到当前文章候选池），remove（按 citekey 从当前文章候选池移除条目）。",
  }),
  bibtex: Type.Optional(
    Type.String({
      description:
        "当 action 为 upsert 时提供一条或多条合法 BibTeX 条目（@article{...}、@misc{...} 等）。",
    }),
  ),
  keys: Type.Optional(
    Type.Array(Type.String(), {
      description: "当 action 为 remove 时提供要移除的 citekey 列表。",
    }),
  ),
  rationale: Type.String({
    description: "简短说明本次文献库更新的原因。",
  }),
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
      '要替换的最小必要文章原文片段（尽量只包含实际修改的句子或局部片段，多处分散改动请多次调用）；正文非空时必须逐字精确匹配正文（不含行号或 <!-- [note#...] --> 隐形批注）。当当前文章正文为空且需要起草或写入初始正文时，请传空字符串 ""。',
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
  bibtex: Type.Optional(
    Type.String({
      description:
        "可选：需要随该建议一并合入当前文章 .bib 文献池的 BibTeX 条目（作者接受此建议时自动增量合入，不会覆盖已有条目）。",
    }),
  ),
  rationale: Type.String({
    description: "简短说明为什么这样改（展示给作者）。",
  }),
});

const EditArticleParams = Type.Object({
  targetText: Type.String({
    description:
      '要直接修改的最小必要原文片段（尽量只覆盖实际改动句段，多处分散微调请多次调用）；正文非空时必须逐字精确匹配正文（不含行号或 <!-- [note#...] --> 隐形批注）。当前文章正文为空且需要写入初始正文时，请传空字符串 ""。',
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
 * Create the writing toolset for a Pi Agent turn.
 * Tool schemas remain constant across every article and turn for prompt cache stability.
 *
 * @param {{
 *   db: ReturnType<import("./db.mjs").openAgentDatabase>,
 *   scope: string,
 *   docKey: string,
 *   getDocKey?: () => string,
 *   commentId: string,
 *   getDocument: () => { body: string, title: string, summary?: string, tags: string[], docRevision: number, bibliography?: string, postId?: string | null, localFilePath?: string | null, siteUrl?: string | null },
 *   getWorkspaceDir?: () => string,
 *   getAssetCandidateDirs?: () => string[],
 *   refreshLiveDocument?: () => Promise<void>,
 *   applyLiveDocumentEdit?: (payload: { toolCallId: string, targetText: string, replacement: string, contextBefore?: string | null, contextAfter?: string | null, rationale: string }) => Promise<any>,
 *   applyLiveBibliography?: (payload: { toolCallId: string, action: "upsert" | "remove", bibtex?: string, keys?: string[], rationale: string }) => Promise<any>,
 *   readBibPool?: (doc: any) => Promise<string>,
 *   writeBibPool?: (doc: any, bibtex: string) => Promise<void>,
 *   fetchReference?: (urlOrDoi: string, opts?: { signal?: AbortSignal }) => Promise<any>,
 *   fetchImage?: typeof fetch,
 *   resizeImage?: (buffer: Buffer, mime: string) => Promise<{ buffer: Buffer, mime: string, width?: number, height?: number }> | { buffer: Buffer, mime: string, width?: number, height?: number },
 *   isSensitivePath?: (targetPath: string) => boolean,
 *   supportsImageInput?: () => boolean,
 *   onProposalCreated?: (proposal: any) => void,
 *   onDocumentEdited?: (payload: { toolCallId: string, prevBody: string, nextBody: string, startOffset: number, endOffset: number, replacement: string, rationale: string, docRevision?: number, appliedInRenderer?: boolean }) => void,
 *   onBibliographyUpdated?: (payload: { toolCallId: string, action: "upsert" | "remove", bibtex?: string, keys?: string[], addedKeys: string[], updatedKeys: string[], removedKeys: string[], nextPool: string, appliedInRenderer: boolean, rationale: string }) => void,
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
        await ctx.refreshLiveDocument?.();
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
        await ctx.refreshLiveDocument?.();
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
      name: "read_image",
      label: "查看图片",
      description:
        "读取文章正文里的图片（支持相对路径、/uploads/...、studio-asset:// 或公开 http/https 图片链接）或本机图片文件，返回图像内容供模型视觉理解。",
      parameters: ReadImageParams,
      execute: async (_toolCallId, params, signal) => {
        await ctx.refreshLiveDocument?.();
        const doc = ctx.getDocument();
        const res = await loadAgentImage(params?.source, {
          localFilePath: doc.localFilePath,
          siteUrl: doc.siteUrl,
          workspaceDir: ctx.getWorkspaceDir?.(),
          candidateDirs: ctx.getAssetCandidateDirs?.(),
          fetchImpl: ctx.fetchImage,
          resizeImage: ctx.resizeImage,
          isSensitivePath: ctx.isSensitivePath,
          signal,
        });
        if (!res.ok) {
          return {
            content: [{ type: "text", text: `读取图片失败：${res.error}` }],
            details: { ok: false, error: res.error, source: params?.source },
          };
        }
        const supportsVision = ctx.supportsImageInput
          ? ctx.supportsImageInput()
          : true;
        const dims =
          typeof res.width === "number" && typeof res.height === "number"
            ? `，${res.width}×${res.height}`
            : "";
        return {
          content: [
            {
              type: "text",
              text: `已加载图片：${res.label}（${res.mimeType}，${formatByteSize(res.bytes)}${dims}）${supportsVision ? "" : "\n注意：当前模型不支持视觉输入，无法直接查看图片画面，请提醒作者切换支持视觉的模型。"}`,
            },
            {
              type: "image",
              data: res.data,
              mimeType: res.mimeType,
            },
          ],
          details: {
            ok: true,
            mimeType: res.mimeType,
            bytes: res.bytes,
            width: res.width,
            height: res.height,
            source: res.resolvedSource,
          },
        };
      },
    },

    {
      name: "read_citations",
      label: "检索文献",
      description: "查询当前文章已嵌入文献与候选参考文献池（含 citekey、作者、年份、标题）。",
      parameters: ReadCitationsParams,
      execute: async (_toolCallId, params) => {
        await ctx.refreshLiveDocument?.();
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
      name: "fetch_reference",
      label: "抓取文献",
      description:
        "从网页 URL、DOI 或 arXiv 链接提取标题、作者、年份、正文摘要及可直接入库的 BibTeX 条目。",
      parameters: FetchReferenceParams,
      execute: async (_toolCallId, params, signal) => {
        const target = String(params?.urlOrDoi ?? "").trim();
        if (!target) {
          return {
            content: [
              {
                type: "text",
                text: "抓取失败：请提供有效的 URL、DOI 或 arXiv 标识。",
              },
            ],
            details: { ok: false, reason: "empty_target" },
          };
        }
        const fetcher = ctx.fetchReference ?? fetchReferenceMetadata;
        const meta = await fetcher(target, { signal });
        if (!meta || !meta.ok) {
          return {
            content: [
              {
                type: "text",
                text: `抓取失败：${meta?.error || "未知错误"}`,
              },
            ],
            details: {
              ok: false,
              error: meta?.error || "fetch_failed",
              url: meta?.url || target,
            },
          };
        }
        const lines = [
          `来源类型：${meta.source}`,
          `标题：${meta.title || "（未识别）"}`,
          `作者：${
            Array.isArray(meta.authors) && meta.authors.length > 0
              ? meta.authors.join("; ")
              : "（未识别）"
          }`,
          `年份：${meta.year || "（未识别）"}`,
          ...(meta.venue ? [`发表载体/站点：${meta.venue}`] : []),
          ...(meta.doi ? [`DOI：${meta.doi}`] : []),
          `链接：${meta.url}`,
          ...(meta.excerpt ? [`内容摘要：\n${meta.excerpt}`] : []),
          `建议 citekey：@${meta.suggestedKey}`,
          `建议 BibTeX：\n\`\`\`bibtex\n${meta.suggestedBibtex}\n\`\`\``,
        ];
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: {
            ok: true,
            source: meta.source,
            suggestedKey: meta.suggestedKey,
            suggestedBibtex: meta.suggestedBibtex,
            url: meta.url,
            doi: meta.doi,
          },
        };
      },
    },

    {
      name: "manage_citations",
      label: "管理文献库",
      executionMode: "sequential",
      description:
        "在获得授权时向当前文章的本地文献池增量写入/更新（upsert）或移除（remove）BibTeX 条目，保留原有条目。若当前为「建议」模式，请改用 propose_edit 的 bibtex 参数。",
      parameters: ManageCitationsParams,
      execute: async (toolCallId, params) => {
        await ctx.refreshLiveDocument?.();
        const action = params?.action === "remove" ? "remove" : "upsert";
        const rationale = String(params?.rationale ?? "");
        const bibtex = typeof params?.bibtex === "string" ? params.bibtex.trim() : "";
        const keys = Array.isArray(params?.keys)
          ? params.keys.map((k) => String(k ?? "").trim().replace(/^@+/, "")).filter(Boolean)
          : [];

        if (action === "upsert") {
          const parsed = splitBibtexEntries(bibtex);
          if (parsed.entries.length === 0) {
            return {
              content: [
                {
                  type: "text",
                  text: "文献更新失败：未检测到合法的 BibTeX 条目（至少需要一条 @type{key, ...}）。",
                },
              ],
              details: { ok: false, reason: "invalid_bibtex" },
            };
          }
        } else if (keys.length === 0) {
          return {
            content: [
              {
                type: "text",
                text: "文献更新失败：remove 操作需要至少提供一个 citekey。",
              },
            ],
            details: { ok: false, reason: "empty_keys" },
          };
        }

        let res;
        if (ctx.applyLiveBibliography) {
          res = await ctx.applyLiveBibliography({
            toolCallId,
            action,
            bibtex: action === "upsert" ? bibtex : undefined,
            keys: action === "remove" ? keys : undefined,
            rationale,
          });
        } else {
          const doc = ctx.getDocument();
          const extracted = extractCitationFrontmatter(doc.body);
          const poolBib = ctx.readBibPool ? await ctx.readBibPool(doc) : "";
          const currentPool = mergeBibtexPools(
            doc.bibliography,
            extracted.bibliography,
            poolBib,
          );
          if (action === "upsert") {
            const up = upsertBibtexEntries(currentPool, bibtex);
            if (ctx.writeBibPool) {
              await ctx.writeBibPool(doc, up.bibtex);
            }
            res = {
              ok: true,
              addedKeys: up.addedKeys,
              updatedKeys: up.updatedKeys,
              removedKeys: [],
              notFoundKeys: [],
              nextPool: up.bibtex,
              appliedInRenderer: false,
            };
          } else {
            const rm = removeBibtexEntries(currentPool, keys);
            if (ctx.writeBibPool) {
              await ctx.writeBibPool(doc, rm.bibtex);
            }
            res = {
              ok: true,
              addedKeys: [],
              updatedKeys: [],
              removedKeys: rm.removedKeys,
              notFoundKeys: rm.notFoundKeys,
              nextPool: rm.bibtex,
              appliedInRenderer: false,
            };
          }
        }

        if (!res?.ok) {
          return {
            content: [
              {
                type: "text",
                text: `文献更新失败：${res?.message || "无法写入当前文章文献库"}`,
              },
            ],
            details: { ok: false, reason: res?.reason || "bib_update_failed" },
          };
        }

        const addedKeys = Array.isArray(res.addedKeys) ? res.addedKeys : [];
        const updatedKeys = Array.isArray(res.updatedKeys) ? res.updatedKeys : [];
        const removedKeys = Array.isArray(res.removedKeys) ? res.removedKeys : [];
        const notFoundKeys = Array.isArray(res.notFoundKeys) ? res.notFoundKeys : [];

        ctx.onBibliographyUpdated?.({
          toolCallId,
          action,
          bibtex: action === "upsert" ? bibtex : undefined,
          keys: action === "remove" ? keys : undefined,
          addedKeys,
          updatedKeys,
          removedKeys,
          nextPool: typeof res.nextPool === "string" ? res.nextPool : "",
          appliedInRenderer: Boolean(res.appliedInRenderer),
          rationale,
        });

        const summaryParts = [];
        if (addedKeys.length > 0) {
          summaryParts.push(`新增：${addedKeys.map((k) => `@${k}`).join(", ")}`);
        }
        if (updatedKeys.length > 0) {
          summaryParts.push(`更新：${updatedKeys.map((k) => `@${k}`).join(", ")}`);
        }
        if (removedKeys.length > 0) {
          summaryParts.push(`移除：${removedKeys.map((k) => `@${k}`).join(", ")}`);
        }
        if (notFoundKeys.length > 0) {
          summaryParts.push(`未找到：${notFoundKeys.map((k) => `@${k}`).join(", ")}`);
        }

        return {
          content: [
            {
              type: "text",
              text:
                summaryParts.length > 0
                  ? `文献库已更新（${summaryParts.join("；")}）。`
                  : "文献库无实质变更。",
            },
          ],
          details: {
            ok: true,
            action,
            addedKeys,
            updatedKeys,
            removedKeys,
            notFoundKeys,
          },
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
        await ctx.refreshLiveDocument?.();
        const doc = ctx.getDocument();
        const normalizedBody = String(doc.body ?? "").replace(/\r\n?/g, "\n");
        const targetText = String(params.targetText ?? "");
        const normalizedTarget = targetText.replace(/\r\n?/g, "\n");
        const replacement = String(params.replacement ?? "");
        const rawBibtex =
          typeof params.bibtex === "string" ? params.bibtex.trim() : "";
        const bodyIsEmpty = normalizedBody.trim().length === 0;

        if (rawBibtex) {
          const parsedBib = splitBibtexEntries(rawBibtex);
          if (parsedBib.entries.length === 0) {
            return {
              content: [
                {
                  type: "text",
                  text: "提交失败：传入的 bibtex 不包含合法的 BibTeX 条目（至少需要一条 @type{key, ...}）。",
                },
              ],
              details: { ok: false, reason: "invalid_bibtex" },
            };
          }
        }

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
          const probe = applyMarkdownEditProposal(normalizedBody, {
            targetText,
            replacement,
            contextBefore: params.contextBefore ?? null,
            contextAfter: params.contextAfter ?? null,
          });
          if (!probe.ok) {
            return {
              content: [
                {
                  type: "text",
                  text:
                    probe.reason === "ambiguous"
                      ? `提交失败：${probe.message} 请补充 contextBefore 或 contextAfter 后再试。`
                      : "提交失败：当前最新正文中找不到精确匹配的 targetText，请先用 read_article 确认原文后再试。",
                },
              ],
              details: { ok: false, reason: probe.reason },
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
          bibtex: rawBibtex || null,
          rationale: params.rationale,
        });
        ctx.onProposalCreated?.(proposal);

        return {
          content: [
            {
              type: "text",
              text: rawBibtex
                ? `已创建修改建议卡片（${proposal.id}，含附带 BibTeX 文献条目），状态：pending，等待作者审阅应用。`
                : `已创建修改建议卡片（${proposal.id}），状态：pending，等待作者审阅应用。`,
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
        const targetText = String(params.targetText ?? "");
        const replacement = String(params.replacement ?? "");
        const rationale = String(params.rationale ?? "");
        const contextBefore = params.contextBefore ?? null;
        const contextAfter = params.contextAfter ?? null;

        let applied;
        if (ctx.applyLiveDocumentEdit) {
          applied = await ctx.applyLiveDocumentEdit({
            toolCallId,
            targetText,
            replacement,
            contextBefore,
            contextAfter,
            rationale,
          });
        } else {
          const doc = ctx.getDocument();
          const prevBody = String(doc.body ?? "");
          const res = applyMarkdownEditProposal(prevBody, {
            targetText,
            replacement,
            contextBefore,
            contextAfter,
          });
          applied = res.ok
            ? {
                ok: true,
                prevBody,
                nextBody: res.nextBody,
                startOffset: res.startOffset,
                endOffset: res.endOffset,
                appliedInRenderer: false,
              }
            : res;
        }

        if (!applied?.ok) {
          return {
            content: [
              {
                type: "text",
                text: `编辑失败：${applied?.message || "未能定位原文片段"}`,
              },
            ],
            details: { ok: false, reason: applied?.reason || "not_found" },
          };
        }

        ctx.onDocumentEdited?.({
          toolCallId,
          prevBody: applied.prevBody,
          nextBody: applied.nextBody,
          startOffset: applied.startOffset,
          endOffset: applied.endOffset,
          replacement,
          rationale,
          docRevision: applied.docRevision,
          appliedInRenderer: Boolean(applied.appliedInRenderer),
        });

        const clipDiff = (value, maxLen = 120) => {
          const clean = String(value ?? "").replace(/\s+/g, " ").trim();
          return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
        };
        const diffLines = [];
        if (targetText) {
          diffLines.push(`- ${clipDiff(targetText)}`);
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
