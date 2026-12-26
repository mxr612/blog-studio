import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@mxr612/blog-cli/client";
import {
  applyPublishStatusToWechatBundle,
  collectWechatConsumedIds,
  createPostWithSlugFallback,
  findMatchingPublishedWechatPost,
  isAuthFailure,
  isPublishedWechatBinding,
  isPublishedWechatPostId,
  isSlugConflictError,
  pickOriginBlogSiteUrl,
  reconcilePendingWechatPublishBinding,
  selectCrossSiteRootUploadRefs,
  shouldKeepCachedWechatPublishedBinding,
  syncPostLinksForWechatBundleTermination,
  updatePostWithSlugFallback,
} from "../electron/post-push-helpers.mjs";

describe("post-push-helpers", () => {
  it("picks the first valid non-WeChat origin blog URL", () => {
    expect(
      pickOriginBlogSiteUrl(
        "wechat://wx3ebae12fbfb961f2",
        "not-a-url",
        "https://www.mxr612.io/",
        "https://www.psychoscales.com",
      ),
    ).toBe("https://www.mxr612.io");
    expect(
      pickOriginBlogSiteUrl("wechat://wx3ebae12fbfb961f2", "", null),
    ).toBeNull();
  });

  it("treats WeChat 40164 IP whitelist and 48001 permissionDenied as non-auth failures", () => {
    expect(
      isAuthFailure(
        new ApiError("VALIDATION_ERROR", "IP rejected", 403, {
          errcode: 40164,
          ipWhitelistError: true,
        }),
      ),
    ).toBe(false);
    expect(
      isAuthFailure(
        new ApiError("VALIDATION_ERROR", "No API permission", 403, {
          errcode: 48001,
          permissionDenied: true,
        }),
      ),
    ).toBe(false);
    expect(isAuthFailure(new ApiError("UNAUTHORIZED", "Expired", 401))).toBe(
      true,
    );
    expect(isAuthFailure(new ApiError("SERVER_ERROR", "Forbidden", 403))).toBe(
      true,
    );
    expect(isAuthFailure(new ApiError("AUTH_REQUIRED", "Missing"))).toBe(true);
  });

  it("detects slug conflicts from 409/CONFLICT or SQLite UNIQUE constraints", () => {
    expect(
      isSlugConflictError(
        new ApiError("VALIDATION_ERROR", "slug already exists", 409),
      ),
    ).toBe(true);
    expect(
      isSlugConflictError(
        new ApiError("CONFLICT", "duplicate post slug", 409),
      ),
    ).toBe(true);
    expect(
      isSlugConflictError(
        new Error("SQLITE_CONSTRAINT: UNIQUE constraint failed: blog_posts.slug"),
      ),
    ).toBe(true);
    expect(
      isSlugConflictError(new ApiError("VALIDATION_ERROR", "invalid title", 400)),
    ).toBe(false);
    expect(
      isSlugConflictError(
        new ApiError("CONFLICT", "post content changed", 409),
      ),
    ).toBe(false);
  });

  it("retries createPost with a unique draft or published slug on slug conflict", async () => {
    const draftCalls: Array<Record<string, any>> = [];
    const draftClient = {
      createPost: vi.fn(async (payload: Record<string, any>) => {
        draftCalls.push(payload);
        if (draftCalls.length === 1) {
          throw new ApiError("VALIDATION_ERROR", "slug already exists", 409);
        }
        return { id: "d1", slug: payload.slug };
      }),
    };
    const draftCreated = await createPostWithSlugFallback(
      draftClient,
      { title: "生产与游戏", slug: "post" },
      { forLivePublish: false, title: "生产与游戏" },
    );
    expect(draftCalls).toHaveLength(2);
    expect(draftCalls[1]?.slug).toMatch(/^draft-[0-9a-f-]+$/i);
    expect(draftCreated.id).toBe("d1");

    const liveCalls: Array<Record<string, any>> = [];
    const liveClient = {
      createPost: vi.fn(async (payload: Record<string, any>) => {
        liveCalls.push(payload);
        if (liveCalls.length === 1) {
          throw new ApiError("VALIDATION_ERROR", "slug already exists", 409);
        }
        return { id: "p1", slug: payload.slug };
      }),
    };
    const liveCreated = await createPostWithSlugFallback(
      liveClient,
      { title: "Hello World", slug: "ai" },
      { forLivePublish: true, title: "Hello World" },
    );
    expect(liveCalls).toHaveLength(2);
    expect(liveCalls[1]?.slug).toMatch(/^hello-world-[0-9a-f]{8}$/);
    expect(liveCreated.id).toBe("p1");

    const errClient = {
      createPost: vi.fn(async () => {
        throw new ApiError("VALIDATION_ERROR", "title is required", 400);
      }),
    };
    await expect(
      createPostWithSlugFallback(errClient, { title: "", slug: "post" }),
    ).rejects.toThrow("title is required");
    expect(errClient.createPost).toHaveBeenCalledTimes(1);
  });

  it("retries updatePost preserving existing slug for drafts and generating a new slug for live publishes from draft-*", async () => {
    const draftUpdateSlugs: Array<string | undefined> = [];
    const draftClient = {
      updatePost: vi.fn(async (_id: string, payload: Record<string, any>) => {
        draftUpdateSlugs.push(payload.slug);
        if (draftUpdateSlugs.length === 1) {
          throw new ApiError("VALIDATION_ERROR", "slug already exists", 409);
        }
        return {
          id: "d1",
          slug: payload.slug ?? "draft-12345678-1234-4234-8234-123456789abc",
        };
      }),
    };
    const draftRes = await updatePostWithSlugFallback(
      draftClient,
      "d1",
      { slug: "draft-12345678-1234-4234-8234-123456789abc" },
      (slug) => ({ title: "Draft", ...(slug ? { slug } : {}) }),
      { requestedSlug: "post", forLivePublish: false, title: "Draft" },
    );
    expect(draftRes.slugFallbackUsed).toBe(true);
    expect(draftUpdateSlugs).toEqual(["post", undefined]);

    const liveUpdateSlugs: Array<string | undefined> = [];
    const liveClient = {
      updatePost: vi.fn(async (_id: string, payload: Record<string, any>) => {
        liveUpdateSlugs.push(payload.slug);
        if (liveUpdateSlugs.length === 1) {
          throw new ApiError("VALIDATION_ERROR", "slug already exists", 409);
        }
        return { id: "p1", slug: payload.slug };
      }),
    };
    const liveRes = await updatePostWithSlugFallback(
      liveClient,
      "p1",
      { slug: "draft-12345678-1234-4234-8234-123456789abc" },
      (slug) => ({ title: "My Article", ...(slug ? { slug } : {}) }),
      { requestedSlug: "post", forLivePublish: true, title: "My Article" },
    );
    expect(liveRes.slugFallbackUsed).toBe(true);
    expect(liveUpdateSlugs[0]).toBe("post");
    expect(liveUpdateSlugs[1]).toMatch(/^my-article-[0-9a-f]{8}$/);
  });

  it("filters cross-site root /uploads refs to exclude freshly rewritten local asset uploads", () => {
    const findRefs = (md: string) =>
      [...md.matchAll(/!\[[^\]]*\]\((\/uploads\/[^)\s]+)\)/g)].map((m) => ({
        rawPath: m[1]!,
      }));

    const originalBody = [
      "![existing](/uploads/origin-only.jpg)",
      "![local](./.assets/local-photo.jpg)",
    ].join("\n\n");
    const rewrittenBody = [
      "![existing](/uploads/origin-only.jpg)",
      "![local](/uploads/fresh-on-target.jpg)",
    ].join("\n\n");

    expect(
      selectCrossSiteRootUploadRefs(originalBody, rewrittenBody, findRefs),
    ).toEqual([{ rawPath: "/uploads/origin-only.jpg" }]);

    expect(
      selectCrossSiteRootUploadRefs(
        "![local](./.assets/local-photo.jpg)",
        "![local](/uploads/fresh-on-target.jpg)",
        findRefs,
      ),
    ).toEqual([]);
  });

  it("identifies published WeChat bindings and collects consumed draft/published IDs", () => {
    expect(isPublishedWechatPostId("pub:art_1")).toBe(true);
    expect(isPublishedWechatPostId("pub-pending:job_1")).toBe(true);
    expect(isPublishedWechatPostId("mass:msg_1")).toBe(true);
    expect(isPublishedWechatPostId("WIHx46rOqyKmkWBU")).toBe(false);

    expect(
      isPublishedWechatBinding({ postId: "pub-pending:job_1", status: "draft" }),
    ).toBe(true);
    expect(
      isPublishedWechatBinding({ postId: "mass:msg_1", remoteKind: "draft" }),
    ).toBe(true);
    expect(
      isPublishedWechatBinding({ postId: "draft_media_1", status: "draft" }),
    ).toBe(false);

    expect(
      shouldKeepCachedWechatPublishedBinding(
        { postId: "pub-pending:job_1", status: "published" },
        null,
      ),
    ).toBe(true);
    expect(
      shouldKeepCachedWechatPublishedBinding(
        { postId: "mass:msg_1", status: "published" },
        null,
      ),
    ).toBe(true);
    expect(
      shouldKeepCachedWechatPublishedBinding(
        { postId: "pub:art_1", status: "published" },
        null,
      ),
    ).toBe(true);
    expect(
      shouldKeepCachedWechatPublishedBinding(
        { postId: "draft_media_1", status: "draft", remoteKind: "draft" },
        null,
      ),
    ).toBe(false);

    expect(
      collectWechatConsumedIds({
        postId: "pub-pending:job_1",
        sourceDraftId: "draft_media_1",
      }),
    ).toEqual(["pub-pending:job_1", "draft_media_1"]);
    expect(
      collectWechatConsumedIds({
        postId: "draft_media_1",
        sourceDraftId: "draft_media_1",
      }),
    ).toEqual(["draft_media_1"]);
  });

  it("matches placeholder published WeChat bindings by URL or unique truncated title", () => {
    const siteUrl = "wechat://wx3ebae12fbfb961f2";
    const remotePosts = [
      {
        id: "pub:art_url",
        title: "Different Title",
        publicPath: "https://mp.weixin.qq.com/s/abc123",
      },
      {
        id: "pub:art_unique",
        title: "生产与游戏：两种并存的母题",
        publicPath: "https://mp.weixin.qq.com/s/unique1",
      },
      {
        id: "pub:art_dup_1",
        title: "重复标题文章",
        publicPath: "https://mp.weixin.qq.com/s/dup1",
      },
      {
        id: "pub:art_dup_2",
        title: "重复标题文章",
        publicPath: "https://mp.weixin.qq.com/s/dup2",
      },
      {
        id: "draft_media_1",
        title: "仅草稿文章",
        publicPath: "",
      },
      {
        id: "pub:art_consumed",
        title: "已经被占用的文章",
        publicPath: "https://mp.weixin.qq.com/s/consumed",
      },
    ];

    expect(
      findMatchingPublishedWechatPost(
        {
          postId: "pub-pending:job_1",
          remoteUrl: "https://mp.weixin.qq.com/s/abc123",
        },
        remotePosts,
        { localTitle: "生产与游戏：两种并存的母题", siteUrl },
      )?.id,
    ).toBe("pub:art_url");

    expect(
      findMatchingPublishedWechatPost(
        { postId: "pub:recovered-eb4856e7", publicPath: "" },
        remotePosts,
        { localTitle: "生产与游戏：两种并存的母题", siteUrl },
      )?.id,
    ).toBe("pub:art_unique");

    expect(
      findMatchingPublishedWechatPost(
        { postId: "mass:msg_42", publicPath: "" },
        remotePosts,
        { localTitle: "生产与游戏：两种并存的母题", siteUrl },
      )?.id,
    ).toBe("pub:art_unique");

    // Truncated long title matches WeChat's 32-char title limit.
    const longTitle = "一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十";
    expect(
      findMatchingPublishedWechatPost(
        { postId: "pub:recovered-long", publicPath: "" },
        [
          {
            id: "pub:art_long",
            title: longTitle.slice(0, 32),
            publicPath: "https://mp.weixin.qq.com/s/long",
          },
        ],
        { localTitle: longTitle, siteUrl },
      )?.id,
    ).toBe("pub:art_long");

    // Ambiguous duplicate titles return null.
    expect(
      findMatchingPublishedWechatPost(
        { postId: "pub:recovered-dup", publicPath: "" },
        remotePosts,
        { localTitle: "重复标题文章", siteUrl },
      ),
    ).toBeNull();

    // Consumed IDs are skipped (making duplicate unambiguous when one is consumed).
    expect(
      findMatchingPublishedWechatPost(
        { postId: "pub:recovered-consumed", publicPath: "" },
        remotePosts,
        {
          localTitle: "已经被占用的文章",
          siteUrl,
          consumedKeys: new Set([`${siteUrl}\0pub:art_consumed`]),
        },
      ),
    ).toBeNull();
    expect(
      findMatchingPublishedWechatPost(
        { postId: "pub:recovered-dup", publicPath: "" },
        remotePosts,
        {
          localTitle: "重复标题文章",
          siteUrl,
          consumedKeys: new Set([`${siteUrl}\0pub:art_dup_1`]),
        },
      )?.id,
    ).toBe("pub:art_dup_2");

    // Non-placeholder IDs and drafts are ignored.
    expect(
      findMatchingPublishedWechatPost(
        { postId: "pub:real_article_id", publicPath: "" },
        remotePosts,
        { localTitle: "生产与游戏：两种并存的母题", siteUrl },
      ),
    ).toBeNull();
    expect(
      findMatchingPublishedWechatPost(
        { postId: "draft_media_1", publicPath: "" },
        remotePosts,
        { localTitle: "仅草稿文章", siteUrl },
      ),
    ).toBeNull();
    expect(
      findMatchingPublishedWechatPost(
        { postId: "pub:recovered-draft", publicPath: "" },
        remotePosts,
        { localTitle: "仅草稿文章", siteUrl },
      ),
    ).toBeNull();
  });

  it("reconciles all slots of a multi-article pub-pending publish in one shared pass (success and failure)", () => {
    const publishedStatus = {
      publishState: "published",
      articleId: "art_9",
      articleUrl: "https://mp.weixin.qq.com/s/slot0",
      articles: [
        { idx: 1, index: 0, articleUrl: "https://mp.weixin.qq.com/s/slot0" },
        { idx: 2, index: 1, articleUrl: "https://mp.weixin.qq.com/s/slot1" },
        { idx: 3, index: 2, articleUrl: "https://mp.weixin.qq.com/s/slot2" },
      ],
    };
    const remoteById = new Map([
      ["pub:art_9#0", { id: "pub:art_9#0", title: "Slot 0" }],
      ["pub:art_9#1", { id: "pub:art_9#1", title: "Slot 1" }],
      ["pub:art_9#2", { id: "pub:art_9#2", title: "Slot 2" }],
    ]);
    for (let i = 0; i < 3; i += 1) {
      const res = reconcilePendingWechatPublishBinding({
        cachedBinding: {
          postId: `pub-pending:job_9#${i}`,
          status: "published",
          remoteKind: "published",
          articleIndex: i,
          articleCount: 3,
          sourceDraftId: `draft:m_9#${i}`,
        },
        publishStatus: publishedStatus,
        remoteById,
      });
      expect(res.action).toBe("published");
      if (res.action === "published") {
        expect(res.nextPostId).toBe(`pub:art_9#${i}`);
        expect(res.nextBinding.publicPath).toBe(`https://mp.weixin.qq.com/s/slot${i}`);
        expect(res.nextBinding.remoteUrl).toBe(`https://mp.weixin.qq.com/s/slot${i}`);
        expect(res.matchedRemote?.id).toBe(`pub:art_9#${i}`);
      }
    }

    const failedStatus = {
      publishState: "failed",
      failureReason: "原创校验未通过（第 2 篇）",
      failIndices: [1],
    };
    const reverted = reconcilePendingWechatPublishBinding({
      cachedBinding: {
        postId: "pub-pending:job_9#0",
        status: "published",
        remoteKind: "published",
        remoteUrl: "https://mp.weixin.qq.com/s/stale",
        sourceDraftId: "draft:m_9#0",
        articleIndex: 0,
        articleCount: 3,
      },
      publishStatus: failedStatus,
      fallbackDraft: { id: "draft:m_9#0", status: "draft" },
    });
    expect(reverted.action).toBe("reverted-to-draft");
    if (reverted.action === "reverted-to-draft") {
      expect(reverted.nextBinding.postId).toBe("draft:m_9#0");
      expect(reverted.nextBinding.status).toBe("draft");
      expect(reverted.nextBinding.remoteUrl).toBeUndefined();
      expect(reverted.nextBinding.sourceDraftId).toBeUndefined();
    }

    const removed = reconcilePendingWechatPublishBinding({
      cachedBinding: {
        postId: "pub-pending:job_9#1",
        status: "published",
        remoteKind: "published",
        articleIndex: 1,
        articleCount: 3,
      },
      publishStatus: failedStatus,
      fallbackDraft: null,
    });
    expect(removed).toEqual({
      action: "remove-binding",
      removeFromTargets: false,
    });

    const bundleRec: any = {
      bundleId: "b_9",
      status: "freepublish-pending",
      items: [
        { slotIndex: 0, docId: "d0", remoteTitle: "0" },
        { slotIndex: 1, docId: "d1", remoteTitle: "1" },
        { slotIndex: 2, docId: "d2", remoteTitle: "2" },
      ],
    };
    expect(applyPublishStatusToWechatBundle(bundleRec, failedStatus)).toBe(true);
    expect(bundleRec.status).toBe("freepublish-failed");
    expect(bundleRec.items[0].failReason).toBeUndefined();
    expect(bundleRec.items[1].failReason).toBe("原创校验未通过（第 2 篇）");
    expect(bundleRec.items[2].failReason).toBeUndefined();

    expect(applyPublishStatusToWechatBundle(bundleRec, publishedStatus)).toBe(true);
    expect(bundleRec.status).toBe("published");
    expect(bundleRec.remoteArticleId).toBe("art_9");
    expect(bundleRec.items[1].failReason).toBeUndefined();
    expect(bundleRec.items[2].articleUrl).toBe("https://mp.weixin.qq.com/s/slot2");
  });

  it("syncs post-links on mass failures, single-slot deletes, and never clobbers newer drafts", () => {
    const wxSite = "wechat://wx_term";
    const mkStore = (records: Record<string, any>) => ({ records });

    // 1. Mass SEND_FAIL clears all 3 slots while keeping targetSites
    const massFailStore = mkStore({
      d0: { docId: "d0", targetSites: [wxSite], bindings: { [wxSite]: { postId: "mass:msg_1#0", status: "published", msgId: "msg_1", bundleId: "b1", articleIndex: 0 } } },
      d1: { docId: "d1", targetSites: [wxSite], bindings: { [wxSite]: { postId: "mass:msg_1#1", status: "published", msgId: "msg_1", bundleId: "b1", articleIndex: 1 } } },
      d2: { docId: "d2", targetSites: [wxSite], bindings: { [wxSite]: { postId: "mass:msg_1#2", status: "published", msgId: "msg_1", bundleId: "b1", articleIndex: 2 } } },
      newerDraft: { docId: "newerDraft", targetSites: [wxSite], bindings: { [wxSite]: { postId: "draft:new_m", status: "draft", remoteKind: "draft", msgId: "msg_1", bundleId: "b1" } } },
    });
    const massFailRes = syncPostLinksForWechatBundleTermination(massFailStore, wxSite, {
      mode: "mass",
      msgId: "msg_1",
      bundleId: "b1",
      articleIndex: null,
    });
    expect(massFailRes.changed).toBe(true);
    expect(massFailRes.removedDocIds).toEqual(["d0", "d1", "d2"]);
    expect(massFailStore.records.d0.bindings[wxSite]).toBeUndefined();
    expect(massFailStore.records.d0.targetSites).toEqual([wxSite]);
    expect(massFailStore.records.newerDraft.bindings[wxSite]?.postId).toBe("draft:new_m");

    // 2. Mass single-slot delete removes only slot 1
    const massSlotStore = mkStore({
      d0: { docId: "d0", targetSites: [wxSite], bindings: { [wxSite]: { postId: "mass:msg_2#0", status: "published", msgId: "msg_2", bundleId: "b2", articleIndex: 0 } } },
      d1: { docId: "d1", targetSites: [wxSite], bindings: { [wxSite]: { postId: "mass:msg_2#1", status: "published", msgId: "msg_2", bundleId: "b2", articleIndex: 1 } } },
      d2: { docId: "d2", targetSites: [wxSite], bindings: { [wxSite]: { postId: "mass:msg_2#2", status: "published", msgId: "msg_2", bundleId: "b2", articleIndex: 2 } } },
    });
    const massSlotRes = syncPostLinksForWechatBundleTermination(massSlotStore, wxSite, {
      mode: "mass",
      msgId: "msg_2",
      bundleId: "b2",
      articleIndex: 1,
    });
    expect(massSlotRes.removedDocIds).toEqual(["d1"]);
    expect(massSlotStore.records.d0.bindings[wxSite]).toBeDefined();
    expect(massSlotStore.records.d1.bindings[wxSite]).toBeUndefined();
    expect(massSlotStore.records.d2.bindings[wxSite]).toBeDefined();

    // 3. Free-publish single-slot delete removes only slot 0
    const fpSlotStore = mkStore({
      d0: { docId: "d0", targetSites: [wxSite], bindings: { [wxSite]: { postId: "pub:art_5#0", status: "published", remoteKind: "published", bundleId: "b5", articleIndex: 0 } } },
      d1: { docId: "d1", targetSites: [wxSite], bindings: { [wxSite]: { postId: "pub:art_5#1", status: "published", remoteKind: "published", bundleId: "b5", articleIndex: 1 } } },
    });
    const fpSlotRes = syncPostLinksForWechatBundleTermination(fpSlotStore, wxSite, {
      mode: "freepublish",
      articleId: "art_5",
      bundleId: "b5",
      articleIndex: 0,
    });
    expect(fpSlotRes.removedDocIds).toEqual(["d0"]);
    expect(fpSlotRes.removedPostIds).toEqual(["pub:art_5#0"]);
    expect(fpSlotStore.records.d0.bindings[wxSite]).toBeUndefined();
    expect(fpSlotStore.records.d1.bindings[wxSite]).toBeDefined();
  });
});
