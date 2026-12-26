import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyLocalePreference, resetLocaleState } from "../src/i18n";
import {
  buildPostContextMenuSections,
  canRefreshActiveDocFromRemote,
  hasPendingDraftItems,
  hasStagedLocalImagesInMarkdown,
  isStagedAssetTarget,
  itemMatchesStatusFilter,
  resolveSiteChipVisualState,
  resolveZoteroSyncDecision,
  shouldSyncActiveDocOnFlush,
} from "../src/utils/post-sync";

beforeEach(() => {
  applyLocalePreference("zh");
});

afterEach(() => {
  resetLocaleState();
});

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

    expect(
      shouldSyncActiveDocOnFlush({
        hasActiveDoc: true,
        status: "draft",
        id: "",
        body: "![staged](./.assets/temp.png)",
        localFilePath: "/tmp/unbound-draft.md",
        syncPending: true,
        hasRemoteBinding: false,
        activeItemSyncState: "local-only",
        activeItemHasPendingLocalImages: true,
      }),
    ).toBe(false);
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

    expect(
      hasPendingDraftItems({
        hasActiveDoc: true,
        activeBody: "![staged](./.assets/temp.png)",
        activeHasRemoteBinding: false,
        posts: [
          {
            status: "draft",
            syncState: "local-only",
            hasRemoteBinding: false,
            hasPendingLocalImages: true,
          },
        ],
      }),
    ).toBe(false);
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

describe("resolveSiteChipVisualState", () => {
  it("maps every site state to solid/dashed and gray/yellow/green/purple tones without transient pending", () => {
    expect(resolveSiteChipVisualState({ localOnly: true })).toEqual({
      tone: "draft",
      dashed: true,
    });
    expect(resolveSiteChipVisualState({ bound: false, syncing: true })).toEqual({
      tone: "draft",
      dashed: true,
    });
    expect(resolveSiteChipVisualState({ bound: false, syncing: false })).toEqual({
      tone: "pending",
      dashed: true,
    });
    expect(resolveSiteChipVisualState({ bound: false })).toEqual({
      tone: "pending",
      dashed: true,
    });
    // Online modified bound posts keep their status tone with dashed border instead of yellow pending
    expect(
      resolveSiteChipVisualState({
        bound: true,
        status: "published",
        hasDraft: false,
        syncState: "modified",
      }),
    ).toEqual({ tone: "published", dashed: true });
    expect(
      resolveSiteChipVisualState({
        bound: true,
        status: "draft",
        hasDraft: false,
        syncState: "modified",
      }),
    ).toEqual({ tone: "draft", dashed: true });
    expect(
      resolveSiteChipVisualState({
        bound: true,
        status: "published",
        hasDraft: false,
        syncState: "modified",
        offline: true,
      }),
    ).toEqual({ tone: "pending", dashed: true });
    expect(
      resolveSiteChipVisualState({
        bound: true,
        status: "published",
        hasDraft: false,
        syncState: "synced",
        offline: true,
      }),
    ).toEqual({ tone: "published", dashed: false });
    expect(
      resolveSiteChipVisualState({
        bound: true,
        status: "draft",
        pendingSync: true,
      }),
    ).toEqual({ tone: "pending", dashed: true });
    expect(
      resolveSiteChipVisualState({
        bound: true,
        status: "draft",
        syncState: "synced",
      }),
    ).toEqual({ tone: "draft", dashed: true });
    expect(
      resolveSiteChipVisualState({
        bound: true,
        status: "published",
        hasDraft: false,
        syncState: "synced",
      }),
    ).toEqual({ tone: "published", dashed: false });
    expect(
      resolveSiteChipVisualState({
        bound: true,
        status: "published",
        hasDraft: true,
        syncState: "synced",
      }),
    ).toEqual({ tone: "published", dashed: true });
    expect(
      resolveSiteChipVisualState({
        bound: true,
        status: "hidden",
        hasDraft: false,
        syncState: "synced",
      }),
    ).toEqual({ tone: "hidden", dashed: false });
    expect(
      resolveSiteChipVisualState({
        bound: true,
        status: "hidden",
        hasDraft: true,
        syncState: "synced",
      }),
    ).toEqual({ tone: "hidden", dashed: true });
  });
});

describe("itemMatchesStatusFilter", () => {
  it("keeps multi-site items visible in every matching per-site status filter", () => {
    const publishedPlusDraft = {
      status: "published" as const,
      hasDraft: false,
      targetSites: ["https://a.example.com", "https://b.example.com"],
      siteBindings: [
        {
          siteUrl: "https://a.example.com",
          status: "published" as const,
          hasDraft: false,
          syncState: "synced" as const,
        },
        {
          siteUrl: "https://b.example.com",
          status: "draft" as const,
          hasDraft: false,
          syncState: "synced" as const,
        },
      ],
    };
    expect(itemMatchesStatusFilter(publishedPlusDraft, null)).toBe(true);
    expect(itemMatchesStatusFilter(publishedPlusDraft, "draft")).toBe(true);
    expect(itemMatchesStatusFilter(publishedPlusDraft, "published")).toBe(true);
    expect(itemMatchesStatusFilter(publishedPlusDraft, "hidden")).toBe(false);

    const publishedPlusPendingTarget = {
      status: "published" as const,
      hasDraft: false,
      targetSites: ["https://a.example.com", "https://offline.example.com"],
      siteBindings: [
        {
          siteUrl: "https://a.example.com",
          status: "published" as const,
          hasDraft: false,
          syncState: "synced" as const,
        },
      ],
    };
    expect(itemMatchesStatusFilter(publishedPlusPendingTarget, "draft")).toBe(
      true,
    );
    expect(
      itemMatchesStatusFilter(publishedPlusPendingTarget, "published"),
    ).toBe(true);

    const publishedPlusHidden = {
      status: "published" as const,
      hasDraft: false,
      targetSites: ["https://a.example.com", "https://c.example.com"],
      siteBindings: [
        {
          siteUrl: "https://a.example.com",
          status: "published" as const,
          hasDraft: false,
          syncState: "synced" as const,
        },
        {
          siteUrl: "https://c.example.com",
          status: "hidden" as const,
          hasDraft: false,
          syncState: "synced" as const,
        },
      ],
    };
    expect(itemMatchesStatusFilter(publishedPlusHidden, "published")).toBe(
      true,
    );
    expect(itemMatchesStatusFilter(publishedPlusHidden, "hidden")).toBe(true);
    expect(itemMatchesStatusFilter(publishedPlusHidden, "draft")).toBe(false);

    const publishedWechatModified = {
      status: "published" as const,
      hasDraft: false,
      targetSites: ["https://blog.example.com", "wechat://wx_pub_1"],
      siteBindings: [
        {
          siteUrl: "https://blog.example.com",
          status: "published" as const,
          hasDraft: false,
          syncState: "synced" as const,
        },
        {
          siteUrl: "wechat://wx_pub_1",
          status: "published" as const,
          hasDraft: false,
          syncState: "modified" as const,
        },
      ],
    };
    expect(itemMatchesStatusFilter(publishedWechatModified, "draft")).toBe(false);
    expect(itemMatchesStatusFilter(publishedWechatModified, "published")).toBe(true);

    const publishedWechatPlusBlogDraft = {
      status: "published" as const,
      hasDraft: false,
      targetSites: ["https://blog.example.com", "wechat://wx_pub_1"],
      siteBindings: [
        {
          siteUrl: "https://blog.example.com",
          status: "published" as const,
          hasDraft: true,
          syncState: "modified" as const,
        },
        {
          siteUrl: "wechat://wx_pub_1",
          status: "published" as const,
          hasDraft: false,
          syncState: "modified" as const,
        },
      ],
    };
    expect(itemMatchesStatusFilter(publishedWechatPlusBlogDraft, "draft")).toBe(true);

    const wechatMutableDraft = {
      status: "draft" as const,
      hasDraft: false,
      targetSites: ["wechat://wx_pub_1"],
      siteBindings: [
        {
          siteUrl: "wechat://wx_pub_1",
          status: "draft" as const,
          hasDraft: false,
          syncState: "modified" as const,
        },
      ],
    };
    expect(itemMatchesStatusFilter(wechatMutableDraft, "draft")).toBe(true);
  });
});

describe("buildPostContextMenuSections", () => {
  const resolveSiteName = (url: string) =>
    url.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const isScheduled = (status: string, publishedAt?: string | null) =>
    (status === "published" || status === "hidden") &&
    Boolean(publishedAt && Date.parse(publishedAt) > Date.parse("2026-12-09T12:00:00.000Z"));

  it("derives per-site operations for published, published+draft, hidden, scheduled, draft, and pending targets", () => {
    const sections = buildPostContextMenuSections({
      item: {
        status: "published",
        targetSites: [
          "https://pub.example.com",
          "https://pub-draft.example.com",
          "https://hidden.example.com",
          "https://sched.example.com",
          "https://draft.example.com",
          "http://127.0.0.1:3000",
        ],
        siteBindings: [
          {
            siteUrl: "https://pub.example.com",
            postId: "p1",
            status: "published",
            publishedAt: "2026-12-09T10:00:00.000Z",
            publicPath: "/posts/a",
            hasDraft: false,
            syncState: "synced",
          },
          {
            siteUrl: "https://pub-draft.example.com",
            postId: "p2",
            status: "published",
            publishedAt: "2026-12-09T10:00:00.000Z",
            publicPath: "/posts/a",
            hasDraft: true,
            syncState: "synced",
          },
          {
            siteUrl: "https://hidden.example.com",
            postId: "p3",
            status: "hidden",
            publishedAt: "2026-12-09T10:00:00.000Z",
            publicPath: "/posts/a",
            hasDraft: false,
            syncState: "synced",
          },
          {
            siteUrl: "https://sched.example.com",
            postId: "p4",
            status: "published",
            publishedAt: "2026-12-10T10:00:00.000Z",
            publicPath: "/posts/a",
            hasDraft: false,
            syncState: "synced",
          },
          {
            siteUrl: "https://draft.example.com",
            postId: "p5",
            status: "draft",
            publishedAt: null,
            publicPath: "",
            hasDraft: false,
            syncState: "synced",
          },
        ],
      },
      resolveSiteName,
      isScheduled,
    });

    expect(sections).toHaveLength(6);

    const [pub, pubDraft, hidden, sched, draftSite, pending] = sections;
    expect(pub).toMatchObject({
      siteName: "pub.example.com",
      statusText: "已发布",
      canView: true,
      canPublish: false,
      canUpdate: true,
      canDiscardDraft: false,
      canRevertToDraft: true,
      canRemoveFromSite: true,
      canCancelTarget: false,
      chipState: { tone: "published", dashed: false },
    });
    expect(pubDraft).toMatchObject({
      statusText: "已发布 · 草稿",
      canView: true,
      canUpdate: true,
      canDiscardDraft: true,
      canRevertToDraft: true,
      chipState: { tone: "published", dashed: true },
    });
    expect(hidden).toMatchObject({
      statusText: "已隐藏",
      canView: true,
      canUpdate: true,
      canDiscardDraft: false,
      canRevertToDraft: true,
      canRemoveFromSite: true,
      chipState: { tone: "hidden", dashed: false },
    });
    expect(sched).toMatchObject({
      statusText: "定时发布",
      canView: false,
      canUpdate: true,
      canRevertToDraft: true,
    });
    expect(draftSite).toMatchObject({
      statusText: "草稿",
      canView: false,
      canPublish: true,
      canUpdate: false,
      canDiscardDraft: false,
      canRevertToDraft: false,
      canRemoveFromSite: true,
      chipState: { tone: "draft", dashed: true },
    });
    expect(pending).toMatchObject({
      siteName: "127.0.0.1:3000",
      bound: false,
      statusText: "待同步",
      canView: false,
      canPublish: false,
      canUpdate: false,
      canDiscardDraft: false,
      canRevertToDraft: false,
      canRemoveFromSite: false,
      canCancelTarget: true,
      chipState: { tone: "pending", dashed: true },
    });
  });

  it("shows 不进 RSS in context menu statusText for published posts with excludeFromRss", () => {
    const sections = buildPostContextMenuSections({
      item: {
        status: "published",
        siteBindings: [
          {
            siteUrl: "https://pub.example.com",
            postId: "p-no-rss",
            status: "published",
            excludeFromRss: true,
            publishedAt: "2026-01-01T00:00:00.000Z",
            publicPath: "/blog/no-rss",
            hasDraft: false,
            syncState: "synced",
          },
        ],
      },
      resolveSiteName,
      isScheduled,
    });
    expect(sections[0]).toMatchObject({
      statusText: "已发布 · 不进 RSS",
      chipState: { tone: "published", dashed: false },
    });
  });

  it("keeps online dirty/busy sites out of pending and marks confirmed offline sites pending", () => {
    const sections = buildPostContextMenuSections({
      item: {
        status: "published",
        targetSites: [
          "https://online-dirty.example.com",
          "https://binding-now.example.com",
          "https://offline-unsynced.example.com",
        ],
        siteBindings: [
          {
            siteUrl: "https://online-dirty.example.com",
            postId: "p1",
            status: "published",
            publishedAt: "2026-12-09T10:00:00.000Z",
            publicPath: "/posts/a",
            hasDraft: false,
            syncState: "modified",
          },
          {
            siteUrl: "https://offline-unsynced.example.com",
            postId: "p2",
            status: "hidden",
            publishedAt: "2026-12-09T10:00:00.000Z",
            publicPath: "/posts/b",
            hasDraft: false,
            syncState: "modified",
            offline: true,
          },
        ],
      },
      resolveSiteName,
      isScheduled,
      isActiveDirty: true,
      isSiteOffline: (url) => url === "https://offline-unsynced.example.com",
      busySiteUrls: {
        "https://online-dirty.example.com": "unbinding",
        "https://binding-now.example.com": "binding",
      },
    });

    expect(sections).toHaveLength(3);
    expect(sections[0]).toMatchObject({
      siteName: "online-dirty.example.com",
      statusText: "已发布 · 草稿",
      chipState: { tone: "published", dashed: true },
    });
    expect(sections[1]).toMatchObject({
      siteName: "offline-unsynced.example.com",
      statusText: "待同步",
      chipState: { tone: "pending", dashed: true },
    });
    expect(sections[2]).toMatchObject({
      siteName: "binding-now.example.com",
      bound: false,
      statusText: "同步中...",
      chipState: { tone: "draft", dashed: true },
    });
  });

  it("returns empty sections for local-only drafts", () => {
    expect(
      buildPostContextMenuSections({
        item: {
          status: "draft",
          targetSites: [],
          siteBindings: [],
        },
        resolveSiteName,
        isScheduled,
      }),
    ).toEqual([]);
  });

  it("treats published WeChat bindings as immutable snapshots without update/discard/revert actions", () => {
    const sections = buildPostContextMenuSections({
      item: {
        status: "published",
        siteBindings: [
          {
            siteUrl: "wechat://wx_immutable",
            postId: "pub:art_1",
            status: "published",
            publishedAt: "2026-12-09T10:00:00.000Z",
            publicPath: "https://mp.weixin.qq.com/s/art_1",
            hasDraft: true,
            syncState: "modified",
          },
          {
            siteUrl: "wechat://wx_mass_no_url",
            postId: "mass:msg_1",
            status: "published",
            publishedAt: "2026-12-09T10:00:00.000Z",
            publicPath: "",
            hasDraft: true,
            syncState: "modified",
          },
        ],
      },
      resolveSiteName,
      isScheduled,
      isActiveDirty: true,
    });

    expect(sections[0]).toMatchObject({
      statusText: "已发布",
      hasDraft: false,
      syncState: "synced",
      chipState: { tone: "published", dashed: false },
      canView: true,
      canPublish: false,
      canUpdate: false,
      canDiscardDraft: false,
      canRevertToDraft: false,
      canRemoveFromSite: true,
      canCancelTarget: false,
    });
    expect(sections[1]).toMatchObject({
      statusText: "已发布",
      chipState: { tone: "published", dashed: false },
      canView: false,
      canUpdate: false,
      canDiscardDraft: false,
      canRevertToDraft: false,
      canRemoveFromSite: true,
    });
  });
});

describe("canRefreshActiveDocFromRemote", () => {
  const isWechat = (raw: unknown) =>
    typeof raw === "string" && raw.startsWith("wechat://");

  it("allows refreshing when blog bindings are synced even if a WeChat binding is modified", () => {
    expect(
      canRefreshActiveDocFromRemote(
        {
          syncState: "modified",
          siteBindings: [
            { siteUrl: "https://blog.example.com", syncState: "synced" },
            { siteUrl: "wechat://wx1", syncState: "modified" },
          ],
        },
        isWechat,
      ),
    ).toBe(true);

    expect(
      canRefreshActiveDocFromRemote(
        {
          syncState: "modified",
          siteBindings: [
            { siteUrl: "https://blog.example.com", syncState: "modified" },
            { siteUrl: "wechat://wx1", syncState: "synced" },
          ],
        },
        isWechat,
      ),
    ).toBe(false);

    expect(
      canRefreshActiveDocFromRemote(
        {
          syncState: "modified",
          siteBindings: [{ siteUrl: "wechat://wx1", syncState: "modified" }],
        },
        isWechat,
      ),
    ).toBe(false);

    expect(
      canRefreshActiveDocFromRemote(
        {
          syncState: "synced",
          siteBindings: [{ siteUrl: "wechat://wx1", syncState: "synced" }],
        },
        isWechat,
      ),
    ).toBe(true);
  });
});
