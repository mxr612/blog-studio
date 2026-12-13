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

export function prepareAuthorTranslations(input: {
  existing?: unknown;
  title: string;
  summary: string;
  body: string;
  now: string;
  summarySource?: SummarySource | null;
}): {
  sourceLocale: Locale;
  target: Locale;
  sourceHash: string;
  translations: TranslationMap;
} {
  const sourceLocale = detectLocale(input.title, input.summary, input.body);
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

export function needsAutoTranslation(input: {
  status: PostStatus | string;
  title: string;
  body: string;
  sourceLocale: Locale;
  sourceHash: string;
  translations?: unknown;
}): boolean {
  if (!isLivePostStatus(input.status)) return false;
  if (!input.title.trim() || !input.body.trim()) return false;

  const target = targetLocale(input.sourceLocale);
  const map = cloneTranslations(input.translations);
  const entry = map[target];
  if (!entry) return true;
  if (entry.status !== "ready" || entry.source !== "ai") return true;
  if (entry.contentHash !== input.sourceHash) return true;
  if (!entry.title.trim() || !entry.body.trim()) return true;
  return false;
}

export function applyBilingualSummaries(input: {
  existing?: unknown;
  title: string;
  prevSummary: string;
  body: string;
  summaries: Record<Locale, string>;
  now: string;
}): {
  sourceLocale: Locale;
  sourceSummary: string;
  sourceHash: string;
  translations: TranslationMap;
} {
  const sourceLocale = detectLocale(input.title, input.prevSummary, input.body);
  const target = targetLocale(sourceLocale);
  const sourceSummary = input.summaries[sourceLocale];
  const prevHash = contentHash(input.title, input.prevSummary, input.body);
  const nextHash = contentHash(input.title, sourceSummary, input.body);
  const existingMap = cloneTranslations(input.existing);

  const sourceEntry: PostTranslation = {
    title: input.title,
    summary: sourceSummary,
    ...(sourceSummary.trim() ? { summarySource: "ai" as const } : {}),
    body: input.body,
    source: "author",
    status: "ready",
    contentHash: nextHash,
    updatedAt: input.now,
  };

  const opposite = existingMap[target];
  let nextTarget: PostTranslation | undefined;
  if (opposite && !isStaleOrEmptyTarget(opposite)) {
    const targetSummary = input.summaries[target];
    nextTarget =
      opposite.status === "ready" && opposite.source === "ai"
        ? {
            ...opposite,
            summary: targetSummary,
            ...(targetSummary.trim() ? { summarySource: "ai" as const } : {}),
            contentHash:
              opposite.contentHash === prevHash
                ? nextHash
                : opposite.contentHash,
            updatedAt: input.now,
          }
        : {
            ...opposite,
            summary: targetSummary,
            ...(targetSummary.trim() ? { summarySource: "ai" as const } : {}),
            updatedAt: input.now,
          };
  }

  const translations: TranslationMap = {
    [sourceLocale]: sourceEntry,
    ...(nextTarget ? { [target]: nextTarget } : {}),
  };

  return {
    sourceLocale,
    sourceSummary,
    sourceHash: nextHash,
    translations,
  };
}

export function resolveUpdateSummary(input: {
  rawSummary: unknown;
  currentSummary: string;
  contentChanged: boolean;
  currentSummarySource?: SummarySource | null;
  existingTranslations?: unknown;
  sourceLocale?: Locale | string | null;
}): {
  effectiveSummary: string;
  summarySource: SummarySource | undefined;
  hasExplicitSummary: boolean;
  regenerateSummary: boolean;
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
  const summarySource: SummarySource | undefined = !effectiveSummary
    ? undefined
    : hasExplicitSummary
      ? "author"
      : resolvedCurrentSource;
  const preserveAuthorSummary =
    effectiveSummary.length > 0 && summarySource === "author";
  const regenerateSummary =
    !preserveAuthorSummary && (!effectiveSummary || input.contentChanged);
  return {
    effectiveSummary,
    summarySource,
    hasExplicitSummary,
    regenerateSummary,
  };
}

export function needsAutoEnrichment(input: {
  status: PostStatus | string;
  title: string;
  body: string;
  summary: string;
  sourceLocale: Locale;
  sourceHash: string;
  translations?: unknown;
  regenerateSummary?: boolean;
}): {
  needsSummary: boolean;
  needsTranslation: boolean;
} {
  if (
    !isLivePostStatus(input.status) ||
    !input.title.trim() ||
    !input.body.trim()
  ) {
    return { needsSummary: false, needsTranslation: false };
  }
  const needsSummary =
    Boolean(input.regenerateSummary) || !input.summary.trim();
  const needsTranslation = needsAutoTranslation(input);
  return { needsSummary, needsTranslation };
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

export function validatePostInput(body: Record<string, unknown>): {
  title: string;
  body: string;
  summary: string;
  status: PostStatus;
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
