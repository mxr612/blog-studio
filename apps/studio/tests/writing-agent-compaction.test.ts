import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createAssistantMessageEventStream,
  fauxAssistantMessage,
  fauxToolCall,
} from "@mariozechner/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_COMPACTION_SETTINGS,
  estimateContextTokens,
  findTokenBudgetSplitIndex,
  normalizeCompactionSettings,
  resolveCompactionBudget,
  shouldCompact,
} from "../electron/agent/compaction.mjs";
import { createWritingAgentCoordinator } from "../electron/agent/coordinator.mjs";
import { openAgentDatabase } from "../electron/agent/db.mjs";
import { readLocalPiConfig } from "../electron/agent/pi-config.mjs";
import { readUpstreamContextWindow } from "../electron/agent/settings.mjs";

const tempDirs: string[] = [];
const cleanups: Array<() => void> = [];

async function makeTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "blog-studio-compaction-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanups.length > 0) cleanups.pop()?.();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

const SAMPLE_DOC = { title: "T", tags: [], body: "正文第一段。", docRevision: 1 };

function toolTurn(k: number, resultChars: number, ts: number) {
  return [
    { role: "user", content: `问题 ${k}`, timestamp: ts },
    {
      role: "assistant",
      content: [fauxToolCall("read_article", {}, { id: `tc_${k}` })],
      stopReason: "toolUse",
      timestamp: ts + 1,
    },
    {
      role: "toolResult",
      toolCallId: `tc_${k}`,
      toolName: "read_article",
      content: [{ type: "text", text: "x".repeat(resultChars) }],
      isError: false,
      timestamp: ts + 2,
    },
    {
      role: "assistant",
      content: [{ type: "text", text: `完成 ${k}` }],
      stopReason: "stop",
      timestamp: ts + 3,
    },
  ];
}

describe("writing-agent token-budget compaction", () => {
  it("normalizes Pi-style compaction settings with Pi defaults", () => {
    expect(normalizeCompactionSettings(undefined)).toEqual(
      DEFAULT_COMPACTION_SETTINGS,
    );
    expect(
      normalizeCompactionSettings({
        enabled: false,
        reserveTokens: 8000,
        keepRecentTokens: "bad",
      }),
    ).toEqual({ enabled: false, reserveTokens: 8000, keepRecentTokens: 20_000 });
  });

  it("prefers provider usage, ignores aborted turns and stale usage in a kept tail", () => {
    const user = { role: "user", content: "x".repeat(400), timestamp: 1 };
    const withUsage = {
      role: "assistant",
      content: [{ type: "text", text: "ok" }],
      stopReason: "stop",
      usage: { input: 9000, output: 1000, cacheRead: 0, cacheWrite: 0, totalTokens: 10_000 },
      timestamp: 2,
    };
    const after = { role: "user", content: "y".repeat(400), timestamp: 3 };
    expect(estimateContextTokens([user, withUsage, after])).toBe(10_100);

    const aborted = { ...withUsage, stopReason: "aborted" };
    expect(estimateContextTokens([user, aborted])).toBe(101);

    const summary = {
      role: "custom",
      customType: "compaction-summary",
      summary: "s".repeat(40),
      keptTailCount: 2,
      timestamp: 0,
    };
    // withUsage sits inside the kept tail -> its usage predates compaction
    expect(estimateContextTokens([summary, user, withUsage, after])).toBe(
      10 + 100 + 1 + 100,
    );
    // Legacy summary without keptTailCount never trusts usage
    const { keptTailCount: _k, ...legacy } = summary;
    expect(estimateContextTokens([legacy, user, withUsage])).toBe(10 + 100 + 1);
  });

  it("compacts only past window minus reserve and keeps ~keepRecentTokens at a safe boundary", () => {
    const settings = { ...DEFAULT_COMPACTION_SETTINGS };
    expect(shouldCompact(183_616, 200_000, settings)).toBe(false);
    expect(shouldCompact(183_617, 200_000, settings)).toBe(true);
    expect(shouldCompact(999_999, 200_000, { ...settings, enabled: false })).toBe(false);

    // 6 turns, each tool result ~5000 tokens
    const messages = Array.from({ length: 6 }, (_, k) =>
      toolTurn(k, 20_000, k * 10),
    ).flat();
    const split = findTokenBudgetSplitIndex(messages, 12_000);
    expect(split).toBeGreaterThan(0);
    expect(messages[split]?.role).toBe("user");
    const kept = messages
      .slice(split)
      .reduce((sum, m: any) => sum + (m.role === "toolResult" ? 5000 : 0), 0);
    expect(kept).toBeGreaterThanOrEqual(12_000);
    // Whole session fits inside keepRecentTokens -> nothing to summarize
    expect(findTokenBudgetSplitIndex(messages, 1_000_000)).toBe(-1);
  });

  it("clamps the kept tail for small windows and falls back to 128K", () => {
    const settings = { ...DEFAULT_COMPACTION_SETTINGS };
    expect(resolveCompactionBudget({ contextWindow: 32_000 }, settings)).toEqual({
      contextWindow: 32_000,
      keepRecentTokens: 7_808,
    });
    expect(resolveCompactionBudget(null, settings)).toEqual({
      contextWindow: 128_000,
      keepRecentTokens: 20_000,
    });
  });

  it("reads upstream context-window fields from common /models shapes", () => {
    expect(readUpstreamContextWindow({ id: "a", context_length: 65_536 })).toBe(65_536);
    expect(readUpstreamContextWindow({ inputTokenLimit: 1_048_576 })).toBe(1_048_576);
    expect(readUpstreamContextWindow({ max_model_len: 32_768 })).toBe(32_768);
    expect(
      readUpstreamContextWindow({ top_provider: { context_length: 131_072 } }),
    ).toBe(131_072);
    expect(readUpstreamContextWindow({ id: "b" })).toBeNull();
  });

  it("reads compaction overrides from local Pi settings.json", async () => {
    const dir = await makeTempDir();
    const piDir = path.join(dir, ".pi");
    await mkdir(piDir, { recursive: true });
    await writeFile(
      path.join(piDir, "settings.json"),
      JSON.stringify({ compaction: { reserveTokens: 4096, keepRecentTokens: 8000 } }),
    );
    const cfg = readLocalPiConfig({ piAgentDir: piDir, env: {} });
    expect(cfg.compaction).toEqual({
      enabled: true,
      reserveTokens: 4096,
      keepRecentTokens: 8000,
    });
    const empty = readLocalPiConfig({ piAgentDir: path.join(dir, "none"), env: {} });
    expect(empty.compaction).toEqual(DEFAULT_COMPACTION_SETTINGS);
  });

  it("uses the upstream-reported window for unknown compatible models", async () => {
    const dir = await makeTempDir();
    const db = openAgentDatabase(":memory:");
    const summaryCalls: number[] = [];
    let reportedWindow = 40_000;

    const coordinator = createWritingAgentCoordinator({
      db,
      settingsPath: path.join(dir, "agent-settings.json"),
      piAgentDir: path.join(dir, ".pi"),
      homeDir: dir,
      probeLoginShell: false,
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            data: [{ id: "relay-model", context_length: reportedWindow }],
          }),
        )) as unknown as typeof fetch,
      completeFn: async (_model, context) => {
        summaryCalls.push(context.messages.length);
        return fauxAssistantMessage("- 摘要");
      },
      streamFn: () => {
        const msg = fauxAssistantMessage("好的。");
        const stream = createAssistantMessageEventStream();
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
      provider: "openai-compatible",
      baseUrl: "https://relay.example/v1",
      model: "relay-model",
      models: ["relay-model"],
      apiKey: "sk-relay",
    });

    const created = await coordinator.createComment("s1", "doc:relay", {
      scopeType: "document",
      prompt: "开始",
      document: SAMPLE_DOC,
    });
    // ~45K estimated tokens: under the 128K fallback, over 40K - 16K reserve
    db.appendSessionEntries(
      created.id,
      Array.from({ length: 6 }, (_, k) => toolTurn(k, 30_000, 100 + k * 10)).flat(),
    );

    await coordinator.replyComment("s1", "doc:relay", {
      commentId: created.id,
      prompt: "继续",
      document: SAMPLE_DOC,
    });
    expect(summaryCalls).toHaveLength(0);

    const listed = await coordinator.listRemoteModels({});
    expect(listed.ok).toBe(true);
    reportedWindow = 0;

    await coordinator.replyComment("s1", "doc:relay", {
      commentId: created.id,
      prompt: "再继续",
      document: SAMPLE_DOC,
    });
    expect(summaryCalls.length).toBeGreaterThanOrEqual(1);

    // Earlier turns still render in full after compaction
    const detail = coordinator.getComment("s1", "doc:relay", created.id, SAMPLE_DOC.body);
    expect(detail?.messages.some((m: any) => m.text === "完成 0")).toBe(true);
  });
});
