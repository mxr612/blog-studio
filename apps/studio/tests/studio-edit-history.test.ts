import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  appendHistoryEntry,
  createEditHistoryStore,
  mergeHistories,
  normalizeHistoryEntry,
} from "@mxr612/blog-cli/edit-history";

const base = {
  title: "T",
  tags: [],
  bibliography: "",
  citationStyle: "apa",
};

function entry(body: string, reason: string, ms: number) {
  return normalizeHistoryEntry({ ...base, body, reason }, ms);
}

describe("appendHistoryEntry", () => {
  it("drops an entry identical to the newest one", () => {
    const first = appendHistoryEntry([], entry("a", "edit", 0)).entries;
    const res = appendHistoryEntry(first, entry("a", "open", 1000));
    expect(res.changed).toBe(false);
    expect(res.entries).toHaveLength(1);
  });

  it("coalesces consecutive edits inside the window from the first one", () => {
    let list = appendHistoryEntry([], entry("a", "edit", 0)).entries;
    list = appendHistoryEntry(list, entry("ab", "edit", 10_000)).entries;
    list = appendHistoryEntry(list, entry("abc", "edit", 25_000)).entries;
    expect(list).toHaveLength(1);
    expect(list[0].body).toBe("abc");
    // Continuous typing must still produce a new entry once the window passes.
    list = appendHistoryEntry(list, entry("abcd", "edit", 31_000)).entries;
    expect(list.map((e: { body: string }) => e.body)).toEqual(["abc", "abcd"]);
  });

  it("never overwrites a snapshot taken before a non-user replacement", () => {
    let list = appendHistoryEntry(
      [],
      entry("mine", "before-external", 0),
    ).entries;
    list = appendHistoryEntry(list, entry("theirs", "edit", 1000)).entries;
    list = appendHistoryEntry(list, entry("theirs+", "edit", 2000)).entries;
    expect(list.map((e: { body: string }) => e.body)).toEqual([
      "mine",
      "theirs+",
    ]);
  });

  it("trims the oldest entries by count", () => {
    let list: unknown[] = [];
    for (let i = 0; i < 10; i += 1) {
      list = appendHistoryEntry(list, entry(`v${i}`, "open", i), {
        maxEntries: 4,
      }).entries;
    }
    expect(list.map((e) => (e as { body: string }).body)).toEqual([
      "v6",
      "v7",
      "v8",
      "v9",
    ]);
  });
});

describe("mergeHistories", () => {
  it("dedupes by id and sorts by time", () => {
    const a = entry("a", "open", 2000);
    const b = entry("b", "open", 1000);
    const merged = mergeHistories([a], [b, a]);
    expect(merged.map((e: { body: string }) => e.body)).toEqual(["b", "a"]);
  });
});

describe("createEditHistoryStore", () => {
  let dir = "";
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("persists per scope/doc and migrates keys", async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "studio-history-"));
    let now = 0;
    const store = createEditHistoryStore({ rootDir: dir, now: () => now });

    await store.record("ws", "new:1", {
      ...base,
      body: "draft",
      reason: "open",
    });
    now = 60_000;
    await store.record("ws", "post:x", {
      ...base,
      body: "other",
      reason: "open",
    });
    expect(await store.list("other-ws", "new:1")).toEqual([]);

    const merged = await store.migrate("ws", "new:1", "post:x");
    expect(merged.map((e: { body: string }) => e.body)).toEqual([
      "draft",
      "other",
    ]);
    expect(await store.list("ws", "new:1")).toEqual([]);

    // Concurrent records to one doc are serialized, none is lost.
    await Promise.all(
      ["p1", "p2", "p3"].map((body, i) => {
        now = 200_000 + i * 60_000;
        return store.record("ws", "post:x", {
          ...base,
          body,
          reason: "before-bridge",
        });
      }),
    );
    const list = await store.list("ws", "post:x");
    expect(list.map((e: { body: string }) => e.body)).toEqual([
      "draft",
      "other",
      "p1",
      "p2",
      "p3",
    ]);
  });

  it("deduplicates identical bibliography blobs across history entries and supports legacy v1", async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "studio-history-bib-"));
    let now = 0;
    const largeBib = `@article{ref1, title={${"A".repeat(4000)}}}`;
    const store = createEditHistoryStore({ rootDir: dir, now: () => now });

    await store.record("ws", "post:bib", {
      ...base,
      bibliography: largeBib,
      body: "first body",
      reason: "open",
    });
    now = 60_000;
    await store.record("ws", "post:bib", {
      ...base,
      bibliography: largeBib,
      body: "second body",
      reason: "edit",
    });
    now = 120_000;
    await store.record("ws", "post:bib", {
      ...base,
      bibliography: largeBib,
      body: "third body",
      reason: "edit",
    });

    const scopeHash = createHash("sha256")
      .update("ws")
      .digest("hex")
      .slice(0, 32);
    const docHash = createHash("sha256")
      .update("post:bib")
      .digest("hex")
      .slice(0, 32);
    const scopeDir = path.join(dir, scopeHash);
    const blobs = await readdir(path.join(scopeDir, "blobs"));
    expect(blobs).toHaveLength(1);

    const rawJson = await readFile(
      path.join(scopeDir, `${docHash}.json`),
      "utf8",
    );
    const parsedJson = JSON.parse(rawJson);
    expect(parsedJson.version).toBe(2);
    expect(rawJson).not.toContain("AAAA");

    const hydrated = await store.list("ws", "post:bib");
    expect(hydrated).toHaveLength(3);
    expect(
      hydrated.every(
        (e: { bibliography: string }) => e.bibliography === largeBib,
      ),
    ).toBe(true);

    // Legacy v1 history file with inline bibliography still loads cleanly
    const legacyDocHash = createHash("sha256")
      .update("post:legacy")
      .digest("hex")
      .slice(0, 32);
    await mkdir(scopeDir, { recursive: true });
    await writeFile(
      path.join(scopeDir, `${legacyDocHash}.json`),
      JSON.stringify({
        version: 1,
        docKey: "post:legacy",
        entries: [
          { ...entry("legacy body", "open", 0), bibliography: "@article{old}" },
        ],
      }),
      "utf8",
    );
    const legacyLoaded = await store.list("ws", "post:legacy");
    expect(legacyLoaded[0].bibliography).toBe("@article{old}");

    // Deduplicated byte budget: repeated bibliography only counts once
    const sharedBib = "B".repeat(500);
    let budgeted: unknown[] = [];
    budgeted = appendHistoryEntry(
      budgeted,
      normalizeHistoryEntry(
        { ...base, body: "v1", bibliography: sharedBib, reason: "open" },
        1,
      ),
      { maxBytes: 1200 },
    ).entries;
    budgeted = appendHistoryEntry(
      budgeted,
      normalizeHistoryEntry(
        { ...base, body: "v2", bibliography: sharedBib, reason: "open" },
        2,
      ),
      { maxBytes: 1200 },
    ).entries;
    expect(budgeted).toHaveLength(2);
  });

  it("normalizes, compares, and persists summary changes across history entries", async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "studio-history-summary-"));
    let now = 0;
    const store = createEditHistoryStore({ rootDir: dir, now: () => now });

    const legacyNormalized = normalizeHistoryEntry(
      { ...base, body: "same", reason: "open" },
      1,
    );
    expect(legacyNormalized.summary).toBe("");

    await store.record("ws", "post:sum", {
      ...base,
      summary: "第一版摘要",
      body: "same body",
      reason: "open",
    });
    now = 60_000;
    await store.record("ws", "post:sum", {
      ...base,
      summary: "第二版摘要",
      body: "same body",
      reason: "edit",
    });
    now = 90_000;
    // Identical summary + body is deduplicated
    await store.record("ws", "post:sum", {
      ...base,
      summary: "第二版摘要",
      body: "same body",
      reason: "edit",
    });

    const entries = await store.list("ws", "post:sum");
    expect(entries.map((e: { summary?: string }) => e.summary)).toEqual([
      "第一版摘要",
      "第二版摘要",
    ]);
  });
});
