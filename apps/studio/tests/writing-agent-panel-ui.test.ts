// @vitest-environment happy-dom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyLocalePreference, resetLocaleState } from "../src/i18n";
import AgentCommentsPanel from "../src/components/AgentCommentsPanel.vue";
import type {
  AgentCommentThreadDetail,
  AgentCommentThreadSummary,
  AgentSettingsView,
  AgentStreamEvent,
  SelectionAnchor,
} from "../src/types/studio";

const SAMPLE_ANCHOR: SelectionAnchor = {
  exact: "这是一段待修改的原文",
  prefix: "前文 ",
  suffix: " 后文",
  headingPath: ["引言"],
  approxCharOffset: 10,
};

function makeSettings(overrides: Partial<AgentSettingsView> = {}): AgentSettingsView {
  return {
    source: "pi",
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    models: ["claude-sonnet-4-5"],
    baseUrl: "",
    piProvider: "psm",
    piModel: "MiniMax-M4",
    cacheRetention: "short",
    thinkingLevel: "off",
    editPermission: "propose",
    configured: true,
    hasApiKey: false,
    apiKeyMask: "",
    activeProviderLabel: "Custom Relay",
    activeModelLabel: "MiniMax-M4",
    presets: [],
    localPi: {
      detected: true,
      dirPath: "/tmp/.pi/agent",
      defaultProvider: "psm",
      defaultModel: "MiniMax-M4",
      providers: [
        {
          id: "psm",
          label: "Custom Relay",
          api: "openai-completions",
          baseUrl: "https://relay.example.com/v1",
          hasAuth: true,
          authSource: "models.json",
          models: [
            {
              id: "MiniMax-M4",
              name: "MiniMax-M4",
              reasoning: true,
              supportedThinkingLevels: ["low", "medium", "high", "xhigh"],
            },
            {
              id: "gpt-4.1-mini",
              name: "gpt-4.1-mini",
              reasoning: false,
              supportedThinkingLevels: ["off"],
            },
          ],
        },
      ],
    },
    ...overrides,
  };
}

function makeThreadDetail(
  id: string,
  docKey: string,
  prompt: string,
  overrides: Partial<AgentCommentThreadDetail> = {},
): AgentCommentThreadDetail {
  const now = "2026-12-18T02:00:00.000Z";
  return {
    id,
    docKey,
    scopeType: "selection",
    status: "open",
    title: prompt.slice(0, 20),
    anchor: SAMPLE_ANCHOR,
    anchorStatus: "attached",
    editPermission: "propose",
    thinkingLevel: "low",
    modelSource: "pi",
    modelProvider: "psm",
    modelId: "MiniMax-M4",
    pendingProposalCount: 0,
    isStreaming: false,
    usageStats: {
      turns: 1,
      inputTokens: 100,
      outputTokens: 50,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    },
    createdAt: now,
    updatedAt: now,
    messages: [
      {
        id: `u_${id}`,
        role: "user",
        text: prompt,
        timestamp: 1,
      },
      {
        id: `a_${id}`,
        role: "assistant",
        text: "已润色完成。",
        timestamp: 2,
      },
    ],
    proposals: [],
    ...overrides,
  };
}

describe("AgentCommentsPanel UI boundaries & model thinking options", () => {
  let wrapper: VueWrapper<any> | null = null;

  beforeEach(() => {
    applyLocalePreference("zh");
  });

  afterEach(() => {
    resetLocaleState();
    wrapper?.unmount();
    wrapper = null;
    document.body.innerHTML = "";
    delete (window as any).studio;
  });

  it("preserves composer draft and displays cleaned error when turn 1 fails, then orders threads-updated before clearing on retry", async () => {
    const listeners = new Set<(event: AgentStreamEvent) => void>();
    const emitEvent = (event: AgentStreamEvent) => {
      for (const cb of listeners) cb(event);
    };

    let storedThreads: AgentCommentThreadSummary[] = [];
    let attempt = 0;
    let inFlightOrder: string[] = [];

    const createAgentComment = vi.fn(async (payload: any) => {
      attempt += 1;
      if (attempt === 1) {
        const failedDetail = makeThreadDetail(
          "cmt_fail_1",
          payload.docKey,
          payload.prompt,
          { isStreaming: true },
        );
        emitEvent({
          type: "comment_created",
          docKey: payload.docKey,
          commentId: "cmt_fail_1",
          clientRequestId: payload.clientRequestId,
          thread: failedDetail,
        });
        await nextTick();
        inFlightOrder = [...order];

        emitEvent({
          type: "turn_error",
          docKey: payload.docKey,
          commentId: "cmt_fail_1",
          error:
            "模型未返回有效回复内容（可能因上下文异常或服务端空响应），请重试。",
        });
        storedThreads = [];
        emitEvent({
          type: "comments_changed",
          docKey: payload.docKey,
        });
        throw new Error(
          "Error invoking remote method 'agent:createComment': Error: 模型未返回有效回复内容（可能因上下文异常或服务端空响应），请重试。",
        );
      }

      const okDetail = makeThreadDetail("cmt_ok_2", payload.docKey, payload.prompt);
      const { messages: _m, proposals: _p, ...summary } = okDetail;
      storedThreads = [summary];
      emitEvent({
        type: "comment_created",
        docKey: payload.docKey,
        commentId: "cmt_ok_2",
        clientRequestId: payload.clientRequestId,
        thread: { ...okDetail, isStreaming: true },
      });
      emitEvent({
        type: "turn_end",
        docKey: payload.docKey,
        commentId: "cmt_ok_2",
        thread: okDetail,
        aborted: false,
      });
      emitEvent({
        type: "comments_changed",
        docKey: payload.docKey,
      });
      return okDetail;
    });

    (window as any).studio = {
      getAgentSettings: vi.fn(async () => makeSettings()),
      listAgentComments: vi.fn(async () => storedThreads),
      getAgentComment: vi.fn(async () => null),
      createAgentComment,
      onAgentEvent: vi.fn((cb: (event: AgentStreamEvent) => void) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      }),
    };

    const order: string[] = [];
    const hostProps: Record<string, unknown> = {
      docKey: "post:1",
      docTitle: "测试文章",
      docTags: [],
      docBody: "这是一段待修改的原文",
      docRevision: 1,
      settingsConfigured: true,
      defaultEditPermission: "propose",
      anchorOffsets: {},
      pendingSelectionAnchor: SAMPLE_ANCHOR,
      pendingSelectionTop: 120,
      documentComposerOpen: false,
      selectedCommentId: null,
      "onThreads-updated": () => order.push("threads-updated"),
      "onClear-pending-selection": () => order.push("clear-pending-selection"),
      "onClear-document-composer": () => order.push("clear-document-composer"),
    };

    wrapper = mount(AgentCommentsPanel, {
      props: hostProps as any,
      attachTo: document.body,
    });
    await flushPromises();
    order.length = 0;

    const textarea = wrapper.find(".agent-composer-card textarea.agent-textarea");
    expect(textarea.exists()).toBe(true);
    await textarea.setValue("请帮我润色这段话");
    await wrapper.find("form.agent-composer-card").trigger("submit");
    await flushPromises();

    // Composer must NOT be cleared while turn 1 is in flight or after it fails
    expect(inFlightOrder).toEqual(["threads-updated"]);
    expect(order).not.toContain("clear-pending-selection");
    expect(order).not.toContain("clear-document-composer");
    const restoredTextarea = wrapper.find(
      ".agent-composer-card textarea.agent-textarea",
    );
    expect(restoredTextarea.exists()).toBe(true);
    expect((restoredTextarea.element as HTMLTextAreaElement).value).toBe(
      "请帮我润色这段话",
    );
    const errEl = wrapper.find(".agent-composer-card .agent-error-text");
    expect(errEl.exists()).toBe(true);
    expect(errEl.text()).toBe(
      "模型未返回有效回复内容（可能因上下文异常或服务端空响应），请重试。",
    );
    expect(wrapper.findAll(".agent-card-expanded")).toHaveLength(0);

    // Retry and succeed: threads-updated must fire before clearing composer
    order.length = 0;
    await wrapper.find("form.agent-composer-card").trigger("submit");
    await flushPromises();

    const threadsIdx = order.indexOf("threads-updated");
    const clearSelIdx = order.indexOf("clear-pending-selection");
    const clearDocIdx = order.indexOf("clear-document-composer");
    expect(threadsIdx).toBeGreaterThanOrEqual(0);
    expect(clearSelIdx).toBeGreaterThan(threadsIdx);
    expect(clearDocIdx).toBeGreaterThan(threadsIdx);
  });

  it("filters thinking options to the active model's supportedThinkingLevels and hides thinking for non-reasoning models", async () => {
    let settings = makeSettings();
    const createAgentComment = vi.fn(async (payload: any) =>
      makeThreadDetail("cmt_1", payload.docKey, payload.prompt, {
        thinkingLevel: payload.thinkingLevel,
      }),
    );

    (window as any).studio = {
      getAgentSettings: vi.fn(async () => settings),
      saveAgentSettings: vi.fn(async (patch: any) => {
        settings = {
          ...settings,
          ...patch,
          activeModelLabel: patch.piModel ?? settings.activeModelLabel,
        };
        return settings;
      }),
      listAgentComments: vi.fn(async () => []),
      getAgentComment: vi.fn(async () => null),
      createAgentComment,
      onAgentEvent: vi.fn(() => () => {}),
    };

    wrapper = mount(AgentCommentsPanel, {
      props: {
        docKey: "post:2",
        docTitle: "测试文章",
        docTags: [],
        docBody: "正文",
        docRevision: 1,
        settingsConfigured: true,
        defaultEditPermission: "propose",
        anchorOffsets: {},
        pendingSelectionAnchor: SAMPLE_ANCHOR,
        pendingSelectionTop: 80,
        documentComposerOpen: false,
        selectedCommentId: null,
      },
      attachTo: document.body,
    });
    await flushPromises();

    // MiniMax-M4 does not support off/minimal -> clamped to low
    const summaryLabel = wrapper.find(
      ".agent-composer-card .agent-footer-control-model-label",
    );
    expect(summaryLabel.text()).toBe("MiniMax-M4 · 低");

    // Open footer popover and verify only supported thinking options are rendered
    await wrapper.find(".agent-composer-card .agent-footer-settings-btn").trigger("click");
    await nextTick();
    const popover = document.body.querySelector(".agent-settings-popover");
    expect(popover).not.toBeNull();
    const thinkingBtns = Array.from(
      popover!.querySelectorAll('[aria-label="思考强度"] button'),
    ).map((b) => b.textContent?.trim());
    expect(thinkingBtns).toEqual(["低", "中", "高", "极高"]);

    // Submit while MiniMax-M4 is active -> sends clamped thinkingLevel "low"
    await wrapper
      .find(".agent-composer-card textarea.agent-textarea")
      .setValue("测试夹断思考级别");
    await wrapper.find("form.agent-composer-card").trigger("submit");
    await flushPromises();
    expect(createAgentComment).toHaveBeenCalledWith(
      expect.objectContaining({
        modelProvider: "psm",
        modelId: "MiniMax-M4",
        thinkingLevel: "low",
      }),
    );

    // Switch to non-reasoning model gpt-4.1-mini -> thinking controls disappear
    const modelButtons = Array.from(
      document.body.querySelectorAll(".agent-settings-popover-models button"),
    );
    const nonReasoningBtn = modelButtons.find((b) =>
      b.textContent?.includes("gpt-4.1-mini"),
    ) as HTMLButtonElement | undefined;
    expect(nonReasoningBtn).toBeTruthy();
    nonReasoningBtn!.click();
    await flushPromises();

    expect(
      wrapper
        .find(".agent-composer-card .agent-footer-control-model-label")
        .text(),
    ).toBe("gpt-4.1-mini");
    expect(
      document.body.querySelector('.agent-settings-popover [aria-label="思考强度"]'),
    ).toBeNull();
  });
});
