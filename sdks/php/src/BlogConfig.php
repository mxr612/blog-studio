<?php

declare(strict_types=1);

namespace BlogStudio\Blog;

/**
 * Configuration DTO for the Blog Studio PHP SDK.
 */
final class BlogConfig
{
    /** @var array{posts:bool,comments:bool,links:bool} */
    public readonly array $features;

    /** @var list<string> */
    public readonly array $domains;

    /** @var array{apiKey:string,baseUrl:string,model:string,timeoutMs:int} */
    public readonly array $ai;

    /** @var array<string,mixed> */
    public readonly array $cliVersionMeta;

    /**
     * @param array{posts?:bool,comments?:bool,links?:bool} $features
     * @param list<string> $domains
     * @param array{apiKey?:string,baseUrl?:string,model?:string,timeoutMs?:int} $ai
     * @param array<string,mixed> $cliVersionMeta
     */
    public function __construct(
        public readonly string $sqlitePath = ':memory:',
        public readonly ?string $uploadDir = null,
        public readonly string $uploadUrlPrefix = '/uploads',
        public readonly string $siteKey = 'default',
        public readonly string $siteUrl = '',
        public readonly string $siteTitle = 'Blog',
        public readonly string $siteDescription = '',
        array $features = [],
        public readonly string $headerPrefix = 'X-Blog-Studio',
        public readonly bool $emitLegacyHeaders = true,
        public readonly string $apiToken = '',
        public readonly string $adminUsername = 'admin',
        public readonly string $adminPassword = '',
        public readonly string $adminPasswordHash = '',
        public readonly string $sessionSecret = '',
        public readonly int $powMaxNumber = 150_000,
        public readonly int $powTtlMs = 300_000,
        array $domains = [],
        array $ai = [],
        array $cliVersionMeta = [],
    ) {
        $this->features = [
            'posts' => (bool) ($features['posts'] ?? true),
            'comments' => (bool) ($features['comments'] ?? true),
            'links' => (bool) ($features['links'] ?? true),
        ];
        $this->domains = array_values(array_filter(array_map('strval', $domains), static fn(string $d): bool => trim($d) !== ''));
        $baseUrl = rtrim(trim((string) ($ai['baseUrl'] ?? '')), '/');
        $model = trim((string) ($ai['model'] ?? ''));
        $timeout = (int) ($ai['timeoutMs'] ?? BlogAi::DEFAULT_TIMEOUT_MS);
        $this->ai = [
            'apiKey' => trim((string) ($ai['apiKey'] ?? '')),
            'baseUrl' => $baseUrl !== '' ? $baseUrl : BlogAi::DEFAULT_BASE_URL,
            'model' => $model !== '' ? $model : BlogAi::DEFAULT_MODEL,
            'timeoutMs' => $timeout > 0 ? $timeout : BlogAi::DEFAULT_TIMEOUT_MS,
        ];
        $this->cliVersionMeta = $cliVersionMeta;
    }

    /**
     * Build a BlogConfig from an associative array or environment-friendly structure.
     *
     * @param array<string,mixed> $options
     */
    public static function fromArray(array $options): self
    {
        return new self(
            sqlitePath: (string) ($options['sqlitePath'] ?? $options['sqlite_path'] ?? ':memory:'),
            uploadDir: isset($options['uploadDir']) ? (string) $options['uploadDir'] : (isset($options['upload_dir']) ? (string) $options['upload_dir'] : null),
            uploadUrlPrefix: (string) ($options['uploadUrlPrefix'] ?? $options['upload_url_prefix'] ?? '/uploads'),
            siteKey: (string) ($options['siteKey'] ?? $options['site_key'] ?? 'default'),
            siteUrl: (string) ($options['siteUrl'] ?? $options['site_url'] ?? ''),
            siteTitle: (string) ($options['siteTitle'] ?? $options['site_title'] ?? 'Blog'),
            siteDescription: (string) ($options['siteDescription'] ?? $options['site_description'] ?? ''),
            features: is_array($options['features'] ?? null) ? $options['features'] : [],
            headerPrefix: (string) ($options['headerPrefix'] ?? $options['header_prefix'] ?? 'X-Blog-Studio'),
            emitLegacyHeaders: (bool) ($options['emitLegacyHeaders'] ?? $options['emit_legacy_headers'] ?? true),
            apiToken: (string) ($options['apiToken'] ?? $options['api_token'] ?? ''),
            adminUsername: (string) ($options['adminUsername'] ?? $options['admin_username'] ?? 'admin'),
            adminPassword: (string) ($options['adminPassword'] ?? $options['admin_password'] ?? ''),
            adminPasswordHash: (string) ($options['adminPasswordHash'] ?? $options['admin_password_hash'] ?? ''),
            sessionSecret: (string) ($options['sessionSecret'] ?? $options['session_secret'] ?? ''),
            powMaxNumber: (int) ($options['powMaxNumber'] ?? $options['pow_max_number'] ?? 150_000),
            powTtlMs: (int) ($options['powTtlMs'] ?? $options['pow_ttl_ms'] ?? 300_000),
            domains: is_array($options['domains'] ?? null) ? $options['domains'] : [],
            ai: is_array($options['ai'] ?? null) ? $options['ai'] : [],
            cliVersionMeta: is_array($options['cliVersionMeta'] ?? null) ? $options['cliVersionMeta'] : [],
        );
    }

    public function hasFeature(string $feature): bool
    {
        return $this->features[$feature] ?? true;
    }

    /**
     * Collect own domain hints from siteUrl + configured domains (for comment spam domain exclusion).
     *
     * @return list<string>
     */
    public function ownDomainHints(): array
    {
        $hints = $this->domains;
        if ($this->siteUrl !== '') {
            $host = parse_url($this->siteUrl, PHP_URL_HOST);
            if (is_string($host) && trim($host) !== '') {
                $hints[] = trim($host);
            }
        }

        return array_values(array_unique($hints));
    }
}
