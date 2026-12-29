import { createHash, randomUUID } from "node:crypto";
import {
  CITATION_STYLES,
  draftMatchesPublished,
  embedCitationFrontmatter,
  extractCitationFrontmatter,
  normalizeBodyForCompare,
  parseDateTime,
  POST_STATUSES,
  publicPostSlug,
  resolvePostTitleSlug,
  stripCitationFrontmatter,
  type AdminPostSummary,
  type BlogPost,
  type CitationStyle,
  type Locale,
  type PostDraftRevision,
  type PostStatus,
  type PostTranslation,
  type PublicBlogPost,
  type SummarySource,
} from "../protocol/index.js";

export { draftMatchesPublished, normalizeBodyForCompare };

export class ApiHttpError extends Error {
  statusCode: number;
  statusMessage: string;
  data?: Record<string, unknown>;

  constructor(
    statusCode: number,
    statusMessage: string,
    data?: Record<string, unknown>,
  ) {
    super(statusMessage);
    this.name = "ApiHttpError";
    this.statusCode = statusCode;
    this.statusMessage = statusMessage;
    this.data = data;
  }
}

export function isLivePostStatus(status: PostStatus | string): boolean {
  return status === "published" || status === "hidden";
}

export function translationStatusOf(
  post: Pick<BlogPost, "sourceLocale" | "translations"> | null | undefined,
): string {
  const source: Locale = post?.sourceLocale === "zh" ? "zh" : "en";
  const target: Locale = source === "zh" ? "en" : "zh";
  const storedHash = post?.translations?.[source]?.contentHash;
  const translated = post?.translations?.[target];
  const status = translated?.status ?? "missing";
  if (
    storedHash &&
    translated &&
    status === "ready" &&
    translated.contentHash !== storedHash
  ) {
    return "ready (out of date)";
  }
  return status;
}

export function toAdminPostSummary(post: BlogPost): AdminPostSummary {
  const live = isLivePostStatus(post.status);
  const slugPath = live ? publicPostSlug(post) : "";
  const hasDraft = Boolean(live && post.draft);
  return {
    id: post.id,
    ...(post.sourceId !== undefined ? { sourceId: post.sourceId } : {}),
    slug: post.slug,
    title: post.title,
    summary: post.summary ?? "",
    status: post.status,
    excludeFromRss: Boolean(post.excludeFromRss),
    tags: Array.isArray(post.tags) ? post.tags : [],
    publishedAt: post.publishedAt ?? null,
    ...(post.createdAt !== undefined ? { createdAt: post.createdAt } : {}),
    updatedAt: post.updatedAt,
    ...(post.contentUpdatedAt !== undefined
      ? { contentUpdatedAt: post.contentUpdatedAt }
      : {}),
    ...(post.sourceLocale !== undefined
      ? { sourceLocale: post.sourceLocale }
      : {}),
    publicPath: slugPath ? `/blog/${slugPath}` : "",
    translationStatus: translationStatusOf(post),
    hasDraft,
    draftUpdatedAt: hasDraft ? (post.draft?.updatedAt ?? null) : null,
    metadataOnly: true,
  };
}

export function computeJsonEtag(payloadJson: string): string {
  const digest = createHash("sha256")
    .update(payloadJson, "utf8")
    .digest("hex")
    .slice(0, 24);
  return `W/"${digest}"`;
}

export function etagMatchesIfNoneMatch(
  ifNoneMatchHeader: string | null | undefined,
  etag: string,
): boolean {
  if (!ifNoneMatchHeader || !etag) return false;
  const normalize = (value: string): string =>
    value.trim().replace(/^W\//i, "").trim();
  const target = normalize(etag);
  return ifNoneMatchHeader
    .split(",")
    .map((part) => part.trim())
    .some((part) => part === "*" || normalize(part) === target);
}

export function toPublicPost(post: BlogPost): PublicBlogPost {
  const publicSlug = publicPostSlug(post);
  const {
    translations: _t,
    draft: _d,
    termIds: _terms,
    sourceId: _sid,
    typechoType: _tt,
    ...rest
  } = post;
  return {
    ...rest,
    ...(publicSlug ? { publicSlug } : {}),
  };
}

export function localizePost(post: BlogPost, locale?: string): BlogPost {
  if (locale !== "zh" && locale !== "en") return post;
  const translation = post.translations?.[locale];
  if (!translation || translation.status !== "ready") return post;

  let localizedBody = translation.body;
  const sourceExt = extractCitationFrontmatter(post.body);
  if (
    sourceExt.frontmatter &&
    !extractCitationFrontmatter(localizedBody).frontmatter
  ) {
    const trimmed = localizedBody.replace(/^\n+/, "");
    localizedBody = trimmed
      ? `${sourceExt.frontmatter}\n\n${trimmed}`
      : `${sourceExt.frontmatter}\n`;
  }

  return {
    ...post,
    title: translation.title,
    summary: translation.summary,
    body: localizedBody,
  };
}

export function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const tag = item.trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

function proseOnly(value: string): string {
  return value
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[`*_>#(){}|~!-]/g, " ");
}

export function detectLocale(
  title: string,
  summary: string,
  body: string,
): Locale {
  const cleanBody = stripCitationFrontmatter(body);
  const value = proseOnly(`${title}\n${summary}\n${cleanBody}`);
  const chinese = (value.match(/[\u3400-\u9fff]/g) ?? []).length;
  const latinWords = (value.match(/[A-Za-z]+/g) ?? []).length;
  return chinese > latinWords ? "zh" : "en";
}

export function contentHash(
  title: string,
  summary: string,
  body: string,
): string {
  return createHash("sha256")
    .update(JSON.stringify([title.trim(), summary.trim(), body]))
    .digest("hex");
}

export function targetLocale(locale: Locale): Locale {
  return locale === "zh" ? "en" : "zh";
}

export type TranslationMap = Partial<Record<Locale, PostTranslation>>;

function cloneTranslations(existing: unknown): TranslationMap {
  if (!existing || typeof existing !== "object" || Array.isArray(existing)) {
    return {};
  }
  const source = existing as Record<string, unknown>;
  const out: TranslationMap = {};
  for (const locale of ["zh", "en"] as const) {
    const entry = source[locale];
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      out[locale] = { ...(entry as PostTranslation) };
    }
  }
  return out;
}

function normalizeSummarySource(value: unknown): SummarySource | undefined {
  return value === "author" || value === "ai" ? value : undefined;
}

export function resolveSummarySource(input: {
  existing?: unknown;
  sourceLocale?: Locale | string | null;
  currentSummary?: string;
}): SummarySource | undefined {
  const hasCurrent = typeof input.currentSummary === "string";
  const currentTrimmed = hasCurrent
    ? (input.currentSummary as string).trim()
    : "";
  if (hasCurrent && !currentTrimmed) {
    return undefined;
  }
  const map = cloneTranslations(input.existing);
  const locales: Locale[] =
    input.sourceLocale === "zh" || input.sourceLocale === "en"
      ? [input.sourceLocale, targetLocale(input.sourceLocale)]
      : ["zh", "en"];
  for (const locale of locales) {
    const entry = map[locale];
    if (!entry) continue;
    const src = normalizeSummarySource(entry.summarySource);
    if (!src) continue;
    if (!hasCurrent || String(entry.summary ?? "").trim() === currentTrimmed) {
      return src;
    }
  }
  return undefined;
}

function isStaleOrEmptyTarget(entry: PostTranslation | undefined): boolean {
  if (!entry) return true;
  if (entry.source === "author") return true;
  return (
    entry.status === "ready" && (!entry.title.trim() || !entry.body.trim())
  );
}

export function normalizeSourceLocaleInput(raw: unknown): Locale | undefined {
  if (raw === undefined || raw === null || raw === "") {
    return undefined;
  }
  if (raw === "zh" || raw === "en") {
    return raw;
  }
  throw new ApiHttpError(400, "invalid source locale");
}

export function prepareAuthorTranslations(input: {
  existing?: unknown;
  title: string;
  summary: string;
  body: string;
  now: string;
  summarySource?: SummarySource | null;
  sourceLocale?: Locale;
}): {
  sourceLocale: Locale;
  target: Locale;
  sourceHash: string;
  translations: TranslationMap;
} {
  const sourceLocale =
    input.sourceLocale ?? detectLocale(input.title, input.summary, input.body);
  const target = targetLocale(sourceLocale);
  const sourceHash = contentHash(input.title, input.summary, input.body);
  const existingMap = cloneTranslations(input.existing);
  const trimmedSummary = input.summary.trim();
  let resolvedSummarySource: SummarySource | undefined;
  if (!trimmedSummary) {
    resolvedSummarySource = undefined;
  } else if ("summarySource" in input) {
    resolvedSummarySource = normalizeSummarySource(input.summarySource);
  } else {
    const existingSource = resolveSummarySource({
      existing: existingMap,
      sourceLocale,
      currentSummary: trimmedSummary,
    });
    if (existingSource) {
      resolvedSummarySource = existingSource;
    } else if (
      String(existingMap[sourceLocale]?.summary ?? "").trim() ===
        trimmedSummary ||
      String(existingMap[target]?.summary ?? "").trim() === trimmedSummary
    ) {
      resolvedSummarySource = undefined;
    } else {
      resolvedSummarySource = "author";
    }
  }
  const sourceEntry: PostTranslation = {
    title: input.title,
    summary: input.summary,
    ...(resolvedSummarySource ? { summarySource: resolvedSummarySource } : {}),
    body: input.body,
    source: "author",
    status: "ready",
    contentHash: sourceHash,
    updatedAt: input.now,
  };
  const opposite = existingMap[target];
  const translations: TranslationMap = {
    [sourceLocale]: sourceEntry,
    ...(opposite && !isStaleOrEmptyTarget(opposite)
      ? { [target]: opposite }
      : {}),
  };

  return { sourceLocale, target, sourceHash, translations };
}

export interface ClientTranslationEntryInput {
  title: string;
  summary: string;
  summarySource?: SummarySource;
  body: string;
  source: "author" | "ai";
  status: "ready";
}

export type NormalizedClientTranslations = Partial<
  Record<Locale, ClientTranslationEntryInput | null>
>;

export function normalizeClientTranslations(
  raw: unknown,
): NormalizedClientTranslations | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ApiHttpError(400, "invalid translations");
  }
  const source = raw as Record<string, unknown>;
  const out: NormalizedClientTranslations = {};
  for (const locale of ["zh", "en"] as const) {
    if (!Object.prototype.hasOwnProperty.call(source, locale)) continue;
    const entry = source[locale];
    if (entry === null) {
      out[locale] = null;
      continue;
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new ApiHttpError(400, "invalid translations");
    }
    const rec = entry as Record<string, unknown>;
    const title = typeof rec.title === "string" ? rec.title.trim() : "";
    const body = typeof rec.body === "string" ? rec.body : "";
    if (!title || !stripCitationFrontmatter(body).trim()) {
      throw new ApiHttpError(400, "invalid translation content");
    }
    const summary = typeof rec.summary === "string" ? rec.summary.trim() : "";
    const summarySource = normalizeSummarySource(rec.summarySource);
    const entrySource = rec.source === "author" ? "author" : "ai";
    out[locale] = {
      title,
      summary,
      ...(summary && summarySource ? { summarySource } : {}),
      body,
      source: entrySource,
      status: "ready",
    };
  }
  return out;
}

function attachSourceCitationFrontmatter(
  translatedBody: string,
  sourceBody: string,
): string {
  const sourceExt = extractCitationFrontmatter(sourceBody);
  if (
    !sourceExt.frontmatter ||
    extractCitationFrontmatter(translatedBody).frontmatter !== null
  ) {
    return translatedBody;
  }
  const trimmed = translatedBody.replace(/^\n+/, "");
  return trimmed
    ? `${sourceExt.frontmatter}\n\n${trimmed}`
    : `${sourceExt.frontmatter}\n`;
}

export function mergeAuthorAndClientTranslations(input: {
  existing?: unknown;
  incoming?: unknown;
  sourceLocale?: unknown;
  title: string;
  summary: string;
  body: string;
  now: string;
  summarySource?: SummarySource | null;
  omitSummarySource?: boolean;
}): {
  sourceLocale: Locale;
  target: Locale;
  sourceHash: string;
  translations: TranslationMap;
} {
  const explicitLocale = normalizeSourceLocaleInput(input.sourceLocale);
  const incoming = normalizeClientTranslations(input.incoming);
  const authorParams: Parameters<typeof prepareAuthorTranslations>[0] = {
    existing: input.existing,
    title: input.title,
    summary: input.summary,
    body: input.body,
    now: input.now,
    ...(explicitLocale ? { sourceLocale: explicitLocale } : {}),
  };
  if (!input.omitSummarySource && "summarySource" in input) {
    authorParams.summarySource = input.summarySource;
  }
  const author = prepareAuthorTranslations(authorParams);
  const translations: TranslationMap = { ...author.translations };
  if (
    incoming &&
    Object.prototype.hasOwnProperty.call(incoming, author.target)
  ) {
    const incomingTarget = incoming[author.target];
    if (incomingTarget === null) {
      delete translations[author.target];
    } else if (incomingTarget) {
      const targetSummary = incomingTarget.summary;
      const resolvedTargetSummarySource = targetSummary.trim()
        ? (incomingTarget.summarySource ??
          (incomingTarget.source === "author" ? "author" : "ai"))
        : undefined;
      translations[author.target] = {
        title: incomingTarget.title,
        summary: targetSummary,
        ...(resolvedTargetSummarySource
          ? { summarySource: resolvedTargetSummarySource }
          : {}),
        body: attachSourceCitationFrontmatter(incomingTarget.body, input.body),
        source: "ai",
        status: "ready",
        contentHash: author.sourceHash,
        updatedAt: input.now,
      };
    }
  }
  return {
    sourceLocale: author.sourceLocale,
    target: author.target,
    sourceHash: author.sourceHash,
    translations,
  };
}

export function resolveUpdateSummary(input: {
  rawSummary: unknown;
  rawSummarySource?: unknown;
  currentSummary: string;
  contentChanged?: boolean;
  currentSummarySource?: SummarySource | null;
  existingTranslations?: unknown;
  sourceLocale?: Locale | string | null;
}): {
  effectiveSummary: string;
  summarySource: SummarySource | undefined;
  hasExplicitSummary: boolean;
} {
  const hasRawSummary = typeof input.rawSummary === "string";
  const trimmedRaw =
    typeof input.rawSummary === "string" ? input.rawSummary.trim() : "";
  const currentTrimmed = input.currentSummary.trim();
  const hasExplicitSummary =
    trimmedRaw.length > 0 && trimmedRaw !== currentTrimmed;
  const effectiveSummary = hasRawSummary ? trimmedRaw : currentTrimmed;
  const resolvedCurrentSource =
    normalizeSummarySource(input.currentSummarySource) ??
    resolveSummarySource({
      existing: input.existingTranslations,
      sourceLocale: input.sourceLocale,
      currentSummary: currentTrimmed,
    });
  const explicitSource = normalizeSummarySource(input.rawSummarySource);
  const summarySource: SummarySource | undefined = !effectiveSummary
    ? undefined
    : hasExplicitSummary
      ? (explicitSource ?? "author")
      : (explicitSource ?? resolvedCurrentSource);
  return {
    effectiveSummary,
    summarySource,
    hasExplicitSummary,
  };
}

export function applyPostTranslationsUpdate(input: {
  current: {
    title: string;
    summary: string;
    body: string;
    sourceLocale?: Locale | string | null;
    translations?: unknown;
  };
  rawBody: Record<string, unknown>;
  now: string;
}): {
  sourceLocale: Locale;
  summary: string;
  summarySource: SummarySource | undefined;
  sourceHash: string;
  translations: TranslationMap;
} {
  const incoming = normalizeClientTranslations(input.rawBody.translations);
  if (!incoming) {
    throw new ApiHttpError(400, "invalid translations");
  }
  const currentTrimmedSummary = input.current.summary.trim();
  const currentSource = resolveSummarySource({
    existing: input.current.translations,
    sourceLocale: input.current.sourceLocale,
    currentSummary: currentTrimmedSummary,
  });
  const currentHash = contentHash(
    input.current.title,
    input.current.summary,
    input.current.body,
  );
  const hasSummaryInput = typeof input.rawBody.summary === "string";
  let nextSummary = currentTrimmedSummary;
  let nextSummarySource = currentSource;
  if (hasSummaryInput) {
    const rawTrimmed = (input.rawBody.summary as string).trim();
    const incomingSource =
      normalizeSummarySource(input.rawBody.summarySource) ?? "ai";
    if (
      currentTrimmedSummary.length > 0 &&
      currentSource === "author" &&
      incomingSource === "ai"
    ) {
      nextSummary = currentTrimmedSummary;
      nextSummarySource = "author";
    } else {
      nextSummary = rawTrimmed;
      nextSummarySource = nextSummary ? incomingSource : undefined;
    }
  }
  const finalHash = contentHash(
    input.current.title,
    nextSummary,
    input.current.body,
  );
  const expected =
    typeof input.rawBody.expectedContentHash === "string"
      ? input.rawBody.expectedContentHash.trim()
      : "";
  if (expected) {
    const blankSummaryHash = contentHash(
      input.current.title,
      "",
      input.current.body,
    );
    const matchesBlankAiRetry =
      hasSummaryInput &&
      currentSource === "ai" &&
      currentTrimmedSummary === nextSummary &&
      expected === blankSummaryHash;
    if (
      expected !== currentHash &&
      expected !== finalHash &&
      !matchesBlankAiRetry
    ) {
      throw new ApiHttpError(409, "post content changed");
    }
  }
  const requestedLocale = normalizeSourceLocaleInput(input.rawBody.sourceLocale);
  const existingLocale = normalizeSourceLocaleInput(input.current.sourceLocale);
  const merged = mergeAuthorAndClientTranslations({
    existing: input.current.translations,
    incoming,
    sourceLocale: requestedLocale ?? existingLocale,
    title: input.current.title,
    summary: nextSummary,
    body: input.current.body,
    now: input.now,
    summarySource: nextSummarySource ?? null,
  });
  return {
    sourceLocale: merged.sourceLocale,
    summary: nextSummary,
    summarySource: nextSummarySource,
    sourceHash: merged.sourceHash,
    translations: merged.translations,
  };
}

const DRAFT_SLUG_PATTERN =
  /^draft-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POST_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,127}$/i;

export function normalizePostSlugInput(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === "") {
    return undefined;
  }
  if (typeof raw !== "string") {
    throw new ApiHttpError(400, "invalid post slug");
  }
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return undefined;
  if (!POST_SLUG_PATTERN.test(trimmed)) {
    throw new ApiHttpError(400, "invalid post slug");
  }
  return trimmed;
}

export function isDraftSlug(slug: string | null | undefined): boolean {
  return typeof slug === "string" && DRAFT_SLUG_PATTERN.test(slug.trim());
}

export function createDraftSlug(uuid: string = randomUUID()): string {
  return `draft-${uuid}`;
}

export function createPublishedSlug(
  title: string,
  uuid: string = randomUUID(),
  translations?: TranslationMap | null,
): string {
  return `${resolvePostTitleSlug({ title, translations })}-${uuid.slice(0, 8)}`;
}

export function resolvePostSlug(input: {
  currentSlug?: string | null;
  requestedSlug?: string | null;
  status: PostStatus | string;
  title: string;
  uuid?: string;
  translations?: TranslationMap | null;
}): string {
  const current = input.currentSlug?.trim() || "";
  const requested = input.requestedSlug?.trim().toLowerCase() || "";
  const live = isLivePostStatus(input.status);
  if (requested) {
    if (live && isDraftSlug(requested)) {
      return createPublishedSlug(input.title, input.uuid, input.translations);
    }
    return requested;
  }
  if (!current) {
    return live
      ? createPublishedSlug(input.title, input.uuid, input.translations)
      : createDraftSlug(input.uuid);
  }
  if (live && isDraftSlug(current)) {
    return createPublishedSlug(input.title, input.uuid, input.translations);
  }
  return current;
}

export function resolvePublishedAt(input: {
  status: PostStatus;
  publishedAt?: Date | null;
  now: Date;
}): Date | null {
  if (!isLivePostStatus(input.status)) return null;
  return input.publishedAt ?? input.now;
}

export function requestedPublishedAt(
  rawBody: Record<string, unknown>,
  parsed: Date | null,
  current: Date | null,
): Date | null {
  return rawBody.publishedAt === undefined ? current : parsed;
}

export function publicContentChanged(
  current: {
    title: string;
    body: string;
    summary: string;
    status: string;
    tags: string[];
    publishedAt: Date | string | null;
  },
  next: {
    title: string;
    body: string;
    summary: string;
    status: string;
    tags: string[];
    publishedAt: Date | null;
  },
): boolean {
  const curPubMs = current.publishedAt
    ? new Date(current.publishedAt).getTime()
    : null;
  const nextPubMs = next.publishedAt ? next.publishedAt.getTime() : null;
  return (
    current.title !== next.title ||
    normalizeBodyForCompare(current.body) !==
      normalizeBodyForCompare(next.body) ||
    current.summary !== next.summary ||
    current.status !== next.status ||
    current.tags.join("\u0000") !== next.tags.join("\u0000") ||
    curPubMs !== nextPubMs
  );
}

export function contentModifiedAt(post: {
  contentUpdatedAt?: string | null;
  updatedAt: string;
}): string {
  return post.contentUpdatedAt ?? post.updatedAt;
}

function isCitationStyle(value: string): value is CitationStyle {
  return (CITATION_STYLES as readonly string[]).includes(value);
}

function normalizeIsoTimestamp(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = parseDateTime(trimmed);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  return null;
}

export function normalizePostDraft(raw: unknown): PostDraftRevision | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const title = typeof record.title === "string" ? record.title.trim() : "";
  const summary =
    typeof record.summary === "string" ? record.summary.trim() : undefined;
  const body = typeof record.body === "string" ? record.body : "";
  const tags = normalizeTags(record.tags);
  const publishedAt = normalizeIsoTimestamp(record.publishedAt);
  const updatedAt =
    normalizeIsoTimestamp(record.updatedAt) ?? new Date(0).toISOString();
  return {
    title,
    ...(summary !== undefined ? { summary } : {}),
    body,
    tags,
    publishedAt,
    updatedAt,
  };
}

function foldLegacyCitationFields(
  rawBody: Record<string, unknown>,
  content: string,
): string {
  const hasBib = "bibliography" in rawBody && rawBody.bibliography !== undefined;
  const hasStyle =
    "citationStyle" in rawBody && rawBody.citationStyle !== undefined;

  if (!hasBib && !hasStyle) {
    return content;
  }

  let legacyBib: string | null | undefined;
  if (hasBib) {
    if (rawBody.bibliography === null) {
      legacyBib = null;
    } else if (typeof rawBody.bibliography === "string") {
      if (rawBody.bibliography.length > 2_000_000) {
        throw new ApiHttpError(400, "bibliography too large");
      }
      const normalized = rawBody.bibliography.replace(/\r\n?/g, "\n");
      legacyBib = normalized.trim() ? normalized : null;
    } else {
      throw new ApiHttpError(400, "invalid bibliography");
    }
  }

  let legacyStyle: CitationStyle | null | undefined;
  if (hasStyle) {
    if (rawBody.citationStyle === null || rawBody.citationStyle === "") {
      legacyStyle = null;
    } else if (typeof rawBody.citationStyle === "string") {
      const normalized = rawBody.citationStyle.trim().toLowerCase();
      if (!normalized) {
        legacyStyle = null;
      } else if (isCitationStyle(normalized)) {
        legacyStyle = normalized;
      } else {
        throw new ApiHttpError(400, "invalid citation style");
      }
    } else {
      throw new ApiHttpError(400, "invalid citation style");
    }
  }

  const ext = extractCitationFrontmatter(content);
  if (ext.frontmatter !== null) {
    return content;
  }

  return embedCitationFrontmatter(ext.body, {
    bibliography: legacyBib ?? null,
    citationStyle: legacyStyle ?? null,
  });
}

export function normalizeExcludeFromRssInput(
  raw: unknown,
): boolean | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return false;
  if (typeof raw === "boolean") return raw;
  throw new ApiHttpError(400, "invalid excludeFromRss");
}

export function validatePostInput(body: Record<string, unknown>): {
  title: string;
  body: string;
  summary: string;
  status: PostStatus;
  excludeFromRss?: boolean;
  tags: string[];
  publishedAt: Date | null;
  slug?: string;
} {
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const rawContent = typeof body.body === "string" ? body.body : "";
  const status = body.status as PostStatus;
  if (!(POST_STATUSES as readonly string[]).includes(status)) {
    throw new ApiHttpError(400, "invalid post status");
  }
  const excludeFromRss = normalizeExcludeFromRssInput(body.excludeFromRss);
  const slug = normalizePostSlugInput(body.slug);
  const content = foldLegacyCitationFields(body, rawContent);
  if (
    isLivePostStatus(status) &&
    (!title || !stripCitationFrontmatter(content).trim())
  ) {
    throw new ApiHttpError(400, "title and body are required");
  }
  const tags = normalizeTags(body.tags);

  let publishedAt: Date | null = null;
  if (typeof body.publishedAt === "string" && body.publishedAt.trim()) {
    const parsed = parseDateTime(body.publishedAt);
    if (Number.isNaN(parsed.getTime())) {
      throw new ApiHttpError(400, "invalid published date");
    }
    publishedAt = parsed;
  } else if (
    "publishedAt" in body &&
    body.publishedAt !== null &&
    body.publishedAt !== "" &&
    body.publishedAt !== undefined
  ) {
    throw new ApiHttpError(400, "invalid published date");
  }

  return {
    title,
    body: content,
    summary: typeof body.summary === "string" ? body.summary.trim() : "",
    status,
    ...(excludeFromRss !== undefined ? { excludeFromRss } : {}),
    tags,
    publishedAt,
    ...(slug ? { slug } : {}),
  };
}

export function parsePostDraftInput(
  body: Record<string, unknown>,
  fallbackPublishedAt?: Date | string | null,
): {
  title: string;
  summary?: string;
  body: string;
  tags: string[];
  publishedAt: Date | null;
} {
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const summary =
    "summary" in body && body.summary !== undefined
      ? typeof body.summary === "string"
        ? body.summary.trim()
        : ""
      : undefined;
  const rawContent = typeof body.body === "string" ? body.body : "";
  const content = foldLegacyCitationFields(body, rawContent);
  const tags = normalizeTags(body.tags);

  let publishedAt: Date | null;
  if (body.publishedAt === undefined) {
    if (fallbackPublishedAt) {
      const d =
        fallbackPublishedAt instanceof Date
          ? fallbackPublishedAt
          : parseDateTime(fallbackPublishedAt);
      publishedAt = Number.isNaN(d.getTime()) ? null : d;
    } else {
      publishedAt = null;
    }
  } else if (body.publishedAt === null || body.publishedAt === "") {
    publishedAt = null;
  } else if (typeof body.publishedAt === "string") {
    const parsed = parseDateTime(body.publishedAt);
    if (Number.isNaN(parsed.getTime())) {
      throw new ApiHttpError(400, "invalid published date");
    }
    publishedAt = parsed;
  } else {
    throw new ApiHttpError(400, "invalid published date");
  }

  return {
    title,
    ...(summary !== undefined ? { summary } : {}),
    body: content,
    tags,
    publishedAt,
  };
}
