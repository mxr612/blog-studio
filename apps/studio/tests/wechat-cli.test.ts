import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "@mxr612/blog-cli/cli";
import { generateFallbackCoverPng } from "@mxr612/blog-cli/wechat-shared";

const tempDirs: string[] = [];

async function makeTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "wechat-cli-test-"));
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

function createIoRecorder(homeDir: string, cwd: string, fetchImpl: typeof globalThis.fetch, stdinText = "") {
  let out = "";
  let err = "";
  const env = {
    HOME: homeDir,
    USERPROFILE: homeDir,
    XDG_CONFIG_HOME: path.join(homeDir, ".config"),
    POST_CLI_CONFIG: path.join(homeDir, ".config", "blog-studio", "config.json"),
  };
  return {
    get stdout() {
      return out;
    },
    get stderr() {
      return err;
    },
    io: {
      env,
      cwd,
      homeDir,
      fetchImpl,
      readStdin: async () => stdinText,
      stdout: (chunk: string) => {
        out += chunk;
      },
      stderr: (chunk: string) => {
        err += chunk;
      },
    },
  };
}

describe("blog-studio CLI WeChat integration", () => {
  it("renders offline WeChat HTML via `wechat render` without network", async () => {
    const dir = await makeTempDir();
    const mdPath = path.join(dir, "sample.md");
    await writeFile(
      mdPath,
      "# 题目\n\n访问 [网站](https://example.com) 获取详情。\n",
      "utf8",
    );

    const rec = createIoRecorder(
      dir,
      dir,
      async () => {
        throw new Error("Should not call network");
      },
    );
    const code = await runCli(
      ["wechat", "render", mdPath, "--theme", "lapis", "--json"],
      rec.io,
    );
    expect(code).toBe(0);
    const parsed = JSON.parse(rec.stdout);
    expect(parsed.theme).toBe("lapis");
    expect(parsed.html).toContain('data-blog-studio-theme="lapis"');
    expect(parsed.footnotes).toEqual([
      { index: 1, label: "网站", url: "https://example.com" },
    ]);
  });

  it("supports WeChat login, whoami/sites redaction, create/push/list/get/pull/upload/archive", async () => {
    const homeDir = await makeTempDir();
    const workDir = await makeTempDir();
    const pngPath = path.join(workDir, "banner.png");
    await writeFile(
      pngPath,
      generateFallbackCoverPng("#07c160", { width: 16, height: 16 }),
    );

    const mdPath = path.join(workDir, "post.md");
    await writeFile(
      mdPath,
      "---\ntitle: CLI公众号测试\n---\n\n![插图](./banner.png)\n\n这是来自 CLI 的文章正文。\n",
      "utf8",
    );

    let draftSeq = 1;
    let lastMassPayload: any = null;
    const drafts = new Map<
      string,
      {
        title: string;
        author: string;
        digest: string;
        content: string;
        thumb_media_id: string;
      }
    >();

    const fetchImpl: typeof globalThis.fetch = async (input, init = {}) => {
      const url = new URL(String(input));
      if (url.pathname === "/cgi-bin/stable_token") {
        return new Response(
          JSON.stringify({ access_token: "cli_tok", expires_in: 7200 }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/get_api_domain_ip") {
        return new Response(JSON.stringify({ ip_list: ["1.2.3.4"] }), {
          status: 200,
        });
      }
      if (url.pathname === "/cgi-bin/draft/count") {
        return new Response(JSON.stringify({ total_count: drafts.size }), {
          status: 200,
        });
      }
      if (url.pathname === "/cgi-bin/media/uploadimg") {
        return new Response(
          JSON.stringify({ url: "https://mmbiz.qpic.cn/mmbiz_png/cli_img/0" }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/material/add_material") {
        return new Response(
          JSON.stringify({
            media_id: "cli_thumb_1",
            url: "https://mmbiz.qpic.cn/mmbiz_png/cli_thumb/0",
          }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/draft/add") {
        const payload = JSON.parse(String(init.body ?? "{}"));
        const mediaId = `wx_draft_${draftSeq++}`;
        drafts.set(mediaId, payload.articles[0]);
        return new Response(JSON.stringify({ media_id: mediaId }), {
          status: 200,
        });
      }
      if (url.pathname === "/cgi-bin/draft/get") {
        const body = JSON.parse(String(init.body ?? "{}"));
        const item = drafts.get(body.media_id);
        if (!item) {
          return new Response(JSON.stringify({ errcode: 40007, errmsg: "missing" }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ news_item: [item] }), {
          status: 200,
        });
      }
      if (url.pathname === "/cgi-bin/draft/batchget") {
        return new Response(
          JSON.stringify({
            total_count: drafts.size,
            item: [...drafts.entries()].map(([id, article]) => ({
              media_id: id,
              update_time: 1734000000,
              content: { news_item: [article] },
            })),
          }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/freepublish/batchget") {
        return new Response(JSON.stringify({ total_count: 0, item: [] }), {
          status: 200,
        });
      }
      if (url.pathname === "/cgi-bin/draft/delete") {
        const body = JSON.parse(String(init.body ?? "{}"));
        drafts.delete(body.media_id);
        return new Response(JSON.stringify({ errcode: 0, errmsg: "ok" }), {
          status: 200,
        });
      }
      if (url.pathname === "/cgi-bin/freepublish/submit") {
        return new Response(
          JSON.stringify({
            errcode: 0,
            publish_id: "cli_pub_1",
            msg_data_id: "cli_msg_1",
          }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/freepublish/get") {
        return new Response(
          JSON.stringify({
            publish_id: "cli_pub_1",
            publish_status: 0,
            article_id: "cli_art_1",
            article_detail: {
              count: 1,
              item: [{ idx: 1, article_url: "https://mp.weixin.qq.com/s/cli1" }],
            },
          }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/message/mass/sendall") {
        lastMassPayload = JSON.parse(String(init.body ?? "{}"));
        return new Response(
          JSON.stringify({
            errcode: 0,
            msg_id: 998877,
            msg_data_id: 554433,
          }),
          { status: 200 },
        );
      }
      if (url.pathname === "/cgi-bin/openapi/quota/get") {
        const body = JSON.parse(String(init.body ?? "{}"));
        if (body.cgi_path === "/cgi-bin/message/mass/sendall") {
          return new Response(
            JSON.stringify({
              errcode: 0,
              quota: { daily_limit: 1000, used: 1, remain: 999 },
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            errcode: 0,
            quota: { daily_limit: 5000, used: 3, remain: 4997 },
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected CLI test fetch: ${url}`);
    };

    // 1. Login with --app-secret-stdin and assert zero secret leakage
    const loginRec = createIoRecorder(
      homeDir,
      workDir,
      fetchImpl,
      "super_secret_app_sec\n",
    );
    const loginCode = await runCli(
      [
        "login",
        "--provider",
        "wechat",
        "--app-id",
        "wx_cli_test",
        "--app-secret-stdin",
        "--alias",
        "wx-test",
        "--author",
        "编辑部",
        "--theme",
        "warm",
        "--json",
      ],
      loginRec.io,
    );
    expect(loginCode).toBe(0);
    expect(loginRec.stdout).not.toContain("super_secret_app_sec");
    const loginJson = JSON.parse(loginRec.stdout);
    expect(loginJson.provider).toBe("wechat");
    expect(loginJson.baseUrl).toBe("wechat://wx_cli_test");

    // 2. whoami & sites list never expose secrets
    const whoRec = createIoRecorder(homeDir, workDir, fetchImpl);
    expect(await runCli(["whoami", "--site", "wx-test", "--json"], whoRec.io)).toBe(0);
    expect(whoRec.stdout).not.toContain("super_secret_app_sec");
    const whoJson = JSON.parse(whoRec.stdout);
    expect(whoJson.provider).toBe("wechat");
    expect(whoJson.wechat.hasSecret).toBe(true);

    // 3. upload --thumb
    const uploadRec = createIoRecorder(homeDir, workDir, fetchImpl);
    expect(
      await runCli(
        ["upload", pngPath, "--site", "wx-test", "--thumb", "--json"],
        uploadRec.io,
      ),
    ).toBe(0);
    expect(JSON.parse(uploadRec.stdout).uploads[0].mediaId).toBe("cli_thumb_1");

    // 4. push markdown into WeChat Draft Box
    const pushRec = createIoRecorder(homeDir, workDir, fetchImpl);
    expect(
      await runCli(["push", mdPath, "--site", "wx-test", "--json"], pushRec.io),
    ).toBe(0);
    const pushed = JSON.parse(pushRec.stdout);
    expect(pushed.results[0].post.id).toBe("wx_draft_1");

    // 5. get & get --raw
    const getRec = createIoRecorder(homeDir, workDir, fetchImpl);
    expect(
      await runCli(["get", "wx_draft_1", "--site", "wx-test", "--raw"], getRec.io),
    ).toBe(0);
    expect(getRec.stdout).toContain("mmbiz.qpic.cn/mmbiz_png/cli_img/0");

    // 6. pull into workspace
    const pullRec = createIoRecorder(homeDir, workDir, fetchImpl);
    expect(
      await runCli(
        ["pull", "--all", "--site", "wx-test", "--dir", path.join(workDir, "pulled"), "--json"],
        pullRec.io,
      ),
    ).toBe(0);
    const pullJson = JSON.parse(pullRec.stdout);
    expect(pullJson.written).toHaveLength(1);
    const pulledMd = await readFile(pullJson.written[0].file, "utf8");
    expect(pulledMd).toContain("这是来自 CLI 的文章正文");

    // 7. archive deletes draft cleanly
    const archiveRec = createIoRecorder(homeDir, workDir, fetchImpl);
    expect(
      await runCli(
        ["archive", "wx_draft_1", "--site", "wx-test", "--json"],
        archiveRec.io,
      ),
    ).toBe(0);
    expect(drafts.size).toBe(0);

    // 8. publish <id> submits freepublish + polls status; wechat publish-status queries status
    const mdPubPath = path.join(workDir, "publish-post.md");
    await writeFile(
      mdPubPath,
      "---\ntitle: CLI直接发表测试\n---\n\n直接发表测试正文。\n",
      "utf8",
    );
    const pushForPubRec = createIoRecorder(homeDir, workDir, fetchImpl);
    expect(
      await runCli(["push", mdPubPath, "--site", "wx-test", "--json"], pushForPubRec.io),
    ).toBe(0);
    const createdForPub = JSON.parse(pushForPubRec.stdout).results[0].post.id;

    const pubRec = createIoRecorder(homeDir, workDir, fetchImpl);
    expect(
      await runCli(["publish", createdForPub, "--site", "wx-test", "--json"], pubRec.io),
    ).toBe(0);
    const pubJson = JSON.parse(pubRec.stdout);
    expect(pubJson.wechatPublish.publishId).toBe("cli_pub_1");
    expect(pubJson.wechatPublish.publishState).toBe("published");
    expect(pubJson.wechatPublish.articleUrl).toBe("https://mp.weixin.qq.com/s/cli1");
    expect(pubJson.post.status).toBe("published");
    expect(pubJson.post.publicPath).toBe("https://mp.weixin.qq.com/s/cli1");

    const statusRec = createIoRecorder(homeDir, workDir, fetchImpl);
    expect(
      await runCli(
        ["wechat", "publish-status", "cli_pub_1", "--site", "wx-test", "--json"],
        statusRec.io,
      ),
    ).toBe(0);
    const statusJson = JSON.parse(statusRec.stdout);
    expect(statusJson.publishState).toBe("published");
    expect(statusJson.articleUrl).toBe("https://mp.weixin.qq.com/s/cli1");

    // 9. push --wechat-mass requires --confirm, and succeeds with --confirm --send-ignore-reprint
    const mdMassPath = path.join(workDir, "mass-post.md");
    await writeFile(
      mdMassPath,
      "---\ntitle: CLI群发测试\n---\n\n群发测试正文。\n",
      "utf8",
    );
    const massNoConfirmRec = createIoRecorder(homeDir, workDir, fetchImpl);
    expect(
      await runCli(
        ["push", mdMassPath, "--site", "wx-test", "--wechat-mass", "--json"],
        massNoConfirmRec.io,
      ),
    ).toBe(2);
    expect(JSON.parse(massNoConfirmRec.stderr).error.code).toBe("USAGE_ERROR");

    const massConfirmRec = createIoRecorder(homeDir, workDir, fetchImpl);
    expect(
      await runCli(
        [
          "push",
          mdMassPath,
          "--site",
          "wx-test",
          "--wechat-mass",
          "--confirm",
          "--send-ignore-reprint",
          "--json",
        ],
        massConfirmRec.io,
      ),
    ).toBe(0);
    const massJson = JSON.parse(massConfirmRec.stdout);
    expect(massJson.results[0].wechatPublish).toMatchObject({
      ok: true,
      mode: "mass",
      msgId: "998877",
      msgDataId: "554433",
    });
    expect(massJson.results[0].post.id).toBe("mass:998877");
    expect(lastMassPayload).toMatchObject({
      filter: { is_to_all: true },
      mpnews: { media_id: "wx_draft_3" },
      msgtype: "mpnews",
      send_ignore_reprint: 1,
      clientmsgid: massJson.results[0].wechatPublish.clientMsgId,
    });

    // 10. wechat quota queries aggregated & single endpoint quotas
    const quotaAllRec = createIoRecorder(homeDir, workDir, fetchImpl);
    expect(
      await runCli(["wechat", "quota", "--site", "wx-test", "--json"], quotaAllRec.io),
    ).toBe(0);
    const quotaAllJson = JSON.parse(quotaAllRec.stdout);
    expect(quotaAllJson.ok).toBe(true);
    expect(quotaAllJson.items.find((i: any) => i.key === "draftUpdate")?.remain).toBe(
      4997,
    );
    expect(quotaAllJson.items.find((i: any) => i.key === "massSend")?.remain).toBe(
      999,
    );

    const quotaSingleRec = createIoRecorder(homeDir, workDir, fetchImpl);
    expect(
      await runCli(
        [
          "wechat",
          "quota",
          "--path",
          "/cgi-bin/draft/update",
          "--site",
          "wx-test",
          "--json",
        ],
        quotaSingleRec.io,
      ),
    ).toBe(0);
    expect(JSON.parse(quotaSingleRec.stdout)).toMatchObject({
      ok: true,
      cgiPath: "/cgi-bin/draft/update",
      dailyLimit: 5000,
      used: 3,
      remain: 4997,
    });

    // 11. Multi-article bundle CLI workflow + preview, tags, mass-status, mass-delete, publish-delete, materials, stats
    const prevBundlesEnv = process.env.POST_CLI_WECHAT_BUNDLES;
    process.env.POST_CLI_WECHAT_BUNDLES = path.join(homeDir, "wechat-bundles.json");
    try {
      const aPath = path.join(workDir, "bundle-a.md");
      const bPath = path.join(workDir, "bundle-b.md");
      await writeFile(aPath, "---\ntitle: 合集头条\n---\n\n头条正文。\n", "utf8");
      await writeFile(bPath, "---\ntitle: 合集次条\n---\n\n次条正文。\n", "utf8");

      let draftAddSeq = 0;
      let massStatusValue = "SEND_SUCCESS";
      const bundleFetch: typeof globalThis.fetch = async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === "/cgi-bin/stable_token") {
          return new Response(JSON.stringify({ access_token: "tk_b", expires_in: 7200 }));
        }
        if (url.pathname === "/cgi-bin/material/add_material") {
          return new Response(JSON.stringify({ media_id: "tm_b", url: "https://mmbiz.qpic.cn/b.png" }));
        }
        if (url.pathname === "/cgi-bin/draft/add") {
          draftAddSeq += 1;
          return new Response(JSON.stringify({ media_id: `bundle_m${draftAddSeq}` }));
        }
        if (url.pathname === "/cgi-bin/draft/get") {
          return new Response(
            JSON.stringify({
              news_item: [
                { title: "合集头条", content: "<p>A</p>" },
                { title: "合集次条", content: "<p>B</p>" },
              ],
            }),
          );
        }
        if (url.pathname === "/cgi-bin/draft/update") {
          return new Response(JSON.stringify({ errcode: 0 }));
        }
        if (url.pathname === "/cgi-bin/draft/delete") {
          return new Response(JSON.stringify({ errcode: 0 }));
        }
        if (url.pathname === "/cgi-bin/message/mass/preview") {
          return new Response(JSON.stringify({ errcode: 0, msg_id: 123 }));
        }
        if (url.pathname === "/cgi-bin/message/mass/sendall") {
          const payload = JSON.parse(String(init?.body ?? "{}"));
          expect(payload.filter).toEqual({ is_to_all: false, tag_id: 77 });
          return new Response(JSON.stringify({ errcode: 0, msg_id: 456, msg_data_id: 789 }));
        }
        if (url.pathname === "/cgi-bin/freepublish/submit") {
          return new Response(JSON.stringify({ errcode: 0, publish_id: "pb_1", msg_data_id: "md_1" }));
        }
        if (url.pathname === "/cgi-bin/freepublish/get") {
          return new Response(
            JSON.stringify({
              publish_id: "pb_1",
              publish_status: 0,
              article_id: "art_1",
              article_detail: {
                item: [
                  { idx: 1, article_url: "https://mp.weixin.qq.com/s/b1" },
                  { idx: 2, article_url: "https://mp.weixin.qq.com/s/b2" },
                ],
              },
            }),
          );
        }
        if (url.pathname === "/cgi-bin/tags/get") {
          return new Response(JSON.stringify({ tags: [{ id: 77, name: "内测", count: 9 }] }));
        }
        if (url.pathname === "/cgi-bin/message/mass/get") {
          return new Response(JSON.stringify({ msg_id: 456, msg_status: massStatusValue }));
        }
        if (url.pathname === "/cgi-bin/message/mass/delete") {
          expect(JSON.parse(String(init?.body ?? "{}")).article_idx).toBe(2);
          return new Response(JSON.stringify({ errcode: 0 }));
        }
        if (url.pathname === "/cgi-bin/freepublish/delete") {
          expect(JSON.parse(String(init?.body ?? "{}")).index).toBe(1);
          return new Response(JSON.stringify({ errcode: 0 }));
        }
        if (url.pathname === "/cgi-bin/material/batchget_material") {
          return new Response(
            JSON.stringify({
              total_count: 1,
              item_count: 1,
              item: [{ media_id: "mat_1", name: "c.png", url: "https://mmbiz.qpic.cn/c.png", update_time: 1700000000 }],
            }),
          );
        }
        if (url.pathname === "/datacube/getarticletotal") {
          return new Response(JSON.stringify({ list: [{ title: "合集头条" }] }));
        }
        throw new Error(`Unexpected bundle CLI call: ${url.pathname}`);
      };

      const createRec = createIoRecorder(homeDir, workDir, bundleFetch);
      expect(
        await runCli(
          [
            "wechat", "bundle", "create", aPath, bPath,
            "--site", "wx-test",
            "--preview-wx", "reviewer_wx",
            "--wechat-mass", "--confirm", "--tag-id", "77",
            "--json",
          ],
          createRec.io,
        ),
      ).toBe(0);
      const createdJson = JSON.parse(createRec.stdout);
      expect(createdJson.mediaId).toBe("bundle_m1");
      expect(createdJson.preview.target).toBe("reviewer_wx");
      expect(createdJson.wechatPublish.msgId).toBe("456");

      const getRec = createIoRecorder(homeDir, workDir, bundleFetch);
      expect(await runCli(["wechat", "bundle", "get", "bundle_m1", "--site", "wx-test", "--json"], getRec.io)).toBe(0);
      expect(JSON.parse(getRec.stdout).articleCount).toBe(2);

      const updRec = createIoRecorder(homeDir, workDir, bundleFetch);
      expect(await runCli(["wechat", "bundle", "update", "bundle_m1", "--index", "1", bPath, "--site", "wx-test", "--json"], updRec.io)).toBe(0);

      // Replacing a mass-sent bundle must NOT overwrite the historical mass-sent record
      const repMassRec = createIoRecorder(homeDir, workDir, bundleFetch);
      expect(await runCli(["wechat", "bundle", "replace", "bundle_m1", bPath, aPath, "--site", "wx-test", "--json"], repMassRec.io)).toBe(0);
      const repMassJson = JSON.parse(repMassRec.stdout);
      expect(repMassJson.bundle.bundleId).not.toBe(createdJson.bundle.bundleId);

      // Replacing a draft bundle DOES update it in place (no orphaned duplicate)
      const repDraftRec = createIoRecorder(homeDir, workDir, bundleFetch);
      expect(await runCli(["wechat", "bundle", "replace", "bundle_m2", aPath, bPath, "--site", "wx-test", "--json"], repDraftRec.io)).toBe(0);
      const repDraftJson = JSON.parse(repDraftRec.stdout);
      expect(repDraftJson.bundle.bundleId).toBe(repMassJson.bundle.bundleId);
      expect(repDraftJson.bundle.remoteMediaId).toBe("bundle_m3");

      // Free-publish bundle so publish-delete syncs local store
      const fpCreateRec = createIoRecorder(homeDir, workDir, bundleFetch);
      expect(await runCli(["wechat", "bundle", "create", aPath, bPath, "--site", "wx-test", "--wechat-publish", "--json"], fpCreateRec.io)).toBe(0);
      const fpBundleId = JSON.parse(fpCreateRec.stdout).bundle.bundleId;

      const listRec = createIoRecorder(homeDir, workDir, bundleFetch);
      expect(await runCli(["wechat", "bundle", "list", "--site", "wx-test", "--json"], listRec.io)).toBe(0);
      expect(JSON.parse(listRec.stdout).bundles).toHaveLength(3);

      const tagsRec = createIoRecorder(homeDir, workDir, bundleFetch);
      expect(await runCli(["wechat", "tags", "--site", "wx-test", "--json"], tagsRec.io)).toBe(0);
      expect(JSON.parse(tagsRec.stdout).tags[0].name).toBe("内测");

      massStatusValue = "SEND_FAIL";
      const stFailRec = createIoRecorder(homeDir, workDir, bundleFetch);
      expect(await runCli(["wechat", "mass-status", "456", "--site", "wx-test", "--json"], stFailRec.io)).toBe(0);
      expect(JSON.parse(stFailRec.stdout).msgStatus).toBe("SEND_FAIL");
      let persistedAfter = JSON.parse(await readFile(process.env.POST_CLI_WECHAT_BUNDLES, "utf8"));
      expect(persistedAfter.bundles[createdJson.bundle.bundleId].status).toBe("mass-failed");

      massStatusValue = "SEND_SUCCESS";
      const stRec = createIoRecorder(homeDir, workDir, bundleFetch);
      expect(await runCli(["wechat", "mass-status", "456", "--site", "wx-test", "--json"], stRec.io)).toBe(0);
      expect(JSON.parse(stRec.stdout).msgStatus).toBe("SEND_SUCCESS");
      persistedAfter = JSON.parse(await readFile(process.env.POST_CLI_WECHAT_BUNDLES, "utf8"));
      expect(persistedAfter.bundles[createdJson.bundle.bundleId].status).toBe("mass-sent");

      const delMassRec = createIoRecorder(homeDir, workDir, bundleFetch);
      expect(await runCli(["wechat", "mass-delete", "456", "--index", "1", "--confirm", "--site", "wx-test", "--json"], delMassRec.io)).toBe(0);
      persistedAfter = JSON.parse(await readFile(process.env.POST_CLI_WECHAT_BUNDLES, "utf8"));
      expect(persistedAfter.bundles[createdJson.bundle.bundleId].items[0].isDeleted).toBeUndefined();
      expect(persistedAfter.bundles[createdJson.bundle.bundleId].items[1].isDeleted).toBe(true);
      expect(persistedAfter.bundles[createdJson.bundle.bundleId].status).toBe("mass-sent");

      const delPubRec = createIoRecorder(homeDir, workDir, bundleFetch);
      expect(await runCli(["wechat", "publish-delete", "art_1", "--index", "0", "--confirm", "--site", "wx-test", "--json"], delPubRec.io)).toBe(0);
      persistedAfter = JSON.parse(await readFile(process.env.POST_CLI_WECHAT_BUNDLES, "utf8"));
      expect(persistedAfter.bundles[fpBundleId].items[0].isDeleted).toBe(true);
      expect(persistedAfter.bundles[fpBundleId].items[1].isDeleted).toBeUndefined();

      const matRec = createIoRecorder(homeDir, workDir, bundleFetch);
      expect(await runCli(["wechat", "materials", "--site", "wx-test", "--json"], matRec.io)).toBe(0);
      expect(JSON.parse(matRec.stdout).items[0].mediaId).toBe("mat_1");

      const statRec = createIoRecorder(homeDir, workDir, bundleFetch);
      expect(await runCli(["wechat", "stats", "--begin-date", "2026-12-01", "--site", "wx-test", "--json"], statRec.io)).toBe(0);
      expect(JSON.parse(statRec.stdout).list).toHaveLength(1);
    } finally {
      if (prevBundlesEnv === undefined) delete process.env.POST_CLI_WECHAT_BUNDLES;
      else process.env.POST_CLI_WECHAT_BUNDLES = prevBundlesEnv;
    }
  });
});
