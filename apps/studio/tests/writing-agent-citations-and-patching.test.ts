import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  createAssistantMessageEventStream,
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
} from "@mariozechner/pi-ai";
import { callStudioBridge, createStudioBridge } from "@mxr612/blog-cli/bridge";
import { runCli } from "@mxr612/blog-cli/cli";
import { afterEach, describe, expect, it } from "vitest";
import { createWritingAgentCoordinator } from "../electron/agent/coordinator.mjs";
import { openAgentDatabase } from "../electron/agent/db.mjs";
import { applyMarkdownEditProposal } from "../electron/agent/document-utils.mjs";
import {
  assertSafePublicUrl,
  fetchReferenceMetadata,
} from "../electron/agent/reference-fetch.mjs";
import { createWritingTools } from "../electron/agent/tools.mjs";
import { applyHeadlessBridgePatch } from "../electron/bridge-patch.mjs";
import { parseBibtexEntries } from "../src/utils/citations";

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

async function makeTempDir(prefix = "blog-studio-cite-patch-") {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("fetchReferenceMetadata & SSRF protections", () => {
  it("extracts BibTeX from DOI content negotiation and falls back to Crossref JSON", async () => {
    const bibResponse = `@inproceedings{vaswani2017,
  title={Attention Is All You Need},
  author={Vaswani, Ashish and Shazeer, Noam},
  booktitle={NeurIPS},
  year={2017},
  doi={10.5555/3295222.3295349}
}`;
    const resBib = await fetchReferenceMetadata("10.5555/3295222.3295349", {
      fetchImpl: async (url) => {
        expect(String(url)).toContain("https://doi.org/");
        return new Response(bibResponse, {
          status: 200,
          headers: { "content-type": "application/x-bibtex" },
        });
      },
    });
    expect(resBib.ok).toBe(true);
    expect(resBib.source).toBe("doi");
    expect(resBib.suggestedKey).toBe("vaswani2017");
    expect(resBib.suggestedBibtex).toContain("Attention Is All You Need");
    expect(resBib.authors).toEqual(["Vaswani, Ashish", "Shazeer, Noam"]);

    // Crossref fallback when doi.org BibTeX negotiation fails
    const resCrossref = await fetchReferenceMetadata("https://doi.org/10.1000/test-doi", {
      fetchImpl: async (url) => {
        if (String(url).startsWith("https://doi.org/")) {
          return new Response("Not Acceptable", { status: 406 });
        }
        return new Response(
          JSON.stringify({
            message: {
              title: ["Scaling Laws for Neural Language Models"],
              author: [
                { family: "Kaplan", given: "Jared" },
                { family: "McCandlish", given: "Sam" },
              ],
              "published-print": { "date-parts": [[2020, 1, 23]] },
              "container-title": ["arXiv Working Paper"],
              type: "journal-article",
              DOI: "10.1000/test-doi",
              URL: "https://doi.org/10.1000/test-doi",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    expect(resCrossref.ok).toBe(true);
    expect(resCrossref.source).toBe("doi");
    expect(resCrossref.year).toBe("2020");
    expect(resCrossref.suggestedKey).toMatch(/^kaplan2020/);
    expect(resCrossref.suggestedBibtex).toContain("@article{");
    expect(resCrossref.suggestedBibtex).toContain("Kaplan, Jared and McCandlish, Sam");
  });

  it("parses arXiv Atom feeds, HTML citation_* meta tags, JSON-LD, and OpenGraph webpages", async () => {
    const arxivAtom = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
  <entry>
    <title>Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks</title>
    <summary>Large pre-trained language models have been shown to store factual knowledge in their parameters.</summary>
    <published>2020-05-22T17:59:59Z</published>
    <author><name>Patrick Lewis</name></author>
    <author><name>Ethan Perez</name></author>
    <arxiv:doi>10.48550/arXiv.2005.11401</arxiv:doi>
  </entry>
</feed>`;
    const arxivRes = await fetchReferenceMetadata("https://arxiv.org/abs/2005.11401", {
      fetchImpl: async (url) => {
        expect(String(url)).toContain("export.arxiv.org/api/query?id_list=2005.11401");
        return new Response(arxivAtom, { status: 200 });
      },
    });
    expect(arxivRes.ok).toBe(true);
    expect(arxivRes.source).toBe("arxiv");
    expect(arxivRes.year).toBe("2020");
    expect(arxivRes.suggestedKey).toMatch(/^lewis2020/);
    expect(arxivRes.suggestedBibtex).toContain("eprint = {2005.11401}");
    expect(arxivRes.excerpt).toContain("Large pre-trained language models");

    // HTML Highwire citation_* tags
    const scholarlyHtml = `<!doctype html>
<html>
<head>
  <meta name="citation_title" content="Direct Preference Optimization">
  <meta name="citation_author" content="Rafailov, Rafael">
  <meta name="citation_author" content="Sharma, Archit">
  <meta name="citation_publication_date" content="2023/12/10">
  <meta name="citation_conference_title" content="NeurIPS 2023">
  <meta name="citation_firstpage" content="100">
  <meta name="citation_lastpage" content="115">
</head>
<body>
  <article><p>We show that the constrained reward maximization problem can be parameterized directly via a policy.</p></article>
</body>
</html>`;
    const htmlRes = await fetchReferenceMetadata("https://papers.example.org/dpo", {
      fetchImpl: async () =>
        new Response(scholarlyHtml, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    });
    expect(htmlRes.ok).toBe(true);
    expect(htmlRes.source).toBe("webpage");
    expect(htmlRes.suggestedBibtex).toContain("@inproceedings{");
    expect(htmlRes.suggestedBibtex).toContain("Rafailov, Rafael and Sharma, Archit");
    expect(htmlRes.suggestedBibtex).toContain("pages = {100--115}");
    expect(htmlRes.excerpt).toContain("constrained reward maximization");

    // JSON-LD + OpenGraph fallback
    const blogHtml = `<!doctype html>
<html>
<head>
  <meta property="og:site_name" content="Engineering Notes">
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    "headline": "Why Local-First Writing Tools Matter",
    "author": { "@type": "Person", "name": "Alice Zhang" },
    "datePublished": "2025-02-14"
  }
  </script>
</head>
<body>
  <main><p>Local-first editors keep drafts responsive offline while preserving clean Markdown and citations.</p></main>
</body>
</html>`;
    const blogRes = await fetchReferenceMetadata("https://alice.example.com/local-first", {
      fetchImpl: async () =>
        new Response(blogHtml, {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    });
    expect(blogRes.ok).toBe(true);
    expect(blogRes.title).toBe("Why Local-First Writing Tools Matter");
    expect(blogRes.authors).toEqual(["Alice Zhang"]);
    expect(blogRes.year).toBe("2025");
    expect(blogRes.suggestedKey).toMatch(/^zhang2025/);
    expect(blogRes.suggestedBibtex).toContain("@misc{");

    // Verbatim URL & DOI characters (_, &, ?) must NOT be LaTeX-escaped
    const verbatimRes = await fetchReferenceMetadata(
      "https://example.com/my_article?ref=1&lang=zh",
      {
        fetchImpl: async (url) => {
          if (String(url).startsWith("https://doi.org/") || String(url).startsWith("https://api.crossref.org/")) {
            return new Response("not found", { status: 404 });
          }
          return new Response(
            `<!doctype html><html><head>
              <meta name="citation_title" content="Underscore & Ampersand URLs">
              <meta name="citation_author" content="Lin, Wei">
              <meta name="citation_year" content="2026">
              <meta name="citation_doi" content="10.1000/foo_bar">
            </head><body><p>Body text.</p></body></html>`,
            { status: 200, headers: { "content-type": "text/html" } },
          );
        },
      },
    );
    expect(verbatimRes.ok).toBe(true);
    expect(verbatimRes.suggestedBibtex).toContain(
      "url = {https://example.com/my_article?ref=1&lang=zh}",
    );
    expect(verbatimRes.suggestedBibtex).toContain("doi = {10.1000/foo_bar}");
    expect(verbatimRes.suggestedBibtex).not.toContain("\\_");
    expect(verbatimRes.suggestedBibtex).not.toMatch(/url\s*=\s*\{[^}]*\\&/);
    const parsedVerbatim = parseBibtexEntries(verbatimRes.suggestedBibtex);
    expect(parsedVerbatim.error).toBeNull();
    expect(parsedVerbatim.entries[0]?.url).toBe(
      "https://example.com/my_article?ref=1&lang=zh",
    );
    expect(parsedVerbatim.entries[0]?.doi).toBe("10.1000/foo_bar");
  });

  it("blocks private IPs, unsafe schemes, private DNS resolutions, private redirects, and caps oversized bodies", async () => {
    await expect(assertSafePublicUrl("file:///etc/passwd")).rejects.toThrow();
    await expect(assertSafePublicUrl("http://127.0.0.1:8080/a")).rejects.toThrow();
    await expect(assertSafePublicUrl("http://169.254.169.254/latest/meta-data")).rejects.toThrow();
    await expect(assertSafePublicUrl("http://localhost:3000/")).rejects.toThrow();
    await expect(assertSafePublicUrl("http://[::1]/")).rejects.toThrow();
    await expect(assertSafePublicUrl("http://[::ffff:127.0.0.1]/")).rejects.toThrow();

    // DNS lookup pointing to internal IP
    const dnsBlocked = await fetchReferenceMetadata("https://evil.example.com/article", {
      lookupImpl: async () => [{ address: "10.0.0.5" }],
      fetchImpl: async () => {
        throw new Error("should not reach fetch");
      },
    });
    expect(dnsBlocked.ok).toBe(false);
    expect(dnsBlocked.error).toContain("安全策略");

    // Redirect hop to loopback IP
    const redirectBlocked = await fetchReferenceMetadata("https://public.example.com/start", {
      lookupImpl: async () => [{ address: "93.184.216.34" }],
      fetchImpl: async () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://127.0.0.1/secret" },
        }),
    });
    expect(redirectBlocked.ok).toBe(false);
    expect(redirectBlocked.error).toContain("安全策略");

    // Streaming body byte cap (512 KB) stops reading giant streams cleanly
    const hugeBodyRes = await fetchReferenceMetadata("https://public.example.com/huge", {
      lookupImpl: async () => [{ address: "93.184.216.34" }],
      fetchImpl: async () => {
        let pulls = 0;
        const stream = new ReadableStream({
          pull(controller) {
            pulls += 1;
            if (pulls === 1) {
              controller.enqueue(
                new TextEncoder().encode("<title>Big Page</title><article><p>Start content for excerpt verification.</p>"),
              );
              return;
            }
            if (pulls > 20) {
              controller.close();
              return;
            }
            controller.enqueue(new Uint8Array(128 * 1024).fill(0x61));
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      },
    });
    expect(hugeBodyRes.ok).toBe(true);
    expect(hugeBodyRes.title).toBe("Big Page");
    expect(hugeBodyRes.excerpt).toContain("Start content");
  });
});

describe("Writing Agent citation management, link extraction, SQLite v5 & concurrent edit safety", () => {
  it("migrates SQLite v4 edit_proposals to v5 with bibtex column and persists proposal bibtex", async () => {
    const dir = await makeTempDir();
    const dbPath = path.join(dir, "agent-v4.db");
    const v4 = new DatabaseSync(dbPath);
    v4.exec(`
      CREATE TABLE article_memories (scope TEXT NOT NULL, doc_key TEXT NOT NULL, version INTEGER NOT NULL, content_hash TEXT NOT NULL, based_on_doc_revision INTEGER NOT NULL DEFAULT 0, slots_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (scope, doc_key));
      CREATE TABLE memory_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, doc_key TEXT NOT NULL, version INTEGER NOT NULL, prev_version INTEGER NOT NULL, source TEXT NOT NULL, source_comment_id TEXT, reason TEXT, ops_json TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE article_notes (id TEXT PRIMARY KEY, scope TEXT NOT NULL, doc_key TEXT NOT NULL, section_heading TEXT, anchor_json TEXT, text TEXT NOT NULL, source TEXT NOT NULL, source_comment_id TEXT, status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE comment_threads (id TEXT PRIMARY KEY, scope TEXT NOT NULL, doc_key TEXT NOT NULL, scope_type TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', title TEXT NOT NULL DEFAULT '', anchor_json TEXT, anchor_status TEXT NOT NULL DEFAULT 'attached', edit_permission TEXT, thinking_level TEXT, model_source TEXT, model_provider TEXT, model_id TEXT, injected_memory_version INTEGER NOT NULL DEFAULT 0, known_memory_version INTEGER NOT NULL DEFAULT 0, last_seen_doc_revision INTEGER NOT NULL DEFAULT 0, last_seen_body TEXT NOT NULL DEFAULT '', last_llm_call_at INTEGER, usage_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE session_entries (id TEXT PRIMARY KEY, comment_id TEXT NOT NULL, parent_id TEXT, seq INTEGER NOT NULL, entry_type TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE edit_proposals (id TEXT PRIMARY KEY, comment_id TEXT NOT NULL, tool_call_id TEXT, base_doc_revision INTEGER NOT NULL DEFAULT 0, target_text TEXT NOT NULL, replacement TEXT NOT NULL, context_before TEXT, context_after TEXT, rationale TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      PRAGMA user_version = 4;
    `);
    v4.close();

    const db = openAgentDatabase(dbPath);
    cleanups.push(() => db.close());

    const thread = db.createThread("s1", "doc:v5", {
      scopeType: "document",
      title: "引用建议",
    });
    const prop = db.createProposal(thread.id, {
      targetText: "原句。",
      replacement: "原句 [@vaswani2017]。",
      bibtex: "@inproceedings{vaswani2017, title={Attention}, year={2017}}",
      rationale: "补充引用",
    });
    expect(prop.bibtex).toContain("vaswani2017");
    expect(db.listProposals(thread.id)[0]?.bibtex).toContain("vaswani2017");
  });

  it("gates manage_citations under propose/ask/auto and runs full link -> bib -> citation flow while preserving user edits", async () => {
    const dir = await makeTempDir();
    const db = openAgentDatabase(":memory:");
    const settingsPath = path.join(dir, "agent-settings.json");
    const events: any[] = [];

    // Simulated live renderer state where user edits Paragraph 2 while agent adds citation to Paragraph 1
    const rendererState = {
      activeDocKey: "doc:collab",
      body: "第一段：Transformer 改变了序列建模范式。\n\n第二段：作者正在写的初稿。",
      docRevision: 1,
      bibPool: "@article{existing2019, title={Existing Work}, author={Doe, Jane}, year={2019}}",
    };

    let scenario = "";
    let step = 0;
    const coordinator = createWritingAgentCoordinator({
      db,
      settingsPath,
      probeLoginShell: false,
      onEvent: (ev) => events.push(ev),
      fetchReference: async (urlOrDoi) => ({
        ok: true,
        source: "webpage",
        url: String(urlOrDoi),
        doi: "",
        title: "Attention Is All You Need",
        authors: ["Vaswani, Ashish"],
        year: "2017",
        venue: "NeurIPS",
        excerpt: "We propose a new simple network architecture, the Transformer.",
        suggestedKey: "vaswani2017attention",
        suggestedBibtex: `@inproceedings{vaswani2017attention,\n  title = {Attention Is All You Need},\n  author = {Vaswani, Ashish},\n  year = {2017}\n}`,
      }),
      readBibPool: async () => rendererState.bibPool,
      writeBibPool: async (_doc, nextBib) => {
        rendererState.bibPool = nextBib;
      },
      getLiveDocument: async (docKey) => {
        if (docKey !== rendererState.activeDocKey) {
          return { activeDocMatched: false };
        }
        return {
          activeDocMatched: true,
          title: "Collab",
          tags: [],
          body: rendererState.body,
          docRevision: rendererState.docRevision,
          bibliography: rendererState.bibPool,
        };
      },
      applyLiveDocumentEdit: async (payload) => {
        if (payload.docKey !== rendererState.activeDocKey) {
          return { ok: false, activeDocMatched: false };
        }
        const prevBody = rendererState.body;
        const applied = applyMarkdownEditProposal(prevBody, payload);
        if (!applied.ok) {
          return {
            ok: false,
            activeDocMatched: true,
            reason: applied.reason,
            message: applied.message,
            latestBody: prevBody,
            latestDocRevision: rendererState.docRevision,
            latestBibliography: rendererState.bibPool,
          };
        }
        rendererState.body = applied.nextBody;
        rendererState.docRevision += 1;
        return {
          ok: true,
          activeDocMatched: true,
          prevBody,
          nextBody: applied.nextBody,
          startOffset: applied.startOffset,
          endOffset: applied.endOffset,
          docRevision: rendererState.docRevision,
          appliedInRenderer: true,
        };
      },
      applyLiveBibliography: async (payload) => {
        if (payload.docKey !== rendererState.activeDocKey) {
          return { activeDocMatched: false };
        }
        const { upsertBibtexEntries, removeBibtexEntries } = await import(
          "@mxr612/blog-cli/bibtex"
        );
        if (payload.action === "upsert") {
          const res = upsertBibtexEntries(rendererState.bibPool, payload.bibtex);
          rendererState.bibPool = res.bibtex;
          return {
            ok: true,
            activeDocMatched: true,
            appliedInRenderer: true,
            addedKeys: res.addedKeys,
            updatedKeys: res.updatedKeys,
            removedKeys: [],
            notFoundKeys: [],
            nextPool: res.bibtex,
          };
        }
        const res = removeBibtexEntries(rendererState.bibPool, payload.keys ?? []);
        rendererState.bibPool = res.bibtex;
        return {
          ok: true,
          activeDocMatched: true,
          appliedInRenderer: true,
          addedKeys: [],
          updatedKeys: [],
          removedKeys: res.removedKeys,
          notFoundKeys: res.notFoundKeys,
          nextPool: res.bibtex,
        };
      },
      streamFn: (_model, context) => {
        step += 1;
        const stream = createAssistantMessageEventStream();
        queueMicrotask(() => {
          let msg;
          if (scenario === "propose") {
            if (step === 1) {
              msg = fauxAssistantMessage(
                [
                  fauxToolCall("fetch_reference", { urlOrDoi: "https://papers.example/transformer" }, { id: "tc_p1" }),
                  fauxToolCall("manage_citations", { action: "upsert", bibtex: "@misc{x, title={X}}", rationale: "直接入库" }, { id: "tc_p2" }),
                ],
                { stopReason: "toolUse" },
              );
            } else if (step === 2) {
              msg = fauxAssistantMessage(
                fauxToolCall(
                  "propose_edit",
                  {
                    targetText: "第一段：Transformer 改变了序列建模范式。",
                    replacement: "第一段：Transformer 改变了序列建模范式 [@vaswani2017attention]。",
                    bibtex: "@inproceedings{vaswani2017attention, title={Attention Is All You Need}, author={Vaswani, Ashish}, year={2017}}",
                    rationale: "附带 BibTeX 建议插入引用",
                  },
                  { id: "tc_p3" },
                ),
                { stopReason: "toolUse" },
              );
            } else {
              msg = fauxAssistantMessage([fauxText("已生成附带参考文献的修改建议卡片。")]);
            }
          } else if (scenario === "ask") {
            if (step === 1) {
              msg = fauxAssistantMessage(
                fauxToolCall(
                  "manage_citations",
                  {
                    action: "upsert",
                    bibtex: "@article{ask2024, title={Ask Paper}, year={2024}}",
                    rationale: "确认写入新文献",
                  },
                  { id: "tc_ask_bib" },
                ),
                { stopReason: "toolUse" },
              );
            } else {
              msg = fauxAssistantMessage([fauxText("文献已按确认写入。")]);
            }
          } else if (scenario === "auto_concurrent") {
            if (step === 1) {
              msg = fauxAssistantMessage(
                fauxToolCall("fetch_reference", { urlOrDoi: "https://papers.example/transformer" }, { id: "tc_a1" }),
                { stopReason: "toolUse" },
              );
            } else if (step === 2) {
              // Simulate the user concurrently editing Paragraph 2 while the agent works on Paragraph 1!
              rendererState.body = "第一段：Transformer 改变了序列建模范式。\n\n第二段：作者新补充了关键实验数据。";
              rendererState.docRevision += 1;
              msg = fauxAssistantMessage(
                [
                  fauxToolCall(
                    "manage_citations",
                    {
                      action: "upsert",
                      bibtex: "@inproceedings{vaswani2017attention,\n  title = {Attention Is All You Need},\n  author = {Vaswani, Ashish},\n  year = {2017}\n}",
                      rationale: "写入提取的论文文献",
                    },
                    { id: "tc_a2" },
                  ),
                  fauxToolCall(
                    "edit_article",
                    {
                      targetText: "第一段：Transformer 改变了序列建模范式。",
                      replacement: "第一段：Transformer 改变了序列建模范式 [@vaswani2017attention]。",
                      rationale: "插入引用标记",
                    },
                    { id: "tc_a3" },
                  ),
                ],
                { stopReason: "toolUse" },
              );
            } else if (step === 3) {
              msg = fauxAssistantMessage(
                fauxToolCall("read_citations", {}, { id: "tc_a4" }),
                { stopReason: "toolUse" },
              );
            } else {
              const lastToolResult = context.messages[context.messages.length - 1];
              const txt = JSON.stringify(lastToolResult);
              msg = fauxAssistantMessage([fauxText(`文献状态已更新：${txt}`)]);
            }
          } else if (scenario === "conflict_and_switch") {
            if (step === 1) {
              // User concurrently edits the EXACT sentence the agent wants to edit
              rendererState.body = "第一段：作者刚刚自己改写了这句话。\n\n第二段：保留内容。";
              rendererState.docRevision += 1;
              msg = fauxAssistantMessage(
                fauxToolCall(
                  "edit_article",
                  {
                    targetText: "不存在的旧句子。",
                    replacement: "新句子。",
                    rationale: "冲突测试",
                  },
                  { id: "tc_conflict" },
                ),
                { stopReason: "toolUse" },
              );
            } else if (step === 2) {
              // Subsequent read_article sees the refreshed live body!
              msg = fauxAssistantMessage(
                fauxToolCall("read_article", {}, { id: "tc_reread" }),
                { stopReason: "toolUse" },
              );
            } else {
              msg = fauxAssistantMessage([fauxText("已读取最新正文并终止旧替换。")]);
            }
          } else {
            msg = fauxAssistantMessage([fauxText("ok")]);
          }
          stream.push({ type: "start", partial: msg });
          stream.push({ type: "done", reason: msg.stopReason as any, message: msg });
          stream.end(msg);
        });
        return stream;
      },
    });
    cleanups.push(() => {
      coordinator.close();
      db.close();
    });

    await coordinator.saveSettings({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: "sk-cite-test",
    });

    // 1. Propose mode: fetch_reference works, manage_citations blocked, propose_edit attaches bibtex
    scenario = "propose";
    step = 0;
    const propThread = await coordinator.createComment("s1", "doc:collab", {
      scopeType: "document",
      editPermission: "propose",
      prompt: "帮我从链接提取并生成引用建议",
      document: {
        title: "Collab",
        tags: [],
        body: rendererState.body,
        docRevision: rendererState.docRevision,
        bibliography: rendererState.bibPool,
      },
    });
    expect(
      events.find((e) => e.toolCallId === "tc_p1" && e.type === "tool_end")?.isError,
    ).toBe(false);
    expect(
      events.find((e) => e.toolCallId === "tc_p2" && e.type === "tool_end")?.isError,
    ).toBe(true);
    expect(propThread.proposals[0]?.bibtex).toContain("vaswani2017attention");

    // 2. Ask mode: manage_citations emits kind="bibliography" approval request and executes on approval
    scenario = "ask";
    step = 0;
    const askPromise = coordinator.createComment("s1", "doc:collab", {
      scopeType: "document",
      editPermission: "ask",
      prompt: "写入这条文献",
      document: {
        title: "Collab",
        tags: [],
        body: rendererState.body,
        docRevision: rendererState.docRevision,
        bibliography: rendererState.bibPool,
      },
    });
    let bibAppr: any = null;
    for (let i = 0; i < 40; i += 1) {
      bibAppr = events.find(
        (e) => e.type === "edit_approval_request" && e.kind === "bibliography",
      );
      if (bibAppr) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(bibAppr).toBeDefined();
    expect(bibAppr.bibAction).toBe("upsert");
    expect(bibAppr.bibtex).toContain("ask2024");
    coordinator.respondEditApproval(bibAppr.requestId, { approved: true });
    await askPromise;
    expect(rendererState.bibPool).toContain("ask2024");
    expect(rendererState.bibPool).toContain("existing2019");

    // 3. Auto mode + concurrent user edit on Paragraph 2: both Paragraph 2 AND existing2019 are preserved!
    scenario = "auto_concurrent";
    step = 0;
    const autoDetail = await coordinator.createComment("s1", "doc:collab", {
      scopeType: "document",
      editPermission: "auto",
      prompt: "给第一段加引用",
      document: {
        title: "Collab",
        tags: [],
        body: rendererState.body,
        docRevision: rendererState.docRevision,
        bibliography: rendererState.bibPool,
      },
    });
    expect(rendererState.body).toBe(
      "第一段：Transformer 改变了序列建模范式 [@vaswani2017attention]。\n\n第二段：作者新补充了关键实验数据。",
    );
    expect(rendererState.bibPool).toContain("existing2019");
    expect(rendererState.bibPool).toContain("vaswani2017attention");
    expect(
      autoDetail.messages.some((m) =>
        m.text.includes("@vaswani2017attention [已引用]"),
      ),
    ).toBe(true);
    const editedEv = events.find(
      (e) => e.toolCallId === "tc_a3" && e.type === "document_edited",
    );
    expect(editedEv?.appliedInRenderer).toBe(true);

    // 4. Conflict refreshes liveDocumentRef without overwriting user edit
    scenario = "conflict_and_switch";
    step = 0;
    await coordinator.createComment("s1", "doc:collab", {
      scopeType: "document",
      editPermission: "auto",
      prompt: "冲突测试",
      document: {
        title: "Collab",
        tags: [],
        body: rendererState.body,
        docRevision: rendererState.docRevision,
        bibliography: rendererState.bibPool,
      },
    });
    const conflictEnd = events.find(
      (e) => e.toolCallId === "tc_conflict" && e.type === "tool_end",
    );
    expect(conflictEnd?.resultSummary).toBe("编辑未应用");
    expect(conflictEnd?.resultPreview).toContain("编辑失败");
    expect(rendererState.body).toBe(
      "第一段：作者刚刚自己改写了这句话。\n\n第二段：保留内容。",
    );
    const rereadEnd = events.find(
      (e) => e.toolCallId === "tc_reread" && e.type === "tool_end",
    );
    expect(rereadEnd?.resultPreview).toContain("作者刚刚自己改写了这句话");

    // 5. Direct tool checks: invalid bibtex rejection + inactive_doc when user switched posts
    const tools = createWritingTools({
      db,
      scope: "s1",
      docKey: "doc:other",
      commentId: propThread.id,
      getDocument: () => ({
        title: "Other",
        tags: [],
        body: "正文",
        docRevision: 1,
        bibliography: "",
      }),
      applyLiveDocumentEdit: async () => ({
        ok: false,
        reason: "inactive_doc",
        message: "当前编辑器已切换到其他文章",
      }),
    });
    const proposeTool = tools.find((t) => t.name === "propose_edit")!;
    const badBibProp = await proposeTool.execute("tc_bad_bib", {
      targetText: "正文",
      replacement: "正文 [@x]",
      bibtex: "not valid bibtex",
      rationale: "坏格式",
    });
    expect((badBibProp.details as any).reason).toBe("invalid_bibtex");

    const editTool = tools.find((t) => t.name === "edit_article")!;
    const inactiveRes = await editTool.execute("tc_inactive", {
      targetText: "正文",
      replacement: "新正文",
      rationale: "切换后编辑",
    });
    expect((inactiveRes.details as any).reason).toBe("inactive_doc");
  });
});

describe("Studio Bridge targeted edits, incremental bib management & CLI flags", () => {
  it("applies targeted edits, bibliographyMode upsert, removeBibliographyKeys, returns 409 on conflict, and runs CLI studio patch", async () => {
    const dir = await makeTempDir("blog-studio-bridge-targeted-");
    const bridgeFile = path.join(dir, "studio-bridge.json");
    let draft: Record<string, any> = {
      title: "Bridge Target Demo",
      body: "First paragraph: key claim.\n\nSecond paragraph: duplicate.\n\nThird paragraph: duplicate.",
      status: "draft",
      bibliography: "@article{keep2020, title={Keep Me}, year={2020}}",
      dirty: false,
    };

    const bridge = createStudioBridge({
      bridgeFilePath: bridgeFile,
      getState: () => ({
        baseUrl: "http://127.0.0.1:3000",
        workspaceDir: dir,
        activeDraft: draft,
      }),
      applyDraftPatch: (patch) => {
        draft = applyHeadlessBridgePatch(draft, patch);
        return draft;
      },
      triggerRefresh: () => {},
    });
    await bridge.start();
    cleanups.push(() => bridge.close());

    // 1. Targeted edits + bibliographyMode: "upsert" preserves untouched paragraphs & keep2020
    const res1 = await callStudioBridge<{ ok: boolean; activeDraft: typeof draft }>(
      "/draft/patch",
      {
        method: "POST",
        bridgeFilePath: bridgeFile,
        body: {
          edits: [
            {
              targetText: "key claim.",
              replacement: "key claim [@added2024].",
            },
            {
              targetText: "duplicate.",
              replacement: "disambiguated.",
              contextBefore: "Third paragraph: ",
            },
          ],
          bibliographyMode: "upsert",
          bibliography: "@article{added2024, title={Added Ref}, year={2024}}",
        },
      },
    );
    expect(res1.activeDraft.body).toBe(
      "First paragraph: key claim [@added2024].\n\nSecond paragraph: duplicate.\n\nThird paragraph: disambiguated.",
    );
    expect(res1.activeDraft.bibliography).toContain("keep2020");
    expect(res1.activeDraft.bibliography).toContain("added2024");

    // 2. CLI studio patch --target / --replacement / --bib / --bib-upsert / --remove-bib-keys
    let out = "";
    let err = "";
    const exitCode = await runCli(
      [
        "studio",
        "patch",
        "--bridge-file",
        bridgeFile,
        "--target",
        "Second paragraph: duplicate.",
        "--replacement",
        "Second paragraph: updated [@cli2025].",
        "--bib",
        "@misc{cli2025, title={CLI Ref}, year={2025}}",
        "--bib-upsert",
        "--remove-bib-keys",
        "keep2020",
        "--json",
      ],
      {
        cwd: dir,
        stdout: (s) => {
          out += s;
        },
        stderr: (s) => {
          err += s;
        },
      },
    );
    expect(err).toBe("");
    expect(exitCode).toBe(0);
    const parsedOut = JSON.parse(out);
    expect(parsedOut.activeDraft.body).toContain("Second paragraph: updated [@cli2025].");
    expect(parsedOut.activeDraft.body).toContain("Third paragraph: disambiguated.");
    expect(parsedOut.activeDraft.bibliography).toContain("added2024");
    expect(parsedOut.activeDraft.bibliography).toContain("cli2025");
    expect(parsedOut.activeDraft.bibliography).not.toContain("keep2020");

    // 3. Missing target returns 409 CONFLICT without corrupting draft
    await expect(
      callStudioBridge("/draft/patch", {
        method: "POST",
        bridgeFilePath: bridgeFile,
        body: {
          targetText: "sentence that does not exist",
          replacement: "new text",
        },
      }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
    });

    // 4. Combining body with edits returns 400 VALIDATION_ERROR
    await expect(
      callStudioBridge("/draft/patch", {
        method: "POST",
        bridgeFilePath: bridgeFile,
        body: {
          body: "overwrite everything",
          targetText: "Second paragraph",
          replacement: "x",
        },
      }),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      status: 400,
    });
  });
});
