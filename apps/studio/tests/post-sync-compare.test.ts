import { describe, expect, test } from "vitest";
import { computePostSyncHash } from "@mxr612/blog-cli/frontmatter";
import {
  canFastForwardLocalForBindings,
  compareLocalAgainstMetadataSummary,
  computeLocalSyncStateAgainstWorking,
  isLocalFileUntouchedSinceSync,
  isMetadataOnlyRemotePost,
  isRemoteSnapshotStale,
  orderRecordBindingsBlogFirst,
  remoteEffectiveUpdatedAt,
  shouldPreferLocalContent,
} from "../electron/post-sync-compare.mjs";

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

  test("fast-forwards untouched local mirror matching syncedHash even when remote body and title changed", () => {
    const base = makeBaseDoc({ status: "published" });
    const syncedHash = computePostSyncHash(base);
    const localFile = {
      ...base,
      syncedHash,
      // Simulate clock skew / touch on disk making mtimeMs newer than remote updatedAt
      mtimeMs: Date.parse("2026-12-09T10:30:00.000Z"),
    };
    const remoteWorking = makeBaseDoc({
      status: "published",
      title: "为什么AI时代最重要的是“品味”（修订版）",
      body: "# 正文\n\n已迁移图片：![cover](/uploads/cover.webp)\n",
      tags: ["ai", "taste", "updated"],
      updatedAt: "2026-12-09T10:15:00.000Z",
    });

    expect(isLocalFileUntouchedSinceSync(localFile)).toBe(true);
    const cmp = computeLocalSyncStateAgainstWorking(
      localFile,
      remoteWorking,
      8,
    );

    expect(cmp.syncState).toBe("synced");
    expect(cmp.needsWriteWorking).toBe(true);
    expect(cmp.generation).toBe(8);
  });

  test("protects local mirror when content changed away from syncedHash and remote also updated", () => {
    const base = makeBaseDoc({ status: "published" });
    const syncedHash = computePostSyncHash(base);
    const localFile = {
      ...base,
      body: "# 正文\n\n本地离线写了新段落。\n",
      syncedHash,
      mtimeMs: Date.parse("2026-12-09T10:20:00.000Z"),
    };
    const remoteWorking = makeBaseDoc({
      status: "published",
      body: "# 正文\n\nCLI 更新的远程内容。\n",
      updatedAt: "2026-12-09T10:25:00.000Z",
    });

    expect(isLocalFileUntouchedSinceSync(localFile)).toBe(false);
    const cmp = computeLocalSyncStateAgainstWorking(
      localFile,
      remoteWorking,
      9,
    );

    expect(cmp.syncState).toBe("modified");
    expect(cmp.needsWriteWorking).toBe(false);
  });

  test("fast-forwards legacy single-site mirror without syncedHash when server updatedAt is strictly newer than mtimeMs", () => {
    const localFile = makeBaseDoc({
      status: "published",
      body: "# 正文\n\n旧外链 ![img](https://old.example.com/a.png)\n",
      updatedAt: "2026-12-09T10:00:00.000Z",
      mtimeMs: Date.parse("2026-12-09T10:00:00.000Z"),
    });
    const remoteWorking = makeBaseDoc({
      status: "published",
      body: "# 正文\n\n新本地图 ![img](/uploads/a.png)\n",
      updatedAt: "2026-12-09T10:12:00.000Z",
    });

    const cmp = computeLocalSyncStateAgainstWorking(
      localFile,
      remoteWorking,
      10,
    );

    expect(cmp.syncState).toBe("synced");
    expect(cmp.needsWriteWorking).toBe(true);
    expect(cmp.generation).toBe(10);
  });

  test("keeps legacy mirror modified when local mtimeMs is newer than remote updatedAt", () => {
    const localFile = makeBaseDoc({
      status: "published",
      body: "# 正文\n\n本地改动尚未同步。\n",
      updatedAt: "2026-12-09T10:00:00.000Z",
      mtimeMs: Date.parse("2026-12-09T10:20:00.000Z"),
    });
    const remoteWorking = makeBaseDoc({
      status: "published",
      body: "# 正文\n\n远程也有改动。\n",
      updatedAt: "2026-12-09T10:12:00.000Z",
    });

    const cmp = computeLocalSyncStateAgainstWorking(
      localFile,
      remoteWorking,
      11,
    );

    expect(cmp.syncState).toBe("modified");
    expect(cmp.needsWriteWorking).toBe(false);
  });

  test("single-site post detects excludeFromRss differences while multi-site ignoreStatus ignores them", () => {
    const localFile = makeBaseDoc({
      status: "published",
      excludeFromRss: true,
    });
    const remoteWorking = makeBaseDoc({
      status: "published",
      excludeFromRss: false,
    });

    expect(
      computeLocalSyncStateAgainstWorking(localFile, remoteWorking, 5)
        .syncState,
    ).toBe("modified");
    expect(
      computeLocalSyncStateAgainstWorking(localFile, remoteWorking, 5, {
        ignoreStatus: true,
      }).syncState,
    ).toBe("synced");
  });
});

describe("multi-site blog+WeChat fast-forward helpers", () => {
  const isWechat = (url: unknown) =>
    typeof url === "string" && url.startsWith("wechat://");

  test("canFastForwardLocalForBindings allows at most one blog binding regardless of WeChat bindings", () => {
    expect(
      canFastForwardLocalForBindings(
        ["https://blog.example.com", "wechat://wx1"],
        isWechat,
      ),
    ).toBe(true);
    expect(
      canFastForwardLocalForBindings(
        ["https://blog.example.com", "wechat://wx1", "wechat://wx2"],
        isWechat,
      ),
    ).toBe(true);
    expect(
      canFastForwardLocalForBindings(
        ["https://blog-a.example.com", "https://blog-b.example.com"],
        isWechat,
      ),
    ).toBe(false);
    expect(
      canFastForwardLocalForBindings(
        [
          "https://blog-a.example.com",
          "https://blog-b.example.com",
          "wechat://wx1",
        ],
        isWechat,
      ),
    ).toBe(false);
  });

  test("orderRecordBindingsBlogFirst places blog bindings before WeChat bindings preserving order", () => {
    const entries: Array<[string, { postId: string }]> = [
      ["wechat://wx1", { postId: "w1" }],
      ["https://blog-a.example.com", { postId: "b1" }],
      ["wechat://wx2", { postId: "w2" }],
      ["https://blog-b.example.com", { postId: "b2" }],
    ];
    expect(
      orderRecordBindingsBlogFirst(entries, isWechat).map(([url]) => url),
    ).toEqual([
      "https://blog-a.example.com",
      "https://blog-b.example.com",
      "wechat://wx1",
      "wechat://wx2",
    ]);
  });

  test("shouldPreferLocalContent ignores modified one-way WeChat bindings when blog binding is synced", () => {
    const localFile = makeBaseDoc();
    expect(
      shouldPreferLocalContent({
        localFile,
        siteBindings: [
          { siteUrl: "https://blog.example.com", syncState: "synced" },
          { siteUrl: "wechat://wx1", syncState: "modified" },
        ],
        isWechatFn: isWechat,
      }),
    ).toBe(false);
    expect(
      shouldPreferLocalContent({
        localFile,
        siteBindings: [
          { siteUrl: "https://blog.example.com", syncState: "modified" },
          { siteUrl: "wechat://wx1", syncState: "synced" },
        ],
        isWechatFn: isWechat,
      }),
    ).toBe(true);
    expect(
      shouldPreferLocalContent({
        localFile,
        siteBindings: [{ siteUrl: "wechat://wx1", syncState: "synced" }],
        isWechatFn: isWechat,
      }),
    ).toBe(true);
    expect(
      shouldPreferLocalContent({
        localFile,
        siteBindings: [],
        isWechatFn: isWechat,
      }),
    ).toBe(true);
  });
});

describe("metadata summary and stale-snapshot guards", () => {
  test("detects metadataOnly summaries and selects draft timestamp when live with draft", () => {
    expect(
      isMetadataOnlyRemotePost({ id: "1", title: "a", metadataOnly: true }),
    ).toBe(true);
    expect(isMetadataOnlyRemotePost({ id: "1", title: "a" })).toBe(true);
    expect(isMetadataOnlyRemotePost({ id: "1", title: "a", body: "" })).toBe(
      false,
    );

    expect(
      remoteEffectiveUpdatedAt({
        status: "published",
        hasDraft: true,
        draftUpdatedAt: "2026-12-29T20:40:00.000Z",
        updatedAt: "2026-12-29T20:30:00.000Z",
      }),
    ).toBe("2026-12-29T20:40:00.000Z");
    expect(
      remoteEffectiveUpdatedAt({
        status: "published",
        hasDraft: false,
        draftUpdatedAt: "2026-12-29T20:40:00.000Z",
        updatedAt: "2026-12-29T20:30:00.000Z",
      }),
    ).toBe("2026-12-29T20:30:00.000Z");
  });

  test("isRemoteSnapshotStale catches post-fetch mutations, newer lastSyncedAt, and older remote updatedAt", () => {
    const baseRemote = {
      status: "draft",
      updatedAt: "2026-12-29T20:38:00.000Z",
    };
    const fetchedAtMs = Date.parse("2026-12-29T20:39:00.000Z");

    expect(
      isRemoteSnapshotStale({
        remote: baseRemote,
        cachedBinding: {
          updatedAt: "2026-12-29T20:38:00.000Z",
          lastSyncedAt: "2026-12-29T20:38:05.000Z",
        },
        fetchedAtMs,
        lastMutationMs: 0,
      }),
    ).toBe(false);

    expect(
      isRemoteSnapshotStale({
        remote: baseRemote,
        cachedBinding: {
          updatedAt: "2026-12-29T20:38:00.000Z",
          lastSyncedAt: "2026-12-29T20:38:05.000Z",
        },
        fetchedAtMs,
        lastMutationMs: Date.parse("2026-12-29T20:39:25.000Z"),
      }),
    ).toBe(true);

    expect(
      isRemoteSnapshotStale({
        remote: baseRemote,
        cachedBinding: {
          updatedAt: "2026-12-29T20:39:25.000Z",
          lastSyncedAt: "2026-12-29T20:39:26.000Z",
        },
        fetchedAtMs,
        lastMutationMs: 0,
      }),
    ).toBe(true);

    expect(
      isRemoteSnapshotStale({
        remote: baseRemote,
        cachedBinding: {
          updatedAt: "2026-12-29T20:39:25.000Z",
        },
        fetchedAtMs,
        lastMutationMs: 0,
      }),
    ).toBe(true);
  });

  test("compareLocalAgainstMetadataSummary avoids hydration when untouched and unchanged, hydrates when remote changed, protects local edits", () => {
    const base = makeBaseDoc({ status: "published" });
    const syncedHash = computePostSyncHash(base);
    const untouched = { ...base, syncedHash };

    expect(
      compareLocalAgainstMetadataSummary(untouched, {
        status: "published",
        excludeFromRss: false,
        title: base.title,
        summary: base.summary,
        tags: base.tags,
        publishedAt: null,
        hasDraft: false,
        updatedAt: base.updatedAt,
        metadataOnly: true,
      }),
    ).toEqual({ syncState: "synced", needsHydrate: false });

    expect(
      compareLocalAgainstMetadataSummary(untouched, {
        status: "published",
        excludeFromRss: false,
        title: base.title,
        summary: base.summary,
        tags: base.tags,
        publishedAt: null,
        hasDraft: false,
        updatedAt: "2026-12-09T10:20:00.000Z",
        metadataOnly: true,
      }),
    ).toEqual({ syncState: "synced", needsHydrate: true });

    const edited = {
      ...base,
      syncedHash,
      body: "# 正文\n\n本地刚改。\n",
      mtimeMs: Date.parse("2026-12-09T10:25:00.000Z"),
    };
    expect(
      compareLocalAgainstMetadataSummary(edited, {
        status: "published",
        excludeFromRss: false,
        title: base.title,
        summary: base.summary,
        tags: base.tags,
        publishedAt: null,
        hasDraft: false,
        updatedAt: "2026-12-09T10:20:00.000Z",
        metadataOnly: true,
      }),
    ).toEqual({ syncState: "modified", needsHydrate: false });
  });
});
