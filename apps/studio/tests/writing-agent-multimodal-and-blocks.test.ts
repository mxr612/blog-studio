import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createAssistantMessageEventStream,
  fauxAssistantMessage,
  fauxText,
} from "@mariozechner/pi-ai";
import { Schema } from "@milkdown/kit/prose/model";
import { afterEach, describe, expect, it } from "vitest";
import { createWritingAgentCoordinator } from "../electron/agent/coordinator.mjs";
import { openAgentDatabase } from "../electron/agent/db.mjs";
import {
  extractMarkdownImageRefs,
  resolveAnchorInMarkdown,
} from "../electron/agent/document-utils.mjs";
import {
  createLocalHarnessTools,
  createSensitivePathChecker,
} from "../electron/agent/local-tools.mjs";
import {
  extractMarkdownImageRefs as reexportedExtractMarkdownImageRefs,
  loadAgentImage,
  prepareUserAttachments,
} from "../electron/agent/media-utils.mjs";
import { resolvePiModel } from "../electron/agent/settings.mjs";
import { createWritingTools } from "../electron/agent/tools.mjs";
import {
  buildBlockAnchorFromDoc,
  buildCommentDecorations,
  buildSelectionAnchorFromDoc,
  findEnclosingImageBlock,
  findImageBlocksInRange,
  resolveCommentRangeInDoc,
  stripMarkdownForAnchorMatch,
} from "../src/editor/comment-anchor-feature";
import {
  MAX_COMPOSER_ATTACHMENTS,
  MAX_COMPOSER_IMAGE_BYTES,
  extractFilesFromDataTransfer,
  formatAttachmentSize,
  hasDraggedFiles,
  readComposerFiles,
  toAttachmentInputs,
  toAttachmentViews,
} from "../src/utils/agent-attachments";

// Valid 1x1 transparent PNG
const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
const SAMPLE_PNG_BUFFER = Buffer.from(SAMPLE_PNG_BASE64, "base64");

const tempDirs: string[] = [];
const cleanups: Array<() => void> = [];

async function makeTempDir(prefix = "blog-studio-multimodal-") {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanups.length > 0) cleanups.pop()?.();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("writing-agent multimodal images, attachments & non-text block anchors", () => {
  it("infers vision input capability accurately across all 5 providers", () => {
    // Vision models (both registry hits and custom/fallback IDs)
    expect(
      resolvePiModel({ provider: "openai", model: "gpt-4o" })?.input,
    ).toContain("image");
    expect(
      resolvePiModel({ provider: "openai", model: "gpt-5-custom-preview" })?.input,
    ).toContain("image");
    expect(
      resolvePiModel({ provider: "anthropic", model: "claude-sonnet-4-5" })?.input,
    ).toContain("image");
    expect(
      resolvePiModel({ provider: "anthropic", model: "claude-4-sonnet-custom" })?.input,
    ).toContain("image");
    expect(
      resolvePiModel({ provider: "google", model: "gemini-2.5-pro" })?.input,
    ).toContain("image");
    expect(
      resolvePiModel({ provider: "google", model: "gemini-3-flash" })?.input,
    ).toContain("image");
    expect(
      resolvePiModel({
        provider: "openai-compatible",
        model: "qwen2.5-vl-72b",
        baseUrl: "https://relay.example/v1",
      })?.input,
    ).toContain("image");
    expect(
      resolvePiModel({
        provider: "openai-compatible",
        model: "gpt-4o",
        baseUrl: "https://relay.example/v1",
      })?.input,
    ).toContain("image");
    expect(
      resolvePiModel({
        provider: "openrouter",
        model: "qwen/qwen2.5-vl-72b-instruct",
      })?.input,
    ).toContain("image");

    // Text-only fallback / non-vision models
    for (const [provider, model] of [
      ["openai-compatible", "deepseek-chat"],
      ["openai-compatible", "deepseek-reasoner"],
      ["openai", "o1-mini"],
      ["openai", "o3-mini"],
      ["openai-compatible", "qwen-plus"],
    ] as const) {
      expect(
        resolvePiModel({
          provider,
          model,
          baseUrl: "https://relay.example/v1",
        })?.input,
      ).toEqual(["text"]);
    }
  });

  it("extracts Markdown and HTML image references while skipping fenced code blocks", () => {
    expect(reexportedExtractMarkdownImageRefs).toBe(extractMarkdownImageRefs);

    const md = [
      "开头 ![hero](assets/hero.png) 文字。",
      "",
      '![架构图|0.60](images/arch.jpg "Arch Diagram")',
      "",
      "![](<assets/my chart (v2).png>)",
      "",
      '<img src="https://cdn.example.com/fig1.webp" alt="Fig 1" title="Chart">',
      "",
      "```markdown",
      "![fenced-should-ignore](ignored.png)",
      '<img src="https://ignored.example.com/a.png" />',
      "```",
    ].join("\n");

    const refs = extractMarkdownImageRefs(md);
    expect(refs.map((r) => ({ src: r.src, alt: r.alt, title: r.title }))).toEqual([
      { src: "assets/hero.png", alt: "hero", title: "" },
      { src: "images/arch.jpg", alt: "架构图|0.60", title: "Arch Diagram" },
      { src: "assets/my chart (v2).png", alt: "", title: "" },
      {
        src: "https://cdn.example.com/fig1.webp",
        alt: "Fig 1",
        title: "Chart",
      },
    ]);
  });

  it("loads local, studio-asset, site-relative & remote images while enforcing SSRF, size and format checks", async () => {
    const root = await makeTempDir("bs-load-img-");
    const postDir = path.join(root, "posts", "hello");
    const wsDir = path.join(root, "workspace");
    const homeDir = path.join(root, "home");
    await mkdir(path.join(postDir, "assets"), { recursive: true });
    await mkdir(path.join(wsDir, "shared"), { recursive: true });
    await mkdir(path.join(homeDir, ".ssh"), { recursive: true });

    const localPostFile = path.join(postDir, "index.md");
    const localAsset = path.join(postDir, "assets", "diagram.png");
    const wsAsset = path.join(wsDir, "shared", "cover.png");
    const textNotImg = path.join(postDir, "assets", "fake.png");
    const sshSecret = path.join(homeDir, ".ssh", "id_secret");

    await writeFile(localPostFile, "# Hello\n");
    await writeFile(localAsset, SAMPLE_PNG_BUFFER);
    await writeFile(wsAsset, SAMPLE_PNG_BUFFER);
    await writeFile(textNotImg, "not a png");
    await writeFile(sshSecret, SAMPLE_PNG_BUFFER);

    const isSensitivePath = createSensitivePathChecker({ homeDir });

    // 1. Relative path against localFilePath
    const relRes = await loadAgentImage("assets/diagram.png", {
      localFilePath: localPostFile,
      workspaceDir: wsDir,
      isSensitivePath,
    });
    expect(relRes.ok).toBe(true);
    if (relRes.ok) {
      expect(relRes.mimeType).toBe("image/png");
      expect(relRes.data).toBe(SAMPLE_PNG_BASE64);
    }

    // 2. Relative path against workspaceDir fallback
    const wsRes = await loadAgentImage("shared/cover.png", {
      localFilePath: localPostFile,
      workspaceDir: wsDir,
      isSensitivePath,
    });
    expect(wsRes.ok).toBe(true);

    // 3. studio-asset://local/... resolved via candidateDirs + resizeImage hook
    const assetRes = await loadAgentImage("studio-asset://local/assets/diagram.png", {
      candidateDirs: [postDir],
      resizeImage: async (_buf, _mime) => ({
        buffer: SAMPLE_PNG_BUFFER,
        mime: "image/jpeg",
        width: 320,
        height: 180,
      }),
    });
    expect(assetRes.ok).toBe(true);
    if (assetRes.ok) {
      expect(assetRes.mimeType).toBe("image/jpeg");
      expect(assetRes.width).toBe(320);
      expect(assetRes.height).toBe(180);
    }

    // 4. Site-relative /uploads/... exempted when matching siteUrl origin
    const fetchedUrls: string[] = [];
    const siteRelRes = await loadAgentImage("/uploads/a.png", {
      siteUrl: "http://localhost:3000",
      fetchImpl: async (url) => {
        fetchedUrls.push(String(url));
        return new Response(new Uint8Array(SAMPLE_PNG_BUFFER), { status: 200 });
      },
    });
    expect(siteRelRes.ok).toBe(true);
    expect(fetchedUrls).toEqual(["http://localhost:3000/uploads/a.png"]);

    // 5. Foreign private/localhost URL blocked by SSRF protection
    const ssrfRes = await loadAgentImage("http://127.0.0.1:8080/secret.png", {
      siteUrl: "https://blog.example.com",
      fetchImpl: async () => {
        throw new Error("should not fetch blocked private URL");
      },
    });
    expect(ssrfRes.ok).toBe(false);
    if (!ssrfRes.ok) {
      expect(ssrfRes.error).toMatch(/内网|私网|本地|安全策略/);
    }

    // 6. Public HTTPS URL fetched with public DNS lookup stub
    const remoteRes = await loadAgentImage("https://cdn.example.com/pic.png", {
      lookupImpl: async () => [{ address: "93.184.216.34" }],
      fetchImpl: async () =>
        new Response(new Uint8Array(SAMPLE_PNG_BUFFER), { status: 200 }),
    });
    expect(remoteRes.ok).toBe(true);

    // 7. Non-image bytes rejected
    const badMimeRes = await loadAgentImage(textNotImg);
    expect(badMimeRes.ok).toBe(false);
    if (!badMimeRes.ok) {
      expect(badMimeRes.error).toContain("PNG");
    }

    // 8. Oversized (> 5 MB) payload rejected
    const oversizedBuf = Buffer.concat([
      SAMPLE_PNG_BUFFER,
      Buffer.alloc(5 * 1024 * 1024 + 64),
    ]);
    const bigRes = await loadAgentImage("https://cdn.example.com/huge.png", {
      lookupImpl: async () => [{ address: "93.184.216.34" }],
      fetchImpl: async () =>
        new Response(new Uint8Array(oversizedBuf), { status: 200 }),
    });
    expect(bigRes.ok).toBe(false);
    if (!bigRes.ok) {
      expect(bigRes.error).toContain("5");
    }

    // 9. Sensitive credential path rejected
    const sensitiveRes = await loadAgentImage(sshSecret, { isSensitivePath });
    expect(sensitiveRes.ok).toBe(false);
    if (!sensitiveRes.ok) {
      expect(sensitiveRes.error).toContain("安全策略");
    }
  });

  it("prepares user pasted/dropped attachments (images, auto-detected image files, UTF-8 text, binaries, sensitive guard)", async () => {
    const root = await makeTempDir("bs-user-att-");
    const homeDir = path.join(root, "home");
    await mkdir(path.join(homeDir, ".ssh"), { recursive: true });
    const imgOnDisk = path.join(root, "dropped.png");
    const bigTextFile = path.join(root, "long-notes.md");
    const pdfFile = path.join(root, "paper.pdf");
    const sshFile = path.join(homeDir, ".ssh", "id_rsa");

    await writeFile(imgOnDisk, SAMPLE_PNG_BUFFER);
    await writeFile(bigTextFile, "A".repeat(30_000), "utf8");
    await writeFile(pdfFile, Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0x01]));
    await writeFile(sshFile, "SECRET");

    const isSensitivePath = createSensitivePathChecker({ homeDir });

    const prep = await prepareUserAttachments(
      [
        {
          id: "att_pasted",
          kind: "image",
          name: "pasted.png",
          mimeType: "image/png",
          size: SAMPLE_PNG_BUFFER.length,
          dataBase64: `data:image/png;base64,${SAMPLE_PNG_BASE64}`,
        },
        {
          id: "att_dropped_img",
          kind: "file",
          name: "dropped.png",
          mimeType: "application/octet-stream",
          size: SAMPLE_PNG_BUFFER.length,
          localPath: imgOnDisk,
        },
        {
          id: "att_text",
          kind: "file",
          name: "long-notes.md",
          mimeType: "text/markdown",
          size: 30_000,
          localPath: bigTextFile,
        },
        {
          id: "att_pdf",
          kind: "file",
          name: "paper.pdf",
          mimeType: "application/pdf",
          size: 6,
          localPath: pdfFile,
        },
      ],
      { isSensitivePath },
    );

    expect(prep.imageCount).toBe(2);
    expect(prep.fileCount).toBe(2);
    expect(prep.displayMeta.map((m) => ({ id: m.id, kind: m.kind }))).toEqual([
      { id: "att_pasted", kind: "image" },
      { id: "att_dropped_img", kind: "image" },
      { id: "att_text", kind: "file" },
      { id: "att_pdf", kind: "file" },
    ]);
    expect(prep.previewAttachments[0]?.previewUrl).toMatch(/^data:image\/png;base64,/);
    expect(prep.previewAttachments[1]?.previewUrl).toMatch(/^data:image\/png;base64,/);

    const imageBlocks = prep.contentBlocks.filter((b) => b.type === "image");
    expect(imageBlocks).toHaveLength(2);

    const textBlocksText = prep.contentBlocks
      .filter((b): b is { type: "text"; text: string } => b.type === "text")
      .map((b) => b.text)
      .join("\n");
    expect(textBlocksText).toContain('truncated="true"');
    expect(textBlocksText).toContain("read_file");
    expect(textBlocksText).toContain('mime="application/pdf"');
    expect(textBlocksText).toContain("二进制文件");

    await expect(
      prepareUserAttachments(
        [{ kind: "file", name: "id_rsa", localPath: sshFile }],
        { isSensitivePath },
      ),
    ).rejects.toThrow(/安全策略/);
  });

  it("exposes multimodal results from read_image and image-capable read_file", async () => {
    const root = await makeTempDir("bs-tools-img-");
    const db = openAgentDatabase(":memory:");
    cleanups.push(() => db.close());

    const postDir = path.join(root, "posts", "demo");
    await mkdir(path.join(postDir, "assets"), { recursive: true });
    const imgPath = path.join(postDir, "assets", "chart.png");
    const textPath = path.join(postDir, "notes.txt");
    await writeFile(imgPath, SAMPLE_PNG_BUFFER);
    await writeFile(textPath, "line1\nline2", "utf8");

    const docKey = "doc:img-tools";
    const thread = db.createThread("s1", docKey, {
      scopeType: "document",
      title: "test",
      lastSeenDocRevision: 1,
      lastSeenBody: "# Test",
    });

    let visionEnabled = true;
    const tools = createWritingTools({
      db,
      scope: "s1",
      docKey,
      commentId: thread.id,
      getDocument: () => ({
        title: "Test",
        tags: [],
        body: "![chart](assets/chart.png)",
        docRevision: 1,
        bibliography: "",
        localFilePath: path.join(postDir, "index.md"),
        siteUrl: null,
      }),
      getWorkspaceDir: () => root,
      getAssetCandidateDirs: () => [postDir],
      supportsImageInput: () => visionEnabled,
    });

    const readImageTool = tools.find((t) => t.name === "read_image")!;
    expect(readImageTool).toBeDefined();

    const okImgRes = await readImageTool.execute("tc1", {
      source: "assets/chart.png",
    });
    expect(okImgRes.details?.ok).toBe(true);
    expect(okImgRes.content.map((c: any) => c.type)).toEqual(["text", "image"]);
    expect((okImgRes.content[1] as any).data).toBe(SAMPLE_PNG_BASE64);

    visionEnabled = false;
    const noVisionRes = await readImageTool.execute("tc2", {
      source: "assets/chart.png",
    });
    expect((noVisionRes.content[0] as any).text).toContain("不支持视觉输入");

    const harnessTools = createLocalHarnessTools({
      getWorkspaceDir: () => postDir,
      homeDir: root,
      supportsImageInput: () => false,
    });
    const readFileTool = harnessTools.find((t) => t.name === "read_file")!;

    const rfImgRes = await readFileTool.execute("tc3", {
      path: "assets/chart.png",
    });
    expect(rfImgRes.details?.isImage).toBe(true);
    expect(rfImgRes.content.map((c: any) => c.type)).toEqual(["text", "image"]);
    expect((rfImgRes.content[0] as any).text).toContain("不支持视觉输入");

    const rfTxtRes = await readFileTool.execute("tc4", {
      path: "notes.txt",
    });
    expect(rfTxtRes.content.map((c: any) => c.type)).toEqual(["text"]);
    expect((rfTxtRes.content[0] as any).text).toContain("line1");
  });

  it("handles end-to-end coordinator multimodal Turn 1 anchor images, summary, reply, steer & clean history display", async () => {
    const root = await makeTempDir("bs-coord-mm-");
    const db = openAgentDatabase(":memory:");
    const settingsPath = path.join(root, "agent-settings.json");
    const postDir = path.join(root, "posts", "demo");
    await mkdir(path.join(postDir, "assets"), { recursive: true });
    await writeFile(path.join(postDir, "assets", "arch.png"), SAMPLE_PNG_BUFFER);
    const localFilePath = path.join(postDir, "index.md");
    await writeFile(localFilePath, "# Intro\n");

    const events: any[] = [];
    const capturedUserContents: any[] = [];
    let callIdx = 0;
    let releaseCall2: () => void = () => {};
    let resolveCall2Started: () => void = () => {};
    let call2Started = new Promise<void>((r) => {
      resolveCall2Started = r;
    });

    const coordinator = createWritingAgentCoordinator({
      db,
      settingsPath,
      piAgentDir: path.join(root, ".pi"),
      homeDir: root,
      getWorkspaceDir: () => root,
      getAssetCandidateDirs: () => [postDir],
      onEvent: (ev) => events.push(ev),
      streamFn: (_model, context) => {
        callIdx += 1;
        const userMsgs = context.messages.filter((m: any) => m.role === "user");
        const lastUser = userMsgs[userMsgs.length - 1];
        capturedUserContents.push(lastUser?.content);

        const stream = createAssistantMessageEventStream();
        const replyText =
          callIdx === 1
            ? "我看过架构图了。"
            : callIdx === 2
              ? "收到补充附件。"
              : "已按插话图片调整。";
        const msg = fauxAssistantMessage([fauxText(replyText)]);

        if (callIdx === 2) {
          resolveCall2Started();
          new Promise<void>((resolve) => {
            releaseCall2 = resolve;
          }).then(() => {
            stream.push({ type: "start", partial: msg });
            stream.push({
              type: "text_delta",
              contentIndex: 0,
              delta: replyText,
              partial: msg,
            });
            stream.push({ type: "done", reason: "stop", message: msg });
            stream.end(msg);
          });
        } else {
          queueMicrotask(() => {
            stream.push({ type: "start", partial: msg });
            stream.push({
              type: "text_delta",
              contentIndex: 0,
              delta: replyText,
              partial: msg,
            });
            stream.push({ type: "done", reason: "stop", message: msg });
            stream.end(msg);
          });
        }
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
      apiKey: "sk-mm-test",
    });

    const doc = {
      title: "系统设计",
      summary: "本文拆解多模态写作助手的消息流水线。",
      tags: ["agent"],
      body: "# 系统设计\n\n![架构图](assets/arch.png)\n\n正文说明。",
      docRevision: 1,
      localFilePath,
    };

    // 1. Image-block comment with NO user attachments -> Turn 1 auto-attaches arch.png + summary
    const detail1 = await coordinator.createComment("s1", "doc:mm-1", {
      scopeType: "selection",
      anchor: {
        exact: "![架构图](assets/arch.png)",
        prefix: "# 系统设计\n\n",
        suffix: "\n\n正文说明。",
        headingPath: ["系统设计"],
        approxCharOffset: 7,
      },
      prompt: "这张图需要补充图注吗？",
      document: doc,
    });

    const turn1Blocks = capturedUserContents[0];
    expect(Array.isArray(turn1Blocks)).toBe(true);
    const turn1Text = turn1Blocks
      .filter((b: any) => b.type === "text")
      .map((b: any) => b.text)
      .join("\n");
    expect(turn1Text).toContain("摘要：本文拆解多模态写作助手的消息流水线。");
    expect(turn1Blocks.filter((b: any) => b.type === "image")).toHaveLength(1);

    // Crucial: auto-attached anchor image must NOT appear in persisted user message attachments
    expect(detail1.messages[0]?.role).toBe("user");
    expect(detail1.messages[0]?.text).toBe("这张图需要补充图注吗？");
    expect(detail1.messages[0]?.attachments).toBeUndefined();

    // 2. Empty prompt with pasted image + UTF-8 text file via replyComment,
    // interrupted mid-stream with a pasted-image steerComment
    const replyPromise = coordinator.replyComment("s1", "doc:mm-1", {
      commentId: detail1.id,
      prompt: "",
      attachments: [
        {
          id: "att_img_reply",
          kind: "image",
          name: "screenshot.png",
          mimeType: "image/png",
          size: SAMPLE_PNG_BUFFER.length,
          dataBase64: SAMPLE_PNG_BASE64,
        },
        {
          id: "att_txt_reply",
          kind: "file",
          name: "spec.txt",
          mimeType: "text/plain",
          size: 11,
          textContent: "hello world",
        },
      ],
      document: doc,
    });

    await call2Started;
    const steerRes = await coordinator.steerComment("s1", "doc:mm-1", {
      commentId: detail1.id,
      prompt: "",
      attachments: [
        {
          id: "att_img_steer",
          kind: "image",
          name: "steer.png",
          mimeType: "image/png",
          size: SAMPLE_PNG_BUFFER.length,
          dataBase64: SAMPLE_PNG_BASE64,
        },
      ],
      document: doc,
    });
    expect(steerRes.ok).toBe(true);
    const steerQueuedEvt = events.find((e) => e.type === "steer_queued");
    expect(steerQueuedEvt?.text).toBe("");
    expect(steerQueuedEvt?.attachments?.[0]?.previewUrl).toMatch(
      /^data:image\/png;base64,/,
    );

    releaseCall2();
    const detailAfter = await replyPromise;

    // LLM Turn 2 saw reply image + inline <attached_file>, LLM Turn 3 saw steer image
    const turn2Imgs = capturedUserContents[1].filter((b: any) => b.type === "image");
    expect(turn2Imgs).toHaveLength(1);
    const turn2Text = capturedUserContents[1]
      .filter((b: any) => b.type === "text")
      .map((b: any) => b.text)
      .join("\n");
    expect(turn2Text).toContain('<attached_file name="spec.txt"');
    expect(turn2Text).toContain("hello world");

    const turn3Imgs = capturedUserContents[2].filter((b: any) => b.type === "image");
    expect(turn3Imgs).toHaveLength(1);

    const steerInjectedEvt = events.find((e) => e.type === "steer_injected");
    expect(steerInjectedEvt?.attachments?.[0]?.previewUrl).toMatch(
      /^data:image\/png;base64,/,
    );

    // Persisted display messages contain clean text and hydrated attachments
    const replyUserMsg = detailAfter.messages[2];
    const steerUserMsg = detailAfter.messages[4];
    expect(replyUserMsg?.role).toBe("user");
    expect(replyUserMsg?.text).toBe("");
    expect(replyUserMsg?.attachments?.map((a: any) => a.name)).toEqual([
      "screenshot.png",
      "spec.txt",
    ]);
    expect(replyUserMsg?.attachments?.[0]?.previewUrl).toBe(
      `data:image/png;base64,${SAMPLE_PNG_BASE64}`,
    );

    expect(steerUserMsg?.role).toBe("user");
    expect(steerUserMsg?.text).toBe("");
    expect(steerUserMsg?.attachments?.[0]?.name).toBe("steer.png");
    expect(steerUserMsg?.attachments?.[0]?.previewUrl).toBe(
      `data:image/png;base64,${SAMPLE_PNG_BASE64}`,
    );
  });

  it("anchors, highlights & resolves image-block, inline image/math, block math & GFM tables (including escaped pipes)", () => {
    const schema = new Schema({
      nodes: {
        doc: { content: "block+" },
        paragraph: { group: "block", content: "inline*" },
        "image-block": {
          group: "block",
          atom: true,
          attrs: {
            src: { default: "" },
            alt: { default: null },
            caption: { default: "" },
            ratio: { default: 1 },
          },
        },
        image: {
          inline: true,
          group: "inline",
          atom: true,
          attrs: {
            src: { default: "" },
            alt: { default: "" },
            title: { default: "" },
          },
        },
        math_inline: {
          inline: true,
          group: "inline",
          atom: true,
          attrs: {
            value: { default: "" },
          },
        },
        text: { group: "inline" },
      },
    });

    const pIntro = schema.node("paragraph", null, [schema.text("前文段落。")]);
    const imgBlock = schema.node("image-block", {
      src: "assets/arch.png",
      alt: "架构图",
      caption: "系统架构",
      ratio: 0.6,
    });
    const pMixed = schema.node("paragraph", null, [
      schema.text("公式 "),
      schema.node("math_inline", { value: "E = mc^2" }),
      schema.text(" 与行内图 "),
      schema.node("image", { src: "assets/logo.png", alt: "Logo", title: "" }),
      schema.text("。"),
    ]);
    const doc = schema.node("doc", null, [pIntro, imgBlock, pMixed]);

    const imgBlockPos = pIntro.nodeSize;
    expect(findEnclosingImageBlock(doc, imgBlockPos)?.pos).toBe(imgBlockPos);
    expect(
      findImageBlocksInRange(doc, imgBlockPos, imgBlockPos + 1).map((x) => x.pos),
    ).toEqual([imgBlockPos]);

    const blockAnchor = buildBlockAnchorFromDoc(doc, imgBlockPos, imgBlock);
    expect(blockAnchor?.exact).toBe('![架构图|0.60](assets/arch.png "系统架构")');

    const resolvedImgRange = resolveCommentRangeInDoc(doc, blockAnchor!);
    expect(resolvedImgRange).toEqual({
      from: imgBlockPos,
      to: imgBlockPos + imgBlock.nodeSize,
    });

    const decos = buildCommentDecorations(
      doc,
      [{ id: "cmt_img", range: resolvedImgRange! }],
      "cmt_img",
    );
    expect(
      decos.some((d) => d.spec?.key === "studio-image-anchor:cmt_img"),
    ).toBe(true);
    const imgNodeDeco = decos.find(
      (d) =>
        (d as unknown as { type?: { attrs?: Record<string, string> } }).type
          ?.attrs?.["data-image-comment-ids"] !== undefined,
    );
    expect(
      (imgNodeDeco as unknown as { type: { attrs: Record<string, string> } })
        .type.attrs,
    ).toMatchObject({
      class: "studio-image-block-comment-highlight is-active",
      "data-image-comment-ids": "cmt_img",
    });

    // Tier 4 & Tier 5 src fallback in both ProseMirror doc & Markdown when ratio/caption changes
    const changedRatioAnchor = {
      ...blockAnchor!,
      exact: '![旧图注|0.85](assets/arch.png "Old")',
    };
    expect(resolveCommentRangeInDoc(doc, changedRatioAnchor)).toEqual({
      from: imgBlockPos,
      to: imgBlockPos + imgBlock.nodeSize,
    });

    const mdWithChangedCaption = [
      "前文段落。",
      "",
      '![新图注|0.85](assets/arch.png "新标题")',
      "",
      "公式 $E = mc^2$ 与行内图 ![Logo](assets/logo.png)。",
    ].join("\n");
    const mdImgFallback = resolveAnchorInMarkdown(
      mdWithChangedCaption,
      blockAnchor!,
    );
    expect(mdImgFallback.status).toBe("attached");
    expect(mdImgFallback.matchedText).toBe(
      '![新图注|0.85](assets/arch.png "新标题")',
    );

    // Inline math_inline + inline image selection round-trip
    const pMixedStart = imgBlockPos + imgBlock.nodeSize;
    const mixedAnchor = buildSelectionAnchorFromDoc(
      doc,
      pMixedStart + 1,
      pMixedStart + pMixed.nodeSize - 1,
    );
    expect(mixedAnchor?.exact).toBe(
      "公式 $E = mc^2$ 与行内图 ![Logo](assets/logo.png)。",
    );
    expect(resolveCommentRangeInDoc(doc, mixedAnchor!)).toEqual({
      from: pMixedStart + 1,
      to: pMixedStart + pMixed.nodeSize - 1,
    });
    expect(
      resolveAnchorInMarkdown(mdWithChangedCaption, mixedAnchor!).status,
    ).toBe("attached");

    // Block math & GFM table + escaped pipe single-pass stripping
    expect(stripMarkdownForAnchorMatch("$$\nE = mc^2\n$$")).toBe("E = mc^2");
    expect(stripMarkdownForAnchorMatch("| a\\|b | c |")).toBe("a|b c");

    const mdBlockMathAndTable = [
      "$$",
      "\\int_0^1 x^2 \\, dx = \\frac{1}{3}",
      "$$",
      "",
      "| 指标 | 数值 |",
      "| --- | --- |",
      "| 延迟 | 12ms |",
    ].join("\n");

    const mathAnchorRes = resolveAnchorInMarkdown(mdBlockMathAndTable, {
      exact: "\\int_0^1 x^2 \\, dx = \\frac{1}{3}",
      approxCharOffset: 0,
    });
    expect(mathAnchorRes.status).toBe("attached");

    const tableRes = resolveAnchorInMarkdown(mdBlockMathAndTable, {
      exact: "指标 数值 延迟 12ms",
      approxCharOffset: 40,
    });
    expect(tableRes.status).toBe("attached");
    expect(tableRes.matchedText).toBe("| 指标 | 数值 |\n| --- | --- |\n| 延迟 | 12ms |");
  });

  it("reads, deduplicates, limits & converts composer clipboard/drop attachments in renderer helper", async () => {
    const plainDrop = {
      types: ["text/plain"],
      items: [],
      files: [],
    } as unknown as DataTransfer;
    expect(hasDraggedFiles(plainDrop)).toBe(false);

    const pngFile = new File([SAMPLE_PNG_BUFFER], "diagram.png", {
      type: "image/png",
    });
    const txtFile = new File(["# Note\nBody"], "note.md", {
      type: "text/markdown",
    });
    const pdfFile = new File(
      [new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0x01])],
      "paper.pdf",
      { type: "application/pdf" },
    );

    const dt = {
      types: ["Files"],
      items: [
        { kind: "file", getAsFile: () => pngFile },
        { kind: "file", getAsFile: () => txtFile },
        { kind: "file", getAsFile: () => pdfFile },
      ],
      files: [pngFile, txtFile, pdfFile],
    } as unknown as DataTransfer;

    expect(hasDraggedFiles(dt)).toBe(true);
    expect(extractFilesFromDataTransfer(dt).map((f) => f.name)).toEqual([
      "diagram.png",
      "note.md",
      "paper.pdf",
    ]);

    const res = await readComposerFiles(
      [pngFile, pngFile, txtFile, pdfFile],
      [],
      (file) => `/tmp/mock/${file.name}`,
    );
    expect(res.error).toBe("");
    // Duplicate pngFile is deduplicated
    expect(res.added).toHaveLength(3);

    const [imgAtt, txtAtt, pdfAtt] = res.added;
    expect(imgAtt?.kind).toBe("image");
    expect(imgAtt?.dataBase64).toBe(SAMPLE_PNG_BASE64);
    expect(imgAtt?.previewUrl).toBe(
      `data:image/png;base64,${SAMPLE_PNG_BASE64}`,
    );
    expect(imgAtt?.localPath).toBe("/tmp/mock/diagram.png");

    expect(txtAtt?.kind).toBe("file");
    expect(txtAtt?.textContent).toBe("# Note\nBody");
    expect(pdfAtt?.kind).toBe("file");
    expect(pdfAtt?.textContent).toBeUndefined();

    const inputs = toAttachmentInputs(res.added);
    expect("previewUrl" in inputs[0]!).toBe(false);
    const views = toAttachmentViews(res.added);
    expect(views[0]?.previewUrl).toBe(imgAtt?.previewUrl);
    expect(formatAttachmentSize(1536)).toBe("1.5 KB");

    // Oversized image check + max attachment count check
    const fakeBigImg = {
      name: "huge.png",
      type: "image/png",
      size: MAX_COMPOSER_IMAGE_BYTES + 1,
    } as unknown as File;
    const bigRes = await readComposerFiles([fakeBigImg], []);
    expect(bigRes.added).toHaveLength(0);
    expect(bigRes.error).toContain("5 MB");

    const fullRes = await readComposerFiles(
      [txtFile],
      Array.from({ length: MAX_COMPOSER_ATTACHMENTS }, (_, i) => ({
        id: `a${i}`,
        kind: "file" as const,
        name: `f${i}.txt`,
        mimeType: "text/plain",
        size: 10,
      })),
    );
    expect(fullRes.added).toHaveLength(0);
    expect(fullRes.error).toContain(`${MAX_COMPOSER_ATTACHMENTS}`);
  });
});
