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

  it("enforces PublishModal OpenAPI direct/mass UI, zero quota bar, and mixed blog+WeChat hints", async () => {
    const wrapper = mount(PublishModal, {
      props: {
        open: true,
        postTitle: "Welch's t 检验",
        initialWechatMeta: { theme: "lapis", author: "作者A", footnoteLinks: true },
        sites: [BLOG_SITE, WECHAT_OPENAPI_SITE],
        selectedSiteUrls: [BLOG_SITE.url, WECHAT_OPENAPI_SITE.url],
        siteBindings: [],
        currentStatus: "draft",
        currentPublishedAt: null,
        hasUnpublishedDraft: false,
        submitting: false,
        results: null,
      },
    });
    await flushPromises();

    const text = wrapper.text();
    expect(text).not.toContain("API 今日剩余额度");
    expect(text).not.toContain("同步草稿箱");
    expect(text).toContain("直接发表");
    expect(text).toContain("群发推送");
    expect(text).toContain("（仅博客站点生效）");
    expect(text).toContain("主题：青金科技");
    expect(text).toContain("作者：作者A");

    // Switching blog schedule mode to custom mentions WeChat immediate submit behavior
    const scheduleBtn = wrapper
      .findAll("button")
      .find((b) => b.text().trim() === "指定 / 定时");
    expect(scheduleBtn).toBeTruthy();
    await scheduleBtn!.trigger("click");
    expect(wrapper.text()).toContain("公众号不支持定时接口");

    // Clicking settings button opens preview without mutating config
    const settingsBtn = wrapper
      .findAll("button")
      .find((b) => b.text().trim() === "样式与文章设置");
    expect(settingsBtn).toBeTruthy();
    await settingsBtn!.trigger("click");
    expect(wrapper.emitted("open-wechat-preview")).toBeTruthy();

    // Default mode is freepublish and submits directly
    await wrapper.find("form").trigger("submit");
    const submits = wrapper.emitted("submit");
    expect(submits).toHaveLength(1);
    expect(submits![0]![0]).toMatchObject({
      siteUrls: [BLOG_SITE.url, WECHAT_OPENAPI_SITE.url],
      wechatPublishMode: "freepublish",
      wechatSendIgnoreReprint: false,
    });

    // Mass-send mode requires explicit confirmation checkbox
    const massBtn = wrapper
      .findAll("button")
      .find((b) => b.text().trim() === "群发推送");
    await massBtn!.trigger("click");
    const submitBtn = wrapper.find('button[type="submit"]');
    expect(submitBtn.classes()).toContain("btn-danger");
    expect((submitBtn.element as HTMLButtonElement).disabled).toBe(true);

    const massConfirmCheckbox = wrapper
      .findAll('input[type="checkbox"]')
      .find((c) => c.element.parentElement?.textContent?.includes("同意立即群发"));
    await massConfirmCheckbox!.setValue(true);
    expect((submitBtn.element as HTMLButtonElement).disabled).toBe(false);

    await wrapper.find("form").trigger("submit");
    expect(wrapper.emitted("submit")!.length).toBe(2);
    expect(wrapper.emitted("submit")![1]![0]).toMatchObject({
      wechatPublishMode: "mass",
    });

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
    // 5. Draft status pill shown inside settings panel
    expect(modalEl!.textContent).toContain("已关联草稿箱 · 修改自动同步");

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
});
