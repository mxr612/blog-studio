import { createHash } from "node:crypto";
import path from "node:path";
import { completeSimple } from "@mariozechner/pi-ai";
import {
  extractCitationFrontmatter,
  stripCitationFrontmatter,
} from "@mxr612/blog-cli/bibtex";
import {
  isLivePostStatus,
  publicPostPath,
} from "@mxr612/blog-cli/frontmatter";
import { isWechatSiteUrl } from "@mxr612/blog-cli/site-utils";
import {
  defaultAgentSettingsPath,
  readAgentSettings,
  resolveEffectiveAgentRuntime,
} from "./agent/settings.mjs";
import {
  defaultPostLinksPath,
  findRecordByDocId as findPostLinkByDocId,
  pickCanonicalSlug,
  readPostLinks,
} from "./post-links.mjs";

const SUMMARY_SYSTEM_PROMPT = [
  "Write the bilingual excerpt shown beneath the title on a personal blog, in both Chinese and English.",
  "Deliver the core substance directly as standalone prose. For an argument, tutorial, or analysis, state the central claim or method together with the key reason, mechanism, or condition. For a personal essay, memoir, letter, or literary piece, foreground the concrete situation, scene, contrast, or realization that carries its emotional weight.",
  "Match the original's tone and nuance without writing in the first person and without referring to the piece, its writer, or a stand-in such as a listener or narrator. Never use first-person pronouns (such as 我, 我们, I, me, my, we, our, us) or meta-framing (such as 本文, 这篇文章, 这封信, 作者, 笔者, 博主, 叙述者, 一位听众, this article, this post, this piece, this letter, the author, the writer, the narrator, or opening verbs like 探讨, 介绍, 讲述, 回忆, explores, discusses, recalls, reflects on). When the source is deeply personal, make the situation, experience, tension, or insight itself the grammatical subject.",
  "Use only what the source supports, keep attributions accurate, and preserve uncertainty. Express the same core meaning and named subjects naturally and idiomatically in each language, without dropping key figures in one language. Use a translated name for a person, product, or organization only if the source gives it; otherwise keep the original name.",
  "Return a JSON object with zh and en string fields, each written as one or at most two complete sentences (never three). Use plain text only—no Markdown, LaTeX, underscores for subscripts, code syntax, or URLs—and express any mathematical formulas briefly in plain words or Unicode rather than full equations. Keep each field within 120 Chinese characters and 60 English words (aiming for roughly 65–100 Chinese characters and 30–50 English words).",
].join("\n");

/**
 * @param {string} value
 * @returns {string}
 */
function proseOnly(value) {
  return value
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[`*_>#(){}|~!-]/g, " ");
}

/**
 * Detect primary prose language matching TS/PHP SDK `detectLocale`.
 * @param {string} title
 * @param {string} summary
 * @param {string} body
 * @returns {"zh" | "en"}
 */
export function detectLocale(title, summary, body) {
  const cleanBody = stripCitationFrontmatter(body);
  const value = proseOnly(`${title}\n${summary}\n${cleanBody}`);
  const chinese = (value.match(/[\u3400-\u9fff]/g) ?? []).length;
  const latinWords = (value.match(/[A-Za-z]+/g) ?? []).length;
  return chinese > latinWords ? "zh" : "en";
}

/**
 * @param {"zh" | "en"} locale
 * @returns {"zh" | "en"}
 */
export function targetLocale(locale) {
  return locale === "zh" ? "en" : "zh";
}

/**
 * Compute content hash matching TS/PHP SDK `contentHash`.
 * @param {string} title
 * @param {string} summary
 * @param {string} body
 * @returns {string}
 */
export function contentHash(title, summary, body) {
  return createHash("sha256")
    .update(JSON.stringify([title.trim(), summary.trim(), body]))
    .digest("hex");
}

/**
 * Resolve `summarySource` from existing translations matching TS/PHP SDK.
 * @param {{
 *   existing?: Record<string, any> | null,
 *   sourceLocale?: string | null,
 *   currentSummary?: string,
 * }} input
 * @returns {"author" | "ai" | undefined}
 */
export function resolveSummarySource(input = {}) {
  const hasCurrent = typeof input.currentSummary === "string";
  const currentTrimmed = hasCurrent ? String(input.currentSummary).trim() : "";
  if (hasCurrent && !currentTrimmed) return undefined;
  const existing =
    input.existing &&
    typeof input.existing === "object" &&
    !Array.isArray(input.existing)
      ? input.existing
      : {};
  const locales =
    input.sourceLocale === "zh" || input.sourceLocale === "en"
      ? [input.sourceLocale, targetLocale(input.sourceLocale)]
      : ["zh", "en"];
  for (const locale of locales) {
    const entry = existing[locale];
    if (!entry || typeof entry !== "object") continue;
    const src =
      entry.summarySource === "author" || entry.summarySource === "ai"
        ? entry.summarySource
        : undefined;
    if (!src) continue;
    if (!hasCurrent || String(entry.summary ?? "").trim() === currentTrimmed) {
      return src;
    }
  }
  return undefined;
}

/**
 * @param {any} message
 * @returns {string}
 */
function extractAssistantText(message) {
  if (!message) return "";
  if (typeof message === "string") return message;
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return message.content
    .filter(
      (/** @type {any} */ block) =>
        block && block.type === "text" && typeof block.text === "string",
    )
    .map((/** @type {any} */ block) => block.text)
    .join("");
}

/**
 * Extract a JSON object from model output, tolerating `<think>` blocks and code fences.
 * @param {string} rawText
 * @returns {Record<string, unknown>}
 */
export function parseJsonObjectFromModelReply(rawText) {
  const withoutThink = String(rawText ?? "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .trim();
  const fenceMatch = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(withoutThink);
  const candidate = (fenceMatch ? fenceMatch[1] : withoutThink).trim();
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    const firstBrace = candidate.indexOf("{");
    const lastBrace = candidate.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      const sliced = candidate.slice(firstBrace, lastBrace + 1);
      const parsed = JSON.parse(sliced);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed;
      }
    }
  }
  throw new Error("ai_invalid_output");
}

/**
 * Generate bilingual summaries using the active pi-ai model runtime.
 * @param {{ model: any, apiKey: string }} runtime
 * @param {{ title: string, body: string }} input
 * @param {"zh" | "en"} sourceLocale
 * @param {{ completeFn?: typeof completeSimple, timeoutMs?: number }} [options]
 * @returns {Promise<{ zh: string, en: string }>}
 */
export async function generateLocalBilingualSummary(
  runtime,
  input,
  sourceLocale,
  options = {},
) {
  const completeFn = options.completeFn ?? completeSimple;
  const cleanBody = stripCitationFrontmatter(input.body);
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? 60_000,
  );
  try {
    const reply = await completeFn(
      runtime.model,
      {
        systemPrompt: SUMMARY_SYSTEM_PROMPT,
        messages: [
          {
            role: "user",
            content: JSON.stringify({
              sourceLocale,
              title: input.title,
              body: cleanBody,
            }),
            timestamp: Date.now(),
          },
        ],
      },
      {
        apiKey: runtime.apiKey,
        temperature: 0.2,
        maxTokens: 1200,
        signal: controller.signal,
      },
    );
    if (reply?.stopReason === "error") {
      throw new Error(reply.errorMessage || "ai_error");
    }
    const text = extractAssistantText(reply);
    if (!text.trim()) throw new Error("ai_empty_response");
    const result = parseJsonObjectFromModelReply(text);
    if (typeof result.zh !== "string" || typeof result.en !== "string") {
      throw new Error("ai_invalid_output");
    }
    const zh = result.zh.trim();
    const en = result.en.trim();
    if (!zh || !en) throw new Error("ai_invalid_output");
    return { zh, en };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Translate a post into the opposite locale using the active pi-ai model runtime.
 * Strips citation frontmatter before sending and re-attaches it verbatim.
 * @param {{ model: any, apiKey: string }} runtime
 * @param {{ title: string, summary: string, body: string }} input
 * @param {"zh" | "en"} from
 * @param {"zh" | "en"} to
 * @param {{ completeFn?: typeof completeSimple, timeoutMs?: number }} [options]
 * @returns {Promise<{ title: string, summary: string, body: string }>}
 */
export async function translatePostLocally(
  runtime,
  input,
  from,
  to,
  options = {},
) {
  const completeFn = options.completeFn ?? completeSimple;
  const extracted = extractCitationFrontmatter(input.body);
  const cleanInputBody = extracted.body;
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? 120_000,
  );
  try {
    const reply = await completeFn(
      runtime.model,
      {
        systemPrompt: `Translate ${from === "zh" ? "Chinese" : "English"} article content into ${to === "zh" ? "Chinese" : "English"}. Return ONLY valid JSON with string fields "title", "summary", and "body". Preserve Markdown structure, code blocks, URLs, images (including /uploads/... relative paths), product names, Pandoc citation markers (such as [@key], [@a; @b, p. 12], [-@key]) verbatim without translating keys or altering brackets, and technical terms. Do not add facts.`,
        messages: [
          {
            role: "user",
            content: JSON.stringify({
              title: input.title,
              summary: input.summary,
              body: cleanInputBody,
            }),
            timestamp: Date.now(),
          },
        ],
      },
      {
        apiKey: runtime.apiKey,
        temperature: 0.2,
        maxTokens: Math.min(runtime.model?.maxTokens ?? 16_000, 16_000),
        signal: controller.signal,
      },
    );
    if (reply?.stopReason === "error") {
      throw new Error(reply.errorMessage || "ai_error");
    }
    const text = extractAssistantText(reply);
    if (!text.trim()) throw new Error("ai_empty_response");
    const result = parseJsonObjectFromModelReply(text);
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
      !title ||
      !body.trim() ||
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
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Generate a complete canonical bilingual enrichment payload for one article.
 * Preserves author-written summaries (`summarySource === "author"`) and marks
 * AI-generated summaries with `summarySource: "ai"`.
 * @param {{ model: any, apiKey: string }} runtime
 * @param {{
 *   title: string,
 *   summary: string,
 *   summarySource?: "author" | "ai",
 *   body: string,
 * }} input
 * @param {{ regenerateSummary?: boolean, completeFn?: typeof completeSimple, now?: string }} [options]
 */
export async function enrichPostLocally(runtime, input, options = {}) {
  const now = options.now ?? new Date().toISOString();
  const title = input.title.trim();
  const initialSummary = input.summary.trim();
  const body = input.body;
  const sourceLocale = detectLocale(title, initialSummary, body);
  const target = targetLocale(sourceLocale);
  const baseContentHash = contentHash(title, initialSummary, body);

  const isAuthorSummary =
    initialSummary.length > 0 && input.summarySource === "author";
  const shouldGenerateSummary =
    !isAuthorSummary &&
    (Boolean(options.regenerateSummary) || initialSummary.length === 0);

  /** @type {{ zh: string, en: string } | null} */
  let generatedSummaries = null;
  if (shouldGenerateSummary) {
    generatedSummaries = await generateLocalBilingualSummary(
      runtime,
      { title, body },
      sourceLocale,
      { completeFn: options.completeFn },
    );
  }

  const finalSummary = generatedSummaries
    ? generatedSummaries[sourceLocale]
    : initialSummary;
  /** @type {"author" | "ai" | undefined} */
  const finalSummarySource = !finalSummary
    ? undefined
    : generatedSummaries
      ? "ai"
      : input.summarySource === "ai"
        ? "ai"
        : "author";

  const translated = await translatePostLocally(
    runtime,
    { title, summary: finalSummary, body },
    sourceLocale,
    target,
    { completeFn: options.completeFn },
  );
  const targetSummary =
    (generatedSummaries ? generatedSummaries[target] : "") ||
    translated.summary;
  const finalHash = contentHash(title, finalSummary, body);

  return {
    baseContentHash,
    sourceHash: finalHash,
    sourceLocale,
    summary: finalSummary,
    ...(finalSummarySource ? { summarySource: finalSummarySource } : {}),
    translations: {
      [sourceLocale]: {
        title,
        summary: finalSummary,
        ...(finalSummarySource ? { summarySource: finalSummarySource } : {}),
        body,
        source: "author",
        status: "ready",
        contentHash: finalHash,
        updatedAt: now,
      },
      [target]: {
        title: translated.title,
        summary: targetSummary,
        ...(targetSummary.trim() ? { summarySource: "ai" } : {}),
        body: translated.body,
        source: "ai",
        status: "ready",
        contentHash: finalHash,
        updatedAt: now,
      },
    },
  };
}

/**
 * Create a manager that runs local background enrichment on published/hidden
 * posts, caches results in `post-links.json`, syncs identical translations
 * to all bound sites via `PUT /api/admin/posts/:id/translations`, and resumes
 * incomplete work across offline failures and restarts.
 *
 * @param {{
 *   linksPath?: string,
 *   settingsPath?: string,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   piAgentDir?: string,
 *   mutatePostLinks: (fn: (store: any, markDirty: () => void) => any, linksPath?: string) => Promise<any>,
 *   readPostLinks?: (linksPath?: string) => Promise<any>,
 *   getSiteClientContext: (siteUrl: string) => Promise<{ conn: any, client: any }>,
 *   isAuthConnection: (conn: any) => boolean,
 *   resolveRuntime?: () => Promise<{ configured: boolean, model: any, apiKey: string } | null>,
 *   enrichPost?: (runtime: { model: any, apiKey: string }, input: any, opts?: any) => Promise<any>,
 *   completeFn?: typeof completeSimple,
 *   readLocalPostFile?: (filePath: string) => Promise<any>,
 *   writeLocalSummaryIfUnchanged?: (params: {
 *     localFilePath: string,
 *     summary: string,
 *     previousSummary?: string,
 *     editGeneration: number,
 *   }) => Promise<boolean>,
 *   getEditGeneration?: (filePath: string | null | undefined) => number,
 *   isNetworkFailure?: (error: unknown) => boolean,
 *   onStatus?: (event: any) => void,
 * }} deps
 */
export function createLocalEnrichmentManager(deps) {
  /** @type {Map<string, number>} */
  const docGeneration = new Map();
  /** @type {Map<string, Promise<void>>} */
  const activeJobs = new Map();

  function emit(event) {
    try {
      deps.onStatus?.(event);
    } catch {
      // Ignore UI subscriber errors
    }
  }

  async function resolveActiveRuntime() {
    if (deps.resolveRuntime) {
      return deps.resolveRuntime();
    }
    const settingsPath =
      deps.settingsPath ?? defaultAgentSettingsPath(deps.env ?? process.env);
    const settings = await readAgentSettings(settingsPath);
    return resolveEffectiveAgentRuntime(settings, {
      piAgentDir: deps.piAgentDir,
      env: deps.env,
    });
  }

  /**
   * Sync a persisted `record.enrichment` payload to every live bound site
   * that has not yet acknowledged `enrichment.sourceHash`.
   * @param {string} docId
   */
  async function syncEnrichmentToSites(docId) {
    const linksPath =
      deps.linksPath ?? defaultPostLinksPath(deps.env ?? process.env);
    const linksStore = await (deps.readPostLinks ?? readPostLinks)(linksPath);
    const record = findPostLinkByDocId(linksStore, docId);
    const enrichment = record?.enrichment;
    if (!record || !enrichment) return;

    const liveBindings = Object.entries(record.bindings ?? {}).filter(
      ([siteUrl, binding]) =>
        !isWechatSiteUrl(siteUrl) &&
        binding?.postId &&
        isLivePostStatus(binding.status ?? "draft"),
    );
    if (liveBindings.length === 0) return;

    /** @type {Array<{ siteUrl: string, updated: any, publicPath: string }>} */
    const syncedUpdates = [];
    /** @type {string[]} */
    const conflictSites = [];

    await Promise.all(
      liveBindings.map(async ([siteUrl, binding]) => {
        if (enrichment.syncedSites?.[siteUrl] === enrichment.sourceHash) {
          return;
        }
        try {
          const { conn, client } = await deps.getSiteClientContext(siteUrl);
          if (!deps.isAuthConnection(conn)) return;
          if (typeof client.updatePostTranslations !== "function") return;
          const updated = await client.updatePostTranslations(binding.postId, {
            expectedContentHash: enrichment.baseContentHash,
            sourceLocale: enrichment.sourceLocale,
            summary: enrichment.summary,
            ...(enrichment.summarySource
              ? { summarySource: enrichment.summarySource }
              : {}),
            translations: enrichment.translations,
          });
          const canonicalPath = publicPostPath(updated);
          deps.onSiteMutated?.(siteUrl, binding.postId);
          syncedUpdates.push({
            siteUrl,
            updated,
            publicPath: canonicalPath,
          });
        } catch (error) {
          const status =
            error && typeof error === "object"
              ? /** @type {any} */ (error).status
              : undefined;
          if (status === 409 || status === 404) {
            conflictSites.push(siteUrl);
          }
          // Network/offline failures remain un-acked for retry on reconnect
        }
      }),
    );

    if (syncedUpdates.length === 0 && conflictSites.length === 0) {
      return;
    }

    const updatedRecord = await deps.mutatePostLinks(
      (store, markDirty) => {
        const rec = findPostLinkByDocId(store, docId);
        if (!rec || !rec.enrichment) return null;
        if (!rec.enrichment.syncedSites) rec.enrichment.syncedSites = {};
        for (const hit of syncedUpdates) {
          if (
            rec.enrichment.sourceHash === enrichment.sourceHash &&
            hit.updated
          ) {
            rec.enrichment.syncedSites[hit.siteUrl] = enrichment.sourceHash;
          }
          const existingBinding = rec.bindings?.[hit.siteUrl];
          if (existingBinding && hit.updated) {
            existingBinding.slug = hit.updated.slug || existingBinding.slug;
            existingBinding.publicPath =
              hit.publicPath || existingBinding.publicPath;
            existingBinding.updatedAt =
              hit.updated.updatedAt || existingBinding.updatedAt;
            existingBinding.lastSyncedAt = new Date().toISOString();
          }
        }
        for (const cSite of conflictSites) {
          if (rec.enrichment.sourceHash === enrichment.sourceHash) {
            rec.enrichment.syncedSites[cSite] = enrichment.sourceHash;
          }
        }
        const nextCanonicalSlug = pickCanonicalSlug(rec);
        if (nextCanonicalSlug) {
          rec.slug = nextCanonicalSlug;
        }
        markDirty();
        return structuredClone(rec);
      },
      linksPath,
    );

    if (updatedRecord && syncedUpdates.length > 0) {
      if (
        enrichment.summarySource === "ai" &&
        enrichment.summary &&
        record.localFilePath &&
        deps.writeLocalSummaryIfUnchanged &&
        typeof enrichment.baseSummary === "string" &&
        enrichment.summary.trim() !== enrichment.baseSummary.trim()
      ) {
        try {
          await deps.writeLocalSummaryIfUnchanged({
            localFilePath: record.localFilePath,
            summary: enrichment.summary,
            previousSummary: enrichment.baseSummary,
            editGeneration: deps.getEditGeneration?.(record.localFilePath) ?? 0,
          });
        } catch {
          // Local file may have been moved or deleted
        }
      }
      emit({
        type: "synced",
        docId: updatedRecord.docId,
        localFilePath: updatedRecord.localFilePath,
        summary: enrichment.summary,
        ...(typeof enrichment.baseSummary === "string"
          ? { previousSummary: enrichment.baseSummary }
          : {}),
        summarySource: enrichment.summarySource,
        sourceLocale: enrichment.sourceLocale,
        translations: enrichment.translations,
        bindings: updatedRecord.bindings,
        updatedSites: syncedUpdates.map((s) => s.siteUrl),
      });
    }
  }

  /**
   * @param {{
   *   docId: string,
   *   title: string,
   *   summary: string,
   *   summarySource?: "author" | "ai",
   *   body: string,
   *   status: string,
   *   regenerateSummary?: boolean,
   *   editGeneration?: number,
   * }} params
   */
  async function scheduleForDoc(params) {
    if (!params?.docId || !isLivePostStatus(params.status)) return;
    const title = String(params.title ?? "").trim();
    const summary = String(params.summary ?? "").trim();
    const body = String(params.body ?? "");
    if (!title || !stripCitationFrontmatter(body).trim()) return;

    const baseContentHash = contentHash(title, summary, body);
    const linksPath =
      deps.linksPath ?? defaultPostLinksPath(deps.env ?? process.env);

    const existingLinks = await (deps.readPostLinks ?? readPostLinks)(
      linksPath,
    );
    const currentRecord = findPostLinkByDocId(existingLinks, params.docId);
    if (!currentRecord) return;

    if (
      currentRecord.enrichment &&
      (currentRecord.enrichment.baseContentHash === baseContentHash ||
        currentRecord.enrichment.sourceHash === baseContentHash)
    ) {
      if (
        currentRecord.enrichment.summarySource === "ai" &&
        currentRecord.enrichment.summary &&
        currentRecord.localFilePath &&
        deps.writeLocalSummaryIfUnchanged &&
        currentRecord.enrichment.baseContentHash === baseContentHash &&
        currentRecord.enrichment.sourceHash !== baseContentHash
      ) {
        try {
          await deps.writeLocalSummaryIfUnchanged({
            localFilePath: currentRecord.localFilePath,
            summary: currentRecord.enrichment.summary,
            previousSummary: currentRecord.enrichment.baseSummary ?? summary,
            editGeneration:
              params.editGeneration ??
              (deps.getEditGeneration?.(currentRecord.localFilePath) ?? 0),
          });
        } catch {
          // Local file may have been moved or deleted
        }
      }
      await syncEnrichmentToSites(params.docId);
      return;
    }

    const gen = (docGeneration.get(params.docId) ?? 0) + 1;
    docGeneration.set(params.docId, gen);

    const now = new Date().toISOString();
    await deps.mutatePostLinks((store, markDirty) => {
      const rec = findPostLinkByDocId(store, params.docId);
      if (!rec) return;
      rec.pendingEnrichment = {
        baseContentHash,
        title,
        summary,
        ...(params.summarySource ? { summarySource: params.summarySource } : {}),
        body,
        regenerateSummary: Boolean(params.regenerateSummary),
        updatedAt: now,
      };
      markDirty();
    }, linksPath);

    const jobPromise = (async () => {
      const runtime = await resolveActiveRuntime();
      if (!runtime?.model || !runtime?.configured) {
        await deps.mutatePostLinks((store, markDirty) => {
          const rec = findPostLinkByDocId(store, params.docId);
          if (rec?.pendingEnrichment?.baseContentHash === baseContentHash) {
            delete rec.pendingEnrichment;
            markDirty();
          }
        }, linksPath);
        emit({
          type: "unconfigured",
          docId: params.docId,
          localFilePath: currentRecord.localFilePath,
        });
        return;
      }

      emit({
        type: "running",
        docId: params.docId,
        localFilePath: currentRecord.localFilePath,
      });

      const enrichFn = deps.enrichPost ?? enrichPostLocally;
      const enrichment = await enrichFn(
        runtime,
        {
          title,
          summary,
          summarySource: params.summarySource,
          body,
        },
        {
          regenerateSummary: Boolean(params.regenerateSummary),
          completeFn: deps.completeFn,
        },
      );

      if (docGeneration.get(params.docId) !== gen) {
        return;
      }

      const localFilePath = currentRecord.localFilePath;
      if (
        enrichment.summarySource === "ai" &&
        enrichment.summary &&
        localFilePath &&
        deps.writeLocalSummaryIfUnchanged
      ) {
        try {
          await deps.writeLocalSummaryIfUnchanged({
            localFilePath,
            summary: enrichment.summary,
            previousSummary: summary,
            editGeneration:
              params.editGeneration ??
              (deps.getEditGeneration?.(localFilePath) ?? 0),
          });
        } catch {
          // Local file may have been moved or deleted
        }
      }

      await deps.mutatePostLinks((store, markDirty) => {
        const rec = findPostLinkByDocId(store, params.docId);
        if (!rec) return;
        rec.enrichment = {
          baseContentHash,
          baseSummary: summary,
          sourceHash: enrichment.sourceHash,
          sourceLocale: enrichment.sourceLocale,
          summary: enrichment.summary,
          ...(enrichment.summarySource
            ? { summarySource: enrichment.summarySource }
            : {}),
          translations: enrichment.translations,
          syncedSites: {},
          updatedAt: new Date().toISOString(),
        };
        if (rec.pendingEnrichment?.baseContentHash === baseContentHash) {
          delete rec.pendingEnrichment;
        }
        markDirty();
      }, linksPath);

      await syncEnrichmentToSites(params.docId);
    })()
      .catch((error) => {
        emit({
          type: "failed",
          docId: params.docId,
          localFilePath: currentRecord.localFilePath,
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        if (activeJobs.get(params.docId) === jobPromise) {
          activeJobs.delete(params.docId);
        }
      });

    activeJobs.set(params.docId, jobPromise);
    return jobPromise;
  }

  /**
   * Resume unfinished `pendingEnrichment` tasks and replay cached `enrichment`
   * to any bound live sites that were previously offline or un-synced.
   */
  async function syncPendingEnrichments() {
    const linksPath =
      deps.linksPath ?? defaultPostLinksPath(deps.env ?? process.env);
    const linksStore = await (deps.readPostLinks ?? readPostLinks)(linksPath);
    const records = Object.values(linksStore.records ?? {});

    for (const rec of records) {
      if (!rec?.docId) continue;
      const hasLiveBinding = Object.values(rec.bindings ?? {}).some(
        (b) => b?.postId && isLivePostStatus(b.status ?? "draft"),
      );
      if (!hasLiveBinding) continue;

      if (rec.pendingEnrichment && !activeJobs.has(rec.docId)) {
        const p = rec.pendingEnrichment;
        await scheduleForDoc({
          docId: rec.docId,
          title: p.title,
          summary: p.summary,
          summarySource: p.summarySource,
          body: p.body,
          status: "published",
          regenerateSummary: p.regenerateSummary,
          editGeneration: deps.getEditGeneration?.(rec.localFilePath) ?? 0,
        });
      } else if (rec.enrichment) {
        await syncEnrichmentToSites(rec.docId);
      }
    }
  }

  return {
    scheduleForDoc,
    syncEnrichmentToSites,
    syncPendingEnrichments,
    waitForAll: () => Promise.all([...activeJobs.values()]),
  };
}

export function resolveEnrichmentFileSummaryPath(localFilePath) {
  return path.resolve(localFilePath);
}
