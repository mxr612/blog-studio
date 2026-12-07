import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  buildProtocolHeaders,
  isObjectId,
  paginateBlogPosts,
  type BlogPost,
  type CommentStatus,
  type SiteFeatureKey,
} from "@blog-studio/protocol";
import { isAiConfigured, generateBilingualSummary, runAutoEnrichment, translatePost } from "./ai.js";
import {
  authenticateAdminRequest,
  buildSessionCookieHeader,
  createSessionToken,
  SESSION_MAX_AGE_SECONDS,
  verifyAdminCredentials,
} from "./auth.js";
import { renderMarkdownWithCitations } from "./citations.js";
import {
  buildCliBundleFromFiles,
  DEFAULT_CLI_VERSION_META,
  filterCapabilitiesForFeatures,
  resolveSiteFeatures,
} from "./cli-bundle.js";
import {
  commentListOrderDirection,
  commentStatusValues,
  parseCommentStatusQuery,
} from "./comment-filter.js";
import {
  createMemoryPowReplayStore,
  createPowChallenge,
  isHoneypotTriggered,
  normalizePowMaxNumber,
  normalizePowTtlMs,
  verifyPowSolution,
} from "./comment-pow.js";
import {
  extractRootDomain,
  extractSpamSignalsFromComment,
  matchesSpamRules,
  normalizeSpamEmail,
} from "./comment-spam.js";
import {
  createMemoryUploadStore,
  imageExtension,
  imageMimeType,
  MAX_IMAGE_BYTES,
} from "./image.js";
import {
  ApiHttpError,
  applyBilingualSummaries,
  draftMatchesPublished,
  isLivePostStatus,
  localizePost,
  needsAutoEnrichment,
  needsAutoTranslation,
  parsePostDraftInput,
  prepareAuthorTranslations,
  publicContentChanged,
  requestedPublishedAt,
  resolvePostSlug,
  resolvePublishedAt,
  resolveUpdateSummary,
  toPublicPost,
  validatePostInput,
} from "./post-utils.js";
import { createRateLimiter, extractClientIp } from "./throttle.js";
import type {
  BlogServerOptions,
  StoredFriendLinkInput,
} from "./types.js";

const ALLOWED_MODERATION = new Set<string>(commentStatusValues);

function cleanString(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function validateLinkInput(body: Record<string, unknown>): StoredFriendLinkInput {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const url = typeof body.url === "string" ? body.url.trim() : "";
  if (!name || !/^https?:\/\//i.test(url)) {
    throw new ApiHttpError(400, "name and a valid http(s) url are required");
  }
  const sortNum = Number(body.sort);
  return {
    name,
    url,
    description:
      typeof body.description === "string"
        ? body.description.trim() || null
        : null,
    image: typeof body.image === "string" ? body.image.trim() || null : null,
    sort: Number.isFinite(sortNum) ? sortNum : 0,
    isActive: body.isActive !== false,
  };
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const raw = await request.text();
  if (!raw.trim()) {
    throw new ApiHttpError(400, "a JSON body is required");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ApiHttpError(400, "invalid JSON body");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ApiHttpError(400, "a JSON object body is required");
  }
  return parsed as Record<string, unknown>;
}

async function readOptionalJsonBody(
  request: Request,
): Promise<Record<string, unknown>> {
  const raw = await request.text();
  if (!raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ApiHttpError(400, "invalid JSON body");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ApiHttpError(400, "a JSON object body is required");
  }
  return parsed as Record<string, unknown>;
}

function isSecureRequest(request: Request): boolean {
  const proto = request.headers.get("x-forwarded-proto")?.toLowerCase();
  if (proto === "https") return true;
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return false;
  }
}

export interface BlogServer {
  isHandledPath(pathname: string): boolean;
  handle(
    request: Request,
    meta?: { clientIp?: string },
  ): Promise<Response>;
  toNodeHandler(): (req: IncomingMessage, res: ServerResponse) => Promise<void>;
}

export function createBlogServer(options: BlogServerOptions): BlogServer {
  const store = options.store;
  const uploads = options.uploads ?? createMemoryUploadStore();
  const features = resolveSiteFeatures(options.features);
  const cliMeta = {
    version: options.cliBundle?.version ?? DEFAULT_CLI_VERSION_META.version,
    protocolVersion:
      options.cliBundle?.protocolVersion ??
      DEFAULT_CLI_VERSION_META.protocolVersion,
    minCliVersion:
      options.cliBundle?.minCliVersion ??
      DEFAULT_CLI_VERSION_META.minCliVersion,
    capabilities:
      options.cliBundle?.capabilities ?? DEFAULT_CLI_VERSION_META.capabilities,
  };
  const protoHeaders = buildProtocolHeaders(cliMeta, {
    headerPrefix: options.headerPrefix,
    emitLegacyHeaders: options.emitLegacyHeaders,
  });

  const memReplay = createMemoryPowReplayStore();
  const powReplayStore = {
    has: (sig: string, now?: number) =>
      store.hasPowReplay ? store.hasPowReplay(sig, now) : memReplay.has(sig, now),
    consume: (sig: string, exp: number, now?: number) =>
      store.consumePowReplay
        ? store.consumePowReplay(sig, exp, now)
        : memReplay.consume(sig, exp, now),
  };

  const memLoginLimiter = createRateLimiter({ windowMs: 15 * 60_000, max: 10 });
  const memChallengeLimiter = createRateLimiter({ windowMs: 60_000, max: 20 });
  const memBurstLimiter = createRateLimiter({ windowMs: 60_000, max: 10 });
  const memSubmitLimiter = createRateLimiter({ windowMs: 30_000, max: 1 });

  async function hitRate(
    bucket: string,
    windowMs: number,
    max: number,
    fallback: ReturnType<typeof createRateLimiter>,
    key: string,
  ): Promise<boolean> {
    if (store.hitRateLimit) {
      return store.hitRateLimit(bucket, windowMs, max);
    }
    return fallback.hit(key);
  }

  async function clearRate(
    bucket: string,
    fallback: ReturnType<typeof createRateLimiter>,
    key: string,
  ): Promise<void> {
    if (store.clearRateLimit) {
      await store.clearRateLimit(bucket);
    } else {
      fallback.clear(key);
    }
  }

  let cachedSecret: string | null = options.auth.sessionSecret?.trim() || null;
  async function getSessionSecret(): Promise<string> {
    if (cachedSecret) return cachedSecret;
    cachedSecret = await store.setMetaIfMissing(
      "blog_session_secret",
      randomBytes(32).toString("hex"),
    );
    return cachedSecret;
  }

  function json(
    status: number,
    payload: unknown,
    isAdminRoute: boolean,
    extraHeaders: Record<string, string> = {},
  ): Response {
    const headers: Record<string, string> = {
      "content-type": "application/json; charset=utf-8",
      ...(isAdminRoute
        ? { ...protoHeaders, "cache-control": "no-store" }
        : {}),
      ...extraHeaders,
    };
    return new Response(JSON.stringify(payload), { status, headers });
  }

  function errorJson(
    status: number,
    statusMessage: string,
    isAdminRoute: boolean,
    data?: Record<string, unknown>,
    extraHeaders: Record<string, string> = {},
  ): Response {
    const body: Record<string, unknown> = {
      statusCode: status,
      statusMessage,
      message: statusMessage,
    };
    if (data && Object.keys(data).length > 0) {
      body.data = data;
    }
    return json(status, body, isAdminRoute, extraHeaders);
  }

  function requireFeature(feature: SiteFeatureKey): void {
    if (!features[feature]) {
      throw new ApiHttpError(404, "Feature disabled", {
        code: "FEATURE_DISABLED",
        feature,
      });
    }
  }

  function requireId(raw: string, message = "not found", status = 404): string {
    const normalized = decodeURIComponent(raw).trim().toLowerCase();
    if (!isObjectId(normalized)) {
      throw new ApiHttpError(status, message);
    }
    return normalized;
  }

  function scheduleEnrichment(
    post: BlogPost,
    sourceHash: string,
    regenerateSummary: boolean,
  ): void {
    const enrichment = needsAutoEnrichment({
      status: post.status,
      title: post.title,
      body: post.body,
      summary: post.summary,
      sourceLocale: post.sourceLocale ?? "en",
      sourceHash,
      translations: post.translations,
      regenerateSummary,
    });
    if (
      (enrichment.needsSummary || enrichment.needsTranslation) &&
      isAiConfigured(options.ai)
    ) {
      const task = runAutoEnrichment(store, options.ai, post.id, sourceHash, {
        regenerateSummary: enrichment.needsSummary,
      }).catch(() => {});
      options.onBackgroundTask?.(task);
    }
  }

  async function handleUploads(
    method: string,
    encodedName: string,
  ): Promise<Response> {
    if (method !== "GET" && method !== "HEAD") {
      return errorJson(405, "Method not allowed", false);
    }
    let name: string;
    try {
      name = decodeURIComponent(encodedName);
    } catch {
      return errorJson(400, "Invalid file name", false);
    }
    const loaded = await uploads.load(name);
    if (!loaded) {
      return errorJson(404, "File not found", false);
    }
    return new Response(
      method === "HEAD" ? null : new Uint8Array(loaded.bytes),
      {
        status: 200,
        headers: {
          "content-type": loaded.contentType || imageMimeType(name),
          "x-content-type-options": "nosniff",
          "content-length": String(loaded.bytes.byteLength),
          "cache-control": "public, max-age=31536000, immutable",
        },
      },
    );
  }

  async function handleAdminRoute(
    request: Request,
    method: string,
    pathname: string,
    url: URL,
    adminUsername: string,
  ): Promise<Response> {
    if (pathname === "/api/admin/cli/manifest" && method === "GET") {
      if (options.cliBundle?.files && options.cliBundle.files.length > 0) {
        const { manifest } = buildCliBundleFromFiles(
          options.cliBundle.files,
          cliMeta,
        );
        return json(
          200,
          {
            ...manifest,
            features,
            capabilities: filterCapabilitiesForFeatures(
              manifest.capabilities,
              features,
            ),
          },
          true,
        );
      }
      return json(
        200,
        {
          ...cliMeta,
          features,
          capabilities: filterCapabilitiesForFeatures(
            cliMeta.capabilities,
            features,
          ),
          bundleSha256: "",
          skillSha256: "",
          files: [],
        },
        true,
      );
    }

    if (pathname === "/api/admin/cli/bundle" && method === "GET") {
      if (options.cliBundle?.files && options.cliBundle.files.length > 0) {
        const { bundle } = buildCliBundleFromFiles(
          options.cliBundle.files,
          cliMeta,
        );
        return json(200, bundle, true);
      }
      throw new ApiHttpError(
        501,
        "CLI bundle distribution is not hosted on this site",
      );
    }

    if (pathname === "/api/admin/upload" && method === "POST") {
      requireFeature("posts");
      let formData: FormData;
      try {
        formData = await request.formData();
      } catch {
        throw new ApiHttpError(400, "multipart form data is required");
      }
      const file = formData.get("file");
      if (!file || typeof file === "string") {
        throw new ApiHttpError(400, "file is required");
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.byteLength === 0) {
        throw new ApiHttpError(400, "file is required");
      }
      if (bytes.byteLength > MAX_IMAGE_BYTES) {
        throw new ApiHttpError(413, "file too large");
      }
      const declaredType = (file.type || "").toLowerCase().trim();
      if (
        declaredType &&
        ![
          "image/png",
          "image/jpeg",
          "image/webp",
          "image/gif",
        ].includes(declaredType)
      ) {
        throw new ApiHttpError(415, "unsupported image type");
      }
      const ext = imageExtension(bytes);
      if (!ext) {
        throw new ApiHttpError(415, "unsupported image type");
      }
      const filename = `${randomUUID()}${ext}`;
      const result = await uploads.store(
        filename,
        bytes,
        imageMimeType(filename),
      );
      return json(200, result, true);
    }

    // Posts
    if (pathname === "/api/admin/posts") {
      requireFeature("posts");
      if (method === "GET") {
        return json(200, await store.listAdminPosts(), true);
      }
      if (method === "POST") {
        const raw = await readJsonBody(request);
        const input = validatePostInput(raw);
        const now = new Date().toISOString();
        const slug = resolvePostSlug({
          status: input.status,
          title: input.title,
        });
        const { sourceLocale, sourceHash, translations } =
          prepareAuthorTranslations({
            title: input.title,
            summary: input.summary,
            body: input.body,
            now,
          });
        const publishedAt = resolvePublishedAt({
          status: input.status,
          publishedAt: input.publishedAt,
          now: new Date(now),
        });
        const created = await store.createPost({
          title: input.title,
          body: input.body,
          summary: input.summary,
          status: input.status,
          tags: input.tags,
          bibliography: input.bibliography ?? null,
          citationStyle: input.citationStyle ?? null,
          slug,
          sourceLocale,
          translations,
          publishedAt: publishedAt ? publishedAt.toISOString() : null,
          createdAt: now,
          updatedAt: now,
          contentUpdatedAt: now,
        });
        scheduleEnrichment(created, sourceHash, !created.summary.trim());
        return json(200, created, true);
      }
    }

    const postDraftMatch = /^\/api\/admin\/posts\/([^/]+)\/draft$/.exec(
      pathname,
    );
    if (postDraftMatch) {
      requireFeature("posts");
      const id = requireId(postDraftMatch[1]!, "post not found");
      if (method === "PUT") {
        const current = await store.getPostById(id);
        if (!current) throw new ApiHttpError(404, "post not found");
        if (!isLivePostStatus(current.status)) {
          throw new ApiHttpError(
            400,
            "staged drafts are only supported on published or hidden posts",
          );
        }
        const rawBody = await readJsonBody(request);
        const parsed = parsePostDraftInput(rawBody, current.publishedAt);
        const matchesLive = draftMatchesPublished(parsed, current);
        const now = new Date().toISOString();
        const nextDraft = matchesLive
          ? null
          : {
              title: parsed.title,
              body: parsed.body,
              tags: parsed.tags,
              publishedAt: parsed.publishedAt
                ? parsed.publishedAt.toISOString()
                : null,
              ...(parsed.bibliography !== undefined
                ? { bibliography: parsed.bibliography }
                : {}),
              ...(parsed.citationStyle !== undefined
                ? { citationStyle: parsed.citationStyle }
                : {}),
              updatedAt: now,
            };
        const updated = await store.savePostDraft(
          id,
          nextDraft,
          now,
          current.contentUpdatedAt ?? current.updatedAt,
        );
        if (!updated) throw new ApiHttpError(404, "post not found");
        return json(200, updated, true);
      }
      if (method === "DELETE") {
        const current = await store.getPostById(id);
        if (!current) throw new ApiHttpError(404, "post not found");
        const updated = await store.savePostDraft(
          id,
          null,
          new Date().toISOString(),
          current.contentUpdatedAt ?? current.updatedAt,
        );
        if (!updated) throw new ApiHttpError(404, "post not found");
        return json(200, updated, true);
      }
    }

    const postSummaryMatch = /^\/api\/admin\/posts\/([^/]+)\/summary$/.exec(
      pathname,
    );
    if (postSummaryMatch && method === "POST") {
      requireFeature("posts");
      const id = requireId(postSummaryMatch[1]!, "post not found");
      const post = await store.getPostById(id);
      if (!post) throw new ApiHttpError(404, "post not found");
      const detected = post.sourceLocale ?? "en";
      let summaries: { zh: string; en: string };
      try {
        summaries = await generateBilingualSummary(
          options.ai,
          { title: post.title, body: post.body },
          detected,
        );
      } catch (error) {
        const msg = error instanceof Error ? error.message : "";
        if (msg === "ai_not_configured") {
          throw new ApiHttpError(502, "AI provider is not configured");
        }
        if (msg === "ai_timeout") {
          throw new ApiHttpError(502, "summary provider timed out; retry later");
        }
        throw new ApiHttpError(502, "summary provider failed; retry later");
      }
      const now = new Date().toISOString();
      const merged = applyBilingualSummaries({
        existing: post.translations,
        title: post.title,
        prevSummary: post.summary,
        body: post.body,
        summaries,
        now,
      });
      const updated = await store.updatePostEnrichment(id, {
        sourceLocale: merged.sourceLocale,
        summary: merged.sourceSummary,
        translations: merged.translations,
        updatedAt: now,
        contentUpdatedAt: post.contentUpdatedAt ?? post.updatedAt,
      });
      if (!updated) throw new ApiHttpError(404, "post not found");
      if (
        needsAutoTranslation({
          status: updated.status,
          title: updated.title,
          body: updated.body,
          sourceLocale: merged.sourceLocale,
          sourceHash: merged.sourceHash,
          translations: updated.translations,
        }) &&
        isAiConfigured(options.ai)
      ) {
        const task = runAutoEnrichment(
          store,
          options.ai,
          id,
          merged.sourceHash,
          { regenerateSummary: false },
        ).catch(() => {});
        options.onBackgroundTask?.(task);
      }
      return json(200, updated, true);
    }

    const postTranslateMatch = /^\/api\/admin\/posts\/([^/]+)\/translate$/.exec(
      pathname,
    );
    if (postTranslateMatch && method === "POST") {
      requireFeature("posts");
      const id = requireId(postTranslateMatch[1]!, "post not found");
      const post = await store.getPostById(id);
      if (!post) throw new ApiHttpError(404, "post not found");
      const now = new Date().toISOString();
      const author = prepareAuthorTranslations({
        existing: post.translations,
        title: post.title,
        summary: post.summary,
        body: post.body,
        now,
      });
      let translated: { title: string; summary: string; body: string };
      try {
        translated = await translatePost(
          options.ai,
          { title: post.title, summary: post.summary, body: post.body },
          author.sourceLocale,
          author.target,
        );
      } catch (error) {
        const msg = error instanceof Error ? error.message : "";
        if (msg === "ai_not_configured") {
          throw new ApiHttpError(502, "AI provider is not configured");
        }
        if (msg === "ai_timeout") {
          throw new ApiHttpError(
            502,
            "translation provider timed out; retry later",
          );
        }
        throw new ApiHttpError(
          502,
          "translation provider failed; retry later",
        );
      }
      const nextTranslations = {
        ...author.translations,
        [author.target]: {
          ...translated,
          source: "ai" as const,
          status: "ready" as const,
          contentHash: author.sourceHash,
          updatedAt: now,
        },
      };
      const updated = await store.updatePostEnrichment(id, {
        sourceLocale: author.sourceLocale,
        translations: nextTranslations,
        updatedAt: now,
        contentUpdatedAt: now,
      });
      if (!updated) throw new ApiHttpError(404, "post not found");
      return json(200, updated, true);
    }

    const postItemMatch = /^\/api\/admin\/posts\/([^/]+)$/.exec(pathname);
    if (postItemMatch) {
      requireFeature("posts");
      const id = requireId(postItemMatch[1]!, "post not found");
      if (method === "GET") {
        const post = await store.getPostById(id);
        if (!post) throw new ApiHttpError(404, "post not found");
        return json(200, post, true);
      }
      if (method === "PUT") {
        const current = await store.getPostById(id);
        if (!current) throw new ApiHttpError(404, "post not found");
        const rawBody = await readJsonBody(request);
        const input = validatePostInput(rawBody);
        const contentChanged =
          current.title !== input.title || current.body !== input.body;
        const { effectiveSummary, regenerateSummary } = resolveUpdateSummary({
          rawSummary: rawBody.summary,
          currentSummary: current.summary,
          contentChanged,
        });
        const now = new Date().toISOString();
        const publishedAt = resolvePublishedAt({
          status: input.status,
          publishedAt: requestedPublishedAt(
            rawBody,
            input.publishedAt,
            current.publishedAt ? new Date(current.publishedAt) : null,
          ),
          now: new Date(now),
        });
        const effectiveBibliography =
          input.bibliography !== undefined
            ? input.bibliography
            : (current.bibliography ?? null);
        const effectiveCitationStyle =
          input.citationStyle !== undefined
            ? input.citationStyle
            : (current.citationStyle ?? null);
        const contentUpdatedAt = publicContentChanged(current, {
          title: input.title,
          body: input.body,
          summary: effectiveSummary,
          status: input.status,
          tags: input.tags,
          publishedAt,
          bibliography: effectiveBibliography,
          citationStyle: effectiveCitationStyle,
        })
          ? now
          : (current.contentUpdatedAt ?? current.updatedAt);

        const { sourceLocale, sourceHash, translations } =
          prepareAuthorTranslations({
            existing: current.translations,
            title: input.title,
            summary: effectiveSummary,
            body: input.body,
            now,
          });
        const updated = await store.updatePost(id, {
          title: input.title,
          body: input.body,
          summary: effectiveSummary,
          status: input.status,
          tags: input.tags,
          bibliography: effectiveBibliography,
          citationStyle: effectiveCitationStyle,
          slug: resolvePostSlug({
            currentSlug: current.slug,
            status: input.status,
            title: input.title,
          }),
          sourceLocale,
          translations,
          draft: null,
          publishedAt: publishedAt ? publishedAt.toISOString() : null,
          updatedAt: now,
          contentUpdatedAt,
        });
        if (!updated) throw new ApiHttpError(404, "post not found");
        scheduleEnrichment(updated, sourceHash, regenerateSummary);
        return json(200, updated, true);
      }
      if (method === "DELETE") {
        const archived = await store.archivePost(id, new Date().toISOString());
        if (!archived) throw new ApiHttpError(404, "post not found");
        return json(200, archived, true);
      }
    }

    // Comments
    if (pathname === "/api/admin/comments" && method === "GET") {
      requireFeature("comments");
      const rawPage = Number(url.searchParams.get("page") ?? 1);
      const page = Number.isFinite(rawPage)
        ? Math.max(1, Math.trunc(rawPage))
        : 1;
      const parsedStatus = parseCommentStatusQuery(
        url.searchParams.get("status") ?? undefined,
      );
      let statuses: CommentStatus[] | undefined;
      let mode: "pending" | "all";
      if (parsedStatus.kind === "unspecified") {
        const pending = await store.countCommentsByStatus("pending");
        if (pending > 0) {
          statuses = ["pending"];
          mode = "pending";
        } else {
          statuses = ["approved"];
          mode = "all";
        }
      } else if (parsedStatus.kind === "all") {
        statuses = undefined;
        mode = "all";
      } else if (parsedStatus.statuses.length === 1) {
        const only = parsedStatus.statuses[0]!;
        statuses = [only];
        mode = only === "pending" ? "pending" : "all";
      } else {
        statuses = parsedStatus.statuses;
        mode = "all";
      }

      const result = await store.listAdminComments({
        statuses,
        mode,
        orderBy: commentListOrderDirection(parsedStatus),
        page,
        pageSize: 20,
      });
      return json(200, result, true);
    }

    const commentMatch = /^\/api\/admin\/comments\/([^/]+)$/.exec(pathname);
    if (commentMatch && method === "PATCH") {
      requireFeature("comments");
      const id = requireId(commentMatch[1]!, "Comment not found");
      const body = await readJsonBody(request);
      const status = cleanString(body.status, 20);
      if (!ALLOWED_MODERATION.has(status)) {
        throw new ApiHttpError(400, "invalid moderation status");
      }
      const comment = await store.getCommentById(id);
      if (!comment) throw new ApiHttpError(404, "Comment not found");
      await store.updateCommentStatus(id, status as CommentStatus);

      const reply = cleanString(body.reply, 5000);
      if (reply) {
        await store.createComment({
          postId: comment.postId,
          parentId: comment.id,
          author: adminUsername,
          body: reply,
          status: "approved",
        });
      }

      let cascadedCount = 0;
      let addedRules: Array<{ kind: string; value: string }> = [];
      if (status === "spam") {
        const excludeDomains = [url.hostname, ...(options.domains ?? [])];
        const signals = extractSpamSignalsFromComment(comment, {
          excludeDomains,
        });
        if (signals.length > 0) {
          await store.upsertSpamRules(signals);
          cascadedCount = await store.sweepMatchingComments(signals, {
            excludeCommentId: comment.id,
          });
          addedRules = signals.map(({ kind, value }) => ({ kind, value }));
        }
      }

      return json(
        200,
        {
          ok: true,
          status,
          replied: Boolean(reply),
          cascadedCount,
          addedRules,
        },
        true,
      );
    }

    if (pathname === "/api/admin/comment-spam-rules") {
      requireFeature("comments");
      if (method === "GET") {
        return json(200, await store.listSpamRules(), true);
      }
      if (method === "POST") {
        const body = await readJsonBody(request);
        const kind = typeof body.kind === "string" ? body.kind.trim() : "";
        if (kind !== "email" && kind !== "domain") {
          throw new ApiHttpError(400, "invalid rule kind");
        }
        const normalized =
          kind === "email"
            ? normalizeSpamEmail(body.value)
            : extractRootDomain(body.value);
        if (!normalized) {
          throw new ApiHttpError(400, `invalid ${kind} value`);
        }
        const ruleInput = {
          kind: kind as "email" | "domain",
          value: normalized,
          key: `${kind}:${normalized}`,
        };
        const saved = (await store.upsertSpamRules([ruleInput]))[0];
        const cascadedCount =
          body.applyExisting === true
            ? await store.sweepMatchingComments([ruleInput])
            : 0;
        return json(200, { ok: true, rule: saved, cascadedCount }, true);
      }
    }

    const spamRuleMatch = /^\/api\/admin\/comment-spam-rules\/([^/]+)$/.exec(
      pathname,
    );
    if (spamRuleMatch && method === "DELETE") {
      requireFeature("comments");
      const id = requireId(spamRuleMatch[1]!, "Spam rule not found");
      if (!(await store.deleteSpamRule(id))) {
        throw new ApiHttpError(404, "Spam rule not found");
      }
      return json(200, { ok: true, id }, true);
    }

    // Links
    if (pathname === "/api/admin/links") {
      requireFeature("links");
      if (method === "GET") {
        return json(200, await store.listAdminLinks(), true);
      }
      if (method === "POST") {
        const input = validateLinkInput(await readJsonBody(request));
        return json(200, await store.createLink(input), true);
      }
    }

    const linkMatch = /^\/api\/admin\/links\/([^/]+)$/.exec(pathname);
    if (linkMatch) {
      requireFeature("links");
      const id = requireId(linkMatch[1]!, "link not found");
      if (method === "PUT") {
        const input = validateLinkInput(await readJsonBody(request));
        const updated = await store.updateLink(id, input);
        if (!updated) throw new ApiHttpError(404, "link not found");
        return json(200, updated, true);
      }
      if (method === "DELETE") {
        if (!(await store.deleteLink(id))) {
          throw new ApiHttpError(404, "link not found");
        }
        return json(200, { ok: true }, true);
      }
    }

    throw new ApiHttpError(404, "Not found");
  }

  async function handle(
    request: Request,
    meta: { clientIp?: string } = {},
  ): Promise<Response> {
    const url = new URL(request.url, "http://localhost");
    const rawPath = url.pathname;
    const method = request.method.toUpperCase();

    if (rawPath.startsWith("/uploads/")) {
      return handleUploads(method, rawPath.slice("/uploads/".length));
    }

    const pathname = rawPath.replace(/\/+$/, "") || "/";
    const isAdminRoute =
      pathname === "/api/admin" || pathname.startsWith("/api/admin/");
    const clientIp = extractClientIp(request, meta.clientIp);

    try {
      if (pathname === "/api/admin/login" && method === "POST") {
        if (
          !(await hitRate(
            `login:${clientIp}`,
            15 * 60_000,
            10,
            memLoginLimiter,
            clientIp,
          ))
        ) {
          throw new ApiHttpError(429, "Too many attempts");
        }
        const body = await readOptionalJsonBody(request);
        const username =
          typeof body.username === "string" ? body.username.trim() : "";
        const password = typeof body.password === "string" ? body.password : "";
        if (
          !(await verifyAdminCredentials(options.auth, username, password))
        ) {
          throw new ApiHttpError(401, "Invalid credentials");
        }
        await clearRate(`login:${clientIp}`, memLoginLimiter, clientIp);
        const secret = await getSessionSecret();
        const token = createSessionToken(username, secret);
        return json(200, { ok: true }, true, {
          "set-cookie": buildSessionCookieHeader(
            token,
            SESSION_MAX_AGE_SECONDS,
            isSecureRequest(request),
          ),
        });
      }

      if (pathname === "/api/admin/logout" && method === "POST") {
        return json(200, { ok: true }, true, {
          "set-cookie": buildSessionCookieHeader(
            "",
            0,
            isSecureRequest(request),
          ),
        });
      }

      const secret = await getSessionSecret();
      const adminAuth = authenticateAdminRequest(request, options.auth, secret);

      if (isAdminRoute) {
        if (!adminAuth) {
          return errorJson(401, "Unauthorized", true);
        }
        return await handleAdminRoute(
          request,
          method,
          pathname,
          url,
          adminAuth.username,
        );
      }

      // Public endpoints
      if (pathname === "/api/comments/challenge" && method === "GET") {
        requireFeature("comments");
        if (
          !(await hitRate(
            `pow_challenge:${clientIp}`,
            60_000,
            20,
            memChallengeLimiter,
            clientIp,
          ))
        ) {
          return errorJson(429, "Too many verification requests", false, undefined, {
            "cache-control": "no-store",
          });
        }
        const slug = (url.searchParams.get("slug") ?? "").trim();
        if (!slug || slug.length > 200) {
          return errorJson(400, "slug is required", false, undefined, {
            "cache-control": "no-store",
          });
        }
        const challenge = createPowChallenge({
          secret,
          slug,
          maxNumber: normalizePowMaxNumber(options.pow?.maxNumber),
          ttlMs: normalizePowTtlMs(options.pow?.ttlMs),
        });
        return json(200, challenge, false, { "cache-control": "no-store" });
      }

      if (pathname === "/api/posts" && method === "GET") {
        requireFeature("posts");
        const rawPage = Number(url.searchParams.get("page") ?? 1);
        const page = Number.isFinite(rawPage) ? Math.trunc(rawPage) : 1;
        const locale = url.searchParams.get("locale")?.trim() || undefined;
        const posts = await store.listPublishedPosts({ locale });
        const paged = paginateBlogPosts(posts, page, 10);
        return json(
          200,
          {
            ...paged,
            items: paged.items.map(toPublicPost),
          },
          false,
        );
      }

      if (pathname === "/api/links" && method === "GET") {
        requireFeature("links");
        return json(200, await store.listPublicLinks(), false);
      }

      const publicCommentsMatch = /^\/api\/posts\/([^/]+)\/comments$/.exec(
        pathname,
      );
      if (publicCommentsMatch) {
        requireFeature("posts");
        requireFeature("comments");
        const slug = decodeURIComponent(publicCommentsMatch[1]!).trim();
        const post = await store.findPublicPost(slug, {
          includeScheduled: Boolean(adminAuth),
        });
        if (!post) throw new ApiHttpError(404, "Post not found");

        if (method === "GET") {
          return json(200, await store.listPublicComments(post.id), false);
        }
        if (method === "POST") {
          if (
            !(await hitRate(
              `comment_burst:${clientIp}`,
              60_000,
              10,
              memBurstLimiter,
              clientIp,
            ))
          ) {
            throw new ApiHttpError(429, "Please wait before commenting again");
          }
          const body = await readJsonBody(request);
          if (isHoneypotTriggered(body.subject)) {
            return json(200, { ok: true, status: "pending" }, false);
          }

          const author = cleanString(body.author, 80);
          const email = cleanString(body.email, 160);
          const linkUrl = cleanString(body.url, 300);
          const text = cleanString(body.body, 5000);
          if (!author || !text) {
            throw new ApiHttpError(400, "author and body are required");
          }
          if (email && !/^\S+@\S+\.\S+$/.test(email)) {
            throw new ApiHttpError(400, "invalid email");
          }
          if (linkUrl && !/^https?:\/\//i.test(linkUrl)) {
            throw new ApiHttpError(400, "invalid url");
          }

          const powCheck = await verifyPowSolution(body.pow, {
            secret,
            slug,
            store: powReplayStore,
            consume: false,
          });
          if (!powCheck.ok) {
            throw new ApiHttpError(400, powCheck.reason, {
              code: "POW_INVALID",
            });
          }

          if (
            !(await hitRate(
              `comment_submit:${clientIp}`,
              30_000,
              1,
              memSubmitLimiter,
              clientIp,
            ))
          ) {
            throw new ApiHttpError(429, "Please wait before commenting again");
          }

          if (
            !(await powReplayStore.consume(
              powCheck.signature,
              powCheck.expiresAt,
            ))
          ) {
            throw new ApiHttpError(400, "Verification challenge already used", {
              code: "POW_INVALID",
            });
          }

          const spamRules = await store.listSpamRules();
          const autoSpam = matchesSpamRules(
            {
              email: email || null,
              url: linkUrl || null,
              body: text,
            },
            spamRules,
          );
          await store.createComment({
            postId: post.id,
            author,
            email: email || null,
            url: linkUrl || null,
            body: text,
            status: autoSpam ? "spam" : "pending",
          });
          return json(200, { ok: true, status: "pending" }, false);
        }
      }

      const publicPostMatch = /^\/api\/posts\/([^/]+)$/.exec(pathname);
      if (publicPostMatch && method === "GET") {
        requireFeature("posts");
        const slug = decodeURIComponent(publicPostMatch[1]!).trim();
        const post = await store.findPublicPost(slug, {
          includeScheduled: Boolean(adminAuth),
        });
        if (!post) throw new ApiHttpError(404, "Post not found");
        const rawLocale = url.searchParams.get("locale")?.trim() || undefined;
        const localized = localizePost(post, rawLocale);
        const renderLocale =
          rawLocale === "zh" || rawLocale === "en"
            ? rawLocale
            : localized.sourceLocale === "zh"
              ? "zh"
              : "en";
        return json(
          200,
          {
            ...toPublicPost(localized),
            body: renderMarkdownWithCitations(localized.body, {
              bibliography: localized.bibliography,
              citationStyle: localized.citationStyle,
              locale: renderLocale,
            }),
          },
          false,
        );
      }

      return errorJson(404, "Not found", false);
    } catch (error) {
      if (error instanceof ApiHttpError) {
        return errorJson(
          error.statusCode,
          error.statusMessage,
          isAdminRoute,
          error.data,
        );
      }
      return errorJson(500, "Internal Server Error", isAdminRoute);
    }
  }

  return {
    isHandledPath(pathname: string): boolean {
      return (
        pathname === "/api/posts" ||
        pathname.startsWith("/api/posts/") ||
        pathname === "/api/comments/challenge" ||
        pathname === "/api/links" ||
        pathname === "/api/admin" ||
        pathname.startsWith("/api/admin/") ||
        pathname.startsWith("/uploads/")
      );
    },
    handle,
    toNodeHandler() {
      return async (req: IncomingMessage, res: ServerResponse) => {
        const host = req.headers.host || "127.0.0.1";
        const fullUrl = `http://${host}${req.url || "/"}`;
        const method = (req.method || "GET").toUpperCase();
        const headers = new Headers();
        for (const [key, val] of Object.entries(req.headers)) {
          if (Array.isArray(val)) {
            for (const item of val) headers.append(key, item);
          } else if (typeof val === "string") {
            headers.set(key, val);
          }
        }

        let body: Uint8Array | undefined;
        if (method !== "GET" && method !== "HEAD") {
          const chunks: Buffer[] = [];
          for await (const chunk of req) {
            chunks.push(
              Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk),
            );
          }
          body = new Uint8Array(Buffer.concat(chunks));
        }

        const webReq = new Request(fullUrl, {
          method,
          headers,
          body: body ? (body as unknown as RequestInit["body"]) : undefined,
        });
        const webRes = await handle(webReq, {
          clientIp: req.socket?.remoteAddress,
        });
        res.statusCode = webRes.status;
        const setCookies =
          typeof webRes.headers.getSetCookie === "function"
            ? webRes.headers.getSetCookie()
            : [];
        webRes.headers.forEach((value, key) => {
          if (key.toLowerCase() === "set-cookie") return;
          res.setHeader(key, value);
        });
        if (setCookies.length > 0) {
          res.setHeader("set-cookie", setCookies);
        }
        const outBuf = Buffer.from(await webRes.arrayBuffer());
        res.setHeader("content-length", String(outBuf.length));
        res.end(method === "HEAD" ? undefined : outBuf);
      };
    },
  };
}
