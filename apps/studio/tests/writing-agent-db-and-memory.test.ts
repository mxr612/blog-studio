import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildDisplayMessages,
  createWritingAgentCoordinator,
} from "../electron/agent/coordinator.mjs";
import {
  openAgentDatabase,
  renderArticleMemory,
} from "../electron/agent/db.mjs";

const tempDirs: string[] = [];
const openedDbs: Array<{ close: () => void }> = [];

async function makeTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "blog-studio-agent-db-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (openedDbs.length > 0) {
    openedDbs.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("writing-agent sqlite database, minimal global memory & virtual inline notes", () => {
  it("initializes both :memory: and file-backed WAL databases cleanly", async () => {
    const memDb = openAgentDatabase(":memory:");
    openedDbs.push(memDb);
    expect(memDb.getMemory("acct", "doc1").version).toBe(0);

    const dir = await makeTempDir();
    const dbPath = path.join(dir, "nested", "writing-agent.db");
    const fileDb = openAgentDatabase(dbPath);
    openedDbs.push(fileDb);

    const res = fileDb.applyMemoryPatch("acct", "doc1", {
      ops: [{ op: "set_thesis", text: "面向后端工程师的实践指南" }],
      source: "user",
      reason: "initial",
    });
    expect(res.changed).toBe(true);
    expect(res.newVersion).toBe(1);
    fileDb.close();
    openedDbs.pop();

    const reopened = openAgentDatabase(dbPath);
    openedDbs.push(reopened);
    expect(reopened.getMemory("acct", "doc1").version).toBe(1);
    expect(reopened.getMemory("acct", "doc1").slots.thesisAndAudience).toBe(
      "面向后端工程师的实践指南",
    );
  });

  it("enforces CAS no-op hash guard, deterministic rendering without timestamps, and budget pruning", () => {
    const db = openAgentDatabase(":memory:");
    openedDbs.push(db);

    const first = db.applyMemoryPatch("s1", "post:1", {
      ops: [
        { op: "set_thesis", text: "讨论 Prompt Caching 设计" },
        {
          op: "upsert_item",
          slot: "toneAndStyleRules",
          id: "tone1",
          text: "保持克制专业，避免感叹号",
        },
        {
          op: "upsert_item",
          slot: "terminologyAndFacts",
          id: "term1",
          text: "统一使用「智能体」而非 Agent",
        },
      ],
      source: "user",
      reason: "set baseline",
    });
    expect(first.changed).toBe(true);
    expect(first.newVersion).toBe(1);

    const renderedV1 = renderArticleMemory(first.memory);
    expect(renderedV1).toContain('<article_memory version="1">');
    expect(renderedV1).not.toMatch(/\d{4}-\d{2}-\d{2}T/); // Zero volatile timestamps

    // Duplicate semantic text or identical update must NOT increment version
    const noop = db.applyMemoryPatch("s1", "post:1", {
      ops: [
        {
          op: "upsert_item",
          slot: "toneAndStyleRules",
          text: "保持克制专业，避免感叹号",
        },
      ],
      source: "agent",
      reason: "duplicate rule",
    });
    expect(noop.changed).toBe(false);
    expect(noop.newVersion).toBe(1);
    expect(renderArticleMemory(noop.memory)).toBe(renderedV1);

    // Budget pruning: add large non-user items and verify user rule survives while total stays bounded
    for (let i = 0; i < 20; i += 1) {
      db.applyMemoryPatch("s1", "post:1", {
        ops: [
          {
            op: "upsert_item",
            slot: "structureDecisions",
            id: `struct_${i}`,
            text: `第 ${i} 条结构决定：` + "详细说明内容".repeat(30),
          },
        ],
        source: "agent",
        reason: `bulk ${i}`,
      });
    }

    const afterBudget = db.getMemory("s1", "post:1");
    expect(renderArticleMemory(afterBudget).length).toBeLessThanOrEqual(3100);
    expect(
      afterBudget.slots.toneAndStyleRules.some((r: { id: string }) => r.id === "tone1"),
    ).toBe(true);

    // Removing non-existent id is a no-op
    const removeMissing = db.applyMemoryPatch("s1", "post:1", {
      ops: [{ op: "remove_item", slot: "toneAndStyleRules", id: "nonexistent" }],
      source: "agent",
    });
    expect(removeMissing.changed).toBe(false);

    const logs = db.listMemoryLogs("s1", "post:1");
    expect(logs.length).toBeGreaterThan(1);
    expect(logs[0]?.prevVersion).toBe(0);
    expect(logs[0]?.version).toBe(1);
  });

  it("manages virtual inline notes lifecycle and auto-detaches when anchored text or heading disappears", () => {
    const db = openAgentDatabase(":memory:");
    openedDbs.push(db);

    const markdown = [
      "# 引言",
      "",
      "第一段背景介绍。",
      "",
      "## 核心架构",
      "",
      "这里采用 WAL 模式保证写入原子性。",
      "",
      "## 总结",
      "",
      "收尾段落。",
    ].join("\n");

    const n1 = db.upsertNote("s1", "doc:1", {
      anchor: {
        exact: "这里采用 WAL 模式保证写入原子性。",
        prefix: "## 核心架构\n\n",
        suffix: "\n\n## 总结",
        headingPath: ["核心架构"],
        approxCharOffset: 30,
      },
      text: "此处 WAL 细节故意简写，第 4 节不再重复",
      source: "agent",
      sourceCommentId: "cmt_1",
    });

    const n2 = db.upsertNote("s1", "doc:1", {
      sectionHeading: "总结",
      text: "结尾需呼应引言的延迟问题",
      source: "agent",
    });

    // Updating virtual inline notes NEVER touches global memory version
    expect(db.getMemory("s1", "doc:1").version).toBe(0);

    const active1 = db.resolveActiveNotesForMarkdown("s1", "doc:1", markdown);
    expect(active1).toHaveLength(2);
    expect(active1[0]?.note.id).toBe(n1.id);
    expect(active1[0]?.startLine).toBe(7);
    expect(active1[0]?.headingIndex).toBe(1);
    expect(active1[1]?.note.id).toBe(n2.id);
    expect(active1[1]?.startLine).toBe(9);

    // Delete the paragraph anchored by n1 and remove the 总结 heading
    const editedMarkdown = [
      "# 引言",
      "",
      "第一段背景介绍。",
      "",
      "## 核心架构",
      "",
      "已经换成全新写法。",
    ].join("\n");

    const active2 = db.resolveActiveNotesForMarkdown("s1", "doc:1", editedMarkdown);
    expect(active2).toHaveLength(0);

    const detachedNotes = db.listNotes("s1", "doc:1", { status: "detached" });
    expect(detachedNotes.map((n: { id: string }) => n.id).sort()).toEqual(
      [n1.id, n2.id].sort(),
    );
  });

  it("atomically migrates global memory, logs, virtual notes, threads, messages, and proposals across docKeys", () => {
    const db = openAgentDatabase(":memory:");
    openedDbs.push(db);

    db.applyMemoryPatch("s1", "new:123", {
      ops: [{ op: "set_thesis", text: "草稿阶段的论点" }],
      source: "agent",
    });
    db.upsertNote("s1", "new:123", {
      sectionHeading: "引言",
      text: "局部备注",
      source: "agent",
    });
    const thread = db.createThread("s1", "new:123", {
      scopeType: "document",
      title: "审校全文",
    });
    db.appendSessionEntries(thread.id, [
      { role: "user", content: "请看结构", timestamp: 1 },
    ]);
    const prop = db.createProposal(thread.id, {
      targetText: "旧句",
      replacement: "新句",
      rationale: "更通顺",
    });

    const ok = db.migrateDoc("s1", "new:123", "post:456");
    expect(ok).toBe(true);

    expect(db.getMemory("s1", "new:123").version).toBe(0);
    expect(db.getMemory("s1", "post:456").version).toBe(1);
    expect(db.listMemoryLogs("s1", "post:456")).toHaveLength(1);
    expect(db.listNotes("s1", "new:123")).toHaveLength(0);
    expect(db.listNotes("s1", "post:456")).toHaveLength(1);
    expect(db.listThreads("s1", "new:123")).toHaveLength(0);
    expect(db.listThreads("s1", "post:456")).toHaveLength(1);
    expect(db.loadSessionMessages(thread.id)).toHaveLength(1);
    expect(db.listProposals(thread.id).map((p: { id: string }) => p.id)).toEqual([
      prop.id,
    ]);
  });

  it("keeps proposals anchored to their original turn after context compaction", () => {
    const db = openAgentDatabase(":memory:");
    openedDbs.push(db);
    const thread = db.createThread("s1", "post:cmp", { scopeType: "document" });
    const u1 = { role: "user", content: "改第一段", timestamp: 1 };
    const a1 = {
      role: "assistant",
      content: [
        { type: "toolCall", id: "call_old", name: "propose_edit", arguments: {} },
      ],
      stopReason: "toolUse",
      timestamp: 2,
    };
    const r1 = {
      role: "toolResult",
      toolCallId: "call_old",
      toolName: "propose_edit",
      content: [{ type: "text", text: "ok" }],
      isError: false,
      timestamp: 3,
    };
    const a1b = {
      role: "assistant",
      content: [{ type: "text", text: "已提出修改" }],
      stopReason: "stop",
      timestamp: 4,
    };
    const u2 = { role: "user", content: "再看看结尾", timestamp: 5 };
    const a2 = {
      role: "assistant",
      content: [{ type: "text", text: "结尾没问题" }],
      stopReason: "stop",
      timestamp: 6,
    };
    db.appendSessionEntries(thread.id, [u1, a1, r1, a1b, u2, a2]);
    const prop = db.createProposal(thread.id, {
      toolCallId: "call_old",
      targetText: "旧句",
      replacement: "新句",
    });
    db.updateProposalStatus(thread.id, prop.id, "accepted");

    // Compaction keeps the last two messages and re-appends them after the marker.
    db.appendCompaction(thread.id, "之前讨论了第一段", null);
    db.appendSessionEntries(thread.id, [u2, a2]);
    const u3 = { role: "user", content: "谢谢", timestamp: 7 };
    db.appendSessionEntries(thread.id, [u3]);

    // LLM context only sees the summary + tail; the old tool call is gone.
    const context = db.loadSessionMessages(thread.id);
    expect(context.map((m: { role: string }) => m.role)).toEqual([
      "custom",
      "user",
      "assistant",
      "user",
    ]);

    // Display keeps the full transcript once, without duplicating the kept tail.
    const display = db.loadDisplayMessages(thread.id);
    expect(display).toEqual([u1, a1, r1, a1b, u2, a2, u3]);

    const rendered = buildDisplayMessages(display, db.listProposals(thread.id));
    const firstAssistant = rendered.find(
      (m: { role: string }) => m.role === "assistant",
    );
    expect(
      firstAssistant.blocks.some(
        (b: { type: string; proposalId?: string }) =>
          b.type === "proposal" && b.proposalId === prop.id,
      ),
    ).toBe(true);
  });

  it("allows closing db and coordinator more than once without throwing", async () => {
    const db = openAgentDatabase(":memory:");
    openedDbs.push(db);
    expect(() => db.close()).not.toThrow();
    expect(() => db.close()).not.toThrow();

    const dir = await makeTempDir();
    const coordinator = createWritingAgentCoordinator({
      dbPath: ":memory:",
      settingsPath: path.join(dir, "settings.json"),
      homeDir: dir,
      piAgentDir: path.join(dir, ".pi"),
      probeLoginShell: false,
    });
    openedDbs.push(coordinator);
    expect(() => coordinator.close()).not.toThrow();
    expect(() => coordinator.close()).not.toThrow();
  });
});
