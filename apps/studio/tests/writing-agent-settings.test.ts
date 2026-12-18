import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  readLocalPiConfig,
  resolveActivePiSelection,
  toPublicPiConfigView,
} from "../electron/agent/pi-config.mjs";
import {
  listUpstreamModels,
  readAgentSettings,
  resolveEffectiveAgentRuntime,
  resolvePiModel,
  toPublicAgentSettings,
  writeAgentSettings,
} from "../electron/agent/settings.mjs";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("writing-agent private settings & Pi model resolution", () => {
  it("persists settings atomically with 0o600 permissions, masks API keys, and preserves untouched keys", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "blog-studio-agent-cfg-"));
    tempDirs.push(dir);
    const settingsPath = path.join(dir, "agent-settings.json");

    const saved1 = await writeAgentSettings(settingsPath, {
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: "sk-ant-secret-123456",
      cacheRetention: "long",
      thinkingLevel: "medium",
    });

    if (process.platform !== "win32") {
      const info = await stat(settingsPath);
      expect(info.mode & 0o777).toBe(0o600);
    }

    const pub1 = toPublicAgentSettings(saved1);
    expect(pub1.configured).toBe(true);
    expect(pub1.hasApiKey).toBe(true);
    expect(pub1.apiKeyMask).toBe("sk-a••••3456");
    expect(JSON.stringify(pub1)).not.toContain("sk-ant-secret-123456");

    // Partial save without apiKey preserves existing apiKey
    const saved2 = await writeAgentSettings(settingsPath, {
      model: "claude-opus-4-6",
    });
    expect(saved2.apiKey).toBe("sk-ant-secret-123456");
    expect(saved2.model).toBe("claude-opus-4-6");

    // Explicit clearApiKey clears secret
    const saved3 = await writeAgentSettings(settingsPath, {
      clearApiKey: true,
    });
    expect(saved3.apiKey).toBe("");
    expect(toPublicAgentSettings(saved3).configured).toBe(false);

    const reloaded = await readAgentSettings(settingsPath);
    expect(reloaded.provider).toBe("anthropic");
    expect(reloaded.apiKey).toBe("");
    expect(reloaded.editPermission).toBe("propose");

    // editPermission persists valid values and normalizes invalid ones
    const askSaved = await writeAgentSettings(settingsPath, {
      editPermission: "ask",
    });
    expect(askSaved.editPermission).toBe("ask");
    expect(toPublicAgentSettings(askSaved).editPermission).toBe("ask");

    const autoSaved = await writeAgentSettings(settingsPath, {
      editPermission: "auto",
    });
    expect(autoSaved.editPermission).toBe("auto");
    expect(resolveEffectiveAgentRuntime(autoSaved).editPermission).toBe("auto");

    const invalidSaved = await writeAgentSettings(settingsPath, {
      editPermission: "bogus" as any,
    });
    expect(invalidSaved.editPermission).toBe("propose");
  });

  it("resolves built-in and custom Pi models across all 5 providers", () => {
    const anthropic = resolvePiModel({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      baseUrl: "https://proxy.example.com",
    });
    expect(anthropic.api).toBe("anthropic-messages");
    expect(anthropic.baseUrl).toBe("https://proxy.example.com");

    const openai = resolvePiModel({
      provider: "openai",
      model: "gpt-4.1",
      baseUrl: "",
    });
    expect(openai.api).toBe("openai-responses");

    const google = resolvePiModel({
      provider: "google",
      model: "gemini-2.5-pro",
      baseUrl: "",
    });
    expect(google.api).toBe("google-generative-ai");

    const deepseek = resolvePiModel({
      provider: "deepseek",
      model: "deepseek-chat",
      baseUrl: "",
    });
    expect(deepseek.api).toBe("openai-completions");
    expect(deepseek.baseUrl).toBe("https://api.deepseek.com");

    const compat = resolvePiModel({
      provider: "openai-compatible",
      model: "qwen-max",
      baseUrl: "http://127.0.0.1:11434/v1",
    });
    expect(compat.api).toBe("openai-completions");
    expect(compat.baseUrl).toBe("http://127.0.0.1:11434/v1");
  });

  it("reads local ~/.pi/agent config safely, strips secrets from public views, clamps thinkingLevel, and preserves App keys across source switches", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "blog-studio-pi-cfg-"));
    tempDirs.push(dir);
    const piDir = path.join(dir, "pi-agent");
    const settingsPath = path.join(dir, "agent-settings.json");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(piDir, { recursive: true });

    await writeFile(
      path.join(piDir, "settings.json"),
      JSON.stringify({
        defaultProvider: "psm",
        defaultModel: "deepseek-flash",
      }),
    );

    await writeFile(
      path.join(piDir, "auth.json"),
      JSON.stringify({
        openai: { type: "api_key", key: "sk-auth-openai-secret" },
        anthropic: { type: "oauth", access: "oauth-token-secret" },
      }),
    );

    await writeFile(
      path.join(piDir, "models.json"),
      JSON.stringify({
        providers: {
          psm: {
            name: "Custom Relay",
            baseUrl: "https://relay.example.com/v1/",
            api: "openai-completions",
            apiKey: "sk-models-literal-secret",
            models: [
              {
                id: "deepseek-flash",
                name: "DeepSeek Flash",
                reasoning: true,
                // Deliberately omits cost; includes null entries & extra 'max' key
                thinkingLevelMap: {
                  off: null,
                  minimal: null,
                  low: "low",
                  medium: null,
                  high: "high",
                  xhigh: null,
                  max: "max",
                },
              },
              {
                id: "minimax-m4",
                name: "MiniMax-M4",
                reasoning: true,
                thinkingLevelMap: {
                  off: null,
                  minimal: null,
                  low: "low",
                  medium: "medium",
                  high: "high",
                  xhigh: "xhigh",
                },
              },
            ],
          },
          "env-provider": {
            baseUrl: "https://env.example.com/v1",
            api: "openai-completions",
            apiKey: "CUSTOM_PI_KEY",
            models: [{ id: "env-model" }],
          },
          "cmd-provider": {
            baseUrl: "https://cmd.example.com/v1",
            api: "openai-completions",
            apiKey: "!echo should_never_execute",
            models: [{ id: "cmd-model" }],
          },
        },
      }),
    );

    const localPi = readLocalPiConfig({
      piAgentDir: piDir,
      env: { CUSTOM_PI_KEY: "sk-from-env-secret" },
    });

    expect(localPi.detected).toBe(true);
    expect(localPi.providers.map((p: { id: string }) => p.id)).toEqual([
      "psm",
      "env-provider",
      "cmd-provider",
      "openai",
      "anthropic",
    ]);

    const cmdProv = localPi.providers.find(
      (p: { id: string }) => p.id === "cmd-provider",
    );
    expect(cmdProv?.hasAuth).toBe(false);
    expect(cmdProv?.apiKey).toBe("");

    const envProv = localPi.providers.find(
      (p: { id: string }) => p.id === "env-provider",
    );
    expect(envProv?.authSource).toBe("env");
    expect(envProv?.apiKey).toBe("sk-from-env-secret");

    // Public view MUST strip all secrets and expose supported thinking levels
    const pubPi = toPublicPiConfigView(localPi);
    const pubJson = JSON.stringify(pubPi);
    expect(pubJson).not.toContain("sk-models-literal-secret");
    expect(pubJson).not.toContain("sk-auth-openai-secret");
    expect(pubJson).not.toContain("oauth-token-secret");
    expect(pubJson).not.toContain("sk-from-env-secret");
    const pubPsm = pubPi.providers.find((p) => p.id === "psm");
    expect(
      pubPsm?.models.find((m) => m.id === "deepseek-flash")
        ?.supportedThinkingLevels,
    ).toEqual(["low", "high"]);
    expect(
      pubPsm?.models.find((m) => m.id === "minimax-m4")
        ?.supportedThinkingLevels,
    ).toEqual(["low", "medium", "high", "xhigh"]);
    const pubEnv = pubPi.providers.find((p) => p.id === "env-provider");
    expect(pubEnv?.models[0]?.supportedThinkingLevels).toEqual(["off"]);

    // Default selection picks psm / deepseek-flash
    const sel = resolveActivePiSelection(localPi);
    expect(sel.configured).toBe(true);
    expect(sel.providerId).toBe("psm");
    expect(sel.model?.baseUrl).toBe("https://relay.example.com/v1");
    expect(sel.model?.cost).toEqual({
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    });

    // Save App settings first -> switch to Pi -> switch back to App -> App key survives!
    await writeAgentSettings(settingsPath, {
      source: "app",
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: "sk-app-owned-key",
    });

    const piSaved = await writeAgentSettings(settingsPath, {
      source: "pi",
      piProvider: "psm",
      piModel: "deepseek-flash",
      thinkingLevel: "medium",
    });

    const runtime = resolveEffectiveAgentRuntime(piSaved, {
      piAgentDir: piDir,
      env: {},
    });
    expect(runtime.configured).toBe(true);
    expect(runtime.apiKey).toBe("sk-models-literal-secret");
    // 'medium' is null in deepseek-flash's thinkingLevelMap -> clamped cleanly to 'high'
    expect(runtime.thinkingLevel).toBe("high");

    // MiniMax-M4 disallows off/minimal (clamped to low) and preserves xhigh
    const m4OffRuntime = resolveEffectiveAgentRuntime(
      { ...piSaved, piModel: "minimax-m4", thinkingLevel: "off" },
      { piAgentDir: piDir, env: {} },
    );
    expect(m4OffRuntime.thinkingLevel).toBe("low");

    const m4XhighRuntime = resolveEffectiveAgentRuntime(
      { ...piSaved, piModel: "minimax-m4", thinkingLevel: "xhigh" },
      { piAgentDir: piDir, env: {} },
    );
    expect(m4XhighRuntime.thinkingLevel).toBe("xhigh");

    const pubSettings = toPublicAgentSettings(piSaved, { localPi });
    expect(pubSettings.source).toBe("pi");
    expect(pubSettings.configured).toBe(true);
    expect(pubSettings.activeProviderLabel).toBe("Custom Relay");
    expect(pubSettings.activeModelLabel).toBe("DeepSeek Flash");
    expect(JSON.stringify(pubSettings)).not.toContain("sk-models-literal-secret");
    expect(JSON.stringify(pubSettings)).not.toContain("sk-app-owned-key");

    const backToApp = await writeAgentSettings(settingsPath, { source: "app" });
    expect(backToApp.apiKey).toBe("sk-app-owned-key");
  });

  it("defaults to local Pi, treats App vendors as a vendor choice, and keeps a normalized multi-model list", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "blog-studio-vendor-"));
    tempDirs.push(dir);
    const settingsPath = path.join(dir, "agent-settings.json");

    // Fresh install defaults to local Pi
    const fresh = await readAgentSettings(settingsPath);
    expect(fresh.source).toBe("pi");

    // Choosing an App vendor implies source "app"; list is deduped and contains the default model
    const saved = await writeAgentSettings(settingsPath, {
      provider: "openai",
      models: [" gpt-4.1 ", "o3", "gpt-4.1", ""],
      model: "o3",
      apiKey: "sk-openai",
    });
    expect(saved.source).toBe("app");
    expect(saved.models).toEqual(["gpt-4.1", "o3"]);
    expect(saved.model).toBe("o3");
    const pubApp = toPublicAgentSettings(saved);
    expect(pubApp.models).toEqual(["gpt-4.1", "o3"]);
    expect(pubApp.modelThinkingLevels?.["gpt-4.1"]).toEqual(["off"]);
    expect(pubApp.modelThinkingLevels?.["o3"]).toEqual([
      "off",
      "minimal",
      "low",
      "medium",
      "high",
    ]);

    // Manually picking a model keeps the list intact
    const picked = await writeAgentSettings(settingsPath, { model: "gpt-4.1" });
    expect(picked.models).toEqual(["gpt-4.1", "o3"]);
    expect(picked.model).toBe("gpt-4.1");

    // Switching vendor without a list drops the stale list
    const switched = await writeAgentSettings(settingsPath, {
      provider: "deepseek",
      model: "deepseek-chat",
    });
    expect(switched.models).toEqual(["deepseek-chat"]);

    // Switching to local Pi remembers the App vendor config
    const toPi = await writeAgentSettings(settingsPath, { source: "pi" });
    expect(toPi.source).toBe("pi");
    expect(toPi.provider).toBe("deepseek");
    expect(toPi.apiKey).toBe("sk-openai");
  });

  it("lists upstream models for OpenAI-style, Anthropic and Google vendors without throwing", async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const fakeFetch = (async (url: string, init?: { headers?: Record<string, string> }) => {
      seen.push({ url, headers: init?.headers ?? {} });
      if (url.includes("generativelanguage")) {
        return new Response(
          JSON.stringify({
            models: [
              {
                name: "models/gemini-2.5-pro",
                supportedGenerationMethods: ["generateContent"],
                inputTokenLimit: 1048576,
              },
              { name: "models/text-embedding-004", supportedGenerationMethods: ["embedContent"] },
            ],
          }),
        );
      }
      if (url.includes("bad.example")) {
        return new Response("unauthorized", { status: 401 });
      }
      return new Response(
        JSON.stringify({
          data: [
            { id: "z-model", context_length: 65536 },
            { id: "a-model" },
            { id: "a-model" },
          ],
        }),
      );
    }) as unknown as typeof fetch;

    const openai = await listUpstreamModels(
      { provider: "openai-compatible", baseUrl: "https://relay.example/v1/", apiKey: "sk-1" },
      { fetchFn: fakeFetch },
    );
    expect(openai).toEqual({
      ok: true,
      models: ["a-model", "z-model"],
      contextWindows: { "z-model": 65536 },
    });
    expect(seen[0]?.url).toBe("https://relay.example/v1/models");
    expect(seen[0]?.headers.Authorization).toBe("Bearer sk-1");

    const anthropic = await listUpstreamModels(
      { provider: "anthropic", baseUrl: "https://api.anthropic.com/v1", apiKey: "sk-ant" },
      { fetchFn: fakeFetch },
    );
    expect(anthropic.ok).toBe(true);
    expect(seen[1]?.url).toBe("https://api.anthropic.com/v1/models?limit=1000");
    expect(seen[1]?.headers["x-api-key"]).toBe("sk-ant");

    const google = await listUpstreamModels(
      { provider: "google", apiKey: "g-key" },
      { fetchFn: fakeFetch },
    );
    expect(google).toEqual({
      ok: true,
      models: ["gemini-2.5-pro"],
      contextWindows: { "gemini-2.5-pro": 1048576 },
    });

    const failed = await listUpstreamModels(
      { provider: "openai", baseUrl: "https://bad.example/v1", apiKey: "sk-x" },
      { fetchFn: fakeFetch },
    );
    expect(failed.ok).toBe(false);

    const noKey = await listUpstreamModels(
      { provider: "openai" },
      { fetchFn: fakeFetch },
    );
    expect(noKey).toEqual({ ok: false, error: "请先填写 API Key。" });
  });
});
