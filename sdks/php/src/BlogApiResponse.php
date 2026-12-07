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
        if (!headers_sent()) {
            http_response_code($this->status);
            foreach ($this->headers as $name => $value) {
                header($name . ': ' . $value, true);
            }
        }
        echo $this->body;

        if ($this->afterSend !== null) {
            if (function_exists('fastcgi_finish_request')) {
                @fastcgi_finish_request();
            }
            ($this->afterSend)();
        }
    }
}
