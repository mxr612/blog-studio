// @vitest-environment happy-dom
import { defineComponent, h } from "vue";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyLocalePreference, resetLocaleState } from "../src/i18n";
import type {
  StudioApi,
  StudioConfigView,
  StudioPostItem,
  StudioSiteEntry,
} from "../src/types/studio";

vi.mock("../src/components/CrepeEditor.vue", () => ({
  default: defineComponent({
    name: "CrepeEditor",
    props: {
      modelValue: { type: String, default: "" },
      docKey: { type: [String, Number], default: 0 },
      baseUrl: { type: String, default: "" },
      uploadSiteUrl: { type: String, default: null },
      localFilePath: { type: String, default: null },
      bibliography: { type: String, default: "" },
      citationStyle: { type: String, default: "apa" },
      commentAnchors: { type: Array, default: () => [] },
      activeCommentId: { type: String, default: null },
      readonly: { type: Boolean, default: false },
    },
    emits: [
      "update:modelValue",
      "headings",
      "citation-stats",
      "image-uploaded",
      "image-upload-error",
      "create-selection-comment",
      "select-comment",
      "comment-anchors-changed",
    ],
    setup(props, { emit, expose }) {
      expose({
        takePendingMarkdown: () => props.modelValue,
        scrollToHeading: () => {},
        insertCitation: () => {},
      });
      return () =>
        h("textarea", {
          class: "mock-crepe-editor",
          "data-base-url": props.baseUrl,
          value: props.modelValue,
          onInput: (e: Event) => {
            emit("update:modelValue", (e.target as HTMLTextAreaElement).value);
          },
        });
    },
  }),
}));

import App from "../src/App.vue";

function makeSite(
  url: string,
  overrides: Partial<StudioSiteEntry> = {},
): StudioSiteEntry {
  return {
    url,
    alias: null,
    authType: "cookie",
    username: "admin",
    updatedAt: null,
    features: { posts: true, comments: true, links: true },
    detectedFeatures: { posts: true, comments: true, links: true },
    ...overrides,
  };
}

function makeConfig(sites: StudioSiteEntry[]): StudioConfigView {
  return {
    configPath: "/tmp/blog-studio-test/config.json",
    features: { posts: true, comments: true, links: true },
    sites,
    bridge: { running: false, bridgeFilePath: "" },
  };
}

function makeStudioMock(overrides: Partial<StudioApi> = {}): StudioApi {
  const noopUnsub = () => () => {};
  return {
    getPreferences: vi
      .fn()
      .mockResolvedValue({ theme: "light", shouldUseDarkColors: false }),
    setTheme: vi
      .fn()
      .mockResolvedValue({ theme: "light", shouldUseDarkColors: false }),
    getConfig: vi.fn().mockResolvedValue(makeConfig([])),
    probeSite: vi.fn().mockResolvedValue({ ok: true, baseUrl: "" }),
    loginWithPassword: vi.fn(),
    loginWithToken: vi.fn(),
    logout: vi.fn(),
    renameSite: vi.fn(),
    testConnection: vi.fn().mockResolvedValue({
      ok: true,
      baseUrl: "",
      authType: "cookie",
      postCount: 0,
      features: { posts: true, comments: true, links: true },
    }),
    getBridgeStatus: vi
      .fn()
      .mockResolvedValue({ running: false, bridgeFilePath: "", activeDraft: null }),
    getInstallStatus: vi.fn().mockResolvedValue({
      version: "2.0.0",
      protocolVersion: 1,
      minCliVersion: "2.0.0",
      capabilities: [],
      installMode: "app",
      managedRoot: "/tmp",
      assets: {
        assetsRoot: "/tmp",
        binEntry: "/tmp/blog",
        coreDir: "/tmp/core",
        skillDir: "/tmp/skill",
        skillFile: "/tmp/skill/SKILL.md",
      },
      cli: {
        targetPath: "/tmp/blog",
        binDir: "/tmp",
        inPath: true,
        installed: true,
        isSymlink: true,
        broken: false,
        pointsToBundled: true,
        linkTarget: "/tmp/blog",
        installedVersion: "2.0.0",
        isNewerThanBundled: false,
      },
      skill: {
        skillName: "blog-studio",
        sourceFile: "/tmp/SKILL.md",
        sourceExists: true,
        sha256: "abc",
        targets: [],
      },
    }),
    installCli: vi.fn(),
    installSkill: vi.fn(),
    listPosts: vi.fn().mockResolvedValue({
      items: [],
      remoteOk: true,
      authenticated: false,
      remoteError: null,
      siteStatuses: [],
      workspaceDir: "/tmp/posts/local",
    }),
    getPost: vi.fn().mockResolvedValue(null),
    publishMulti: vi.fn(),
    setPostTargets: vi
      .fn()
      .mockImplementation(async (p) => ({
        docId: p.docId || "doc_1",
        localFilePath: p.localFilePath ?? null,
        targetSites: p.targetSites ?? [],
      })),
    bindPostSite: vi.fn().mockImplementation(async (p) => ({
      ok: true,
      docId: p.docId || "doc_1",
      localFilePath: p.localFilePath || "/tmp/posts/local/draft.md",
      targetSites: [p.siteUrl],
      siteBindings: [
        {
          siteUrl: p.siteUrl,
          siteAlias: null,
          siteName: p.siteUrl,
          postId: "post_1",
          slug: "draft",
          status: "draft",
          publishedAt: null,
          updatedAt: "2026-12-09T12:00:00.000Z",
          publicPath: "",
          hasDraft: false,
          draftUpdatedAt: null,
          syncState: "synced",
        },
      ],
    })),
    unbindPostSite: vi.fn().mockImplementation(async (p) => ({
      ok: true,
      docId: null,
      localFilePath: p.localFilePath ?? null,
      previousLocalFilePath: p.localFilePath ?? null,
      targetSites: [],
      siteBindings: [],
      status: "draft",
      publishedAt: null,
    })),
    saveDraftMulti: vi.fn(),
    discardDraftMulti: vi.fn(),
    archiveMulti: vi.fn(),
    saveRemotePost: vi.fn(),
    savePostDraft: vi.fn(),
    discardPostDraft: vi.fn(),
    archivePost: vi.fn(),
    onEnrichmentUpdated: vi.fn(() => () => {}),
    readLocalFile: vi.fn().mockResolvedValue({ filePath: "/tmp/local.md", body: "" }),
    saveLocalFile: vi.fn().mockResolvedValue({
      filePath: "/tmp/posts/local/untitled.md",
      id: null,
      docId: null,
    }),
    deleteLocalFile: vi.fn().mockResolvedValue({ ok: true }),
    uploadImageBytes: vi.fn().mockResolvedValue({
      url: "./.assets/img.png",
      offline: false,
      stagedLocal: true,
    }),
    setActiveDraft: vi.fn().mockResolvedValue({ ok: true }),
    openExternal: vi.fn().mockResolvedValue({ ok: true }),
    listComments: vi.fn().mockResolvedValue({
      items: [],
      mode: "pending",
      pendingCount: 0,
      page: 1,
      pageSize: 20,
      total: 0,
      totalPages: 1,
      siteErrors: [],
    }),
    moderateComment: vi.fn(),
    listLinks: vi.fn().mockResolvedValue({ ok: true, items: [] }),
    saveLink: vi.fn(),
    deleteLink: vi.fn(),
    listEditHistory: vi.fn().mockResolvedValue([]),
    recordEditHistory: vi.fn().mockResolvedValue([]),
    migrateEditHistory: vi.fn().mockResolvedValue([]),
    listZoteroCollections: vi.fn().mockResolvedValue({
      ok: false,
      hasBbt: false,
      hasLocalApi: false,
      collections: [],
    }),
    syncZoteroCollection: vi.fn().mockResolvedValue({ ok: false }),
    getZoteroBinding: vi.fn().mockResolvedValue(null),
    setZoteroBinding: vi.fn(),
    clearZoteroBinding: vi.fn().mockResolvedValue({ ok: true }),
    migrateZoteroBinding: vi.fn().mockResolvedValue(null),
    getBibPool: vi.fn().mockResolvedValue(""),
    setBibPool: vi.fn().mockResolvedValue(undefined),
    clearBibPool: vi.fn().mockResolvedValue({ ok: true }),
    migrateBibPool: vi.fn().mockResolvedValue(false),
    getAgentSettings: vi.fn().mockResolvedValue({
      configured: false,
      source: "studio",
      editPermission: "propose",
      activeProvider: "",
      activeProviderLabel: "",
      activeModel: "",
      activeModelLabel: "",
      providers: [],
    }),
    saveAgentSettings: vi.fn(),
    testAgentSettings: vi.fn(),
    listAgentComments: vi.fn().mockResolvedValue([]),
    getAgentComment: vi.fn().mockResolvedValue(null),
    createAgentComment: vi.fn(),
    replyAgentComment: vi.fn(),
    steerAgentComment: vi.fn(),
    abortAgentTurn: vi.fn(),
    resolveAgentComment: vi.fn(),
    updateAgentCommentPermission: vi.fn(),
    deleteAgentComment: vi.fn(),
    updateAgentProposalStatus: vi.fn(),
    updateAgentCommentAnchors: vi.fn(),
    respondAgentEditApproval: vi.fn(),
    migrateAgentDoc: vi.fn().mockResolvedValue({ ok: true }),
    onConfigChanged: noopUnsub,
    onThemeUpdated: noopUnsub,
    onWorkspaceChanged: noopUnsub,
    onBridgeDraftPatch: noopUnsub,
    onBridgeRefresh: noopUnsub,
    onMenuCommand: noopUnsub,
    onAgentEvent: noopUnsub,
    onFlushBeforeClose: noopUnsub,
    ...overrides,
  };
}

let activeWrapper: VueWrapper | null = null;

beforeEach(() => {
  applyLocalePreference("zh");
  vi.useFakeTimers();
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => {
  if (activeWrapper) {
    activeWrapper.unmount();
    activeWrapper = null;
  }
  resetLocaleState();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("App offline and multi-site mount flows", () => {
  it("mounts without crashing when zero sites are configured and saves local drafts offline", async () => {
    const saveLocalFile = vi.fn().mockResolvedValue({
      filePath: "/tmp/posts/local/my-draft.md",
      id: null,
      docId: null,
    });
    window.studio = makeStudioMock({ saveLocalFile });

    activeWrapper = mount(App, {
      global: {
        stubs: { Teleport: true },
      },
    });
    await flushPromises();

    expect(activeWrapper.find(".studio-shell").exists()).toBe(true);
    expect(activeWrapper.find(".rail-trigger-host").text()).toBe("添加站点");

    const newBtn = activeWrapper
      .findAll("button")
      .find((b) => b.text().includes("新建文章"));
    expect(newBtn).toBeDefined();
    await newBtn!.trigger("click");
    await flushPromises();

    const titleInput = activeWrapper.find<HTMLTextAreaElement>(".doc-title-input");
    expect(titleInput.exists()).toBe(true);
    await titleInput.setValue("离线零站点草稿");
    await vi.advanceTimersByTimeAsync(700);
    await flushPromises();

    expect(saveLocalFile).toHaveBeenCalledTimes(1);
    expect(saveLocalFile.mock.calls[0]?.[0]?.post?.title).toBe("离线零站点草稿");
  });

  it("prefetches comments and links at startup and refreshes them when their tab is shown", async () => {
    const site = makeSite("https://blog.example.com");
    const listComments = vi.fn().mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      totalPages: 1,
      pendingCount: 0,
    });
    const listLinks = vi.fn().mockResolvedValue({ ok: true, items: [] });
    window.studio = makeStudioMock({
      getConfig: vi.fn().mockResolvedValue(makeConfig([site])),
      listComments,
      listLinks,
    });

    activeWrapper = mount(App, { global: { stubs: { Teleport: true } } });
    await flushPromises();

    // Both views load before the user ever opens their tabs.
    expect(listComments).toHaveBeenCalledTimes(1);
    expect(listLinks).toHaveBeenCalledTimes(1);
    expect(listLinks).toHaveBeenCalledWith("https://blog.example.com");

    const railBtn = (label: string) =>
      activeWrapper!.findAll(".rail-btn").find((b) => b.text() === label)!;

    await railBtn("评论").trigger("click");
    await flushPromises();
    expect(listComments).toHaveBeenCalledTimes(2);
    expect(activeWrapper.find(".empty-state").exists()).toBe(true);

    await railBtn("友链").trigger("click");
    await flushPromises();
    expect(listLinks).toHaveBeenCalledTimes(2);
  });

  it("loads local and cached drafts when all saved sites are unreachable and edits offline", async () => {
    const offlineSite = makeSite("http://127.0.0.1:3000");
    const cachedDraft: StudioPostItem = {
      id: "remote-draft-1",
      docId: null,
      siteUrl: "http://127.0.0.1:3000",
      targetSites: ["http://127.0.0.1:3000"],
      siteBindings: [
        {
          siteUrl: "http://127.0.0.1:3000",
          siteAlias: null,
          siteName: "127.0.0.1:3000",
          postId: "remote-draft-1",
          slug: "offline-post",
          status: "draft",
          publishedAt: null,
          updatedAt: "2026-12-09T10:00:00.000Z",
          publicPath: "",
          hasDraft: false,
          draftUpdatedAt: null,
          syncState: "synced",
          offline: true,
        },
      ],
      slug: "offline-post",
      title: "本地缓存草稿",
      summary: "",
      body: "缓存正文",
      status: "draft",
      tags: [],
      bibliography: "",
      citationStyle: "apa",
      publishedAt: null,
      updatedAt: "2026-12-09T10:00:00.000Z",
      translationStatus: "missing",
      publicPath: "",
      key: "local:/tmp/posts/127.0.0.1/offline-post.md",
      localFilePath: "/tmp/posts/127.0.0.1/offline-post.md",
      localFilename: "offline-post.md",
      syncState: "local-only",
    };

    const saveLocalFile = vi.fn().mockResolvedValue({
      filePath: "/tmp/posts/127.0.0.1/offline-post.md",
      id: "remote-draft-1",
      docId: null,
    });
    const listPosts = vi.fn().mockImplementation(async (opts?: { localOnly?: boolean }) => ({
      items: [cachedDraft],
      localOnly: Boolean(opts?.localOnly),
      remoteOk: opts?.localOnly ? true : false,
      authenticated: true,
      remoteError: opts?.localOnly ? null : "无法连接到站点（离线或服务未启动）",
      siteStatuses: opts?.localOnly
        ? []
        : [
            {
              url: "http://127.0.0.1:3000",
              alias: null,
              name: "127.0.0.1:3000",
              authenticated: true,
              remoteOk: false,
              remoteError: "无法连接到站点（离线或服务未启动）",
              postsEnabled: true,
            },
          ],
      workspaceDir: "/tmp/posts/local",
    }));

    window.studio = makeStudioMock({
      getConfig: vi.fn().mockResolvedValue(makeConfig([offlineSite])),
      testConnection: vi.fn().mockResolvedValue({
        ok: false,
        baseUrl: "http://127.0.0.1:3000",
        authType: "none",
        postCount: null,
        features: { posts: true, comments: true, links: true },
        offline: true,
        error: "无法连接到站点（离线或服务未启动）",
      }),
      listPosts,
      readLocalFile: vi.fn().mockResolvedValue({
        filePath: "/tmp/posts/127.0.0.1/offline-post.md",
        id: "remote-draft-1",
        slug: "offline-post",
        title: "本地缓存草稿",
        body: "缓存正文",
        status: "draft",
        tags: [],
        publishedAt: null,
      }),
      saveLocalFile,
    });

    activeWrapper = mount(App, {
      global: {
        stubs: { Teleport: true },
      },
    });
    await flushPromises();

    expect(listPosts).toHaveBeenCalledWith({ localOnly: true });
    const postItem = activeWrapper.find(".post-item");
    expect(postItem.exists()).toBe(true);
    expect(postItem.text()).toContain("本地缓存草稿");

    await postItem.trigger("click");
    await flushPromises();

    const titleInput = activeWrapper.find<HTMLTextAreaElement>(".doc-title-input");
    expect(titleInput.element.value).toBe("本地缓存草稿");

    await titleInput.setValue("离线修改后的标题");
    await vi.advanceTimersByTimeAsync(700);
    await flushPromises();

    expect(saveLocalFile).toHaveBeenCalledTimes(1);
    expect(saveLocalFile.mock.calls[0]?.[0]?.post?.title).toBe("离线修改后的标题");
  });

  it("shows offline site indicators while pre-selecting online sites in PublishModal", async () => {
    const onlineSite = makeSite("https://online.example.com", {
      alias: "在线主站",
    });
    const offlineSite = makeSite("http://127.0.0.1:3000", { alias: "本地开发" });

    window.studio = makeStudioMock({
      getConfig: vi.fn().mockResolvedValue(makeConfig([onlineSite, offlineSite])),
      testConnection: vi.fn().mockImplementation(async (url?: string) =>
        url === "http://127.0.0.1:3000"
          ? {
              ok: false,
              baseUrl: "http://127.0.0.1:3000",
              authType: "none",
              postCount: null,
              features: { posts: true, comments: true, links: true },
              offline: true,
              error: "无法连接到站点（离线或服务未启动）",
            }
          : {
              ok: true,
              baseUrl: "https://online.example.com",
              authType: "cookie",
              postCount: 5,
              features: { posts: true, comments: true, links: true },
            },
      ),
      listPosts: vi.fn().mockResolvedValue({
        items: [],
        localOnly: false,
        remoteOk: false,
        authenticated: true,
        remoteError: "无法连接到站点（离线或服务未启动）",
        siteStatuses: [
          {
            url: "https://online.example.com",
            alias: "在线主站",
            name: "在线主站",
            authenticated: true,
            remoteOk: true,
            remoteError: null,
            postsEnabled: true,
          },
          {
            url: "http://127.0.0.1:3000",
            alias: "本地开发",
            name: "本地开发",
            authenticated: true,
            remoteOk: false,
            remoteError: "无法连接到站点（离线或服务未启动）",
            postsEnabled: true,
          },
        ],
        workspaceDir: "/tmp/posts/local",
      }),
    });

    activeWrapper = mount(App, {
      global: {
        stubs: { Teleport: true },
      },
    });
    await flushPromises();

    expect(activeWrapper.find(".site-filter-pills").exists()).toBe(false);
    expect(activeWrapper.find(".rail-trigger-host").text()).toBe("1/2");

    const newBtn = activeWrapper
      .findAll("button")
      .find((b) => b.text().includes("新建文章"));
    await newBtn!.trigger("click");
    await flushPromises();

    const publishBtn = activeWrapper
      .findAll("button")
      .find((b) => b.text().trim() === "发布");
    expect(publishBtn).toBeDefined();
    await publishBtn!.trigger("click");
    await flushPromises();

    const modalRows = activeWrapper.findAll(".publish-site-row");
    expect(modalRows).toHaveLength(2);
    expect(modalRows[0]!.classes()).toContain("checked");
    expect(modalRows[1]!.classes()).not.toContain("checked");
    expect(modalRows[1]!.text()).toContain("离线");
  });

  it("syncs bound site as remote draft, deletes remote draft on unbind without confirm, and never shows 待发布", async () => {
    const siteA = makeSite("https://alpha.example.com", {
      alias: "Alpha",
    });
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);

    const bindPostSite = vi.fn().mockResolvedValue({
      ok: true,
      docId: "doc_bind_1",
      localFilePath: "/tmp/posts/local/synced-draft.md",
      targetSites: ["https://alpha.example.com"],
      siteBindings: [
        {
          siteUrl: "https://alpha.example.com",
          siteAlias: "Alpha",
          siteName: "Alpha",
          postId: "post-a-1",
          slug: "synced-draft",
          status: "draft",
          publishedAt: null,
          updatedAt: "2026-12-09T12:00:00.000Z",
          publicPath: "",
          hasDraft: false,
          draftUpdatedAt: null,
          syncState: "synced",
        },
      ],
    });
    const unbindPostSite = vi.fn().mockResolvedValue({
      ok: true,
      docId: null,
      localFilePath: "/tmp/posts/local/synced-draft.md",
      previousLocalFilePath: "/tmp/posts/local/synced-draft.md",
      targetSites: [],
      siteBindings: [],
      status: "draft",
      publishedAt: null,
    });

    window.studio = makeStudioMock({
      getConfig: vi.fn().mockResolvedValue(makeConfig([siteA])),
      listPosts: vi.fn().mockResolvedValue({
        items: [],
        localOnly: false,
        remoteOk: true,
        authenticated: true,
        remoteError: null,
        siteStatuses: [
          {
            url: "https://alpha.example.com",
            alias: "Alpha",
            name: "Alpha",
            authenticated: true,
            remoteOk: true,
            remoteError: null,
            postsEnabled: true,
          },
        ],
        workspaceDir: "/tmp/posts/local",
      }),
      saveLocalFile: vi.fn().mockResolvedValue({
        filePath: "/tmp/posts/local/synced-draft.md",
        id: null,
        docId: null,
      }),
      bindPostSite,
      unbindPostSite,
    });

    activeWrapper = mount(App, {
      global: {
        stubs: { Teleport: true },
      },
    });
    await flushPromises();

    const newBtn = activeWrapper
      .findAll("button")
      .find((b) => b.text().includes("新建文章"));
    await newBtn!.trigger("click");
    await flushPromises();

    await activeWrapper.find<HTMLTextAreaElement>(".doc-title-input").setValue("Synced Draft");
    await activeWrapper.find(".doc-site-add-btn").trigger("click");
    await flushPromises();

    const siteCheckbox = activeWrapper.find<HTMLInputElement>(
      '.site-picker-popover input[type="checkbox"]',
    );
    expect(siteCheckbox.exists()).toBe(true);
    await siteCheckbox.setValue(true);
    await flushPromises();

    expect(bindPostSite).toHaveBeenCalledTimes(1);
    expect(bindPostSite.mock.calls[0]?.[0]).toMatchObject({
      siteUrl: "https://alpha.example.com",
      title: "Synced Draft",
    });

    const chips = activeWrapper.findAll(".doc-site-chip");
    expect(chips).toHaveLength(1);
    expect(chips[0]!.text()).toContain("Alpha");
    expect(chips[0]!.text()).toContain("草稿");
    expect(activeWrapper.text()).not.toContain("待发布");

    // Unbind draft directly via chip × button
    await chips[0]!.find("button.doc-tag-remove").trigger("click");
    await flushPromises();

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(unbindPostSite).toHaveBeenCalledTimes(1);
    expect(unbindPostSite.mock.calls[0]?.[0]).toMatchObject({
      docId: "doc_bind_1",
      localFilePath: "/tmp/posts/local/synced-draft.md",
      siteUrl: "https://alpha.example.com",
      postId: "post-a-1",
    });
    expect(activeWrapper.find(".doc-site-empty").text()).toBe("仅本地草稿");
    confirmSpy.mockRestore();
  });

  it("shows 待同步 when binding an offline site and cancels cleanly via ×", async () => {
    const offlineSite = makeSite("http://127.0.0.1:3000", {
      alias: "本地离线",
    });
    const bindPostSite = vi.fn().mockResolvedValue({
      ok: false,
      offline: true,
      error: "无法连接到站点（离线或服务未启动）",
      docId: "doc_offline_queue",
      localFilePath: "/tmp/posts/local/offline-queue.md",
      targetSites: ["http://127.0.0.1:3000"],
      siteBindings: [],
    });
    const unbindPostSite = vi.fn().mockResolvedValue({
      ok: true,
      docId: null,
      localFilePath: "/tmp/posts/local/offline-queue.md",
      previousLocalFilePath: "/tmp/posts/local/offline-queue.md",
      targetSites: [],
      siteBindings: [],
      status: "draft",
      publishedAt: null,
    });

    window.studio = makeStudioMock({
      getConfig: vi.fn().mockResolvedValue(makeConfig([offlineSite])),
      listPosts: vi.fn().mockResolvedValue({
        items: [],
        localOnly: false,
        remoteOk: false,
        authenticated: true,
        remoteError: "无法连接到站点（离线或服务未启动）",
        siteStatuses: [
          {
            url: "http://127.0.0.1:3000",
            alias: "本地离线",
            name: "本地离线",
            authenticated: true,
            remoteOk: false,
            remoteError: "无法连接到站点（离线或服务未启动）",
            postsEnabled: true,
          },
        ],
        workspaceDir: "/tmp/posts/local",
      }),
      bindPostSite,
      unbindPostSite,
    });

    activeWrapper = mount(App, {
      global: {
        stubs: { Teleport: true },
      },
    });
    await flushPromises();

    const newBtn = activeWrapper
      .findAll("button")
      .find((b) => b.text().includes("新建文章"));
    await newBtn!.trigger("click");
    await flushPromises();

    await activeWrapper.find(".doc-site-add-btn").trigger("click");
    await flushPromises();
    await activeWrapper
      .find<HTMLInputElement>('.site-picker-popover input[type="checkbox"]')
      .setValue(true);
    await flushPromises();

    const plannedChip = activeWrapper.find(".doc-site-chip.is-planned");
    expect(plannedChip.exists()).toBe(true);
    expect(plannedChip.text()).toContain("待同步");
    expect(activeWrapper.text()).not.toContain("待发布");

    await plannedChip.find("button.doc-tag-remove").trigger("click");
    await flushPromises();

    expect(unbindPostSite).toHaveBeenCalledWith(
      expect.objectContaining({
        docId: "doc_offline_queue",
        siteUrl: "http://127.0.0.1:3000",
      }),
    );
    expect(activeWrapper.find(".doc-site-empty").text()).toBe("仅本地草稿");
  });

  it("preserves docId and existingBindings when publishing a bound draft without creating a duplicate", async () => {
    const siteA = makeSite("https://alpha.example.com", {
      alias: "Alpha",
    });
    const boundBinding = {
      siteUrl: "https://alpha.example.com",
      siteAlias: "Alpha",
      siteName: "Alpha",
      postId: "post-existing-42",
      slug: "bound-post",
      status: "draft" as const,
      publishedAt: null,
      updatedAt: "2026-12-09T12:00:00.000Z",
      publicPath: "",
      hasDraft: false,
      draftUpdatedAt: null,
      syncState: "synced" as const,
    };
    const publishedBinding = {
      ...boundBinding,
      status: "published" as const,
      publishedAt: "2026-12-09T12:05:00.000Z",
      publicPath: "/posts/bound-post",
    };

    const bindPostSite = vi.fn().mockResolvedValue({
      ok: true,
      docId: "doc_bound_42",
      localFilePath: "/tmp/posts/local/bound-post.md",
      targetSites: ["https://alpha.example.com"],
      siteBindings: [boundBinding],
    });
    const saveLocalFile = vi.fn().mockResolvedValue({
      filePath: "/tmp/posts/local/bound-post.md",
      id: "post-existing-42",
      docId: "doc_bound_42",
    });
    const publishMulti = vi.fn().mockResolvedValue({
      ok: true,
      docId: "doc_bound_42",
      localFilePath: "/tmp/posts/local/bound-post.md",
      targetSites: ["https://alpha.example.com"],
      siteBindings: [publishedBinding],
      results: [
        {
          siteUrl: "https://alpha.example.com",
          ok: true,
          binding: publishedBinding,
        },
      ],
      uploadedImageCount: 0,
      post: {
        id: "post-existing-42",
        docId: "doc_bound_42",
        siteUrl: "https://alpha.example.com",
        targetSites: ["https://alpha.example.com"],
        siteBindings: [publishedBinding],
        slug: "bound-post",
        title: "Bound Post Title",
        summary: "",
        body: "Body paragraph",
        status: "published",
        tags: [],
        bibliography: "",
        citationStyle: "apa",
        publishedAt: "2026-12-09T12:05:00.000Z",
        updatedAt: "2026-12-09T12:05:00.000Z",
        translationStatus: "missing",
        publicPath: "/posts/bound-post",
        key: "doc:doc_bound_42",
        localFilePath: "/tmp/posts/local/bound-post.md",
        localFilename: "bound-post.md",
        syncState: "synced",
      },
    });

    window.studio = makeStudioMock({
      getConfig: vi.fn().mockResolvedValue(makeConfig([siteA])),
      listPosts: vi.fn().mockResolvedValue({
        items: [],
        localOnly: false,
        remoteOk: true,
        authenticated: true,
        remoteError: null,
        siteStatuses: [
          {
            url: "https://alpha.example.com",
            alias: "Alpha",
            name: "Alpha",
            authenticated: true,
            remoteOk: true,
            remoteError: null,
            postsEnabled: true,
          },
        ],
        workspaceDir: "/tmp/posts/local",
      }),
      bindPostSite,
      saveLocalFile,
      saveDraftMulti: vi.fn().mockResolvedValue({
        ok: true,
        docId: "doc_bound_42",
        localFilePath: "/tmp/posts/local/bound-post.md",
        targetSites: ["https://alpha.example.com"],
        siteBindings: [boundBinding],
        results: [{ siteUrl: "https://alpha.example.com", ok: true, binding: boundBinding }],
        uploadedImageCount: 0,
      }),
      publishMulti,
    });

    activeWrapper = mount(App, {
      global: {
        stubs: { Teleport: true },
      },
    });
    await flushPromises();

    const newBtn = activeWrapper
      .findAll("button")
      .find((b) => b.text().includes("新建文章"));
    await newBtn!.trigger("click");
    await flushPromises();

    await activeWrapper
      .find<HTMLTextAreaElement>(".doc-title-input")
      .setValue("Bound Post Title");
    await activeWrapper
      .find<HTMLTextAreaElement>(".mock-crepe-editor")
      .setValue("Body paragraph");

    // Bind site before 600ms auto-save timer finishes to test flush + bind handoff
    await activeWrapper.find(".doc-site-add-btn").trigger("click");
    await flushPromises();
    await activeWrapper
      .find<HTMLInputElement>('.site-picker-popover input[type="checkbox"]')
      .setValue(true);
    await flushPromises();

    // Auto-save after bind passes existingBindings so binding is never lost
    expect(saveLocalFile).toHaveBeenCalled();

    const publishBtn = activeWrapper
      .findAll("button")
      .find((b) => b.text().trim() === "发布");
    await publishBtn!.trigger("click");
    await flushPromises();

    const modalRow = activeWrapper.find(".publish-site-row");
    expect(modalRow.classes()).toContain("checked");
    expect(modalRow.text()).toContain("发布草稿");

    const submitBtn = activeWrapper.find('form button[type="submit"]');
    await submitBtn.trigger("submit");
    await flushPromises();

    expect(publishMulti).toHaveBeenCalledTimes(1);
    expect(publishMulti.mock.calls[0]?.[0]).toMatchObject({
      docId: "doc_bound_42",
      localFilePath: "/tmp/posts/local/bound-post.md",
      title: "Bound Post Title",
      body: "Body paragraph",
      status: "published",
      siteUrls: ["https://alpha.example.com"],
      existingBindings: [
        expect.objectContaining({
          siteUrl: "https://alpha.example.com",
          postId: "post-existing-42",
        }),
      ],
    });
    expect(activeWrapper.find(".doc-site-chip").text()).toContain("已发布");
    expect(activeWrapper.find(".doc-site-chip").classes()).toContain(
      "site-tone-published",
    );
    expect(activeWrapper.find(".doc-site-chip").classes()).not.toContain(
      "is-dashed",
    );
  });

  it("encodes per-site draft/pending/published/hidden chip states and filters published+draft items under 草稿", async () => {
    const siteA = makeSite("https://alpha.example.com", {
      alias: "Alpha",
    });
    const siteB = makeSite("https://beta.example.com", { alias: "Beta" });
    const siteC = makeSite("https://gamma.example.com", { alias: "Gamma" });

    const mixedPost: StudioPostItem = {
      id: "post-a-pub",
      docId: "doc_mixed_1",
      siteUrl: "https://alpha.example.com",
      targetSites: [
        "https://alpha.example.com",
        "https://beta.example.com",
        "https://gamma.example.com",
      ],
      siteBindings: [
        {
          siteUrl: "https://alpha.example.com",
          siteAlias: "Alpha",
          siteName: "Alpha",
          postId: "post-a-pub",
          slug: "mixed-post",
          status: "published",
          publishedAt: "2026-12-09T10:00:00.000Z",
          updatedAt: "2026-12-09T10:00:00.000Z",
          publicPath: "/posts/mixed-post",
          hasDraft: false,
          draftUpdatedAt: null,
          syncState: "synced",
        },
        {
          siteUrl: "https://beta.example.com",
          siteAlias: "Beta",
          siteName: "Beta",
          postId: "post-b-draft",
          slug: "mixed-post",
          status: "draft",
          publishedAt: null,
          updatedAt: "2026-12-09T10:00:00.000Z",
          publicPath: "",
          hasDraft: false,
          draftUpdatedAt: null,
          syncState: "synced",
        },
      ],
      slug: "mixed-post",
      title: "单站发布+他站草稿文章",
      summary: "",
      body: "Body",
      status: "published",
      tags: [],
      bibliography: "",
      citationStyle: "apa",
      publishedAt: "2026-12-09T10:00:00.000Z",
      updatedAt: "2026-12-09T10:00:00.000Z",
      translationStatus: "missing",
      publicPath: "/posts/mixed-post",
      key: "doc:doc_mixed_1",
      localFilePath: "/tmp/posts/local/mixed-post.md",
      localFilename: "mixed-post.md",
      syncState: "modified",
    };

    const hiddenStagedPost: StudioPostItem = {
      id: "post-c-hidden",
      docId: "doc_hidden_1",
      siteUrl: "https://gamma.example.com",
      targetSites: ["https://gamma.example.com"],
      siteBindings: [
        {
          siteUrl: "https://gamma.example.com",
          siteAlias: "Gamma",
          siteName: "Gamma",
          postId: "post-c-hidden",
          slug: "hidden-post",
          status: "hidden",
          publishedAt: "2026-12-09T09:00:00.000Z",
          updatedAt: "2026-12-09T09:30:00.000Z",
          publicPath: "/posts/hidden-post",
          hasDraft: true,
          draftUpdatedAt: "2026-12-09T09:30:00.000Z",
          syncState: "synced",
        },
      ],
      slug: "hidden-post",
      title: "隐藏带草稿文章",
      summary: "",
      body: "Body",
      status: "hidden",
      tags: [],
      bibliography: "",
      citationStyle: "apa",
      publishedAt: "2026-12-09T09:00:00.000Z",
      updatedAt: "2026-12-09T09:30:00.000Z",
      translationStatus: "missing",
      publicPath: "/posts/hidden-post",
      key: "doc:doc_hidden_1",
      localFilePath: "/tmp/posts/local/hidden-post.md",
      localFilename: "hidden-post.md",
      syncState: "synced",
      hasDraft: true,
      draftUpdatedAt: "2026-12-09T09:30:00.000Z",
    };

    window.studio = makeStudioMock({
      getConfig: vi.fn().mockResolvedValue(makeConfig([siteA, siteB, siteC])),
      listPosts: vi.fn().mockResolvedValue({
        items: [mixedPost, hiddenStagedPost],
        localOnly: false,
        remoteOk: true,
        authenticated: true,
        remoteError: null,
        siteStatuses: [siteA, siteB, siteC].map((s) => ({
          url: s.url,
          alias: s.alias,
          name: s.alias ?? s.url,
          authenticated: true,
          remoteOk: true,
          remoteError: null,
          postsEnabled: true,
        })),
        workspaceDir: "/tmp/posts/local",
      }),
      readLocalFile: vi.fn().mockResolvedValue({
        filePath: "/tmp/posts/local/mixed-post.md",
        title: "单站发布+他站草稿文章",
        body: "Body",
        status: "published",
        tags: [],
        publishedAt: "2026-12-09T10:00:00.000Z",
      }),
    });

    activeWrapper = mount(App, {
      global: {
        stubs: { Teleport: true },
      },
    });
    await flushPromises();

    // Default filter is 草稿: BOTH mixedPost (published on A + draft on B + pending C) and hiddenStagedPost (hidden + hasDraft) are visible!
    const draftItems = activeWrapper.findAll(".post-item");
    expect(draftItems).toHaveLength(2);
    expect(draftItems[0]!.text()).toContain("单站发布+他站草稿文章");

    // No article-level status / 有草稿 / 待同步 badges outside .post-item-sites
    for (const card of draftItems) {
      expect(card.findAll(".post-item-meta > .badge")).toHaveLength(0);
    }

    const sidebarMixedBadges = draftItems[0]!.findAll(".post-item-sites .badge-site");
    expect(sidebarMixedBadges[0]!.classes()).toContain("site-tone-published");
    expect(sidebarMixedBadges[0]!.classes()).not.toContain("is-dashed");
    expect(sidebarMixedBadges[1]!.classes()).toContain("site-tone-draft");
    expect(sidebarMixedBadges[1]!.classes()).toContain("is-dashed");

    const sidebarHiddenBadges = draftItems[1]!.findAll(".post-item-sites .badge-site");
    expect(sidebarHiddenBadges[0]!.classes()).toContain("site-tone-hidden");
    expect(sidebarHiddenBadges[0]!.classes()).toContain("is-dashed");

    // Click mixedPost -> verify editor .doc-site-chip encodes green solid, gray dashed, yellow dashed
    // and .topbar-right does not show article-level 已发布 / 已隐藏 status label
    await draftItems[0]!.trigger("click");
    await flushPromises();

    const topbarRightText = activeWrapper.find(".topbar-right").text();
    expect(topbarRightText).not.toContain("已发布");
    expect(topbarRightText).not.toContain("已隐藏");
    expect(topbarRightText).not.toContain("查看");

    const editorChips = activeWrapper.findAll(".doc-sites-row .doc-site-chip");
    expect(editorChips).toHaveLength(3);
    expect(editorChips[0]!.classes()).toContain("site-tone-published");
    expect(editorChips[0]!.classes()).not.toContain("is-dashed");
    expect(editorChips[1]!.classes()).toContain("site-tone-draft");
    expect(editorChips[1]!.classes()).toContain("is-dashed");
    expect(editorChips[2]!.classes()).toContain("site-tone-pending");
    expect(editorChips[2]!.classes()).toContain("is-dashed");

    // Switching to 已发布 shows mixedPost; switching to 已隐藏 shows hiddenStagedPost
    const publishedPill = activeWrapper
      .findAll(".filter-pills .pill-btn")
      .find((b) => b.text().trim() === "已发布");
    await publishedPill!.trigger("click");
    await flushPromises();
    expect(activeWrapper.findAll(".post-item")).toHaveLength(1);
    expect(activeWrapper.find(".post-item").text()).toContain("单站发布+他站草稿文章");

    const hiddenPill = activeWrapper
      .findAll(".filter-pills .pill-btn")
      .find((b) => b.text().trim() === "已隐藏");
    await hiddenPill!.trigger("click");
    await flushPromises();
    expect(activeWrapper.findAll(".post-item")).toHaveLength(1);
    expect(activeWrapper.find(".post-item").text()).toContain("隐藏带草稿文章");
  });

  it("renders hidden on primary site + synced draft on secondary site as purple solid + gray dashed without article-level badge", async () => {
    const siteA = makeSite({ url: "https://mxr612.io", alias: "mxr612.io" });
    const siteB = makeSite({
      url: "https://psychoscales.com",
      alias: "psychoscales.com",
    });

    const multiSiteItem: StudioPostItem = {
      id: "post-mxr",
      docId: "doc_hidden_draft_pair",
      siteUrl: "https://mxr612.io",
      targetSites: ["https://mxr612.io", "https://psychoscales.com"],
      siteBindings: [
        {
          siteUrl: "https://mxr612.io",
          siteAlias: "mxr612.io",
          siteName: "mxr612.io",
          postId: "post-mxr",
          slug: "taste-in-ai",
          status: "hidden",
          publishedAt: "2026-12-09T10:00:00.000Z",
          updatedAt: "2026-12-09T10:00:00.000Z",
          publicPath: "/posts/taste-in-ai",
          hasDraft: false,
          draftUpdatedAt: null,
          syncState: "synced",
        },
        {
          siteUrl: "https://psychoscales.com",
          siteAlias: "psychoscales.com",
          siteName: "psychoscales.com",
          postId: "post-psy",
          slug: "taste-in-ai",
          status: "draft",
          publishedAt: null,
          updatedAt: "2026-12-09T10:01:00.000Z",
          publicPath: "",
          hasDraft: false,
          draftUpdatedAt: null,
          syncState: "synced",
        },
      ],
      slug: "taste-in-ai",
      title: "为什么AI时代最重要的是“品味”",
      summary: "",
      body: "Body",
      status: "hidden",
      tags: [],
      bibliography: "",
      citationStyle: "apa",
      publishedAt: "2026-12-09T10:00:00.000Z",
      updatedAt: "2026-12-09T10:01:00.000Z",
      translationStatus: "missing",
      publicPath: "/posts/taste-in-ai",
      key: "doc:doc_hidden_draft_pair",
      localFilePath: "/tmp/posts/local/taste-in-ai.md",
      localFilename: "taste-in-ai.md",
      syncState: "synced",
    };

    window.studio = makeStudioMock({
      getConfig: vi.fn().mockResolvedValue(makeConfig([siteA, siteB])),
      listPosts: vi.fn().mockResolvedValue({
        items: [multiSiteItem],
        localOnly: false,
        remoteOk: true,
        authenticated: true,
        remoteError: null,
        siteStatuses: [siteA, siteB].map((s) => ({
          url: s.url,
          alias: s.alias,
          name: s.alias ?? s.url,
          authenticated: true,
          remoteOk: true,
          remoteError: null,
          postsEnabled: true,
        })),
        workspaceDir: "/tmp/posts/local",
      }),
      readLocalFile: vi.fn().mockResolvedValue({
        filePath: "/tmp/posts/local/taste-in-ai.md",
        title: "为什么AI时代最重要的是“品味”",
        body: "Body",
        status: "hidden",
        tags: [],
        publishedAt: "2026-12-09T10:00:00.000Z",
      }),
    });

    activeWrapper = mount(App, {
      global: {
        stubs: { Teleport: true },
      },
    });
    await flushPromises();

    const card = activeWrapper.find(".post-item");
    expect(card.exists()).toBe(true);
    expect(card.findAll(".post-item-meta > .badge")).toHaveLength(0);
    expect(card.text()).not.toContain("已隐藏");

    const siteBadges = card.findAll(".post-item-sites .badge-site");
    expect(siteBadges).toHaveLength(2);
    expect(siteBadges[0]!.classes()).toContain("site-tone-hidden");
    expect(siteBadges[0]!.classes()).not.toContain("is-dashed");
    expect(siteBadges[1]!.classes()).toContain("site-tone-draft");
    expect(siteBadges[1]!.classes()).toContain("is-dashed");

    await card.trigger("click");
    await flushPromises();

    expect(activeWrapper.find(".topbar-right").text()).not.toContain("已隐藏");
    const editorChips = activeWrapper.findAll(".doc-sites-row .doc-site-chip");
    expect(editorChips[0]!.classes()).toContain("site-tone-hidden");
    expect(editorChips[0]!.classes()).not.toContain("is-dashed");
    expect(editorChips[1]!.classes()).toContain("site-tone-draft");
    expect(editorChips[1]!.classes()).toContain("is-dashed");
  });

  it("groups sidebar context menu actions per site with dividers and executes per-site revert and unbind", async () => {
    const siteA = makeSite("https://mxr612.io", { alias: "mxr612.io" });
    const siteB = makeSite("https://psychoscales.com", {
      alias: "psychoscales.com",
    });
    const siteC = makeSite("http://127.0.0.1:3000", {
      alias: "127.0.0.1:3000",
    });

    const multiSiteItem: StudioPostItem = {
      id: "post-mxr",
      docId: "doc_ctx_multi",
      siteUrl: "https://mxr612.io",
      targetSites: [
        "https://mxr612.io",
        "https://psychoscales.com",
        "http://127.0.0.1:3000",
      ],
      siteBindings: [
        {
          siteUrl: "https://mxr612.io",
          siteAlias: "mxr612.io",
          siteName: "mxr612.io",
          postId: "post-mxr",
          slug: "taste-in-ai",
          status: "hidden",
          publishedAt: "2026-12-09T10:00:00.000Z",
          updatedAt: "2026-12-09T10:00:00.000Z",
          publicPath: "/posts/taste-in-ai",
          hasDraft: false,
          draftUpdatedAt: null,
          syncState: "synced",
        },
        {
          siteUrl: "https://psychoscales.com",
          siteAlias: "psychoscales.com",
          siteName: "psychoscales.com",
          postId: "post-psy",
          slug: "taste-in-ai",
          status: "draft",
          publishedAt: null,
          updatedAt: "2026-12-09T10:01:00.000Z",
          publicPath: "",
          hasDraft: false,
          draftUpdatedAt: null,
          syncState: "synced",
        },
      ],
      slug: "taste-in-ai",
      title: "多站点右键测试文章",
      summary: "",
      body: "Body",
      status: "hidden",
      tags: [],
      bibliography: "",
      citationStyle: "apa",
      publishedAt: "2026-12-09T10:00:00.000Z",
      updatedAt: "2026-12-09T10:01:00.000Z",
      translationStatus: "missing",
      publicPath: "/posts/taste-in-ai",
      key: "doc:doc_ctx_multi",
      localFilePath: "/tmp/posts/local/taste-in-ai.md",
      localFilename: "taste-in-ai.md",
      syncState: "modified",
    };

    const publishMulti = vi.fn().mockResolvedValue({
      ok: true,
      docId: "doc_ctx_multi",
      localFilePath: "/tmp/posts/local/taste-in-ai.md",
      targetSites: multiSiteItem.targetSites,
      siteBindings: multiSiteItem.siteBindings,
      results: [{ siteUrl: "https://mxr612.io", ok: true }],
    });
    const unbindPostSite = vi.fn().mockResolvedValue({
      ok: true,
      docId: "doc_ctx_multi",
      localFilePath: "/tmp/posts/local/taste-in-ai.md",
      previousLocalFilePath: "/tmp/posts/local/taste-in-ai.md",
      targetSites: ["https://mxr612.io", "http://127.0.0.1:3000"],
      siteBindings: [multiSiteItem.siteBindings[0]],
      status: "hidden",
      publishedAt: "2026-12-09T10:00:00.000Z",
    });

    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      window.studio = makeStudioMock({
        getConfig: vi.fn().mockResolvedValue(makeConfig([siteA, siteB, siteC])),
        listPosts: vi.fn().mockResolvedValue({
          items: [multiSiteItem],
          localOnly: false,
          remoteOk: true,
          authenticated: true,
          remoteError: null,
          siteStatuses: [
            {
              url: siteA.url,
              alias: siteA.alias,
              name: "mxr612.io",
              authenticated: true,
              remoteOk: true,
              remoteError: null,
              postsEnabled: true,
            },
            {
              url: siteB.url,
              alias: siteB.alias,
              name: "psychoscales.com",
              authenticated: true,
              remoteOk: true,
              remoteError: null,
              postsEnabled: true,
            },
            {
              url: siteC.url,
              alias: siteC.alias,
              name: "127.0.0.1:3000",
              authenticated: true,
              remoteOk: false,
              remoteError: "offline",
              postsEnabled: true,
            },
          ],
          workspaceDir: "/tmp/posts/local",
        }),
        readLocalFile: vi.fn().mockResolvedValue({
          filePath: "/tmp/posts/local/taste-in-ai.md",
          title: "多站点右键测试文章",
          body: "Body",
          status: "hidden",
          tags: [],
          publishedAt: "2026-12-09T10:00:00.000Z",
        }),
        publishMulti,
        unbindPostSite,
      });

      activeWrapper = mount(App, {
        global: {
          stubs: { Teleport: true },
        },
      });
      await flushPromises();

      const card = activeWrapper.find(".post-item");
      expect(card.exists()).toBe(true);

      await card.trigger("contextmenu", { clientX: 100, clientY: 100 });
      await flushPromises();

      const menu = activeWrapper.find(".context-menu");
      expect(menu.exists()).toBe(true);
      expect(menu.findAll(".context-menu-divider").length).toBe(4);

      const headers = menu.findAll(".context-menu-section-header");
      expect(headers).toHaveLength(3);
      expect(headers[0]!.text()).toContain("mxr612.io");
      expect(headers[0]!.text()).toContain("已隐藏");
      expect(headers[1]!.text()).toContain("psychoscales.com");
      expect(headers[1]!.text()).toContain("草稿");
      expect(headers[2]!.text()).toContain("127.0.0.1:3000");
      expect(headers[2]!.text()).toContain("待同步");

      // Collect children between section headers
      const children = Array.from(menu.element.children);
      const headerIndices = children
        .map((el, idx) =>
          el.classList.contains("context-menu-section-header") ? idx : -1,
        )
        .filter((idx) => idx >= 0);

      const sectionLabels = (startIdx: number, endIdx: number) =>
        children
          .slice(startIdx + 1, endIdx)
          .filter((el) => el.tagName === "BUTTON")
          .map((el) => el.textContent?.trim() ?? "");

      const mxrLabels = sectionLabels(headerIndices[0]!, headerIndices[1]!);
      expect(mxrLabels).toEqual([
        "打开文章",
        "复制链接",
        "更新…",
        "转为草稿",
        "从此站点删除",
      ]);

      const psyLabels = sectionLabels(headerIndices[1]!, headerIndices[2]!);
      expect(psyLabels).toEqual(["发布…", "从此站点删除"]);

      const pendingLabels = sectionLabels(
        headerIndices[2]!,
        children.length - 1,
      );
      expect(pendingLabels).toEqual(["取消绑定"]);

      // Trigger 转为草稿 under mxr612.io -> preserves both bindings while targeting mxr612.io only
      const revertBtn = Array.from(menu.element.querySelectorAll("button")).find(
        (btn) => btn.textContent?.trim() === "转为草稿",
      ) as HTMLButtonElement | undefined;
      expect(revertBtn).toBeDefined();
      revertBtn!.click();
      await flushPromises();

      expect(publishMulti).toHaveBeenCalledTimes(1);
      const publishPayload = publishMulti.mock.calls[0]![0];
      expect(publishPayload.siteUrls).toEqual(["https://mxr612.io"]);
      expect(publishPayload.status).toBe("draft");
      expect(
        publishPayload.existingBindings.map((b: { siteUrl: string }) => b.siteUrl),
      ).toEqual(["https://mxr612.io", "https://psychoscales.com"]);

      // Re-open context menu and trigger 从此站点删除 under psychoscales.com
      await card.trigger("contextmenu", { clientX: 100, clientY: 100 });
      await flushPromises();
      const reopenedMenu = activeWrapper.find(".context-menu");
      const removeButtons = Array.from(
        reopenedMenu.element.querySelectorAll("button"),
      ).filter((btn) => btn.textContent?.trim() === "从此站点删除");
      expect(removeButtons).toHaveLength(2);
      (removeButtons[1] as HTMLButtonElement).click();
      await flushPromises();

      expect(unbindPostSite).toHaveBeenCalledTimes(1);
      expect(unbindPostSite.mock.calls[0]![0]).toMatchObject({
        docId: "doc_ctx_multi",
        siteUrl: "https://psychoscales.com",
        postId: "post-psy",
      });
    } finally {
      confirmSpy.mockRestore();
    }
  });

  it("does not flash 待同步 while typing, autosaving, or syncing online; only enters 待同步 when connection fails", async () => {
    vi.useFakeTimers();
    try {
      const siteA = makeSite("https://mxr612.io", {
        alias: "mxr612.io",
      });
      const publishedItem: StudioPostItem = {
        id: "post-mxr-1",
        docId: "doc_online_1",
        siteUrl: siteA.url,
        targetSites: [siteA.url],
        siteBindings: [
          {
            siteUrl: siteA.url,
            siteAlias: "mxr612.io",
            siteName: "mxr612.io",
            postId: "post-mxr-1",
            slug: "online-post",
            status: "published",
            publishedAt: "2026-12-09T10:00:00.000Z",
            updatedAt: "2026-12-09T10:00:00.000Z",
            publicPath: "/blog/online-post",
            hasDraft: false,
            draftUpdatedAt: null,
            syncState: "synced",
          },
        ],
        slug: "online-post",
        title: "在线编辑不闪待同步测试",
        summary: "",
        body: "Initial body",
        status: "published",
        tags: [],
        bibliography: "",
        citationStyle: "apa",
        publishedAt: "2026-12-09T10:00:00.000Z",
        updatedAt: "2026-12-09T10:00:00.000Z",
        translationStatus: "missing",
        publicPath: "/blog/online-post",
        key: "doc:doc_online_1",
        localFilePath: "/tmp/posts/local/online-post.md",
        localFilename: "online-post.md",
        syncState: "synced",
      };

      let resolveSync!: (value: unknown) => void;
      const saveDraftMulti = vi.fn().mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveSync = resolve;
          }),
      );

      window.studio = makeStudioMock({
        getConfig: vi.fn().mockResolvedValue(makeConfig([siteA])),
        listPosts: vi.fn().mockResolvedValue({
          items: [publishedItem],
          localOnly: false,
          remoteOk: true,
          authenticated: true,
          remoteError: null,
          siteStatuses: [
            {
              url: siteA.url,
              alias: "mxr612.io",
              name: "mxr612.io",
              authenticated: true,
              remoteOk: true,
              remoteError: null,
              postsEnabled: true,
            },
          ],
          workspaceDir: "/tmp/posts/local",
        }),
        readLocalFile: vi.fn().mockResolvedValue({
          filePath: "/tmp/posts/local/online-post.md",
          title: "在线编辑不闪待同步测试",
          body: "Initial body",
          status: "published",
          tags: [],
          publishedAt: "2026-12-09T10:00:00.000Z",
        }),
        saveLocalFile: vi.fn().mockResolvedValue({
          filePath: "/tmp/posts/local/online-post.md",
          id: "post-mxr-1",
          docId: "doc_online_1",
        }),
        saveDraftMulti,
      });

      activeWrapper = mount(App, {
        global: {
          stubs: { Teleport: true },
        },
      });
      await flushPromises();

      const publishedPill = activeWrapper
        .findAll(".filter-pills .pill-btn")
        .find((b) => b.text().trim() === "已发布");
      await publishedPill!.trigger("click");
      await flushPromises();

      await activeWrapper.find(".post-item").trigger("click");
      await flushPromises();

      // Typing immediately: draft.dirty = true -> must NOT turn pending while online
      const editor = activeWrapper.find<HTMLTextAreaElement>(".mock-crepe-editor");
      await editor.setValue("Updated body while online");
      await flushPromises();

      const chipWhileTyping = activeWrapper.find(".doc-sites-row .doc-site-chip");
      expect(chipWhileTyping.classes()).toContain("site-tone-published");
      expect(chipWhileTyping.classes()).not.toContain("site-tone-pending");
      expect(chipWhileTyping.text()).not.toContain("待同步");
      expect(chipWhileTyping.text()).toContain("已发布 · 草稿");
      expect(activeWrapper.find(".post-item .badge-site").classes()).not.toContain(
        "site-tone-pending",
      );

      // Local autosave runs (800ms) -> still must NOT turn pending
      await vi.advanceTimersByTimeAsync(900);
      await flushPromises();
      expect(
        activeWrapper.find(".doc-sites-row .doc-site-chip").classes(),
      ).not.toContain("site-tone-pending");
      expect(activeWrapper.find(".post-item .badge-site").classes()).not.toContain(
        "site-tone-pending",
      );

      // Auto-sync starts (1200ms) and is in-flight -> still must NOT turn pending
      await vi.advanceTimersByTimeAsync(1300);
      await flushPromises();
      expect(saveDraftMulti).toHaveBeenCalledTimes(1);
      expect(
        activeWrapper.find(".doc-sites-row .doc-site-chip").classes(),
      ).not.toContain("site-tone-pending");
      expect(
        activeWrapper.find(".doc-sites-row .doc-site-chip").text(),
      ).not.toContain("待同步");

      // Only once saveDraftMulti reports confirmed connection failure does it enter 待同步
      resolveSync({
        ok: false,
        docId: "doc_online_1",
        localFilePath: "/tmp/posts/local/online-post.md",
        targetSites: [siteA.url],
        siteBindings: [
          {
            ...publishedItem.siteBindings[0]!,
            syncState: "modified",
            offline: true,
          },
        ],
        results: [
          {
            siteUrl: siteA.url,
            ok: false,
            error: "Request to https://mxr612.io failed: fetch failed",
          },
        ],
        uploadedImageCount: 0,
      });
      await flushPromises();

      const chipAfterFail = activeWrapper.find(".doc-sites-row .doc-site-chip");
      expect(chipAfterFail.classes()).toContain("site-tone-pending");
      expect(chipAfterFail.text()).toContain("待同步");
      expect(activeWrapper.find(".post-item .badge-site").classes()).toContain(
        "site-tone-pending",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows 同步中 without yellow 待同步 while bindPostSite is in flight, then switches to 草稿 on success", async () => {
    const siteA = makeSite("https://mxr612.io", {
      alias: "mxr612.io",
    });
    let resolveBind!: (value: unknown) => void;
    const bindPostSite = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveBind = resolve;
        }),
    );

    window.studio = makeStudioMock({
      getConfig: vi.fn().mockResolvedValue(makeConfig([siteA])),
      listPosts: vi.fn().mockResolvedValue({
        items: [],
        localOnly: false,
        remoteOk: true,
        authenticated: true,
        remoteError: null,
        siteStatuses: [
          {
            url: siteA.url,
            alias: "mxr612.io",
            name: "mxr612.io",
            authenticated: true,
            remoteOk: true,
            remoteError: null,
            postsEnabled: true,
          },
        ],
        workspaceDir: "/tmp/posts/local",
      }),
      bindPostSite,
    });

    activeWrapper = mount(App, {
      global: {
        stubs: { Teleport: true },
      },
    });
    await flushPromises();

    const newBtn = activeWrapper
      .findAll("button")
      .find((b) => b.text().includes("新建文章"));
    await newBtn!.trigger("click");
    await flushPromises();

    await activeWrapper.find(".doc-site-add-btn").trigger("click");
    await flushPromises();
    await activeWrapper
      .find<HTMLInputElement>('.site-picker-popover input[type="checkbox"]')
      .setValue(true);
    await flushPromises();

    // While bindPostSite is in flight: shows 同步中... in gray draft tone, NOT yellow site-tone-pending
    const inflightChip = activeWrapper.find(".doc-site-chip.is-planned");
    expect(inflightChip.exists()).toBe(true);
    expect(inflightChip.text()).toContain("同步中...");
    expect(inflightChip.classes()).toContain("site-tone-draft");
    expect(inflightChip.classes()).not.toContain("site-tone-pending");

    resolveBind({
      ok: true,
      docId: "doc_bind_ok",
      localFilePath: "/tmp/posts/local/new-draft.md",
      targetSites: [siteA.url],
      siteBindings: [
        {
          siteUrl: siteA.url,
          siteAlias: "mxr612.io",
          siteName: "mxr612.io",
          postId: "post-new-1",
          slug: "draft-1234",
          status: "draft",
          publishedAt: null,
          updatedAt: "2026-12-09T23:50:00.000Z",
          publicPath: "",
          hasDraft: false,
          draftUpdatedAt: null,
          syncState: "synced",
        },
      ],
      uploadedImageCount: 0,
    });
    await flushPromises();

    const boundChip = activeWrapper.find(".doc-sites-row .doc-site-chip");
    expect(boundChip.classes()).toContain("site-tone-draft");
    expect(boundChip.classes()).not.toContain("site-tone-pending");
    expect(boundChip.text()).toContain("草稿");
    const sidebarBadge = activeWrapper.find(".post-item .badge-site");
    expect(sidebarBadge.classes()).toContain("site-tone-draft");
    expect(sidebarBadge.classes()).not.toContain("site-tone-pending");
  });

  it("renders summary editor before body, auto-saves summary-only drafts, and syncs/publishes edited summary", async () => {
    const siteA = makeSite("https://mxr612.io", {
      alias: "mxr612.io",
    });
    const saveLocalFile = vi.fn().mockResolvedValue({
      filePath: "/tmp/posts/local/summary-post.md",
      id: "post-sum-1",
      docId: "doc_sum_1",
    });
    const saveDraftMulti = vi.fn().mockImplementation(async (p) => ({
      ok: true,
      docId: p.docId || "doc_sum_1",
      localFilePath: "/tmp/posts/local/summary-post.md",
      targetSites: [siteA.url],
      siteBindings: [
        {
          siteUrl: siteA.url,
          siteAlias: "mxr612.io",
          siteName: "mxr612.io",
          postId: "post-sum-1",
          slug: "summary-post",
          status: "published",
          publishedAt: "2026-12-09T10:00:00.000Z",
          updatedAt: "2026-12-09T12:00:00.000Z",
          publicPath: "/blog/summary-post",
          hasDraft: true,
          draftUpdatedAt: "2026-12-09T12:00:00.000Z",
          syncState: "synced",
        },
      ],
      results: [{ siteUrl: siteA.url, ok: true }],
      uploadedImageCount: 0,
      post: {
        id: "post-sum-1",
        docId: "doc_sum_1",
        siteUrl: siteA.url,
        targetSites: [siteA.url],
        siteBindings: [],
        slug: "summary-post",
        title: p.title,
        summary: p.summary ?? "",
        body: p.body,
        status: "published",
        tags: p.tags ?? [],
        publishedAt: "2026-12-09T10:00:00.000Z",
        updatedAt: "2026-12-09T12:00:00.000Z",
        translationStatus: "missing",
        publicPath: "/blog/summary-post",
        key: "doc:doc_sum_1",
        localFilePath: "/tmp/posts/local/summary-post.md",
        localFilename: "summary-post.md",
        syncState: "synced",
      },
    }));
    const publishMulti = vi.fn().mockResolvedValue({
      ok: true,
      docId: "doc_sum_1",
      localFilePath: "/tmp/posts/local/summary-post.md",
      targetSites: [siteA.url],
      siteBindings: [
        {
          siteUrl: siteA.url,
          siteAlias: "mxr612.io",
          siteName: "mxr612.io",
          postId: "post-sum-1",
          slug: "summary-post",
          status: "published",
          publishedAt: "2026-12-09T10:00:00.000Z",
          updatedAt: "2026-12-09T12:05:00.000Z",
          publicPath: "/blog/summary-post",
          hasDraft: false,
          draftUpdatedAt: null,
          syncState: "synced",
        },
      ],
      results: [{ siteUrl: siteA.url, ok: true }],
      uploadedImageCount: 0,
    });

    const liveWithStagedSummary: StudioPostItem = {
      id: "post-sum-1",
      docId: "doc_sum_1",
      siteUrl: siteA.url,
      targetSites: [siteA.url],
      siteBindings: [
        {
          siteUrl: siteA.url,
          siteAlias: "mxr612.io",
          siteName: "mxr612.io",
          postId: "post-sum-1",
          slug: "summary-post",
          status: "published",
          publishedAt: "2026-12-09T10:00:00.000Z",
          updatedAt: "2026-12-09T10:00:00.000Z",
          publicPath: "/blog/summary-post",
          hasDraft: true,
          draftUpdatedAt: "2026-12-09T10:30:00.000Z",
          syncState: "synced",
        },
      ],
      slug: "summary-post",
      title: "带摘要的文章",
      summary: "已发布摘要",
      body: "正文内容",
      status: "published",
      tags: [],
      bibliography: "",
      citationStyle: "apa",
      publishedAt: "2026-12-09T10:00:00.000Z",
      updatedAt: "2026-12-09T10:00:00.000Z",
      translationStatus: "missing",
      draft: {
        title: "带摘要的文章",
        summary: "暂存草稿摘要",
        body: "正文内容",
        tags: [],
        publishedAt: "2026-12-09T10:00:00.000Z",
        updatedAt: "2026-12-09T10:30:00.000Z",
      },
      hasDraft: true,
      draftUpdatedAt: "2026-12-09T10:30:00.000Z",
      publicPath: "/blog/summary-post",
      key: "doc:doc_sum_1",
      localFilePath: "/tmp/posts/local/summary-post.md",
      localFilename: "summary-post.md",
      syncState: "synced",
    };

    window.studio = makeStudioMock({
      getConfig: vi.fn().mockResolvedValue(makeConfig([siteA])),
      listPosts: vi.fn().mockResolvedValue({
        items: [liveWithStagedSummary],
        localOnly: false,
        remoteOk: true,
        authenticated: true,
        remoteError: null,
        siteStatuses: [
          {
            url: siteA.url,
            alias: "mxr612.io",
            name: "mxr612.io",
            authenticated: true,
            remoteOk: true,
            remoteError: null,
            postsEnabled: true,
          },
        ],
        workspaceDir: "/tmp/posts/local",
      }),
      saveLocalFile,
      saveDraftMulti,
      publishMulti,
    });

    activeWrapper = mount(App, {
      global: {
        stubs: { Teleport: true },
      },
    });
    await flushPromises();

    // Open the published post and verify DOM placement before body editor
    const publishedPill = activeWrapper
      .findAll(".filter-pills .pill-btn")
      .find((b) => b.text().trim() === "已发布");
    await publishedPill!.trigger("click");
    await flushPromises();
    await activeWrapper.find(".post-item").trigger("click");
    await flushPromises();

    const sheet = activeWrapper.find(".document-sheet");
    const sheetChildren = Array.from(sheet.element.children);
    const metaIdx = sheetChildren.findIndex((el) =>
      el.classList.contains("doc-meta"),
    );
    const summaryIdx = sheetChildren.findIndex((el) =>
      el.classList.contains("doc-summary-field"),
    );
    const bodyIdx = sheetChildren.findIndex((el) =>
      el.classList.contains("mock-crepe-editor"),
    );
    expect(metaIdx).toBeGreaterThanOrEqual(0);
    expect(summaryIdx).toBe(metaIdx + 1);
    expect(bodyIdx).toBe(summaryIdx + 1);

    const summaryInput =
      activeWrapper.find<HTMLTextAreaElement>(".doc-summary-input");
    expect(summaryInput.element.value).toBe("暂存草稿摘要");

    // Editing summary triggers local autosave and remote draft sync
    await summaryInput.setValue("更新后的摘要");
    await vi.advanceTimersByTimeAsync(700);
    await flushPromises();
    expect(saveLocalFile).toHaveBeenCalledWith(
      expect.objectContaining({
        post: expect.objectContaining({ summary: "更新后的摘要" }),
      }),
    );

    await vi.advanceTimersByTimeAsync(1300);
    await flushPromises();
    expect(saveDraftMulti).toHaveBeenCalledWith(
      expect.objectContaining({ summary: "更新后的摘要" }),
    );

    // Toggle Markdown source mode: summary stays before the source editor
    await activeWrapper.find(".topbar-mode-btn").trigger("click");
    await flushPromises();
    const sourceChildren = Array.from(sheet.element.children);
    const sourceSummaryIdx = sourceChildren.findIndex((el) =>
      el.classList.contains("doc-summary-field"),
    );
    const sourceEditorIdx = sourceChildren.findIndex((el) =>
      el.classList.contains("markdown-source-wrap"),
    );
    expect(sourceSummaryIdx).toBeGreaterThanOrEqual(0);
    expect(sourceEditorIdx).toBe(sourceSummaryIdx + 1);

    // Publish sends the edited summary
    const publishTrigger = activeWrapper
      .findAll(".topbar-right button")
      .find((b) => b.text().includes("更新") || b.text().includes("发布"));
    await publishTrigger!.trigger("click");
    await flushPromises();
    const confirmPublishBtn = activeWrapper.find('form button[type="submit"]');
    await confirmPublishBtn.trigger("submit");
    await flushPromises();
    expect(publishMulti).toHaveBeenCalledWith(
      expect.objectContaining({ summary: "更新后的摘要" }),
    );

    // Brand-new draft with only summary filled still auto-saves locally
    saveLocalFile.mockClear();
    const newDraftBtn = activeWrapper
      .findAll("button")
      .find((b) => b.text().includes("+ 新建"));
    await newDraftBtn!.trigger("click");
    await flushPromises();
    const freshSummaryInput =
      activeWrapper.find<HTMLTextAreaElement>(".doc-summary-input");
    expect(freshSummaryInput.element.value).toBe("");
    await freshSummaryInput.setValue("只有摘要的新草稿");
    await vi.advanceTimersByTimeAsync(700);
    await flushPromises();
    expect(saveLocalFile).toHaveBeenCalledWith(
      expect.objectContaining({
        post: expect.objectContaining({ summary: "只有摘要的新草稿" }),
      }),
    );
  });

  it("updates active draft and list item summary when enrichment regenerates a previous AI summary without overwriting author edits", async () => {
    const siteA = makeSite("https://mxr612.io");
    let enrichmentCallback: ((ev: any) => void) | null = null;

    const scheduledPost: StudioPostItem = {
      id: "post-sched-1",
      docId: "doc_sched_1",
      siteUrl: siteA.url,
      targetSites: [siteA.url],
      siteBindings: [
        {
          siteUrl: siteA.url,
          siteAlias: "mxr612.io",
          siteName: "mxr612.io",
          postId: "post-sched-1",
          slug: "scheduled-post",
          status: "published",
          publishedAt: "2026-12-17T09:00:00.000Z",
          updatedAt: "2026-12-14T17:50:00.000Z",
          publicPath: "/blog/scheduled-post",
          hasDraft: false,
          draftUpdatedAt: null,
          syncState: "synced",
        },
      ],
      slug: "scheduled-post",
      title: "两独立样本检验怎么选",
      summary: "旧 AI 摘要",
      body: "正文内容",
      status: "published",
      tags: [],
      bibliography: "",
      citationStyle: "apa",
      publishedAt: "2026-12-17T09:00:00.000Z",
      updatedAt: "2026-12-14T17:50:00.000Z",
      translationStatus: "missing",
      hasDraft: false,
      draftUpdatedAt: null,
      publicPath: "/blog/scheduled-post",
      key: "doc:doc_sched_1",
      localFilePath: "/tmp/posts/local/scheduled-post.md",
      localFilename: "scheduled-post.md",
      syncState: "synced",
    };

    window.studio = makeStudioMock({
      getConfig: vi.fn().mockResolvedValue(makeConfig([siteA])),
      listPosts: vi.fn().mockResolvedValue({
        items: [scheduledPost],
        localOnly: false,
        remoteOk: true,
        authenticated: true,
        remoteError: null,
        siteStatuses: [
          {
            url: siteA.url,
            alias: "mxr612.io",
            name: "mxr612.io",
            authenticated: true,
            remoteOk: true,
            remoteError: null,
            postsEnabled: true,
          },
        ],
        workspaceDir: "/tmp/posts/local",
      }),
      onEnrichmentUpdated: vi.fn((cb) => {
        enrichmentCallback = cb;
        return () => {
          enrichmentCallback = null;
        };
      }),
    });

    activeWrapper = mount(App, {
      global: {
        stubs: { Teleport: true },
      },
    });
    await flushPromises();
    expect(enrichmentCallback).toBeTypeOf("function");

    const publishedPill = activeWrapper
      .findAll(".filter-pills .pill-btn")
      .find((b) => b.text().trim() === "已发布");
    await publishedPill!.trigger("click");
    await flushPromises();
    await activeWrapper.find(".post-item").trigger("click");
    await flushPromises();

    const summaryInput =
      activeWrapper.find<HTMLTextAreaElement>(".doc-summary-input");
    expect(summaryInput.element.value).toBe("旧 AI 摘要");

    // Emitting regenerated AI summary updates both editor draft and list item
    enrichmentCallback!({
      type: "synced",
      docId: "doc_sched_1",
      localFilePath: "/tmp/posts/local/scheduled-post.md",
      summary: "新 AI 摘要",
      previousSummary: "旧 AI 摘要",
      summarySource: "ai",
      sourceLocale: "zh",
    });
    await flushPromises();

    expect(summaryInput.element.value).toBe("新 AI 摘要");

    const searchInput =
      activeWrapper.find<HTMLInputElement>(".search-input");
    await searchInput.setValue("新 AI 摘要");
    await flushPromises();
    expect(activeWrapper.findAll(".post-item")).toHaveLength(1);
    await searchInput.setValue("");
    await flushPromises();

    // Manually editing summary prevents subsequent AI enrichment from overwriting it
    await summaryInput.setValue("作者手写摘要");
    await flushPromises();
    enrichmentCallback!({
      type: "synced",
      docId: "doc_sched_1",
      localFilePath: "/tmp/posts/local/scheduled-post.md",
      summary: "另一条 AI 摘要",
      previousSummary: "新 AI 摘要",
      summarySource: "ai",
      sourceLocale: "zh",
    });
    await flushPromises();

    expect(summaryInput.element.value).toBe("作者手写摘要");
  });

  it("omits alias field in add-site/login forms and supports click-to-rename with Chinese & IME composition", async () => {
    const siteUrl = "https://www.psychoscales.com";
    const site = makeSite(siteUrl);
    const probeSite = vi.fn().mockResolvedValue({ ok: true, baseUrl: siteUrl });
    const loginWithPassword = vi.fn().mockResolvedValue({
      ok: true,
      siteUrl,
      postCount: 2,
      config: makeConfig([site]),
    });
    const renameSite = vi
      .fn()
      .mockResolvedValueOnce(
        makeConfig([makeSite(siteUrl, { alias: "心尺官网" })]),
      )
      .mockResolvedValueOnce(makeConfig([makeSite(siteUrl, { alias: null })]));

    window.studio = makeStudioMock({
      getConfig: vi.fn().mockResolvedValue(makeConfig([site])),
      probeSite,
      loginWithPassword,
      renameSite,
      testConnection: vi.fn().mockResolvedValue({
        ok: true,
        baseUrl: siteUrl,
        authType: "cookie",
        postCount: 2,
        features: { posts: true, comments: true, links: false },
      }),
    });

    activeWrapper = mount(App, {
      global: {
        stubs: { Teleport: true },
      },
    });
    await flushPromises();

    // 1. Open account menu and check AddSiteModal has no alias input
    await activeWrapper.find(".rail-menu-trigger").trigger("click");
    await flushPromises();
    const addSiteBtn = activeWrapper
      .findAll(".rail-popover-card button")
      .find((b) => b.text().includes("添加站点"));
    expect(addSiteBtn).toBeDefined();
    await addSiteBtn!.trigger("click");
    await flushPromises();

    const authForm = activeWrapper.find(".site-auth-form");
    expect(authForm.exists()).toBe(true);
    expect(authForm.text()).not.toContain("站点别名");
    expect(authForm.find("input[id$='-alias']").exists()).toBe(false);

    await authForm.find("input[id$='-url']").setValue(siteUrl);
    await authForm.trigger("submit.prevent");
    await flushPromises();

    // Step 2 (credentials) also has no alias input
    const step2Form = activeWrapper.find(".site-auth-form");
    expect(step2Form.text()).not.toContain("站点别名");
    expect(step2Form.find("input[id$='-alias-step2']").exists()).toBe(false);
    await step2Form.find("input[type='password']").setValue("secret-pw");
    await step2Form.trigger("submit.prevent");
    await flushPromises();

    expect(loginWithPassword).toHaveBeenCalledWith({
      url: siteUrl,
      username: "admin",
      password: "secret-pw",
    });

    // 2. Click saved site name in RailAccountMenu to rename with Chinese + IME guard
    await activeWrapper.find(".rail-menu-trigger").trigger("click");
    await flushPromises();
    const nameBtn = activeWrapper.find(".rail-site-name-btn");
    expect(nameBtn.exists()).toBe(true);
    expect(nameBtn.text()).toContain("psychoscales.com");

    await nameBtn.trigger("click");
    await flushPromises();
    const renameInput =
      activeWrapper.find<HTMLInputElement>(".rail-site-rename-input");
    expect(renameInput.exists()).toBe(true);

    // While IME is composing, Enter must NOT submit
    await renameInput.trigger("compositionstart");
    await renameInput.setValue("xinchi");
    await renameInput.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(renameSite).not.toHaveBeenCalled();
    expect(activeWrapper.find(".rail-site-rename-input").exists()).toBe(true);

    // After composition ends, Enter submits the Chinese site name
    await renameInput.trigger("compositionend");
    await renameInput.setValue("心尺官网");
    await renameInput.trigger("keydown", { key: "Enter" });
    await flushPromises();

    expect(renameSite).toHaveBeenCalledWith({
      url: siteUrl,
      alias: "心尺官网",
    });
    expect(activeWrapper.find(".rail-site-name-btn").text()).toContain("心尺官网");
    expect(activeWrapper.find(".rail-site-sub").text()).toContain(
      "psychoscales.com",
    );

    // 3. Submitting blank clears custom name back to host label
    await activeWrapper.find(".rail-site-name-btn").trigger("click");
    await flushPromises();
    const clearInput =
      activeWrapper.find<HTMLInputElement>(".rail-site-rename-input");
    await clearInput.setValue("   ");
    await clearInput.trigger("keydown", { key: "Enter" });
    await flushPromises();

    expect(renameSite).toHaveBeenLastCalledWith({
      url: siteUrl,
      alias: "",
    });
    expect(activeWrapper.find(".rail-site-name-btn").text()).toContain(
      "psychoscales.com",
    );
  });

  it("reloads clean open editor content when remote fast-forwards on refresh", async () => {
    const siteA = makeSite("https://mxr612.io", {
      alias: "mxr612.io",
    });
    const initialItem: StudioPostItem = {
      id: "post-reload-1",
      docId: "doc_reload_1",
      siteUrl: siteA.url,
      targetSites: [siteA.url],
      siteBindings: [
        {
          siteUrl: siteA.url,
          siteAlias: "mxr612.io",
          siteName: "mxr612.io",
          postId: "post-reload-1",
          slug: "travel-notes",
          status: "published",
          publishedAt: "2026-12-09T10:00:00.000Z",
          updatedAt: "2026-12-09T10:00:00.000Z",
          publicPath: "/blog/travel-notes",
          hasDraft: false,
          draftUpdatedAt: null,
          syncState: "synced",
        },
      ],
      slug: "travel-notes",
      title: "川西游记（旧标题）",
      summary: "旧摘要",
      body: "旧正文 ![img](https://old.example.com/1.jpg)\n",
      status: "published",
      tags: ["travel"],
      bibliography: "",
      citationStyle: "apa",
      publishedAt: "2026-12-09T10:00:00.000Z",
      updatedAt: "2026-12-09T10:00:00.000Z",
      translationStatus: "missing",
      publicPath: "/blog/travel-notes",
      key: "doc:doc_reload_1",
      localFilePath: "/tmp/posts/local/travel-notes.md",
      localFilename: "travel-notes.md",
      syncState: "synced",
    };
    const updatedItem: StudioPostItem = {
      ...initialItem,
      title: "川西游记（已迁移图床）",
      summary: "新摘要",
      body: "新正文 ![img](/uploads/1.webp)\n",
      tags: ["travel", "migrated"],
      status: "hidden",
      updatedAt: "2026-12-10T10:00:00.000Z",
      siteBindings: [
        {
          ...initialItem.siteBindings[0]!,
          status: "hidden",
          updatedAt: "2026-12-10T10:00:00.000Z",
          syncState: "synced",
        },
      ],
    };

    let currentItem = initialItem;
    const bridgeRefreshCallbacks: Array<() => void> = [];
    const listPosts = vi.fn().mockImplementation(async () => ({
      items: [currentItem],
      localOnly: false,
      remoteOk: true,
      authenticated: true,
      remoteError: null,
      siteStatuses: [
        {
          url: siteA.url,
          alias: "mxr612.io",
          name: "mxr612.io",
          authenticated: true,
          remoteOk: true,
          remoteError: null,
          postsEnabled: true,
        },
      ],
      workspaceDir: "/tmp/posts/local",
    }));

    window.studio = makeStudioMock({
      getConfig: vi.fn().mockResolvedValue(makeConfig([siteA])),
      listPosts,
      onBridgeRefresh: (cb) => {
        bridgeRefreshCallbacks.push(cb);
        return () => {};
      },
    });

    activeWrapper = mount(App, {
      global: {
        stubs: { Teleport: true },
      },
    });
    await flushPromises();

    const publishedPill = activeWrapper
      .findAll(".filter-pills .pill-btn")
      .find((b) => b.text().trim() === "已发布");
    await publishedPill!.trigger("click");
    await flushPromises();

    await activeWrapper.find(".post-item").trigger("click");
    await flushPromises();

    expect(
      activeWrapper.find<HTMLTextAreaElement>(".doc-title-input").element.value,
    ).toBe("川西游记（旧标题）");
    expect(
      activeWrapper.find<HTMLTextAreaElement>(".mock-crepe-editor").element
        .value,
    ).toBe("旧正文 ![img](https://old.example.com/1.jpg)\n");

    currentItem = updatedItem;
    for (const cb of bridgeRefreshCallbacks) cb();
    await flushPromises();

    expect(
      activeWrapper.find<HTMLTextAreaElement>(".doc-title-input").element.value,
    ).toBe("川西游记（已迁移图床）");
    expect(
      activeWrapper.find<HTMLTextAreaElement>(".mock-crepe-editor").element
        .value,
    ).toBe("新正文 ![img](/uploads/1.webp)\n");
  });

  it("does not overwrite dirty open editor content when remote updates arrive on refresh", async () => {
    const siteA = makeSite("https://mxr612.io", {
      alias: "mxr612.io",
    });
    const initialItem: StudioPostItem = {
      id: "post-dirty-1",
      docId: "doc_dirty_1",
      siteUrl: siteA.url,
      targetSites: [siteA.url],
      siteBindings: [
        {
          siteUrl: siteA.url,
          siteAlias: "mxr612.io",
          siteName: "mxr612.io",
          postId: "post-dirty-1",
          slug: "dirty-guard",
          status: "published",
          publishedAt: "2026-12-09T10:00:00.000Z",
          updatedAt: "2026-12-09T10:00:00.000Z",
          publicPath: "/blog/dirty-guard",
          hasDraft: false,
          draftUpdatedAt: null,
          syncState: "synced",
        },
      ],
      slug: "dirty-guard",
      title: "本地脏状态保护测试",
      summary: "",
      body: "初始正文\n",
      status: "published",
      tags: [],
      bibliography: "",
      citationStyle: "apa",
      publishedAt: "2026-12-09T10:00:00.000Z",
      updatedAt: "2026-12-09T10:00:00.000Z",
      translationStatus: "missing",
      publicPath: "/blog/dirty-guard",
      key: "doc:doc_dirty_1",
      localFilePath: "/tmp/posts/local/dirty-guard.md",
      localFilename: "dirty-guard.md",
      syncState: "synced",
    };

    let currentItem = initialItem;
    const bridgeRefreshCallbacks: Array<() => void> = [];
    window.studio = makeStudioMock({
      getConfig: vi.fn().mockResolvedValue(makeConfig([siteA])),
      listPosts: vi.fn().mockImplementation(async () => ({
        items: [currentItem],
        localOnly: false,
        remoteOk: true,
        authenticated: true,
        remoteError: null,
        siteStatuses: [
          {
            url: siteA.url,
            alias: "mxr612.io",
            name: "mxr612.io",
            authenticated: true,
            remoteOk: true,
            remoteError: null,
            postsEnabled: true,
          },
        ],
        workspaceDir: "/tmp/posts/local",
      })),
      onBridgeRefresh: (cb) => {
        bridgeRefreshCallbacks.push(cb);
        return () => {};
      },
    });

    activeWrapper = mount(App, {
      global: {
        stubs: { Teleport: true },
      },
    });
    await flushPromises();

    const publishedPill = activeWrapper
      .findAll(".filter-pills .pill-btn")
      .find((b) => b.text().trim() === "已发布");
    await publishedPill!.trigger("click");
    await flushPromises();

    await activeWrapper.find(".post-item").trigger("click");
    await flushPromises();

    const editor = activeWrapper.find<HTMLTextAreaElement>(".mock-crepe-editor");
    await editor.setValue("本地未保存的新段落");
    await flushPromises();

    currentItem = {
      ...initialItem,
      title: "远程修改的标题",
      body: "远程修改的正文\n",
      updatedAt: "2026-12-10T10:00:00.000Z",
    };
    for (const cb of bridgeRefreshCallbacks) cb();
    await flushPromises();

    expect(
      activeWrapper.find<HTMLTextAreaElement>(".doc-title-input").element.value,
    ).toBe("本地脏状态保护测试");
    expect(
      activeWrapper.find<HTMLTextAreaElement>(".mock-crepe-editor").element
        .value,
    ).toBe("本地未保存的新段落");
  });

  it("mounts 2+ configured sites in unified workspace without defaultUrl or active-site config.baseUrl and resolves editor baseUrl per post", async () => {
    const siteA = makeSite("https://alpha.example.com", { alias: "Alpha" });
    const siteB = makeSite("https://beta.example.com", { alias: "Beta" });
    const postA: StudioPostItem = {
      id: "post-a-1",
      docId: "doc_alpha_1",
      siteUrl: siteA.url,
      targetSites: [siteA.url],
      siteBindings: [
        {
          siteUrl: siteA.url,
          siteAlias: "Alpha",
          siteName: "Alpha",
          postId: "post-a-1",
          slug: "alpha-story",
          status: "published",
          publishedAt: "2026-12-10T10:00:00.000Z",
          updatedAt: "2026-12-10T10:00:00.000Z",
          publicPath: "/blog/alpha-story",
          hasDraft: false,
          draftUpdatedAt: null,
          syncState: "synced",
        },
      ],
      slug: "alpha-story",
      title: "Alpha 站点文章",
      summary: "",
      body: "![img](/uploads/a.webp)\n",
      status: "published",
      tags: [],
      bibliography: "",
      citationStyle: "apa",
      publishedAt: "2026-12-10T10:00:00.000Z",
      updatedAt: "2026-12-10T10:00:00.000Z",
      translationStatus: "missing",
      publicPath: "/blog/alpha-story",
      key: "doc:doc_alpha_1",
      localFilePath: "/tmp/posts/local/alpha-story.md",
      localFilename: "alpha-story.md",
      syncState: "synced",
    };
    const postB: StudioPostItem = {
      id: "post-b-1",
      docId: "doc_beta_1",
      siteUrl: siteB.url,
      targetSites: [siteB.url],
      siteBindings: [
        {
          siteUrl: siteB.url,
          siteAlias: "Beta",
          siteName: "Beta",
          postId: "post-b-1",
          slug: "beta-story",
          status: "published",
          publishedAt: "2026-12-11T10:00:00.000Z",
          updatedAt: "2026-12-11T10:00:00.000Z",
          publicPath: "/blog/beta-story",
          hasDraft: false,
          draftUpdatedAt: null,
          syncState: "synced",
        },
      ],
      slug: "beta-story",
      title: "Beta 站点文章",
      summary: "",
      body: "![img](/uploads/b.webp)\n",
      status: "published",
      tags: [],
      bibliography: "",
      citationStyle: "apa",
      publishedAt: "2026-12-11T10:00:00.000Z",
      updatedAt: "2026-12-11T10:00:00.000Z",
      translationStatus: "missing",
      publicPath: "/blog/beta-story",
      key: "doc:doc_beta_1",
      localFilePath: "/tmp/posts/local/beta-story.md",
      localFilename: "beta-story.md",
      syncState: "synced",
    };

    const config = makeConfig([siteA, siteB]);
    expect("baseUrl" in config).toBe(false);
    expect("isDefault" in config.sites[0]!).toBe(false);

    window.studio = makeStudioMock({
      getConfig: vi.fn().mockResolvedValue(config),
      testConnection: vi.fn().mockImplementation(async (url?: string) => ({
        ok: true,
        baseUrl: url ?? "",
        authType: "cookie",
        postCount: 1,
        features: { posts: true, comments: true, links: true },
      })),
      listPosts: vi.fn().mockResolvedValue({
        items: [postA, postB],
        localOnly: false,
        remoteOk: true,
        authenticated: true,
        remoteError: null,
        siteStatuses: [siteA, siteB].map((s) => ({
          url: s.url,
          alias: s.alias,
          name: s.alias ?? s.url,
          authenticated: true,
          remoteOk: true,
          remoteError: null,
          postsEnabled: true,
        })),
        workspaceDir: "/tmp/posts/local",
      }),
    });
    expect("switchSite" in window.studio).toBe(false);

    activeWrapper = mount(App, {
      global: {
        stubs: { Teleport: true },
      },
    });
    await flushPromises();

    expect(activeWrapper.find(".rail-trigger-host").text()).toBe("2/2");

    const publishedPill = activeWrapper
      .findAll(".filter-pills .pill-btn")
      .find((b) => b.text().trim() === "已发布");
    await publishedPill!.trigger("click");
    await flushPromises();

    const items = activeWrapper.findAll(".post-item");
    expect(items).toHaveLength(2);
    const alphaItem = items.find((i) => i.text().includes("Alpha 站点文章"));
    const betaItem = items.find((i) => i.text().includes("Beta 站点文章"));
    expect(alphaItem).toBeDefined();
    expect(betaItem).toBeDefined();

    await alphaItem!.trigger("click");
    await flushPromises();
    expect(
      activeWrapper.find(".mock-crepe-editor").attributes("data-base-url"),
    ).toBe(siteA.url);

    await betaItem!.trigger("click");
    await flushPromises();
    expect(
      activeWrapper.find(".mock-crepe-editor").attributes("data-base-url"),
    ).toBe(siteB.url);
  });

  it("unwraps reactive draft.wechatMeta so bindPostSite passes structuredClone", async () => {
    const wechatSite = makeSite("wechat://wx123456", {
      alias: "测试公众号",
      provider: "wechat",
      authType: "wechat-openapi",
      username: "wx123456",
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
    });
    const wechatMeta = {
      author: "作者甲",
      theme: "warm" as const,
      needOpenComment: true,
      onlyFansCanComment: false,
      footnoteLinks: true,
    };
    const localPost: StudioPostItem = {
      id: "",
      docId: "doc_wx_bind_1",
      siteUrl: null,
      targetSites: [],
      siteBindings: [],
      title: "待绑定公众号文章",
      summary: "摘要",
      body: "正文内容",
      status: "draft",
      tags: [],
      bibliography: "",
      citationStyle: "apa",
      publishedAt: null,
      updatedAt: "2026-12-12T00:00:00.000Z",
      translationStatus: "missing",
      key: "doc:doc_wx_bind_1",
      localFilePath: "/tmp/posts/local/wx-bind.md",
      localFilename: "wx-bind.md",
      syncState: "local-only",
      wechatMeta,
    };

    let clonedPayload: unknown = null;
    let cloneError: unknown = null;
    const bindPostSite = vi.fn().mockImplementation(async (payload) => {
      try {
        clonedPayload = structuredClone(payload);
      } catch (err) {
        cloneError = err;
        throw err;
      }
      return {
        ok: true,
        docId: "doc_wx_bind_1",
        localFilePath: "/tmp/posts/local/wx-bind.md",
        targetSites: [wechatSite.url],
        siteBindings: [
          {
            siteUrl: wechatSite.url,
            siteAlias: wechatSite.alias,
            siteName: wechatSite.alias ?? wechatSite.url,
            postId: "draft-1",
            slug: "wx-bind",
            status: "draft",
            publishedAt: null,
            updatedAt: "2026-12-12T00:01:00.000Z",
            publicPath: "",
            hasDraft: false,
            draftUpdatedAt: null,
            syncState: "synced",
          },
        ],
      };
    });

    window.studio = makeStudioMock({
      getConfig: vi.fn().mockResolvedValue(makeConfig([wechatSite])),
      testConnection: vi.fn().mockResolvedValue({
        ok: true,
        baseUrl: wechatSite.url,
        authType: "wechat-openapi",
        postCount: 0,
        features: wechatSite.features,
      }),
      listPosts: vi.fn().mockResolvedValue({
        items: [localPost],
        localOnly: false,
        remoteOk: true,
        authenticated: true,
        remoteError: null,
        siteStatuses: [
          {
            url: wechatSite.url,
            alias: wechatSite.alias,
            name: wechatSite.alias ?? wechatSite.url,
            authenticated: true,
            remoteOk: true,
            remoteError: null,
            postsEnabled: true,
          },
        ],
        workspaceDir: "/tmp/posts/local",
      }),
      readLocalFile: vi.fn().mockResolvedValue({
        id: "",
        title: localPost.title,
        summary: localPost.summary,
        body: localPost.body,
        status: "draft",
        tags: [],
        publishedAt: null,
        bibliography: "",
        citationStyle: "apa",
      }),
      saveLocalFile: vi.fn().mockResolvedValue({
        filePath: localPost.localFilePath,
        id: null,
        docId: localPost.docId,
      }),
      bindPostSite,
    });

    activeWrapper = mount(App, {
      global: {
        stubs: { Teleport: true },
      },
    });
    await flushPromises();

    const itemBtn = activeWrapper
      .findAll(".post-item")
      .find((i) => i.text().includes("待绑定公众号文章"));
    expect(itemBtn).toBeDefined();
    await itemBtn!.trigger("click");
    await flushPromises();

    await activeWrapper.find(".doc-site-add-btn").trigger("click");
    await flushPromises();

    const checkbox = activeWrapper.find<HTMLInputElement>(
      '.site-picker-popover input[type="checkbox"]',
    );
    expect(checkbox.exists()).toBe(true);
    await checkbox.setValue(true);
    await flushPromises();

    expect(bindPostSite).toHaveBeenCalledTimes(1);
    expect(cloneError).toBeNull();
    expect(clonedPayload).toMatchObject({
      siteUrl: wechatSite.url,
      wechatPayload: {
        meta: wechatMeta,
      },
    });
  });

  it("unwraps reactive publishModalTarget.wechatMeta when publishing a non-active post to WeChat", async () => {
    const wechatSite = makeSite("wechat://wx123456", {
      alias: "测试公众号",
      provider: "wechat",
      authType: "wechat-openapi",
      username: "wx123456",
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
    });
    const post1: StudioPostItem = {
      id: "",
      docId: "doc_wx_pub_1",
      siteUrl: null,
      targetSites: [],
      siteBindings: [],
      title: "当前打开的文章",
      summary: "",
      body: "正文 1",
      status: "draft",
      tags: [],
      bibliography: "",
      citationStyle: "apa",
      publishedAt: null,
      updatedAt: "2026-12-12T00:00:00.000Z",
      translationStatus: "missing",
      key: "doc:doc_wx_pub_1",
      localFilePath: "/tmp/posts/local/post-1.md",
      localFilename: "post-1.md",
      syncState: "local-only",
    };
    const post2Meta = {
      author: "作者乙",
      theme: "lapis" as const,
      needOpenComment: false,
      onlyFansCanComment: false,
      footnoteLinks: false,
    };
    const post2: StudioPostItem = {
      id: "",
      docId: "doc_wx_pub_2",
      siteUrl: null,
      targetSites: [],
      siteBindings: [],
      title: "非当前公众号文章",
      summary: "摘要 2",
      body: "正文 2",
      status: "draft",
      tags: [],
      bibliography: "",
      citationStyle: "apa",
      publishedAt: null,
      updatedAt: "2026-12-12T00:00:00.000Z",
      translationStatus: "missing",
      key: "doc:doc_wx_pub_2",
      localFilePath: "/tmp/posts/local/post-2.md",
      localFilename: "post-2.md",
      syncState: "local-only",
      wechatMeta: post2Meta,
    };

    let clonedPayload: unknown = null;
    let cloneError: unknown = null;
    const publishMulti = vi.fn().mockImplementation(async (payload) => {
      try {
        clonedPayload = structuredClone(payload);
      } catch (err) {
        cloneError = err;
        throw err;
      }
      return {
        ok: true,
        docId: "doc_wx_pub_2",
        localFilePath: post2.localFilePath,
        targetSites: [wechatSite.url],
        siteBindings: [],
        results: [
          {
            siteUrl: wechatSite.url,
            siteName: wechatSite.alias ?? wechatSite.url,
            ok: true,
            status: "published",
          },
        ],
        post: null,
      };
    });

    window.studio = makeStudioMock({
      getConfig: vi.fn().mockResolvedValue(makeConfig([wechatSite])),
      testConnection: vi.fn().mockResolvedValue({
        ok: true,
        baseUrl: wechatSite.url,
        authType: "wechat-openapi",
        postCount: 0,
        features: wechatSite.features,
      }),
      listPosts: vi.fn().mockResolvedValue({
        items: [post1, post2],
        localOnly: false,
        remoteOk: true,
        authenticated: true,
        remoteError: null,
        siteStatuses: [
          {
            url: wechatSite.url,
            alias: wechatSite.alias,
            name: wechatSite.alias ?? wechatSite.url,
            authenticated: true,
            remoteOk: true,
            remoteError: null,
            postsEnabled: true,
          },
        ],
        workspaceDir: "/tmp/posts/local",
      }),
      readLocalFile: vi.fn().mockImplementation(async (filePath: string) => {
        const match = filePath === post2.localFilePath ? post2 : post1;
        return {
          id: "",
          title: match.title,
          summary: match.summary,
          body: match.body,
          status: "draft",
          tags: [],
          publishedAt: null,
          bibliography: "",
          citationStyle: "apa",
        };
      }),
      saveLocalFile: vi.fn().mockResolvedValue({
        filePath: post1.localFilePath,
        id: null,
        docId: post1.docId,
      }),
      publishMulti,
    });

    activeWrapper = mount(App, {
      global: {
        stubs: { Teleport: true },
      },
    });
    await flushPromises();

    const items = activeWrapper.findAll(".post-item");
    const firstItem = items.find((i) => i.text().includes("当前打开的文章"));
    const secondItem = items.find((i) => i.text().includes("非当前公众号文章"));
    expect(firstItem).toBeDefined();
    expect(secondItem).toBeDefined();

    await firstItem!.trigger("click");
    await flushPromises();

    await secondItem!.trigger("contextmenu");
    await flushPromises();

    const publishMenuItem = activeWrapper
      .findAll(".context-menu-item")
      .find((b) => b.text().includes("发布"));
    expect(publishMenuItem).toBeDefined();
    await publishMenuItem!.trigger("click");
    await flushPromises();

    const checkbox = activeWrapper.find<HTMLInputElement>(
      '.publish-site-row input[type="checkbox"]',
    );
    expect(checkbox.exists()).toBe(true);
    await checkbox.setValue(true);
    await flushPromises();

    await activeWrapper.find('form button[type="submit"]').trigger("submit");
    await flushPromises();

    expect(publishMulti).toHaveBeenCalledTimes(1);
    expect(cloneError).toBeNull();
    expect(clonedPayload).toMatchObject({
      docId: "doc_wx_pub_2",
      siteUrls: [wechatSite.url],
      wechatPayload: {
        meta: post2Meta,
      },
    });
  });

  it("does not mark site offline on non-network saveDraftMulti errors such as 409 slug conflicts", async () => {
    vi.useFakeTimers();
    try {
      const siteA = makeSite("https://mxr612.io", "mxr612.io");
      const draftItem = {
        id: "post-mxr-409",
        docId: "doc_409_1",
        siteUrl: siteA.url,
        targetSites: [siteA.url],
        siteBindings: [
          {
            siteUrl: siteA.url,
            siteAlias: "mxr612.io",
            siteName: "mxr612.io",
            postId: "post-mxr-409",
            slug: "draft-0aa3848a-ac1c-43a9-b5d0-f219fe5d7c50",
            status: "draft" as const,
            publishedAt: null,
            updatedAt: "2026-12-25T05:00:00.000Z",
            publicPath: "",
            hasDraft: false,
            draftUpdatedAt: null,
            syncState: "synced" as const,
          },
        ],
        slug: "draft-0aa3848a-ac1c-43a9-b5d0-f219fe5d7c50",
        title: "非离线错误测试",
        summary: "",
        body: "Initial body",
        status: "draft" as const,
        tags: [],
        publishedAt: null,
        updatedAt: "2026-12-25T05:00:00.000Z",
        translationStatus: "missing",
        publicPath: "",
        key: "doc:doc_409_1",
        localFilePath: "/tmp/posts/local/non-offline.md",
        localFilename: "non-offline.md",
        syncState: "synced" as const,
      };

      const saveDraftMulti = vi.fn().mockResolvedValue({
        ok: false,
        docId: "doc_409_1",
        localFilePath: "/tmp/posts/local/non-offline.md",
        targetSites: [siteA.url],
        siteBindings: [],
        results: [
          {
            siteUrl: siteA.url,
            ok: false,
            offline: false,
            error: "slug already exists",
          },
        ],
        uploadedImageCount: 0,
      });

      window.studio = makeStudioMock({
        getConfig: vi.fn().mockResolvedValue(makeConfig([siteA])),
        listPosts: vi.fn().mockResolvedValue({
          items: [draftItem],
          localOnly: false,
          remoteOk: true,
          authenticated: true,
          remoteError: null,
          siteStatuses: [
            {
              url: siteA.url,
              alias: "mxr612.io",
              name: "mxr612.io",
              authenticated: true,
              remoteOk: true,
              remoteError: null,
              postsEnabled: true,
            },
          ],
          workspaceDir: "/tmp/posts/local",
        }),
        readLocalFile: vi.fn().mockResolvedValue({
          filePath: "/tmp/posts/local/non-offline.md",
          title: "非离线错误测试",
          body: "Initial body",
          status: "draft",
          tags: [],
          publishedAt: null,
        }),
        saveLocalFile: vi.fn().mockResolvedValue({
          filePath: "/tmp/posts/local/non-offline.md",
          id: "post-mxr-409",
          docId: "doc_409_1",
        }),
        saveDraftMulti,
      });

      activeWrapper = mount(App, {
        global: {
          stubs: { Teleport: true },
        },
      });
      await flushPromises();

      await activeWrapper.find(".post-item").trigger("click");
      await flushPromises();

      const editor = activeWrapper.find<HTMLTextAreaElement>(".mock-crepe-editor");
      await editor.setValue("Updated body triggers conflict");
      await flushPromises();

      await vi.advanceTimersByTimeAsync(900);
      await flushPromises();
      await vi.advanceTimersByTimeAsync(1300);
      await flushPromises();

      expect(saveDraftMulti).toHaveBeenCalledTimes(1);
      const chip = activeWrapper.find(".doc-sites-row .doc-site-chip");
      expect(chip.classes()).not.toContain("site-tone-pending");
      expect(chip.text()).not.toContain("待同步");
      expect(activeWrapper.find(".post-item .badge-site").classes()).not.toContain(
        "site-tone-pending",
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
