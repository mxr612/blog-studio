import { describe, expect, it } from "vitest";
import {
  hasPendingDraftItems,
  hasStagedLocalImagesInMarkdown,
  isStagedAssetTarget,
  resolveZoteroSyncDecision,
  shouldSyncActiveDocOnFlush,
} from "../src/utils/post-sync";

describe("isStagedAssetTarget and hasStagedLocalImagesInMarkdown", () => {
  it("matches only Studio-managed .assets paths outside code blocks", () => {
    expect(isStagedAssetTarget("./.assets/foo.png")).toBe(true);
    expect(isStagedAssetTarget(".assets/bar.webp")).toBe(true);
    expect(isStagedAssetTarget("files/OI生涯.JPG")).toBe(false);
    expect(isStagedAssetTarget("/uploads/x.png")).toBe(false);
    expect(isStagedAssetTarget("https://example.com/.assets/x.png")).toBe(
      false,
    );

    expect(hasStagedLocalImagesInMarkdown("![](files/OI生涯.JPG)")).toBe(false);
    expect(
      hasStagedLocalImagesInMarkdown(
        "![remote](https://example.com/a.png)\n![root](/uploads/x.png)",
      ),
    ).toBe(false);
    expect(
      hasStagedLocalImagesInMarkdown(
        ["```md", "![code](./.assets/foo.png)", "```"].join("\n"),
      ),
    ).toBe(false);
    expect(
      hasStagedLocalImagesInMarkdown(
        "inline `![code](./.assets/foo.png)` text",
      ),
    ).toBe(false);

    expect(
      hasStagedLocalImagesInMarkdown("hello ![img](./.assets/foo.png)"),
    ).toBe(true);
    expect(
      hasStagedLocalImagesInMarkdown("hello ![img](.assets/foo.png)"),
    ).toBe(true);
  });
});

describe("shouldSyncActiveDocOnFlush", () => {
  it("skips already-synced drafts and untouched blank drafts", () => {
    expect(
      shouldSyncActiveDocOnFlush({
        hasActiveDoc: true,
        status: "draft",
        id: "6aa49ddb18d105bdc3715db0",
        body: "正文内容",
        localFilePath: "/tmp/173.md",
        syncPending: false,
        activeItemSyncState: "synced",
        activeItemHasPendingLocalImages: false,
      }),
    ).toBe(false);

    expect(
      shouldSyncActiveDocOnFlush({
        hasActiveDoc: true,
        status: "draft",
        id: "",
        body: "",
        localFilePath: null,
        syncPending: false,
        activeItemSyncState: null,
        activeItemHasPendingLocalImages: false,
      }),
    ).toBe(false);
  });

  it("syncs drafts with pending edits, unsynced local state, or local-only files", () => {
    expect(
      shouldSyncActiveDocOnFlush({
        hasActiveDoc: true,
        status: "draft",
        id: "6aa49ddb18d105bdc3715db0",
        body: "正文内容",
        localFilePath: "/tmp/173.md",
        syncPending: true,
        activeItemSyncState: "synced",
      }),
    ).toBe(true);

    expect(
      shouldSyncActiveDocOnFlush({
        hasActiveDoc: true,
        status: "draft",
        id: "6aa49ddb18d105bdc3715db0",
        body: "正文内容",
        localFilePath: "/tmp/173.md",
        syncPending: false,
        activeItemSyncState: "modified",
      }),
    ).toBe(true);

    expect(
      shouldSyncActiveDocOnFlush({
        hasActiveDoc: true,
        status: "draft",
        id: "6aa49ddb18d105bdc3715db0",
        body: "正文内容",
        localFilePath: "/tmp/173.md",
        syncPending: false,
        activeItemSyncState: "local-only",
      }),
    ).toBe(true);

    expect(
      shouldSyncActiveDocOnFlush({
        hasActiveDoc: true,
        status: "draft",
        id: "",
        body: "离线新建",
        localFilePath: "/tmp/new-draft.md",
        syncPending: false,
        activeItemSyncState: null,
      }),
    ).toBe(true);
  });

  it("handles live published/hidden posts without syncing already-synced staged drafts or broken historical links", () => {
    expect(
      shouldSyncActiveDocOnFlush({
        hasActiveDoc: true,
        status: "published",
        id: "6aa49ddb18d105bdc3715d78",
        body: "正文\n\n![](files/OI生涯.JPG)",
        localFilePath: "/tmp/23.md",
        syncPending: false,
        activeItemSyncState: "synced",
        activeItemHasPendingLocalImages: false,
      }),
    ).toBe(false);

    expect(
      shouldSyncActiveDocOnFlush({
        hasActiveDoc: true,
        status: "hidden",
        id: "6aa49ddb18d105bdc3715d78",
        body: "已有远程草稿但本地已同步",
        localFilePath: "/tmp/hidden.md",
        syncPending: false,
        activeItemSyncState: "synced",
        activeItemHasPendingLocalImages: false,
      }),
    ).toBe(false);

    expect(
      shouldSyncActiveDocOnFlush({
        hasActiveDoc: true,
        status: "published",
        id: "6aa49ddb18d105bdc3715d78",
        body: "本地刚修改",
        localFilePath: "/tmp/post.md",
        syncPending: false,
        activeItemSyncState: "modified",
      }),
    ).toBe(true);

    expect(
      shouldSyncActiveDocOnFlush({
        hasActiveDoc: true,
        status: "published",
        id: "6aa49ddb18d105bdc3715d78",
        body: "![staged](./.assets/abc.png)",
        localFilePath: "/tmp/post.md",
        syncPending: false,
        activeItemSyncState: "synced",
      }),
    ).toBe(true);

    expect(
      shouldSyncActiveDocOnFlush({
        hasActiveDoc: true,
        status: "hidden",
        id: "6aa49ddb18d105bdc3715d78",
        body: "![user](./img/photo.jpg)",
        localFilePath: "/tmp/post.md",
        syncPending: false,
        activeItemSyncState: "synced",
        activeItemHasPendingLocalImages: true,
      }),
    ).toBe(true);
  });
});

describe("hasPendingDraftItems", () => {
  it("ignores synced posts with broken historical links and detects actual pending sync work", () => {
    expect(
      hasPendingDraftItems({
        hasActiveDoc: true,
        activeBody: "![](files/OI生涯.JPG)",
        posts: [
          {
            status: "published",
            syncState: "synced",
            hasPendingLocalImages: false,
          },
          {
            status: "draft",
            syncState: "synced",
            hasPendingLocalImages: false,
          },
        ],
      }),
    ).toBe(false);

    expect(
      hasPendingDraftItems({
        hasActiveDoc: true,
        activeBody: "![staged](./.assets/temp.png)",
        posts: [{ status: "draft", syncState: "synced" }],
      }),
    ).toBe(true);

    expect(
      hasPendingDraftItems({
        hasActiveDoc: false,
        activeBody: "",
        posts: [{ status: "published", syncState: "modified" }],
      }),
    ).toBe(true);

    expect(
      hasPendingDraftItems({
        hasActiveDoc: false,
        activeBody: "",
        posts: [{ status: "draft", syncState: "local-only" }],
      }),
    ).toBe(true);

    expect(
      hasPendingDraftItems({
        hasActiveDoc: false,
        activeBody: "",
        posts: [
          {
            status: "hidden",
            syncState: "synced",
            hasPendingLocalImages: true,
          },
        ],
      }),
    ).toBe(true);
  });
});

describe("resolveZoteroSyncDecision", () => {
  it("returns no-op when bibliography did not change", () => {
    expect(
      resolveZoteroSyncDecision({
        manual: false,
        nextBib: "@article{a, title={A}}",
        currentBib: "@article{a, title={A}}",
        status: "draft",
        hasUnpublishedDraft: false,
        bibChanged: false,
      }),
    ).toEqual({ applyInMemory: false, markDirty: false });

    expect(
      resolveZoteroSyncDecision({
        manual: true,
        nextBib: "@article{a, title={A}}",
        currentBib: "@article{a, title={A}}",
        status: "published",
        hasUnpublishedDraft: false,
        bibChanged: false,
      }),
    ).toEqual({ applyInMemory: false, markDirty: false });
  });

  it("refreshes draft bibliography in memory on passive sync without marking dirty", () => {
    expect(
      resolveZoteroSyncDecision({
        manual: false,
        nextBib: "@article{a, title={A}}",
        currentBib: "",
        status: "draft",
        hasUnpublishedDraft: false,
        bibChanged: true,
      }),
    ).toEqual({ applyInMemory: true, markDirty: false });

    expect(
      resolveZoteroSyncDecision({
        manual: false,
        nextBib: "@article{a, title={A}}",
        currentBib: "",
        status: "published",
        hasUnpublishedDraft: true,
        bibChanged: true,
      }),
    ).toEqual({ applyInMemory: true, markDirty: false });
  });

  it("ignores passive sync on clean live posts and empty passive exports", () => {
    expect(
      resolveZoteroSyncDecision({
        manual: false,
        nextBib: "@article{a, title={A}}",
        currentBib: "",
        status: "published",
        hasUnpublishedDraft: false,
        bibChanged: true,
      }),
    ).toEqual({ applyInMemory: false, markDirty: false });

    expect(
      resolveZoteroSyncDecision({
        manual: false,
        nextBib: "   ",
        currentBib: "@article{a, title={A}}",
        status: "draft",
        hasUnpublishedDraft: false,
        bibChanged: true,
      }),
    ).toEqual({ applyInMemory: false, markDirty: false });
  });

  it("marks dirty when manual sync changes or clears bibliography", () => {
    expect(
      resolveZoteroSyncDecision({
        manual: true,
        nextBib: "@article{a, title={A}}",
        currentBib: "",
        status: "published",
        hasUnpublishedDraft: false,
        bibChanged: true,
      }),
    ).toEqual({ applyInMemory: true, markDirty: true });

    expect(
      resolveZoteroSyncDecision({
        manual: true,
        nextBib: "",
        currentBib: "@article{a, title={A}}",
        status: "draft",
        hasUnpublishedDraft: false,
        bibChanged: true,
      }),
    ).toEqual({ applyInMemory: true, markDirty: true });
  });
});
