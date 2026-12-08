<?php

declare(strict_types=1);

namespace BlogStudio\Blog\Tests\Fixtures;

use BlogStudio\Blog\BlogHelper;
use BlogStudio\Blog\Storage\BlogUploadReaderInterface;

/**
 * Minimal local-filesystem upload reader/writer fixture for PHP SDK tests.
 */
final class LocalTestUploadStorage implements BlogUploadReaderInterface
{
    private const SAFE_NAME = '/\A[0-9a-f-]+\.(?:png|jpe?g|gif|webp)\z/i';

    private readonly string $dir;
    private readonly string $prefix;

    public function __construct(string $dir, string $urlPrefix = '/uploads')
    {
        $this->dir = rtrim($dir, "/\\");
        $prefix = '/' . trim($urlPrefix, '/');
        $this->prefix = $prefix === '/' ? '/uploads' : $prefix;
    }

    public function store(string $filename, string $bytes, string $contentType): array
    {
        if (!is_dir($this->dir) && !mkdir($this->dir, 0775, true) && !is_dir($this->dir)) {
            throw new \RuntimeException('Failed to create test uploads dir');
        }
        file_put_contents($this->dir . '/' . $filename, $bytes, LOCK_EX);

        return ['url' => $this->prefix . '/' . $filename];
    }

    public function load(string $filename): ?array
    {
        if (preg_match(self::SAFE_NAME, $filename) !== 1) {
            return null;
        }
        $path = $this->dir . '/' . $filename;
        if (!is_file($path)) {
            return null;
        }
        $bytes = file_get_contents($path);
        if (!is_string($bytes)) {
            return null;
        }

        return [
            'bytes' => $bytes,
            'contentType' => BlogHelper::imageMimeType($filename),
        ];
    }
}
