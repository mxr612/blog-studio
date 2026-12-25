import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateFallbackCoverPng } from "@mxr612/blog-cli/wechat-shared";

vi.mock("electron", () => ({
  nativeImage: {
    createFromBuffer: () => ({
      isEmpty: () => false,
      toPNG: () => Buffer.alloc(0),
    }),
  },
}));

import {
  computeWechatLocalHash,
  pushArticleToWechatSite,
} from "../electron/wechat-bridge.mjs";

const tempDirs: string[] = [];

async function makeTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "wechat-bridge-test-"));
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

describe("wechat-bridge partial publish failure recovery", () => {
  it("attaches savedDraft bindingEntry and uploadedAssets when freepublish fails after createPost", async () => {
    const dir = await makeTempDir();
    const imgPath = path.join(dir, "body.png");
    await writeFile(imgPath, generateFallbackCoverPng("#2563eb", { width: 8, height: 8 }));

    const rawBody = "正文段落\n\n![插图](./body.png)";
    const wechatMeta = { theme: "minimal" as const };
    const expectedHash = computeWechatLocalHash({
      title: "测试文章",
      summary: "摘要",
      body: rawBody,
      bibliography: "",
      citationStyle: "apa",
      wechatMeta,
    });

    const client = {
      uploadImage: vi.fn(async () => ({
        url: "https://mmbiz.qpic.cn/mmbiz_png/body_1/0",
      })),
      uploadThumbImage: vi.fn(async () => ({
        mediaId: "thumb_1",
        url: "https://mmbiz.qpic.cn/mmbiz_png/thumb_1/0",
      })),
      createPost: vi.fn(async () => ({
        id: "draft_saved_1",
        slug: "test-post",
        updatedAt: "2026-12-25T07:00:00.000Z",
      })),
      updatePost: vi.fn(),
      publishDraft: vi.fn(async () => {
        const err = new Error("quota exceeded") as Error & { code: string; status: number };
        err.code = "RATE_LIMITED";
        err.status = 429;
        throw err;
      }),
    };

    let caught: any = null;
    try {
      await pushArticleToWechatSite({
        client: client as any,
        conn: {
          baseUrl: "wechat://wx_bridge_test",
          siteAlias: "测试公众号",
          wechat: { authMode: "openapi", appId: "wx_bridge_test" },
        } as any,
        rawBody,
        title: "测试文章",
        summary: "摘要",
        wechatMeta,
        publishMode: "freepublish",
        baseDir: dir,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(Error);
    expect(caught.message).toContain("草稿已保存至草稿箱");
    expect(caught.code).toBe("RATE_LIMITED");
    expect(caught.status).toBe(429);
    expect(caught.savedDraft?.bindingEntry).toMatchObject({
      postId: "draft_saved_1",
      slug: "test-post",
      status: "draft",
      publishedAt: null,
      publicPath: "",
      remoteKind: "draft",
      syncedLocalHash: expectedHash,
      thumbMediaId: "thumb_1",
    });
    expect(caught.savedDraft?.uploadedAssets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rawKey: "./body.png",
          remoteUrl: "https://mmbiz.qpic.cn/mmbiz_png/body_1/0",
        }),
      ]),
    );
  });

  it("attaches savedDraft when massSendDraft fails after createPost", async () => {
    const dir = await makeTempDir();
    const rawBody = "纯文字测试正文";

    const client = {
      uploadImage: vi.fn(),
      uploadThumbImage: vi.fn(async () => ({
        mediaId: "thumb_mass_1",
        url: "https://mmbiz.qpic.cn/mmbiz_png/thumb_mass_1/0",
      })),
      createPost: vi.fn(async () => ({
        id: "draft_mass_saved",
        slug: "mass-test",
        updatedAt: "2026-12-25T07:05:00.000Z",
      })),
      updatePost: vi.fn(),
      massSendDraft: vi.fn(async () => {
        throw new Error("45028 mass quota exhausted");
      }),
    };

    let caught: any = null;
    try {
      await pushArticleToWechatSite({
        client: client as any,
        conn: {
          baseUrl: "wechat://wx_bridge_mass",
          siteAlias: "测试公众号",
          wechat: { authMode: "openapi", appId: "wx_bridge_mass" },
        } as any,
        rawBody,
        title: "群发测试",
        publishMode: "mass",
        baseDir: dir,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(Error);
    expect(caught.message).toContain("群发失败");
    expect(caught.savedDraft?.bindingEntry).toMatchObject({
      postId: "draft_mass_saved",
      status: "draft",
      remoteKind: "draft",
      thumbMediaId: "thumb_mass_1",
    });
  });
});
