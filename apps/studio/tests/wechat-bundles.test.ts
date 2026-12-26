import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defaultWechatBundlesPath,
  deleteWechatBundle,
  findWechatBundleByArticleId,
  findWechatBundleByMediaId,
  findWechatBundleByPublishId,
  listWechatBundles,
  readWechatBundles,
  upsertWechatBundle,
  writeWechatBundles,
} from "@mxr612/blog-cli/wechat-bundles";

vi.mock("electron", () => ({
  nativeImage: {
    createFromBuffer: () => ({ isEmpty: () => true, toPNG: () => Buffer.alloc(0) }),
  },
}));

import { pushBundleToWechatSite } from "../electron/wechat-bridge.mjs";

const tempDirs: string[] = [];
afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("WeChat multi-article bundle store & bridge", () => {
  it("persists bundle records atomically via POST_CLI_WECHAT_BUNDLES override", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "bs-wx-bundle-store-"));
    tempDirs.push(dir);
    const filePath = path.join(dir, "bundles.json");
    expect(defaultWechatBundlesPath({ POST_CLI_WECHAT_BUNDLES: filePath })).toBe(
      path.resolve(filePath),
    );

    const store = await readWechatBundles(filePath);
    const rec = upsertWechatBundle(store, {
      bundleId: "b1",
      siteUrl: "wechat://wx_store",
      label: "周刊 #1",
      status: "draft",
      remoteMediaId: "m1",
      items: [
        { slotIndex: 0, docId: "d1", remoteTitle: "头条" },
        { slotIndex: 1, docId: "d2", remoteTitle: "次条" },
      ],
    });
    await writeWechatBundles(filePath, store);

    const reloaded = await readWechatBundles(filePath);
    expect(findWechatBundleByMediaId(reloaded, "wechat://wx_store", "m1")?.bundleId).toBe(
      rec.bundleId,
    );

    upsertWechatBundle(reloaded, {
      bundleId: "b_failed",
      siteUrl: "wechat://wx_store",
      status: "freepublish-failed",
      publishId: "pub_job_7",
      remoteArticleId: "art_pub_7",
      items: [
        { slotIndex: 0, docId: "d1", remoteTitle: "头条", failReason: "审核未通过" },
      ],
    });
    await writeWechatBundles(filePath, reloaded);

    const reloadedAgain = await readWechatBundles(filePath);
    expect(findWechatBundleByPublishId(reloadedAgain, "wechat://wx_store", "pub_job_7")?.status).toBe(
      "freepublish-failed",
    );
    expect(findWechatBundleByArticleId(reloadedAgain, "wechat://wx_store", "pub:art_pub_7#0")?.bundleId).toBe(
      "b_failed",
    );
    expect(findWechatBundleByArticleId(reloadedAgain, "wechat://wx_store", "art_pub_7")?.bundleId).toBe(
      "b_failed",
    );
    expect(listWechatBundles(reloadedAgain, "wechat://wx_store")).toHaveLength(2);
    expect(deleteWechatBundle(reloadedAgain, "b1")).toBe(true);
    expect(deleteWechatBundle(reloadedAgain, "b_failed")).toBe(true);
    expect(listWechatBundles(reloadedAgain)).toHaveLength(0);
  });

  it("handles create, in-place update, reorder replace, targeted mass send, and savedBundle rollback on failure", async () => {
    const clientCalls: string[] = [];
    let failMass = false;
    const client: any = {
      uploadImage: vi.fn(async () => ({ url: "https://mmbiz.qpic.cn/i.png" })),
      uploadThumbImage: vi.fn(async () => ({ mediaId: "thumb_x", url: "https://mmbiz.qpic.cn/t.png" })),
      createDraftBundle: vi.fn(async (payloads: any[]) => {
        clientCalls.push(`create:${payloads.length}`);
        return {
          ok: true,
          mediaId: "m_created",
          articleCount: payloads.length,
          articles: payloads.map((p, idx) => ({ id: `draft:m_created#${idx}`, slug: `s${idx}`, title: p.title })),
        };
      }),
      updateDraftArticle: vi.fn(async (_mediaId: string, idx: number, payload: any) => {
        clientCalls.push(`update:${idx}`);
        return { ok: true, mediaId: "m_created", index: idx, article: { id: `draft:m_created#${idx}`, title: payload.title } };
      }),
      replaceDraftBundle: vi.fn(async (_oldId: string, payloads: any[]) => {
        clientCalls.push(`replace:${payloads.length}`);
        return {
          ok: true,
          mediaId: "m_replaced",
          replacedMediaId: "m_created",
          oldDraftDeleted: true,
          articleCount: payloads.length,
          articles: payloads.map((p, idx) => ({ id: `draft:m_replaced#${idx}`, slug: `r${idx}`, title: p.title })),
        };
      }),
      massSendDraft: vi.fn(async () => {
        clientCalls.push("mass");
        if (failMass) throw new Error("quota exceeded");
        return { ok: true, mode: "mass", msgId: "msg_99", msgDataId: "data_99", clientMsgId: "cid_12345678" };
      }),
    };
    const conn: any = { baseUrl: "wechat://wx_bridge", siteAlias: "桥接号", wechat: { authMode: "openapi" } };
    const mkItem = (docId: string, title: string, body: string) => ({
      docId,
      title,
      rawBody: body,
      baseDir: os.tmpdir(),
    });

    // 1. Create
    const created = await pushBundleToWechatSite({
      client,
      conn,
      items: [mkItem("d1", "A", "body A"), mkItem("d2", "B", "body B")],
    });
    expect(created.bundleRecord.remoteMediaId).toBe("m_created");
    expect(created.slotResults.map((s) => s.binding.postId)).toEqual([
      "draft:m_created#0",
      "draft:m_created#1",
    ]);

    // 2. Same order, only slot 1 changed -> in-place updateDraftArticle(1)
    await pushBundleToWechatSite({
      client,
      conn,
      bundle: created.bundleRecord,
      items: [mkItem("d1", "A", "body A"), mkItem("d2", "B", "body B changed")],
    });
    expect(clientCalls).toContain("update:1");
    expect(clientCalls).not.toContain("update:0");

    // 3. Reordered -> replaceDraftBundle
    const reordered = await pushBundleToWechatSite({
      client,
      conn,
      bundle: created.bundleRecord,
      items: [mkItem("d2", "B", "body B"), mkItem("d1", "A", "body A")],
    });
    expect(reordered.bundleRecord.remoteMediaId).toBe("m_replaced");
    expect(clientCalls).toContain("replace:2");

    // 4. Mass send failure after draft saved attaches savedBundle
    failMass = true;
    await expect(
      pushBundleToWechatSite({
        client,
        conn,
        items: [mkItem("d1", "A", "a"), mkItem("d2", "B", "b")],
        publishMode: "mass",
        massTarget: { isToAll: false, tagId: 102, tagName: "VIP" },
      }),
    ).rejects.toMatchObject({
      savedBundle: {
        bundleRecord: {
          status: "draft",
          remoteMediaId: "m_created",
        },
      },
    });

    // 5. Targeted mass send success records msgId/msgDataId/massTarget
    failMass = false;
    const sent = await pushBundleToWechatSite({
      client,
      conn,
      items: [mkItem("d1", "A", "a"), mkItem("d2", "B", "b")],
      publishMode: "mass",
      massTarget: { isToAll: false, tagId: 102, tagName: "VIP" },
    });
    expect(sent.bundleRecord.status).toBe("mass-sending");
    expect(sent.bundleRecord.msgId).toBe("msg_99");
    expect(sent.bundleRecord.msgDataId).toBe("data_99");
    expect(sent.bundleRecord.massTarget).toEqual({
      isToAll: false,
      tagId: 102,
      tagName: "VIP",
    });
    expect(sent.slotResults[0].binding.msgDataId).toBe("data_99");
    expect(sent.slotResults[0].binding.articleCount).toBe(2);

    // 6. Re-pushing from a published/mass-sending bundle mints a fresh bundleId and calls createDraftBundle
    clientCalls.length = 0;
    const clonedFromSent = await pushBundleToWechatSite({
      client,
      conn,
      bundle: sent.bundleRecord,
      items: [mkItem("d1", "A", "a"), mkItem("d2", "B", "b")],
    });
    expect(clonedFromSent.bundleRecord.bundleId).not.toBe(sent.bundleRecord.bundleId);
    expect(clientCalls).toContain("create:2");
    expect(clientCalls).not.toContain("replace:2");

    clientCalls.length = 0;
    const publishedBundle = { ...created.bundleRecord, status: "published" as const };
    const clonedFromPublished = await pushBundleToWechatSite({
      client,
      conn,
      bundle: publishedBundle,
      items: [mkItem("d1", "A", "a"), mkItem("d2", "B", "b")],
    });
    expect(clonedFromPublished.bundleRecord.bundleId).not.toBe(publishedBundle.bundleId);
    expect(clientCalls).toContain("create:2");

    // 7. Re-pushing from a freepublish-failed bundle reuses bundleId and updates/replaces draft cleanly
    clientCalls.length = 0;
    const failedBundle = { ...created.bundleRecord, status: "freepublish-failed" as const };
    const retriedFailed = await pushBundleToWechatSite({
      client,
      conn,
      bundle: failedBundle,
      items: [mkItem("d1", "A", "body A"), mkItem("d2", "B", "body B retry")],
    });
    expect(retriedFailed.bundleRecord.bundleId).toBe(failedBundle.bundleId);
    expect(clientCalls).toContain("update:1");
  });
});
