<?php

declare(strict_types=1);

namespace BlogStudio\Blog;

/**
 * Pure-PHP Base58 ObjectId codec and deferred slug helpers for Protocol v2.
 */
final class PostUrl
{
    public const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    private const DRAFT_SLUG_PATTERN = '/\Adraft-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\z/i';
    private const POST_SLUG_PATTERN = '/\A[a-z0-9][a-z0-9-]{0,127}\z/i';

    public static function generateObjectId(): string
    {
        return sprintf('%08x%s', time() & 0xffffffff, bin2hex(random_bytes(8)));
    }

    public static function isObjectId(string $value): bool
    {
        return preg_match('/\A[a-f0-9]{24}\z/i', $value) === 1;
    }

    /**
     * Encode a 24-hex ObjectId into a 17-char Base58 slug prefix.
     */
    public static function encodePostId(string $id): string
    {
        if (!self::isObjectId($id)) {
            return $id;
        }

        $bytes = array_values(unpack('C*', (string) hex2bin(strtolower($id))) ?: []);
        if ($bytes === []) {
            return str_repeat('1', 17);
        }

        $encoded = '';
        while (self::hasNonZeroByte($bytes)) {
            $rem = 0;
            $next = [];
            foreach ($bytes as $b) {
                $acc = ($rem << 8) | $b;
                $q = intdiv($acc, 58);
                $rem = $acc % 58;
                if ($next !== [] || $q > 0) {
                    $next[] = $q;
                }
            }
            $encoded = self::BASE58_ALPHABET[$rem] . $encoded;
            $bytes = $next;
        }

        return str_pad($encoded, 17, '1', STR_PAD_LEFT);
    }

    /**
     * Decode a 17-char Base58 prefix or 24-hex ObjectId back into lowercase hex.
     */
    public static function decodePostId(string $value): ?string
    {
        if (self::isObjectId($value)) {
            return strtolower($value);
        }
        if (preg_match('/\A[1-9A-HJ-NP-Za-km-z]{17}\z/', $value) !== 1) {
            return null;
        }

        $bytes = [0];
        $len = strlen($value);
        for ($i = 0; $i < $len; $i++) {
            $digit = strpos(self::BASE58_ALPHABET, $value[$i]);
            if ($digit === false) {
                return null;
            }
            $carry = $digit;
            for ($j = count($bytes) - 1; $j >= 0; $j--) {
                $val = $bytes[$j] * 58 + $carry;
                $bytes[$j] = $val & 0xff;
                $carry = $val >> 8;
            }
            while ($carry > 0) {
                array_unshift($bytes, $carry & 0xff);
                $carry >>= 8;
            }
        }

        while (count($bytes) > 12 && $bytes[0] === 0) {
            array_shift($bytes);
        }
        if (count($bytes) > 12) {
            return null;
        }
        while (count($bytes) < 12) {
            array_unshift($bytes, 0);
        }

        $hex = '';
        foreach ($bytes as $b) {
            $hex .= sprintf('%02x', $b);
        }

        return $hex;
    }

    private static function rawTitleSlug(string $title): string
    {
        $normalized = $title;
        if (class_exists(\Normalizer::class)) {
            $nfkd = \Normalizer::normalize($title, \Normalizer::FORM_KD);
            if (is_string($nfkd)) {
                $normalized = $nfkd;
            }
        }
        $stripped = preg_replace('/\p{Mn}+/u', '', $normalized) ?? $normalized;
        $lower = strtolower($stripped);
        $slug = preg_replace('/[^a-z0-9]+/', '-', $lower) ?? '';
        $slug = trim($slug, '-');
        if (strlen($slug) > 60) {
            $slug = substr($slug, 0, 60);
        }

        return trim($slug, '-');
    }

    /**
     * @param array<string,mixed>|null $translations
     */
    private static function readyEnglishTitleSlug(?array $translations): string
    {
        if (!is_array($translations)) {
            return '';
        }
        $en = $translations['en'] ?? null;
        if (!is_array($en) || ($en['status'] ?? '') !== 'ready' || !is_string($en['title'] ?? null)) {
            return '';
        }
        $title = trim($en['title']);

        return $title !== '' ? self::rawTitleSlug($title) : '';
    }

    public static function postTitleSlug(string $title): string
    {
        $slug = self::rawTitleSlug($title);

        return $slug !== '' ? $slug : 'post';
    }

    /**
     * @param array<string,mixed> $post
     */
    public static function resolveTitleSlug(array $post): string
    {
        $translations = is_array($post['translations'] ?? null) ? $post['translations'] : null;
        $enSlug = self::readyEnglishTitleSlug($translations);
        if ($enSlug !== '') {
            return $enSlug;
        }

        return self::postTitleSlug((string) ($post['title'] ?? ''));
    }

    /**
     * @param array<string,mixed> $post
     */
    public static function publicSlug(array $post): string
    {
        $id = isset($post['id']) && is_string($post['id']) ? trim($post['id']) : '';
        if ($id === '') {
            $slug = trim((string) ($post['slug'] ?? ''));

            return $slug !== '' ? $slug : self::resolveTitleSlug($post);
        }

        $encodedId = self::encodePostId($id);
        $translations = is_array($post['translations'] ?? null) ? $post['translations'] : null;
        $enSlug = self::readyEnglishTitleSlug($translations);
        if ($enSlug !== '') {
            return $encodedId . '-' . $enSlug;
        }

        $existingPublicSlug = isset($post['publicSlug']) && is_string($post['publicSlug'])
            ? trim($post['publicSlug'])
            : '';
        if (
            $existingPublicSlug !== ''
            && str_starts_with($existingPublicSlug, $encodedId . '-')
            && strlen($existingPublicSlug) > strlen($encodedId) + 1
            && $existingPublicSlug !== $encodedId . '-post'
        ) {
            return $existingPublicSlug;
        }

        return $encodedId . '-' . self::postTitleSlug((string) ($post['title'] ?? ''));
    }

    /**
     * @param array<string,mixed> $post
     */
    public static function publicPath(array $post, string $prefix = '/blog/'): string
    {
        $base = '/' . trim($prefix, '/');
        if ($base === '/') {
            return '/' . self::publicSlug($post);
        }

        return $base . '/' . self::publicSlug($post);
    }

    public static function uuidV4(): string
    {
        $data = random_bytes(16);
        $data[6] = chr((ord($data[6]) & 0x0f) | 0x40);
        $data[8] = chr((ord($data[8]) & 0x3f) | 0x80);
        $hex = bin2hex($data);

        return sprintf(
            '%s-%s-%s-%s-%s',
            substr($hex, 0, 8),
            substr($hex, 8, 4),
            substr($hex, 12, 4),
            substr($hex, 16, 4),
            substr($hex, 20, 12)
        );
    }

    public static function isDraftSlug(?string $slug): bool
    {
        return is_string($slug) && preg_match(self::DRAFT_SLUG_PATTERN, trim($slug)) === 1;
    }

    public static function createDraftSlug(?string $uuid = null): string
    {
        return 'draft-' . ($uuid ?? self::uuidV4());
    }

    /**
     * @param array<string,mixed>|null $translations
     */
    public static function createPublishedSlug(string $title, ?string $uuid = null, ?array $translations = null): string
    {
        $id = $uuid ?? self::uuidV4();

        return self::resolveTitleSlug(['title' => $title, 'translations' => $translations]) . '-' . substr($id, 0, 8);
    }

    public static function isValidSlug(string $slug): bool
    {
        return preg_match(self::POST_SLUG_PATTERN, trim($slug)) === 1;
    }

    /**
     * @param array<string,mixed>|null $translations
     */
    public static function resolvePostSlug(
        ?string $currentSlug,
        string $status,
        string $title,
        ?string $uuid = null,
        ?string $requestedSlug = null,
        ?array $translations = null,
    ): string {
        $current = is_string($currentSlug) ? trim($currentSlug) : '';
        $requested = is_string($requestedSlug) ? strtolower(trim($requestedSlug)) : '';
        $live = BlogHelper::isLivePostStatus($status);
        if ($requested !== '') {
            if ($live && self::isDraftSlug($requested)) {
                return self::createPublishedSlug($title, $uuid, $translations);
            }

            return $requested;
        }
        if ($current === '') {
            return $live ? self::createPublishedSlug($title, $uuid, $translations) : self::createDraftSlug($uuid);
        }
        if ($live && self::isDraftSlug($current)) {
            return self::createPublishedSlug($title, $uuid, $translations);
        }

        return $current;
    }

    /**
     * @param list<int> $bytes
     */
    private static function hasNonZeroByte(array $bytes): bool
    {
        foreach ($bytes as $b) {
            if ($b !== 0) {
                return true;
            }
        }

        return false;
    }
}
