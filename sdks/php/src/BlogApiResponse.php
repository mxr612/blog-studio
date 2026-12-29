<?php

declare(strict_types=1);

namespace BlogStudio\Blog;

use Closure;

/**
 * Buffered HTTP response returned by BlogApiRouter so tests and FastCGI SAPI share one path.
 */
final class BlogApiResponse
{
    /**
     * @param array<string,string> $headers
     * @param (Closure():void)|null $afterSend
     */
    public function __construct(
        public readonly int $status,
        public readonly array $headers,
        public readonly string $body,
        public readonly ?Closure $afterSend = null,
    ) {}

    /**
     * Emit HTTP status, headers, and body under standard PHP SAPI / php-fpm.
     */
    public function emit(): void
    {
        $isNoBodyStatus = $this->status === 304 || $this->status === 204;
        if (!headers_sent()) {
            http_response_code($this->status);
            $hasContentLength = false;
            foreach ($this->headers as $name => $value) {
                if (strcasecmp($name, 'Content-Length') === 0) {
                    if ($isNoBodyStatus) {
                        continue;
                    }
                    $hasContentLength = true;
                }
                header($name . ': ' . $value, true);
            }
            if (!$hasContentLength && !$isNoBodyStatus) {
                header('Content-Length: ' . strlen($this->body), true);
            }
        }
        if (!$isNoBodyStatus) {
            echo $this->body;
        }

        if ($this->afterSend !== null) {
            if (PHP_SAPI !== 'cli') {
                @ignore_user_abort(true);
                if (function_exists('fastcgi_finish_request')) {
                    @fastcgi_finish_request();
                } else {
                    while (ob_get_level() > 0) {
                        @ob_end_flush();
                    }
                    @flush();
                }
            }
            try {
                ($this->afterSend)();
            } catch (\Throwable $e) {
                error_log('[blog-api] afterSend error: ' . $e->getMessage());
            }
        }
    }
}
