// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyLocalePreference, resetLocaleState } from "../src/i18n";

vi.mock("../src/utils/clipboard-visuals", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../src/utils/clipboard-visuals")
  >();
  return {
    ...actual,
    rasterizeBlockLatexToPng: vi.fn(async (tex: string) => ({
      dataUrl: `data:image/png;base64,BLOCK_${Buffer.from(tex).toString("base64").slice(0, 8)}`,
      pngBase64: "BLOCK",
      width: 224,
      height: 58,
    })),
    rasterizeInlineLatexToPng: vi.fn(async (tex: string) => ({
      dataUrl: `data:image/png;base64,INLINE_${Buffer.from(tex).toString("base64").slice(0, 8)}`,
      pngBase64: "INLINE",
      width: 28,
      height: 22,
      baselineOffset: 4.5,
    })),
    rasterizeMermaidToPng: vi.fn(async () => ({
      dataUrl: "data:image/png;base64,MERMAID",
      pngBase64: "MERMAID",
      width: 310,
      height: 180,
    })),
  };
});

import PublishModal from "../src/components/PublishModal.vue";
import RailAccountMenu from "../src/components/RailAccountMenu.vue";
import WechatPreviewModal from "../src/components/WechatPreviewModal.vue";
import WechatBundleModal from "../src/components/WechatBundleModal.vue";
import WechatCoverCropper from "../src/components/WechatCoverCropper.vue";
import type { StudioConfigView, StudioSiteEntry } from "../src/types/studio";
import { measureVisibleInkBounds } from "../src/utils/clipboard-visuals";
import { renderStudioPostForWechat } from "../src/utils/wechat-preview";

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

const WECHAT_OPENAPI_SITE: StudioSiteEntry = {
  url: "wechat://wx123456",
  alias: "测试认证号",
  provider: "wechat",
  authType: "wechat-openapi",
  username: "wx123456",
  updatedAt: null,
  features: { posts: true, comments: false, links: false },
  detectedFeatures: { posts: true, comments: false, links: false },
  wechat: {
    authMode: "openapi",
    appId: "wx123456",
    defaultAuthor: "编辑部",
    defaultTheme: "classic",
    autoSyncDraft: true,
    hasSecret: true,
    hasWebSession: false,
  },
};

const BLOG_SITE: StudioSiteEntry = {
  url: "https://blog.example.com",
  alias: "个人博客",
  provider: "blog-studio",
  authType: "cookie",
  username: "admin",
  updatedAt: null,
  features: { posts: true, comments: true, links: true },
  detectedFeatures: { posts: true, comments: true, links: true },
};

describe("WeChat rendering bounds & UI E2E flows", () => {
  beforeEach(() => {
    applyLocalePreference("zh");
  });

  afterEach(() => {
    resetLocaleState();
    document.body.innerHTML = "";
    delete (window as unknown as { studio?: unknown }).studio;
    vi.clearAllMocks();
  });

  it("clips oversized 400em KaTeX stretcher SVGs inside overflow:hidden .hide-tail bounds", () => {
    const katex = document.createElement("span");
    katex.className = "katex";
    katex.getBoundingClientRect = () => makeRect(100, 50, 210, 48);

    const normalLeaf = document.createElement("span");
    normalLeaf.className = "mord";
    normalLeaf.textContent = "df";
    normalLeaf.getBoundingClientRect = () => makeRect(100, 62, 24, 22);

    const fracLine = document.createElement("span");
    fracLine.className = "frac-line";
    fracLine.getBoundingClientRect = () => makeRect(130, 74, 180, 0);

    const hideTail = document.createElement("span");
    hideTail.className = "hide-tail";
    hideTail.getBoundingClientRect = () => makeRect(148, 52, 160, 44);

    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "400em");
    svg.getBoundingClientRect = () => makeRect(148, 52, 6400, 44);
    hideTail.appendChild(svg);

    const mathml = document.createElement("span");
    mathml.className = "katex-mathml";
    mathml.getBoundingClientRect = () => makeRect(100, 50, 9999, 48);

    katex.append(normalLeaf, fracLine, hideTail, mathml);

    const styles = new Map<Element, Record<string, string>>([
      [hideTail, { overflow: "hidden", overflowX: "hidden", overflowY: "hidden" }],
      [fracLine, { borderBottomWidth: "0.8px", borderBottomStyle: "solid" }],
    ]);

    const bounds = measureVisibleInkBounds(
      katex,
      (el) => styles.get(el) ?? {},
    );

    expect(bounds.left).toBe(100);
    expect(bounds.right).toBe(310);
    expect(bounds.width).toBe(210);
    expect(bounds.top).toBe(52);
    expect(bounds.bottom).toBe(96);
    expect(bounds.height).toBe(44);
  });

  it("uses single-site radio selection in PublishModal and embeds WeChat preview, settings, bundle composer, and history tabs", async () => {
    (window as unknown as { studio: Record<string, unknown> }).studio = {
      listWechatBundles: vi.fn().mockResolvedValue({ ok: true, bundles: [] }),
      listWechatTags: vi.fn().mockResolvedValue({ ok: true, tags: [] }),
      getWechatMassStatus: vi.fn(),
    };

    const wrapper = mount(PublishModal, {
      attachTo: document.body,
      props: {
        open: true,
        postTitle: "Welch's t 检验",
        postDocId: "doc_w1",
        postBody: "检验统计量 $t$ 与正文。",
        initialWechatMeta: { theme: "lapis", author: "作者A", footnoteLinks: true },
        sites: [BLOG_SITE, WECHAT_OPENAPI_SITE],
        selectedSiteUrls: [BLOG_SITE.url, WECHAT_OPENAPI_SITE.url],
        siteBindings: [],
        posts: [
          {
            key: "doc_w1",
            docId: "doc_w1",
            siteUrl: null,
            targetSites: [WECHAT_OPENAPI_SITE.url],
            siteBindings: [],
            slug: "welch",
            title: "Welch's t 检验",
            summary: "",
            body: "检验统计量 $t$ 与正文。",
            status: "draft",
            tags: [],
            publishedAt: null,
            updatedAt: "2026-12-26T00:00:00.000Z",
            translationStatus: "missing",
            publicPath: "",
            localFilePath: "/tmp/welch.md",
            localFilename: "welch.md",
            syncState: "local-only",
          },
        ],
        hasPost: true,
        currentStatus: "draft",
        currentPublishedAt: null,
        hasUnpublishedDraft: false,
        submitting: false,
        results: null,
      },
    });
    await flushPromises();

    // 1. Single-site radio buttons (no checkboxes); modal already uses stable split layout when WeChat exists
    const radios = wrapper.findAll('.publish-site-row input[type="radio"]');
    expect(radios).toHaveLength(2);
    expect(wrapper.findAll('.publish-site-row input[type="checkbox"]')).toHaveLength(0);
    expect((radios[0]!.element as HTMLInputElement).checked).toBe(true);
    expect((radios[1]!.element as HTMLInputElement).checked).toBe(false);
    expect(wrapper.find(".publish-modal-card").classes()).toContain("is-split-layout");
    expect(wrapper.text()).not.toContain("（仅博客站点生效）");
    expect(wrapper.text()).not.toContain("API 今日剩余额度");
    expect(wrapper.find(".wechat-phone-frame").exists()).toBe(false);

    // Submitting Blog emits only [BLOG_SITE.url]
    await wrapper.find("form").trigger("submit");
    expect(wrapper.emitted("submit")?.[0]?.[0]).toMatchObject({
      siteUrls: [BLOG_SITE.url],
      status: "published",
    });

    // 2. Selecting WeChat keeps the exact same split layout (zero geometry jump) with 2 tabs + inline preview/settings
    await radios[1]!.setValue(true);
    await flushPromises();
    expect(wrapper.find(".publish-modal-card").classes()).toContain("is-split-layout");
    expect(wrapper.findAll('[role="tab"]').map((b) => b.text().trim())).toEqual([
      "单篇发布",
      "多图文编排",
    ]);
    expect(wrapper.text()).not.toContain("发刊记录与数据");
    expect(wrapper.text()).not.toContain("DataCube");
    expect(wrapper.find(".wechat-phone-frame").exists()).toBe(true);
    expect(wrapper.text()).toContain("直接发表");
    expect(wrapper.text()).toContain("群发推送");

    // Default mode is freepublish and submits only [WECHAT_OPENAPI_SITE.url]
    await wrapper.find("form.publish-wechat-form").trigger("submit");
    expect(wrapper.emitted("submit")?.[1]?.[0]).toMatchObject({
      siteUrls: [WECHAT_OPENAPI_SITE.url],
      wechatPublishMode: "freepublish",
      wechatSendIgnoreReprint: false,
    });

    // Mass-send mode requires explicit confirmation checkbox
    const massBtn = wrapper
      .findAll(".publish-wechat-form button")
      .find((b) => b.text().trim() === "群发推送");
    await massBtn!.trigger("click");
    const submitBtn = wrapper.find('.publish-wechat-form button[type="submit"]');
    expect(submitBtn.classes()).toContain("btn-danger");
    expect((submitBtn.element as HTMLButtonElement).disabled).toBe(true);

    const massConfirmCheckbox = wrapper
      .findAll('.publish-wechat-form input[type="checkbox"]')
      .find((c) => c.element.parentElement?.textContent?.includes("同意立即群发"));
    await massConfirmCheckbox!.setValue(true);
    expect((submitBtn.element as HTMLButtonElement).disabled).toBe(false);

    await wrapper.find("form.publish-wechat-form").trigger("submit");
    expect(wrapper.emitted("submit")?.[2]?.[0]).toMatchObject({
      siteUrls: [WECHAT_OPENAPI_SITE.url],
      wechatPublishMode: "mass",
    });

    // 3. Clicking 多图文编排 renders embedded WechatBundleModal without history/stats UI
    const bundleTab = wrapper
      .findAll('[role="tab"]')
      .find((b) => b.text().trim() === "多图文编排");
    await bundleTab!.trigger("click");
    await flushPromises();
    expect(wrapper.find(".wechat-bundle-embedded").exists()).toBe(true);
    expect(wrapper.find(".wechat-bundle-account-select").exists()).toBe(false);
    expect(wrapper.find(".wechat-bundle-history").exists()).toBe(false);
    expect(wrapper.find(".wechat-stats-table").exists()).toBe(false);

    wrapper.unmount();
  });

  it("renders preview content cleanly in WechatPreviewModal and auto-saves & triggers draft sync/publish", async () => {
    const wrapper = mount(WechatPreviewModal, {
      attachTo: document.body,
      props: {
        open: true,
        title: "Welch's t 检验",
        body: [
          "## 文枢学术Skill\\&Cli上线",
          "",
          "检验统计量 $t$、合并标准差 $s_p$ 与样本均值 $\\bar{X}_1$。",
          "",
          "$$",
          "df = \\frac{\\left(\\frac{s_1^2}{n_1} + \\frac{s_2^2}{n_2}\\right)^2}{\\frac{(s_1^2/n_1)^2}{n_1-1} + \\frac{(s_2^2/n_2)^2}{n_2-1}}",
          "$$",
        ].join("\n"),
        wechatSites: [WECHAT_OPENAPI_SITE],
        siteBindings: [
          {
            siteUrl: WECHAT_OPENAPI_SITE.url,
            siteAlias: "测试认证号",
            siteName: "测试认证号",
            postId: "draft_media_1",
            slug: "welch",
            status: "draft",
            publishedAt: null,
            updatedAt: "2026-12-16T00:00:00.000Z",
            publicPath: "",
            hasDraft: false,
            draftUpdatedAt: null,
            syncState: "synced",
          },
        ],
        hasWechatSites: true,
        fromPublishModal: false,
      },
    });
    await flushPromises();

    const modalEl = document.body.querySelector(".wechat-preview-modal-card");
    expect(modalEl).toBeTruthy();
    const contentEl = modalEl!.querySelector(".wechat-article-content")!;
    const html = contentEl.innerHTML;

    // 1. No literal `\&` in heading
    expect(contentEl.textContent).toContain("文枢学术Skill&Cli上线");
    expect(contentEl.textContent).not.toContain("\\&");
    // 2. Simple inline `$t$` / `$s_p$` rendered as native serif HTML (not raw `<code>` fallback)
    expect(html).toContain('data-blog-studio-math="inline-html"');
    expect(html).not.toContain("<code");
    // 3. Complex inline `$\bar{X}_1$` rasterized with exact width & baseline alignment
    expect(html).toContain('data-blog-studio-math="inline"');
    expect(html).toContain('width="28"');
    expect(html).toContain("vertical-align:-4.5px");
    // 4. Block formula rasterized with exact 1:1 width
    expect(html).toContain('data-blog-studio-math="block"');
    expect(html).toContain('width="224"');
    // 5. Draft status pill shown inside settings panel; actions docked in right column without redundant hint
    expect(modalEl!.textContent).toContain("已关联草稿箱 · 修改自动同步");
    expect(modalEl!.querySelector(".wechat-preview-settings .wechat-preview-footer")).toBeTruthy();
    expect(modalEl!.textContent).not.toContain("样式与设置自动保存");

    // Switching theme emits `update:wechatMeta`
    const warmBtn = Array.from(modalEl!.querySelectorAll(".wechat-theme-chip")).find(
      (b) => b.textContent?.includes("暖纸书摘"),
    ) as HTMLButtonElement;
    warmBtn.click();
    await flushPromises();
    expect(wrapper.emitted("update:wechatMeta")?.[0]?.[0]).toMatchObject({
      theme: "warm",
    });

    // Updating author & flushing on sync-draft passes updated meta
    const authorInput = modalEl!.querySelector(
      'input[maxlength="16"]',
    ) as HTMLInputElement;
    authorInput.value = "新作者";
    authorInput.dispatchEvent(new Event("input"));
    const syncBtn = Array.from(modalEl!.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("更新草稿箱"),
    ) as HTMLButtonElement;
    syncBtn.click();
    await flushPromises();

    expect(wrapper.emitted("sync-draft")?.[0]?.[0]).toEqual({
      siteUrl: WECHAT_OPENAPI_SITE.url,
      wechatMeta: expect.objectContaining({
        author: "新作者",
        theme: "warm",
      }),
    });

    const pubBtn = Array.from(modalEl!.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("去发布…"),
    ) as HTMLButtonElement;
    pubBtn.click();
    await flushPromises();
    expect(wrapper.emitted("open-publish")?.[0]?.[0]).toMatchObject({
      author: "新作者",
      theme: "warm",
    });

    wrapper.unmount();
  });

  it("omits quota UI from RailAccountMenu WeChat settings drawer", async () => {
    const getWechatQuota = vi.fn();
    (window as unknown as { studio: Record<string, unknown> }).studio = {
      testConnection: vi.fn().mockResolvedValue({
        ok: true,
        baseUrl: WECHAT_OPENAPI_SITE.url,
        authType: "wechat-openapi",
        postCount: 2,
        features: WECHAT_OPENAPI_SITE.features,
      }),
      getInstallStatus: vi.fn().mockResolvedValue(null),
      getWechatQuota,
    };

    const config: StudioConfigView = {
      configPath: "/tmp/config.json",
      features: { posts: true, comments: true, links: true },
      sites: [WECHAT_OPENAPI_SITE],
      bridge: { running: false, bridgeFilePath: "" },
    };

    const wrapper = mount(RailAccountMenu, {
      props: { config, theme: "light", pinned: true },
    });
    await flushPromises();

    const settingsBtn = wrapper
      .findAll("button")
      .find((b) => b.text().trim() === "默认设置");
    expect(settingsBtn).toBeTruthy();
    await settingsBtn!.trigger("click");
    await flushPromises();

    expect(wrapper.find(".rail-wechat-settings").exists()).toBe(true);
    expect(wrapper.find(".rail-wechat-quota").exists()).toBe(false);
    expect(wrapper.text()).not.toContain("剩余额度");
    expect(getWechatQuota).not.toHaveBeenCalled();

    wrapper.unmount();
  });

  it("formats author-suppressed and multi-key Pandoc citations in renderStudioPostForWechat", async () => {
    const bib = [
      "@article{braun_using_2006,",
      "  title = {Using thematic analysis in psychology},",
      "  author = {Braun, Virginia and Clarke, Victoria},",
      "  year = {2006},",
      "  journal = {Qualitative Research in Psychology}",
      "}",
      "@book{braun_thematic_2021,",
      "  title = {Thematic Analysis: A Practical Guide},",
      "  author = {Braun, Virginia and Clarke, Victoria},",
      "  year = {2021},",
      "  publisher = {SAGE}",
      "}",
    ].join("\n");

    const rendered = await renderStudioPostForWechat({
      title: "RTA Test",
      body: "Braun 与 Clarke [-@braun_thematic_2021] 回顾框架 [-@braun_using_2006; -@braun_thematic_2021]。",
      bibliography: bib,
      citationStyle: "apa",
      theme: "lapis",
      inlineLocalImages: false,
    });

    expect(rendered.html).toContain("(2021)");
    expect(rendered.html).toContain("(2006, 2021)");
    expect(rendered.html).not.toContain("[-@braun_thematic_2021]");
    expect(rendered.html).toContain("参考文献");
    expect(rendered.html).toContain("Braun");
  });

  it("supports multi-article bundle composition, reordering, preview, and cover cropping", async () => {
    const pushWechatBundle = vi.fn().mockResolvedValue({
      ok: true,
      bundle: {
        bundleId: "bundle_ui_1",
        siteUrl: WECHAT_OPENAPI_SITE.url,
        status: "draft",
        remoteMediaId: "media_ui_1",
        items: [
          { slotIndex: 0, docId: "doc_b", remoteTitle: "第二篇" },
          { slotIndex: 1, docId: "doc_a", remoteTitle: "第一篇" },
        ],
        createdAt: "2026-12-26T00:00:00.000Z",
        updatedAt: "2026-12-26T00:00:00.000Z",
      },
      wechatPublish: { mode: "draft", mediaId: "media_ui_1", articleCount: 2 },
    });
    const previewWechatDraft = vi.fn().mockResolvedValue({ ok: true, msgId: "1", target: "wx_dev" });
    const listWechatTags = vi.fn().mockResolvedValue({
      ok: true,
      tags: [{ id: 10, name: "读者群", count: 25 }],
    });
    const listWechatBundles = vi.fn().mockResolvedValue({
      ok: true,
      bundles: [],
    });

    (window as unknown as { studio: Record<string, unknown> }).studio = {
      pushWechatBundle,
      previewWechatDraft,
      listWechatTags,
      listWechatBundles,
      listWechatImageMaterials: vi.fn().mockResolvedValue({ ok: true, totalCount: 0, itemCount: 0, items: [] }),
    };

    const samplePosts: any[] = [
      {
        key: "doc_a",
        docId: "doc_a",
        siteUrl: null,
        targetSites: [WECHAT_OPENAPI_SITE.url],
        siteBindings: [],
        slug: "post-a",
        title: "第一篇",
        summary: "",
        body: "正文 A",
        status: "draft",
        tags: [],
        publishedAt: null,
        updatedAt: "2026-12-26T00:00:00.000Z",
        translationStatus: "missing",
        publicPath: "",
        localFilePath: "/tmp/a.md",
        localFilename: "a.md",
        syncState: "local-only",
      },
      {
        key: "doc_b",
        docId: "doc_b",
        siteUrl: null,
        targetSites: [WECHAT_OPENAPI_SITE.url],
        siteBindings: [],
        slug: "post-b",
        title: "第二篇",
        summary: "",
        body: "正文 B",
        status: "draft",
        tags: [],
        publishedAt: null,
        updatedAt: "2026-12-26T00:00:00.000Z",
        translationStatus: "missing",
        publicPath: "",
        localFilePath: "/tmp/b.md",
        localFilename: "b.md",
        syncState: "local-only",
      },
    ];

    const wrapper = mount(WechatBundleModal, {
      attachTo: document.body,
      props: {
        open: true,
        wechatSites: [WECHAT_OPENAPI_SITE],
        posts: samplePosts,
        initialDocId: "doc_a",
      },
    });
    await flushPromises();

    // Add second post
    const modalEl = document.body.querySelector(".wechat-bundle-modal-card")!;
    const addButtons = Array.from(
      modalEl.querySelectorAll(".wechat-bundle-picker-row button"),
    ) as HTMLButtonElement[];
    addButtons[1].click();
    await flushPromises();

    // Reorder second post up to slot 0
    const moveUpBtns = Array.from(
      modalEl.querySelectorAll('button[aria-label="上移"]'),
    ) as HTMLButtonElement[];
    moveUpBtns[1].click();
    await flushPromises();

    // Sync draft
    const syncBtn = Array.from(modalEl.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("同步多图文草稿箱"),
    ) as HTMLButtonElement;
    syncBtn.click();
    await flushPromises();
    expect(pushWechatBundle).toHaveBeenCalledTimes(1);
    expect(pushWechatBundle.mock.calls[0][0].items.map((i: any) => i.docId)).toEqual([
      "doc_b",
      "doc_a",
    ]);

    // Mobile preview
    const previewInput = modalEl.querySelector(
      'input[placeholder="接收微信号"]',
    ) as HTMLInputElement;
    previewInput.value = "wx_dev";
    previewInput.dispatchEvent(new Event("input"));
    await flushPromises();
    const previewBtn = Array.from(modalEl.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("发送预览"),
    ) as HTMLButtonElement;
    previewBtn.click();
    await flushPromises();
    expect(previewWechatDraft).toHaveBeenCalledWith({
      siteUrl: WECHAT_OPENAPI_SITE.url,
      mediaId: "media_ui_1",
      wxname: "wx_dev",
      saveDefaultWxname: true,
    });
    expect(modalEl.querySelector(".wechat-bundle-history")).toBeNull();
    expect(modalEl.querySelector(".wechat-stats-table")).toBeNull();
    expect(modalEl.textContent).not.toContain("发刊记录与数据");
    wrapper.unmount();

    // Cropper reset emits centered normalized coordinates
    const cropper = mount(WechatCoverCropper, {
      props: {
        imageUrl: "data:image/png;base64,AAAA",
      },
    });
    const resetBtn = cropper.findAll("button").find((b) =>
      b.text().includes("居中重置"),
    );
    await resetBtn!.trigger("click");
    expect(cropper.emitted("update:crop235_1")?.[0]?.[0]).toMatch(/^\d/);
    cropper.unmount();
  });

  it("lists only unsent posts targeting the selected WeChat account and hydrates metadataOnly remote drafts", async () => {
    const getPost = vi.fn().mockResolvedValue({
      id: "draft_remote_1",
      title: "远端本号草稿",
      summary: "摘要",
      body: "拉取后的完整正文",
      wechatMeta: {},
    });
    (window as unknown as { studio: Record<string, unknown> }).studio = {
      listWechatBundles: vi.fn().mockResolvedValue({ ok: true, bundles: [] }),
      listWechatTags: vi.fn().mockResolvedValue({ ok: true, tags: [] }),
      getPost,
    };

    const wxUrl = WECHAT_OPENAPI_SITE.url;
    const otherWxUrl = "wechat://gh_other_account";
    const mkPost = (overrides: Record<string, unknown>): any => ({
      key: String(overrides.key),
      docId: overrides.docId ?? null,
      siteUrl: overrides.siteUrl ?? null,
      targetSites: overrides.targetSites ?? [],
      siteBindings: overrides.siteBindings ?? [],
      slug: String(overrides.key),
      title: String(overrides.title),
      summary: "",
      body: overrides.body ?? "正文",
      status: overrides.status ?? "draft",
      tags: [],
      publishedAt: null,
      updatedAt: "2026-12-26T00:00:00.000Z",
      translationStatus: "missing",
      publicPath: "",
      localFilePath: overrides.localFilePath ?? null,
      localFilename: null,
      syncState: overrides.syncState ?? "local-only",
      metadataOnly: Boolean(overrides.metadataOnly),
    });

    const posts = [
      mkPost({
        key: "wx_pub",
        docId: "d_wx_pub",
        localFilePath: "/tmp/wx-pub.md",
        title: "本号已发文章",
        status: "published",
        targetSites: [wxUrl],
        siteBindings: [
          {
            siteUrl: wxUrl,
            postId: "pub:art_1",
            status: "published",
            remoteKind: "published",
          },
        ],
      }),
      mkPost({
        key: "blog_only",
        docId: "d_blog_only",
        localFilePath: "/tmp/blog-only.md",
        title: "未选本号的博客文章",
        status: "published",
        targetSites: ["https://blog.example.com"],
        siteBindings: [
          {
            siteUrl: "https://blog.example.com",
            postId: "p1",
            status: "published",
          },
        ],
      }),
      mkPost({
        key: "unbound_local",
        docId: "d_unbound",
        localFilePath: "/tmp/unbound.md",
        title: "未选本号的本地草稿",
        status: "draft",
      }),
      mkPost({
        key: "targeted_unsynced",
        docId: "d_target_unsynced",
        localFilePath: "/tmp/target-unsynced.md",
        title: "已选本号待同步",
        status: "published",
        targetSites: ["https://blog.example.com", wxUrl],
        siteBindings: [
          {
            siteUrl: "https://blog.example.com",
            postId: "p2",
            status: "published",
          },
        ],
      }),
      mkPost({
        key: "other_wx_remote",
        id: "draft_other",
        siteUrl: otherWxUrl,
        title: "其他公众号草稿",
        status: "draft",
        syncState: "remote-only",
      }),
      {
        ...mkPost({
          key: "wx_remote_draft",
          siteUrl: wxUrl,
          title: "远端本号草稿",
          status: "draft",
          body: "",
          syncState: "remote-only",
          metadataOnly: true,
        }),
        id: "draft_remote_1",
      },
    ];

    const wrapper = mount(WechatBundleModal, {
      attachTo: document.body,
      props: {
        open: true,
        wechatSites: [WECHAT_OPENAPI_SITE],
        posts,
      },
    });
    await flushPromises();

    const modalEl = document.body.querySelector(".wechat-bundle-modal-card")!;
    expect(modalEl.textContent).not.toContain("显示本号已发");
    const rows = Array.from(
      modalEl.querySelectorAll(".wechat-bundle-picker-row"),
    ).map((el) => el.textContent?.trim() ?? "");

    expect(rows.length).toBe(2);
    expect(rows[0]).toContain("远端本号草稿");
    expect(rows[0]).toContain("本号草稿");
    expect(rows[1]).toContain("已选本号待同步");
    expect(rows[1]).toContain("待同步");
    expect(rows.some((r) => r.includes("本号已发文章"))).toBe(false);
    expect(rows.some((r) => r.includes("未选本号的博客文章"))).toBe(false);
    expect(rows.some((r) => r.includes("未选本号的本地草稿"))).toBe(false);
    expect(rows.some((r) => r.includes("其他公众号草稿"))).toBe(false);

    // Click + on metadataOnly remote draft -> hydrates body & prevents duplicate add
    const firstAddBtn = modalEl.querySelector(
      ".wechat-bundle-picker-row button",
    ) as HTMLButtonElement;
    firstAddBtn.click();
    await flushPromises();
    expect(getPost).toHaveBeenCalledWith({
      siteUrl: wxUrl,
      id: "draft_remote_1",
    });
    expect(firstAddBtn.disabled).toBe(true);
    expect(firstAddBtn.textContent?.trim()).toBe("已加入");

    wrapper.unmount();
  });

  it("resets composer on account switch & publish, hydrates remote/failed bundles, previews material covers, refreshes mass status, and blocks over-limit HTML", async () => {
    const secondSite: StudioSiteEntry = {
      ...WECHAT_OPENAPI_SITE,
      url: "wechat://wx999999",
      alias: "第二个公众号",
      username: "wx999999",
      wechat: { ...WECHAT_OPENAPI_SITE.wechat!, appId: "wx999999" },
    };

    const listWechatBundles = vi.fn(async (siteUrl: string) => ({
      ok: true,
      bundles:
        siteUrl === WECHAT_OPENAPI_SITE.url
          ? [
              {
                bundleId: "b_mass_1",
                siteUrl,
                label: "群发记录1",
                status: "mass-sending",
                msgId: "msg_refresh_1",
                items: [{ slotIndex: 0, docId: "d1", remoteTitle: "群发头条" }],
                createdAt: "2026-12-26T00:00:00.000Z",
                updatedAt: "2026-12-26T00:00:00.000Z",
              },
              {
                bundleId: "remote:m_disc",
                siteUrl,
                status: "draft",
                remoteMediaId: "m_disc",
                remoteDiscovered: true,
                items: [
                  { slotIndex: 0, docId: null, remoteTitle: "远端头条" },
                  { slotIndex: 1, docId: null, remoteTitle: "远端次条" },
                ],
                createdAt: "2026-12-26T00:00:00.000Z",
                updatedAt: "2026-12-26T00:00:00.000Z",
              },
              {
                bundleId: "b_failed_1",
                siteUrl,
                label: "失败记录1",
                status: "freepublish-failed",
                remoteMediaId: "m_fail",
                items: [
                  {
                    slotIndex: 0,
                    docId: null,
                    remoteTitle: "失败头条",
                    failReason: "原创校验失败",
                  },
                ],
                createdAt: "2026-12-26T00:00:00.000Z",
                updatedAt: "2026-12-26T00:00:00.000Z",
              },
            ]
          : [],
    }));
    const listWechatTags = vi.fn(async (siteUrl: string) => ({
      ok: true,
      tags:
        siteUrl === secondSite.url
          ? [{ id: 202, name: "二号粉丝", count: 5 }]
          : [{ id: 101, name: "一号粉丝", count: 3 }],
    }));
    const getPost = vi.fn(async ({ id }: { siteUrl: string; id: string }) => ({
      id,
      title: `已拉取-${id}`,
      summary: "",
      body: `完整正文-${id}`,
      wechatMeta: {},
    }));
    const pushWechatBundle = vi.fn(async () => ({
      ok: true,
      bundle: {
        bundleId: "b_pub_done",
        siteUrl: WECHAT_OPENAPI_SITE.url,
        status: "published",
        remoteMediaId: "m_pub_done",
        items: [{ slotIndex: 0, docId: "doc_1", remoteTitle: "第一篇" }],
        createdAt: "2026-12-26T00:00:00.000Z",
        updatedAt: "2026-12-26T00:00:00.000Z",
      },
      wechatPublish: { mode: "freepublish", publishId: "p1", publishState: "published" },
    }));
    const listWechatImageMaterials = vi.fn(async () => ({
      ok: true,
      totalCount: 1,
      itemCount: 1,
      items: [
        {
          mediaId: "mat_cover_77",
          name: "封面图.png",
          url: "https://mmbiz.qpic.cn/mat_cover_77.png",
          updatedAt: "2026-12-26T00:00:00.000Z",
        },
      ],
    }));
    const saveWechatPostMeta = vi.fn().mockResolvedValue({ ok: true });

    (window as unknown as { studio: Record<string, unknown> }).studio = {
      listWechatBundles,
      listWechatTags,
      getPost,
      pushWechatBundle,
      listWechatImageMaterials,
      saveWechatPostMeta,
    };

    const posts: any[] = [
      {
        key: "doc_1",
        docId: "doc_1",
        siteUrl: null,
        targetSites: [WECHAT_OPENAPI_SITE.url],
        siteBindings: [],
        slug: "p1",
        title: "第一篇",
        summary: "",
        body: "正常正文",
        status: "draft",
        tags: [],
        publishedAt: null,
        updatedAt: "2026-12-26T00:00:00.000Z",
        translationStatus: "missing",
        publicPath: "",
        localFilePath: "/tmp/p1.md",
        localFilename: "p1.md",
        syncState: "local-only",
      },
      {
        key: "doc_over",
        docId: "doc_over",
        siteUrl: null,
        targetSites: [WECHAT_OPENAPI_SITE.url],
        siteBindings: [],
        slug: "over",
        title: "超限长文",
        summary: "",
        body: "甲".repeat(20_500),
        status: "draft",
        tags: [],
        publishedAt: null,
        updatedAt: "2026-12-26T00:00:00.000Z",
        translationStatus: "missing",
        publicPath: "",
        localFilePath: "/tmp/over.md",
        localFilename: "over.md",
        syncState: "local-only",
      },
    ];

    const wrapper = mount(WechatBundleModal, {
      attachTo: document.body,
      props: {
        open: true,
        wechatSites: [WECHAT_OPENAPI_SITE, secondSite],
        posts,
        initialSiteUrl: WECHAT_OPENAPI_SITE.url,
        initialDocId: "doc_1",
      },
    });
    await flushPromises();

    const modalEl = document.body.querySelector(".wechat-bundle-modal-card")!;

    // 1. Pick permanent material cover -> previews mat.url while saving wechat-media://
    const matBtn = Array.from(modalEl.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("从素材库选择"),
    ) as HTMLButtonElement;
    matBtn.click();
    await flushPromises();
    const matItem = modalEl.querySelector(".wechat-material-item") as HTMLButtonElement;
    matItem.click();
    await flushPromises();
    expect(saveWechatPostMeta).toHaveBeenCalledWith(
      expect.objectContaining({
        docId: "doc_1",
        wechatMeta: expect.objectContaining({
          coverImage: "wechat-media://mat_cover_77",
        }),
      }),
    );
    const heroImg = modalEl.querySelector(".wechat-bundle-hero img") as HTMLImageElement | null;
    expect(heroImg?.getAttribute("src")).toBe("https://mmbiz.qpic.cn/mat_cover_77.png");

    // 2. Over-limit HTML blocks syncDraft and submitPublish
    const overRowBtn = Array.from(modalEl.querySelectorAll(".wechat-bundle-picker-row"))
      .find((r) => r.textContent?.includes("超限长文"))
      ?.querySelector("button") as HTMLButtonElement;
    overRowBtn.click();
    await flushPromises();
    const syncBtn = Array.from(modalEl.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("同步多图文草稿箱"),
    ) as HTMLButtonElement;
    syncBtn.click();
    await flushPromises();
    expect(pushWechatBundle).not.toHaveBeenCalled();
    expect(wrapper.emitted("toast")?.some((e) => String(e[0]).includes("第 2 篇") && e[1] === "error")).toBe(true);

    // Remove over-limit slot so publish succeeds
    const removeBtns = Array.from(modalEl.querySelectorAll('button[aria-label="移除"]')) as HTMLButtonElement[];
    removeBtns[1].click();
    await flushPromises();

    // 3. submitPublish resets composer slots and emits updated without switching to a history tab
    const pubBtn = Array.from(modalEl.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("直接发表全部 1 篇"),
    ) as HTMLButtonElement;
    pubBtn.click();
    await flushPromises();
    expect(pushWechatBundle).toHaveBeenCalledTimes(1);
    expect(wrapper.emitted("updated")).toBeTruthy();
    expect(modalEl.textContent).toContain("请从右侧添加 1–8 篇文章进行编排");
    expect(modalEl.querySelector(".wechat-bundle-history")).toBeNull();

    // 4. Draft loader select lists only editable drafts (remote:m_disc & b_failed_1, not b_mass_1)
    const draftSelect = modalEl.querySelector(
      ".wechat-bundle-draft-select",
    ) as HTMLSelectElement;
    expect(draftSelect).toBeTruthy();
    const draftOptions = Array.from(draftSelect.options).map((o) => o.value);
    expect(draftOptions).toEqual(["", "remote:m_disc", "b_failed_1"]);

    // 5. Selecting remoteDiscovered 2-article draft hydrates both slots via getPost
    draftSelect.value = "remote:m_disc";
    draftSelect.dispatchEvent(new Event("change"));
    await flushPromises();
    expect(getPost).toHaveBeenCalledWith({ siteUrl: WECHAT_OPENAPI_SITE.url, id: "draft:m_disc#0" });
    expect(getPost).toHaveBeenCalledWith({ siteUrl: WECHAT_OPENAPI_SITE.url, id: "draft:m_disc#1" });
    expect(modalEl.textContent).toContain("已拉取-draft:m_disc#0");
    expect(modalEl.textContent).toContain("已拉取-draft:m_disc#1");

    // 6. Switching account resets composer slots, media_id, and reloads second account's tags & bundles
    const accountSelect = modalEl.querySelector(".wechat-bundle-account-select select") as HTMLSelectElement;
    accountSelect.value = secondSite.url;
    accountSelect.dispatchEvent(new Event("change"));
    await flushPromises();
    expect(modalEl.textContent).not.toContain("media_id: m_disc");
    expect(modalEl.textContent).toContain("请从右侧添加 1–8 篇文章进行编排");
    expect(listWechatBundles).toHaveBeenLastCalledWith(secondSite.url);
    expect(listWechatTags).toHaveBeenLastCalledWith(secondSite.url);

    wrapper.unmount();
  });

  it("prefers unpublished blog site by default and marks republish/draft-copy actions explicitly when selecting a published WeChat site", async () => {
    const publishedWxBinding = {
      siteUrl: WECHAT_OPENAPI_SITE.url,
      siteAlias: "测试认证号",
      siteName: "测试认证号",
      postId: "pub:art_1",
      slug: "post-1",
      status: "published" as const,
      publishedAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
      publicPath: "https://mp.weixin.qq.com/s/art_1",
      hasDraft: false,
      draftUpdatedAt: null,
      syncState: "synced" as const,
      remoteKind: "published" as const,
    };

    // 1. Blog + already-published WeChat: defaults to blog site
    const multiModal = mount(PublishModal, {
      attachTo: document.body,
      props: {
        open: true,
        postTitle: "已发双端文章",
        postBody: "正文内容。",
        sites: [BLOG_SITE, WECHAT_OPENAPI_SITE],
        selectedSiteUrls: [BLOG_SITE.url, WECHAT_OPENAPI_SITE.url],
        siteBindings: [
          {
            siteUrl: BLOG_SITE.url,
            siteAlias: "个人博客",
            siteName: "个人博客",
            postId: "blog_1",
            slug: "post-1",
            status: "published",
            publishedAt: "2026-12-20T00:00:00.000Z",
            updatedAt: "2026-12-20T00:00:00.000Z",
            publicPath: "/posts/post-1",
            hasDraft: true,
            draftUpdatedAt: "2026-12-21T00:00:00.000Z",
            syncState: "modified",
          },
          publishedWxBinding,
        ],
        hasPost: true,
        currentStatus: "published",
        currentPublishedAt: "2026-12-20T00:00:00.000Z",
        hasUnpublishedDraft: true,
        submitting: false,
        results: null,
      },
    });
    await flushPromises();
    const radios = multiModal.findAll('.publish-site-row input[type="radio"]');
    expect((radios[0]!.element as HTMLInputElement).checked).toBe(true);
    expect((radios[1]!.element as HTMLInputElement).checked).toBe(false);
    expect(multiModal.text()).toContain("重新发表（新建）");
    expect(multiModal.text()).not.toContain("微信不支持修改已发正文");

    // Explicitly selecting WeChat radio shows inline preview + immutable pill + draft copy + republish warning
    await radios[1]!.setValue(true);
    await flushPromises();
    expect(multiModal.text()).toContain("已发表 · 正文不可原地修改");
    expect(multiModal.text()).toContain("新建草稿副本");
    expect(multiModal.text()).toContain("微信不支持修改已发正文");
    const massBtn = multiModal
      .findAll(".publish-wechat-form button")
      .find((b) => b.text().trim() === "群发推送");
    await massBtn!.trigger("click");
    expect(multiModal.text()).toContain("重新群发（新建）");
    multiModal.unmount();

    // 2. WeChat-only already-published post selects the only authed site and shows republish warning + bundle tab (no history tab)
    const wxOnlyModal = mount(PublishModal, {
      attachTo: document.body,
      props: {
        open: true,
        postTitle: "仅公众号已发文章",
        postBody: "正文内容。",
        sites: [WECHAT_OPENAPI_SITE],
        selectedSiteUrls: [WECHAT_OPENAPI_SITE.url],
        siteBindings: [publishedWxBinding],
        hasPost: true,
        currentStatus: "published",
        currentPublishedAt: "2026-12-20T00:00:00.000Z",
        hasUnpublishedDraft: false,
        submitting: false,
        results: null,
      },
    });
    await flushPromises();
    const onlyRadio = wxOnlyModal.find('.publish-site-row input[type="radio"]');
    expect((onlyRadio.element as HTMLInputElement).checked).toBe(true);
    expect(wxOnlyModal.text()).toContain("微信不支持修改已发正文");
    expect(wxOnlyModal.text()).toContain("多图文编排");
    expect(wxOnlyModal.text()).not.toContain("发刊记录与数据");
    wxOnlyModal.unmount();

    // 3. Standalone WechatPreviewModal still works when mounted directly
    const previewModal = mount(WechatPreviewModal, {
      attachTo: document.body,
      props: {
        open: true,
        title: "已发文章",
        body: "正文内容。",
        wechatSites: [WECHAT_OPENAPI_SITE],
        siteBindings: [publishedWxBinding],
        hasWechatSites: true,
      },
    });
    await flushPromises();
    const previewEl = document.body.querySelector(".wechat-preview-modal-card")!;
    expect(previewEl.textContent).toContain("已发表 · 正文不可原地修改");
    expect(previewEl.textContent).toContain("新建草稿副本");
    expect(previewEl.querySelector('input[placeholder="接收微信号"]')).toBeNull();
    previewModal.unmount();
  });

  it("guards tag race conditions, updates unset site defaults, flushes debounced meta on tab switch, and locks PublishModal while busy", async () => {
    const wxA: StudioSiteEntry = {
      ...WECHAT_OPENAPI_SITE,
      url: "wechat://wx_a",
      alias: "公众号 A",
      username: "wx_a",
      wechat: {
        ...WECHAT_OPENAPI_SITE.wechat!,
        appId: "wx_a",
        defaultAuthor: "编辑 A",
        defaultTheme: "classic",
      },
    };
    const wxB: StudioSiteEntry = {
      ...WECHAT_OPENAPI_SITE,
      url: "wechat://wx_b",
      alias: "公众号 B",
      username: "wx_b",
      wechat: {
        ...WECHAT_OPENAPI_SITE.wechat!,
        appId: "wx_b",
        defaultAuthor: "编辑 B",
        defaultTheme: "warm",
      },
    };

    let resolveTagsA!: (val: { ok: true; tags: Array<{ id: number; name: string; count: number }> }) => void;
    const tagsAPromise = new Promise<{ ok: true; tags: Array<{ id: number; name: string; count: number }> }>((res) => {
      resolveTagsA = res;
    });
    const listWechatTags = vi.fn((siteUrl: string) =>
      siteUrl === wxA.url
        ? tagsAPromise
        : Promise.resolve({ ok: true, tags: [{ id: 2, name: "B 粉丝", count: 8 }] }),
    );

    let resolveBundlePush!: (val: { ok: true; bundle: any; wechatPublish: any }) => void;
    const bundlePushPromise = new Promise<{ ok: true; bundle: any; wechatPublish: any }>((res) => {
      resolveBundlePush = res;
    });
    const pushWechatBundle = vi.fn(() => bundlePushPromise);

    (window as unknown as { studio: Record<string, unknown> }).studio = {
      listWechatTags,
      listWechatBundles: vi.fn().mockResolvedValue({ ok: true, bundles: [] }),
      pushWechatBundle,
    };

    const postDoc: any = {
      key: "doc_race_1",
      docId: "doc_race_1",
      siteUrl: null,
      targetSites: [wxA.url, wxB.url],
      siteBindings: [],
      slug: "race-post",
      title: "竞态与锁定测试",
      summary: "",
      body: "正文内容。",
      status: "draft",
      tags: [],
      publishedAt: null,
      updatedAt: "2026-12-27T00:00:00.000Z",
      translationStatus: "missing",
      publicPath: "",
      localFilePath: "/tmp/race-post.md",
      localFilename: "race-post.md",
      syncState: "local-only",
    };

    const wrapper = mount(PublishModal, {
      attachTo: document.body,
      props: {
        open: true,
        postTitle: postDoc.title,
        postDocId: postDoc.docId,
        postBody: postDoc.body,
        initialWechatMeta: null,
        sites: [wxA, wxB],
        selectedSiteUrls: [wxA.url, wxB.url],
        siteBindings: [],
        posts: [postDoc],
        hasPost: true,
        currentStatus: "draft",
        currentPublishedAt: null,
        hasUnpublishedDraft: false,
        submitting: false,
        syncingWechatDraft: false,
        results: null,
      },
    });
    await flushPromises();

    // 1. Switch wx_A to mass mode (starts slow listWechatTags(wx_A)), then switch to wx_B and open mass mode
    const massBtnA = wrapper
      .findAll(".publish-wechat-form button")
      .find((b) => b.text().trim() === "群发推送")!;
    await massBtnA.trigger("click");
    await flushPromises();

    const radios = wrapper.findAll('.publish-site-row input[type="radio"]');
    await radios[1]!.setValue(true);
    await flushPromises();

    // Unset site defaults updated to wx_B (defaultAuthor="编辑 B", defaultTheme="warm")
    const authorInput = wrapper.find('input[maxlength="16"]');
    expect((authorInput.element as HTMLInputElement).value).toBe("编辑 B");
    const warmChip = wrapper
      .findAll(".wechat-theme-chip")
      .find((b) => b.text().includes("暖纸书摘"))!;
    expect(warmChip.classes()).toContain("active");

    const massBtnB = wrapper
      .findAll(".publish-wechat-form button")
      .find((b) => b.text().trim() === "群发推送")!;
    await massBtnB.trigger("click");
    await flushPromises();

    // Late resolution of wx_A tags must NOT overwrite wx_B tags
    resolveTagsA({ ok: true, tags: [{ id: 1, name: "过期 A 粉丝", count: 99 }] });
    await flushPromises();
    const tagSelect = wrapper.find(".publish-wechat-danger-box select");
    expect(tagSelect.text()).toContain("B 粉丝");
    expect(tagSelect.text()).not.toContain("过期 A 粉丝");

    // 2. Debounced author edit flushes synchronously when switching to 多图文编排 tab
    await authorInput.setValue("即时刷新作者");
    const bundleTab = wrapper
      .findAll('[role="tab"]')
      .find((b) => b.text().trim() === "多图文编排")!;
    await bundleTab.trigger("click");
    await flushPromises();
    const emittedMetas = wrapper.emitted("update:wechatMeta") ?? [];
    expect(
      emittedMetas.some(
        (entry) => (entry[0] as { author?: string }).author === "即时刷新作者",
      ),
    ).toBe(true);

    // 3. While WechatBundleModal push is in flight, PublishModal locks close, Escape, site radios, and tabs
    const publishBundleBtn = wrapper
      .findAll(".wechat-bundle-embedded button")
      .find((b) => b.text().includes("直接发表全部 1 篇"))!;
    await publishBundleBtn.trigger("click");
    await flushPromises();

    const closeBtn = wrapper.find(".modal-close");
    expect((closeBtn.element as HTMLButtonElement).disabled).toBe(true);
    expect((wrapper.findAll('.publish-site-row input[type="radio"]')[0]!.element as HTMLInputElement).disabled).toBe(true);
    expect((wrapper.findAll('[role="tab"]')[0]!.element as HTMLButtonElement).disabled).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flushPromises();
    expect(wrapper.emitted("close")).toBeFalsy();

    resolveBundlePush({
      ok: true,
      bundle: {
        bundleId: "b_lock_1",
        siteUrl: wxB.url,
        status: "published",
        remoteMediaId: "m_lock_1",
        items: [{ slotIndex: 0, docId: postDoc.docId, remoteTitle: postDoc.title }],
        createdAt: "2026-12-27T00:00:00.000Z",
        updatedAt: "2026-12-27T00:00:00.000Z",
      },
      wechatPublish: { mode: "freepublish", publishId: "p_lock", publishState: "published" },
    });
    await flushPromises();
    expect((closeBtn.element as HTMLButtonElement).disabled).toBe(false);
    expect((wrapper.findAll('[role="tab"]')[0]!.element as HTMLButtonElement).disabled).toBe(false);

    // 4. syncingWechatDraft=true disables close and primary submit
    await wrapper.findAll('[role="tab"]')[0]!.trigger("click");
    await flushPromises();
    await wrapper.setProps({ syncingWechatDraft: true });
    await flushPromises();
    expect((wrapper.find(".modal-close").element as HTMLButtonElement).disabled).toBe(true);
    expect((wrapper.find('.publish-wechat-form button[type="submit"]').element as HTMLButtonElement).disabled).toBe(true);

    wrapper.unmount();
  });
});
