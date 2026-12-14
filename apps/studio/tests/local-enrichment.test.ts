import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  embedCitationFrontmatter,
  extractCitationFrontmatter,
} from "@mxr612/blog-cli/bibtex";
import {
  extractPostFromMarkdown,
  formatPostMarkdown,
} from "@mxr612/blog-cli/frontmatter";
import {
  contentHash as sdkContentHash,
  detectLocale as sdkDetectLocale,
} from "@mxr612/blog-sdk/server";
import {
  contentHash,
  createLocalEnrichmentManager,
  detectLocale,
  enrichPostLocally,
  parseJsonObjectFromModelReply,
} from "../electron/local-enrichment.mjs";
import {
  readPostLinks,
  upsertRecordBinding,
  writePostLinks,
} from "../electron/post-links.mjs";

const tempDirs: string[] = [];

async function makeTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bs-local-enrich-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

const SAMPLE_BIB = [
  "@article{hopper1952,",
  "  author = {Hopper, Grace},",
  "  title = {The Education of a Computer},",
  "  journal = {ACM},",
  "  year = {1952}",
  "}",
].join("\n");

describe("local-enrichment parity & parsing", () => {
  it("matches SDK detectLocale and contentHash across plain and citation-frontmatter bodies", () => {
    const cases = [
      {
        title: "中文测试标题",
        summary: "中文摘要",
        body: "这是一段包含足够多汉字的中文正文内容，用来测试语种检测与哈希一致性。",
      },
      {
        title: "English Technical Essay",
        summary: "",
        body: embedCitationFrontmatter(
          "## Section\n\nDiscussion citing [@hopper1952, p. 4] with details.",
          { bibliography: SAMPLE_BIB, citationStyle: "apa" },
        ),
      },
    ];

    for (const item of cases) {
      expect(detectLocale(item.title, item.summary, item.body)).toBe(
        sdkDetectLocale(item.title, item.summary, item.body),
      );
      expect(contentHash(item.title, item.summary, item.body)).toBe(
        sdkContentHash(item.title, item.summary, item.body),
      );
    }
  });

  it("parses JSON object from raw model output with <think> blocks and fences", () => {
    const parsed = parseJsonObjectFromModelReply(
      `<think>internal reasoning</think>\n\`\`\`json\n{"zh":"中文摘要","en":"English summary"}\n\`\`\``,
    );
    expect(parsed).toEqual({
      zh: "中文摘要",
      en: "English summary",
    });
  });

  it("preserves author summaries verbatim and generates AI summaries when blank", async () => {
    const calls: string[] = [];
    const completeFn = async (_model: any, context: any) => {
      const sys = String(context?.systemPrompt ?? "");
      if (sys.includes("bilingual excerpt")) {
        calls.push("summary");
        return {
          stopReason: "stop",
          content: [
            {
              type: "text",
              text: JSON.stringify({
                zh: "本地 AI 生成的中文摘要",
                en: "Local AI English summary",
              }),
            },
          ],
        };
      }
      calls.push("translate");
      const user = JSON.parse(String(context?.messages?.[0]?.content ?? "{}"));
      return {
        stopReason: "stop",
        content: [
          {
            type: "text",
            text: JSON.stringify({
              title: "Translated Title",
              summary: `TR:${user.summary}`,
              body: `Translated body with [@hopper1952]`,
            }),
          },
        ],
      };
    };

    const bodyWithCitations = embedCitationFrontmatter(
      "这是一段包含足够多汉字的正文内容，并且引用 [@hopper1952]。",
      { bibliography: SAMPLE_BIB, citationStyle: "apa" },
    );

    const blankResult = await enrichPostLocally(
      { model: { id: "m" }, apiKey: "k" },
      {
        title: "中文文章",
        summary: "",
        body: bodyWithCitations,
      },
      { completeFn: completeFn as any, regenerateSummary: true },
    );
    expect(calls).toEqual(["summary", "translate"]);
    expect(blankResult.summary).toBe("本地 AI 生成的中文摘要");
    expect(blankResult.summarySource).toBe("ai");
    expect(blankResult.translations.zh.summarySource).toBe("ai");
    expect(blankResult.translations.en.summary).toBe("Local AI English summary");
    expect(extractCitationFrontmatter(blankResult.translations.en.body).bibliography).toBe(
      SAMPLE_BIB,
    );

    calls.length = 0;
    const authorResult = await enrichPostLocally(
      { model: { id: "m" }, apiKey: "k" },
      {
        title: "中文文章",
        summary: "作者亲笔摘要",
        summarySource: "author",
        body: bodyWithCitations,
      },
      { completeFn: completeFn as any, regenerateSummary: false },
    );
    expect(calls).toEqual(["translate"]);
    expect(authorResult.summary).toBe("作者亲笔摘要");
    expect(authorResult.summarySource).toBe("author");
    expect(authorResult.translations.zh.summary).toBe("作者亲笔摘要");
    expect(authorResult.translations.zh.summarySource).toBe("author");
    expect(authorResult.translations.en.summary).toBe("TR:作者亲笔摘要");
  });
});

describe("createLocalEnrichmentManager", () => {
  it("runs local enrichment once, syncs identical translations across live sites, handles offline retry and unconfigured cleanup", async () => {
    const dir = await makeTempDir();
    const linksPath = path.join(dir, "post-links.json");
    const localFilePath = path.join(dir, "post.md");
    const docId = "doc-1";

    const packedBody = embedCitationFrontmatter(
      "这是一段足够长的中文文章内容，确保本地模型能够处理。![图](/uploads/abc.png)",
      { bibliography: SAMPLE_BIB, citationStyle: "apa" },
    );

    await writeFile(
      localFilePath,
      formatPostMarkdown({
        title: "多站文章",
        summary: "",
        body: packedBody,
        status: "published",
        tags: ["ai"],
        publishedAt: "2026-12-01T00:00:00.000Z",
      }),
      "utf8",
    );

    const store = await readPostLinks(linksPath);
    upsertRecordBinding(store, {
      docId,
      localFilePath,
      siteUrl: "https://site-a.example",
      binding: {
        postId: "a1",
        slug: "post-aabb",
        status: "published",
        publicPath: "/blog/post-aabb",
      },
      addToTargets: true,
    });
    upsertRecordBinding(store, {
      docId,
      localFilePath,
      siteUrl: "https://site-b.example",
      binding: {
        postId: "b1",
        slug: "post-aabb",
        status: "published",
        publicPath: "/blog/post-aabb",
      },
      addToTargets: true,
    });
    await writePostLinks(linksPath, store);

    let linkQueue: Promise<any> = Promise.resolve();
    const lockMutate = (fn: any, p = linksPath) => {
      const next = linkQueue.then(async () => {
        const s = await readPostLinks(p);
        let dirty = false;
        const res = await fn(s, () => {
          dirty = true;
        });
        if (dirty) await writePostLinks(p, s);
        return res;
      });
      linkQueue = next.catch(() => {});
      return next;
    };

    let siteBOnline = false;
    let enrichCalls = 0;
    const sentPayloads: Record<string, any> = {};
    const events: any[] = [];

    const manager = createLocalEnrichmentManager({
      linksPath,
      mutatePostLinks: lockMutate,
      readPostLinks,
      resolveRuntime: async () => ({
        configured: true,
        model: { id: "demo-model", maxTokens: 8000 },
        apiKey: "sk-local",
      }),
      completeFn: (async (_model: any, context: any) => {
        const sys = String(context?.systemPrompt ?? "");
        if (sys.includes("bilingual excerpt")) {
          enrichCalls += 1;
          return {
            stopReason: "stop",
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  zh: "单份生成的中文摘要",
                  en: "Single-copy English summary",
                }),
              },
            ],
          };
        }
        return {
          stopReason: "stop",
          content: [
            {
              type: "text",
              text: JSON.stringify({
                title: "Multi Site Post",
                summary: "Single-copy English summary",
                body: "English translated body ![img](/uploads/abc.png)",
              }),
            },
          ],
        };
      }) as any,
      getEditGeneration: () => 1,
      writeLocalSummaryIfUnchanged: async ({
        localFilePath: fp,
        summary,
      }: any) => {
        const cur = extractPostFromMarkdown(await readFile(fp, "utf8"));
        await writeFile(fp, formatPostMarkdown({ ...cur, summary }), "utf8");
        return true;
      },
      getSiteClientContext: async (siteUrl: string) => ({
        conn: { baseUrl: siteUrl, token: `tok-${siteUrl}` },
        client: {
          updatePostTranslations: async (postId: string, payload: any) => {
            if (siteUrl === "https://site-b.example" && !siteBOnline) {
              throw Object.assign(new Error("ECONNREFUSED"), {
                code: "NETWORK_ERROR",
              });
            }
            sentPayloads[siteUrl] = { postId, payload };
            return {
              id: postId,
              slug: "multi-site-post-1122",
              status: "published",
              updatedAt: "2026-12-01T01:00:00.000Z",
              publicPath: "/blog/multi-site-post-1122",
            };
          },
        },
      }),
      isAuthConnection: () => true,
      onStatus: (ev: any) => events.push(ev),
    });

    await manager.scheduleForDoc({
      docId,
      title: "多站文章",
      summary: "",
      body: packedBody,
      status: "published",
      regenerateSummary: true,
      editGeneration: 1,
    });

    expect(enrichCalls).toBe(1);
    expect(sentPayloads["https://site-a.example"]).toBeTruthy();
    expect(sentPayloads["https://site-b.example"]).toBeUndefined();

    const diskAfterFirst = extractPostFromMarkdown(
      await readFile(localFilePath, "utf8"),
    );
    expect(diskAfterFirst.summary).toBe("单份生成的中文摘要");

    // Site B comes online -> syncPendingEnrichments replays cached payload without calling AI again
    siteBOnline = true;
    await manager.syncPendingEnrichments();
    expect(enrichCalls).toBe(1);
    expect(sentPayloads["https://site-b.example"].payload).toEqual(
      sentPayloads["https://site-a.example"].payload,
    );
    expect(events.some((e) => e.type === "synced")).toBe(true);

    // Simulate unconfigured model runtime on a new pending enrichment -> clears pendingEnrichment & emits unconfigured
    const unconfiguredManager = createLocalEnrichmentManager({
      linksPath,
      mutatePostLinks: lockMutate,
      readPostLinks,
      resolveRuntime: async () => ({
        configured: false,
        model: null,
        apiKey: "",
      }),
      getSiteClientContext: async () => {
        throw new Error("should not call site");
      },
      isAuthConnection: () => true,
      onStatus: (ev: any) => events.push(ev),
    });

    await unconfiguredManager.scheduleForDoc({
      docId,
      title: "修改后的多站文章",
      summary: "",
      body: "修改后的正文内容",
      status: "published",
      regenerateSummary: true,
      editGeneration: 2,
    });

    const storeAfterUnconfigured = await readPostLinks(linksPath);
    expect(
      storeAfterUnconfigured.records[docId]?.pendingEnrichment,
    ).toBeUndefined();
    expect(events.some((e) => e.type === "unconfigured")).toBe(true);
  });

  it("backfills regenerated AI summary when local matches previousSummary and protects concurrent author edits", async () => {
    const dir = await makeTempDir();
    const linksPath = path.join(dir, "post-links.json");
    const localFilePath = path.join(dir, "scheduled-post.md");
    const docId = "doc-regen";
    const body =
      "这是一篇定时发布的文章正文内容，包含足够多的汉字以确保语种检测和本地模型摘要正常运行。";

    await writeFile(
      localFilePath,
      formatPostMarkdown({
        title: "定时发布文章",
        summary: "旧 AI 摘要",
        body,
        status: "published",
        tags: ["stats"],
        publishedAt: "2026-12-17T09:00:00.000Z",
      }),
      "utf8",
    );

    const store = await readPostLinks(linksPath);
    upsertRecordBinding(store, {
      docId,
      localFilePath,
      siteUrl: "https://site-a.example",
      binding: {
        postId: "p-sched-1",
        slug: "scheduled-post-1122",
        status: "published",
        publishedAt: "2026-12-17T09:00:00.000Z",
        publicPath: "/blog/scheduled-post-1122",
      },
      addToTargets: true,
    });
    await writePostLinks(linksPath, store);

    let linkQueue: Promise<any> = Promise.resolve();
    const lockMutate = (fn: any, p = linksPath) => {
      const next = linkQueue.then(async () => {
        const s = await readPostLinks(p);
        let dirty = false;
        const res = await fn(s, () => {
          dirty = true;
        });
        if (dirty) await writePostLinks(p, s);
        return res;
      });
      linkQueue = next.catch(() => {});
      return next;
    };

    const writeCalls: Array<{
      localFilePath: string;
      summary: string;
      previousSummary?: string;
    }> = [];
    const events: any[] = [];
    let generatedSummary = "新 AI 摘要";
    let authorEditDuringFlight = false;

    const writeLocalSummaryMatchingMain = async ({
      localFilePath: fp,
      summary,
      previousSummary = "",
    }: any) => {
      writeCalls.push({ localFilePath: fp, summary, previousSummary });
      const cur = extractPostFromMarkdown(await readFile(fp, "utf8"));
      const currentSummary = (cur.summary ?? "").trim();
      const expectedPrev = String(previousSummary ?? "").trim();
      if (currentSummary === summary.trim()) return true;
      if (currentSummary && currentSummary !== expectedPrev) return false;
      await writeFile(fp, formatPostMarkdown({ ...cur, summary }), "utf8");
      return true;
    };

    const manager = createLocalEnrichmentManager({
      linksPath,
      mutatePostLinks: lockMutate,
      readPostLinks,
      resolveRuntime: async () => ({
        configured: true,
        model: { id: "demo-model", maxTokens: 8000 },
        apiKey: "sk-local",
      }),
      completeFn: (async (_model: any, context: any) => {
        const sys = String(context?.systemPrompt ?? "");
        if (sys.includes("bilingual excerpt")) {
          if (authorEditDuringFlight) {
            const cur = extractPostFromMarkdown(
              await readFile(localFilePath, "utf8"),
            );
            await writeFile(
              localFilePath,
              formatPostMarkdown({ ...cur, summary: "作者新写的摘要" }),
              "utf8",
            );
          }
          return {
            stopReason: "stop",
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  zh: generatedSummary,
                  en: "Regenerated AI English summary",
                }),
              },
            ],
          };
        }
        return {
          stopReason: "stop",
          content: [
            {
              type: "text",
              text: JSON.stringify({
                title: "Scheduled Post",
                summary: "Regenerated AI English summary",
                body: "English translated scheduled body",
              }),
            },
          ],
        };
      }) as any,
      getEditGeneration: () => 1,
      writeLocalSummaryIfUnchanged: writeLocalSummaryMatchingMain,
      getSiteClientContext: async (siteUrl: string) => ({
        conn: { baseUrl: siteUrl, token: "tok" },
        client: {
          updatePostTranslations: async (postId: string) => ({
            id: postId,
            slug: "scheduled-post-1122",
            status: "published",
            updatedAt: "2026-12-17T09:00:00.000Z",
            publicPath: "/blog/scheduled-post-1122",
          }),
        },
      }),
      isAuthConnection: () => true,
      onStatus: (ev: any) => events.push(ev),
    });

    // 1. Regenerating AI summary on untouched local file replaces old AI summary
    await manager.scheduleForDoc({
      docId,
      title: "定时发布文章",
      summary: "旧 AI 摘要",
      summarySource: "ai",
      body,
      status: "published",
      regenerateSummary: true,
      editGeneration: 1,
    });

    expect(writeCalls[0]).toEqual({
      localFilePath,
      summary: "新 AI 摘要",
      previousSummary: "旧 AI 摘要",
    });
    const diskAfterRegen = extractPostFromMarkdown(
      await readFile(localFilePath, "utf8"),
    );
    expect(diskAfterRegen.summary).toBe("新 AI 摘要");

    const storeAfterRegen = await readPostLinks(linksPath);
    expect(storeAfterRegen.records[docId]?.enrichment?.baseSummary).toBe(
      "旧 AI 摘要",
    );
    const syncedEvent = events.find((e) => e.type === "synced");
    expect(syncedEvent).toBeTruthy();
    expect(syncedEvent.summary).toBe("新 AI 摘要");
    expect(syncedEvent.previousSummary).toBe("旧 AI 摘要");

    // 2. If author edits local summary before enrichment completes, author edit is preserved
    generatedSummary = "第二次 AI 摘要";
    authorEditDuringFlight = true;
    await manager.scheduleForDoc({
      docId,
      title: "定时发布文章",
      summary: "新 AI 摘要",
      summarySource: "ai",
      body: `${body}\n\n补充段落。`,
      status: "published",
      regenerateSummary: true,
      editGeneration: 1,
    });

    const diskAfterAuthorEdit = extractPostFromMarkdown(
      await readFile(localFilePath, "utf8"),
    );
    expect(diskAfterAuthorEdit.summary).toBe("作者新写的摘要");
  });
});
