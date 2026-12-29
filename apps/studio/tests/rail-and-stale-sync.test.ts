// @vitest-environment happy-dom
import { defineComponent, h } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import RailAccountMenu from "../src/components/RailAccountMenu.vue";
import PostsWorkspace from "../src/components/PostsWorkspace.vue";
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
    },
    setup(props, { expose }) {
      expose({
        takePendingMarkdown: () => props.modelValue,
        scrollToHeading: () => {},
        insertCitation: () => {},
      });
      return () => h("textarea", { class: "mock-editor", value: props.modelValue });
    },
  }),
}));

function makeSite(
  url: string,
  overrides: Partial<StudioSiteEntry> = {},
): StudioSiteEntry {
  return {
    url,
    alias: null,
    authType: "bearer",
    username: "admin",
    updatedAt: null,
    features: { posts: true, comments: false, links: false },
    detectedFeatures: { posts: true, comments: false, links: false },
    ...overrides,
  };
}

function makeConfig(sites: StudioSiteEntry[]): StudioConfigView {
  return {
    configPath: "/tmp/blog-studio-test/config.json",
    features: { posts: true, comments: false, links: false },
    sites,
    bridge: { running: false, bridgeFilePath: "" },
  };
}

function makeStudioStub(overrides: Partial<StudioApi> = {}): StudioApi {
  const noop = () => () => {};
  return {
    getPreferences: vi
      .fn()
      .mockResolvedValue({ theme: "light", shouldUseDarkColors: false }),
    setTheme: vi.fn().mockResolvedValue({ theme: "light", shouldUseDarkColors: false }),
    setLocale: vi.fn().mockResolvedValue({ locale: "zh" }),
    getInstallStatus: vi.fn().mockResolvedValue({
      version: "3.5.0",
      cli: { installed: true, isSymlink: true, pointsToBundled: true, isNewerThanBundled: false, path: "" },
      skill: { targets: [] },
    }),
    getUpdateState: vi.fn().mockResolvedValue({
      status: "idle",
      currentVersion: "3.5.0",
      latestVersion: null,
      releaseUrl: null,
      releaseNotes: null,
      publishedAt: null,
      downloadUrl: null,
      progress: 0,
      error: null,
      inPlaceTarget: null,
    }),
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(),
    installUpdate: vi.fn(),
    dismissUpdate: vi.fn(),
    openExternal: vi.fn(),
    onUpdateStateChanged: noop,
    getConfig: vi.fn().mockResolvedValue(makeConfig([])),
    onConfigChanged: noop,
    testConnection: vi.fn().mockResolvedValue({
      ok: true,
      baseUrl: "https://www.mxr612.io",
      authType: "bearer",
      postCount: 149,
      features: { posts: true, comments: false, links: false },
    }),
    logout: vi.fn(),
    renameSite: vi.fn(),
    listPosts: vi.fn().mockResolvedValue({
      items: [],
      localOnly: false,
      remoteOk: true,
      authenticated: true,
      authInvalid: false,
      remoteError: null,
      siteStatuses: [],
      workspaceDir: "/tmp/ws",
    }),
    getPost: vi.fn(),
    savePostDraft: vi.fn(),
    saveDraftMulti: vi.fn(),
    saveRemote: vi.fn(),
    publishMulti: vi.fn(),
    discardDraft: vi.fn(),
    archivePost: vi.fn(),
    archiveMulti: vi.fn(),
    readLocalFile: vi.fn(),
    saveLocalFile: vi.fn(),
    deleteLocalFile: vi.fn(),
    onWorkspaceChanged: noop,
    onBridgeDraftPatch: noop,
    onBridgeRefresh: noop,
    onFlushBeforeClose: noop,
    onMenuCommand: noop,
    listAgentThreads: vi.fn().mockResolvedValue([]),
    listAgentComments: vi.fn().mockResolvedValue([]),
    onAgentEvent: noop,
    getZoteroBinding: vi.fn().mockResolvedValue(null),
    readBibPool: vi.fn().mockResolvedValue(""),
    writeBibPool: vi.fn().mockResolvedValue(undefined),
    syncBridgeDraft: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as StudioApi;
}

describe("RailAccountMenu connection verification stability", () => {
  beforeEach(() => {
    resetLocaleState();
    applyLocalePreference("zh");
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    resetLocaleState();
  });

  it("does not discard or duplicate an in-flight verification on window focus, and respects cooldown once connected", async () => {
    let resolveFirst!: (value: unknown) => void;
    const testConnection = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );
    (window as unknown as { studio: StudioApi }).studio = makeStudioStub({
      testConnection,
    });

    const config = makeConfig([
      makeSite("https://www.mxr612.io", { alias: "mxr612" }),
    ]);
    const wrapper = mount(RailAccountMenu, {
      props: {
        config,
        theme: "light",
        pinned: true,
      },
    });
    await flushPromises();
    expect(testConnection).toHaveBeenCalledTimes(1);

    // Focus fires while mxr612 is still verifying: must NOT start a second check or bump verifySeq
    window.dispatchEvent(new Event("focus"));
    await flushPromises();
    expect(testConnection).toHaveBeenCalledTimes(1);

    // Original promise resolves -> transitions to 已连接!
    resolveFirst({
      ok: true,
      baseUrl: "https://www.mxr612.io",
      authType: "bearer",
      postCount: 149,
      features: { posts: true, comments: false, links: false },
    });
    await flushPromises();
    expect(wrapper.html()).toContain("已连接");
    expect(wrapper.html()).toContain("149");

    // Focus right after connecting -> skipped due to cooldown
    window.dispatchEvent(new Event("focus"));
    await flushPromises();
    expect(testConnection).toHaveBeenCalledTimes(1);

    // After 31s cooldown expires -> focus triggers a fresh check
    vi.advanceTimersByTime(31_000);
    window.dispatchEvent(new Event("focus"));
    await flushPromises();
    expect(testConnection).toHaveBeenCalledTimes(2);

    wrapper.unmount();
  });
});

describe("PostsWorkspace focus coalescing and metadataOnly hydration", () => {
  beforeEach(() => {
    resetLocaleState();
    applyLocalePreference("zh");
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    resetLocaleState();
  });

  it("coalesces rapid window focus refreshes and hydrates metadataOnly multi-site posts via getPost", async () => {
    const blogA = "https://www.mxr612.io";
    const blogB = "https://www.psychoscales.com";
    const item: StudioPostItem = {
      key: "doc:doc_meta",
      docId: "doc_meta",
      id: "65f1a2b3c4d5e6f708192021",
      siteUrl: blogA,
      targetSites: [blogA, blogB],
      siteBindings: [
        {
          siteUrl: blogA,
          siteAlias: "mxr612",
          siteName: "mxr612",
          postId: "65f1a2b3c4d5e6f708192021",
          slug: "meta-post",
          status: "published",
          publishedAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
          publicPath: "/blog/meta-post",
          hasDraft: false,
          draftUpdatedAt: null,
          syncState: "remote-only",
        },
        {
          siteUrl: blogB,
          siteAlias: "psychoscales",
          siteName: "psychoscales",
          postId: "65f1a2b3c4d5e6f708192022",
          slug: "meta-post",
          status: "draft",
          publishedAt: null,
          updatedAt: "2026-12-01T00:00:00.000Z",
          publicPath: "",
          hasDraft: false,
          draftUpdatedAt: null,
          syncState: "remote-only",
        },
      ],
      slug: "meta-post",
      title: "Metadata Only Post",
      summary: "Summary",
      body: "",
      status: "published",
      tags: ["ops"],
      publishedAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      translationStatus: "missing",
      publicPath: "/blog/meta-post",
      localFilePath: null,
      localFilename: null,
      syncState: "remote-only",
      metadataOnly: true,
    };

    const listPosts = vi.fn().mockResolvedValue({
      items: [item],
      localOnly: false,
      remoteOk: true,
      authenticated: true,
      authInvalid: false,
      remoteError: null,
      siteStatuses: [
        {
          url: blogA,
          alias: "mxr612",
          name: "mxr612",
          authenticated: true,
          authInvalid: false,
          remoteOk: true,
          remoteError: null,
          postsEnabled: true,
        },
        {
          url: blogB,
          alias: "psychoscales",
          name: "psychoscales",
          authenticated: true,
          authInvalid: false,
          remoteOk: true,
          remoteError: null,
          postsEnabled: true,
        },
      ],
      workspaceDir: "/tmp/ws",
    });
    const getPost = vi.fn().mockResolvedValue({
      ...item,
      body: "# Hydrated Full Body\n\nLoaded on demand.",
      metadataOnly: false,
    });

    (window as unknown as { studio: StudioApi }).studio = makeStudioStub({
      listPosts,
      getPost,
    });

    const wrapper = mount(PostsWorkspace, {
      props: {
        config: makeConfig([
          makeSite(blogA, { alias: "mxr612" }),
          makeSite(blogB, { alias: "psychoscales" }),
        ]),
        active: true,
        focusRefreshSeq: 0,
      },
    });
    await flushPromises();
    const initialCalls = listPosts.mock.calls.length;

    // Rapid duplicate focus events are throttled by FOCUS_SYNC_COOLDOWN_MS
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
    await flushPromises();
    expect(listPosts.mock.calls.length - initialCalls).toBe(1);

    // Clicking a metadataOnly multi-site item hydrates full body via getPost
    const row = wrapper.find(".post-item");
    expect(row.exists()).toBe(true);
    await row.trigger("click");
    await flushPromises();
    expect(getPost).toHaveBeenCalledWith({
      siteUrl: blogA,
      id: "65f1a2b3c4d5e6f708192021",
    });
    expect(wrapper.find(".mock-editor").element.getAttribute("value") || (wrapper.find(".mock-editor").element as HTMLTextAreaElement).value).toContain(
      "Hydrated Full Body",
    );

    wrapper.unmount();
  });
});
