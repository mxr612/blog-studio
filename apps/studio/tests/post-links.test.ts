import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createEmptyPostLinksStore,
  defaultPostLinksPath,
  deleteRecord,
  findOrCreateRecord,
  findRecordByDocId,
  findRecordByLocalPath,
  findRecordBySitePost,
  findRecordBySlug,
  groupUnlinkedRemotePostsBySlug,
  pickCanonicalSlug,
  readPostLinks,
  recordUploadedAsset,
  removeRecordBinding,
  resolveLocalWorkspaceDir,
  resolveTargetSharedSlug,
  setRecordTargets,
  upsertRecordBinding,
  writePostLinks,
} from "../electron/post-links.mjs";

const tempDirs: string[] = [];

async function makeTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "post-links-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("post-links store", () => {
  it("resolves env overrides for links path and local workspace dir", () => {
    expect(
      defaultPostLinksPath({ POST_CLI_POST_LINKS: "/tmp/custom-links.json" }),
    ).toBe(path.resolve("/tmp/custom-links.json"));

    expect(
      resolveLocalWorkspaceDir({ POST_CLI_WORKSPACE: "/tmp/ws-root" }),
    ).toBe(path.join(path.resolve("/tmp/ws-root"), "local"));
  });

  it("returns an empty store when missing or corrupt", async () => {
    const dir = await makeTempDir();
    const missing = path.join(dir, "missing.json");
    expect(await readPostLinks(missing)).toEqual(createEmptyPostLinksStore());

    const corrupt = path.join(dir, "corrupt.json");
    await writeFile(corrupt, "{not valid json", "utf8");
    expect(await readPostLinks(corrupt)).toEqual(createEmptyPostLinksStore());
  });

  it("atomically writes and reloads normalized records with restricted permissions", async () => {
    const dir = await makeTempDir();
    const storePath = path.join(dir, "sub", "post-links.json");
    const store = createEmptyPostLinksStore();
    const localFile = path.join(dir, "local", "hello.md");

    const rec = findOrCreateRecord(store, {
      docId: "doc_123",
      localFilePath: localFile,
    });
    setRecordTargets(store, {
      docId: rec.docId,
      targetSites: [
        "https://alpha.example.com/",
        "invalid-url",
        "https://alpha.example.com",
        "https://beta.example.com/",
      ],
    });
    upsertRecordBinding(store, {
      docId: rec.docId,
      siteUrl: "https://alpha.example.com/",
      binding: {
        postId: "p1",
        slug: "hello",
        status: "published",
        publishedAt: "2026-01-02T00:00:00.000Z",
        publicPath: "/posts/hello",
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
    });
    expect(
      recordUploadedAsset(store, {
        docId: rec.docId,
        siteUrl: "https://alpha.example.com/",
        rawKey: "./.assets/pic.png",
        remoteUrl: "/uploads/pic.png",
      }),
    ).toBe(true);
    expect(
      recordUploadedAsset(store, {
        docId: rec.docId,
        siteUrl: "https://alpha.example.com",
        rawKey: "./.assets/pic.png",
        remoteUrl: "/uploads/pic.png",
      }),
    ).toBe(false);

    await writePostLinks(storePath, store);
    const info = await stat(storePath);
    if (process.platform !== "win32") {
      expect(info.mode & 0o777).toBe(0o600);
    }

    const loaded = await readPostLinks(storePath);
    const loadedRec = findRecordByDocId(loaded, "doc_123");
    expect(loadedRec).not.toBeNull();
    expect(loadedRec?.localFilePath).toBe(path.resolve(localFile));
    expect(loadedRec?.targetSites).toEqual([
      "https://alpha.example.com",
      "https://beta.example.com",
    ]);
    expect(loadedRec?.bindings["https://alpha.example.com"]?.postId).toBe("p1");
    expect(
      loadedRec?.uploadedAssets?.["https://alpha.example.com"]?.[
        "./.assets/pic.png"
      ],
    ).toBe("/uploads/pic.png");
  });

  it("matches records by localPath or site post and supports preserves/removals", () => {
    const store = createEmptyPostLinksStore();
    const rec = upsertRecordBinding(store, {
      localFilePath: "/tmp/posts/multi.md",
      siteUrl: "https://one.example.com/",
      binding: { postId: "post-1", status: "published" },
    });

    expect(findRecordByLocalPath(store, "/tmp/posts/multi.md")?.docId).toBe(
      rec.docId,
    );
    expect(
      findRecordBySitePost(store, "https://one.example.com", "post-1")?.docId,
    ).toBe(rec.docId);
    expect(
      findOrCreateRecord(store, {
        existingBindings: [
          { siteUrl: "https://one.example.com", postId: "post-1" },
        ],
      }).docId,
    ).toBe(rec.docId);

    setRecordTargets(store, {
      docId: rec.docId,
      targetSites: ["https://two.example.com/"],
      preserveBoundSites: true,
    });
    expect(rec.targetSites).toEqual([
      "https://two.example.com",
      "https://one.example.com",
    ]);

    recordUploadedAsset(store, {
      docId: rec.docId,
      siteUrl: "https://one.example.com",
      rawKey: "./.assets/img.png",
      remoteUrl: "/uploads/img.png",
    });

    expect(
      removeRecordBinding(store, {
        docId: rec.docId,
        siteUrl: "https://one.example.com/",
        removeFromTargets: true,
      }),
    ).toBe(true);
    expect(rec.bindings).toEqual({});
    expect(rec.targetSites).toEqual(["https://two.example.com"]);
    expect(rec.uploadedAssets).toBeUndefined();

    expect(deleteRecord(store, { docId: rec.docId })).toBe(true);
    expect(findRecordByDocId(store, rec.docId)).toBeNull();
  });

  it("preserves bound sites when matching by localFilePath and calling setRecordTargets with preserveBoundSites", () => {
    const store = createEmptyPostLinksStore();
    const first = upsertRecordBinding(store, {
      localFilePath: "/tmp/posts/local/article.md",
      siteUrl: "https://alpha.example.com",
      binding: { postId: "post-alpha", status: "draft" },
    });

    const lookedUp = findOrCreateRecord(store, {
      localFilePath: "/tmp/posts/local/article.md",
    });
    expect(lookedUp.docId).toBe(first.docId);
    expect(lookedUp.bindings["https://alpha.example.com"]?.postId).toBe("post-alpha");

    const updated = setRecordTargets(store, {
      docId: lookedUp.docId,
      localFilePath: "/tmp/posts/local/article.md",
      targetSites: ["https://beta.example.com"],
      preserveBoundSites: true,
    });
    expect(updated.bindings["https://alpha.example.com"]?.postId).toBe("post-alpha");
    expect(updated.targetSites).toEqual([
      "https://beta.example.com",
      "https://alpha.example.com",
    ]);
  });

  it("tracks canonical non-draft slugs across bindings and resolves target shared slugs", () => {
    const store = createEmptyPostLinksStore();
    const rec = upsertRecordBinding(store, {
      localFilePath: "/tmp/posts/local/shared.md",
      siteUrl: "https://beta.example.com",
      binding: {
        postId: "p-beta",
        slug: "draft-12345678-1234-4234-8234-123456789abc",
        status: "draft",
      },
    });
    expect(rec.slug).toBe("draft-12345678-1234-4234-8234-123456789abc");

    // Live site publish upgrades canonical record.slug and findRecordBySlug locates it
    upsertRecordBinding(store, {
      docId: rec.docId,
      siteUrl: "https://alpha.example.com",
      binding: {
        postId: "p-alpha",
        slug: "taste-in-ai-aabbccdd",
        status: "hidden",
      },
    });
    expect(rec.slug).toBe("taste-in-ai-aabbccdd");
    expect(pickCanonicalSlug(rec)).toBe("taste-in-ai-aabbccdd");
    expect(findRecordBySlug(store, "  TASTE-IN-AI-AABBCCDD ")?.docId).toBe(
      rec.docId,
    );

    // Live publish from draft-* generates a published slug; publishing again reuses live slug
    const draftOnlySlug = resolveTargetSharedSlug({
      record: {
        slug: "draft-12345678-1234-4234-8234-123456789abc",
        bindings: {},
      },
      forLivePublish: true,
      title: "Hello Multi Site",
    });
    expect(draftOnlySlug.startsWith("hello-multi-site-")).toBe(true);
    expect(
      resolveTargetSharedSlug({
        record: rec,
        forLivePublish: true,
        title: "Updated Title",
      }),
    ).toBe("taste-in-ai-aabbccdd");
    expect(
      resolveTargetSharedSlug({
        record: rec,
        forLivePublish: false,
        title: "Updated Title",
      }),
    ).toBe("taste-in-ai-aabbccdd");
  });

  it("groups unlinked remote posts across distinct sites by shared slug and skips single-site or ambiguous buckets", () => {
    const groups = groupUnlinkedRemotePostsBySlug([
      {
        siteUrl: "https://mxr612.io/",
        remote: { id: "a1", slug: "shared-hidden-draft-1", status: "hidden" },
      },
      {
        siteUrl: "https://psychoscales.com",
        remote: { id: "b1", slug: "SHARED-HIDDEN-DRAFT-1", status: "draft" },
      },
      {
        siteUrl: "https://mxr612.io",
        remote: { id: "a2", slug: "only-on-one-site", status: "published" },
      },
      // Ambiguous duplicate slug within siteA: must not merge
      {
        siteUrl: "https://mxr612.io",
        remote: { id: "a3", slug: "dup-on-same-site", status: "draft" },
      },
      {
        siteUrl: "https://mxr612.io",
        remote: { id: "a4", slug: "dup-on-same-site", status: "published" },
      },
      {
        siteUrl: "https://psychoscales.com",
        remote: { id: "b4", slug: "dup-on-same-site", status: "draft" },
      },
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0]!.slug).toBe("shared-hidden-draft-1");
    expect(groups[0]!.entries.map((e) => e.siteUrl)).toEqual([
      "https://mxr612.io",
      "https://psychoscales.com",
    ]);
  });

  it("preserves excludeFromRss boolean on post link bindings", () => {
    const store = createEmptyPostLinksStore();
    const rec = findOrCreateRecord(store, {
      localFilePath: "/tmp/posts/no-rss.md",
      targetSites: ["https://mxr612.io"],
    });
    upsertRecordBinding(store, {
      docId: rec.docId,
      localFilePath: "/tmp/posts/no-rss.md",
      siteUrl: "https://mxr612.io",
      binding: {
        postId: "p-no-rss",
        slug: "no-rss-12345678",
        status: "published",
        excludeFromRss: true,
      },
      addToTargets: true,
    });
    expect(store.records[rec.docId]?.bindings["https://mxr612.io"]?.excludeFromRss).toBe(true);
  });

  it("ignores synthetic WeChat slugs in canonical slug selection, lookup, and unlinked grouping", () => {
    const store = createEmptyPostLinksStore();
    const rec = upsertRecordBinding(store, {
      localFilePath: "/tmp/posts/local/cn-draft.md",
      siteUrl: "https://www.mxr612.io",
      binding: {
        postId: "blog-1",
        slug: "draft-0aa3848a-ac1c-43a9-b5d0-f219fe5d7c50",
        status: "draft",
      },
    });
    upsertRecordBinding(store, {
      docId: rec.docId,
      siteUrl: "wechat://wx3ebae12fbfb961f2",
      binding: {
        postId: "wx-1",
        slug: "post",
        status: "draft",
      },
    });

    expect(rec.slug).toBe("draft-0aa3848a-ac1c-43a9-b5d0-f219fe5d7c50");
    expect(pickCanonicalSlug(rec)).toBe(
      "draft-0aa3848a-ac1c-43a9-b5d0-f219fe5d7c50",
    );
    expect(
      resolveTargetSharedSlug({
        record: rec,
        forLivePublish: false,
        title: "生产与游戏",
      }),
    ).toBe("draft-0aa3848a-ac1c-43a9-b5d0-f219fe5d7c50");
    expect(findRecordBySlug(store, "post")).toBeNull();

    const groups = groupUnlinkedRemotePostsBySlug([
      {
        siteUrl: "https://www.mxr612.io",
        remote: { id: "a1", slug: "post", status: "draft" },
      },
      {
        siteUrl: "wechat://wx3ebae12fbfb961f2",
        remote: { id: "w1", slug: "post", status: "draft" },
      },
    ]);
    expect(groups).toEqual([]);
  });

  it("self-heals WeChat-poisoned record slugs on read while preserving blog-owned slugs", async () => {
    const dir = await makeTempDir();
    const linksPath = path.join(dir, "post-links.json");
    await writeFile(
      linksPath,
      JSON.stringify({
        version: 1,
        records: {
          doc_poisoned: {
            docId: "doc_poisoned",
            slug: "post",
            localFilePath: path.join(dir, "poisoned.md"),
            targetSites: [
              "https://www.mxr612.io",
              "wechat://wx3ebae12fbfb961f2",
            ],
            bindings: {
              "https://www.mxr612.io": {
                postId: "b1",
                slug: "draft-0aa3848a-ac1c-43a9-b5d0-f219fe5d7c50",
                status: "draft",
              },
              "wechat://wx3ebae12fbfb961f2": {
                postId: "w1",
                slug: "post",
                status: "draft",
              },
            },
            updatedAt: "2026-12-25T06:00:00.000Z",
          },
          doc_blog_owned: {
            docId: "doc_blog_owned",
            slug: "post",
            localFilePath: path.join(dir, "owned.md"),
            targetSites: [
              "https://www.mxr612.io",
              "wechat://wx3ebae12fbfb961f2",
            ],
            bindings: {
              "https://www.mxr612.io": {
                postId: "b2",
                slug: "post",
                status: "draft",
              },
              "wechat://wx3ebae12fbfb961f2": {
                postId: "w2",
                slug: "post",
                status: "draft",
              },
            },
            updatedAt: "2026-12-25T06:00:00.000Z",
          },
          doc_wechat_only: {
            docId: "doc_wechat_only",
            slug: "post",
            localFilePath: path.join(dir, "wx-only.md"),
            targetSites: ["wechat://wx3ebae12fbfb961f2"],
            bindings: {
              "wechat://wx3ebae12fbfb961f2": {
                postId: "w3",
                slug: "post",
                status: "draft",
              },
            },
            updatedAt: "2026-12-25T06:00:00.000Z",
          },
        },
      }),
      "utf8",
    );

    const store = await readPostLinks(linksPath);
    expect(store.records.doc_poisoned?.slug).toBe(
      "draft-0aa3848a-ac1c-43a9-b5d0-f219fe5d7c50",
    );
    expect(store.records.doc_blog_owned?.slug).toBe("post");
    expect(store.records.doc_wechat_only?.slug).toBeUndefined();
    expect(findRecordBySlug(store, "post")?.docId).toBe("doc_blog_owned");
  });
});
