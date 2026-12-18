import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  clampThinkingLevel,
  getModel,
  getSupportedThinkingLevels,
} from "@mariozechner/pi-ai";
import { CONFIG_DIR_NAME } from "@mxr612/blog-cli/brand";
import {
  defaultPiAgentDir,
  readLocalPiConfig,
  resolveActivePiSelection,
  toPublicPiConfigView,
} from "./pi-config.mjs";

/**
 * Private persistent settings for the built-in Pi writing agent.
 * Kept in `~/.config/<brand>/agent-settings.json` with mode `0o600`, strictly
 * separated from `studio-preferences.json` (`0o644`) and SQLite storage.
 */

export const AGENT_PROVIDER_PRESETS = [
  {
    id: "anthropic",
    label: "Anthropic (Claude)",
    defaultModel: "claude-sonnet-4-5",
    defaultBaseUrl: "https://api.anthropic.com",
    models: [
      "claude-sonnet-4-6",
      "claude-sonnet-4-5",
      "claude-opus-4-6",
      "claude-opus-4-5",
      "claude-3-5-haiku-latest",
    ],
  },
  {
    id: "openai",
    label: "OpenAI",
    defaultModel: "gpt-4.1",
    defaultBaseUrl: "https://api.openai.com/v1",
    models: ["gpt-5.5", "gpt-4.1", "gpt-4.1-mini", "gpt-4o", "o3", "o4-mini"],
  },
  {
    id: "google",
    label: "Google Gemini",
    defaultModel: "gemini-2.5-pro",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    models: [
      "gemini-3.1-pro-preview",
      "gemini-2.5-pro",
      "gemini-2.5-flash",
      "gemini-2.0-flash",
    ],
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    defaultModel: "deepseek-chat",
    defaultBaseUrl: "https://api.deepseek.com",
    models: [
      "deepseek-chat",
      "deepseek-reasoner",
      "deepseek-v4-flash",
      "deepseek-v4-pro",
    ],
  },
  {
    id: "openai-compatible",
    label: "OpenAI 兼容接口",
    defaultModel: "gpt-4o-mini",
    defaultBaseUrl: "",
    models: ["gpt-4o-mini", "gpt-4o", "qwen-plus", "glm-4-plus"],
  },
];

const PRESET_MAP = new Map(AGENT_PROVIDER_PRESETS.map((item) => [item.id, item]));
const VALID_PROVIDERS = new Set(AGENT_PROVIDER_PRESETS.map((item) => item.id));
const VALID_CACHE_RETENTIONS = new Set(["short", "long", "none"]);
const VALID_THINKING_LEVELS = new Set([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
]);
const VALID_EDIT_PERMISSIONS = new Set(["propose", "ask", "auto"]);

/**
 * Default path to the agent settings file (`0o600`).
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function defaultAgentSettingsPath(env = process.env) {
  const override = env.POST_CLI_AGENT_SETTINGS?.trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), ".config", CONFIG_DIR_NAME, "agent-settings.json");
}

/** @returns {typeof AGENT_PROVIDER_PRESETS} */
export function listProviderPresets() {
  return AGENT_PROVIDER_PRESETS;
}

/**
 * @param {unknown} value
 * @returns {"anthropic" | "openai" | "google" | "deepseek" | "openai-compatible"}
 */
export function normalizeAgentProvider(value) {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (VALID_PROVIDERS.has(normalized)) {
    return /** @type {any} */ (normalized);
  }
  return "anthropic";
}

/**
 * @param {unknown} value
 * @returns {"short" | "long" | "none"}
 */
export function normalizeCacheRetention(value) {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (VALID_CACHE_RETENTIONS.has(normalized)) {
    return /** @type {any} */ (normalized);
  }
  return "short";
}

/**
 * @param {unknown} value
 * @returns {"app" | "pi"}
 */
export function normalizeSettingsSource(value) {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  // Local Pi is the default model vendor for fresh installs
  return normalized === "app" ? "app" : "pi";
}

/**
 * @param {unknown} value
 * @returns {string[]}
 */
export function normalizeModelList(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  /** @type {string[]} */
  const out = [];
  for (const item of value) {
    const id = typeof item === "string" ? item.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * @param {unknown} value
 * @returns {"off" | "minimal" | "low" | "medium" | "high" | "xhigh"}
 */
export function normalizeThinkingLevel(value) {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (VALID_THINKING_LEVELS.has(normalized)) {
    return /** @type {any} */ (normalized);
  }
  return "off";
}

/**
 * @param {unknown} value
 * @returns {"propose" | "ask" | "auto"}
 */
export function normalizeEditPermission(value) {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (VALID_EDIT_PERMISSIONS.has(normalized)) {
    return /** @type {any} */ (normalized);
  }
  return "propose";
}

/**
 * @param {unknown} raw
 * @returns {{
 *   source: "app" | "pi",
 *   provider: "anthropic" | "openai" | "google" | "deepseek" | "openai-compatible",
 *   model: string,
 *   models: string[],
 *   apiKey: string,
 *   baseUrl: string,
 *   piProvider: string,
 *   piModel: string,
 *   cacheRetention: "short" | "long" | "none",
 *   thinkingLevel: "off" | "minimal" | "low" | "medium" | "high" | "xhigh",
 *   editPermission: "propose" | "ask" | "auto",
 * }}
 */
export function normalizeAgentSettings(raw) {
  const obj =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? /** @type {Record<string, unknown>} */ (raw)
      : {};
  const source = normalizeSettingsSource(obj.source);
  const provider = normalizeAgentProvider(obj.provider);
  const preset = PRESET_MAP.get(provider) ?? AGENT_PROVIDER_PRESETS[0];
  const rawModel = typeof obj.model === "string" ? obj.model.trim() : "";
  const models = normalizeModelList(obj.models);
  const model = rawModel || models[0] || preset.defaultModel;
  if (!models.includes(model)) models.unshift(model);
  return {
    source,
    provider,
    model,
    models,
    apiKey: typeof obj.apiKey === "string" ? obj.apiKey.trim() : "",
    baseUrl:
      typeof obj.baseUrl === "string" ? obj.baseUrl.trim().replace(/\/+$/, "") : "",
    piProvider: typeof obj.piProvider === "string" ? obj.piProvider.trim() : "",
    piModel: typeof obj.piModel === "string" ? obj.piModel.trim() : "",
    cacheRetention: normalizeCacheRetention(obj.cacheRetention),
    thinkingLevel: normalizeThinkingLevel(obj.thinkingLevel),
    editPermission: normalizeEditPermission(obj.editPermission),
  };
}

/**
 * @param {string} [settingsPath]
 */
export async function readAgentSettings(settingsPath = defaultAgentSettingsPath()) {
  try {
    const raw = await readFile(settingsPath, "utf8");
    return normalizeAgentSettings(JSON.parse(raw));
  } catch {
    return normalizeAgentSettings({});
  }
}

/**
 * Atomically merge and persist agent settings with `0o600` file permissions.
 * Preserves existing `apiKey` when `patch.apiKey === undefined` unless `patch.clearApiKey` is true.
 * @param {string} [settingsPath]
 * @param {Record<string, unknown>} [patch]
 */
export async function writeAgentSettings(
  settingsPath = defaultAgentSettingsPath(),
  patch = {},
) {
  const current = await readAgentSettings(settingsPath);
  const nextRaw = {
    ...current,
    ...(patch && typeof patch === "object" ? patch : {}),
  };

  // Choosing an App vendor implies leaving local Pi mode
  if (patch?.provider !== undefined && patch?.source === undefined) {
    nextRaw.source = "app";
  }
  // Switching vendor without an explicit model list drops the stale list
  if (
    patch?.provider !== undefined &&
    patch?.models === undefined &&
    normalizeAgentProvider(patch.provider) !== current.provider
  ) {
    nextRaw.models = [];
  }

  if (patch?.clearApiKey === true) {
    nextRaw.apiKey = "";
  } else if (patch?.apiKey === undefined) {
    nextRaw.apiKey = current.apiKey;
  }

  const normalized = normalizeAgentSettings(nextRaw);
  const dir = path.dirname(settingsPath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => {});

  const tmp = `${settingsPath}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, `${JSON.stringify(normalized, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await chmod(tmp, 0o600).catch(() => {});
  await rename(tmp, settingsPath);
  return normalized;
}

/**
 * Mask an API key for safe display in the UI.
 * @param {string} apiKey
 * @returns {string}
 */
export function maskApiKey(apiKey) {
  const trimmed = String(apiKey ?? "").trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "••••••••";
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

/**
 * Resolve runtime model, credentials, clamped thinking level, and public labels
 * for either App-managed config (`source: "app"`) or local Pi config (`source: "pi"`).
 *
 * @param {ReturnType<typeof normalizeAgentSettings>} settings
 * @param {{
 *   piAgentDir?: string,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   modelResolver?: (settings: any) => import("@mariozechner/pi-ai").Model<any>,
 *   localPi?: ReturnType<typeof readLocalPiConfig>,
 * }} [options]
 */
export function resolveEffectiveAgentRuntime(settings, options = {}) {
  const norm = normalizeAgentSettings(settings);
  const modelResolver = options.modelResolver ?? resolvePiModel;

  if (norm.source === "pi") {
    const localPi =
      options.localPi ??
      readLocalPiConfig({
        piAgentDir: options.piAgentDir,
        env: options.env,
      });
    const selection = resolveActivePiSelection(localPi, {
      piProvider: norm.piProvider,
      piModel: norm.piModel,
    });
    if (!selection.model) {
      return {
        source: /** @type {const} */ ("pi"),
        configured: false,
        model: null,
        apiKey: "",
        cacheRetention: norm.cacheRetention,
        thinkingLevel: /** @type {const} */ ("off"),
        editPermission: norm.editPermission,
        displayProvider: selection.providerLabel || "本机 Pi",
        displayModel: "",
        error: selection.error,
        localPi,
      };
    }

    const effectiveThinking = clampThinkingLevel(
      selection.model,
      norm.thinkingLevel,
    );
    return {
      source: /** @type {const} */ ("pi"),
      configured: selection.configured,
      model: selection.model,
      apiKey: selection.apiKey,
      cacheRetention: norm.cacheRetention,
      thinkingLevel: effectiveThinking,
      editPermission: norm.editPermission,
      displayProvider: selection.providerLabel || selection.providerId,
      displayModel: selection.model.name || selection.model.id,
      error: selection.error,
      localPi,
    };
  }

  const model = modelResolver(norm);
  const hasApiKey = norm.apiKey.length > 0;
  const needsBaseUrl = norm.provider === "openai-compatible";
  const configured = Boolean(
    norm.model && hasApiKey && (!needsBaseUrl || norm.baseUrl),
  );
  const effectiveThinking = model.reasoning
    ? clampThinkingLevel(model, norm.thinkingLevel)
    : "off";

  return {
    source: /** @type {const} */ ("app"),
    configured,
    model,
    apiKey: norm.apiKey,
    cacheRetention: norm.cacheRetention,
    thinkingLevel: effectiveThinking,
    editPermission: norm.editPermission,
    displayProvider: norm.provider,
    displayModel: norm.model,
    error: configured
      ? ""
      : "尚未配置写作助手模型或 API Key，请先打开设置完成配置。",
    localPi: options.localPi ?? null,
  };
}

/**
 * Convert stored settings into a renderer-safe view without exposing raw API keys.
 * @param {ReturnType<typeof normalizeAgentSettings>} settings
 * @param {{
 *   localPi?: ReturnType<typeof readLocalPiConfig>,
 *   piAgentDir?: string,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 * }} [options]
 */
export function toPublicAgentSettings(settings, options = {}) {
  const norm = normalizeAgentSettings(settings);
  const hasApiKey = norm.apiKey.length > 0;
  const needsBaseUrl = norm.provider === "openai-compatible";
  const appConfigured = Boolean(
    norm.model && hasApiKey && (!needsBaseUrl || norm.baseUrl),
  );

  const localPi =
    options.localPi ??
    (options.piAgentDir || norm.source === "pi"
      ? readLocalPiConfig({
          piAgentDir: options.piAgentDir,
          env: options.env,
        })
      : null);

  let configured = appConfigured;
  let activeProviderLabel = norm.provider;
  let activeModelLabel = norm.model;

  if (norm.source === "pi") {
    const selection = resolveActivePiSelection(
      localPi ??
        readLocalPiConfig({
          piAgentDir: options.piAgentDir ?? defaultPiAgentDir(options.env),
          env: options.env,
        }),
      { piProvider: norm.piProvider, piModel: norm.piModel },
    );
    configured = selection.configured;
    activeProviderLabel = selection.providerLabel || selection.providerId || "本机 Pi";
    activeModelLabel = selection.model?.name || selection.model?.id || "未选择";
  }

  const modelThinkingLevels = Object.fromEntries(
    norm.models.map((modelId) => {
      const resolved = resolvePiModel({ ...norm, model: modelId });
      return [modelId, getSupportedThinkingLevels(resolved)];
    }),
  );

  return {
    source: norm.source,
    provider: norm.provider,
    model: norm.model,
    models: [...norm.models],
    modelThinkingLevels,
    baseUrl: norm.baseUrl,
    piProvider: norm.piProvider,
    piModel: norm.piModel,
    cacheRetention: norm.cacheRetention,
    thinkingLevel: norm.thinkingLevel,
    editPermission: norm.editPermission,
    configured,
    hasApiKey,
    apiKeyMask: maskApiKey(norm.apiKey),
    activeProviderLabel,
    activeModelLabel,
    presets: listProviderPresets(),
    localPi: localPi ? toPublicPiConfigView(localPi) : null,
  };
}

/**
 * Fetch the upstream model list for an App-managed vendor.
 * Never throws; failures are returned as `{ ok: false, error }`.
 *
 * @param {Record<string, unknown>} settings
 * @param {{ fetchFn?: typeof fetch, timeoutMs?: number }} [options]
 * @returns {Promise<{ ok: true, models: string[], contextWindows: Record<string, number> } | { ok: false, error: string }>}
 */
export async function listUpstreamModels(settings, options = {}) {
  const norm = normalizeAgentSettings({ ...settings, source: "app" });
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const preset = PRESET_MAP.get(norm.provider) ?? AGENT_PROVIDER_PRESETS[0];
  const base = (norm.baseUrl || preset.defaultBaseUrl || "").replace(/\/+$/, "");
  if (!base) return { ok: false, error: "请先填写 Base URL。" };
  if (!norm.apiKey) return { ok: false, error: "请先填写 API Key。" };

  /** @type {string} */
  let url;
  /** @type {Record<string, string>} */
  let headers = {};
  if (norm.provider === "anthropic") {
    url = `${base.replace(/\/v1$/, "")}/v1/models?limit=1000`;
    headers = { "x-api-key": norm.apiKey, "anthropic-version": "2023-06-01" };
  } else if (norm.provider === "google") {
    url = `${base}/models?pageSize=1000&key=${encodeURIComponent(norm.apiKey)}`;
  } else {
    url = `${base}/models`;
    headers = { Authorization: `Bearer ${norm.apiKey}` };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 15_000);
  try {
    const res = await fetchFn(url, { headers, signal: controller.signal });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return {
        ok: false,
        error: `上游返回 ${res.status}${text ? `：${text.slice(0, 200)}` : ""}`,
      };
    }
    const json = /** @type {any} */ (await res.json());
    /** @type {unknown[]} */
    let ids;
    /** @type {Record<string, number>} */
    const contextWindows = {};
    if (norm.provider === "google") {
      const list = (Array.isArray(json?.models) ? json.models : []).filter(
        (m) =>
          !Array.isArray(m?.supportedGenerationMethods) ||
          m.supportedGenerationMethods.includes("generateContent"),
      );
      ids = list.map((m) => String(m?.name ?? "").replace(/^models\//, ""));
      list.forEach((m, idx) => {
        const window = readUpstreamContextWindow(m);
        const id = String(ids[idx] ?? "").trim();
        if (id && window) contextWindows[id] = window;
      });
    } else {
      const list = Array.isArray(json?.data)
        ? json.data
        : Array.isArray(json?.models)
          ? json.models
          : [];
      ids = list.map((m) => (typeof m === "string" ? m : (m?.id ?? m?.name)));
      list.forEach((m, idx) => {
        const window = readUpstreamContextWindow(m);
        const id = typeof ids[idx] === "string" ? ids[idx].trim() : "";
        if (id && window) contextWindows[id] = window;
      });
    }
    const models = normalizeModelList(ids).sort((a, b) => a.localeCompare(b));
    if (models.length === 0) {
      return { ok: false, error: "上游未返回可用模型。" };
    }
    return { ok: true, models, contextWindows };
  } catch (error) {
    if (controller.signal.aborted) {
      return { ok: false, error: "获取模型列表超时。" };
    }
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Context-window fields reported by common `/models` endpoints: Google
 * (`inputTokenLimit`), OpenRouter (`context_length`, `top_provider`), vLLM
 * (`max_model_len`), Anthropic (`max_input_tokens`) and other compatible
 * gateways.
 *
 * @param {any} entry
 * @returns {number | null}
 */
export function readUpstreamContextWindow(entry) {
  if (!entry || typeof entry !== "object") return null;
  const candidates = [
    entry.context_window,
    entry.contextWindow,
    entry.context_length,
    entry.contextLength,
    entry.max_context_length,
    entry.max_model_len,
    entry.max_input_tokens,
    entry.inputTokenLimit,
    entry.top_provider?.context_length,
  ];
  for (const value of candidates) {
    const n = Number(value);
    if (Number.isFinite(n) && n >= 1_000) return Math.floor(n);
  }
  return null;
}

/**
 * Upstream-reported context windows live beside the settings file, keyed by
 * provider + base URL + model id so switching vendors never reuses stale data.
 *
 * @param {string} settingsPath
 */
export function modelContextCachePath(settingsPath = defaultAgentSettingsPath()) {
  return path.join(path.dirname(settingsPath), "agent-model-context.json");
}

/**
 * @param {string} provider
 * @param {string} baseUrl
 * @param {string} modelId
 */
function modelContextCacheKey(provider, baseUrl, modelId) {
  return `${provider}|${String(baseUrl ?? "").replace(/\/+$/, "")}|${modelId}`;
}

/**
 * @param {string} cachePath
 * @returns {Promise<Record<string, number>>}
 */
async function readModelContextCache(cachePath) {
  try {
    const parsed = JSON.parse(await readFile(cachePath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch {
    return {};
  }
}

/**
 * @param {string} cachePath
 * @param {{ provider: string, baseUrl: string }} scope
 * @param {Record<string, number>} contextWindows
 */
export async function rememberModelContextWindows(
  cachePath,
  scope,
  contextWindows,
) {
  const entries = Object.entries(contextWindows ?? {});
  if (entries.length === 0) return;
  const cache = await readModelContextCache(cachePath);
  for (const [modelId, window] of entries) {
    cache[modelContextCacheKey(scope.provider, scope.baseUrl, modelId)] = window;
  }
  await mkdir(path.dirname(cachePath), { recursive: true, mode: 0o700 });
  const tmp = `${cachePath}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, `${JSON.stringify(cache, null, 2)}\n`, "utf8");
  await rename(tmp, cachePath);
}

/**
 * @param {string} cachePath
 * @param {{ provider: string, baseUrl: string, model: string }} scope
 * @returns {Promise<number | null>}
 */
export async function lookupModelContextWindow(cachePath, scope) {
  const cache = await readModelContextCache(cachePath);
  const n = Number(
    cache[modelContextCacheKey(scope.provider, scope.baseUrl, scope.model)],
  );
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Whether `pi-ai`'s built-in registry knows this model (and thus its window).
 *
 * @param {string} provider
 * @param {string} modelId
 */
export function isRegistryModel(provider, modelId) {
  if (provider === "openai-compatible") return false;
  try {
    return Boolean(
      getModel(/** @type {any} */ (provider), /** @type {any} */ (modelId)),
    );
  } catch {
    return false;
  }
}

export function inferModelSupportsImage(provider, modelId) {
  const id = String(modelId ?? "").trim();
  const p = String(provider ?? "").trim();
  if (p === "anthropic" || p === "google") return true;
  if (p === "openai") {
    return !/^(?:gpt-3\.5|o1-mini|o3-mini|text-|davinci|babbage)/i.test(id);
  }
  if (p === "deepseek") {
    return /vl|vision|multimodal/i.test(id);
  }
  return /claude|gpt-4|gpt-5|gemini|vision|-vl\b|\bvl-|qwen.*vl|glm-4v|glm-4\.5v|pixtral|llava|internvl|minicpm-v|grok-2-vision|grok-4|kimi-vl|doubao.*vision|step-1v|\bo1\b|\bo3\b|\bo4/i.test(
    id,
  );
}

/**
 * Resolve a stored settings object into a `pi-ai` `Model`.
 * Falls back cleanly to constructing a compliant custom `Model` for custom
 * model IDs (e.g. `deepseek-chat`) or `openai-compatible` endpoints.
 * @param {ReturnType<typeof normalizeAgentSettings>} settings
 * @returns {import("@mariozechner/pi-ai").Model<any>}
 */
export function resolvePiModel(settings) {
  const norm = normalizeAgentSettings(settings);
  const preset = PRESET_MAP.get(norm.provider) ?? AGENT_PROVIDER_PRESETS[0];
  const customBaseUrl = norm.baseUrl;

  if (norm.provider !== "openai-compatible") {
    try {
      const builtIn = getModel(
        /** @type {any} */ (norm.provider),
        /** @type {any} */ (norm.model),
      );
      if (builtIn) {
        return customBaseUrl
          ? { ...builtIn, baseUrl: customBaseUrl }
          : builtIn;
      }
    } catch {
      // Fall through to custom model construction
    }
  }

  const modelId = norm.model || preset.defaultModel;
  const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const input = /** @type {("text" | "image")[]} */ (
    inferModelSupportsImage(norm.provider, modelId)
      ? ["text", "image"]
      : ["text"]
  );

  if (norm.provider === "anthropic") {
    return {
      id: modelId,
      name: modelId,
      api: "anthropic-messages",
      provider: "anthropic",
      baseUrl: customBaseUrl || preset.defaultBaseUrl,
      reasoning: /claude-(?:3-7|sonnet-4|opus-4)/i.test(modelId),
      input,
      cost: zeroCost,
      contextWindow: 200_000,
      maxTokens: 16_384,
    };
  }

  if (norm.provider === "google") {
    return {
      id: modelId,
      name: modelId,
      api: "google-generative-ai",
      provider: "google",
      baseUrl: customBaseUrl || preset.defaultBaseUrl,
      reasoning: /2\.5|3\.|thinking/i.test(modelId),
      input,
      cost: zeroCost,
      contextWindow: 1_000_000,
      maxTokens: 16_384,
    };
  }

  if (norm.provider === "openai") {
    return {
      id: modelId,
      name: modelId,
      api: "openai-responses",
      provider: "openai",
      baseUrl: customBaseUrl || preset.defaultBaseUrl,
      reasoning: /^(?:o1|o3|o4|gpt-5)/i.test(modelId),
      input,
      cost: zeroCost,
      contextWindow: 128_000,
      maxTokens: 16_384,
    };
  }

  if (norm.provider === "deepseek") {
    return {
      id: modelId,
      name: modelId,
      api: "openai-completions",
      provider: "deepseek",
      baseUrl: customBaseUrl || preset.defaultBaseUrl,
      reasoning: /reasoner|r1|v4/i.test(modelId),
      input,
      cost: zeroCost,
      contextWindow: 128_000,
      maxTokens: 8_192,
    };
  }

  return {
    id: modelId,
    name: modelId,
    api: "openai-completions",
    provider: "openai-compatible",
    baseUrl: customBaseUrl || "https://api.openai.com/v1",
    reasoning: /reasoner|r1|thinking|o1|o3|o4/i.test(modelId),
    input,
    cost: zeroCost,
    contextWindow: 128_000,
    maxTokens: 8_192,
  };
}
