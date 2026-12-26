import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createWechatOpenApiClient,
  mapWechatOpenApiError,
  WECHAT_QUOTA_ENDPOINTS,
} from "@mxr612/blog-cli/wechat-openapi";
import {
  computeCenteredCropSpec,
  normalizeWechatCropSpec,
  sanitizeWechatPublicMeta,
} from "@mxr612/blog-cli/site-utils";
import { validateWechatArticleContent } from "@mxr612/blog-cli/wechat-shared";
import {
  createWechatWebClient,
  parseMpCommonDataFromHtml,
} from "@mxr612/blog-cli/wechat-web";
import {
  generateFallbackCoverPng,
  prepareWechatArticleForUpload,
} from "@mxr612/blog-cli/wechat-shared";
import {
  createEmptyPostLinksStore,
  findOrCreateRecord,
  findRecordByDocId,
  readPostLinks,
  setRecordWechatMeta,
  upsertRecordBinding,
  writePostLinks,
} from "../electron/post-links.mjs";

const tempDirs: string[] = [];

async function makeTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "wechat-clients-test-"));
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

describe("wechat-openapi client", () => {
  it("maps error codes carefully (48001 permissionDenied != UNAUTHORIZED, 40164 IP whitelist, 40001 UNAUTHORIZED)", () => {
    const err48001 = mapWechatOpenApiError(48001, "api unauthorized");
    expect(err48001.code).toBe("VALIDATION_ERROR");
    expect(err48001.code).not.toBe("UNAUTHORIZED");
    expect((err48001.details as { permissionDenied?: boolean })?.permissionDenied).toBe(
      true,
    );

    const err40164 = mapWechatOpenApiError(40164, "invalid ip");
    expect(err40164.code).toBe("VALIDATION_ERROR");
    expect(err40164.message).toContain("IP 白名单");

    const err40001 = mapWechatOpenApiError(40001, "invalid credential");
    expect(err40001.code).toBe("UNAUTHORIZED");
  });

  it("caches stable_token, retries once on 40001, rewrites to proxyUrl, handles GIF/thumb uploads & CRUD", async () => {
    const dir = await makeTempDir();
    const imgPath = path.join(dir, "pic.png");
    const pngBytes = generateFallbackCoverPng("#2563eb", { width: 8, height: 8 });
    await writeFile(imgPath, pngBytes);

    let tokenCalls = 0;
    let draftGetAttempts = 0;
    const calledUrls: string[] = [];

    const fetchImpl: typeof globalThis.fetch = async (input, init = {}) => {
      const url = new URL(String(input));
      calledUrls.push(url.toString());

      if (url.pathname === "/cgi-bin/stable_token") {
        tokenCalls += 1;
        return new Response(
          JSON.stringify({
            access_token: `tok_${tokenCalls}`,
            expires_in: 7200,
          }),
          { status: 200 },
        );
      }

      if (url.pathname === "/cgi-bin/get_api_domain_ip") {
        return new Response(JSON.stringify({ ip_list: ["127.0.0.1"] }), {
          status: 200,
        });
      }

      if (url.pathname === "/cgi-bin/draft/count") {
        return new Response(JSON.stringify({ total_count: 1 }), {
          status: 200,
        });
      }

      if (url.pathname === "/cgi-bin/media/uploadimg") {
        return new Response(
          JSON.stringify({ url: "https://mmbiz.qpic.cn/mmbiz_png/uploaded/0" }),
          { status: 200 },
        );
      }

      if (url.pathname === "/cgi-bin/material/add_material") {
        let materialSeq = 0;
        const bodyText =
          typeof init.body === "object" && init.body && "get" in init.body
            ? String((init.body as FormData).get("media") ?? "")
            : "";
        materialSeq += 1;
        // Return thumb_media_1 for initial PNG cover, gif_media_1 if GIF uploaded later
        const rawForm = init.body as FormData | undefined;
        const fileEntry = rawForm?.get?.("media") as File | null | undefined;
        const isGif = fileEntry?.name?.endsWith(".gif") || bodyText.includes("gif");
        if (isGif) {
          return new Response(
            JSON.stringify({
              media_id: `gif_media_${materialSeq}`,
              url: "https://mmbiz.qpic.cn/mmbiz_gif/gif1/0",
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            media_id: "thumb_media_1",
            url: "https://mmbiz.qpic.cn/mmbiz_png/thumb1/0",
          }),
          { status: 200 },
        );
      }

      if (url.pathname === "/cgi-bin/draft/add") {
        const payload = JSON.parse(String(init.body ?? "{}"));
        expect(payload.articles[0].thumb_media_id).toBe("thumb_media_1");
        return new Response(JSON.stringify({ media_id: "draft_m1" }), {
          status: 200,
        });
      }

      if (url.pathname === "/cgi-bin/draft/get") {
        draftGetAttempts += 1;
        if (draftGetAttempts === 1) {
          // Simulate expired access_token -> triggers 1x force refresh & retry
          return new Response(JSON.stringify({ errcode: 40001, errmsg: "expired" }), {
            status: 200,
          });
        }
        return new Response(
          JSON.stringify({
            news_item: [
              {
                title: "测试草稿标题",
                author: "作者",
                digest: "摘要",
                content: "<p>段落 <strong>加粗</strong></p>",
                thumb_media_id: "thumb_media_1",
                thumb_url: "https://mmbiz.qpic.cn/mmbiz_png/thumb1/0",
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (url.pathname === "/cgi-bin/draft/batchget") {
        return new Response(
          JSON.stringify({
            total_count: 1,
            item: [
              {
                media_id: "draft_m1",
                update_time: 1734000000,
                content: {
                  news_item: [
                    {
                      title: "草稿一篇",
                      digest: "摘要",
                      content: "<p>草稿正文</p>",
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (url.pathname === "/cgi-bin/freepublish/batchget") {
        return new Response(
          JSON.stringify({
            total_count: 1,
            item: [
              {
                article_id: "art_99",
                update_time: 1734000100,
                content: {
                  news_item: [
                    {
                      title: "已群发文章",
                      digest: "摘要",
                      content: "<p>已发内容</p>",
                      url: "https://mp.weixin.qq.com/s/art99",
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (url.pathname === "/cgi-bin/draft/update") {
        return new Response(JSON.stringify({ errcode: 0, errmsg: "ok" }), {
          status: 200,
        });
      }

      if (url.pathname === "/cgi-bin/draft/delete") {
        return new Response(JSON.stringify({ errcode: 0, errmsg: "ok" }), {
          status: 200,
        });
      }

      throw new Error(`Unexpected request: ${url}`);
    };

    const client = createWechatOpenApiClient({
      baseUrl: "wechat://wx123456",
      appId: "wx123456",
      appSecret: "sec_123",
      proxyUrl: "https://relay.example.com",
      fetchImpl,
    });

    const verify = await client.verifyConnection();
    expect(verify.ok).toBe(true);
    expect(calledUrls.every((u) => u.startsWith("https://relay.example.com/"))).toBe(
      true,
    );

    // Prepare article with local PNG image + fallback cover
    const prepared = await prepareWechatArticleForUpload({
      markdown: "![本地图](./pic.png)\n\n正文段落",
      title: "超长标题".repeat(15),
      summary: "",
      wechatMeta: { author: "作者笔名很长超过了十六个字限制的测试", theme: "lapis" },
      baseDir: dir,
      client,
      fetchImpl,
    });
    expect(prepared.article.title.length).toBeLessThanOrEqual(32);
    expect(prepared.article.author.length).toBeLessThanOrEqual(16);
    expect(prepared.article.content).toContain(
      "https://mmbiz.qpic.cn/mmbiz_png/uploaded/0",
    );
    expect(prepared.article.thumbMediaId).toBe("thumb_media_1");

    const created = await client.createPost({
      title: prepared.article.title,
      wechatArticle: prepared.article,
    });
    expect(created.id).toBe("draft_m1");

    const fetched = await client.getPost("draft_m1");
    expect(fetched.title).toBe("测试草稿标题");
    expect(fetched.body).toContain("段落 **加粗**");
    expect(tokenCalls).toBe(2); // initial + forced retry after 40001

    const listed = await client.listPosts();
    expect(listed.map((p) => p.id)).toEqual(["draft_m1", "pub:art_99"]);
    expect(listed[1]?.publicPath).toBe("https://mp.weixin.qq.com/s/art99");

    // GIF fallback to add_material
    const gifBytes = Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;", "binary");
    const gifUploaded = await client.uploadImage("anim.gif", {
      buffer: gifBytes,
      filename: "anim.gif",
    });
    expect(gifUploaded.url).toBe("https://mmbiz.qpic.cn/mmbiz_gif/gif1/0");

    // Archive draft deletes it, archive pub:* is a safe no-op
    await client.archivePost("draft_m1");
    const pubArchive = await client.archivePost("pub:art_99");
    expect(pubArchive.ok).toBe(true);
  });

  it("handles freepublish/submit + polling, freepublish errors, massSendDraft, and non-draft ID lifecycle", async () => {
    let pollMode: "published" | "pending" | "rejected" = "published";
    let massErrorCode = 0;
    const calledPaths: string[] = [];
    let lastMassPayload: any = null;
    let draftAddCalls = 0;
    let draftDeleteCalls = 0;

    const fetchImpl: typeof globalThis.fetch = async (input, init = {}) => {
      const url = new URL(String(input));
      calledPaths.push(url.pathname);

      if (url.pathname === "/cgi-bin/stable_token") {
        return new Response(
          JSON.stringify({ access_token: "tok_pub_test", expires_in: 7200 }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/freepublish/submit") {
        return new Response(
          JSON.stringify({ errcode: 0, publish_id: "pub_job_1", msg_data_id: "msg_1" }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/freepublish/get") {
        if (pollMode === "published") {
          return new Response(
            JSON.stringify({
              publish_id: "pub_job_1",
              publish_status: 0,
              article_id: "art_final_1",
              article_detail: {
                count: 1,
                item: [{ idx: 1, article_url: "https://mp.weixin.qq.com/s/final1" }],
              },
            }),
            { status: 200 },
          );
        }
        if (pollMode === "pending") {
          return new Response(
            JSON.stringify({ publish_id: "pub_job_1", publish_status: 1 }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({ publish_id: "pub_job_1", publish_status: 4 }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/message/mass/sendall") {
        lastMassPayload = JSON.parse(String(init.body ?? "{}"));
        if (massErrorCode) {
          return new Response(
            JSON.stringify({ errcode: massErrorCode, errmsg: "quota exceeded" }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            errcode: 0,
            errmsg: "send job submission success",
            msg_id: 10000123,
            msg_data_id: 22474836,
          }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/draft/add") {
        draftAddCalls += 1;
        return new Response(JSON.stringify({ media_id: `new_draft_${draftAddCalls}` }), {
          status: 200,
        });
      }
      if (url.pathname === "/cgi-bin/draft/delete") {
        draftDeleteCalls += 1;
        return new Response(JSON.stringify({ errcode: 0 }), { status: 200 });
      }
      throw new Error(`Unexpected path: ${url.pathname}`);
    };

    const client = createWechatOpenApiClient({
      baseUrl: "wechat://wx_pub_test",
      appId: "wx_pub_test",
      appSecret: "sec_pub",
      fetchImpl,
    });

    // 1. freepublish published immediately
    const pubOk = await client.publishDraft("draft_1", { pollIntervalMs: 0 });
    expect(pubOk).toMatchObject({
      ok: true,
      mode: "freepublish",
      publishId: "pub_job_1",
      msgDataId: "msg_1",
      publishState: "published",
      articleId: "art_final_1",
      articleUrl: "https://mp.weixin.qq.com/s/final1",
      articles: [
        {
          idx: 1,
          index: 0,
          articleUrl: "https://mp.weixin.qq.com/s/final1",
        },
      ],
    });

    // 2. freepublish still pending after polls
    pollMode = "pending";
    const pubPending = await client.publishDraft("draft_1", {
      maxPolls: 2,
      pollIntervalMs: 0,
    });
    expect(pubPending.publishState).toBe("pending");
    expect(pubPending.articleUrl).toBe("");

    // 3. freepublish rejected throws validation error
    pollMode = "rejected";
    await expect(
      client.publishDraft("draft_1", { pollIntervalMs: 0 }),
    ).rejects.toThrow("平台审核不通过");

    // 4. massSendDraft succeeds & preserves options
    const massOk = await client.massSendDraft("draft_1", {
      isToAll: true,
      sendIgnoreReprint: true,
    });
    expect(massOk).toMatchObject({
      ok: true,
      mode: "mass",
      msgId: "10000123",
      msgDataId: "22474836",
    });
    expect(typeof massOk.clientMsgId).toBe("string");
    expect(massOk.clientMsgId.length).toBeGreaterThanOrEqual(10);
    expect(lastMassPayload).toMatchObject({
      filter: { is_to_all: true },
      mpnews: { media_id: "draft_1" },
      msgtype: "mpnews",
      send_ignore_reprint: 1,
      clientmsgid: massOk.clientMsgId,
    });

    // 5. 45028 maps to quota exceeded rate limit error
    massErrorCode = 45028;
    await expect(client.massSendDraft("draft_1")).rejects.toMatchObject({
      code: "RATE_LIMITED",
      status: 429,
      details: { errcode: 45028 },
    });

    // 6. updatePost on pub-pending: / mass: creates new draft instead of calling draft/update
    const recreated1 = await client.updatePost("pub-pending:pub_job_1", {
      title: "新标题",
      wechatArticle: {
        title: "新标题",
        author: "",
        digest: "摘要",
        content: "<p>body</p>",
        contentSourceUrl: "",
        thumbMediaId: "thumb_existing",
        needOpenComment: 0,
        onlyFansCanComment: 0,
      },
    });
    expect(recreated1.id).toBe("new_draft_1");

    const recreated2 = await client.updatePost("mass:10000123", {
      title: "新标题2",
      wechatArticle: {
        title: "新标题2",
        author: "",
        digest: "摘要",
        content: "<p>body</p>",
        contentSourceUrl: "",
        thumbMediaId: "thumb_existing",
        needOpenComment: 0,
        onlyFansCanComment: 0,
      },
    });
    expect(recreated2.id).toBe("new_draft_2");

    // 7. archivePost skips draft/delete for pub-pending: / mass:
    const archPending = await client.archivePost("pub-pending:pub_job_1");
    const archMass = await client.archivePost("mass:10000123");
    expect(archPending.skippedRemoteDelete).toBe(true);
    expect(archMass.skippedRemoteDelete).toBe(true);
    expect(draftDeleteCalls).toBe(0);
    expect(calledPaths).toContain("/cgi-bin/freepublish/submit");
    expect(calledPaths).toContain("/cgi-bin/message/mass/sendall");
  });

  it("queries single and aggregated OpenAPI quotas cleanly and exposes autoSyncDraft defaults", async () => {
    const fetchImpl: typeof globalThis.fetch = async (input, init = {}) => {
      const url = new URL(String(input));
      if (url.pathname === "/cgi-bin/stable_token") {
        return new Response(
          JSON.stringify({ access_token: "tok_quota_1", expires_in: 7200 }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/openapi/quota/get") {
        const body = JSON.parse(String(init.body ?? "{}"));
        if (body.cgi_path === "/cgi-bin/message/mass/sendall") {
          return new Response(
            JSON.stringify({ errcode: 48001, errmsg: "api unauthorized" }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            errcode: 0,
            quota: { daily_limit: 5000, used: 2, remain: 4998 },
            rate_limit: { call_count: 1050000, refresh_second: 60 },
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected path: ${url.pathname}`);
    };

    const client = createWechatOpenApiClient({
      baseUrl: "wechat://wx_quota_test",
      appId: "wx_quota_test",
      appSecret: "sec_q",
      fetchImpl,
    });

    const single = await client.getApiQuota("/cgi-bin/draft/update");
    expect(single).toEqual({
      ok: true,
      cgiPath: "/cgi-bin/draft/update",
      dailyLimit: 5000,
      used: 2,
      remain: 4998,
      rateLimit: { callCount: 1050000, refreshSecond: 60 },
    });

    await expect(client.getApiQuota("cgi-bin/draft/update")).rejects.toMatchObject({
      code: "USAGE_ERROR",
      status: 400,
    });
    await expect(
      client.getApiQuota("https://api.weixin.qq.com/cgi-bin/draft/update"),
    ).rejects.toMatchObject({
      code: "USAGE_ERROR",
      status: 400,
    });

    const quotas = await client.getWechatQuotas(WECHAT_QUOTA_ENDPOINTS);
    expect(quotas.ok).toBe(true);
    expect(quotas.items).toHaveLength(WECHAT_QUOTA_ENDPOINTS.length);
    const updateItem = quotas.items.find((i) => i.key === "draftUpdate");
    expect(updateItem).toMatchObject({
      ok: true,
      remain: 4998,
      dailyLimit: 5000,
    });
    const massItem = quotas.items.find((i) => i.key === "massSend");
    expect(massItem?.ok).toBe(false);
    expect(massItem?.error).toContain("48001");

    expect(
      sanitizeWechatPublicMeta({ authMode: "openapi", appId: "wx_1" })?.autoSyncDraft,
    ).toBe(true);
    expect(
      sanitizeWechatPublicMeta({
        authMode: "openapi",
        appId: "wx_1",
        autoSyncDraft: false,
      })?.autoSyncDraft,
    ).toBe(false);
  });

  it("filters out newspic items from draft/batchget and freepublish/batchget while preserving news and omitted article_type", async () => {
    const fetchImpl: typeof globalThis.fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname === "/cgi-bin/stable_token") {
        return new Response(
          JSON.stringify({ access_token: "tok_np", expires_in: 7200 }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/draft/batchget") {
        return new Response(
          JSON.stringify({
            item: [
              {
                media_id: "draft_newspic",
                update_time: 1700000001,
                content: {
                  news_item: [
                    { article_type: "newspic", title: "贴图草稿", content: "短文案" },
                  ],
                },
              },
              {
                media_id: "draft_news",
                update_time: 1700000002,
                content: {
                  news_item: [
                    { article_type: "news", title: "普通图文", content: "<p>正文</p>" },
                  ],
                },
              },
              {
                media_id: "draft_omitted",
                update_time: 1700000003,
                content: {
                  news_item: [{ title: "未标类型草稿", content: "<p>兼容</p>" }],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/freepublish/batchget") {
        return new Response(
          JSON.stringify({
            item: [
              {
                article_id: "pub_newspic",
                update_time: 1700000004,
                content: {
                  news_item: [
                    { article_type: "newspic", title: "已发贴图", url: "https://mp.weixin.qq.com/s/np" },
                  ],
                },
              },
              {
                article_id: "pub_news",
                update_time: 1700000005,
                content: {
                  news_item: [
                    { article_type: "news", title: "已发图文", url: "https://mp.weixin.qq.com/s/n1" },
                  ],
                },
              },
              {
                article_id: "pub_omitted",
                update_time: 1700000006,
                content: {
                  news_item: [
                    { title: "已发无类型", url: "https://mp.weixin.qq.com/s/n2" },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    const client = createWechatOpenApiClient({
      baseUrl: "wechat://wx_newspic_filter",
      appId: "wx_newspic_filter",
      appSecret: "sec_np",
      fetchImpl,
    });
    const posts = await client.listPosts();
    expect(posts.map((p) => p.id)).toEqual([
      "draft_news",
      "draft_omitted",
      "pub:pub_news",
      "pub:pub_omitted",
    ]);
  });
});

describe("wechat-web client & post-links wechat persistence", () => {
  it("handles mp.weixin.qq.com home context, uploads, CRUD, published fetch, and session expiry", async () => {
    let simulateExpired = false;

    const fetchImpl: typeof globalThis.fetch = async (input, init = {}) => {
      const url = new URL(String(input));

      if (url.hostname === "mp.weixin.qq.com" && url.pathname === "/cgi-bin/home") {
        if (simulateExpired) {
          return new Response(JSON.stringify({ base_resp: { ret: 200003 } }), {
            status: 200,
          });
        }
        return new Response(
          `<html><script>window.wx = { commonData: { data: { user_name: "gh_personal", nick_name: "个人号测试", ticket: "tkt_xyz", uin: "1001" } } };</script></html>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }

      if (url.pathname === "/cgi-bin/filetransfer") {
        return new Response(
          JSON.stringify({
            base_resp: { ret: 0 },
            cdn_url: "https://mmbiz.qpic.cn/mmbiz_png/web_img/0",
            content: "media_web_1",
          }),
          { status: 200 },
        );
      }

      if (url.pathname === "/cgi-bin/appmsg" && url.searchParams.get("action") === "list_card") {
        return new Response(
          JSON.stringify({
            base_resp: { ret: 0 },
            app_msg_list: [
              {
                app_id: "9001",
                update_time: 1734000500,
                multi_item: [{ title: "Web草稿", digest: "Web摘要" }],
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (url.pathname === "/cgi-bin/appmsg" && url.searchParams.get("action") === "edit") {
        return new Response(
          JSON.stringify({
            base_resp: { ret: 0 },
            app_msg_info: {
              item: [
                {
                  title: "Web草稿",
                  author: "小编",
                  digest: "Web摘要",
                  content: "<h2>小节</h2><p>Web内容</p>",
                },
              ],
            },
          }),
          { status: 200 },
        );
      }

      if (url.pathname === "/cgi-bin/appmsgpublish") {
        return new Response(
          JSON.stringify({
            base_resp: { ret: 0 },
            publish_page: JSON.stringify({
              publish_list: [
                {
                  publish_info: JSON.stringify({
                    msgid: 555,
                    sent_info: { time: 1734000900 },
                    appmsgex: [
                      {
                        aid: "555",
                        title: "Web已发布",
                        digest: "已发摘要",
                        link: "https://mp.weixin.qq.com/s/pub555",
                      },
                    ],
                  }),
                },
              ],
            }),
          }),
          { status: 200 },
        );
      }

      if (url.pathname === "/s/pub555") {
        return new Response(
          `<div id="js_content"><p>已发布正文 <strong>高亮</strong></p></div><script>/*end*/</script>`,
          { status: 200 },
        );
      }

      if (url.pathname === "/cgi-bin/operate_appmsg") {
        const sub = url.searchParams.get("sub");
        if (sub === "create" || sub === "update") {
          expect(init.method).toBe("POST");
          return new Response(
            JSON.stringify({ base_resp: { ret: 0 }, appMsgId: "9002" }),
            { status: 200 },
          );
        }
        if (sub === "del") {
          return new Response(JSON.stringify({ base_resp: { ret: 0 } }), {
            status: 200,
          });
        }
      }

      throw new Error(`Unexpected web request: ${url}`);
    };

    const parsedHome = parseMpCommonDataFromHtml(
      `user_name: "gh_1", nick_name: "Test", ticket: "t1", uin: "2"`,
    );
    expect(parsedHome).toMatchObject({
      userName: "gh_1",
      nickName: "Test",
      ticket: "t1",
      uin: "2",
    });

    const client = createWechatWebClient({
      baseUrl: "wechat://gh_personal",
      webToken: "112233",
      webCookie: "slave_sid=mock",
      fetchImpl,
    });

    const verified = await client.verifyConnection();
    expect(verified.ok).toBe(true);
    expect(verified.accountName).toBe("个人号测试");

    const png = generateFallbackCoverPng("#07c160", { width: 8, height: 8 });
    const uploaded = await client.uploadThumbImage("cover.png", {
      buffer: png,
      filename: "cover.png",
    });
    expect(uploaded.mediaId).toBe("media_web_1");

    const listed = await client.listPosts();
    expect(listed.map((p) => p.id)).toEqual(["9001", "pub:555"]);

    const draftPost = await client.getPost("9001");
    expect(draftPost.body).toContain("## 小节");

    const pubPost = await client.getPost("pub:555");
    expect(pubPost.body).toContain("已发布正文 **高亮**");

    const created = await client.createPost({
      title: "新建草稿",
      wechatArticle: {
        title: "新建草稿",
        author: "小编",
        digest: "摘要",
        content: "<p>正文</p>",
        thumbMediaId: "media_web_1",
        thumbUrl: "https://mmbiz.qpic.cn/mmbiz_png/web_img/0",
        contentSourceUrl: "https://blog.example.com/posts/demo",
      },
    });
    expect(created.id).toBe("9002");

    await client.archivePost("9002");

    simulateExpired = true;
    await expect(client.verifyConnection()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  it("round-trips post-links wechatMeta and WeChat binding hash/cover fields", async () => {
    const dir = await makeTempDir();
    const linksPath = path.join(dir, "post-links.json");
    const store = createEmptyPostLinksStore();
    const rec = findOrCreateRecord(store, {
      docId: "doc_wx",
      localFilePath: path.join(dir, "article.md"),
    });
    setRecordWechatMeta(store, {
      docId: rec.docId,
      wechatMeta: {
        author: "作者君",
        digest: "自定义摘要",
        coverImage: "./.assets/cover.png",
        theme: "academic",
        contentSourceUrl: "auto",
        needOpenComment: true,
        onlyFansCanComment: false,
        footnoteLinks: false,
      },
    });
    upsertRecordBinding(store, {
      docId: rec.docId,
      siteUrl: "wechat://wx123456",
      binding: {
        postId: "draft_abc",
        status: "draft",
        syncedLocalHash: "hash123",
        thumbMediaId: "thumb_abc",
        thumbUrl: "https://mmbiz.qpic.cn/thumb",
        coverHash: "covhash",
        remoteKind: "draft",
      },
    });

    await writePostLinks(linksPath, store);
    const reloaded = await readPostLinks(linksPath);
    const loadedRec = findRecordByDocId(reloaded, "doc_wx");
    expect(loadedRec?.wechatMeta).toEqual({
      author: "作者君",
      digest: "自定义摘要",
      coverImage: "./.assets/cover.png",
      theme: "academic",
      contentSourceUrl: "auto",
      needOpenComment: true,
      onlyFansCanComment: false,
      footnoteLinks: false,
    });
    expect(loadedRec?.bindings["wechat://wx123456"]).toMatchObject({
      postId: "draft_abc",
      syncedLocalHash: "hash123",
      thumbMediaId: "thumb_abc",
      coverHash: "covhash",
      remoteKind: "draft",
    });

    // Published binding preserves sourceDraftId; reverting to draft clears it
    upsertRecordBinding(store, {
      docId: rec.docId,
      siteUrl: "wechat://wx123456",
      binding: {
        postId: "pub-pending:job_42",
        status: "published",
        remoteKind: "published",
        sourceDraftId: "draft_abc",
      },
    });
    await writePostLinks(linksPath, store);
    const reloadedPub = await readPostLinks(linksPath);
    expect(reloadedPub.records["doc_wx"]?.bindings["wechat://wx123456"]).toMatchObject({
      postId: "pub-pending:job_42",
      remoteKind: "published",
      sourceDraftId: "draft_abc",
    });

    upsertRecordBinding(reloadedPub, {
      docId: "doc_wx",
      siteUrl: "wechat://wx123456",
      binding: {
        postId: "draft_new",
        status: "draft",
        remoteKind: "draft",
      },
    });
    expect(
      reloadedPub.records["doc_wx"]?.bindings["wechat://wx123456"]?.sourceDraftId,
    ).toBeUndefined();
  });

  it("cools down freepublish/batchget after 45009 daily quota limit", async () => {
    let batchgetCalls = 0;
    const fetchImpl: typeof globalThis.fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname === "/cgi-bin/stable_token") {
        return new Response(
          JSON.stringify({ access_token: "tok_cd", expires_in: 7200 }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/draft/batchget") {
        return new Response(JSON.stringify({ item: [] }), { status: 200 });
      }
      if (url.pathname === "/cgi-bin/freepublish/batchget") {
        batchgetCalls += 1;
        return new Response(
          JSON.stringify({ errcode: 45009, errmsg: "reach max api daily quota limit" }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ errcode: 0 }), { status: 200 });
    };

    const client = createWechatOpenApiClient({
      baseUrl: "wechat://wx_cooldown",
      appId: "wx_cooldown",
      appSecret: "sec_cooldown",
      fetchImpl,
    });
    await client.listPosts();
    await client.listPosts();
    expect(batchgetCalls).toBe(1);
  });

  it("shares access_token cache and freepublish/batchget cooldown across client instances with the same fetchImpl, isolated by secret and fetchImpl", async () => {
    let tokenCalls = 0;
    let batchgetCalls = 0;
    const sharedFetch: typeof globalThis.fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname === "/cgi-bin/stable_token") {
        tokenCalls += 1;
        return new Response(
          JSON.stringify({ access_token: `tok_s_${tokenCalls}`, expires_in: 7200 }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/draft/batchget") {
        return new Response(JSON.stringify({ item: [] }), { status: 200 });
      }
      if (url.pathname === "/cgi-bin/freepublish/batchget") {
        batchgetCalls += 1;
        return new Response(
          JSON.stringify({ errcode: 45009, errmsg: "reach max api daily quota limit" }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ errcode: 0 }), { status: 200 });
    };

    const clientA = createWechatOpenApiClient({
      baseUrl: "wechat://wx_shared",
      appId: "wx_shared",
      appSecret: "sec_v1",
      fetchImpl: sharedFetch,
    });
    const clientB = createWechatOpenApiClient({
      baseUrl: "wechat://wx_shared",
      appId: "wx_shared",
      appSecret: "sec_v1",
      fetchImpl: sharedFetch,
    });
    await clientA.listPosts();
    await clientB.listPosts();
    expect(tokenCalls).toBe(1);
    expect(batchgetCalls).toBe(1);

    // Changing appSecret refreshes token while keeping freepublish cooldown
    const clientRotatedSecret = createWechatOpenApiClient({
      baseUrl: "wechat://wx_shared",
      appId: "wx_shared",
      appSecret: "sec_v2",
      fetchImpl: sharedFetch,
    });
    await clientRotatedSecret.listPosts();
    expect(tokenCalls).toBe(2);
    expect(batchgetCalls).toBe(1);

    // A separate fetchImpl stays completely isolated
    let isolatedTokenCalls = 0;
    let isolatedBatchgetCalls = 0;
    const otherFetch: typeof globalThis.fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname === "/cgi-bin/stable_token") {
        isolatedTokenCalls += 1;
        return new Response(
          JSON.stringify({ access_token: "tok_other", expires_in: 7200 }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/draft/batchget") {
        return new Response(JSON.stringify({ item: [] }), { status: 200 });
      }
      if (url.pathname === "/cgi-bin/freepublish/batchget") {
        isolatedBatchgetCalls += 1;
        return new Response(JSON.stringify({ item: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ errcode: 0 }), { status: 200 });
    };
    const clientOther = createWechatOpenApiClient({
      baseUrl: "wechat://wx_shared",
      appId: "wx_shared",
      appSecret: "sec_v1",
      fetchImpl: otherFetch,
    });
    await clientOther.listPosts();
    expect(isolatedTokenCalls).toBe(1);
    expect(isolatedBatchgetCalls).toBe(1);
  });

  it("filters out newspic / item_show_type=8 items in wechat-web listPosts", async () => {
    const fetchImpl: typeof globalThis.fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname === "/cgi-bin/appmsg") {
        return new Response(
          JSON.stringify({
            base_resp: { ret: 0 },
            app_msg_cnt: 4,
            app_msg_list: [
              {
                app_id: "draft_show8",
                item_show_type: 8,
                title: "贴图草稿8",
                update_time: 1700000001,
              },
              {
                app_id: "draft_np",
                article_type: "newspic",
                title: "贴图草稿np",
                update_time: 1700000002,
              },
              {
                app_id: "draft_show0",
                item_show_type: 0,
                title: "正常图文0",
                update_time: 1700000003,
              },
              {
                app_id: "draft_plain",
                title: "正常图文无类型",
                update_time: 1700000004,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/appmsgpublish") {
        return new Response(
          JSON.stringify({
            base_resp: { ret: 0 },
            publish_page: {
              publish_list: [
                {
                  publish_info: {
                    appmsgex: [
                      {
                        aid: "pub_8",
                        item_show_type: 8,
                        title: "已发贴图",
                        link: "https://mp.weixin.qq.com/s/p8",
                        update_time: 1700000005,
                      },
                    ],
                  },
                },
                {
                  publish_info: {
                    appmsgex: [
                      {
                        aid: "pub_0",
                        item_show_type: 0,
                        title: "已发图文",
                        link: "https://mp.weixin.qq.com/s/p0",
                        update_time: 1700000006,
                      },
                    ],
                  },
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected web request: ${url}`);
    };

    const client = createWechatWebClient({
      baseUrl: "wechat://gh_newspic_filter",
      webToken: "112233",
      webCookie: "slave_sid=mock",
      fetchImpl,
    });
    const posts = await client.listPosts();
    expect(posts.map((p) => p.id)).toEqual([
      "draft_show0",
      "draft_plain",
      "pub:pub_0",
    ]);
  });

  it("supports OpenAPI multi-article drafts, safe replace, crop specs, preview, tags, mass status/delete, materials, stats, and size validation", async () => {
    expect(normalizeWechatCropSpec("0.1_0_0.9_1")).toBe("0.1_0_0.9_1");
    expect(normalizeWechatCropSpec("0.9_0_0.1_1")).toBe("");
    expect(computeCenteredCropSpec(1000, 1000, 2.35)).toMatch(/^0_0\.\d+_1_0\.\d+$/);
    expect(validateWechatArticleContent("<p>ok</p>").ok).toBe(true);
    expect(validateWechatArticleContent("a".repeat(20001)).ok).toBe(false);

    const calls: Array<{ pathname: string; body?: any }> = [];
    let failAdd = false;
    const pngBytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );

    const fetchImpl: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ pathname: url.pathname, body });

      if (url.pathname === "/cgi-bin/stable_token") {
        return new Response(
          JSON.stringify({ access_token: "tok_multi", expires_in: 7200 }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/material/add_material") {
        return new Response(
          JSON.stringify({ media_id: "thumb_1", url: "https://mmbiz.qpic.cn/c1.png" }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/draft/batchget") {
        return new Response(
          JSON.stringify({
            item: [
              {
                media_id: "m_multi_1",
                update_time: 1700000100,
                content: {
                  news_item: [
                    {
                      article_type: "news",
                      title: "头条一",
                      content: "<p>A</p>",
                      cover_info: {
                        crop_percent_list: [
                          { ratio: "2.35_1", x1: 0, y1: 0.1, x2: 1, y2: 0.8 },
                          { ratio: "1_1", x1: 0.2, y1: 0, x2: 0.8, y2: 1 },
                        ],
                      },
                    },
                    { article_type: "newspic", title: "贴图跳过" },
                    { article_type: "news", title: "次条三", content: "<p>C</p>" },
                    { article_type: "news", title: "已删跳过", is_deleted: true },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/freepublish/batchget") {
        return new Response(JSON.stringify({ item: [] }), { status: 200 });
      }
      if (url.pathname === "/cgi-bin/draft/get") {
        return new Response(
          JSON.stringify({
            news_item: [
              { title: "头条一", content: "<p>A</p>", thumb_media_id: "t1" },
              { title: "次条二", content: "<p>B</p>", thumb_media_id: "t2" },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/draft/add") {
        if (failAdd) {
          return new Response(
            JSON.stringify({ errcode: 45002, errmsg: "content size out of limit" }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({ media_id: calls.filter((c) => c.pathname === "/cgi-bin/draft/add").length > 1 ? "m_new_2" : "m_new_1" }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/draft/update") {
        return new Response(JSON.stringify({ errcode: 0, errmsg: "ok" }), { status: 200 });
      }
      if (url.pathname === "/cgi-bin/draft/delete") {
        return new Response(JSON.stringify({ errcode: 0, errmsg: "ok" }), { status: 200 });
      }
      if (url.pathname === "/cgi-bin/message/mass/preview") {
        return new Response(JSON.stringify({ errcode: 0, msg_id: 777 }), { status: 200 });
      }
      if (url.pathname === "/cgi-bin/tags/get") {
        return new Response(
          JSON.stringify({ tags: [{ id: 102, name: "VIP", count: 42 }] }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/message/mass/sendall") {
        return new Response(
          JSON.stringify({ errcode: 0, msg_id: 888, msg_data_id: 999 }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/message/mass/get") {
        return new Response(
          JSON.stringify({ msg_id: 888, msg_status: "SEND_SUCCESS" }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/message/mass/delete") {
        return new Response(JSON.stringify({ errcode: 0, errmsg: "ok" }), { status: 200 });
      }
      if (url.pathname === "/cgi-bin/freepublish/delete") {
        return new Response(JSON.stringify({ errcode: 0, errmsg: "ok" }), { status: 200 });
      }
      if (url.pathname === "/cgi-bin/freepublish/get") {
        return new Response(
          JSON.stringify({
            publish_id: "pub_multi_1",
            publish_status: 2,
            fail_idx: [2],
          }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/material/batchget_material") {
        return new Response(
          JSON.stringify({
            total_count: 1,
            item_count: 1,
            item: [
              {
                media_id: "img_mat_1",
                name: "banner.png",
                url: "https://mmbiz.qpic.cn/banner.png",
                update_time: 1700000200,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.pathname === "/datacube/getarticletotal") {
        return new Response(
          JSON.stringify({ list: [{ title: "头条一", details: [{ int_page_read_user: 100 }] }] }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected OpenAPI call: ${url.pathname}`);
    };

    const client = createWechatOpenApiClient({
      baseUrl: "wechat://wx_multi_test",
      appId: "wx_multi_test",
      appSecret: "sec_multi",
      fetchImpl,
    });

    const listed = await client.listPosts();
    expect(listed.map((p) => p.id)).toEqual(["draft:m_multi_1#0", "draft:m_multi_1#2"]);
    expect(listed[0].wechatMeta.coverCrop235_1).toBe("0_0.1_1_0.8");
    expect(listed[0].wechatMeta.coverCrop1_1).toBe("0.2_0_0.8_1");

    const single = await client.getPost("draft:m_multi_1#1");
    expect(single.title).toBe("次条二");

    await expect(client.archivePost("draft:m_multi_1#1")).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });

    const created = await client.createDraftBundle([
      {
        title: "A",
        summary: "should be empty in multi",
        body: "body A",
        wechatMeta: { coverImage: `data:image/png;base64,${pngBytes.toString("base64")}`, coverCrop235_1: "0_0.1_1_0.9" },
      },
      {
        title: "B",
        summary: "should be empty in multi",
        body: "body B",
        wechatMeta: { coverImage: `data:image/png;base64,${pngBytes.toString("base64")}`, coverCrop1_1: "0.1_0_0.9_1" },
      },
    ]);
    expect(created.mediaId).toBe("m_new_1");
    expect(created.articles.map((a) => a.id)).toEqual(["draft:m_new_1#0", "draft:m_new_1#1"]);
    const addCall = calls.find((c) => c.pathname === "/cgi-bin/draft/add");
    expect(addCall?.body.articles[0].digest).toBe("");
    expect(addCall?.body.articles[0].pic_crop_235_1).toBe("0_0.1_1_0.9");
    expect(addCall?.body.articles[1].pic_crop_1_1).toBe("0.1_0_0.9_1");

    await client.updateDraftArticle("m_new_1", 1, {
      title: "B updated",
      body: "body B2",
      wechatMeta: { coverImage: `data:image/png;base64,${pngBytes.toString("base64")}` },
    });
    const updCall = calls.find((c) => c.pathname === "/cgi-bin/draft/update");
    expect(updCall?.body.index).toBe(1);

    // Replace fails on draft/add -> must NOT delete old draft
    failAdd = true;
    await expect(
      client.replaceDraftBundle("m_new_1", [{ title: "X", body: "x" }]),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(calls.some((c) => c.pathname === "/cgi-bin/draft/delete")).toBe(false);

    // Replace succeeds -> creates new THEN deletes old
    failAdd = false;
    const replaced = await client.replaceDraftBundle("m_new_1", [
      { title: "R1", body: "r1" },
      { title: "R2", body: "r2" },
    ]);
    expect(replaced.mediaId).toBe("m_new_2");
    expect(replaced.oldDraftDeleted).toBe(true);
    const deleteIdx = calls.findIndex((c) => c.pathname === "/cgi-bin/draft/delete");
    const lastAddIdx = calls.map((c) => c.pathname).lastIndexOf("/cgi-bin/draft/add");
    expect(deleteIdx).toBeGreaterThan(lastAddIdx);

    // Preview, tags, targeted mass send, status, 0->1 delete indexing, materials, stats
    expect((await client.previewDraft("m_new_2", { wxname: "my_wx" })).target).toBe("my_wx");
    expect((await client.listUserTags()).tags[0]).toEqual({ id: 102, name: "VIP", count: 42 });
    const massRes = await client.massSendDraft("m_new_2", {
      isToAll: false,
      tagId: 102,
      clientMsgId: "custom_id_123456",
    });
    expect(massRes.clientMsgId).toBe("custom_id_123456");
    expect(calls.find((c) => c.pathname === "/cgi-bin/message/mass/sendall")?.body.filter).toEqual({
      is_to_all: false,
      tag_id: 102,
    });
    expect((await client.getMassSendStatus("888")).msgStatus).toBe("SEND_SUCCESS");

    await client.deleteMassSend("888", { articleIndex: 1 });
    await client.deleteMassSend("888", { articleIndex: null });
    const massDelCalls = calls.filter((c) => c.pathname === "/cgi-bin/message/mass/delete");
    expect(massDelCalls[0].body.article_idx).toBe(2);
    expect(massDelCalls[1].body.article_idx).toBe(0);

    await client.deletePublishedArticle("pub:art_1#2", { articleIndex: null });
    await client.deletePublishedArticle("pub:art_1", { articleIndex: null });
    const pubDelCalls = calls.filter((c) => c.pathname === "/cgi-bin/freepublish/delete");
    expect(pubDelCalls[0].body.index).toBe(3);
    expect(pubDelCalls[1].body.index).toBe(0);

    const failPubStatus = await client.getPublishStatus("pub_multi_1");
    expect(failPubStatus.failIdx).toEqual([2]);
    expect(failPubStatus.failIndices).toEqual([1]);
    expect(failPubStatus.failureReason).toContain("第 2 篇");

    const mats = await client.listImageMaterials({ offset: 0, count: 10 });
    expect(mats.items[0].mediaId).toBe("img_mat_1");

    const stats = await client.getArticleStats({ beginDate: "2026-12-01", kind: "total" });
    expect(stats.list).toHaveLength(1);
  });

  it("reads all multi_item/appmsgex slots and protects multi-article Web drafts from single-post clobbering", async () => {
    const savedForms: URLSearchParams[] = [];
    const fetchImpl: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/cgi-bin/appmsg" && url.searchParams.get("action") === "list_card") {
        return new Response(
          JSON.stringify({
            base_resp: { ret: 0 },
            app_msg_info: {
              item: [
                {
                  app_id: "w_multi_1",
                  update_time: 1700000010,
                  multi_item: [
                    { title: "头", digest: "d0", content: "<p>0</p>" },
                    { title: "次", digest: "d1", content: "<p>1</p>" },
                  ],
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/appmsgpublish") {
        return new Response(
          JSON.stringify({
            base_resp: { ret: 0 },
            publish_page: {
              publish_list: [
                {
                  msgid: 55,
                  publish_info: {
                    appmsgex: [
                      { aid: "a1", title: "已发头", link: "https://mp.weixin.qq.com/s/1" },
                      { aid: "a2", title: "已发次", link: "https://mp.weixin.qq.com/s/2" },
                    ],
                  },
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/appmsg" && url.searchParams.get("action") === "edit") {
        return new Response(
          JSON.stringify({
            app_msg_info: {
              item: [
                {
                  multi_item: [
                    { title: "头", author: "作者0", content: "<p>keep0</p>", file_id: "f0" },
                    { title: "次", author: "作者1", content: "<p>old1</p>", file_id: "f1" },
                  ],
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/operate_appmsg") {
        savedForms.push(new URLSearchParams(String(init?.body ?? "")));
        return new Response(
          JSON.stringify({ base_resp: { ret: 0 }, appMsgId: "w_multi_1" }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected web request: ${url}`);
    };

    const client = createWechatWebClient({
      baseUrl: "wechat://gh_web_multi",
      webToken: "tok",
      webCookie: "sid=1",
      fetchImpl,
    });
    const list = await client.listPosts();
    expect(list.map((p) => p.id)).toEqual([
      "draft:w_multi_1#0",
      "draft:w_multi_1#1",
      "pub:a1",
      "pub:a2",
    ]);

    await client.updatePost("draft:w_multi_1#1", {
      title: "次-更新",
      body: "new body",
      wechatArticle: {
        title: "次-更新",
        author: "作者1",
        digest: "",
        content: "<p>new1</p>",
        contentSourceUrl: "",
        thumbMediaId: "f1",
        thumbUrl: "",
        needOpenComment: 0,
        onlyFansCanComment: 0,
      },
    });
    expect(savedForms[0].get("articlenum")).toBe("2");
    expect(savedForms[0].get("count")).toBe("2");
    expect(savedForms[0].get("title0")).toBe("头");
    expect(savedForms[0].get("content0")).toBe("<p>keep0</p>");
    expect(savedForms[0].get("title1")).toBe("次-更新");
  });

  it("resets coverHash and stale thumbUrl when switching coverImage to a different wechat-media:// material", async () => {
    const mockClient = {
      uploadImage: async () => ({ url: "https://mmbiz.qpic.cn/unused.png" }),
      uploadThumbImage: async () => ({
        mediaId: "should_not_upload",
        url: "https://mmbiz.qpic.cn/unused_thumb.png",
      }),
    };

    const switched = await prepareWechatArticleForUpload({
      markdown: "正文内容。",
      title: "素材切换测试",
      wechatMeta: { coverImage: "wechat-media://mat_new" },
      existingBinding: {
        thumbMediaId: "old_thumb",
        thumbUrl: "https://mmbiz.qpic.cn/old.jpg",
        coverHash: "old_sha",
      },
      client: mockClient,
    });
    expect(switched.article.thumbMediaId).toBe("mat_new");
    expect(switched.article.thumbUrl).toBe("");
    expect(switched.coverHash).toBe("media:mat_new");

    const kept = await prepareWechatArticleForUpload({
      markdown: "正文内容。",
      title: "素材保留测试",
      wechatMeta: { coverImage: "wechat-media://mat_new" },
      existingBinding: {
        thumbMediaId: "mat_new",
        thumbUrl: "https://mmbiz.qpic.cn/new.jpg",
        coverHash: "old_sha",
      },
      client: mockClient,
    });
    expect(kept.article.thumbMediaId).toBe("mat_new");
    expect(kept.article.thumbUrl).toBe("https://mmbiz.qpic.cn/new.jpg");
    expect(kept.coverHash).toBe("media:mat_new");
  });
});
