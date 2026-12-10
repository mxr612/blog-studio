import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createAssistantMessageEventStream,
  fauxAssistantMessage,
  fauxToolCall,
  type AssistantMessage,
  type Context,
  type Model,
} from "@mariozechner/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import {
  convertWritingMessagesToLlm,
  findCompactionSplitIndex,
  stripMemoryForCompaction,
  WRITING_AGENT_SYSTEM_PROMPT,
} from "../electron/agent/context-pipeline.mjs";
import { createWritingAgentCoordinator } from "../electron/agent/coordinator.mjs";
import { openAgentDatabase } from "../electron/agent/db.mjs";

const tempDirs: string[] = [];
const cleanups: Array<() => void> = [];

async function makeTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "blog-studio-agent-ctx-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

interface CapturedCall {
  systemPrompt: string;
  toolNames: string[];
  messages: Context["messages"];
  cacheRetention: unknown;
}

function textOfMessage(msg: Context["messages"][number]): string {
  if (typeof msg.content === "string") return msg.content;
  if (!Array.isArray(msg.content)) return "";
  return msg.content
    .map((b) =>
      b.type === "text"
        ? b.text
        : b.type === "toolCall"
          ? `[toolCall:${b.name}]`
          : "",
    )
    .join("\n---\n");
}

function assertStrictAlternation(messages: Context["messages"]) {
  for (let i = 1; i < messages.length; i += 1) {
    const prev = messages[i - 1];
    const curr = messages[i];
    if (prev?.role === "user" && curr?.role === "user") {
      throw new Error(
        `Adjacent user messages detected at index ${i - 1} and ${i}`,
      );
    }
  }
}

function createHarness(
  handler: (
    ctx: Context,
    opts: Record<string, unknown> | undefined,
    callIndex: number,
  ) => AssistantMessage,
  settingsDir: string,
  onAfterCall?: (callIndex: number) => void,
) {
  const db = openAgentDatabase(":memory:");
  const captured: CapturedCall[] = [];
  const settingsPath = path.join(settingsDir, "agent-settings.json");

  const coordinator = createWritingAgentCoordinator({
    db,
    settingsPath,
    homeDir: settingsDir,
    piAgentDir: path.join(settingsDir, ".pi"),
    probeLoginShell: false,
    streamFn: (_model: Model<any>, context: Context, options?: any) => {
      const idx = captured.length;
      assertStrictAlternation(context.messages);
      captured.push({
        systemPrompt: context.systemPrompt ?? "",
        toolNames: (context.tools ?? []).map((t) => t.name),
        messages: structuredClone(context.messages),
        cacheRetention: options?.cacheRetention,
      });
      const reply = handler(context, options, idx);
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({ type: "start", partial: reply });
        stream.push({ type: "done", reason: reply.stopReason as any, message: reply });
        stream.end(reply);
        onAfterCall?.(idx);
      });
      return stream;
    },
    completeFn: async () => fauxAssistantMessage('{"globalOps":[],"inlineNotes":[]}'),
  });

  cleanups.push(() => {
    coordinator.close();
    db.close();
  });

  return { db, coordinator, captured, settingsPath };
}

const SAMPLE_BODY = [
  "# 标题引言",
  "",
  "这是引言段落，用来说明背景与核心问题。",
  "",
  "## 系统架构",
  "",
  "这里描述缓存设计与消息流水线。",
  "",
  "## 实验评估",
  "",
  "这里展示延迟与命中率结果。",
].join("\n");

describe("writing-agent Pi context pipeline & prompt caching invariants", () => {
  it("shares byte-identical Turn-1 prefix across sessions, keeps stable prefix on unchanged turns, and slides memory to the tail on external bumps", async () => {
    const dir = await makeTempDir();
    const { db, coordinator, captured } = createHarness(
      (_ctx, _opts, idx) => fauxAssistantMessage(`回复 #${idx + 1}`),
      dir,
    );

    await coordinator.saveSettings({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: "sk-test-1234",
      cacheRetention: "long",
    });

    // Seed global Memory v1
    db.applyMemoryPatch("s1", "post:1", {
      ops: [{ op: "set_thesis", text: "面向架构师的文章" }],
      source: "user",
    });

    // Comment A Turn 1 (selection) & Comment B Turn 1 (document) -> must share identical prefix!
    const doc = {
      title: "Prompt Cache 设计",
      tags: ["ai", "cache"],
      body: SAMPLE_BODY,
      docRevision: 1,
    };

    const cmtA = await coordinator.createComment("s1", "post:1", {
      scopeType: "selection",
      anchor: {
        exact: "这里描述缓存设计与消息流水线。",
        prefix: "## 系统架构\n\n",
        suffix: "",
        headingPath: ["系统架构"],
        approxCharOffset: 40,
      },
      prompt: "task1-A",
      document: doc,
    });

    const cmtB = await coordinator.createComment("s1", "post:1", {
      scopeType: "document",
      prompt: "task1-B",
      document: doc,
    });

    const callA1 = captured[0]!;
    const callB1 = captured[1]!;
    expect(callA1.cacheRetention).toBe("long");
    expect(callA1.systemPrompt).toBe(WRITING_AGENT_SYSTEM_PROMPT);
    expect(callB1.systemPrompt).toBe(WRITING_AGENT_SYSTEM_PROMPT);
    expect(callA1.toolNames).toEqual(callB1.toolNames);

    // Block 0 of Turn-1 user message is <article_memory version="1"> across BOTH sessions!
    const a1Blocks = callA1.messages[0]?.content as Array<{ text: string }>;
    const b1Blocks = callB1.messages[0]?.content as Array<{ text: string }>;
    expect(a1Blocks[0]?.text).toContain('<article_memory version="1">');
    expect(a1Blocks[0]?.text).toBe(b1Blocks[0]?.text);

    // Outline-first Turn-1 verification: Call B1 has outline, NOT full body text!
    expect(textOfMessage(callB1.messages[0]!)).toContain("## 系统架构");
    expect(textOfMessage(callB1.messages[0]!)).not.toContain(
      "这里展示延迟与命中率结果。",
    );

    // Comment A Turn 2 with unchanged memory v1 -> messages[0] remains byte-identical, no extra memory!
    await coordinator.replyComment("s1", "post:1", {
      commentId: cmtA.id,
      prompt: "task2-A",
      document: doc,
    });
    const callA2 = captured[2]!;
    expect(callA2.messages).toHaveLength(3); // user1, assistant1, user2
    expect(callA2.messages[0]).toEqual(callA1.messages[0]);
    expect(textOfMessage(callA2.messages[2]!)).toBe("task2-A");

    // External Memory bump to v2 (e.g. from Comment B or user edit)
    db.applyMemoryPatch("s1", "post:1", {
      ops: [
        {
          op: "upsert_item",
          slot: "toneAndStyleRules",
          id: "r1",
          text: "禁用夸张形容词",
        },
      ],
      source: "agent",
      sourceCommentId: cmtB.id,
    });

    // Comment A Turn 3 -> old memory v1 MUST be stripped from messages[0], and memory v2 MUST sit right before task3-A!
    await coordinator.replyComment("s1", "post:1", {
      commentId: cmtA.id,
      prompt: "task3-A",
      document: doc,
    });
    const callA3 = captured[3]!;
    expect(callA3.messages).toHaveLength(5); // user1(no mem!), assistant1, user2, assistant2, user3(mem2 + task3)
    expect(textOfMessage(callA3.messages[0]!)).not.toContain("<article_memory");
    expect(textOfMessage(callA3.messages[0]!)).toContain("task1-A");
    expect(textOfMessage(callA3.messages[2]!)).toBe("task2-A");
    expect(textOfMessage(callA3.messages[4]!)).toContain('<article_memory version="2">');
    expect(textOfMessage(callA3.messages[4]!)).toContain("task3-A");

    // External Memory bump to v3 -> prefix messages[0..3] stay 100% identical to callA3!
    db.applyMemoryPatch("s1", "post:1", {
      ops: [
        {
          op: "upsert_item",
          slot: "terminologyAndFacts",
          id: "t1",
          text: "KV Cache 统一简写为缓存",
        },
      ],
      source: "agent",
    });

    await coordinator.replyComment("s1", "post:1", {
      commentId: cmtA.id,
      prompt: "task4-A",
      document: doc,
    });
    const callA4 = captured[4]!;
    expect(callA4.messages).toHaveLength(7);
    expect(callA4.messages.slice(0, 4)).toEqual(callA3.messages.slice(0, 4));
    expect(textOfMessage(callA4.messages[4]!)).not.toContain("<article_memory");
    expect(textOfMessage(callA4.messages[6]!)).toContain('<article_memory version="3">');
    expect(textOfMessage(callA4.messages[6]!)).toContain("task4-A");
  });

  it("avoids self-induced cache bust on self memory write while syncing sibling threads, and keeps virtual notes isolated", async () => {
    const dir = await makeTempDir();
    let step = 0;
    const { db, coordinator, captured } = createHarness((ctx) => {
      step += 1;
      const lastMsg = ctx.messages[ctx.messages.length - 1];
      if (lastMsg?.role === "user" && textOfMessage(lastMsg).includes("记住受众")) {
        return fauxAssistantMessage([
          fauxToolCall("update_memory", {
            ops: [{ op: "set_thesis", text: "读者为资深客户端工程师" }],
            reason: "author specified audience",
          }),
          fauxToolCall("upsert_inline_note", {
            targetQuote: "这里描述缓存设计与消息流水线。",
            text: "本段稍后补充序列图",
          }),
        ], { stopReason: "toolUse" });
      }
      if (lastMsg?.role === "user" && textOfMessage(lastMsg).includes("读一下系统架构")) {
        return fauxAssistantMessage(
          fauxToolCall("read_article", { sectionHeading: "系统架构" }),
          { stopReason: "toolUse" },
        );
      }
      if (lastMsg?.role === "toolResult" && lastMsg.toolName === "read_article") {
        // Echo what read_article saw so test asserts virtual inline note injection
        return fauxAssistantMessage(
          `读取到：\n${textOfMessage(lastMsg)}`,
        );
      }
      return fauxAssistantMessage(`完成步骤 ${step}`);
    }, dir);

    await coordinator.saveSettings({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: "sk-test-self",
    });

    const doc = {
      title: "测试文章",
      tags: [],
      body: SAMPLE_BODY,
      docRevision: 1,
    };

    const cmtA = await coordinator.createComment("s1", "doc:self", {
      scopeType: "document",
      prompt: "记住受众是资深客户端工程师，并在系统架构段备忘补序列图",
      document: doc,
    });

    // Global memory bumped to v1 by cmtA itself, and 1 virtual inline note exists
    expect(db.getMemory("s1", "doc:self").version).toBe(1);
    expect(db.listNotes("s1", "doc:self")).toHaveLength(1);

    // cmtA's next reply MUST NOT re-inject <article_memory version="1"> (self-write already in transcript!)
    const callBeforeReply = captured.length;
    await coordinator.replyComment("s1", "doc:self", {
      commentId: cmtA.id,
      prompt: "继续检查第一段",
      document: doc,
    });
    const nextCallA = captured[callBeforeReply]!;
    expect(textOfMessage(nextCallA.messages[nextCallA.messages.length - 1]!)).toBe(
      "继续检查第一段",
    );

    // Sibling comment B MUST receive <article_memory version="1"> AND outline showing `1 note`!
    const callBeforeB = captured.length;
    const cmtB = await coordinator.createComment("s1", "doc:self", {
      scopeType: "document",
      prompt: "请先读一下系统架构这一节",
      document: doc,
    });
    const firstCallB = captured[callBeforeB]!;
    expect(textOfMessage(firstCallB.messages[0]!)).toContain(
      '<article_memory version="1">',
    );
    expect(textOfMessage(firstCallB.messages[0]!)).toContain("1 note");

    // And read_article inside cmtB saw the virtual inline note inline!
    expect(cmtB.messages.some((m: { text: string }) => m.text.includes("本段稍后补充序列图"))).toBe(true);

    // Transparency check: getComment MUST NOT expose internal update_memory / upsert_inline_note tools!
    const detailA = coordinator.getComment("s1", "doc:self", cmtA.id, doc.body);
    const allToolsA = detailA.messages.flatMap((m: any) => m.tools ?? []);
    expect(allToolsA).toEqual([]);
    const detailB = coordinator.getComment("s1", "doc:self", cmtB.id, doc.body);
    const allToolsB = detailB.messages.flatMap((m: any) => m.tools ?? []);
    expect(allToolsB.map((t: any) => t.name)).toEqual(["read_article"]);
  });

  it("isolates mid-turn external memory writes and strips memory during compaction", async () => {
    const dir = await makeTempDir();
    let bumpOnCallIndex = -1;
    let dbRef: ReturnType<typeof openAgentDatabase> | null = null;

    const { db, coordinator, captured } = createHarness(
      (ctx) => {
        const last = ctx.messages[ctx.messages.length - 1];
        if (last?.role === "user" && textOfMessage(last).includes("多步工具")) {
          return fauxAssistantMessage(
            fauxToolCall("search_article", { query: "缓存" }),
            { stopReason: "toolUse" },
          );
        }
        if (last?.role === "toolResult") {
          return fauxAssistantMessage("工具查完了");
        }
        return fauxAssistantMessage("收到");
      },
      dir,
      (idx) => {
        if (idx === bumpOnCallIndex && dbRef) {
          dbRef.applyMemoryPatch("s1", "doc:iso", {
            ops: [{ op: "upsert_item", slot: "toneAndStyleRules", text: "外部新规则 v2" }],
            source: "user",
          });
        }
      },
    );
    dbRef = db;

    await coordinator.saveSettings({
      provider: "openai",
      model: "gpt-4.1",
      apiKey: "sk-openai-test",
    });

    db.applyMemoryPatch("s1", "doc:iso", {
      ops: [{ op: "set_thesis", text: "v1 论点" }],
      source: "user",
    });

    const doc = { title: "Iso", tags: [], body: SAMPLE_BODY, docRevision: 1 };
    const thread = await coordinator.createComment("s1", "doc:iso", {
      scopeType: "document",
      prompt: "触发多步工具",
      document: doc,
    });
    expect(captured).toHaveLength(2);
    expect(captured[1]!.messages[0]).toEqual(captured[0]!.messages[0]);

    // Deterministically bump memory right after step 1 of a 2-step turn
    const cmtMid = db.createThread("s1", "doc:iso", {
      scopeType: "document",
      title: "mid-turn",
    });
    const callIdxBefore = captured.length;
    bumpOnCallIndex = callIdxBefore;
    await coordinator.replyComment("s1", "doc:iso", {
      commentId: cmtMid.id,
      prompt: "触发多步工具",
      document: doc,
    });
    // Step 1 and Step 2 inside the same turn MUST have identical leading memory (no mid-turn swap)
    expect(captured[callIdxBefore + 1]!.messages[0]).toEqual(
      captured[callIdxBefore]!.messages[0],
    );
    expect(db.getMemory("s1", "doc:iso").version).toBe(2);

    // Next user turn picks up the external memory v2 cleanly
    await coordinator.replyComment("s1", "doc:iso", {
      commentId: thread.id,
      prompt: "下一轮再看",
      document: doc,
    });
    const lastCall = captured[captured.length - 1]!;
    expect(textOfMessage(lastCall.messages[lastCall.messages.length - 1]!)).toContain(
      "外部新规则 v2",
    );

    // Compaction strips article-memory custom messages
    const stripped = stripMemoryForCompaction([
      { role: "custom", customType: "article-memory", memoryVersion: 1, renderedText: "mem", timestamp: 1 },
      { role: "custom", customType: "turn-context", renderedText: "ctx", timestamp: 2 },
      { role: "user", content: "hi", timestamp: 3 },
    ]);
    expect(stripped.map((m: any) => m.customType ?? m.role)).toEqual([
      "turn-context",
      "user",
    ]);
  });

  it("runs silent background consolidation when a thread is resolved and discards aborted empty turns cleanly", async () => {
    const dir = await makeTempDir();
    const db = openAgentDatabase(":memory:");
    const settingsPath = path.join(dir, "agent-settings.json");

    let holdStream = false;
    const coordinator = createWritingAgentCoordinator({
      db,
      settingsPath,
      streamFn: (_model, _context, options) => {
        const stream = createAssistantMessageEventStream();
        if (!holdStream) {
          const reply = fauxAssistantMessage("建议精简引言第二句。");
          queueMicrotask(() => {
            stream.push({ type: "start", partial: reply });
            stream.push({ type: "done", reason: "stop", message: reply });
            stream.end(reply);
          });
        } else {
          options?.signal?.addEventListener("abort", () => {
            const abortedMsg = fauxAssistantMessage("", {
              stopReason: "aborted",
              errorMessage: "Aborted",
            });
            stream.push({ type: "error", reason: "aborted", error: abortedMsg });
            stream.end(abortedMsg);
          });
        }
        return stream;
      },
      completeFn: async () =>
        fauxAssistantMessage(
          JSON.stringify({
            globalOps: [
              {
                op: "upsert_item",
                slot: "toneAndStyleRules",
                text: "每节开头先给结论句",
              },
            ],
            inlineNotes: [
              {
                sectionHeading: "系统架构",
                text: "保持短句叙述",
              },
            ],
          }),
        ),
    });
    cleanups.push(() => {
      coordinator.close();
      db.close();
    });

    await coordinator.saveSettings({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: "sk-test-resolve",
    });

    const doc = { title: "Resolve Demo", tags: [], body: SAMPLE_BODY, docRevision: 1 };
    const thread = await coordinator.createComment("s1", "doc:res", {
      scopeType: "document",
      prompt: "帮我看下开头",
      document: doc,
    });

    // Trigger abort on a follow-up reply while streaming
    holdStream = true;
    const replyPromise = coordinator.replyComment("s1", "doc:res", {
      commentId: thread.id,
      prompt: "将被中断的回复",
      document: doc,
    });
    // Wait a microtask so activeRuns registers the thread
    await new Promise((r) => setTimeout(r, 10));
    expect(coordinator.abortTurn(thread.id)).toEqual({ ok: true });
    await replyPromise;

    // Aborted empty turn must NOT pollute stored session messages
    const afterAbort = coordinator.getComment("s1", "doc:res", thread.id, doc.body);
    expect(afterAbort.messages).toHaveLength(2); // only initial user + assistant

    // Resolving triggers silent background consolidation into memory + virtual inline notes
    const summary = coordinator.resolveComment("s1", "doc:res", thread.id, {
      resolved: true,
      document: doc,
    });
    expect(summary?.status).toBe("resolved");
    await coordinator.flushConsolidations();

    const mem = db.getMemory("s1", "doc:res");
    expect(mem.version).toBe(1);
    expect(mem.slots.toneAndStyleRules[0]?.text).toBe("每节开头先给结论句");
    const notes = db.listNotes("s1", "doc:res");
    expect(notes).toHaveLength(1);
    expect(notes[0]?.sectionHeading).toBe("系统架构");
    expect(notes[0]?.text).toBe("保持短句叙述");
  });

  it("runs coordinator turns & connection test directly against local ~/.pi/agent models.json in source=pi mode", async () => {
    const dir = await makeTempDir();
    const piDir = path.join(dir, "pi-agent");
    const settingsPath = path.join(dir, "agent-settings.json");
    const { mkdir, writeFile } = await import("node:fs/promises");
    await mkdir(piDir, { recursive: true });
    await writeFile(
      path.join(piDir, "models.json"),
      JSON.stringify({
        providers: {
          "local-relay": {
            name: "Local Relay",
            baseUrl: "https://relay.test/v1",
            api: "openai-completions",
            apiKey: "sk-local-pi-9999",
            models: [{ id: "my-custom-writer", name: "My Custom Writer" }],
          },
        },
      }),
    );

    const db = openAgentDatabase(":memory:");
    let seenModel: any = null;
    let seenApiKey: unknown = null;

    const coordinator = createWritingAgentCoordinator({
      db,
      settingsPath,
      piAgentDir: piDir,
      env: {},
      streamFn: (model, _context, options) => {
        seenModel = model;
        seenApiKey = options?.apiKey;
        const stream = createAssistantMessageEventStream();
        const reply = fauxAssistantMessage("来自本机 Pi 配置的回复");
        queueMicrotask(() => {
          stream.push({ type: "start", partial: reply });
          stream.push({ type: "done", reason: "stop", message: reply });
          stream.end(reply);
        });
        return stream;
      },
      completeFn: async (model, _context, options) => {
        seenModel = model;
        seenApiKey = options?.apiKey;
        return fauxAssistantMessage("OK");
      },
    });
    cleanups.push(() => {
      coordinator.close();
      db.close();
    });

    await coordinator.saveSettings({
      source: "pi",
      piProvider: "local-relay",
      piModel: "my-custom-writer",
    });

    const testRes = await coordinator.testSettings();
    expect(testRes).toEqual({
      ok: true,
      model: "my-custom-writer",
      provider: "Local Relay",
    });
    expect(seenModel?.baseUrl).toBe("https://relay.test/v1");
    expect(seenApiKey).toBe("sk-local-pi-9999");

    seenModel = null;
    seenApiKey = null;
    const detail = await coordinator.createComment("s1", "doc:pi", {
      scopeType: "document",
      prompt: "测试本机 Pi 运行",
      document: { title: "T", tags: [], body: SAMPLE_BODY, docRevision: 1 },
    });
    expect(seenModel?.id).toBe("my-custom-writer");
    expect(seenModel?.baseUrl).toBe("https://relay.test/v1");
    expect(seenApiKey).toBe("sk-local-pi-9999");
    expect(detail.messages[1]?.text).toBe("来自本机 Pi 配置的回复");
  });

  it("includes empty-body draft instructions in Turn-1 context when article body is empty", async () => {
    const dir = await makeTempDir();
    const { coordinator, captured } = createHarness(
      () => fauxAssistantMessage("已为你准备初始结构建议。"),
      dir,
    );

    await coordinator.saveSettings({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: "sk-empty-doc",
    });

    await coordinator.createComment("s1", "doc:empty", {
      scopeType: "document",
      prompt: "帮我拟一个提纲",
      document: {
        title: "未命名新文章",
        tags: [],
        body: "",
        docRevision: 1,
      },
    });

    expect(captured).toHaveLength(1);
    const turnText = textOfMessage(captured[0]!.messages[0]!);
    expect(turnText).toContain("字数估算：0 字（当前正文为空）");
    expect(turnText).toContain("当前文章正文为空");
    expect(turnText).toContain('targetText 设为 ""');
  });

  it("picks safe compaction boundaries across tool pairs and sanitizes legacy orphaned toolResults and empty completions", () => {
    // 1. Reproduce 38-message session where `length - 8` lands inside a 2-toolCall sequence
    const messages: any[] = [
      { role: "custom", customType: "turn-context", renderedText: "ctx0", timestamp: 1 },
      { role: "user", content: "q1", timestamp: 2 },
    ];
    for (let k = 0; k < 9; k += 1) {
      messages.push({
        role: "assistant",
        content: [
          fauxToolCall("read_article", {}, { id: `tc_${k}_a` }),
          fauxToolCall("read_file", { path: "a" }, { id: `tc_${k}_b` }),
        ],
        stopReason: "toolUse",
        timestamp: 10 + k * 3,
      });
      messages.push({
        role: "toolResult",
        toolCallId: `tc_${k}_a`,
        toolName: "read_article",
        content: [{ type: "text", text: "ok a" }],
        isError: false,
        timestamp: 11 + k * 3,
      });
      messages.push({
        role: "toolResult",
        toolCallId: `tc_${k}_b`,
        toolName: "read_file",
        content: [{ type: "text", text: "ok b" }],
        isError: false,
        timestamp: 12 + k * 3,
      });
    }
    // Append custom turn-context + user before trailing tool loop to test custom prefix protection too
    messages.push({
      role: "custom",
      customType: "turn-context",
      renderedText: "ctx_late",
      timestamp: 90,
    });
    messages.push({ role: "user", content: "q2", timestamp: 91 });
    messages.push({
      role: "assistant",
      content: [
        fauxToolCall("bash", { command: "echo 1" }, { id: "tc_tail_a" }),
        fauxToolCall("bash", { command: "echo 2" }, { id: "tc_tail_b" }),
      ],
      stopReason: "toolUse",
      timestamp: 92,
    });
    messages.push({
      role: "toolResult",
      toolCallId: "tc_tail_a",
      toolName: "bash",
      content: [{ type: "text", text: "1" }],
      isError: false,
      timestamp: 93,
    });
    messages.push({
      role: "toolResult",
      toolCallId: "tc_tail_b",
      toolName: "bash",
      content: [{ type: "text", text: "2" }],
      isError: false,
      timestamp: 94,
    });
    messages.push({ role: "assistant", content: [{ type: "text", text: "完成" }], stopReason: "stop", timestamp: 95 });
    messages.push({ role: "user", content: "q3", timestamp: 96 });

    const splitIdx = findCompactionSplitIndex(messages, 8);
    expect(splitIdx).toBeGreaterThan(0);
    // Split never lands on a toolResult and never strands a custom message in head
    expect(messages[splitIdx]?.role).not.toBe("toolResult");
    expect(messages[splitIdx - 1]?.role).not.toBe("custom");
    // Every toolCall in tail has its matching toolResult in tail, and vice versa
    const tail = messages.slice(splitIdx);
    const tailCallIds = new Set(
      tail
        .filter((m) => m.role === "assistant")
        .flatMap((m) => m.content.filter((b: any) => b.type === "toolCall").map((b: any) => b.id)),
    );
    const tailResultIds = new Set(
      tail.filter((m) => m.role === "toolResult").map((m) => m.toolCallId),
    );
    expect(tailCallIds).toEqual(tailResultIds);

    // 2. Sanitize an already-broken compacted sequence matching DB seq 39..54
    const brokenCompacted: any[] = [
      { role: "custom", customType: "compaction-summary", summary: "之前总结内容", timestamp: 1 },
      { role: "toolResult", toolCallId: "orphan_tc", toolName: "bash", content: [{ type: "text", text: "stale tool output" }], isError: false, timestamp: 2 },
      { role: "assistant", content: [fauxToolCall("read_article", {}, { id: "tc_valid" }), fauxToolCall("bash", {}, { id: "tc_dangling" })], stopReason: "toolUse", timestamp: 3 },
      { role: "toolResult", toolCallId: "tc_valid", toolName: "read_article", content: [{ type: "text", text: "article" }], isError: false, timestamp: 4 },
      { role: "assistant", content: [{ type: "text", text: "初版完成。" }], stopReason: "stop", timestamp: 5 },
      { role: "custom", customType: "turn-context", renderedText: "update ctx", timestamp: 6 },
      { role: "user", content: "你把这个章节写一下看看", timestamp: 7 },
      { role: "assistant", content: [], stopReason: "stop", timestamp: 8 },
      { role: "user", content: "hi？", timestamp: 9 },
      { role: "assistant", content: [], stopReason: "stop", timestamp: 10 },
      { role: "user", content: "？", timestamp: 11 },
    ];

    const sanitized = convertWritingMessagesToLlm(brokenCompacted);
    expect(sanitized.some((m: any) => m.role === "toolResult" && m.toolCallId === "orphan_tc")).toBe(false);
    expect(sanitized.map((m) => m.role)).toEqual([
      "user", // compaction-summary
      "assistant", // only tc_valid preserved
      "toolResult", // tc_valid
      "assistant", // 初版完成
      "user", // merged turn-context + three stacked user turns
    ]);
    const healedToolAssistant = sanitized[1] as AssistantMessage;
    expect(healedToolAssistant.content.filter((b: any) => b.type === "toolCall").map((b: any) => b.id)).toEqual(["tc_valid"]);
    expect(textOfMessage(sanitized[0]!)).toContain("之前总结内容");
    expect(textOfMessage(sanitized[4]!)).toContain("你把这个章节写一下看看");
    expect(textOfMessage(sanitized[4]!)).toContain("hi？");
    expect(textOfMessage(sanitized[4]!)).toContain("？");
  });

  it("surfaces empty stopReason=stop completions as turn_error without persisting failed turns, and pairs tool calls across compaction", async () => {
    const dir = await makeTempDir();
    const db = openAgentDatabase(":memory:");
    const settingsPath = path.join(dir, "agent-settings.json");
    const capturedCompactInputs: any[] = [];
    const capturedStreamInputs: any[] = [];
    const events: any[] = [];
    let streamCount = 0;

    const coordinator = createWritingAgentCoordinator({
      db,
      settingsPath,
      onEvent: (ev) => events.push(ev),
      completeFn: async (_model, context) => {
        capturedCompactInputs.push(context.messages);
        return fauxAssistantMessage("- 摘要要点");
      },
      streamFn: (_model, context, _opts) => {
        streamCount += 1;
        capturedStreamInputs.push(context.messages);
        const stream = createAssistantMessageEventStream();
        const msg =
          streamCount === 1
            ? fauxAssistantMessage("第一轮成功回复。")
            : streamCount === 2
              ? fauxAssistantMessage([], { stopReason: "stop" })
              : fauxAssistantMessage("压缩后的正常回复。");
        queueMicrotask(() => {
          stream.push({ type: "start", partial: msg });
          stream.push({ type: "done", reason: "stop", message: msg });
          stream.end(msg);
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
      apiKey: "sk-empty-reply-test",
    });

    const created = await coordinator.createComment("s1", "doc:empty-reply", {
      scopeType: "document",
      prompt: "开始检查",
      document: { title: "T", tags: [], body: SAMPLE_BODY, docRevision: 1 },
    });
    expect(created.messages).toHaveLength(2);

    // 1. Model returns content: [] with stopReason: "stop" -> MUST throw + emit turn_error + NOT persist failed turn
    await expect(
      coordinator.replyComment("s1", "doc:empty-reply", {
        commentId: created.id,
        prompt: "你把这个章节写一下看看",
        document: { title: "T", tags: [], body: SAMPLE_BODY, docRevision: 1 },
      }),
    ).rejects.toThrow("模型未返回有效回复内容");

    expect(events.some((e) => e.type === "turn_error" && e.commentId === created.id)).toBe(true);
    const afterEmptyFail = coordinator.getComment("s1", "doc:empty-reply", created.id, SAMPLE_BODY);
    expect(afterEmptyFail?.messages).toHaveLength(2);
    expect(afterEmptyFail?.messages.some((m: any) => m.text?.includes("你把这个章节写一下看看"))).toBe(false);

    // 2. Seed multi-tool turns whose results exceed the 200K window minus the reserve, so compaction triggers
    const longEntries: any[] = [];
    for (let k = 0; k < 12; k += 1) {
      longEntries.push({ role: "user", content: `追问 ${k}`, timestamp: 100 + k * 4 });
      longEntries.push({
        role: "assistant",
        content: [
          fauxToolCall("read_article", {}, { id: `batch_${k}_1` }),
          fauxToolCall("read_citations", {}, { id: `batch_${k}_2` }),
        ],
        stopReason: "toolUse",
        timestamp: 101 + k * 4,
      });
      longEntries.push({
        role: "toolResult",
        toolCallId: `batch_${k}_1`,
        toolName: "read_article",
        content: [{ type: "text", text: `res 1 ${"字".repeat(40_000)}` }],
        isError: false,
        timestamp: 102 + k * 4,
      });
      longEntries.push({
        role: "toolResult",
        toolCallId: `batch_${k}_2`,
        toolName: "read_citations",
        content: [{ type: "text", text: `res 2 ${"字".repeat(40_000)}` }],
        isError: false,
        timestamp: 103 + k * 4,
      });
      longEntries.push({
        role: "assistant",
        content: [{ type: "text", text: `完成 ${k}` }],
        stopReason: "stop",
        timestamp: 104 + k * 4,
      });
    }
    db.appendSessionEntries(created.id, longEntries);

    const afterCompaction = await coordinator.replyComment("s1", "doc:empty-reply", {
      commentId: created.id,
      prompt: "触发压缩后的新回复",
      document: { title: "T", tags: [], body: SAMPLE_BODY, docRevision: 1 },
    });
    expect(afterCompaction?.messages.at(-1)?.text).toBe("压缩后的正常回复。");
    expect(capturedCompactInputs.length).toBeGreaterThanOrEqual(1);

    // Neither compaction input nor post-compaction LLM call may ever start with or orphan a toolResult
    for (const seqMsgs of [capturedCompactInputs[0]!, capturedStreamInputs.at(-1)!]) {
      const seenCallIds = new Set<string>();
      for (const m of seqMsgs) {
        if (m.role === "assistant") {
          seenCallIds.clear();
          for (const b of m.content ?? []) {
            if (b?.type === "toolCall" && b.id) seenCallIds.add(b.id);
          }
        } else if (m.role === "toolResult") {
          expect(seenCallIds.has(m.toolCallId)).toBe(true);
          seenCallIds.delete(m.toolCallId);
        } else {
          expect(seenCallIds.size).toBe(0);
        }
      }
    }
  });
});
