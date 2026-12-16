import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  deduplicateSiteLocalsForAutoSync,
  deduplicateUnconsumedSiteLocals,
  indexSiteLocalsByIdAndSlug,
  matchSiteLocalsForRemote,
  pickCanonicalLocalPost,
} from "../electron/local-post-dedup.mjs";

function makeLocal(overrides: Record<string, unknown> = {}) {
  const filename = String(overrides.filename ?? "post.md");
  const filePath = String(
    overrides.filePath ?? `/tmp/site-ws/${filename}`,
  );
  return {
    filePath,
    filename,
    id: undefined as string | undefined,
    slug: "post",
    title: "Sample Post",
    summary: "",
    body: "# Hello\n\nBody text.\n",
    status: "draft",
    tags: ["notes"],
    bibliography: "",
    citationStyle: "apa",
    updatedAt: "2026-12-15T10:00:00.000Z",
    mtimeMs: Date.parse("2026-12-15T10:00:00.000Z"),
    ...overrides,
  };
}

describe("local-post-dedup", () => {
  test("pickCanonicalLocalPost handles empty/single arrays, slug preference when equal, and newest mtime when diverged", () => {
    expect(pickCanonicalLocalPost([])).toBeNull();

    const solo = makeLocal({ filename: "solo.md" });
    expect(pickCanonicalLocalPost([solo])).toBe(solo);

    const legacyEqual = makeLocal({
      filename: "post.md",
      id: "id-1",
      slug: "draft-2898179b",
      mtimeMs: Date.parse("2026-12-15T12:00:00.000Z"),
    });
    const slugEqual = makeLocal({
      filename: "draft-2898179b.md",
      id: "id-1",
      slug: "draft-2898179b",
      mtimeMs: Date.parse("2026-12-10T12:00:00.000Z"),
    });
    expect(
      pickCanonicalLocalPost([legacyEqual, slugEqual], {
        slug: "draft-2898179b",
      }),
    ).toBe(slugEqual);

    const olderDiverged = makeLocal({
      filename: "post-1a099159.md",
      id: "id-2",
      slug: "post-1a099159",
      body: "Older remote copy.\n",
      updatedAt: "2026-12-15T10:00:00.000Z",
      mtimeMs: Date.parse("2026-12-15T10:00:00.000Z"),
    });
    const newerDiverged = makeLocal({
      filename: "draft-85ee3c5e.md",
      id: "id-2",
      slug: "post-1a099159",
      body: "Newer local edit.\n",
      updatedAt: "2026-12-15T11:00:00.000Z",
      mtimeMs: Date.parse("2026-12-15T11:00:00.000Z"),
    });
    expect(
      pickCanonicalLocalPost([olderDiverged, newerDiverged], {
        slug: "post-1a099159",
      }),
    ).toBe(newerDiverged);
  });

  test("deduplicateSiteLocalsForAutoSync skips linked paths & skipRemoteIds, collapses duplicate ids, and keeps id-less drafts", () => {
    const linkedOutsidePath = path.resolve("/tmp/local-ws/post-2.md");
    const orphanLinkedDup = makeLocal({
      filePath: "/tmp/site-ws/post-2.md",
      filename: "post-2.md",
      id: "id-linked",
      slug: "post-2",
    });
    const linkedSameDir = makeLocal({
      filePath: "/tmp/site-ws/draft-2d84.md",
      filename: "draft-2d84.md",
      id: "id-linked-2",
      slug: "published-slug",
    });
    const dupOfSameDirLinked = makeLocal({
      filePath: "/tmp/site-ws/published-slug.md",
      filename: "published-slug.md",
      id: "id-linked-2",
      slug: "published-slug",
    });
    const unlinkedLegacy = makeLocal({
      filePath: "/tmp/site-ws/post.md",
      filename: "post.md",
      id: "id-unlinked",
      slug: "draft-2898179b",
    });
    const unlinkedSlug = makeLocal({
      filePath: "/tmp/site-ws/draft-2898179b.md",
      filename: "draft-2898179b.md",
      id: "id-unlinked",
      slug: "draft-2898179b",
    });
    const newDraftA = makeLocal({
      filePath: "/tmp/site-ws/new-a.md",
      filename: "new-a.md",
      id: undefined,
      slug: "new-a",
      title: "New Draft A",
    });
    const newDraftB = makeLocal({
      filePath: "/tmp/site-ws/new-b.md",
      filename: "new-b.md",
      id: undefined,
      slug: "new-b",
      title: "New Draft B",
    });

    const res = deduplicateSiteLocalsForAutoSync(
      [
        orphanLinkedDup,
        linkedSameDir,
        dupOfSameDirLinked,
        unlinkedLegacy,
        unlinkedSlug,
        newDraftA,
        newDraftB,
      ],
      {
        skipLocalPaths: new Set([
          linkedOutsidePath,
          path.resolve(linkedSameDir.filePath),
        ]),
        skipRemoteIds: new Set(["id-linked", "id-linked-2"]),
        remoteById: new Map([
          ["id-unlinked", { id: "id-unlinked", slug: "draft-2898179b" }],
        ]),
      },
    );

    expect(res.canonicalLocals).toEqual([newDraftA, newDraftB, unlinkedSlug]);
    expect(res.duplicateLocals).toEqual([
      orphanLinkedDup,
      dupOfSameDirLinked,
      unlinkedLegacy,
    ]);
  });

  test("indexSiteLocalsByIdAndSlug + matchSiteLocalsForRemote capture all same-id files in Pass 2", () => {
    const legacy = makeLocal({
      filePath: "/tmp/site-ws/post.md",
      filename: "post.md",
      id: "6b14d119",
      slug: "draft-2898179b",
    });
    const bySlug = makeLocal({
      filePath: "/tmp/site-ws/draft-2898179b.md",
      filename: "draft-2898179b.md",
      id: "6b14d119",
      slug: "draft-2898179b",
    });
    const noIdSameSlug = makeLocal({
      filePath: "/tmp/site-ws/legacy-no-id.md",
      filename: "legacy-no-id.md",
      id: undefined,
      slug: "legacy-slug",
    });
    const otherIdSameSlug = makeLocal({
      filePath: "/tmp/site-ws/other-id.md",
      filename: "other-id.md",
      id: "different-id",
      slug: "legacy-slug",
    });

    const index = indexSiteLocalsByIdAndSlug([
      legacy,
      bySlug,
      noIdSameSlug,
      otherIdSameSlug,
    ]);
    const consumed = new Set<string>();

    const first = matchSiteLocalsForRemote(
      index,
      { id: "6b14d119", slug: "draft-2898179b" },
      consumed,
    );
    expect(first.canonical).toBe(bySlug);
    expect(first.allMatches).toEqual([legacy, bySlug]);

    for (const m of first.allMatches) {
      consumed.add(path.resolve(m.filePath));
    }
    const repeat = matchSiteLocalsForRemote(
      index,
      { id: "6b14d119", slug: "draft-2898179b" },
      consumed,
    );
    expect(repeat.canonical).toBeNull();
    expect(repeat.allMatches).toEqual([]);

    const slugFallback = matchSiteLocalsForRemote(
      index,
      { id: "remote-legacy", slug: "legacy-slug" },
      consumed,
    );
    expect(slugFallback.canonical).toBe(noIdSameSlug);
    expect(slugFallback.allMatches).toEqual([noIdSameSlug]);
  });

  test("deduplicateUnconsumedSiteLocals suppresses Pass 1 linked duplicates (online/offline), deduplicates Pass 3 offline groups, and isolates per siteUrl", () => {
    const siteA = "https://www.mxr612.io";
    const siteB = "https://www.psychoscales.com";

    const linkedDupOnlineOrOffline = makeLocal({
      filePath: "/tmp/site-a/post-2.md",
      filename: "post-2.md",
      id: "post-2-id",
      slug: "post-2",
    });
    const offlineDupOld = makeLocal({
      filePath: "/tmp/site-a/post.md",
      filename: "post.md",
      id: "unlinked-id",
      slug: "draft-2898",
      body: "Old content\n",
      mtimeMs: Date.parse("2026-12-08T00:00:00.000Z"),
    });
    const offlineDupNew = makeLocal({
      filePath: "/tmp/site-a/draft-2898.md",
      filename: "draft-2898.md",
      id: "unlinked-id",
      slug: "draft-2898",
      body: "New content\n",
      mtimeMs: Date.parse("2026-12-15T16:49:00.000Z"),
    });
    const localDraft1 = makeLocal({
      filePath: "/tmp/site-a/local-1.md",
      filename: "local-1.md",
      id: undefined,
      slug: "local-1",
    });
    const localDraft2 = makeLocal({
      filePath: "/tmp/site-a/local-2.md",
      filename: "local-2.md",
      id: undefined,
      slug: "local-2",
    });

    const consumedSitePostIds = new Set([`${siteA}\0post-2-id`]);
    const siteARes = deduplicateUnconsumedSiteLocals(
      [
        linkedDupOnlineOrOffline,
        offlineDupOld,
        offlineDupNew,
        localDraft1,
        localDraft2,
      ],
      {
        consumedLocalPaths: new Set(),
        consumedSitePostIds,
        siteUrl: siteA,
      },
    );

    expect(siteARes.canonicalLocals).toEqual([
      localDraft1,
      localDraft2,
      offlineDupNew,
    ]);
    expect(siteARes.suppressedDuplicates).toEqual([
      linkedDupOnlineOrOffline,
      offlineDupOld,
    ]);

    // Same postId on a different siteUrl must not be suppressed
    const siteBSameId = makeLocal({
      filePath: "/tmp/site-b/post-2.md",
      filename: "post-2.md",
      id: "post-2-id",
      slug: "post-2",
    });
    const siteBRes = deduplicateUnconsumedSiteLocals([siteBSameId], {
      consumedLocalPaths: new Set(),
      consumedSitePostIds,
      siteUrl: siteB,
    });
    expect(siteBRes.canonicalLocals).toEqual([siteBSameId]);
    expect(siteBRes.suppressedDuplicates).toEqual([]);
  });
});
