import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  getEnvApiKey,
  getModels,
  getSupportedThinkingLevels,
} from "@mariozechner/pi-ai";
import { normalizeCompactionSettings } from "./compaction.mjs";

const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/**
 * Default local Pi agent directory (`~/.pi/agent` or `$PI_CODING_AGENT_DIR`).
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function defaultPiAgentDir(env = process.env) {
  const override = env.PI_CODING_AGENT_DIR?.trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), ".pi", "agent");
}

function readJsonObject(filePath) {
  try {
    if (!existsSync(filePath)) return null;
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // Malformed or unreadable optional Pi config file
  }
  return null;
}

function resolveEnvFromObject(env, name) {
  if (!env || typeof env !== "object") return undefined;
  const val = env[name];
  return typeof val === "string" && val.trim() ? val.trim() : undefined;
}

/**
 * Safely resolve credentials for a Pi provider without ever executing shell commands (`!cmd`).
 * Precedence mirrors Pi: auth.json -> models.json apiKey (literal or ENV_VAR) -> pi-ai env mapping.
 */
function resolveProviderAuth(providerId, providerCfg, authJson, env) {
  const authEntry =
    authJson && typeof authJson[providerId] === "object"
      ? authJson[providerId]
      : null;

  if (authEntry) {
    if (
      authEntry.type === "api_key" &&
      typeof authEntry.key === "string" &&
      authEntry.key.trim()
    ) {
      return {
        apiKey: authEntry.key.trim(),
        authSource: /** @type {const} */ ("auth.json"),
      };
    }
    if (
      authEntry.type === "oauth" &&
      typeof authEntry.access === "string" &&
      authEntry.access.trim()
    ) {
      return {
        apiKey: authEntry.access.trim(),
        authSource: /** @type {const} */ ("auth.json"),
      };
    }
  }

  const rawModelKey =
    typeof providerCfg?.apiKey === "string" ? providerCfg.apiKey.trim() : "";
  if (rawModelKey && !rawModelKey.startsWith("!")) {
    if (/^[A-Z][A-Z0-9_]+$/.test(rawModelKey)) {
      const fromEnv = resolveEnvFromObject(env, rawModelKey);
      if (fromEnv) {
        return {
          apiKey: fromEnv,
          authSource: /** @type {const} */ ("env"),
        };
      }
    } else {
      return {
        apiKey: rawModelKey,
        authSource: /** @type {const} */ ("models.json"),
      };
    }
  }

  const builtInEnvKey =
    env === process.env ? getEnvApiKey(/** @type {any} */ (providerId)) : undefined;
  if (typeof builtInEnvKey === "string" && builtInEnvKey.trim()) {
    return {
      apiKey: builtInEnvKey.trim(),
      authSource: /** @type {const} */ ("env"),
    };
  }

  return {
    apiKey: "",
    authSource: /** @type {const} */ ("none"),
  };
}

function buildPiCustomModel(providerId, providerCfg, rawModel) {
  const id = typeof rawModel?.id === "string" ? rawModel.id.trim() : "";
  if (!id) return null;

  const baseHeaders =
    providerCfg?.headers && typeof providerCfg.headers === "object"
      ? providerCfg.headers
      : undefined;
  const modelHeaders =
    rawModel?.headers && typeof rawModel.headers === "object"
      ? rawModel.headers
      : undefined;
  const mergedHeaders =
    baseHeaders || modelHeaders
      ? { ...(baseHeaders ?? {}), ...(modelHeaders ?? {}) }
      : undefined;

  const baseCompat =
    providerCfg?.compat && typeof providerCfg.compat === "object"
      ? providerCfg.compat
      : undefined;
  const modelCompat =
    rawModel?.compat && typeof rawModel.compat === "object"
      ? rawModel.compat
      : undefined;
  const mergedCompat =
    baseCompat || modelCompat
      ? { ...(baseCompat ?? {}), ...(modelCompat ?? {}) }
      : undefined;

  const cost =
    rawModel?.cost && typeof rawModel.cost === "object"
      ? {
          input: Number(rawModel.cost.input ?? 0),
          output: Number(rawModel.cost.output ?? 0),
          cacheRead: Number(rawModel.cost.cacheRead ?? 0),
          cacheWrite: Number(rawModel.cost.cacheWrite ?? 0),
        }
      : { ...ZERO_COST };

  const input =
    Array.isArray(rawModel?.input) && rawModel.input.length > 0
      ? rawModel.input.filter((x) => x === "text" || x === "image")
      : ["text"];

  return {
    id,
    name:
      typeof rawModel?.name === "string" && rawModel.name.trim()
        ? rawModel.name.trim()
        : id,
    api:
      (typeof rawModel?.api === "string" && rawModel.api.trim()) ||
      (typeof providerCfg?.api === "string" && providerCfg.api.trim()) ||
      "openai-completions",
    provider: providerId,
    baseUrl:
      typeof rawModel?.baseUrl === "string" && rawModel.baseUrl.trim()
        ? rawModel.baseUrl.trim().replace(/\/+$/, "")
        : typeof providerCfg?.baseUrl === "string"
          ? providerCfg.baseUrl.trim().replace(/\/+$/, "")
          : "",
    reasoning: Boolean(rawModel?.reasoning),
    ...(rawModel?.thinkingLevelMap &&
    typeof rawModel.thinkingLevelMap === "object"
      ? { thinkingLevelMap: rawModel.thinkingLevelMap }
      : {}),
    input: input.length > 0 ? input : ["text"],
    cost,
    contextWindow: Number(rawModel?.contextWindow) || 128_000,
    maxTokens: Number(rawModel?.maxTokens) || 16_384,
    ...(mergedHeaders ? { headers: mergedHeaders } : {}),
    ...(mergedCompat ? { compat: mergedCompat } : {}),
  };
}

/**
 * Read local Pi CLI configuration (`settings.json`, `auth.json`, `models.json`)
 * directly from disk without copying credentials out of `~/.pi/agent`.
 *
 * @param {{
 *   piAgentDir?: string,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 * }} [options]
 */
export function readLocalPiConfig(options = {}) {
  const env = options.env ?? process.env;
  const dirPath = options.piAgentDir
    ? path.resolve(options.piAgentDir)
    : defaultPiAgentDir(env);

  const settingsJson = readJsonObject(path.join(dirPath, "settings.json"));
  const authJson = readJsonObject(path.join(dirPath, "auth.json"));
  const modelsJson = readJsonObject(path.join(dirPath, "models.json"));

  const detected = Boolean(
    existsSync(dirPath) && (settingsJson || authJson || modelsJson),
  );

  const defaultProvider =
    typeof settingsJson?.defaultProvider === "string"
      ? settingsJson.defaultProvider.trim()
      : "";
  const defaultModel =
    typeof settingsJson?.defaultModel === "string"
      ? settingsJson.defaultModel.trim()
      : "";
  const defaultThinkingLevel =
    typeof settingsJson?.defaultThinkingLevel === "string"
      ? settingsJson.defaultThinkingLevel.trim()
      : "";

  /** @type {Map<string, any>} */
  const providerMap = new Map();

  const rawProviders =
    modelsJson?.providers &&
    typeof modelsJson.providers === "object" &&
    !Array.isArray(modelsJson.providers)
      ? modelsJson.providers
      : {};

  for (const [providerId, providerCfg] of Object.entries(rawProviders)) {
    if (!providerCfg || typeof providerCfg !== "object") continue;

    const auth = resolveProviderAuth(providerId, providerCfg, authJson, env);
    const customModels = Array.isArray(providerCfg.models)
      ? providerCfg.models
          .map((m) => buildPiCustomModel(providerId, providerCfg, m))
          .filter(Boolean)
      : [];

    let builtInModels = [];
    try {
      builtInModels = getModels(/** @type {any} */ (providerId)) ?? [];
    } catch {
      builtInModels = [];
    }

    const customIds = new Set(customModels.map((m) => m.id));
    const overrideBaseUrl =
      typeof providerCfg.baseUrl === "string" && providerCfg.baseUrl.trim()
        ? providerCfg.baseUrl.trim().replace(/\/+$/, "")
        : "";
    const mergedBuiltIn = builtInModels
      .filter((m) => !customIds.has(m.id))
      .map((m) =>
        overrideBaseUrl ? { ...m, baseUrl: overrideBaseUrl } : { ...m },
      );

    const models = [...customModels, ...mergedBuiltIn];
    if (models.length === 0) continue;

    providerMap.set(providerId, {
      id: providerId,
      label:
        typeof providerCfg.name === "string" && providerCfg.name.trim()
          ? providerCfg.name.trim()
          : providerId,
      api:
        (typeof providerCfg.api === "string" && providerCfg.api.trim()) ||
        models[0]?.api ||
        "openai-completions",
      baseUrl: overrideBaseUrl || models[0]?.baseUrl || "",
      apiKey: auth.apiKey,
      hasAuth: Boolean(auth.apiKey),
      authSource: auth.authSource,
      models,
    });
  }

  // Also include built-in providers present in auth.json or defaultProvider
  const candidateBuiltInIds = new Set([
    ...(authJson ? Object.keys(authJson) : []),
    ...(defaultProvider ? [defaultProvider] : []),
  ]);

  for (const providerId of candidateBuiltInIds) {
    if (!providerId || providerMap.has(providerId)) continue;
    let builtInModels = [];
    try {
      builtInModels = getModels(/** @type {any} */ (providerId)) ?? [];
    } catch {
      builtInModels = [];
    }
    if (builtInModels.length === 0) continue;
    const auth = resolveProviderAuth(providerId, null, authJson, env);
    if (!auth.apiKey && providerId !== defaultProvider) continue;

    providerMap.set(providerId, {
      id: providerId,
      label: providerId,
      api: builtInModels[0]?.api || "openai-completions",
      baseUrl: builtInModels[0]?.baseUrl || "",
      apiKey: auth.apiKey,
      hasAuth: Boolean(auth.apiKey),
      authSource: auth.authSource,
      models: builtInModels.map((m) => ({ ...m })),
    });
  }

  return {
    detected,
    dirPath,
    defaultProvider,
    defaultModel,
    defaultThinkingLevel,
    // Same shape and defaults as Pi coding-agent's `settings.json#compaction`
    compaction: normalizeCompactionSettings(settingsJson?.compaction),
    providers: Array.from(providerMap.values()),
  };
}

/**
 * Pick the active provider and model from a parsed local Pi configuration.
 *
 * @param {ReturnType<typeof readLocalPiConfig>} localPi
 * @param {{ piProvider?: string, piModel?: string }} [selection]
 */
export function resolveActivePiSelection(localPi, selection = {}) {
  const providers = localPi?.providers ?? [];
  if (providers.length === 0) {
    return {
      ok: false,
      configured: false,
      providerId: "",
      providerLabel: "",
      model: null,
      apiKey: "",
      hasAuth: false,
      authSource: /** @type {const} */ ("none"),
      error:
        "未在本机 ~/.pi/agent 中检测到可用模型，请检查 models.json / auth.json 或切换为 App 独立配置。",
    };
  }

  const requestedProvider = String(selection?.piProvider ?? "").trim();
  const requestedModel = String(selection?.piModel ?? "").trim();

  const chosenProvider =
    (requestedProvider &&
      providers.find((p) => p.id === requestedProvider)) ||
    (localPi.defaultProvider &&
      providers.find((p) => p.id === localPi.defaultProvider)) ||
    providers.find((p) => p.hasAuth && p.models.length > 0) ||
    providers[0];

  const models = chosenProvider?.models ?? [];
  const chosenModel =
    (requestedModel && models.find((m) => m.id === requestedModel)) ||
    (chosenProvider.id === localPi.defaultProvider &&
      localPi.defaultModel &&
      models.find((m) => m.id === localPi.defaultModel)) ||
    models[0] ||
    null;

  if (!chosenProvider || !chosenModel) {
    return {
      ok: false,
      configured: false,
      providerId: chosenProvider?.id ?? "",
      providerLabel: chosenProvider?.label ?? "",
      model: null,
      apiKey: "",
      hasAuth: false,
      authSource: /** @type {const} */ ("none"),
      error: "所选本机 Pi 服务商下没有可用模型。",
    };
  }

  const configured = Boolean(chosenProvider.hasAuth && chosenModel);
  return {
    ok: configured,
    configured,
    providerId: chosenProvider.id,
    providerLabel: chosenProvider.label,
    model: chosenModel,
    apiKey: chosenProvider.apiKey,
    hasAuth: chosenProvider.hasAuth,
    authSource: chosenProvider.authSource,
    error: configured
      ? ""
      : `本机 Pi 服务商「${chosenProvider.label}」未配置可用 API Key。`,
  };
}

/**
 * Strip all credentials, headers, and raw auth fields before sending local Pi
 * config metadata to the Electron renderer.
 *
 * @param {ReturnType<typeof readLocalPiConfig>} localPi
 */
export function toPublicPiConfigView(localPi) {
  return {
    detected: Boolean(localPi?.detected),
    dirPath: String(localPi?.dirPath ?? defaultPiAgentDir()),
    defaultProvider: String(localPi?.defaultProvider ?? ""),
    defaultModel: String(localPi?.defaultModel ?? ""),
    providers: (localPi?.providers ?? []).map((p) => ({
      id: p.id,
      label: p.label,
      api: p.api,
      baseUrl: p.baseUrl,
      hasAuth: Boolean(p.hasAuth),
      authSource: p.authSource,
      models: (p.models ?? []).map((m) => ({
        id: m.id,
        name: m.name,
        reasoning: Boolean(m.reasoning),
        supportedThinkingLevels: getSupportedThinkingLevels(m),
      })),
    })),
  };
}
