<?php

declare(strict_types=1);

namespace BlogStudio\Blog\Storage;

/**
 * Storage contract for writing uploaded image assets (local disk, S3/R2, CDN, etc.).
 */
interface BlogUploadStorageInterface
{
    /**
     * Persist validated image bytes under `$filename` and return its public/relative URL.
     *
     * @return array{url:string}
     */
    public function store(string $filename, string $bytes, string $contentType): array;
}
