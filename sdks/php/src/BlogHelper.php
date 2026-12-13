<?php

declare(strict_types=1);

namespace BlogStudio\Blog;

use DateTimeImmutable;
use DateTimeZone;

/**
 * Shared normalization, date, translation, pagination, media, and header helpers for Protocol v2.
 */
final class BlogHelper
{
    public const CLI_VERSION = '2.2.4';
    public const MIN_CLI_VERSION = '1.0.0';
    public const PROTOCOL_VERSION = 2;

    /** @var list<string> */
    public const POST_STATUSES = ['draft', 'published', 'hidden', 'archived'];

    /** @var list<string> */
    public const CITATION_STYLES = ['apa', 'ieee', 'gb-t-7714', 'chicago'];

    /** @var list<string> */
    public const DEFAULT_CAPABILITIES = [
        'posts.stagedDraft',
        'posts.deferredSlug',
        'posts.scheduledPublish',
        'posts.autoEnrich',
        'posts.hidden',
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

    private static function normalizeSummarySource(mixed $value): ?string
    {
        return $value === 'author' || $value === 'ai' ? $value : null;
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
        bool $hasExplicitSummarySource = false
    ): array {
        $sourceLocale = self::detectLocale($title, $summary, $body);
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
     * @param array<string,mixed>|null $existing
     * @param array{zh:string,en:string} $summaries
     * @return array{sourceLocale:string,sourceSummary:string,sourceHash:string,translations:array<string,array<string,mixed>>}
     */
    public static function applyBilingualSummaries(?array $existing, string $title, string $prevSummary, string $body, array $summaries, string $now): array
    {
        $sourceLocale = self::detectLocale($title, $prevSummary, $body);
        $target = self::targetLocale($sourceLocale);
        $sourceSummary = $summaries[$sourceLocale];
        $prevHash = self::contentHash($title, $prevSummary, $body);
        $nextHash = self::contentHash($title, $sourceSummary, $body);
        $existingMap = self::cloneTranslations($existing);

        $sourceEntry = [
            'title' => $title,
            'summary' => $sourceSummary,
            'body' => $body,
            'source' => 'author',
            'status' => 'ready',
            'contentHash' => $nextHash,
            'updatedAt' => $now,
        ];
        if (trim($sourceSummary) !== '') {
            $sourceEntry['summarySource'] = 'ai';
        }

        $translations = [$sourceLocale => $sourceEntry];
        $opposite = $existingMap[$target] ?? null;
        if (is_array($opposite) && !self::isStaleOrEmptyTarget($opposite)) {
            $nextTarget = $opposite;
            $targetSummary = (string) $summaries[$target];
            $nextTarget['summary'] = $targetSummary;
            if (trim($targetSummary) !== '') {
                $nextTarget['summarySource'] = 'ai';
            }
            $nextTarget['updatedAt'] = $now;
            if (($opposite['status'] ?? '') === 'ready' && ($opposite['source'] ?? '') === 'ai' && ($opposite['contentHash'] ?? '') === $prevHash) {
                $nextTarget['contentHash'] = $nextHash;
            }
            $translations[$target] = $nextTarget;
        }

        return [
            'sourceLocale' => $sourceLocale,
            'sourceSummary' => $sourceSummary,
            'sourceHash' => $nextHash,
            'translations' => $translations,
        ];
    }

    /**
     * @param array<string,mixed>|null $existingTranslations
     * @return array{effectiveSummary:string,summarySource:?string,hasExplicitSummary:bool,regenerateSummary:bool}
     */
    public static function resolveUpdateSummary(
        mixed $rawSummary,
        string $currentSummary,
        bool $contentChanged,
        ?array $existingTranslations = null,
        ?string $sourceLocale = null,
        ?string $currentSummarySource = null
    ): array {
        $hasRawSummary = is_string($rawSummary);
        $trimmedRaw = $hasRawSummary ? trim($rawSummary) : '';
        $currentTrimmed = trim($currentSummary);
        $hasExplicitSummary = $trimmedRaw !== '' && $trimmedRaw !== $currentTrimmed;
        $effectiveSummary = $hasRawSummary ? $trimmedRaw : $currentTrimmed;
        $resolvedCurrentSource = self::normalizeSummarySource($currentSummarySource)
            ?? self::resolveSummarySource($existingTranslations, $sourceLocale, $currentTrimmed);
        $summarySource = $effectiveSummary === ''
            ? null
            : ($hasExplicitSummary ? 'author' : $resolvedCurrentSource);
        $preserveAuthorSummary = $effectiveSummary !== '' && $summarySource === 'author';
        $regenerateSummary = !$preserveAuthorSummary && ($effectiveSummary === '' || $contentChanged);

        return [
            'effectiveSummary' => $effectiveSummary,
            'summarySource' => $summarySource,
            'hasExplicitSummary' => $hasExplicitSummary,
            'regenerateSummary' => $regenerateSummary,
        ];
    }

    /**
     * @param array<string,mixed>|null $translations
     */
    public static function needsAutoTranslation(string $status, string $title, string $body, string $sourceLocale, string $sourceHash, ?array $translations): bool
    {
        if (!self::isLivePostStatus($status) || trim($title) === '' || trim($body) === '') {
            return false;
        }
        $target = self::targetLocale($sourceLocale);
        $map = self::cloneTranslations($translations);
        $entry = $map[$target] ?? null;
        if (!is_array($entry)) {
            return true;
        }
        if (($entry['status'] ?? '') !== 'ready' || ($entry['source'] ?? '') !== 'ai') {
            return true;
        }
        if (($entry['contentHash'] ?? '') !== $sourceHash) {
            return true;
        }

        return trim((string) ($entry['title'] ?? '')) === '' || trim((string) ($entry['body'] ?? '')) === '';
    }

    /**
     * @param array<string,mixed>|null $translations
     * @return array{needsSummary:bool,needsTranslation:bool}
     */
    public static function needsAutoEnrichment(string $status, string $title, string $body, string $summary, string $sourceLocale, string $sourceHash, ?array $translations, bool $regenerateSummary = false): array
    {
        if (!self::isLivePostStatus($status) || trim($title) === '' || trim($body) === '') {
            return ['needsSummary' => false, 'needsTranslation' => false];
        }

        return [
            'needsSummary' => $regenerateSummary || trim($summary) === '',
            'needsTranslation' => self::needsAutoTranslation($status, $title, $body, $sourceLocale, $sourceHash, $translations),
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
