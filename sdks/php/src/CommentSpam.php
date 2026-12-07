<?php

declare(strict_types=1);

namespace BlogStudio\Blog;

/**
 * Comment spam signal extraction and rule matching for Protocol v2.
 */
final class CommentSpam
{
    /** @var array<string,true> */
    private const MULTI_PART_PUBLIC_SUFFIXES = [
        'com.cn' => true, 'net.cn' => true, 'org.cn' => true, 'gov.cn' => true, 'edu.cn' => true, 'ac.cn' => true,
        'com.hk' => true, 'org.hk' => true, 'edu.hk' => true,
        'com.tw' => true, 'org.tw' => true, 'edu.tw' => true,
        'co.uk' => true, 'org.uk' => true, 'ac.uk' => true, 'gov.uk' => true, 'me.uk' => true,
        'co.jp' => true, 'ne.jp' => true, 'or.jp' => true, 'go.jp' => true, 'ac.jp' => true,
        'com.au' => true, 'net.au' => true, 'org.au' => true, 'edu.au' => true,
        'com.sg' => true, 'com.my' => true, 'com.br' => true, 'co.kr' => true, 'co.in' => true, 'co.nz' => true, 'eu.org' => true,
    ];

    private const EMAIL_PATTERN = '/\A\S+@\S+\.\S+\z/u';
    private const DOMAIN_LABEL_PATTERN = '/\A[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\z/';
    private const URL_IN_TEXT_PATTERN = '/https?:\/\/[^\s<>"\'\x60)\]}\x{3000}-\x{303f}\x{ff00}-\x{ffef}]+/iu';
    private const BARE_WWW_IN_TEXT_PATTERN = '/(?:^|[\s(>[\]（【「])(www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[\/:?#][^\s<>"\'\x60)\]}\x{3000}-\x{303f}\x{ff00}-\x{ffef}]*)?)/iu';

    public static function normalizeSpamEmail(mixed $raw): ?string
    {
        if (!is_string($raw)) {
            return null;
        }
        $trimmed = strtolower(trim($raw));
        if ($trimmed === '' || preg_match(self::EMAIL_PATTERN, $trimmed) !== 1) {
            return null;
        }

        return $trimmed;
    }

    public static function extractRootDomain(mixed $raw): ?string
    {
        if (!is_string($raw)) {
            return null;
        }
        $text = trim($raw);
        if ($text === '') {
            return null;
        }
        $hasScheme = preg_match('/\A[a-z][a-z0-9+.-]*:\/\//i', $text) === 1;
        if (!$hasScheme && str_contains($text, '@')) {
            return null;
        }
        $parsed = @parse_url($hasScheme ? $text : 'https://' . $text);
        if (!is_array($parsed) || isset($parsed['user']) || isset($parsed['pass'])) {
            return null;
        }
        $hostname = strtolower(rtrim((string) ($parsed['host'] ?? ''), '.'));
        if (self::isIgnoredHost($hostname)) {
            return null;
        }
        if (filter_var($hostname, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) !== false) {
            return $hostname;
        }
        $labels = explode('.', $hostname);
        if (count($labels) < 2) {
            return null;
        }
        foreach ($labels as $label) {
            if (preg_match(self::DOMAIN_LABEL_PATTERN, $label) !== 1) {
                return null;
            }
        }
        $tld = $labels[count($labels) - 1];
        if (strlen($tld) < 2 || preg_match('/[a-z]/', $tld) !== 1) {
            return null;
        }
        $suffix2 = $labels[count($labels) - 2] . '.' . $tld;
        if (isset(self::MULTI_PART_PUBLIC_SUFFIXES[$suffix2]) && count($labels) >= 3) {
            return $labels[count($labels) - 3] . '.' . $suffix2;
        }

        return $suffix2;
    }

    /**
     * @return list<string>
     */
    public static function extractDomainsFromText(string $body): array
    {
        if ($body === '') {
            return [];
        }
        $seen = [];
        $out = [];
        $addCandidate = static function (string $token) use (&$seen, &$out): void {
            $cleaned = rtrim($token, '.,;:!?');
            $domain = self::extractRootDomain($cleaned);
            if ($domain !== null && !isset($seen[$domain])) {
                $seen[$domain] = true;
                $out[] = $domain;
            }
        };

        if (preg_match_all(self::URL_IN_TEXT_PATTERN, $body, $urlMatches) > 0) {
            foreach ($urlMatches[0] as $match) {
                $addCandidate($match);
            }
        }
        if (preg_match_all(self::BARE_WWW_IN_TEXT_PATTERN, $body, $wwwMatches) > 0) {
            foreach ($wwwMatches[1] as $match) {
                if ($match !== '') {
                    $addCandidate($match);
                }
            }
        }

        return $out;
    }

    /**
     * @param array{email?:?string,url?:?string,body:string} $comment
     * @param list<?string> $excludeDomains
     * @return list<array{kind:string,value:string,key:string}>
     */
    public static function extractSpamSignalsFromComment(array $comment, array $excludeDomains = []): array
    {
        $excluded = [];
        foreach ($excludeDomains as $candidate) {
            $root = self::extractRootDomain($candidate);
            if ($root !== null) {
                $excluded[$root] = true;
            }
            if (is_string($candidate) && trim($candidate) !== '') {
                $excluded[strtolower(trim($candidate))] = true;
            }
        }

        $out = [];
        $seenKeys = [];
        $pushRule = static function (string $kind, ?string $value) use (&$out, &$seenKeys, $excluded): void {
            if ($value === null || $value === '') {
                return;
            }
            if ($kind === 'domain' && isset($excluded[$value])) {
                return;
            }
            $key = $kind . ':' . $value;
            if (isset($seenKeys[$key])) {
                return;
            }
            $seenKeys[$key] = true;
            $out[] = ['kind' => $kind, 'value' => $value, 'key' => $key];
        };

        $pushRule('email', self::normalizeSpamEmail($comment['email'] ?? null));
        $pushRule('domain', self::extractRootDomain($comment['url'] ?? null));
        foreach (self::extractDomainsFromText((string) ($comment['body'] ?? '')) as $domain) {
            $pushRule('domain', $domain);
        }

        return $out;
    }

    /**
     * @param iterable<array{kind:string,value:string}> $rules
     * @return array{emails:array<string,true>,domains:array<string,true>}
     */
    public static function buildSpamRuleLookup(iterable $rules): array
    {
        $emails = [];
        $domains = [];
        foreach ($rules as $rule) {
            $kind = (string) ($rule['kind'] ?? '');
            $val = (string) ($rule['value'] ?? '');
            if ($kind === 'email') {
                $norm = self::normalizeSpamEmail($val);
                if ($norm !== null) {
                    $emails[$norm] = true;
                }
            } elseif ($kind === 'domain') {
                $dom = self::extractRootDomain($val);
                if ($dom !== null) {
                    $domains[$dom] = true;
                }
            }
        }

        return ['emails' => $emails, 'domains' => $domains];
    }

    public static function bodyContainsDomain(string $body, string $domain): bool
    {
        if ($body === '' || $domain === '') {
            return false;
        }
        $escaped = preg_quote(strtolower($domain), '/');
        $pattern = '/(?:^|[^a-z0-9-])(?:[a-z0-9-]+\.)*' . $escaped . '(?=$|[^a-z0-9-.]|\.(?=$|[^a-z0-9-]))/i';

        return preg_match($pattern, $body) === 1;
    }

    /**
     * @param array{email?:?string,url?:?string,body:string} $comment
     * @param array{emails?:array<string,true>,domains?:array<string,true>}|iterable<array{kind:string,value:string}> $rules
     */
    public static function matchesSpamRules(array $comment, iterable $rules): bool
    {
        $lookup = (is_array($rules) && isset($rules['emails'], $rules['domains']))
            ? $rules
            : self::buildSpamRuleLookup($rules);

        $email = self::normalizeSpamEmail($comment['email'] ?? null);
        if ($email !== null && isset($lookup['emails'][$email])) {
            return true;
        }
        if ($lookup['domains'] === []) {
            return false;
        }
        $urlDomain = self::extractRootDomain($comment['url'] ?? null);
        if ($urlDomain !== null && isset($lookup['domains'][$urlDomain])) {
            return true;
        }
        $body = (string) ($comment['body'] ?? '');
        foreach (self::extractDomainsFromText($body) as $bodyDomain) {
            if (isset($lookup['domains'][$bodyDomain])) {
                return true;
            }
        }
        foreach (array_keys($lookup['domains']) as $blockedDomain) {
            if (self::bodyContainsDomain($body, (string) $blockedDomain)) {
                return true;
            }
        }

        return false;
    }

    private static function isIgnoredHost(string $hostname): bool
    {
        return $hostname === ''
            || $hostname === 'localhost'
            || $hostname === '127.0.0.1'
            || $hostname === '::1'
            || $hostname === '0.0.0.0'
            || str_starts_with($hostname, '127.');
    }
}
