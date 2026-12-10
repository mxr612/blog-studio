import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createAssistantMessageEventStream,
  fauxAssistantMessage,
  fauxThinking,
  fauxToolCall,
  fauxText,
  type AssistantMessage,
} from "@mariozechner/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildDisplayMessages,
  createWritingAgentCoordinator,
  summarizeToolArgs,
  summarizeToolResult,
} from "../electron/agent/coordinator.mjs";
import { openAgentDatabase } from "../electron/agent/db.mjs";
import { renderAgentMarkdown } from "../src/utils/agent-markdown";
import { computeAnchoredCommentLayout } from "../src/utils/comment-layout";
import { stepTypewriterLength } from "../src/utils/typewriter";

const tempDirs: string[] = [];
const cleanups: Array<() => void> = [];

afterEach(async () => {
  while (cleanups.length > 0) cleanups.pop()?.();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("agent markdown rendering, typewriter pacing & rich conversation blocks", () => {
  it("safely escapes XSS, blocks unsafe links, and renders markdown + streaming code fences + caret", () => {
    const html = renderAgentMarkdown(
      [
        "## 修改建议",
        "",
        "支持 **加粗**、*斜体*、~~删除~~、`行内代码` 与引用 [@vaswani2017]。",
        "",
        "- 列表项 [安全链接](https://example.com)",
        "- 危险链接 [XSS](javascript:alert(1))",
        "",
        "<script>alert('xss')</script>",
        "",
        "```ts",
        "const x = '<tag>';",
        "```",
      ].join("\n"),
    );

    expect(html).toContain("<h2>修改建议</h2>");
    expect(html).toContain("<strong>加粗</strong>");
    expect(html).toContain("<em>斜体</em>");
    expect(html).toContain("<del>删除</del>");
    expect(html).toContain("<code>行内代码</code>");
    expect(html).toContain('<span class="agent-cite-chip">[@vaswani2017]</span>');
    expect(html).toContain('href="https://example.com"');
    expect(html).not.toContain("javascript:alert");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(&#39;xss&#39;)&lt;/script&gt;");
    expect(html).toContain('class="agent-code-copy"');
    expect(html).toContain("&lt;tag&gt;");

    // Streaming unclosed code fence + caret places caret inside <code>
    const streamingCode = renderAgentMarkdown("```python\nprint(1)", {
      streaming: true,
      caret: true,
    });
    expect(streamingCode).toContain('<pre class="agent-code-pre"><code>print(1)<span class="agent-typing-caret"');

    // Streaming paragraph places caret inside <p> before </p>
    const streamingPara = renderAgentMarkdown("正在输入内容", {
      streaming: true,
      caret: true,
    });
    expect(streamingPara).toBe(
      '<p>正在输入内容<span class="agent-typing-caret" aria-hidden="true"></span></p>',
    );
  });

  it("handles every streaming prefix safely without hanging or OOM on headings and long unclosed links", () => {
    expect(
      renderAgentMarkdown("# ", { streaming: true, caret: true }),
    ).toContain("agent-typing-caret");
    expect(
      renderAgentMarkdown("## ", { streaming: true, caret: true }),
    ).toContain("agent-typing-caret");

    const sample = [
      "# 一级标题",
      "",
      "## 二级标题",
      "### 三级标题",
      "#### 四级标题",
      "##### 五级标题",
      "###### 六级标题",
      "",
      `包含长链接 [ref](https://example.com/${"a".repeat(60)}) 和文献 [@smith2024; @lee2025]。`,
      "",
      "> 引用段落",
      "",
      "- 列表 A",
      "1. 列表 B",
      "",
      "---",
      "",
      "```ts",
      "const ok = true;",
      "```",
    ].join("\n");

    const startMs = Date.now();
    for (let len = 0; len <= sample.length; len += 1) {
      const html = renderAgentMarkdown(sample.slice(0, len), {
        streaming: true,
        caret: true,
      });
      expect(typeof html).toBe("string");
      expect(html.length).toBeGreaterThan(0);
    }
    expect(Date.now() - startMs).toBeLessThan(500);
  });

  it("renders GFM markdown tables cleanly with alignments, inline formatting, escaped pipes, safe <br>, and streaming caret placement", () => {
    const html = renderAgentMarkdown(
      [
        "对比说明：",
        "| 能力项 | 状态 | 备注 | 耗时 |",
        "| :--- | :---: | --- | ---: |",
        "| **代码分析** | 支持 | 含 `a | b` 与 x \\| y | 12ms |",
        "| 换行测试 | OK | 第一行<br>第二行 `<br>` <script>alert(1)</script> | 34ms |",
        "",
        "只有管道符 | 没有分隔行",
        "",
        "---",
      ].join("\n"),
    );

    expect(html).toContain("<p>对比说明：</p>");
    expect(html).toContain('<div class="agent-table-wrap"><table class="agent-table">');
    expect(html).toContain('<th class="align-left">能力项</th>');
    expect(html).toContain('<th class="align-center">状态</th>');
    expect(html).toContain("<th>备注</th>");
    expect(html).toContain('<th class="align-right">耗时</th>');
    expect(html).toContain("<strong>代码分析</strong>");
    expect(html).toContain("含 <code>a | b</code> 与 x | y");
    expect(html).toContain("第一行<br />第二行 <code>&lt;br&gt;</code> &lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain('<td class="align-right">34ms</td>');
    expect(html).toContain("<p>只有管道符 | 没有分隔行</p>");
    expect(html).toContain("<hr />");

    // Streaming table prefixes keep caret inside the last cell & pad partial rows
    const headerAndDelim = "| A | B |\n| --- | --- |";
    const headerOnlyHtml = renderAgentMarkdown(headerAndDelim, {
      streaming: true,
      caret: true,
    });
    expect(headerOnlyHtml).toContain(
      `<th>B<span class="agent-typing-caret" aria-hidden="true"></span></th></tr></thead></table></div>`,
    );

    const partialRowHtml = renderAgentMarkdown(`${headerAndDelim}\n| val1 |`, {
      streaming: true,
      caret: true,
    });
    expect(partialRowHtml).toContain(
      `<td>val1</td><td><span class="agent-typing-caret" aria-hidden="true"></span></td></tr></tbody></table></div>`,
    );

    const streamingTable = [
      "| 列1 | 列2 |",
      "| :--- | ---: |",
      "| `code | x` | 100 |",
      "| 常规 | 200 |",
    ].join("\n");
    const startMs = Date.now();
    for (let len = 0; len <= streamingTable.length; len += 1) {
      const prefixHtml = renderAgentMarkdown(streamingTable.slice(0, len), {
        streaming: true,
        caret: true,
      });
      expect(prefixHtml.length).toBeGreaterThan(0);
    }
    expect(Date.now() - startMs).toBeLessThan(200);
  });

  it("advances typewriter length smoothly for small trickles and catches up on large bursts", () => {
    expect(stepTypewriterLength(0, 0)).toBe(0);
    expect(stepTypewriterLength(0, 3)).toBe(1);
    expect(stepTypewriterLength(0, 10)).toBe(2);
    expect(stepTypewriterLength(0, 60)).toBe(10);
    expect(stepTypewriterLength(0, 150)).toBe(50);

    let len = 0;
    const target = 240;
    let steps = 0;
    while (len < target && steps < 100) {
      len = stepTypewriterLength(len, target);
      steps += 1;
    }
    expect(len).toBe(target);
    expect(steps).toBeLessThan(40);
  });

  it("emits rich streaming events (comment_created, thinking_delta, tool_start/end summaries) and preserves interleaved blocks while hiding internal tools", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "blog-studio-agent-render-"));
    tempDirs.push(dir);
    const db = openAgentDatabase(":memory:");
    const settingsPath = path.join(dir, "agent-settings.json");
    const events: any[] = [];

    let callCount = 0;
    const coordinator = createWritingAgentCoordinator({
      db,
      settingsPath,
      onEvent: (ev) => events.push(ev),
      streamFn: () => {
        callCount += 1;
        const stream = createAssistantMessageEventStream();
        if (callCount === 1) {
          const msg: AssistantMessage = {
            ...fauxAssistantMessage([
              fauxThinking("先查一下架构章节和全局语气"),
              fauxToolCall("read_article", { sectionHeading: "系统架构" }, { id: "tc_read" }),
              fauxToolCall(
                "update_memory",
                {
                  ops: [{ op: "upsert_item", slot: "toneAndStyleRules", text: "保持简洁" }],
                  reason: "user pref",
                },
                { id: "tc_mem" },
              ),
            ], { stopReason: "toolUse" }),
          };
          queueMicrotask(() => {
            stream.push({ type: "start", partial: msg });
            stream.push({
              type: "thinking_delta",
              contentIndex: 0,
              delta: "先查一下架构章节",
              partial: msg,
            });
            stream.push({ type: "done", reason: "toolUse", message: msg });
            stream.end(msg);
          });
        } else if (callCount === 2) {
          const msg = fauxAssistantMessage(
            fauxToolCall(
              "propose_edit",
              {
                targetText: "旧表述。",
                replacement: "更清晰的表达。",
                rationale: "提高可读性",
              },
              { id: "tc_prop" },
            ),
            { stopReason: "toolUse" },
          );
          queueMicrotask(() => {
            stream.push({ type: "start", partial: msg });
            stream.push({ type: "done", reason: "toolUse", message: msg });
            stream.end(msg);
          });
        } else {
          const msg = fauxAssistantMessage([
            fauxText("我已经阅读并提交了修改建议。"),
          ]);
          queueMicrotask(() => {
            stream.push({ type: "start", partial: msg });
            stream.push({
              type: "text_delta",
              contentIndex: 0,
              delta: "我已经阅读并提交了修改建议。",
              partial: msg,
            });
            stream.push({ type: "done", reason: "stop", message: msg });
            stream.end(msg);
          });
        }
        return stream;
      },
    });
    cleanups.push(() => {
      coordinator.close();
      db.close();
    });

    await coordinator.saveSettings({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: "sk-render-test",
    });

    const detail = await coordinator.createComment("s1", "doc:render", {
      scopeType: "document",
      clientRequestId: "req_abc",
      prompt: "帮我优化系统架构这一节",
      document: {
        title: "Render Test",
        tags: [],
        body: "# 标题\n\n## 系统架构\n\n旧表述。",
        docRevision: 1,
      },
    });

    // Verify rich streaming events
    const createdEvt = events.find((e) => e.type === "comment_created");
    expect(createdEvt?.clientRequestId).toBe("req_abc");
    expect(events.some((e) => e.type === "thinking_delta")).toBe(true);

    const toolStarts = events.filter((e) => e.type === "tool_start");
    expect(toolStarts.map((e) => e.toolName)).toEqual([
      "read_article",
      "propose_edit",
    ]);
    expect(toolStarts[0]?.argSummary).toBe("章节「系统架构」");
    expect(toolStarts.some((e) => e.toolName === "update_memory")).toBe(false);

    const toolEnds = events.filter((e) => e.type === "tool_end");
    expect(toolEnds[0]?.resultSummary).toContain("已读 L3–L5");
    expect(toolEnds[0]?.resultPreview).toContain("旧表述");
    expect(toolEnds[1]?.resultSummary).toBe("已生成卡片");

    // Verify persisted blocks order & transparency
    const assistantMsg = detail.messages.find((m: any) => m.role === "assistant");
    expect(assistantMsg).toBeDefined();
    expect(assistantMsg.blocks.map((b: any) => b.type)).toEqual([
      "thinking",
      "tool",
      "tool",
      "proposal",
      "text",
    ]);
    const toolBlocks = assistantMsg.blocks.filter((b: any) => b.type === "tool");
    expect(toolBlocks.map((b: any) => b.name)).toEqual([
      "read_article",
      "propose_edit",
    ]);
    expect(toolBlocks[0]?.resultPreview).toContain("旧表述");

    // Verify turn_end & returned detail clear isStreaming after createComment
    expect(detail.isStreaming).toBe(false);
    const createTurnEnd = events.find((e) => e.type === "turn_end");
    expect(createTurnEnd?.thread?.isStreaming).toBe(false);
    expect(coordinator.listComments("s1", "doc:render")[0]?.isStreaming).toBe(
      false,
    );

    const replyDetail = await coordinator.replyComment("s1", "doc:render", {
      commentId: detail.id,
      prompt: "再帮忙润色一下结尾。",
      document: {
        title: "Render Test",
        tags: [],
        body: "# 标题\n\n## 系统架构\n\n旧表述。",
        docRevision: 1,
      },
    });
    expect(replyDetail.isStreaming).toBe(false);
    const allTurnEnds = events.filter((e) => e.type === "turn_end");
    expect(allTurnEnds[allTurnEnds.length - 1]?.thread?.isStreaming).toBe(
      false,
    );
    expect(coordinator.listComments("s1", "doc:render")[0]?.isStreaming).toBe(
      false,
    );

    // Direct helper checks
    expect(summarizeToolArgs("search_article", { query: "缓存" })).toBe("「缓存」");
    expect(
      summarizeToolResult(
        "search_article",
        { content: [{ type: "text", text: "1 match" }], details: { matchCount: 3 } },
        false,
      ).summary,
    ).toBe("3 处匹配");
    expect(buildDisplayMessages([], []).length).toBe(0);
  });

  it("computes collision-avoiding anchor offsets with top full-document cards and active card priority", () => {
    expect(computeAnchoredCommentLayout([], { minTop: 4, gap: 12 })).toEqual({
      tops: {},
      totalHeight: 4,
    });

    // Non-colliding: document card sits at minTop (0->4), selection cards align cleanly
    const spaced = computeAnchoredCommentLayout(
      [
        { id: "doc1", desiredTop: 0, height: 80 },
        { id: "sel1", desiredTop: 140, height: 90 },
        { id: "sel2", desiredTop: 300, height: 80 },
      ],
      { minTop: 4, gap: 12 },
    );
    expect(spaced.tops).toEqual({ doc1: 4, sel1: 140, sel2: 300 });
    expect(spaced.totalHeight).toBe(392);

    // Colliding without priority: cards cascade downward with gap
    const stacked = computeAnchoredCommentLayout(
      [
        { id: "a", desiredTop: 0, height: 80 },
        { id: "b", desiredTop: 20, height: 80 },
        { id: "c", desiredTop: 40, height: 80 },
      ],
      { minTop: 4, gap: 12 },
    );
    expect(stacked.tops.a).toBe(4);
    expect(stacked.tops.b).toBe(96);
    expect(stacked.tops.c).toBe(188);

    // Expanded priority card stays pinned at desiredTop and pushes upper/lower neighbors without crossing minTop
    const priorityMid = computeAnchoredCommentLayout(
      [
        { id: "top", desiredTop: 180, height: 80 },
        { id: "active", desiredTop: 220, height: 240, priority: true },
        { id: "bottom", desiredTop: 260, height: 80 },
      ],
      { minTop: 4, gap: 12 },
    );
    expect(priorityMid.tops.active).toBe(220);
    expect(priorityMid.tops.top).toBe(128);
    expect(priorityMid.tops.bottom).toBe(472);

    // Priority pushing upper card past minTop clamps cleanly downward
    const priorityClamped = computeAnchoredCommentLayout(
      [
        { id: "top", desiredTop: 0, height: 100 },
        { id: "active", desiredTop: 40, height: 200, priority: true },
      ],
      { minTop: 4, gap: 12 },
    );
    expect(priorityClamped.tops.top).toBe(4);
    expect(priorityClamped.tops.active).toBe(116);
  });

  it("queues mid-stream steer during plain-text streaming without aborting current call and persists follow-up reply", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "blog-studio-agent-steer1-"));
    tempDirs.push(dir);
    const db = openAgentDatabase(":memory:");
    const settingsPath = path.join(dir, "agent-settings.json");
    const events: any[] = [];

    let resolveCall1Started!: () => void;
    const call1Started = new Promise<void>((resolve) => {
      resolveCall1Started = resolve;
    });
    let releaseCall1!: () => void;
    const gateCall1 = new Promise<void>((resolve) => {
      releaseCall1 = resolve;
    });

    let callCount = 0;
    let call1Aborted = false;
    const capturedContexts: any[] = [];

    const coordinator = createWritingAgentCoordinator({
      db,
      settingsPath,
      onEvent: (ev) => events.push(ev),
      streamFn: (_model, reqContext, reqOptions) => {
        callCount += 1;
        capturedContexts.push(reqContext);
        const stream = createAssistantMessageEventStream();
        if (callCount === 1) {
          reqOptions?.signal?.addEventListener("abort", () => {
            call1Aborted = true;
          });
          const partialMsg = fauxAssistantMessage([fauxText("第一段初步回复")]);
          const finalMsg = fauxAssistantMessage([fauxText("第一段初步回复，现已完成。")]);
          void (async () => {
            stream.push({ type: "start", partial: partialMsg });
            stream.push({
              type: "text_delta",
              contentIndex: 0,
              delta: "第一段初步回复",
              partial: partialMsg,
            });
            resolveCall1Started();
            await gateCall1;
            stream.push({
              type: "text_delta",
              contentIndex: 0,
              delta: "，现已完成。",
              partial: finalMsg,
            });
            stream.push({ type: "done", reason: "stop", message: finalMsg });
            stream.end(finalMsg);
          })();
        } else {
          const msg = fauxAssistantMessage([fauxText("收到插话，已为你补充具体例子。")]);
          queueMicrotask(() => {
            stream.push({ type: "start", partial: msg });
            stream.push({
              type: "text_delta",
              contentIndex: 0,
              delta: "收到插话，已为你补充具体例子。",
              partial: msg,
            });
            stream.push({ type: "done", reason: "stop", message: msg });
            stream.end(msg);
          });
        }
        return stream;
      },
    });
    cleanups.push(() => {
      coordinator.close();
      db.close();
    });

    await coordinator.saveSettings({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: "sk-steer-test-1",
    });

    const doc = {
      title: "Steer Test",
      tags: [],
      body: "# 引言\n\n一段正文。",
      docRevision: 1,
    };

    const turnPromise = coordinator.createComment("s1", "doc:steer1", {
      scopeType: "document",
      clientRequestId: "req_steer_1",
      prompt: "帮我润色引言",
      document: doc,
    });

    await call1Started;
    const createdEvt = events.find((e) => e.type === "comment_created");
    expect(createdEvt?.commentId).toBeTruthy();

    const steerRes = await coordinator.steerComment("s1", "doc:steer1", {
      commentId: createdEvt.commentId,
      prompt: "请补充具体例子",
      document: doc,
    });
    expect(steerRes.ok).toBe(true);
    if (steerRes.ok) {
      expect(steerRes.status).toBe("queued");
    }
    expect(callCount).toBe(1);
    expect(call1Aborted).toBe(false);

    releaseCall1();
    const detail = await turnPromise;

    expect(call1Aborted).toBe(false);
    expect(callCount).toBe(2);
    expect(capturedContexts[1].messages.map((m: any) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
    ]);
    expect(JSON.stringify(capturedContexts[1].messages[2])).toContain("请补充具体例子");

    const queuedIdx = events.findIndex((e) => e.type === "steer_queued");
    const injectedIdx = events.findIndex((e) => e.type === "steer_injected");
    const endIdx = events.findIndex((e) => e.type === "turn_end");
    expect(queuedIdx).toBeGreaterThan(-1);
    expect(injectedIdx).toBeGreaterThan(queuedIdx);
    expect(endIdx).toBeGreaterThan(injectedIdx);

    expect(detail.messages.map((m: any) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    expect(detail.messages[2].text).toBe("请补充具体例子");
    expect(detail.usageStats.turns).toBe(2);
  });

  it("drains multiple rapid steers with concurrent doc update after tool execution and merges user roles cleanly", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "blog-studio-agent-steer2-"));
    tempDirs.push(dir);
    const db = openAgentDatabase(":memory:");
    const settingsPath = path.join(dir, "agent-settings.json");
    const events: any[] = [];

    let resolveCall1Started!: () => void;
    const call1Started = new Promise<void>((resolve) => {
      resolveCall1Started = resolve;
    });
    let releaseCall1!: () => void;
    const gateCall1 = new Promise<void>((resolve) => {
      releaseCall1 = resolve;
    });

    let callCount = 0;
    const capturedContexts: any[] = [];

    const coordinator = createWritingAgentCoordinator({
      db,
      settingsPath,
      onEvent: (ev) => events.push(ev),
      streamFn: (_model, reqContext) => {
        callCount += 1;
        capturedContexts.push(reqContext);
        const stream = createAssistantMessageEventStream();
        if (callCount === 1) {
          const msg = fauxAssistantMessage(
            fauxToolCall("read_article", { sectionHeading: "系统架构" }, { id: "tc_r1" }),
            { stopReason: "toolUse" },
          );
          void (async () => {
            stream.push({ type: "start", partial: msg });
            resolveCall1Started();
            await gateCall1;
            stream.push({ type: "done", reason: "toolUse", message: msg });
            stream.end(msg);
          })();
        } else {
          const msg = fauxAssistantMessage([fauxText("已综合两次插话及最新正文修改。")]);
          queueMicrotask(() => {
            stream.push({ type: "start", partial: msg });
            stream.push({
              type: "text_delta",
              contentIndex: 0,
              delta: "已综合两次插话及最新正文修改。",
              partial: msg,
            });
            stream.push({ type: "done", reason: "stop", message: msg });
            stream.end(msg);
          });
        }
        return stream;
      },
    });
    cleanups.push(() => {
      coordinator.close();
      db.close();
    });

    await coordinator.saveSettings({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: "sk-steer-test-2",
    });

    const initialDoc = {
      title: "Tool Steer",
      tags: [],
      body: "# 标题\n\n## 系统架构\n\n初版内容。",
      docRevision: 1,
    };

    const turnPromise = coordinator.createComment("s1", "doc:steer2", {
      scopeType: "document",
      clientRequestId: "req_steer_2",
      prompt: "检查系统架构这一节",
      document: initialDoc,
    });

    await call1Started;
    const commentId = events.find((e) => e.type === "comment_created").commentId;

    const s1 = await coordinator.steerComment("s1", "doc:steer2", {
      commentId,
      prompt: "顺便检查因果逻辑",
      document: initialDoc,
    });
    const s2 = await coordinator.steerComment("s1", "doc:steer2", {
      commentId,
      prompt: "把结论改成最新数据",
      document: {
        ...initialDoc,
        body: "# 标题\n\n## 系统架构\n\n作者补写的最新数据。".trim(),
        docRevision: 2,
      },
    });
    expect(s1.ok && s2.ok).toBe(true);

    releaseCall1();
    const detail = await turnPromise;

    expect(callCount).toBe(2);
    // Strict role alternation at LLM boundary: adjacent steers & tool update fold into one trailing user message after toolResult
    expect(capturedContexts[1].messages.map((m: any) => m.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
      "user",
    ]);
    const mergedUserText = JSON.stringify(capturedContexts[1].messages[3]);
    expect(mergedUserText).toContain("顺便检查因果逻辑");
    expect(mergedUserText).toContain("把结论改成最新数据");
    expect(mergedUserText).toContain("<article_update");

    // Tool completed before steered follow-up ran
    const toolEnd = events.find((e) => e.type === "tool_end");
    expect(toolEnd?.isError).toBe(false);
    expect(events.filter((e) => e.type === "steer_injected")).toHaveLength(2);

    // Persisted UI transcript shows tool step + both steered user messages + final assistant reply
    expect(detail.messages.map((m: any) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
      "user",
      "assistant",
    ]);
    expect(detail.messages[2].text).toBe("顺便检查因果逻辑");
    expect(detail.messages[3].text).toBe("把结论改成最新数据");
    expect(detail.usageStats.turns).toBe(3);
  });

  it("returns not_running when idle and clears queued steers upon abortTurn", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "blog-studio-agent-steer3-"));
    tempDirs.push(dir);
    const db = openAgentDatabase(":memory:");
    const settingsPath = path.join(dir, "agent-settings.json");
    const events: any[] = [];

    let resolveCall1Started!: () => void;
    const call1Started = new Promise<void>((resolve) => {
      resolveCall1Started = resolve;
    });
    let callCount = 0;

    const coordinator = createWritingAgentCoordinator({
      db,
      settingsPath,
      onEvent: (ev) => events.push(ev),
      streamFn: (_model, _reqContext, reqOptions) => {
        callCount += 1;
        const stream = createAssistantMessageEventStream();
        const abortedMsg: AssistantMessage = {
          ...fauxAssistantMessage([fauxText("")]),
          stopReason: "aborted",
          errorMessage: "aborted",
        };
        resolveCall1Started();
        reqOptions?.signal?.addEventListener("abort", () => {
          stream.push({ type: "error", reason: "aborted", error: abortedMsg });
          stream.end(abortedMsg);
        });
        return stream;
      },
    });
    cleanups.push(() => {
      coordinator.close();
      db.close();
    });

    await coordinator.saveSettings({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: "sk-steer-test-3",
    });

    const idleRes = await coordinator.steerComment("s1", "doc:steer3", {
      commentId: "nonexistent",
      prompt: "插话",
      document: { title: "T", tags: [], body: "正文", docRevision: 1 },
    });
    expect(idleRes).toEqual({ ok: false, status: "not_running" });

    const turnPromise = coordinator.createComment("s1", "doc:steer3", {
      scopeType: "document",
      clientRequestId: "req_steer_3",
      prompt: "开始检查",
      document: { title: "T", tags: [], body: "正文", docRevision: 1 },
    });

    await call1Started;
    const commentId = events.find((e) => e.type === "comment_created").commentId;

    const steerRes = await coordinator.steerComment("s1", "doc:steer3", {
      commentId,
      prompt: "一条尚未插入的插话",
      document: { title: "T", tags: [], body: "正文", docRevision: 1 },
    });
    expect(steerRes.ok).toBe(true);

    const aborted = coordinator.abortTurn(commentId);
    expect(aborted.ok).toBe(true);
    const abortedDetail = await turnPromise;

    expect(callCount).toBe(1);
    expect(events.some((e) => e.type === "steer_injected")).toBe(false);
    const abortTurnEnd = events.find(
      (e) => e.type === "turn_end" && e.aborted === true,
    );
    expect(abortTurnEnd).toBeDefined();
    expect(abortTurnEnd?.thread?.isStreaming).toBe(false);
    expect(abortedDetail?.isStreaming).toBe(false);
    expect(coordinator.listComments("s1", "doc:steer3")[0]?.isStreaming).toBe(
      false,
    );
  });
});
