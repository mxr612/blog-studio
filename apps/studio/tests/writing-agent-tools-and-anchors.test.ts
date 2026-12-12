import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  createAssistantMessageEventStream,
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
} from "@mariozechner/pi-ai";
import { history, undo } from "@milkdown/kit/prose/history";
import { Schema } from "@milkdown/kit/prose/model";
import { EditorState } from "@milkdown/kit/prose/state";
import { StepMap, Transform } from "@milkdown/kit/prose/transform";
import { afterEach, describe, expect, it } from "vitest";
import { createWritingAgentCoordinator } from "../electron/agent/coordinator.mjs";
import { openAgentDatabase } from "../electron/agent/db.mjs";
import {
  applyMarkdownEditProposal as applyMainProposal,
  buildCompactDocDiff,
  extractMarkdownOutline,
  formatOutlineForPrompt,
  readMarkdownLines,
  rebaseAnchorForMarkdownEdit,
  resolveAnchorInMarkdown,
  searchMarkdown,
} from "../electron/agent/document-utils.mjs";
import { createWritingTools } from "../electron/agent/tools.mjs";
import {
  COMMENT_ANCHOR_KEY,
  buildBlockAnchorFromDoc,
  buildCollapsedAnchorFromDoc,
  buildCommentDecorations,
  buildSelectionAnchorFromDoc,
  createCommentAnchorProsePlugin,
  findCodeBlocksInRange,
  findEnclosingCodeBlock,
  mapProseMirrorRangeThroughStepMaps,
  resolveCommentRangeInDoc,
  stripMarkdownForAnchorMatch,
} from "../src/editor/comment-anchor-feature";
import { applyMarkdownEditProposal as applyRendererProposal } from "../src/utils/edit-proposal";

const tempDirs: string[] = [];
const openedDbs: Array<{ close: () => void }> = [];

afterEach(async () => {
  while (openedDbs.length > 0) openedDbs.pop()?.close();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("writing-agent document utils, tools, anchors & session persistence", () => {
  it("extracts headings while skipping fenced code blocks and formats outline with note counts", () => {
    const md = [
      "# 主标题",
      "",
      "```markdown",
      "# 代码块里的假标题",
      "## 假二级标题",
      "```",
      "",
      "## 第一节",
      "内容 A",
      "### 子节",
      "内容 B",
      "## 第二节",
      "内容 C",
    ].join("\n");

    const outline = extractMarkdownOutline(md);
    expect(outline).toEqual([
      { index: 0, level: 1, text: "主标题", startLine: 1, endLine: 13 },
      { index: 1, level: 2, text: "第一节", startLine: 8, endLine: 11 },
      { index: 2, level: 3, text: "子节", startLine: 10, endLine: 11 },
      { index: 3, level: 2, text: "第二节", startLine: 12, endLine: 13 },
    ]);

    const formatted = formatOutlineForPrompt(outline, new Map([[1, 2]]));
    expect(formatted).toContain("- [L8-L11, 2 notes] ## 第一节");
    expect(formatted).toContain("- [L12-L13] ## 第二节");
  });

  it("reads bounded sections with inline virtual notes and searches plain/regex queries", () => {
    const md = [
      "# 引言",
      "第一行普通文字。",
      "",
      "## 细节",
      "这里讨论 SQLite WAL 写入保障。",
      "第二行说明。",
    ].join("\n");

    const readRes = readMarkdownLines(md, {
      sectionHeading: "细节",
      virtualNotes: [
        { id: "note_99", text: "不要漏掉事务说明", startLine: 5 },
      ],
    });
    expect(readRes.foundSection).toBe(true);
    expect(readRes.text).toContain("<!-- [note#note_99] 不要漏掉事务说明 -->");
    expect(readRes.text).toContain("5| 这里讨论 SQLite WAL 写入保障。");

    const searchPlain = searchMarkdown(md, { query: "WAL" });
    expect(searchPlain.matches).toHaveLength(1);
    expect(searchPlain.text).toContain(">5| 这里讨论 SQLite WAL 写入保障。");

    const searchInvalid = searchMarkdown(md, { query: "[invalid(", isRegex: true });
    expect(searchInvalid.matches).toHaveLength(0);
    expect(searchInvalid.text).toContain("正则表达式无效");
  });

  it("resolves anchors across exact, disambiguated, whitespace, formatted, and detached cases", () => {
    const md = [
      "前面一段：重复的句子。",
      "",
      "中间一段：重点强调 **加粗的关键词** 表现。",
      "",
      "后面一段：重复的句子。",
    ].join("\n");

    const secondMatch = resolveAnchorInMarkdown(md, {
      exact: "重复的句子。",
      prefix: "后面一段：",
      suffix: "",
      approxCharOffset: 0,
    });
    expect(secondMatch.status).toBe("attached");
    expect(secondMatch.startLine).toBe(5);

    const formattedMatch = resolveAnchorInMarkdown(md, {
      exact: "重点强调 加粗的关键词 表现。",
      prefix: "",
      suffix: "",
      approxCharOffset: 20,
    });
    expect(formattedMatch.status).toBe("attached");
    expect(formattedMatch.matchedText).toContain("**加粗的关键词**");

    const detached = resolveAnchorInMarkdown(md, {
      exact: "完全不存在于正文的句子",
    });
    expect(detached.status).toBe("detached");
  });

  it("applies edit proposals identically in main & renderer helpers and builds compact diffs", () => {
    const md = "第一段：需要优化。\n\n第二段：需要优化。";
    const ambiguous = applyMainProposal(md, {
      targetText: "需要优化。",
      replacement: "已经优化。",
    });
    expect(ambiguous.ok).toBe(false);
    if (!ambiguous.ok) expect(ambiguous.reason).toBe("ambiguous");

    const mainOk = applyMainProposal(md, {
      targetText: "需要优化。",
      replacement: "已经优化。",
      contextBefore: "第二段：",
    });
    const rendererOk = applyRendererProposal(md, {
      targetText: "需要优化。",
      replacement: "已经优化。",
      contextBefore: "第二段：",
    });
    expect(mainOk.ok).toBe(true);
    expect(rendererOk.ok).toBe(true);
    if (mainOk.ok && rendererOk.ok) {
      expect(mainOk.nextBody).toBe("第一段：需要优化。\n\n第二段：已经优化。");
      expect(rendererOk.nextBody).toBe(mainOk.nextBody);
    }

    const diff = buildCompactDocDiff(md, "第一段：需要优化。\n\n第二段：已经优化。");
    expect(diff).toContain("- 3| 第二段：需要优化。");
    expect(diff).toContain("+ 3| 第二段：已经优化。");
  });

  it("queries embedded and pool citations via read_citations tool and persists sessions across DB reopen", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "blog-studio-agent-tools-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "agent.db");
    const db = openAgentDatabase(dbPath);
    openedDbs.push(db);

    const thread = db.createThread("s1", "post:9", {
      scopeType: "document",
      title: "文献检查",
    });
    db.appendSessionEntries(thread.id, [
      { role: "user", content: "检查文献", timestamp: 10 },
    ]);

    const docBody = [
      "---",
      "citationStyle: apa",
      "bibliography: |",
      "  @article{vaswani2017,",
      "    title={Attention Is All You Need},",
      "    author={Vaswani, Ashish},",
      "    year={2017}",
      "  }",
      "---",
      "",
      "参考研究 [@vaswani2017]。",
    ].join("\n");

    const tools = createWritingTools({
      db,
      scope: "s1",
      docKey: "post:9",
      commentId: thread.id,
      getDocument: () => ({
        title: "Demo",
        tags: [],
        body: docBody,
        docRevision: 1,
      }),
      readBibPool: async () =>
        `@inproceedings{lewis2020, title={Retrieval-Augmented Generation}, author={Lewis, Patrick}, year={2020}}`,
    });

    const readCitationsTool = tools.find((t) => t.name === "read_citations")!;
    const allRes = await readCitationsTool.execute("tc1", {});
    const allText = (allRes.content[0] as { text: string }).text;
    expect(allText).toContain("@vaswani2017 [已引用]");
    expect(allText).toContain("@lewis2020 [候选池]");

    const filteredRes = await readCitationsTool.execute("tc2", { query: "lewis" });
    const filteredText = (filteredRes.content[0] as { text: string }).text;
    expect(filteredText).toContain("@lewis2020");
    expect(filteredText).not.toContain("@vaswani2017");

    db.close();
    openedDbs.pop();

    const reopened = openAgentDatabase(dbPath);
    openedDbs.push(reopened);
    const loaded = reopened.loadSessionMessages(thread.id);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].content).toBe("检查文献");
  });

  it("supports proposing and applying edits on empty article bodies while rejecting unsafe empty targets on non-empty bodies", async () => {
    const db = openAgentDatabase(":memory:");
    openedDbs.push(db);

    const thread = db.createThread("s1", "post:empty", {
      scopeType: "document",
      title: "空白文章起草",
    });

    let activeBody = "";
    const tools = createWritingTools({
      db,
      scope: "s1",
      docKey: "post:empty",
      commentId: thread.id,
      getDocument: () => ({
        title: "Empty Post",
        tags: [],
        body: activeBody,
        docRevision: 1,
      }),
    });

    const readTool = tools.find((t) => t.name === "read_article")!;
    const proposeTool = tools.find((t) => t.name === "propose_edit")!;

    const emptyRead = await readTool.execute("tc_read_empty", {});
    expect((emptyRead.content[0] as { text: string }).text).toContain("当前正文为空");

    // Empty body + non-empty targetText -> structured failure
    const wrongTarget = await proposeTool.execute("tc_wrong_target", {
      targetText: "不存在的句子",
      replacement: "# 标题\n\n正文",
      rationale: "起草初稿",
    });
    expect((wrongTarget.details as { ok: boolean; reason: string })).toEqual({
      ok: false,
      reason: "empty_body_requires_empty_target",
    });

    // Empty body + empty replacement -> structured failure
    const emptyRepl = await proposeTool.execute("tc_empty_repl", {
      targetText: "",
      replacement: "   ",
      rationale: "起草初稿",
    });
    expect((emptyRepl.details as { ok: boolean; reason: string })).toEqual({
      ok: false,
      reason: "empty_replacement",
    });

    // Empty body + targetText: "" + Markdown replacement -> succeeds
    const draftBody = "# 第一节\n\n这是新文章的起始段落。";
    const okEmptyProp = await proposeTool.execute("tc_ok_empty", {
      targetText: "",
      replacement: draftBody,
      rationale: "起草初始结构与第一段",
    });
    expect((okEmptyProp.details as { ok: boolean })).toMatchObject({ ok: true });

    const createdProposals = db.listProposals(thread.id);
    expect(createdProposals).toHaveLength(1);
    expect(createdProposals[0]?.targetText).toBe("");
    expect(createdProposals[0]?.replacement).toBe(draftBody);

    // Apply helper checks on empty vs whitespace vs non-empty bodies
    for (const blankBody of ["", " \n "]) {
      const mainRes = applyMainProposal(blankBody, {
        targetText: "",
        replacement: draftBody,
      });
      const rendererRes = applyRendererProposal(blankBody, {
        targetText: "",
        replacement: draftBody,
      });
      expect(mainRes.ok).toBe(true);
      expect(rendererRes.ok).toBe(true);
      if (mainRes.ok && rendererRes.ok) {
        expect(mainRes.nextBody).toBe(draftBody);
        expect(rendererRes.nextBody).toBe(draftBody);
      }
    }

    // Now switch to non-empty body
    activeBody = draftBody;
    const nonEmptyToolFail = await proposeTool.execute("tc_nonempty_empty_target", {
      targetText: "",
      replacement: "覆盖全文",
      rationale: "误传空 targetText",
    });
    expect((nonEmptyToolFail.details as { ok: boolean; reason: string })).toEqual({
      ok: false,
      reason: "empty_target",
    });

    const mainReject = applyMainProposal(activeBody, {
      targetText: "",
      replacement: "覆盖全文",
    });
    const rendererReject = applyRendererProposal(activeBody, {
      targetText: "",
      replacement: "覆盖全文",
    });
    expect(mainReject.ok).toBe(false);
    expect(rendererReject.ok).toBe(false);
  });

  it("rebases anchors across exact, substring, trimmed-context, superset, deletion, and disjoint Markdown edits", () => {
    // 1. Exact replacement of anchored sentence
    const body1 = "前导段。\n\n旧表述非常冗长。\n\n后续段。";
    const anchor1 = {
      exact: "旧表述非常冗长。",
      prefix: "前导段。\n\n",
      suffix: "\n\n后续段。",
      headingPath: [],
      approxCharOffset: 6,
    };
    const next1 = "前导段。\n\n这是 **新表述**，更简洁。\n\n后续段。";
    const res1 = rebaseAnchorForMarkdownEdit(
      body1,
      next1,
      { startOffset: 6, endOffset: 14, replacement: "这是 **新表述**，更简洁。" },
      anchor1,
    );
    expect(res1.status).toBe("attached");
    expect(res1.changed).toBe(true);
    expect(res1.anchor?.exact).toBe("这是 **新表述**，更简洁。");
    expect(resolveAnchorInMarkdown(next1, res1.anchor).status).toBe("attached");

    // 2. Substring replacement inside anchored sentence
    const next2 = "前导段。\n\n旧表述很精炼。\n\n后续段。";
    const res2 = rebaseAnchorForMarkdownEdit(
      body1,
      next2,
      { startOffset: 9, endOffset: 13, replacement: "很精炼" },
      anchor1,
    );
    expect(res2.status).toBe("attached");
    expect(res2.anchor?.exact).toBe("旧表述很精炼。");

    // 3. Proposal with surrounding context trims common prefix/suffix so target comment stays tight & neighbor untouched
    const body3 = "上文。旧句。下文。";
    const next3 = "上文。新句。下文。";
    const targetAnchor = {
      exact: "旧句。",
      prefix: "上文。",
      suffix: "下文。",
      headingPath: [],
      approxCharOffset: 3,
    };
    const neighborAnchor = {
      exact: "上文。",
      prefix: "",
      suffix: "旧句。下文。",
      headingPath: [],
      approxCharOffset: 0,
    };
    const edit3 = { startOffset: 0, endOffset: body3.length, replacement: next3 };
    const resTarget = rebaseAnchorForMarkdownEdit(body3, next3, edit3, targetAnchor);
    const resNeighbor = rebaseAnchorForMarkdownEdit(body3, next3, edit3, neighborAnchor);
    expect(resTarget.status).toBe("attached");
    expect(resTarget.anchor?.exact).toBe("新句。");
    expect(resNeighbor.status).toBe("attached");
    expect(resNeighbor.anchor?.exact).toBe("上文。");

    // 4. Superset paragraph rewrite covering anchor
    const body4 = "前缀。旧句子。后缀";
    const next4 = "全新改写的整段内容。";
    const anchor4 = {
      exact: "旧句子。",
      prefix: "前缀。",
      suffix: "后缀。",
      headingPath: [],
      approxCharOffset: 3,
    };
    const res4 = rebaseAnchorForMarkdownEdit(
      body4,
      next4,
      { startOffset: 0, endOffset: body4.length, replacement: next4 },
      anchor4,
    );
    expect(res4.status).toBe("attached");
    expect(res4.anchor?.exact).toBe(next4);

    // 5. Pure deletion of entire anchored span -> collapses to a point at the deletion site
    const next5 = "前导段。\n\n\n\n后续段。";
    const res5 = rebaseAnchorForMarkdownEdit(
      body1,
      next5,
      { startOffset: 6, endOffset: 14, replacement: "" },
      anchor1,
    );
    expect(res5.status).toBe("attached");
    expect(res5.changed).toBe(true);
    expect(res5.anchor?.exact).toBe("");
    expect(res5.anchor?.prefix).toBe("前导段。\n\n");
    expect(res5.anchor?.suffix).toBe("\n\n后续段。");
    const point5 = resolveAnchorInMarkdown(next5, res5.anchor);
    expect(point5.status).toBe("attached");
    expect(point5.startOffset).toBe(6);
    expect(point5.endOffset).toBe(6);

    // 5b. Typing at or replacing across a collapsed point keeps it collapsed (non-sticky)
    const next5b = "前导段。\n\n重写的句子。\n\n后续段。";
    const res5b = rebaseAnchorForMarkdownEdit(
      next5,
      next5b,
      { startOffset: 6, endOffset: 6, replacement: "重写的句子。" },
      res5.anchor,
    );
    expect(res5b.status).toBe("attached");
    expect(res5b.anchor?.exact).toBe("");
    expect(res5b.anchor?.approxCharOffset).toBe(6);

    const next5Straddle = "前导段新后续段。";
    const res5Straddle = rebaseAnchorForMarkdownEdit(
      next5,
      next5Straddle,
      { startOffset: 3, endOffset: 9, replacement: "新" },
      res5.anchor,
    );
    expect(res5Straddle.status).toBe("attached");
    expect(res5Straddle.anchor?.exact).toBe("");
    expect(res5Straddle.anchor?.approxCharOffset).toBe(3);

    // 5c. Pure insertions touching either boundary stay outside; strictly inside insertions expand
    const res5cRight = rebaseAnchorForMarkdownEdit(
      body1,
      "前导段。\n\n旧表述非常冗长。补充一句。\n\n后续段。",
      { startOffset: 14, endOffset: 14, replacement: "补充一句。" },
      anchor1,
    );
    expect(res5cRight.anchor?.exact).toBe("旧表述非常冗长。");
    expect(res5cRight.anchor?.approxCharOffset).toBe(6);

    const res5cLeft = rebaseAnchorForMarkdownEdit(
      body1,
      "前导段。\n\n前置句。旧表述非常冗长。\n\n后续段。",
      { startOffset: 6, endOffset: 6, replacement: "前置句。" },
      anchor1,
    );
    expect(res5cLeft.anchor?.exact).toBe("旧表述非常冗长。");
    expect(res5cLeft.anchor?.approxCharOffset).toBe(10);

    const res5cInside = rebaseAnchorForMarkdownEdit(
      body1,
      "前导段。\n\n旧表述确实非常冗长。\n\n后续段。",
      { startOffset: 9, endOffset: 9, replacement: "确实" },
      anchor1,
    );
    expect(res5cInside.anchor?.exact).toBe("旧表述确实非常冗长。");
    expect(res5cInside.anchor?.approxCharOffset).toBe(6);

    // 5d. A collapsed anchor survives when its surroundings shift, located by prefix/suffix
    const shifted = `新增的开头段落。\n\n${next5}`;
    const point5d = resolveAnchorInMarkdown(shifted, res5.anchor);
    expect(point5d.status).toBe("attached");
    expect(point5d.startOffset).toBe("新增的开头段落。\n\n".length + 6);

    // 6. Disjoint edit strictly before anchor shifts approxCharOffset and stays attached
    const body6 = "# 引言\n\n前段内容。\n\n后段锚定句。";
    const next6 = "# 引言\n\n大幅扩展后的前段内容。\n\n后段锚定句。";
    const anchor6 = {
      exact: "后段锚定句。",
      prefix: "# 引言\n\n前段内容。\n\n",
      suffix: "",
      headingPath: ["引言"],
      approxCharOffset: 13,
    };
    const res6 = rebaseAnchorForMarkdownEdit(
      body6,
      next6,
      { startOffset: 6, endOffset: 10, replacement: "大幅扩展后的前段内容" },
      anchor6,
    );
    expect(res6.status).toBe("attached");
    expect(res6.anchor?.exact).toBe("后段锚定句。");
    expect(res6.anchor?.approxCharOffset).toBe(19);
  });

  it("rebases open selection comments & active virtual notes on accepted proposals and persists live anchor updates", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "blog-studio-anchor-coord-"));
    tempDirs.push(dir);
    const db = openAgentDatabase(":memory:");
    const settingsPath = path.join(dir, "agent-settings.json");

    let callCount = 0;
    const coordinator = createWritingAgentCoordinator({
      db,
      settingsPath,
      streamFn: () => {
        callCount += 1;
        const stream = createAssistantMessageEventStream();
        if (callCount === 1) {
          const msg = fauxAssistantMessage(
            fauxToolCall(
              "propose_edit",
              {
                targetText: "旧表述非常冗长。",
                replacement: "这是 **新表述**，更简洁。",
                rationale: "精简表述并强调关键词",
              },
              { id: "tc_prop_anchor" },
            ),
            { stopReason: "toolUse" },
          );
          queueMicrotask(() => {
            stream.push({ type: "start", partial: msg });
            stream.push({ type: "done", reason: "toolUse", message: msg });
            stream.end(msg);
          });
        } else {
          const msg = fauxAssistantMessage([fauxText("已生成改写建议。")]);
          queueMicrotask(() => {
            stream.push({ type: "start", partial: msg });
            stream.push({ type: "done", reason: "stop", message: msg });
            stream.end(msg);
          });
        }
        return stream;
      },
    });
    openedDbs.push({
      close: () => {
        coordinator.close();
        db.close();
      },
    });

    await coordinator.saveSettings({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: "sk-anchor-test",
    });

    const prevBody = "# 引言\n\n开头段落。\n\n旧表述非常冗长。\n\n结尾段落。";
    const selectionAnchor = {
      exact: "旧表述非常冗长。",
      prefix: "开头段落。\n\n",
      suffix: "\n\n结尾段落。",
      headingPath: ["引言"],
      approxCharOffset: 13,
    };

    const note = db.upsertNote("s1", "doc:rebase", {
      sectionHeading: "引言",
      anchor: selectionAnchor,
      text: "核对新表述的数据依据",
      source: "agent",
    });
    expect(note.status).toBe("active");

    const detail = await coordinator.createComment("s1", "doc:rebase", {
      scopeType: "selection",
      anchor: selectionAnchor,
      prompt: "帮我改写这句话",
      document: {
        title: "Anchor Rebase",
        tags: [],
        body: prevBody,
        docRevision: 1,
      },
    });
    const proposal = detail.proposals[0]!;
    expect(proposal).toBeDefined();

    const applied = applyMainProposal(prevBody, proposal);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;

    await coordinator.updateProposalStatus(
      "s1",
      "doc:rebase",
      detail.id,
      proposal.id,
      "accepted",
      {
        prevBody,
        nextBody: applied.nextBody,
        startOffset: applied.startOffset,
        endOffset: applied.endOffset,
        replacement: proposal.replacement,
      },
    );

    const updatedDetail = coordinator.getComment(
      "s1",
      "doc:rebase",
      detail.id,
      applied.nextBody,
    );
    expect(updatedDetail?.anchorStatus).toBe("attached");
    expect(updatedDetail?.anchor?.exact).toBe("这是 **新表述**，更简洁。");

    const listAfter = coordinator.listComments("s1", "doc:rebase", applied.nextBody);
    expect(listAfter[0]?.anchorStatus).toBe("attached");
    expect(listAfter[0]?.anchor?.exact).toBe("这是 **新表述**，更简洁。");

    const activeNotesAfter = db.resolveActiveNotesForMarkdown(
      "s1",
      "doc:rebase",
      applied.nextBody,
    );
    expect(activeNotesAfter).toHaveLength(1);
    expect(activeNotesAfter[0]?.note.anchor?.exact).toBe("这是 **新表述**，更简洁。");

    // Live editor anchor sync updates open threads without bumping updatedAt, and skips resolved threads
    const beforeUpdatedAt = updatedDetail!.updatedAt;
    const liveRes = coordinator.updateCommentAnchors("s1", "doc:rebase", [
      {
        commentId: detail.id,
        anchor: {
          ...updatedDetail!.anchor!,
          exact: "手动微调后的新表述。",
        },
        anchorStatus: "attached",
      },
    ]);
    expect(liveRes).toEqual({ ok: true, updatedCount: 1 });
    const afterLive = coordinator.getComment("s1", "doc:rebase", detail.id);
    expect(afterLive?.anchor?.exact).toBe("手动微调后的新表述。");
    expect(afterLive?.updatedAt).toBe(beforeUpdatedAt);

    coordinator.resolveComment("s1", "doc:rebase", detail.id, { resolved: true });
    const skipResolved = coordinator.updateCommentAnchors("s1", "doc:rebase", [
      {
        commentId: detail.id,
        anchor: { ...updatedDetail!.anchor!, exact: "不应覆盖已解决评论" },
        anchorStatus: "attached",
      },
    ]);
    expect(skipResolved).toEqual({ ok: true, updatedCount: 0 });
  });

  it("maps ProseMirror ranges accurately through StepMaps and strips Markdown formatting symmetrically", () => {
    expect(
      stripMarkdownForAnchorMatch("## **重要** [示例链接](https://example.com) `code`\n> 第二行"),
    ).toBe("重要 示例链接 code 第二行");

    // Range [10, 20)
    expect(mapProseMirrorRangeThroughStepMaps(10, 20, [new StepMap([5, 0, 3])])).toEqual({
      from: 13,
      to: 23,
    });
    // Closed, non-sticky boundaries: boundary insertions stay outside; inside insertions expand
    expect(mapProseMirrorRangeThroughStepMaps(10, 20, [new StepMap([10, 0, 3])])).toEqual({
      from: 13,
      to: 23,
    });
    expect(mapProseMirrorRangeThroughStepMaps(10, 20, [new StepMap([15, 0, 3])])).toEqual({
      from: 10,
      to: 23,
    });
    expect(mapProseMirrorRangeThroughStepMaps(10, 20, [new StepMap([20, 0, 3])])).toEqual({
      from: 10,
      to: 20,
    });
    // Replacing text that merely touches a boundary stays outside
    expect(mapProseMirrorRangeThroughStepMaps(10, 20, [new StepMap([20, 2, 5])])).toEqual({
      from: 10,
      to: 20,
    });
    expect(mapProseMirrorRangeThroughStepMaps(10, 20, [new StepMap([8, 2, 4])])).toEqual({
      from: 12,
      to: 22,
    });
    // Inside, exact, superset, and partial overlapping replacements
    expect(mapProseMirrorRangeThroughStepMaps(10, 20, [new StepMap([12, 4, 6])])).toEqual({
      from: 10,
      to: 22,
    });
    expect(mapProseMirrorRangeThroughStepMaps(10, 20, [new StepMap([10, 10, 6])])).toEqual({
      from: 10,
      to: 16,
    });
    expect(mapProseMirrorRangeThroughStepMaps(10, 20, [new StepMap([5, 20, 6])])).toEqual({
      from: 5,
      to: 11,
    });
    expect(mapProseMirrorRangeThroughStepMaps(10, 20, [new StepMap([8, 4, 5])])).toEqual({
      from: 8,
      to: 21,
    });
    expect(mapProseMirrorRangeThroughStepMaps(10, 20, [new StepMap([18, 4, 5])])).toEqual({
      from: 10,
      to: 23,
    });
    // Deleting everything collapses to a point that does not absorb subsequent insertions
    expect(mapProseMirrorRangeThroughStepMaps(10, 20, [new StepMap([10, 10, 0])])).toEqual({
      from: 10,
      to: 10,
    });
    expect(
      mapProseMirrorRangeThroughStepMaps(10, 20, [
        new StepMap([5, 15, 0]),
        new StepMap([5, 0, 4]),
      ]),
    ).toEqual({ from: 5, to: 5 });
    expect(mapProseMirrorRangeThroughStepMaps(10, 10, [new StepMap([8, 2, 4])])).toEqual({
      from: 12,
      to: 12,
    });
  });

  it("keeps editor comments non-sticky on both boundaries, collapses to a point, and restores on undo", () => {
    const schema = new Schema({
      nodes: {
        doc: { content: "block+" },
        paragraph: { group: "block", content: "text*" },
        text: { inline: true },
      },
    });
    const doc = schema.node("doc", null, [
      schema.node("paragraph", null, [schema.text("前文铺垫。目标句子。后文收尾。")]),
      schema.node("paragraph", null, [schema.text("第二段。")]),
    ]);
    // "目标句子。" occupies [6, 11)
    const anchor = buildSelectionAnchorFromDoc(doc, 6, 11)!;
    expect(anchor.exact).toBe("目标句子。");

    // Inline decoration is explicitly non-inclusive on both boundaries
    const inlineDecos = buildCommentDecorations(
      doc,
      [{ id: "cmt_pt", range: { from: 6, to: 11 } }],
      null,
    );
    expect(inlineDecos[0]?.spec).toEqual({
      inclusiveStart: false,
      inclusiveEnd: false,
    });

    // Typing at left boundary shifts the highlight; typing at right boundary leaves it fixed; typing inside expands it
    const typeLeft = new Transform(doc).insert(6, schema.text("前置"));
    const mappedLeft = mapProseMirrorRangeThroughStepMaps(6, 11, typeLeft.mapping.maps)!;
    expect(mappedLeft).toEqual({ from: 8, to: 13 });
    expect(typeLeft.doc.textBetween(mappedLeft.from, mappedLeft.to)).toBe("目标句子。");

    const typeRight = new Transform(doc).insert(11, schema.text("补充"));
    const mappedRight = mapProseMirrorRangeThroughStepMaps(6, 11, typeRight.mapping.maps)!;
    expect(mappedRight).toEqual({ from: 6, to: 11 });
    expect(typeRight.doc.textBetween(mappedRight.from, mappedRight.to)).toBe("目标句子。");

    const typeInside = new Transform(doc).insert(8, schema.text("新"));
    const mappedInside = mapProseMirrorRangeThroughStepMaps(6, 11, typeInside.mapping.maps)!;
    expect(mappedInside).toEqual({ from: 6, to: 12 });
    expect(typeInside.doc.textBetween(mappedInside.from, mappedInside.to)).toBe("目标新句子。");

    // Delete the whole selection -> collapsed point, not lost
    const del = new Transform(doc).delete(6, 11);
    const collapsed = mapProseMirrorRangeThroughStepMaps(6, 11, del.mapping.maps)!;
    expect(collapsed).toEqual({ from: 6, to: 6 });
    const pointAnchor = buildCollapsedAnchorFromDoc(del.doc, collapsed.from);
    expect(pointAnchor.exact).toBe("");
    expect(pointAnchor.prefix.endsWith("前文铺垫。")).toBe(true);
    expect(pointAnchor.suffix.startsWith("后文收尾。")).toBe(true);

    // Rendered as a point widget that margin layout can measure
    const decos = buildCommentDecorations(
      del.doc,
      [{ id: "cmt_pt", range: collapsed }],
      null,
    );
    expect(decos.map((d) => d.spec?.key)).toEqual(["studio-comment-point:cmt_pt:0"]);
    expect(decos[0]?.from).toBe(6);

    // Reopening the doc (after unrelated edits before it) finds the junction again
    const shifted = new Transform(del.doc).insert(1, schema.text("新开头，"));
    expect(resolveCommentRangeInDoc(shifted.doc, pointAnchor)).toEqual({
      from: 6 + 4,
      to: 6 + 4,
    });

    // Typing at the collapsed point keeps it collapsed rather than absorbing new text
    const retype = new Transform(del.doc).insert(6, schema.text("新句子。"));
    const afterRetype = mapProseMirrorRangeThroughStepMaps(6, 6, retype.mapping.maps)!;
    expect(afterRetype).toEqual({ from: 6, to: 6 });

    // Full EditorState + history() test: Undo after collapsing restores the highlight, even across refreshHighlights round-trips
    const createPluginState = () => {
      const plugin = createCommentAnchorProsePlugin({
        onSelectComment: () => {},
        isReadonly: () => false,
      });
      let state = EditorState.create({
        doc,
        plugins: [history(), plugin],
      });
      state = state.apply(
        state.tr
          .setMeta(COMMENT_ANCHOR_KEY, {
            comments: [{ id: "cmt_pt", anchor, status: "open" as const }],
            activeCommentId: null,
          })
          .setMeta("addToHistory", false),
      );
      return state;
    };

    let undoState = createPluginState();
    undoState = undoState.apply(undoState.tr.delete(6, 11));
    let pluginAfterDelete = COMMENT_ANCHOR_KEY.getState(undoState)!;
    expect(pluginAfterDelete.rangeByCommentId.get("cmt_pt")).toEqual({ from: 6, to: 6 });
    expect(pluginAfterDelete.pendingUpdates[0]?.anchor.exact).toBe("");

    // Simulate Vue prop sync round-trip calling refreshHighlights
    undoState = undoState.apply(
      undoState.tr
        .setMeta(COMMENT_ANCHOR_KEY, {
          comments: pluginAfterDelete.comments,
          activeCommentId: null,
        })
        .setMeta("addToHistory", false),
    );
    pluginAfterDelete = COMMENT_ANCHOR_KEY.getState(undoState)!;
    expect(pluginAfterDelete.preCollapseAnchorById.get("cmt_pt")).toEqual(anchor);

    const undoRan = undo(undoState, (tr) => {
      undoState = undoState.apply(tr);
    });
    expect(undoRan).toBe(true);
    const pluginAfterUndo = COMMENT_ANCHOR_KEY.getState(undoState)!;
    expect(pluginAfterUndo.rangeByCommentId.get("cmt_pt")).toEqual({ from: 6, to: 11 });
    expect(undoState.doc.textBetween(6, 11)).toBe("目标句子。");
    expect(pluginAfterUndo.decorations.find().some((d) => d.from === 6 && d.to === 11)).toBe(true);
    expect(pluginAfterUndo.pendingUpdates[0]?.anchor.exact).toBe("目标句子。");

    // Without undo, deleting and typing new text at the collapsed point keeps it collapsed
    let typeState = createPluginState();
    typeState = typeState.apply(typeState.tr.delete(6, 11));
    const typeCollapsed = COMMENT_ANCHOR_KEY.getState(typeState)!;
    typeState = typeState.apply(
      typeState.tr
        .setMeta(COMMENT_ANCHOR_KEY, {
          comments: typeCollapsed.comments,
          activeCommentId: null,
        })
        .setMeta("addToHistory", false),
    );
    typeState = typeState.apply(typeState.tr.insertText("新句子。", 6));
    const pluginAfterType = COMMENT_ANCHOR_KEY.getState(typeState)!;
    expect(pluginAfterType.rangeByCommentId.get("cmt_pt")).toEqual({ from: 6, to: 6 });
    expect(
      pluginAfterType.decorations.find().map((d) => d.spec?.key),
    ).toEqual(["studio-comment-point:cmt_pt:0"]);
  });

  it("enforces Pi beforeToolCall editPermission policies (propose / ask / auto) for edit_article and updates doc + anchors", async () => {
    const makeCoord = async (
      streamFactory: (ctx: { callCount: number }) => any,
      eventsOut: any[],
    ) => {
      const dir = await mkdtemp(path.join(os.tmpdir(), "blog-studio-perm-"));
      tempDirs.push(dir);
      const db = openAgentDatabase(":memory:");
      const settingsPath = path.join(dir, "agent-settings.json");
      let callCount = 0;
      const coordinator = createWritingAgentCoordinator({
        db,
        settingsPath,
        onEvent: (ev) => eventsOut.push(ev),
        streamFn: () => {
          callCount += 1;
          return streamFactory({ callCount });
        },
      });
      openedDbs.push({
        close: () => {
          coordinator.close();
          db.close();
        },
      });
      return { db, coordinator };
    };

    // 1. propose mode blocks edit_article via Pi beforeToolCall without modifying document
    const proposeEvents: any[] = [];
    const { coordinator: propCoord } = await makeCoord(({ callCount }) => {
      const stream = createAssistantMessageEventStream();
      const msg =
        callCount === 1
          ? fauxAssistantMessage(
              fauxToolCall(
                "edit_article",
                { targetText: "原句。", replacement: "改句。", rationale: "直接改写" },
                { id: "tc_edit_blocked" },
              ),
              { stopReason: "toolUse" },
            )
          : fauxAssistantMessage([fauxText("当前仅允许提交建议。")]);
      queueMicrotask(() => {
        stream.push({ type: "start", partial: msg });
        stream.push({ type: "done", reason: msg.stopReason as any, message: msg });
        stream.end(msg);
      });
      return stream;
    }, proposeEvents);
    await propCoord.saveSettings({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: "sk-perm",
      editPermission: "propose",
    });
    const propDetail = await propCoord.createComment("s1", "doc:perm-propose", {
      scopeType: "document",
      prompt: "直接帮我改写正文",
      document: { title: "P", tags: [], body: "前言\n\n原句。", docRevision: 1 },
    });
    expect(proposeEvents.some((e) => e.type === "document_edited")).toBe(false);
    expect(
      proposeEvents.some(
        (e) => e.type === "tool_end" && e.toolName === "edit_article" && e.isError,
      ),
    ).toBe(true);
    expect(propDetail.messages[1]?.text).toContain("仅允许提交建议");

    // 2a. ask mode emits edit_approval_request, pauses until approved, then edits & rebases anchor
    const askApproveEvents: any[] = [];
    const { coordinator: askCoord } = await makeCoord(({ callCount }) => {
      const stream = createAssistantMessageEventStream();
      const msg =
        callCount === 1
          ? fauxAssistantMessage(
              fauxToolCall(
                "edit_article",
                {
                  targetText: "需润色原句。",
                  replacement: "润色后的精炼句子。",
                  rationale: "提高清晰度",
                },
                { id: "tc_edit_ask_ok" },
              ),
              { stopReason: "toolUse" },
            )
          : fauxAssistantMessage([fauxText("已根据你的确认直接完成编辑。")]);
      queueMicrotask(() => {
        stream.push({ type: "start", partial: msg });
        stream.push({ type: "done", reason: msg.stopReason as any, message: msg });
        stream.end(msg);
      });
      return stream;
    }, askApproveEvents);
    await askCoord.saveSettings({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: "sk-perm",
      editPermission: "ask",
    });

    const initialAskBody = "# 标题\n\n需润色原句。\n\n尾段。";
    const turnPromise = askCoord.createComment("s1", "doc:perm-ask", {
      scopeType: "selection",
      anchor: {
        exact: "需润色原句。",
        prefix: "# 标题\n\n",
        suffix: "\n\n尾段。",
        headingPath: ["标题"],
        approxCharOffset: 6,
      },
      prompt: "直接改写这一句",
      document: { title: "Ask", tags: [], body: initialAskBody, docRevision: 1 },
    });

    // Wait for edit_approval_request event
    let reqEv: any = null;
    for (let i = 0; i < 40; i += 1) {
      reqEv = askApproveEvents.find((e) => e.type === "edit_approval_request");
      if (reqEv) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(reqEv).toBeDefined();
    expect(askApproveEvents.some((e) => e.type === "document_edited")).toBe(false);

    expect(
      askCoord.respondEditApproval(reqEv.requestId, { approved: true }),
    ).toEqual({ ok: true });
    const askDetail = await turnPromise;

    const askResolvedEv = askApproveEvents.find(
      (e) => e.type === "edit_approval_resolved",
    );
    expect(askResolvedEv?.approved).toBe(true);
    const askEditedEv = askApproveEvents.find((e) => e.type === "document_edited");
    expect(askEditedEv?.nextBody).toBe("# 标题\n\n润色后的精炼句子。\n\n尾段。");
    expect(askDetail.anchorStatus).toBe("attached");
    expect(askDetail.anchor?.exact).toBe("润色后的精炼句子。");

    // 2b. ask mode rejects when declined
    const askRejectEvents: any[] = [];
    const { coordinator: askDenyCoord } = await makeCoord(({ callCount }) => {
      const stream = createAssistantMessageEventStream();
      const msg =
        callCount === 1
          ? fauxAssistantMessage(
              fauxToolCall(
                "edit_article",
                { targetText: "原句。", replacement: "改动。", rationale: "测试拒绝" },
                { id: "tc_edit_ask_deny" },
              ),
              { stopReason: "toolUse" },
            )
          : fauxAssistantMessage([fauxText("已取消直接编辑。")]);
      queueMicrotask(() => {
        stream.push({ type: "start", partial: msg });
        stream.push({ type: "done", reason: msg.stopReason as any, message: msg });
        stream.end(msg);
      });
      return stream;
    }, askRejectEvents);
    await askDenyCoord.saveSettings({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: "sk-perm",
      editPermission: "ask",
    });
    const denyPromise = askDenyCoord.createComment("s1", "doc:perm-ask-deny", {
      scopeType: "document",
      prompt: "帮我直接改写",
      document: { title: "Deny", tags: [], body: "原句。", docRevision: 1 },
    });
    let denyReqEv: any = null;
    for (let i = 0; i < 40; i += 1) {
      denyReqEv = askRejectEvents.find((e) => e.type === "edit_approval_request");
      if (denyReqEv) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(denyReqEv).toBeDefined();
    askDenyCoord.respondEditApproval(denyReqEv.requestId, {
      approved: false,
      reason: "作者拒绝直接改写",
    });
    await denyPromise;
    expect(askRejectEvents.some((e) => e.type === "document_edited")).toBe(false);
    expect(
      askRejectEvents.find((e) => e.type === "edit_approval_resolved")?.approved,
    ).toBe(false);
    expect(
      askRejectEvents.find((e) => e.type === "tool_end" && e.toolName === "edit_article")
        ?.isError,
    ).toBe(true);

    // 3. auto mode executes multiple sequential edit_article calls seamlessly in one turn
    const autoEvents: any[] = [];
    const { coordinator: autoCoord } = await makeCoord(({ callCount }) => {
      const stream = createAssistantMessageEventStream();
      const msg =
        callCount === 1
          ? fauxAssistantMessage(
              [
                fauxToolCall(
                  "edit_article",
                  {
                    targetText: "第一句。",
                    replacement: "第一句（已优化）。",
                    rationale: "第一步",
                  },
                  { id: "tc_auto_1" },
                ),
                fauxToolCall(
                  "edit_article",
                  {
                    targetText: "第一句（已优化）。\n\n第二句。",
                    replacement: "第一句（已优化）。\n\n第二句（已优化）。",
                    rationale: "第二步基于第一步结果继续编辑",
                  },
                  { id: "tc_auto_2" },
                ),
              ],
              { stopReason: "toolUse" },
            )
          : fauxAssistantMessage([fauxText("两步编辑均已直接应用。")]);
      queueMicrotask(() => {
        stream.push({ type: "start", partial: msg });
        stream.push({ type: "done", reason: msg.stopReason as any, message: msg });
        stream.end(msg);
      });
      return stream;
    }, autoEvents);
    await autoCoord.saveSettings({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: "sk-perm",
      editPermission: "auto",
    });
    const autoDetail = await autoCoord.createComment("s1", "doc:perm-auto", {
      scopeType: "selection",
      anchor: {
        exact: "第一句。",
        prefix: "",
        suffix: "\n\n第二句。",
        headingPath: [],
        approxCharOffset: 0,
      },
      prompt: "连续优化这两句",
      document: {
        title: "Auto",
        tags: [],
        body: "第一句。\n\n第二句。",
        docRevision: 1,
      },
    });
    const autoEdits = autoEvents.filter((e) => e.type === "document_edited");
    expect(autoEdits).toHaveLength(2);
    expect(autoEdits[1]?.nextBody).toBe("第一句（已优化）。\n\n第二句（已优化）。");
    expect(autoDetail.anchorStatus).toBe("attached");
  });

  it("builds whole-block selection anchors cleanly across headings, paragraphs, blockquotes, lists, and skips empty/leaf blocks", () => {
    const schema = new Schema({
      nodes: {
        doc: { content: "block+" },
        paragraph: { group: "block", content: "text*" },
        heading: {
          group: "block",
          content: "text*",
          attrs: { level: { default: 1 } },
        },
        blockquote: { group: "block", content: "block+" },
        bullet_list: { group: "block", content: "list_item+" },
        list_item: { content: "paragraph+" },
        horizontal_rule: { group: "block" },
        text: { inline: true },
      },
    });

    const doc = schema.node("doc", null, [
      schema.node("heading", { level: 2 }, [schema.text("系统设计")]),
      schema.node("paragraph", null, [schema.text("第一段核心阐述。")]),
      schema.node("blockquote", null, [
        schema.node("paragraph", null, [schema.text("引述一句关键论断。")]),
        schema.node("paragraph", null, [schema.text("第二行补充说明。")]),
      ]),
      schema.node("bullet_list", null, [
        schema.node("list_item", null, [
          schema.node("paragraph", null, [schema.text("列表条目一")]),
        ]),
      ]),
      schema.node("paragraph", null, []),
      schema.node("horizontal_rule"),
    ]);

    const blocks: Array<{ pos: number; node: ReturnType<typeof schema.node> }> = [];
    doc.forEach((node, offset) => {
      blocks.push({ pos: offset, node });
    });

    // Heading
    const headingAnchor = buildBlockAnchorFromDoc(doc, blocks[0]!.pos, blocks[0]!.node);
    expect(headingAnchor?.exact).toBe("系统设计");
    expect(headingAnchor?.headingPath).toEqual(["系统设计"]);
    expect(headingAnchor?.suffix).toContain("第一段核心阐述。");

    // Paragraph under heading
    const paraAnchor = buildBlockAnchorFromDoc(doc, blocks[1]!.pos, blocks[1]!.node);
    expect(paraAnchor?.exact).toBe("第一段核心阐述。");
    expect(paraAnchor?.headingPath).toEqual(["系统设计"]);
    expect(paraAnchor?.prefix).toContain("系统设计");
    expect(paraAnchor?.suffix).toContain("引述一句关键论断。");

    // Multi-paragraph blockquote
    const quoteAnchor = buildBlockAnchorFromDoc(doc, blocks[2]!.pos, blocks[2]!.node);
    expect(quoteAnchor?.exact).toBe("引述一句关键论断。\n第二行补充说明。");
    expect(quoteAnchor?.headingPath).toEqual(["系统设计"]);

    // List item inside bullet_list
    const listPos = blocks[3]!.pos + 1; // first list_item position inside bullet_list
    const listItem = blocks[3]!.node.firstChild!;
    const listAnchor = buildBlockAnchorFromDoc(doc, listPos, listItem);
    expect(listAnchor?.exact).toBe("列表条目一");

    // Empty paragraph -> null
    expect(buildBlockAnchorFromDoc(doc, blocks[4]!.pos, blocks[4]!.node)).toBeNull();

    // Leaf horizontal_rule -> null
    expect(buildBlockAnchorFromDoc(doc, blocks[5]!.pos, blocks[5]!.node)).toBeNull();
  });

  it("isolates per-thread editPermission, persists updates, and updates default for subsequent new conversations", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "blog-studio-thread-perm-"));
    tempDirs.push(dir);
    const db = openAgentDatabase(":memory:");
    const settingsPath = path.join(dir, "agent-settings.json");
    const events: any[] = [];
    let mode: "text" | "edit" = "text";
    let step = 0;

    const coordinator = createWritingAgentCoordinator({
      db,
      settingsPath,
      onEvent: (ev) => events.push(ev),
      streamFn: () => {
        step += 1;
        const stream = createAssistantMessageEventStream();
        const isEditCall = mode === "edit" && step % 2 === 1;
        const msg = isEditCall
          ? fauxAssistantMessage(
              fauxToolCall(
                "edit_article",
                {
                  targetText: "原句。",
                  replacement: "改后。",
                  rationale: "直接改写",
                },
                { id: `tc_e_${step}` },
              ),
              { stopReason: "toolUse" },
            )
          : fauxAssistantMessage([fauxText("收到。")]);
        queueMicrotask(() => {
          stream.push({ type: "start", partial: msg });
          stream.push({ type: "done", reason: msg.stopReason as any, message: msg });
          stream.end(msg);
        });
        return stream;
      },
    });
    openedDbs.push({
      close: () => {
        coordinator.close();
        db.close();
      },
    });

    await coordinator.saveSettings({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: "sk-thread-perm",
      editPermission: "propose",
    });

    const baseDoc = {
      title: "Isolation",
      tags: [],
      body: "原句。",
      docRevision: 1,
    };

    // Thread A created explicitly in propose mode
    const threadA = await coordinator.createComment("s1", "doc:iso", {
      scopeType: "document",
      editPermission: "propose",
      prompt: "先聊聊整体风格",
      document: baseDoc,
    });
    // Thread B also starts in propose mode
    const threadB = await coordinator.createComment("s1", "doc:iso", {
      scopeType: "document",
      prompt: "帮我看看开头",
      document: baseDoc,
    });
    expect(threadA.editPermission).toBe("propose");
    expect(threadB.editPermission).toBe("propose");

    // Update ONLY Thread B to auto -> updates default for new threads without touching Thread A
    const updatedB = await coordinator.updateCommentPermission(
      "s1",
      "doc:iso",
      threadB.id,
      "auto",
    );
    expect(updatedB?.editPermission).toBe("auto");

    const checkA = coordinator.getComment("s1", "doc:iso", threadA.id, baseDoc.body);
    const checkB = coordinator.getComment("s1", "doc:iso", threadB.id, baseDoc.body);
    expect(checkA?.editPermission).toBe("propose");
    expect(checkB?.editPermission).toBe("auto");

    const listed = coordinator.listComments("s1", "doc:iso", baseDoc.body);
    expect(listed.find((t: any) => t.id === threadA.id)?.editPermission).toBe("propose");
    expect(listed.find((t: any) => t.id === threadB.id)?.editPermission).toBe("auto");

    // Settings default now reflects the last change ("auto")
    const publicSettings = await coordinator.getSettings();
    expect(publicSettings.editPermission).toBe("auto");

    // Reply in Thread A attempting edit_article -> MUST still be blocked ("propose")
    mode = "edit";
    step = 0;
    await coordinator.replyComment("s1", "doc:iso", {
      commentId: threadA.id,
      prompt: "直接改吧",
      document: baseDoc,
    });
    expect(
      events.some(
        (e) => e.type === "document_edited" && e.commentId === threadA.id,
      ),
    ).toBe(false);

    // Newly created Thread C without explicit permission inherits last-used default ("auto")
    step = 0;
    const threadC = await coordinator.createComment("s1", "doc:iso", {
      scopeType: "document",
      prompt: "新建一个话题直接优化",
      document: baseDoc,
    });
    expect(threadC.editPermission).toBe("auto");
    expect(
      events.some(
        (e) => e.type === "document_edited" && e.commentId === threadC.id,
      ),
    ).toBe(true);
  });

  it("migrates existing SQLite v1 comment_threads databases to v2 cleanly with edit_permission", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "blog-studio-db-v1-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "writing-agent.db");

    const v1 = new DatabaseSync(dbPath);
    v1.exec(`
      CREATE TABLE article_memories (
        scope TEXT NOT NULL, doc_key TEXT NOT NULL, version INTEGER NOT NULL,
        content_hash TEXT NOT NULL, based_on_doc_revision INTEGER NOT NULL DEFAULT 0,
        slots_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (scope, doc_key)
      );
      CREATE TABLE memory_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, doc_key TEXT NOT NULL,
        version INTEGER NOT NULL, prev_version INTEGER NOT NULL, source TEXT NOT NULL,
        source_comment_id TEXT, reason TEXT, ops_json TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE article_notes (
        id TEXT PRIMARY KEY, scope TEXT NOT NULL, doc_key TEXT NOT NULL,
        section_heading TEXT, anchor_json TEXT, text TEXT NOT NULL, source TEXT NOT NULL,
        source_comment_id TEXT, status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE comment_threads (
        id TEXT PRIMARY KEY, scope TEXT NOT NULL, doc_key TEXT NOT NULL,
        scope_type TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
        title TEXT NOT NULL DEFAULT '', anchor_json TEXT,
        anchor_status TEXT NOT NULL DEFAULT 'attached',
        injected_memory_version INTEGER NOT NULL DEFAULT 0,
        known_memory_version INTEGER NOT NULL DEFAULT 0,
        last_seen_doc_revision INTEGER NOT NULL DEFAULT 0,
        last_seen_body TEXT NOT NULL DEFAULT '',
        last_llm_call_at INTEGER, usage_json TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE session_entries (
        id TEXT PRIMARY KEY, comment_id TEXT NOT NULL, parent_id TEXT,
        seq INTEGER NOT NULL, entry_type TEXT NOT NULL, payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE edit_proposals (
        id TEXT PRIMARY KEY, comment_id TEXT NOT NULL, tool_call_id TEXT,
        base_doc_revision INTEGER NOT NULL DEFAULT 0, target_text TEXT NOT NULL,
        replacement TEXT NOT NULL, context_before TEXT, context_after TEXT,
        rationale TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      INSERT INTO comment_threads (
        id, scope, doc_key, scope_type, status, title, anchor_json, anchor_status,
        injected_memory_version, known_memory_version, last_seen_doc_revision, last_seen_body,
        last_llm_call_at, usage_json, created_at, updated_at
      ) VALUES (
        'cmt_legacy_1', 's1', 'doc:v1', 'document', 'open', '旧评论', NULL, 'attached',
        0, 0, 1, '正文', NULL, '{"turns":0,"inputTokens":0,"outputTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0}',
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
      );
      PRAGMA user_version = 1;
    `);
    v1.close();

    const db = openAgentDatabase(dbPath);
    openedDbs.push({ close: () => db.close() });

    const existing = db.getThread("s1", "doc:v1", "cmt_legacy_1");
    expect(existing?.id).toBe("cmt_legacy_1");
    expect(existing?.title).toBe("旧评论");
    expect(existing?.editPermission).toBeNull();
    expect(existing?.thinkingLevel).toBeNull();
    expect(existing?.modelProvider).toBeNull();
    expect(existing?.modelId).toBeNull();

    const updated = db.updateThread("s1", "doc:v1", "cmt_legacy_1", {
      editPermission: "ask",
      thinkingLevel: "medium",
      modelProvider: "p1",
      modelId: "m1",
    });
    expect(updated?.editPermission).toBe("ask");
    expect(updated?.thinkingLevel).toBe("medium");
    expect(updated?.modelProvider).toBe("p1");
    expect(updated?.modelId).toBe("m1");

    const verifyRaw = new DatabaseSync(dbPath);
    const uv = verifyRaw.prepare("PRAGMA user_version").get() as {
      user_version: number;
    };
    const cols = verifyRaw
      .prepare("PRAGMA table_info(comment_threads)")
      .all() as Array<{ name: string }>;
    const propCols = verifyRaw
      .prepare("PRAGMA table_info(edit_proposals)")
      .all() as Array<{ name: string }>;
    verifyRaw.close();
    expect(uv.user_version).toBe(5);
    expect(cols.some((c) => c.name === "edit_permission")).toBe(true);
    expect(cols.some((c) => c.name === "thinking_level")).toBe(true);
    expect(cols.some((c) => c.name === "model_provider")).toBe(true);
    expect(cols.some((c) => c.name === "model_source")).toBe(true);
    expect(cols.some((c) => c.name === "model_id")).toBe(true);
    expect(propCols.some((c) => c.name === "bibtex")).toBe(true);
  });

  it("migrates SQLite v2 comment_threads to v4 and isolates per-thread thinkingLevel & local Pi model with last-manual-setting inheritance", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "blog-studio-pi-iso-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "writing-agent-v2.db");
    const piDir = path.join(dir, "pi-agent");
    const settingsPath = path.join(dir, "agent-settings.json");

    // 1. Verify v2 -> v4 migration preserves edit_permission and adds thinking_level + model columns
    const v2 = new DatabaseSync(dbPath);
    v2.exec(`
      CREATE TABLE article_memories (
        scope TEXT NOT NULL, doc_key TEXT NOT NULL, version INTEGER NOT NULL,
        content_hash TEXT NOT NULL, based_on_doc_revision INTEGER NOT NULL DEFAULT 0,
        slots_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (scope, doc_key)
      );
      CREATE TABLE memory_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, doc_key TEXT NOT NULL,
        version INTEGER NOT NULL, prev_version INTEGER NOT NULL, source TEXT NOT NULL,
        source_comment_id TEXT, reason TEXT, ops_json TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE article_notes (
        id TEXT PRIMARY KEY, scope TEXT NOT NULL, doc_key TEXT NOT NULL,
        section_heading TEXT, anchor_json TEXT, text TEXT NOT NULL, source TEXT NOT NULL,
        source_comment_id TEXT, status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE comment_threads (
        id TEXT PRIMARY KEY, scope TEXT NOT NULL, doc_key TEXT NOT NULL,
        scope_type TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
        title TEXT NOT NULL DEFAULT '', anchor_json TEXT,
        anchor_status TEXT NOT NULL DEFAULT 'attached',
        edit_permission TEXT,
        injected_memory_version INTEGER NOT NULL DEFAULT 0,
        known_memory_version INTEGER NOT NULL DEFAULT 0,
        last_seen_doc_revision INTEGER NOT NULL DEFAULT 0,
        last_seen_body TEXT NOT NULL DEFAULT '',
        last_llm_call_at INTEGER, usage_json TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE session_entries (
        id TEXT PRIMARY KEY, comment_id TEXT NOT NULL, parent_id TEXT,
        seq INTEGER NOT NULL, entry_type TEXT NOT NULL, payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE edit_proposals (
        id TEXT PRIMARY KEY, comment_id TEXT NOT NULL, tool_call_id TEXT,
        base_doc_revision INTEGER NOT NULL DEFAULT 0, target_text TEXT NOT NULL,
        replacement TEXT NOT NULL, context_before TEXT, context_after TEXT,
        rationale TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      INSERT INTO comment_threads (
        id, scope, doc_key, scope_type, status, title, anchor_json, anchor_status,
        edit_permission, injected_memory_version, known_memory_version,
        last_seen_doc_revision, last_seen_body, last_llm_call_at, usage_json,
        created_at, updated_at
      ) VALUES (
        'cmt_v2_legacy', 's1', 'doc:v2', 'document', 'open', 'v2评论', NULL, 'attached',
        'ask', 0, 0, 1, '正文', NULL,
        '{"turns":0,"inputTokens":0,"outputTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0}',
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
      );
      PRAGMA user_version = 2;
    `);
    v2.close();

    const db = openAgentDatabase(dbPath);
    const migrated = db.getThread("s1", "doc:v2", "cmt_v2_legacy");
    expect(migrated?.editPermission).toBe("ask");
    expect(migrated?.thinkingLevel).toBeNull();
    expect(migrated?.modelProvider).toBeNull();
    expect(migrated?.modelId).toBeNull();

    // 2. Setup local Pi config with 2 providers and reasoning-capable models
    await mkdir(piDir, { recursive: true });
    await writeFile(
      path.join(piDir, "models.json"),
      JSON.stringify({
        providers: {
          p1: {
            name: "Provider One",
            baseUrl: "https://p1.example.com/v1",
            api: "openai-completions",
            apiKey: "sk-p1-test",
            models: [{ id: "m1", name: "Model One", reasoning: true }],
          },
          p2: {
            name: "Provider Two",
            baseUrl: "https://p2.example.com/v1",
            api: "openai-completions",
            apiKey: "sk-p2-test",
            models: [{ id: "m2", name: "Model Two", reasoning: true }],
          },
        },
      }),
    );

    const calls: Array<{
      modelId: string;
      provider: string;
      reasoning?: string;
    }> = [];
    const coordinator = createWritingAgentCoordinator({
      db,
      settingsPath,
      piAgentDir: piDir,
      streamFn: (model, _context, opts) => {
        calls.push({
          modelId: model.id,
          provider: model.provider,
          reasoning: opts?.reasoning,
        });
        const stream = createAssistantMessageEventStream();
        const msg = fauxAssistantMessage([fauxText("收到。")], {
          model: model.id,
          provider: model.provider,
        });
        queueMicrotask(() => {
          stream.push({ type: "start", partial: msg });
          stream.push({ type: "done", reason: "stop", message: msg });
          stream.end(msg);
        });
        return stream;
      },
    });
    openedDbs.push({
      close: () => {
        coordinator.close();
        db.close();
      },
    });

    await coordinator.saveSettings({
      source: "pi",
      piProvider: "p1",
      piModel: "m1",
      thinkingLevel: "low",
      editPermission: "propose",
    });

    const doc = {
      title: "Pi Isolation",
      tags: [],
      body: "测试正文。",
      docRevision: 1,
    };

    // Thread A inherits initial manual defaults (p1/m1, low, propose)
    const threadA = await coordinator.createComment("s1", "doc:pi-iso", {
      scopeType: "document",
      prompt: "先聊聊",
      document: doc,
    });
    expect(threadA.modelProvider).toBe("p1");
    expect(threadA.modelId).toBe("m1");
    expect(threadA.thinkingLevel).toBe("low");
    expect(threadA.editPermission).toBe("propose");
    expect(calls[0]).toEqual({
      modelId: "m1",
      provider: "p1",
      reasoning: "low",
    });

    // Thread B starts with p1/m1, then user manually changes Thread B to p2/m2 + high + auto
    const threadB = await coordinator.createComment("s1", "doc:pi-iso", {
      scopeType: "document",
      prompt: "第二个评论",
      document: doc,
    });
    const updatedB = await coordinator.updateCommentSettings(
      "s1",
      "doc:pi-iso",
      threadB.id,
      {
        editPermission: "auto",
        thinkingLevel: "high",
        modelProvider: "p2",
        modelId: "m2",
      },
    );
    expect(updatedB?.editPermission).toBe("auto");
    expect(updatedB?.thinkingLevel).toBe("high");
    expect(updatedB?.modelProvider).toBe("p2");
    expect(updatedB?.modelId).toBe("m2");

    // Global defaults reflect last manual update; Thread A stays untouched
    const settingsAfterB = await coordinator.getSettings();
    expect(settingsAfterB.editPermission).toBe("auto");
    expect(settingsAfterB.thinkingLevel).toBe("high");
    expect(settingsAfterB.piProvider).toBe("p2");
    expect(settingsAfterB.piModel).toBe("m2");

    const checkA = coordinator.getComment("s1", "doc:pi-iso", threadA.id, doc.body);
    expect(checkA?.modelProvider).toBe("p1");
    expect(checkA?.modelId).toBe("m1");
    expect(checkA?.thinkingLevel).toBe("low");
    expect(checkA?.editPermission).toBe("propose");

    // Reply in Thread A -> runs with Thread A's own p1/m1 + low, and MUST NOT overwrite global defaults!
    const callIdxBeforeReplyA = calls.length;
    await coordinator.replyComment("s1", "doc:pi-iso", {
      commentId: threadA.id,
      prompt: "继续在A里讨论",
      document: doc,
    });
    expect(calls[callIdxBeforeReplyA]).toEqual({
      modelId: "m1",
      provider: "p1",
      reasoning: "low",
    });
    const settingsAfterTriggerA = await coordinator.getSettings();
    expect(settingsAfterTriggerA.piProvider).toBe("p2");
    expect(settingsAfterTriggerA.piModel).toBe("m2");
    expect(settingsAfterTriggerA.thinkingLevel).toBe("high");
    expect(settingsAfterTriggerA.editPermission).toBe("auto");

    // Brand-new Thread C inherits the last MANUAL setting (p2/m2, high, auto), NOT Thread A (which triggered last)
    const callIdxBeforeC = calls.length;
    const threadC = await coordinator.createComment("s1", "doc:pi-iso", {
      scopeType: "document",
      prompt: "新建评论C",
      document: doc,
    });
    expect(threadC.modelProvider).toBe("p2");
    expect(threadC.modelId).toBe("m2");
    expect(threadC.thinkingLevel).toBe("high");
    expect(threadC.editPermission).toBe("auto");
    expect(calls[callIdxBeforeC]).toEqual({
      modelId: "m2",
      provider: "p2",
      reasoning: "high",
    });
  });

  it("migrates v3 pi_provider/pi_model columns to v4 model columns tagged as local Pi", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "blog-studio-db-v3-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "writing-agent-v3.db");
    const seed = openAgentDatabase(dbPath);
    seed.close();
    // Rewind the freshly created v4 table to the v3 column layout
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      ALTER TABLE comment_threads DROP COLUMN model_source;
      ALTER TABLE comment_threads RENAME COLUMN model_provider TO pi_provider;
      ALTER TABLE comment_threads RENAME COLUMN model_id TO pi_model;
      INSERT INTO comment_threads (
        id, scope, doc_key, scope_type, status, title, anchor_json, anchor_status,
        edit_permission, thinking_level, pi_provider, pi_model,
        injected_memory_version, known_memory_version, last_seen_doc_revision,
        last_seen_body, last_llm_call_at, usage_json, created_at, updated_at
      ) VALUES (
        'cmt_v3', 's1', 'doc:v3', 'document', 'open', 'v3', NULL, 'attached',
        'auto', 'high', 'p1', 'm1', 0, 0, 1, '正文', NULL,
        '{"turns":0,"inputTokens":0,"outputTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0}',
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
      );
      PRAGMA user_version = 3;
    `);
    raw.close();

    const db = openAgentDatabase(dbPath);
    openedDbs.push({ close: () => db.close() });
    const migrated = db.getThread("s1", "doc:v3", "cmt_v3");
    expect(migrated?.modelSource).toBe("pi");
    expect(migrated?.modelProvider).toBe("p1");
    expect(migrated?.modelId).toBe("m1");
    expect(migrated?.thinkingLevel).toBe("high");
  });

  it("isolates per-thread models for App vendors and inherits only the last manual pick", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "blog-studio-app-iso-"));
    tempDirs.push(dir);
    const db = openAgentDatabase(":memory:");
    const settingsPath = path.join(dir, "agent-settings.json");
    const seenModels: string[] = [];
    const coordinator = createWritingAgentCoordinator({
      db,
      settingsPath,
      piAgentDir: path.join(dir, ".pi"),
      streamFn: (model) => {
        seenModels.push(model.id);
        const stream = createAssistantMessageEventStream();
        const msg = fauxAssistantMessage([fauxText("好。")]);
        queueMicrotask(() => {
          stream.push({ type: "start", partial: msg });
          stream.push({ type: "done", reason: "stop", message: msg });
          stream.end(msg);
        });
        return stream;
      },
    });
    openedDbs.push({
      close: () => {
        coordinator.close();
        db.close();
      },
    });

    await coordinator.saveSettings({
      source: "app",
      provider: "openai-compatible",
      baseUrl: "https://relay.example/v1",
      apiKey: "sk-relay",
      models: ["writer-a", "writer-b"],
      model: "writer-a",
    });
    const doc = { title: "T", tags: [], body: "正文。", docRevision: 1 };

    const threadA = await coordinator.createComment("s1", "doc:app", {
      scopeType: "document",
      prompt: "A",
      document: doc,
    });
    expect(threadA.modelSource).toBe("app");
    expect(threadA.modelProvider).toBe("openai-compatible");
    expect(threadA.modelId).toBe("writer-a");
    expect(seenModels.at(-1)).toBe("writer-a");

    // Composer can pick a model explicitly for a new thread without changing defaults
    const threadB = await coordinator.createComment("s1", "doc:app", {
      scopeType: "document",
      prompt: "B",
      modelProvider: "openai-compatible",
      modelId: "writer-b",
      document: doc,
    });
    expect(threadB.modelId).toBe("writer-b");
    expect(seenModels.at(-1)).toBe("writer-b");
    expect((await coordinator.getSettings()).model).toBe("writer-a");

    // Manual switch on Thread A updates A and the global default only
    await coordinator.updateCommentSettings("s1", "doc:app", threadA.id, {
      modelProvider: "openai-compatible",
      modelId: "writer-b",
    });
    const afterManual = await coordinator.getSettings();
    expect(afterManual.model).toBe("writer-b");
    expect(afterManual.models).toEqual(["writer-a", "writer-b"]);

    // Pin Thread B back to writer-a manually, then trigger Thread A: defaults follow the manual pick
    await coordinator.updateCommentSettings("s1", "doc:app", threadB.id, {
      modelProvider: "openai-compatible",
      modelId: "writer-a",
    });
    await coordinator.replyComment("s1", "doc:app", {
      commentId: threadA.id,
      prompt: "继续",
      document: doc,
    });
    expect(seenModels.at(-1)).toBe("writer-b");
    expect((await coordinator.getSettings()).model).toBe("writer-a");

    const threadC = await coordinator.createComment("s1", "doc:app", {
      scopeType: "document",
      prompt: "C",
      document: doc,
    });
    expect(threadC.modelId).toBe("writer-a");
    expect(seenModels.at(-1)).toBe("writer-a");
  });

  it("matches and rebases ProseMirror selection anchors over Markdown links, titles, nested parens, escapes, lists, and short formatted spans", () => {
    const md = [
      "引言段落：包含 **孤独** 的讨论。",
      "",
      "- 列表项一：详见 [Blog Studio](https://github.com/mxr612/blog-studio \"开源仓库\") 与 [Wiki_(2)](https://example.com/a_(b))。",
      "",
      "于是我把原来耦合在个人博客里的发布工具抽离、重写、开源，做成了现在的 [Blog Studio](https://github.com/mxr612/blog-studio)（目前已经迭代到 v2.0.0）。",
      "",
      "关于 [**Blog Studio**](https://github.com/mxr612/blog-studio) 的 `inline` 与 Skill\\&Cli 说明。",
    ].join("\n");

    const linkedSentence = resolveAnchorInMarkdown(md, {
      exact:
        "于是我把原来耦合在个人博客里的发布工具抽离、重写、开源，做成了现在的 Blog Studio（目前已经迭代到 v2.0.0）。",
      approxCharOffset: 100,
    });
    expect(linkedSentence.status).toBe("attached");
    expect(linkedSentence.matchedText).toContain("[Blog Studio](https://github.com/mxr612/blog-studio)");

    const listAndTitledLink = resolveAnchorInMarkdown(md, {
      exact: "列表项一：详见 Blog Studio 与 Wiki_(2)。",
      approxCharOffset: 25,
    });
    expect(listAndTitledLink.status).toBe("attached");
    expect(listAndTitledLink.matchedText).toContain("[Wiki_(2)](https://example.com/a_(b))");

    const formattedAndEscaped = resolveAnchorInMarkdown(md, {
      exact: "关于 Blog Studio 的 inline 与 Skill&Cli 说明。",
      approxCharOffset: 210,
    });
    expect(formattedAndEscaped.status).toBe("attached");
    expect(formattedAndEscaped.matchedText).toContain("[**Blog Studio**](https://github.com/mxr612/blog-studio)");

    const shortBold = resolveAnchorInMarkdown(md, {
      exact: "孤独",
      prefix: "包含 ",
      suffix: " 的讨论。",
      approxCharOffset: 7,
    });
    expect(shortBold.status).toBe("attached");
    expect(shortBold.matchedText).toBe("孤独");

    const endsAtLink = resolveAnchorInMarkdown(md, {
      exact: "做成了现在的 Blog Studio",
      approxCharOffset: 150,
    });
    expect(endsAtLink.status).toBe("attached");
    expect(endsAtLink.matchedText).toBe("做成了现在的 [Blog Studio](https://github.com/mxr612/blog-studio)");

    const oldSnippet = "做成了现在的 [Blog Studio](https://github.com/mxr612/blog-studio)（目前已经迭代到 v2.0.0）。";
    const newSnippet = "做成了现在的 [Blog Studio](https://github.com/mxr612/blog-studio)（目前已经迭代到 v2.1.0）。";
    const startOffset = md.indexOf(oldSnippet);
    const nextMd = `${md.slice(0, startOffset)}${newSnippet}${md.slice(startOffset + oldSnippet.length)}`;
    const rebased = rebaseAnchorForMarkdownEdit(
      md,
      nextMd,
      {
        startOffset,
        endOffset: startOffset + oldSnippet.length,
        replacement: newSnippet,
      },
      {
        exact:
          "于是我把原来耦合在个人博客里的发布工具抽离、重写、开源，做成了现在的 Blog Studio（目前已经迭代到 v2.0.0）。",
        approxCharOffset: 100,
      },
    );
    expect(rebased.status).toBe("attached");
    expect(rebased.changed).toBe(true);
    expect(rebased.anchor?.exact).toContain("v2.1.0");
    expect(resolveAnchorInMarkdown(nextMd, rebased.anchor).status).toBe("attached");

    expect(
      stripMarkdownForAnchorMatch(
        '- [x] 关于 [Blog Studio](https://github.com/mxr612/blog-studio "Title") 的 `inline` 与 Skill\\&Cli \\*说明\\*',
      ),
    ).toBe("关于 Blog Studio 的 inline 与 Skill&Cli *说明*");
  });

  it("locates code blocks, builds aggregated anchor widgets + node highlights, and resolves fenced code anchors", () => {
    const schema = new Schema({
      nodes: {
        doc: { content: "block+" },
        paragraph: { group: "block", content: "text*" },
        code_block: { group: "block", code: true, content: "text*" },
        text: { inline: true },
      },
    });
    const pNode = schema.node("paragraph", null, schema.text("前文段落。"));
    const cbNode = schema.node(
      "code_block",
      null,
      schema.text("const a = 1;\nconst b = 2;"),
    );
    const doc = schema.node("doc", null, [pNode, cbNode]);

    const codeBlockPos = pNode.nodeSize;
    const codeBlockEnd = codeBlockPos + cbNode.nodeSize;

    const enclosing = findEnclosingCodeBlock(doc, codeBlockPos + 3);
    expect(enclosing?.pos).toBe(codeBlockPos);
    expect(enclosing?.node.type.name).toBe("code_block");
    expect(findEnclosingCodeBlock(doc, 2)).toBeNull();

    expect(
      findCodeBlocksInRange(doc, 2, codeBlockPos + 6).map((c) => c.pos),
    ).toEqual([codeBlockPos]);

    // Single comment inside code_block emits a widget anchor + node decoration
    const singleDecos = buildCommentDecorations(
      doc,
      [{ id: "cmt_1", range: { from: codeBlockPos + 1, to: codeBlockPos + 12 } }],
      null,
    );
    const singleWidgets = singleDecos.filter(
      (d) => d.spec?.key === "studio-code-anchor:cmt_1",
    );
    expect(singleWidgets).toHaveLength(1);
    expect(singleWidgets[0]?.from).toBe(codeBlockPos);

    const singleNodeDecos = singleDecos.filter(
      (d) =>
        (d as unknown as { type?: { attrs?: Record<string, string> } }).type
          ?.attrs?.["data-code-comment-ids"] !== undefined,
    );
    expect(singleNodeDecos).toHaveLength(1);
    expect(singleNodeDecos[0]?.from).toBe(codeBlockPos);
    expect(singleNodeDecos[0]?.to).toBe(codeBlockEnd);
    expect(
      (singleNodeDecos[0] as unknown as { type: { attrs: Record<string, string> } })
        .type.attrs,
    ).toMatchObject({
      class: "studio-code-block-comment-highlight",
      "data-code-comment-ids": "cmt_1",
    });

    // Two comments in the same code_block + one active + one paragraph comment
    const multiDecos = buildCommentDecorations(
      doc,
      [
        { id: "cmt_1", range: { from: codeBlockPos + 1, to: codeBlockPos + 12 } },
        {
          id: "cmt_2",
          range: { from: codeBlockPos + 14, to: codeBlockEnd - 1 },
        },
        { id: "cmt_p", range: { from: 1, to: 5 } },
      ],
      "cmt_2",
    );
    expect(
      multiDecos.some((d) => d.spec?.key === "studio-code-anchor:cmt_1"),
    ).toBe(true);
    expect(
      multiDecos.some((d) => d.spec?.key === "studio-code-anchor:cmt_2"),
    ).toBe(true);

    const mergedNodeDecos = multiDecos.filter(
      (d) =>
        (d as unknown as { type?: { attrs?: Record<string, string> } }).type
          ?.attrs?.["data-code-comment-ids"] !== undefined,
    );
    expect(mergedNodeDecos).toHaveLength(1);
    expect(
      (mergedNodeDecos[0] as unknown as { type: { attrs: Record<string, string> } })
        .type.attrs,
    ).toMatchObject({
      class: "studio-code-block-comment-highlight is-active",
      "data-code-comment-ids": "cmt_1 cmt_2",
    });

    const inlineParaDecos = multiDecos.filter(
      (d) =>
        (d as unknown as { type?: { attrs?: Record<string, string> } }).type
          ?.attrs?.["data-comment-id"] === "cmt_p",
    );
    expect(inlineParaDecos).toHaveLength(1);
    expect(
      multiDecos.some((d) => d.spec?.key === "studio-code-anchor:cmt_p"),
    ).toBe(false);

    // Strip fenced delimiters & resolve/rebase fenced code anchor
    expect(
      stripMarkdownForAnchorMatch("```ts\nconst a = 1;\nconst b = 2;\n```"),
    ).toBe("const a = 1; const b = 2;");

    const md = "前文段落。\n\n```ts\nconst a = 1;\nconst b = 2;\n```";
    const resolved = resolveAnchorInMarkdown(md, {
      exact: "const a = 1;\nconst b = 2;",
      approxCharOffset: 6,
    });
    expect(resolved.status).toBe("attached");
    const editStart = md.indexOf("const b = 2;");
    const nextMd = `${md.slice(0, editStart)}const b = 3;\n\`\`\``;
    const rebased = rebaseAnchorForMarkdownEdit(
      md,
      nextMd,
      {
        startOffset: editStart,
        endOffset: editStart + "const b = 2;".length,
        replacement: "const b = 3;",
      },
      { exact: "const a = 1;\nconst b = 2;", approxCharOffset: 6 },
    );
    expect(rebased.status).toBe("attached");
    expect(stripMarkdownForAnchorMatch(rebased.anchor?.exact ?? "")).toBe(
      "const a = 1; const b = 3;",
    );
    expect(resolveAnchorInMarkdown(nextMd, rebased.anchor).status).toBe(
      "attached",
    );
  });
});
