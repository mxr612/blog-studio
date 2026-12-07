<?php

declare(strict_types=1);

namespace BlogStudio\Blog;

/**
 * Typed HTTP error mapped directly into JSON error responses by BlogApiRouter.
 */
final class ApiHttpException extends \RuntimeException
{
    /** @param array<string,mixed>|null $data */
    public function __construct(
        public readonly int $statusCode,
        string $statusMessage,
        public readonly ?array $data = null,
    ) {
        parent::__construct($statusMessage, $statusCode);
    }
}
