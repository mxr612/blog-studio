import {
  extractCitationFrontmatter,
  stripCitationFrontmatter,
  type Locale,
} from "../protocol/index.js";
import {
  applyBilingualSummaries,
  contentHash,
  detectLocale,
  needsAutoTranslation,
  prepareAuthorTranslations,
  targetLocale,
} from "./post-utils.js";
import type { BlogAiConfig, BlogStorageAdapter } from "./types.js";

export interface NormalizedAiConfig {
  provider: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  fetchImpl: typeof globalThis.fetch;
}

export function normalizeAiConfig(
  config?: BlogAiConfig | null,
): NormalizedAiConfig | null {
  if (!config) return null;
  const apiKey = config.apiKey?.trim() ?? "";
  const model = (config.model ?? "gpt-4o-mini").trim();
  if (!apiKey || !model) return null;
  const rawTimeout = Number(config.timeoutMs);
  return {
    provider: (config.provider ?? "openai-compatible").trim(),
    apiKey,
    baseUrl: (config.baseUrl ?? "https://api.openai.com/v1")
      .trim()
      .replace(/\/+$/, ""),
    model,
    timeoutMs:
      Number.isInteger(rawTimeout) && rawTimeout > 0 ? rawTimeout : 30_000,
    fetchImpl: config.fetch ?? globalThis.fetch,
  };
}

export function isAiConfigured(config?: BlogAiConfig | null): boolean {
  return normalizeAiConfig(config) !== null;
}

export async function generateBilingualSummary(
  config: BlogAiConfig | undefined | null,
  input: { title: string; body: string },
  sourceLocale: Locale,
): Promise<{ zh: string; en: string }> {
  const cfg = normalizeAiConfig(config);
  if (!cfg) throw new Error("ai_not_configured");
  const cleanBody = stripCitationFrontmatter(input.body);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
  try {
    const response = await cfg.fetchImpl(`${cfg.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${cfg.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              "Create concise summaries for a personal blog article. Return JSON with zh and en string fields. Do not add facts. Keep each summary to one or two sentences.",
          },
          {
            role: "user",
            content: JSON.stringify({
              sourceLocale,
              title: input.title,
              body: cleanBody,
            }),
          },
        ],
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`ai_http_${response.status}`);
    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = payload.choices?.[0]?.message?.content;
    if (!content) throw new Error("ai_empty_response");
    const result = JSON.parse(content) as { zh?: unknown; en?: unknown };
    if (typeof result.zh !== "string" || typeof result.en !== "string") {
      throw new Error("ai_invalid_output");
    }
    return { zh: result.zh.trim(), en: result.en.trim() };
  } catch (error) {
    if ((error as { name?: string }).name === "AbortError") {
      throw new Error("ai_timeout", { cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function translatePost(
  config: BlogAiConfig | undefined | null,
  input: { title: string; summary: string; body: string },
  from: Locale,
  to: Locale,
): Promise<{ title: string; summary: string; body: string }> {
  const cfg = normalizeAiConfig(config);
  if (!cfg) throw new Error("ai_not_configured");
  const extracted = extractCitationFrontmatter(input.body);
  const cleanInputBody = extracted.body;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
  try {
    const isDeepSeek =
      cfg.provider.toLowerCase().includes("deepseek") ||
      cfg.baseUrl.toLowerCase().includes("deepseek");
    const response = await cfg.fetchImpl(`${cfg.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${cfg.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.2,
        max_tokens: 16000,
        ...(isDeepSeek ? { thinking: { type: "disabled" } } : {}),
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content: `Translate ${from === "zh" ? "Chinese" : "English"} article content into ${to === "zh" ? "Chinese" : "English"}. Return JSON with title, summary, and body. Preserve Markdown structure, code blocks, URLs, images, product names, Pandoc citation markers (such as [@key], [@a; @b, p. 12], [-@key]) verbatim without translating keys or altering brackets, and technical terms. Do not add facts.`,
          },
          {
            role: "user",
            content: JSON.stringify({
              title: input.title,
              summary: input.summary,
              body: cleanInputBody,
            }),
          },
        ],
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`ai_http_${response.status}`);
    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = payload.choices?.[0]?.message?.content;
    if (!content) throw new Error("ai_empty_response");
    const result = JSON.parse(content) as Partial<{
      title: string;
      summary: string;
      body: string;
    }>;
    if (
      typeof result.title !== "string" ||
      typeof result.summary !== "string" ||
      typeof result.body !== "string"
    ) {
      throw new Error("ai_invalid_output");
    }
    const title = result.title.trim();
    const summary = result.summary.trim();
    const body = result.body;
    if (
      summary.length > Math.max(1200, cleanInputBody.length * 0.35) ||
      body.trim() === cleanInputBody.trim()
    ) {
      throw new Error("ai_invalid_output");
    }
    const trimmedBody = body.replace(/^\n+/, "");
    const finalBody = extracted.frontmatter
      ? trimmedBody
        ? `${extracted.frontmatter}\n\n${trimmedBody}`
        : `${extracted.frontmatter}\n`
      : body;
    return { title, summary, body: finalBody };
  } catch (error) {
    if ((error as { name?: string }).name === "AbortError") {
      throw new Error("ai_timeout", { cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function runAutoEnrichment(
  store: BlogStorageAdapter,
  aiConfig: BlogAiConfig | undefined | null,
  postId: string,
  expectedHash: string,
  options: { regenerateSummary?: boolean } = {},
): Promise<void> {
  if (!isAiConfigured(aiConfig)) return;
  let current = await store.getPostById(postId);
  if (!current || !current.title.trim() || !current.body.trim()) return;
  let currentHash = contentHash(current.title, current.summary, current.body);
  if (currentHash !== expectedHash) return;

  if (options.regenerateSummary || !current.summary.trim()) {
    try {
      const detected = detectLocale(
        current.title,
        current.summary,
        current.body,
      );
      const summaries = await generateBilingualSummary(
        aiConfig,
        { title: current.title, body: current.body },
        detected,
      );
      const refreshed = await store.getPostById(postId);
      if (!refreshed) return;
      if (
        contentHash(refreshed.title, refreshed.summary, refreshed.body) !==
        expectedHash
      ) {
        return;
      }
      const now = new Date().toISOString();
      const merged = applyBilingualSummaries({
        existing: refreshed.translations,
        title: refreshed.title,
        prevSummary: refreshed.summary,
        body: refreshed.body,
        summaries,
        now,
      });
      const updated = await store.updatePostEnrichment(postId, {
        sourceLocale: merged.sourceLocale,
        summary: merged.sourceSummary,
        translations: merged.translations,
        updatedAt: now,
      });
      if (!updated) return;
      current = updated;
      currentHash = merged.sourceHash;
    } catch {
      // Background summary enrichment failures do not overwrite existing data
    }
  }

  if (
    !needsAutoTranslation({
      status: current.status,
      title: current.title,
      body: current.body,
      sourceLocale: current.sourceLocale ?? "en",
      sourceHash: currentHash,
      translations: current.translations,
    })
  ) {
    return;
  }

  const from = detectLocale(current.title, current.summary, current.body);
  const to = targetLocale(from);
  const now = new Date().toISOString();
  const author = prepareAuthorTranslations({
    existing: current.translations,
    title: current.title,
    summary: current.summary,
    body: current.body,
    now,
  });

  try {
    const translated = await translatePost(
      aiConfig,
      { title: current.title, summary: current.summary, body: current.body },
      from,
      to,
    );
    const refreshed = await store.getPostById(postId);
    if (!refreshed) return;
    if (
      contentHash(refreshed.title, refreshed.summary, refreshed.body) !==
      currentHash
    ) {
      return;
    }
    const nextTranslations = {
      ...author.translations,
      [to]: {
        ...translated,
        ...(translated.summary.trim() ? { summarySource: "ai" as const } : {}),
        source: "ai" as const,
        status: "ready" as const,
        contentHash: author.sourceHash,
        updatedAt: new Date().toISOString(),
      },
    };
    await store.updatePostEnrichment(postId, {
      sourceLocale: author.sourceLocale,
      translations: nextTranslations,
      updatedAt: new Date().toISOString(),
    });
  } catch {
    // Keep prior translation intact if auto-translation fails
  }
}
