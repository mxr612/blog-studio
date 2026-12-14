import { describe, expect, test } from "vitest";
import { computeLocalSyncStateAgainstWorking } from "../electron/post-sync-compare.mjs";

function makeBaseDoc(overrides: Record<string, unknown> = {}) {
  return {
    title: "为什么AI时代最重要的是“品味”",
    summary: "",
    body: "# 正文\n\n一些思考。\n",
    status: "draft",
    tags: ["ai", "taste"],
    bibliography: "",
    citationStyle: "apa",
    updatedAt: "2026-12-09T10:00:00.000Z",
    mtimeMs: Date.parse("2026-12-09T10:00:00.000Z"),
    hasLegacyEmbeddedCitationFrontmatter: false,
    ...overrides,
  };
}

describe("computeLocalSyncStateAgainstWorking", () => {
  test("linked multi-site hidden post with locally edited summary returns modified without overwriting local", () => {
    const localFile = makeBaseDoc({
      status: "hidden",
      summary: "本地编辑的摘要",
      updatedAt: "2026-12-09T10:05:00.000Z",
      mtimeMs: Date.parse("2026-12-09T10:05:00.000Z"),
    });
    const secondaryWorking = makeBaseDoc({
      status: "draft",
      summary: "",
      updatedAt: "2026-12-09T10:01:00.000Z",
    });

    const cmp = computeLocalSyncStateAgainstWorking(
      localFile,
      secondaryWorking,
      1,
      {
        cachedBindingUpdatedAt: "2026-12-09T10:01:00.000Z",
        ignoreStatus: true,
      },
    );

    expect(cmp.syncState).toBe("modified");
    expect(cmp.needsWriteWorking).toBe(false);
  });

  test("linked multi-site hidden post with matching summary and newer mtimeMs returns synced without local rewrite", () => {
    const localFile = makeBaseDoc({
      status: "hidden",
      summary: "",
      updatedAt: "2026-12-09T10:05:00.000Z",
      mtimeMs: Date.parse("2026-12-09T10:05:00.000Z"),
    });
    const secondaryWorking = makeBaseDoc({
      status: "draft",
      summary: "",
      updatedAt: "2026-12-09T10:01:00.000Z",
    });

    const cmp = computeLocalSyncStateAgainstWorking(
      localFile,
      secondaryWorking,
      1,
      {
        cachedBindingUpdatedAt: "2026-12-09T10:01:00.000Z",
        ignoreStatus: true,
      },
    );

    expect(cmp.syncState).toBe("synced");
    expect(cmp.needsWriteWorking).toBe(false);
  });

  test("linked multi-site post with uploadedAssetMap rewriting matches remote draft", () => {
    const localFile = makeBaseDoc({
      status: "hidden",
      body: "![pic](./.assets/cover.png)\n",
      updatedAt: "2026-12-09T10:05:00.000Z",
      mtimeMs: Date.parse("2026-12-09T10:05:00.000Z"),
    });
    const secondaryWorking = makeBaseDoc({
      status: "draft",
      body: "![pic](/uploads/site-b-cover.png)\n",
      updatedAt: "2026-12-09T10:02:00.000Z",
    });

    const cmp = computeLocalSyncStateAgainstWorking(
      localFile,
      secondaryWorking,
      2,
      {
        cachedBindingUpdatedAt: "2026-12-09T10:02:00.000Z",
        uploadedAssetMap: {
          "./.assets/cover.png": "/uploads/site-b-cover.png",
        },
        ignoreStatus: true,
      },
    );

    expect(cmp.syncState).toBe("synced");
  });

  test("returns modified when local editable content genuinely differs", () => {
    const localFile = makeBaseDoc({
      status: "hidden",
      body: "# 正文\n\n本地刚新增了一段文字。\n",
      updatedAt: "2026-12-09T10:06:00.000Z",
      mtimeMs: Date.parse("2026-12-09T10:06:00.000Z"),
    });
    const secondaryWorking = makeBaseDoc({
      status: "draft",
      body: "# 正文\n\n一些思考。\n",
      updatedAt: "2026-12-09T10:01:00.000Z",
    });

    const cmp = computeLocalSyncStateAgainstWorking(
      localFile,
      secondaryWorking,
      3,
      {
        cachedBindingUpdatedAt: "2026-12-09T10:01:00.000Z",
        ignoreStatus: true,
      },
    );

    expect(cmp.syncState).toBe("modified");
    expect(cmp.needsWriteWorking).toBe(false);
  });

  test("single-site post mirrors newer server summary without marking modified", () => {
    const localFile = makeBaseDoc({
      status: "published",
      summary: "",
      updatedAt: "2026-12-09T10:00:00.000Z",
      mtimeMs: Date.parse("2026-12-09T10:00:00.000Z"),
    });
    const remoteWorking = makeBaseDoc({
      status: "published",
      summary: "服务端生成的摘要",
      updatedAt: "2026-12-09T10:03:00.000Z",
    });

    const cmp = computeLocalSyncStateAgainstWorking(
      localFile,
      remoteWorking,
      4,
    );

    expect(cmp.syncState).toBe("synced");
    expect(cmp.needsWriteWorking).toBe(true);
  });

  test("single-site post with locally edited summary returns modified without local overwrite", () => {
    const localFile = makeBaseDoc({
      status: "published",
      summary: "作者手动修改的摘要",
      updatedAt: "2026-12-09T10:00:00.000Z",
      mtimeMs: Date.parse("2026-12-09T10:05:00.000Z"),
    });
    const remoteWorking = makeBaseDoc({
      status: "published",
      summary: "服务端原摘要",
      updatedAt: "2026-12-09T10:00:00.000Z",
    });

    const cmp = computeLocalSyncStateAgainstWorking(
      localFile,
      remoteWorking,
      5,
    );

    expect(cmp.syncState).toBe("modified");
    expect(cmp.needsWriteWorking).toBe(false);
  });

  test("mirrors regenerated AI summary even when cachedBindingUpdatedAt matches working.updatedAt", () => {
    const localFile = makeBaseDoc({
      status: "published",
      summary: "旧 AI 摘要",
      updatedAt: "2026-12-09T10:00:00.000Z",
      mtimeMs: Date.parse("2026-12-09T10:00:00.000Z"),
    });
    const remoteWorking = makeBaseDoc({
      status: "published",
      summary: "新生成的 AI 摘要",
      updatedAt: "2026-12-09T10:05:00.000Z",
    });

    const cmp = computeLocalSyncStateAgainstWorking(
      localFile,
      remoteWorking,
      6,
      {
        cachedBindingUpdatedAt: "2026-12-09T10:05:00.000Z",
        ignoreStatus: true,
        mirroredAiSummary: true,
      },
    );

    expect(cmp.syncState).toBe("synced");
    expect(cmp.needsWriteWorking).toBe(true);
    expect(cmp.generation).toBe(6);
  });

  test("returns modified when local file mtimeMs is newer than working.updatedAt even with mirroredAiSummary", () => {
    const localFile = makeBaseDoc({
      status: "published",
      summary: "旧 AI 摘要",
      updatedAt: "2026-12-09T10:00:00.000Z",
      mtimeMs: Date.parse("2026-12-09T10:10:00.000Z"),
    });
    const remoteWorking = makeBaseDoc({
      status: "published",
      summary: "新生成的 AI 摘要",
      updatedAt: "2026-12-09T10:05:00.000Z",
    });

    const cmp = computeLocalSyncStateAgainstWorking(
      localFile,
      remoteWorking,
      7,
      {
        cachedBindingUpdatedAt: "2026-12-09T10:05:00.000Z",
        ignoreStatus: true,
        mirroredAiSummary: true,
      },
    );

    expect(cmp.syncState).toBe("modified");
    expect(cmp.needsWriteWorking).toBe(false);
  });
});
