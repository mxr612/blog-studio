<?php

declare(strict_types=1);

namespace BlogStudio\Blog;

use BlogStudio\Blog\Storage\BlogStorageInterface;

/**
 * OpenAI-compatible AI summary and translation service matching Protocol v2.
 */
final class BlogAi
{
    public const DEFAULT_BASE_URL = 'https://api.openai.com/v1';
    public const DEFAULT_MODEL = 'gpt-4o-mini';
    public const DEFAULT_TIMEOUT_MS = 30_000;

    /** @var (callable(string, array<string,mixed>, string, int): array{status:int,body:string})|null */
    private $transport;

    /**
     * @param (callable(string, array<string,mixed>, string, int): array{status:int,body:string})|null $transport
     */
    public function __construct(
        private readonly BlogConfig $config,
        private readonly BlogStorageInterface $store,
        ?callable $transport = null,
    ) {
        $this->transport = $transport;
    }

    /**
     * @param (callable(string, array<string,mixed>, string, int): array{status:int,body:string})|null $transport
     */
    public function setTransport(?callable $transport): void
    {
        $this->transport = $transport;
    }

    public function isConfigured(): bool
    {
        if ($this->config->ai['apiKey'] === '' || $this->config->ai['model'] === '') {
            return false;
        }

        return $this->transport !== null || function_exists('curl_init');
    }

    /**
     * @return array{zh:string,en:string}
     */
    public function generateBilingualSummary(string $title, string $body, string $sourceLocale): array
    {
        if (!$this->isConfigured()) {
            throw new \RuntimeException('ai_not_configured');
        }
        $cfg = $this->config->ai;
        $cleanBody = CitationFrontmatter::strip($body);

        $payload = [
            'model' => $cfg['model'],
            'temperature' => 0.2,
            'response_format' => ['type' => 'json_object'],
            'messages' => [
                [
                    'role' => 'system',
                    'content' => 'Create concise summaries for a personal blog article. Return JSON with zh and en string fields. Do not add facts. Keep each summary to one or two sentences.',
                ],
                [
                    'role' => 'user',
                    'content' => json_encode([
                        'sourceLocale' => $sourceLocale,
                        'title' => $title,
                        'body' => $cleanBody,
                    ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                ],
            ],
        ];

        $content = $this->callChatCompletion($cfg, $payload);
        $decoded = self::decodeJsonObject($content);
        if (!is_string($decoded['zh'] ?? null) || !is_string($decoded['en'] ?? null)) {
            throw new \RuntimeException('ai_invalid_output');
        }

        return [
            'zh' => trim($decoded['zh']),
            'en' => trim($decoded['en']),
        ];
    }

    /**
     * @param array{title:string,summary:string,body:string} $input
     * @return array{title:string,summary:string,body:string}
     */
    public function translatePost(array $input, string $from, string $to): array
    {
        if (!$this->isConfigured()) {
            throw new \RuntimeException('ai_not_configured');
        }
        $cfg = $this->config->ai;
        $extracted = CitationFrontmatter::extract($input['body']);
        $cleanInputBody = $extracted['body'];

        $fromName = $from === 'zh' ? 'Chinese' : 'English';
        $toName = $to === 'zh' ? 'Chinese' : 'English';
        $isDeepSeek = str_contains(strtolower($cfg['baseUrl']), 'deepseek') || str_contains(strtolower($cfg['model']), 'deepseek');

        $payload = [
            'model' => $cfg['model'],
            'temperature' => 0.2,
            'max_tokens' => 16000,
            'response_format' => ['type' => 'json_object'],
            'messages' => [
                [
                    'role' => 'system',
                    'content' => "Translate {$fromName} article content into {$toName}. Return JSON with title, summary, and body. Preserve Markdown structure, code blocks, URLs, images, product names, Pandoc citation markers (such as [@key], [@a; @b, p. 12], [-@key]) verbatim without translating keys or altering brackets, and technical terms. Do not add facts.",
                ],
                [
                    'role' => 'user',
                    'content' => json_encode([
                        'title' => $input['title'],
                        'summary' => $input['summary'],
                        'body' => $cleanInputBody,
                    ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                ],
            ],
        ];
        if ($isDeepSeek) {
            $payload['thinking'] = ['type' => 'disabled'];
        }

        $content = $this->callChatCompletion($cfg, $payload);
        $decoded = self::decodeJsonObject($content);
        if (!is_string($decoded['title'] ?? null) || !is_string($decoded['summary'] ?? null) || !is_string($decoded['body'] ?? null)) {
            throw new \RuntimeException('ai_invalid_output');
        }

        $title = trim($decoded['title']);
        $summary = trim($decoded['summary']);
        $body = $decoded['body'];
        if (strlen($summary) > max(1200, (int) floor(strlen($cleanInputBody) * 0.35)) || trim($body) === trim($cleanInputBody)) {
            throw new \RuntimeException('ai_invalid_output');
        }
        $trimmedBody = ltrim($body, "\n");
        $finalBody = $extracted['frontmatter'] !== null
            ? ($trimmedBody !== '' ? $extracted['frontmatter'] . "\n\n" . $trimmedBody : $extracted['frontmatter'] . "\n")
            : $body;

        return [
            'title' => $title,
            'summary' => $summary,
            'body' => $finalBody,
        ];
    }

    public function runAutoEnrichment(string $postId, bool $regenerateSummary = false): void
    {
        if (!$this->isConfigured()) {
            return;
        }
        try {
            $post = $this->store->getPostById($postId);
            if ($post === null || !BlogHelper::isLivePostStatus((string) $post['status'])) {
                return;
            }
            $detected = BlogHelper::detectLocale((string) $post['title'], (string) $post['summary'], (string) $post['body']);
            $currentHash = BlogHelper::contentHash((string) $post['title'], (string) $post['summary'], (string) $post['body']);
            $enrichment = BlogHelper::needsAutoEnrichment(
                (string) $post['status'],
                (string) $post['title'],
                (string) $post['body'],
                (string) $post['summary'],
                $detected,
                $currentHash,
                is_array($post['translations'] ?? null) ? $post['translations'] : null,
                $regenerateSummary
            );
            if (!$enrichment['needsSummary'] && !$enrichment['needsTranslation']) {
                return;
            }

            $generatedSummaries = null;
            if ($enrichment['needsSummary']) {
                try {
                    $generatedSummaries = $this->generateBilingualSummary((string) $post['title'], (string) $post['body'], $detected);
                } catch (\Throwable $e) {
                    error_log("[auto-summary] post={$postId} failed: " . $e->getMessage());
                }
            }

            $workingSummary = $generatedSummaries !== null ? $generatedSummaries[$detected] : (string) $post['summary'];
            $target = BlogHelper::targetLocale($detected);
            $translated = null;
            if ($enrichment['needsTranslation']) {
                try {
                    $translated = $this->translatePost(
                        ['title' => (string) $post['title'], 'summary' => $workingSummary, 'body' => (string) $post['body']],
                        $detected,
                        $target
                    );
                } catch (\Throwable $e) {
                    error_log("[auto-translate] post={$postId} failed: " . $e->getMessage());
                }
            }

            if ($generatedSummaries === null && $translated === null) {
                return;
            }

            $latest = $this->store->getPostById($postId);
            if ($latest === null || !BlogHelper::isLivePostStatus((string) $latest['status'])) {
                return;
            }
            if ($latest['title'] !== $post['title'] || $latest['body'] !== $post['body'] || $latest['summary'] !== $post['summary']) {
                return;
            }

            $now = BlogHelper::nowIso();
            if ($generatedSummaries !== null) {
                $merged = BlogHelper::applyBilingualSummaries(
                    is_array($latest['translations'] ?? null) ? $latest['translations'] : null,
                    (string) $latest['title'],
                    (string) $latest['summary'],
                    (string) $latest['body'],
                    $generatedSummaries,
                    $now
                );
                $finalLocale = $merged['sourceLocale'];
                $finalSummary = $merged['sourceSummary'];
                $finalHash = $merged['sourceHash'];
                $finalTranslations = $merged['translations'];
            } else {
                $author = BlogHelper::prepareAuthorTranslations(
                    is_array($latest['translations'] ?? null) ? $latest['translations'] : null,
                    (string) $latest['title'],
                    (string) $latest['summary'],
                    (string) $latest['body'],
                    $now
                );
                $finalLocale = $author['sourceLocale'];
                $finalSummary = (string) $latest['summary'];
                $finalHash = $author['sourceHash'];
                $finalTranslations = $author['translations'];
            }

            if ($translated !== null) {
                $targetLocale = BlogHelper::targetLocale($finalLocale);
                $targetSummary = (string) ($generatedSummaries[$targetLocale] ?? $translated['summary']);
                $targetEntry = [
                    'title' => $translated['title'],
                    'summary' => $targetSummary,
                    'body' => $translated['body'],
                    'source' => 'ai',
                    'status' => 'ready',
                    'contentHash' => $finalHash,
                    'updatedAt' => $now,
                ];
                if (trim($targetSummary) !== '') {
                    $targetEntry['summarySource'] = 'ai';
                }
                $finalTranslations[$targetLocale] = $targetEntry;
            }

            $this->store->updateEnrichment($postId, $finalLocale, $finalSummary, $finalTranslations, $now, $now);
        } catch (\Throwable $e) {
            error_log("[auto-enrich] post={$postId} failed: " . $e->getMessage());
        }
    }

    /**
     * @param array{apiKey:string,baseUrl:string,model:string,timeoutMs:int} $cfg
     * @param array<string,mixed> $payload
     */
    private function callChatCompletion(array $cfg, array $payload): string
    {
        $url = $cfg['baseUrl'] . '/chat/completions';
        if ($this->transport !== null) {
            $resp = ($this->transport)($url, $payload, $cfg['apiKey'], $cfg['timeoutMs']);
        } else {
            $resp = self::curlPost($url, $payload, $cfg['apiKey'], $cfg['timeoutMs']);
        }

        if ($resp['status'] < 200 || $resp['status'] >= 300) {
            throw new \RuntimeException('ai_http_' . $resp['status']);
        }
        $data = json_decode($resp['body'], true);
        $content = is_array($data) ? ($data['choices'][0]['message']['content'] ?? null) : null;
        if (!is_string($content) || trim($content) === '') {
            throw new \RuntimeException('ai_empty_response');
        }

        return $content;
    }

    /**
     * @param array<string,mixed> $payload
     * @return array{status:int,body:string}
     */
    private static function curlPost(string $url, array $payload, string $apiKey, int $timeoutMs): array
    {
        $ch = curl_init($url);
        if ($ch === false) {
            throw new \RuntimeException('ai_curl_init_failed');
        }
        $bodyJson = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER => [
                'Authorization: Bearer ' . $apiKey,
                'Content-Type: application/json',
            ],
            CURLOPT_POSTFIELDS => $bodyJson !== false ? $bodyJson : '{}',
            CURLOPT_CONNECTTIMEOUT_MS => min(10_000, $timeoutMs),
            CURLOPT_TIMEOUT_MS => $timeoutMs,
        ]);
        $raw = curl_exec($ch);
        $errno = curl_errno($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        if (!is_string($raw)) {
            if ($errno === CURLE_OPERATION_TIMEDOUT) {
                throw new \RuntimeException('ai_timeout');
            }
            throw new \RuntimeException('ai_network_error');
        }

        return ['status' => $status, 'body' => $raw];
    }

    /**
     * @return array<string,mixed>
     */
    private static function decodeJsonObject(string $raw): array
    {
        $trimmed = trim($raw);
        if (preg_match('/\A```(?:json)?\s*\n([\s\S]*?)\n```\z/i', $trimmed, $m) === 1) {
            $trimmed = trim($m[1]);
        }
        $decoded = json_decode($trimmed, true);
        if (!is_array($decoded)) {
            throw new \RuntimeException('ai_invalid_output');
        }

        return $decoded;
    }
}
