<?php

declare(strict_types=1);

namespace BlogStudio\Blog;

use DateTimeImmutable;
use DateTimeZone;

/**
 * Shared normalization, date, translation, pagination, media, and header helpers for Protocol v3.
 */
final class BlogHelper
{
    public const CLI_VERSION = '3.5.1';
    public const MIN_CLI_VERSION = '3.0.0';
    public const PROTOCOL_VERSION = 3;

    /** @var list<string> */
    public const POST_STATUSES = ['draft', 'published', 'hidden', 'archived'];

    /** @var list<string> */
    public const CITATION_STYLES = ['apa', 'ieee', 'gb-t-7714', 'chicago'];

    /** @var list<string> */
    public const DEFAULT_CAPABILITIES = [
        'posts.stagedDraft',
        'posts.deferredSlug',
        'posts.scheduledPublish',
        'posts.clientTranslations',
        'posts.hidden',
        'posts.excludeFromRss',
        'comments.multiStatus',
        'comments.spamRules',
        'links.crud',
        'cli.manifest',
        'cli.multiSite',
        'cli.siteFeatures',
    ];

    public const MAX_BIBLIOGRAPHY_BYTES = 2_000_000;
    public const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

    private const NAIVE_DATETIME_PATTERN = '/\A\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?\z/';

    public static function isLivePostStatus(string $status): bool
    {
        return $status === 'published' || $status === 'hidden';
    }

    public static function toApiLocale(?string $locale): string
    {
        $raw = strtolower(trim((string) $locale));
        if ($raw === 'zh' || str_starts_with($raw, 'zh-') || str_starts_with($raw, 'zh_')) {
            return 'zh';
        }
        if ($raw === 'en' || str_starts_with($raw, 'en-') || str_starts_with($raw, 'en_')) {
            return 'en';
        }

        return 'zh';
    }

    public static function nowIso(): string
    {
        $dt = new DateTimeImmutable('now', new DateTimeZone('UTC'));

        return $dt->format('Y-m-d\TH:i:s.v\Z');
    }

    public static function formatIso(?DateTimeImmutable $dt): ?string
    {
        if ($dt === null) {
            return null;
        }

        return $dt->setTimezone(new DateTimeZone('UTC'))->format('Y-m-d\TH:i:s.v\Z');
    }

    public static function parseDateTime(string $raw): ?DateTimeImmutable
    {
        $text = trim($raw);
        if ($text === '') {
            return null;
        }
        $utc = new DateTimeZone('UTC');
        if (preg_match(self::NAIVE_DATETIME_PATTERN, $text) === 1) {
            if (strlen($text) === 10) {
                $text .= 'T00:00:00';
            } else {
                $text = str_replace(' ', 'T', $text);
            }
            $text .= 'Z';
        }
        try {
            $parsed = new DateTimeImmutable($text, $utc);

            return $parsed->setTimezone($utc);
        } catch (\Throwable) {
            return null;
        }
    }

    public static function detectLocale(string $title, string $summary, string $body): string
    {
        $cleanBody = CitationFrontmatter::strip($body);
        $combined = $title . "\n" . $summary . "\n" . $cleanBody;
        $prose = preg_replace('/```[\s\S]*?```/u', ' ', $combined) ?? $combined;
        $prose = preg_replace('/`[^`]*`/u', ' ', $prose) ?? $prose;
        $prose = preg_replace('/https?:\/\/\S+/iu', ' ', $prose) ?? $prose;
        $prose = preg_replace('/[`*_>#(){}|~!-]/u', ' ', $prose) ?? $prose;

        $chinese = preg_match_all('/[\x{3400}-\x{9fff}]/u', $prose);
        $latinWords = preg_match_all('/[A-Za-z]+/', $prose);

        return ((int) $chinese) > ((int) $latinWords) ? 'zh' : 'en';
    }

    public static function targetLocale(string $locale): string
    {
        return $locale === 'zh' ? 'en' : 'zh';
    }

    public static function contentHash(string $title, string $summary, string $body): string
    {
        $encoded = json_encode(
            [trim($title), trim($summary), $body],
            JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES
        );

        return hash('sha256', $encoded !== false ? $encoded : '');
    }

    /**
     * @return list<string>
     */
    public static function normalizeTags(mixed $raw): array
    {
        if (!is_array($raw)) {
            return [];
        }
        $out = [];
        $seen = [];
        foreach ($raw as $item) {
            if (!is_string($item)) {
                continue;
            }
            $tag = trim($item);
            if ($tag === '' || isset($seen[$tag])) {
                continue;
            }
            $seen[$tag] = true;
            $out[] = $tag;
        }

        return $out;
    }

    public static function normalizeBodyForCompare(string $body): string
    {
        $lf = preg_replace('/\r\n?/u', "\n", $body) ?? $body;
        $trimmedLines = preg_replace('/[ \t]+$/mu', '', $lf) ?? $lf;

        return trim($trimmedLines);
    }

    public static function normalizeCitationStyle(mixed $raw): ?string
    {
        if ($raw === null || $raw === '' || !is_string($raw)) {
            return null;
        }
        $trimmed = strtolower(trim($raw));
        if ($trimmed === '') {
            return null;
        }

        return in_array($trimmed, self::CITATION_STYLES, true) ? $trimmed : null;
    }

    public static function effectiveCitationStyle(?string $style): string
    {
        return self::normalizeCitationStyle($style) ?? 'apa';
    }

    public static function resolvePublishedAt(string $status, ?DateTimeImmutable $requested, DateTimeImmutable $now): ?string
    {
        if (!self::isLivePostStatus($status)) {
            return null;
        }

        return self::formatIso($requested ?? $now);
    }

    /**
     * @param array<string,mixed> $current
     * @param array<string,mixed> $next
     */
    public static function publicContentChanged(array $current, array $next): bool
    {
        $curTags = self::normalizeTags($current['tags'] ?? []);
        $nextTags = self::normalizeTags($next['tags'] ?? []);
        $curPub = is_string($current['publishedAt'] ?? null) ? self::formatIso(self::parseDateTime($current['publishedAt'])) : null;
        $nextPub = is_string($next['publishedAt'] ?? null) ? self::formatIso(self::parseDateTime($next['publishedAt'])) : null;

        return (string) ($current['title'] ?? '') !== (string) ($next['title'] ?? '')
            || self::normalizeBodyForCompare((string) ($current['body'] ?? '')) !== self::normalizeBodyForCompare((string) ($next['body'] ?? ''))
            || (string) ($current['summary'] ?? '') !== (string) ($next['summary'] ?? '')
            || (string) ($current['status'] ?? '') !== (string) ($next['status'] ?? '')
            || implode("\0", $curTags) !== implode("\0", $nextTags)
            || $curPub !== $nextPub;
    }

    /**
     * @param array<string,mixed> $draft
     * @param array<string,mixed> $published
     */
    public static function draftMatchesPublished(array $draft, array $published): bool
    {
        if (trim((string) ($draft['title'] ?? '')) !== trim((string) ($published['title'] ?? ''))) {
            return false;
        }
        if (array_key_exists('summary', $draft)
            && trim((string) ($draft['summary'] ?? '')) !== trim((string) ($published['summary'] ?? ''))) {
            return false;
        }
        $dExt = CitationFrontmatter::extract((string) ($draft['body'] ?? ''));
        $pExt = CitationFrontmatter::extract((string) ($published['body'] ?? ''));
        if (self::normalizeBodyForCompare($dExt['body']) !== self::normalizeBodyForCompare($pExt['body'])) {
            return false;
        }
        $compareCitations = $dExt['frontmatter'] !== null
            || $pExt['frontmatter'] !== null
            || array_key_exists('bibliography', $draft)
            || array_key_exists('citationStyle', $draft);
        if ($compareCitations) {
            $dBib = array_key_exists('bibliography', $draft)
                ? (string) ($draft['bibliography'] ?? '')
                : (string) ($dExt['bibliography'] ?? '');
            $pBib = array_key_exists('bibliography', $published)
                ? (string) ($published['bibliography'] ?? '')
                : (string) ($pExt['bibliography'] ?? '');
            if (self::normalizeBodyForCompare($dBib) !== self::normalizeBodyForCompare($pBib)) {
                return false;
            }
            $dStyle = self::effectiveCitationStyle($draft['citationStyle'] ?? $dExt['citationStyle'] ?? null);
            $pStyle = self::effectiveCitationStyle($published['citationStyle'] ?? $pExt['citationStyle'] ?? null);
            if ($dStyle !== $pStyle) {
                return false;
            }
        }
        if (self::normalizeTags($draft['tags'] ?? []) !== self::normalizeTags($published['tags'] ?? [])) {
            return false;
        }

        if (!array_key_exists('publishedAt', $draft)) {
            return true;
        }
        $draftDate = is_string($draft['publishedAt'] ?? null) ? self::formatIso(self::parseDateTime($draft['publishedAt'])) : null;
        $pubDate = is_string($published['publishedAt'] ?? null) ? self::formatIso(self::parseDateTime($published['publishedAt'])) : null;

        return $draftDate === $pubDate;
    }

    public static function normalizeSummarySource(mixed $value): ?string
    {
        return $value === 'author' || $value === 'ai' ? $value : null;
    }

    public static function normalizeSourceLocaleInput(mixed $raw): ?string
    {
        if ($raw === null || $raw === '') {
            return null;
        }
        if ($raw === 'zh' || $raw === 'en') {
            return $raw;
        }

        throw new ApiHttpException(400, 'invalid source locale');
    }

    /**
     * @param array<string,mixed>|null $existing
     */
    public static function resolveSummarySource(?array $existing, ?string $sourceLocale = null, ?string $currentSummary = null): ?string
    {
        $hasCurrent = $currentSummary !== null;
        $currentTrimmed = $hasCurrent ? trim($currentSummary) : '';
        if ($hasCurrent && $currentTrimmed === '') {
            return null;
        }
        $map = self::cloneTranslations($existing);
        $locales = ($sourceLocale === 'zh' || $sourceLocale === 'en')
            ? [$sourceLocale, self::targetLocale($sourceLocale)]
            : ['zh', 'en'];
        foreach ($locales as $locale) {
            $entry = $map[$locale] ?? null;
            if (!is_array($entry)) {
                continue;
            }
            $src = self::normalizeSummarySource($entry['summarySource'] ?? null);
            if ($src === null) {
                continue;
            }
            if (!$hasCurrent || trim((string) ($entry['summary'] ?? '')) === $currentTrimmed) {
                return $src;
            }
        }

        return null;
    }

    /**
     * @param array<string,mixed>|null $existing
     * @return array{sourceLocale:string,target:string,sourceHash:string,translations:array<string,array<string,mixed>>}
     */
    public static function prepareAuthorTranslations(
        ?array $existing,
        string $title,
        string $summary,
        string $body,
        string $now,
        ?string $summarySource = null,
        bool $hasExplicitSummarySource = false,
        ?string $explicitSourceLocale = null
    ): array {
        $sourceLocale = ($explicitSourceLocale === 'zh' || $explicitSourceLocale === 'en')
            ? $explicitSourceLocale
            : self::detectLocale($title, $summary, $body);
        $target = self::targetLocale($sourceLocale);
        $sourceHash = self::contentHash($title, $summary, $body);
        $existingMap = self::cloneTranslations($existing);
        $trimmedSummary = trim($summary);

        $resolvedSummarySource = null;
        if ($trimmedSummary === '') {
            $resolvedSummarySource = null;
        } elseif ($hasExplicitSummarySource) {
            $resolvedSummarySource = self::normalizeSummarySource($summarySource);
        } else {
            $existingSource = self::resolveSummarySource($existingMap, $sourceLocale, $trimmedSummary);
            if ($existingSource !== null) {
                $resolvedSummarySource = $existingSource;
            } elseif (
                trim((string) ($existingMap[$sourceLocale]['summary'] ?? '')) === $trimmedSummary
                || trim((string) ($existingMap[$target]['summary'] ?? '')) === $trimmedSummary
            ) {
                $resolvedSummarySource = null;
            } else {
                $resolvedSummarySource = 'author';
            }
        }

        $sourceEntry = [
            'title' => $title,
            'summary' => $summary,
            'body' => $body,
            'source' => 'author',
            'status' => 'ready',
            'contentHash' => $sourceHash,
            'updatedAt' => $now,
        ];
        if ($resolvedSummarySource !== null) {
            $sourceEntry['summarySource'] = $resolvedSummarySource;
        }

        $translations = [$sourceLocale => $sourceEntry];
        $opposite = $existingMap[$target] ?? null;
        if (is_array($opposite) && !self::isStaleOrEmptyTarget($opposite)) {
            $translations[$target] = $opposite;
        }

        return [
            'sourceLocale' => $sourceLocale,
            'target' => $target,
            'sourceHash' => $sourceHash,
            'translations' => $translations,
        ];
    }

    /**
     * @return array<string,?array<string,mixed>>|null
     */
    public static function normalizeClientTranslations(mixed $raw): ?array
    {
        if ($raw === null) {
            return null;
        }
        if (!is_array($raw) || ($raw !== [] && array_is_list($raw))) {
            throw new ApiHttpException(400, 'invalid translations');
        }
        $out = [];
        foreach (['zh', 'en'] as $locale) {
            if (!array_key_exists($locale, $raw)) {
                continue;
            }
            $entry = $raw[$locale];
            if ($entry === null) {
                $out[$locale] = null;
                continue;
            }
            if (!is_array($entry) || ($entry !== [] && array_is_list($entry))) {
                throw new ApiHttpException(400, 'invalid translations');
            }
            $title = is_string($entry['title'] ?? null) ? trim($entry['title']) : '';
            $body = is_string($entry['body'] ?? null) ? $entry['body'] : '';
            if ($title === '' || trim(CitationFrontmatter::strip($body)) === '') {
                throw new ApiHttpException(400, 'invalid translation content');
            }
            $summary = is_string($entry['summary'] ?? null) ? trim($entry['summary']) : '';
            $summarySource = self::normalizeSummarySource($entry['summarySource'] ?? null);
            $source = ($entry['source'] ?? null) === 'author' ? 'author' : 'ai';
            $item = [
                'title' => $title,
                'summary' => $summary,
                'body' => $body,
                'source' => $source,
                'status' => 'ready',
            ];
            if ($summary !== '' && $summarySource !== null) {
                $item['summarySource'] = $summarySource;
            }
            $out[$locale] = $item;
        }

        return $out;
    }

    private static function attachSourceCitationFrontmatter(string $translatedBody, string $sourceBody): string
    {
        $sourceExt = CitationFrontmatter::extract($sourceBody);
        if ($sourceExt['frontmatter'] === null || CitationFrontmatter::extract($translatedBody)['frontmatter'] !== null) {
            return $translatedBody;
        }
        $trimmed = ltrim($translatedBody, "\n");

        return $trimmed !== ''
            ? $sourceExt['frontmatter'] . "\n\n" . $trimmed
            : $sourceExt['frontmatter'] . "\n";
    }

    /**
     * @param array<string,mixed>|null $existing
     * @return array{sourceLocale:string,target:string,sourceHash:string,translations:array<string,array<string,mixed>>}
     */
    public static function mergeAuthorAndClientTranslations(
        ?array $existing,
        mixed $incomingRaw,
        mixed $sourceLocaleRaw,
        string $title,
        string $summary,
        string $body,
        string $now,
        ?string $summarySource = null,
        bool $hasExplicitSummarySource = false,
        bool $hasIncomingTranslations = false
    ): array {
        $explicitLocale = self::normalizeSourceLocaleInput($sourceLocaleRaw);
        $incoming = $hasIncomingTranslations ? self::normalizeClientTranslations($incomingRaw) : null;
        if ($hasIncomingTranslations && $incoming === null) {
            throw new ApiHttpException(400, 'invalid translations');
        }
        $author = self::prepareAuthorTranslations(
            $existing,
            $title,
            $summary,
            $body,
            $now,
            $summarySource,
            $hasExplicitSummarySource,
            $explicitLocale
        );
        $translations = $author['translations'];
        $target = $author['target'];
        if ($incoming !== null && array_key_exists($target, $incoming)) {
            $incomingTarget = $incoming[$target];
            if ($incomingTarget === null) {
                unset($translations[$target]);
            } elseif (is_array($incomingTarget)) {
                $targetSummary = (string) ($incomingTarget['summary'] ?? '');
                $resolvedTargetSummarySource = trim($targetSummary) !== ''
                    ? ($incomingTarget['summarySource'] ?? (($incomingTarget['source'] ?? 'ai') === 'author' ? 'author' : 'ai'))
                    : null;
                $targetEntry = [
                    'title' => (string) $incomingTarget['title'],
                    'summary' => $targetSummary,
                    'body' => self::attachSourceCitationFrontmatter((string) $incomingTarget['body'], $body),
                    'source' => 'ai',
                    'status' => 'ready',
                    'contentHash' => $author['sourceHash'],
                    'updatedAt' => $now,
                ];
                if ($resolvedTargetSummarySource !== null) {
                    $targetEntry['summarySource'] = $resolvedTargetSummarySource;
                }
                $translations[$target] = $targetEntry;
            }
        }

        return [
            'sourceLocale' => $author['sourceLocale'],
            'target' => $target,
            'sourceHash' => $author['sourceHash'],
            'translations' => $translations,
        ];
    }

    /**
     * @param array<string,mixed>|null $existingTranslations
     * @return array{effectiveSummary:string,summarySource:?string,hasExplicitSummary:bool}
     */
    public static function resolveUpdateSummary(
        mixed $rawSummary,
        string $currentSummary,
        bool $contentChanged = false,
        ?array $existingTranslations = null,
        ?string $sourceLocale = null,
        ?string $currentSummarySource = null,
        mixed $rawSummarySource = null
    ): array {
        $hasRawSummary = is_string($rawSummary);
        $trimmedRaw = $hasRawSummary ? trim($rawSummary) : '';
        $currentTrimmed = trim($currentSummary);
        $hasExplicitSummary = $trimmedRaw !== '' && $trimmedRaw !== $currentTrimmed;
        $effectiveSummary = $hasRawSummary ? $trimmedRaw : $currentTrimmed;
        $resolvedCurrentSource = self::normalizeSummarySource($currentSummarySource)
            ?? self::resolveSummarySource($existingTranslations, $sourceLocale, $currentTrimmed);
        $explicitSource = self::normalizeSummarySource($rawSummarySource);
        $summarySource = $effectiveSummary === ''
            ? null
            : ($hasExplicitSummary ? ($explicitSource ?? 'author') : ($explicitSource ?? $resolvedCurrentSource));

        return [
            'effectiveSummary' => $effectiveSummary,
            'summarySource' => $summarySource,
            'hasExplicitSummary' => $hasExplicitSummary,
        ];
    }

    /**
     * @param array<string,mixed> $current
     * @param array<string,mixed> $rawBody
     * @return array{sourceLocale:string,summary:string,summarySource:?string,sourceHash:string,translations:array<string,array<string,mixed>>}
     */
    public static function applyPostTranslationsUpdate(array $current, array $rawBody, string $now): array
    {
        if (!array_key_exists('translations', $rawBody)) {
            throw new ApiHttpException(400, 'invalid translations');
        }
        $incoming = self::normalizeClientTranslations($rawBody['translations']);
        if ($incoming === null) {
            throw new ApiHttpException(400, 'invalid translations');
        }

        $title = (string) ($current['title'] ?? '');
        $body = (string) ($current['body'] ?? '');
        $currentSummary = (string) ($current['summary'] ?? '');
        $currentTrimmedSummary = trim($currentSummary);
        $currentTranslations = is_array($current['translations'] ?? null) ? $current['translations'] : null;
        $currentSourceLocale = is_string($current['sourceLocale'] ?? null) ? $current['sourceLocale'] : null;

        $currentSource = self::resolveSummarySource($currentTranslations, $currentSourceLocale, $currentTrimmedSummary);
        $currentHash = self::contentHash($title, $currentSummary, $body);

        $hasSummaryInput = is_string($rawBody['summary'] ?? null);
        $nextSummary = $currentTrimmedSummary;
        $nextSummarySource = $currentSource;
        if ($hasSummaryInput) {
            $rawTrimmed = trim((string) $rawBody['summary']);
            $incomingSource = self::normalizeSummarySource($rawBody['summarySource'] ?? null) ?? 'ai';
            if ($currentTrimmedSummary !== '' && $currentSource === 'author' && $incomingSource === 'ai') {
                $nextSummary = $currentTrimmedSummary;
                $nextSummarySource = 'author';
            } else {
                $nextSummary = $rawTrimmed;
                $nextSummarySource = $nextSummary !== '' ? $incomingSource : null;
            }
        }

        $finalHash = self::contentHash($title, $nextSummary, $body);
        $expected = is_string($rawBody['expectedContentHash'] ?? null) ? trim($rawBody['expectedContentHash']) : '';
        if ($expected !== '') {
            $blankSummaryHash = self::contentHash($title, '', $body);
            $matchesBlankAiRetry = $hasSummaryInput
                && $currentSource === 'ai'
                && $currentTrimmedSummary === $nextSummary
                && $expected === $blankSummaryHash;
            if ($expected !== $currentHash && $expected !== $finalHash && !$matchesBlankAiRetry) {
                throw new ApiHttpException(409, 'post content changed');
            }
        }

        $requestedLocale = self::normalizeSourceLocaleInput($rawBody['sourceLocale'] ?? null);
        $existingLocale = self::normalizeSourceLocaleInput($currentSourceLocale);
        $merged = self::mergeAuthorAndClientTranslations(
            $currentTranslations,
            $rawBody['translations'],
            $requestedLocale ?? $existingLocale,
            $title,
            $nextSummary,
            $body,
            $now,
            $nextSummarySource,
            true,
            true
        );

        return [
            'sourceLocale' => $merged['sourceLocale'],
            'summary' => $nextSummary,
            'summarySource' => $nextSummarySource,
            'sourceHash' => $merged['sourceHash'],
            'translations' => $merged['translations'],
        ];
    }

    /**
     * @param array<string,mixed> $post
     * @return array<string,mixed>
     */
    public static function localizePost(array $post, ?string $locale): array
    {
        if ($locale !== 'zh' && $locale !== 'en') {
            return $post;
        }
        $translations = is_array($post['translations'] ?? null) ? $post['translations'] : [];
        $entry = $translations[$locale] ?? null;
        if (!is_array($entry) || ($entry['status'] ?? '') !== 'ready') {
            return $post;
        }
        $sourceBody = (string) ($post['body'] ?? '');
        $localizedBody = (string) ($entry['body'] ?? $sourceBody);
        $sourceExt = CitationFrontmatter::extract($sourceBody);
        if ($sourceExt['frontmatter'] !== null && CitationFrontmatter::extract($localizedBody)['frontmatter'] === null) {
            $trimmed = ltrim($localizedBody, "\n");
            $localizedBody = $trimmed !== ''
                ? $sourceExt['frontmatter'] . "\n\n" . $trimmed
                : $sourceExt['frontmatter'] . "\n";
        }
        $post['title'] = (string) ($entry['title'] ?? $post['title'] ?? '');
        $post['summary'] = (string) ($entry['summary'] ?? $post['summary'] ?? '');
        $post['body'] = $localizedBody;

        return $post;
    }

    /**
     * @param array<string,mixed> $post
     * @return array<string,mixed>
     */
    /**
     * Derive a human-readable translation state matching the TypeScript SDK and CLI.
     *
     * @param array<string,mixed> $post
     */
    public static function translationStatusOf(array $post): string
    {
        $source = ($post['sourceLocale'] ?? null) === 'zh' ? 'zh' : 'en';
        $target = $source === 'zh' ? 'en' : 'zh';
        $translations = is_array($post['translations'] ?? null) ? $post['translations'] : [];
        $sourceEntry = is_array($translations[$source] ?? null) ? $translations[$source] : null;
        $targetEntry = is_array($translations[$target] ?? null) ? $translations[$target] : null;
        $storedHash = is_string($sourceEntry['contentHash'] ?? null) ? $sourceEntry['contentHash'] : '';
        $status = is_string($targetEntry['status'] ?? null) && $targetEntry['status'] !== ''
            ? $targetEntry['status']
            : 'missing';
        if (
            $storedHash !== ''
            && $targetEntry !== null
            && $status === 'ready'
            && (($targetEntry['contentHash'] ?? null) !== $storedHash)
        ) {
            return 'ready (out of date)';
        }

        return $status;
    }

    /**
     * Build a lightweight admin post summary without `body`, `translations`, or `draft` bodies.
     *
     * @param array<string,mixed> $post
     * @return array<string,mixed>
     */
    public static function toAdminPostSummary(array $post): array
    {
        $status = (string) ($post['status'] ?? 'draft');
        $live = self::isLivePostStatus($status);
        $slugPath = $live ? PostUrl::publicSlug($post) : '';
        $draft = is_array($post['draft'] ?? null) ? $post['draft'] : null;
        $hasDraft = $live && $draft !== null;
        $summary = [
            'id' => (string) ($post['id'] ?? ''),
            'slug' => (string) ($post['slug'] ?? ''),
            'title' => (string) ($post['title'] ?? ''),
            'summary' => is_string($post['summary'] ?? null) ? $post['summary'] : '',
            'status' => $status,
            'excludeFromRss' => !empty($post['excludeFromRss']),
            'tags' => is_array($post['tags'] ?? null) ? array_values($post['tags']) : [],
            'publishedAt' => isset($post['publishedAt']) && is_string($post['publishedAt']) && $post['publishedAt'] !== ''
                ? $post['publishedAt']
                : null,
            'updatedAt' => (string) ($post['updatedAt'] ?? ''),
            'publicPath' => $slugPath !== '' ? '/blog/' . $slugPath : '',
            'translationStatus' => self::translationStatusOf($post),
            'hasDraft' => $hasDraft,
            'draftUpdatedAt' => $hasDraft && is_string($draft['updatedAt'] ?? null) ? $draft['updatedAt'] : null,
            'metadataOnly' => true,
        ];
        if (array_key_exists('sourceId', $post)) {
            $summary['sourceId'] = $post['sourceId'];
        }
        if (array_key_exists('createdAt', $post)) {
            $summary['createdAt'] = $post['createdAt'];
        }
        if (array_key_exists('contentUpdatedAt', $post)) {
            $summary['contentUpdatedAt'] = $post['contentUpdatedAt'];
        }
        if (array_key_exists('sourceLocale', $post)) {
            $summary['sourceLocale'] = $post['sourceLocale'];
        }

        return $summary;
    }

    public static function computeJsonEtag(string $json): string
    {
        return 'W/"' . substr(hash('sha256', $json), 0, 24) . '"';
    }

    public static function etagMatchesIfNoneMatch(?string $ifNoneMatchHeader, string $etag): bool
    {
        if ($ifNoneMatchHeader === null || trim($ifNoneMatchHeader) === '' || $etag === '') {
            return false;
        }
        $normalize = static function (string $value): string {
            $trimmed = trim($value);
            if (stripos($trimmed, 'W/') === 0) {
                $trimmed = trim(substr($trimmed, 2));
            }

            return $trimmed;
        };
        $target = $normalize($etag);
        foreach (explode(',', $ifNoneMatchHeader) as $part) {
            $trimmed = trim($part);
            if ($trimmed === '*' || $normalize($trimmed) === $target) {
                return true;
            }
        }

        return false;
    }

    public static function toPublicPost(array $post): array
    {
        $publicSlug = PostUrl::publicSlug($post);
        unset($post['translations'], $post['draft'], $post['bibliography'], $post['citationStyle']);
        if ($publicSlug !== '') {
            $post['publicSlug'] = $publicSlug;
        }

        return $post;
    }

    /**
     * @param list<array<string,mixed>> $posts
     * @return array{items:list<array<string,mixed>>,page:int,pageSize:int,pageCount:int,label:?string,pages:list<array{page:int,label:?string}>}
     */
    public static function paginatePosts(array $posts, int $requestedPage = 1, int $pageSize = 10): array
    {
        $safeSize = $pageSize > 0 ? $pageSize : 10;
        $pageCount = max(1, (int) ceil(count($posts) / $safeSize));
        $page = min(max(1, $requestedPage), $pageCount);
        $pages = [];
        for ($i = 0; $i < $pageCount; $i++) {
            $first = $posts[$i * $safeSize] ?? null;
            $label = null;
            if (is_array($first)) {
                $val = (string) ($first['publishedAt'] ?? $first['updatedAt'] ?? '');
                $dt = self::parseDateTime($val);
                if ($dt !== null) {
                    $label = substr($dt->format('Y'), -2) . '/' . $dt->format('m');
                }
            }
            $pages[] = ['page' => $i + 1, 'label' => $label];
        }

        return [
            'items' => array_slice($posts, ($page - 1) * $safeSize, $safeSize),
            'page' => $page,
            'pageSize' => $safeSize,
            'pageCount' => $pageCount,
            'label' => $pages[$page - 1]['label'] ?? null,
            'pages' => $pages,
        ];
    }

    /**
     * @param list<string> $capabilities
     * @param array{posts?:bool,comments?:bool,links?:bool} $features
     * @return list<string>
     */
    public static function filterCapabilitiesForFeatures(array $capabilities, array $features): array
    {
        return array_values(array_filter($capabilities, static function (string $cap) use ($features): bool {
            if (!($features['posts'] ?? true) && str_starts_with($cap, 'posts.')) {
                return false;
            }
            if (!($features['comments'] ?? true) && str_starts_with($cap, 'comments.')) {
                return false;
            }
            if (!($features['links'] ?? true) && str_starts_with($cap, 'links.')) {
                return false;
            }

            return true;
        }));
    }

    /**
     * @return array<string,string>
     */
    public static function buildProtocolHeaders(
        string $headerPrefix = 'X-Blog-Studio',
        bool $emitLegacyHeaders = true,
        string $cliVersion = self::CLI_VERSION,
        string $minCliVersion = self::MIN_CLI_VERSION,
        int $protocolVersion = self::PROTOCOL_VERSION,
    ): array {
        $prefix = rtrim(trim($headerPrefix), '-');
        if ($prefix === '') {
            $prefix = 'X-Blog-Studio';
        }
        $headers = [
            "{$prefix}-Cli-Version" => $cliVersion,
            "{$prefix}-Min-Cli-Version" => $minCliVersion,
            "{$prefix}-Protocol-Version" => (string) $protocolVersion,
        ];
        if ($emitLegacyHeaders && strcasecmp($prefix, 'X-Mxr612') !== 0) {
            $headers['X-Mxr612-Cli-Version'] = $cliVersion;
            $headers['X-Mxr612-Min-Cli-Version'] = $minCliVersion;
            $headers['X-Mxr612-Protocol-Version'] = (string) $protocolVersion;
        }

        return $headers;
    }

    public static function detectImageExtension(string $bytes): ?string
    {
        if (str_starts_with($bytes, "\x89PNG\r\n\x1a\n")) {
            return '.png';
        }
        if (str_starts_with($bytes, "\xff\xd8\xff")) {
            return '.jpg';
        }
        if (str_starts_with($bytes, 'GIF8')) {
            return '.gif';
        }
        if (strlen($bytes) >= 12 && substr($bytes, 0, 4) === 'RIFF' && substr($bytes, 8, 4) === 'WEBP') {
            return '.webp';
        }

        return null;
    }

    public static function imageMimeType(string $filename): string
    {
        $ext = strtolower((string) pathinfo($filename, PATHINFO_EXTENSION));

        return match ($ext) {
            'png' => 'image/png',
            'jpg', 'jpeg' => 'image/jpeg',
            'gif' => 'image/gif',
            'webp' => 'image/webp',
            default => 'application/octet-stream',
        };
    }

    public static function plainText(string $html): string
    {
        $decoded = html_entity_decode(strip_tags($html), ENT_QUOTES | ENT_HTML5, 'UTF-8');

        return trim((string) preg_replace('/\s+/u', ' ', $decoded));
    }

    /**
     * @param array<string,mixed>|null $existing
     * @return array<string,array<string,mixed>>
     */
    private static function cloneTranslations(?array $existing): array
    {
        if ($existing === null) {
            return [];
        }
        $out = [];
        foreach (['zh', 'en'] as $loc) {
            if (isset($existing[$loc]) && is_array($existing[$loc])) {
                $out[$loc] = $existing[$loc];
            }
        }

        return $out;
    }

    /**
     * @param array<string,mixed> $entry
     */
    private static function isStaleOrEmptyTarget(array $entry): bool
    {
        if (($entry['source'] ?? '') === 'author') {
            return true;
        }

        return ($entry['status'] ?? '') === 'ready'
            && (trim((string) ($entry['title'] ?? '')) === '' || trim((string) ($entry['body'] ?? '')) === '');
    }
}
