<?php

declare(strict_types=1);

namespace BlogStudio\Blog\Storage;

/**
 * Optional extension for upload backends that proxy/serve stored image bytes directly via PHP.
 * Object-storage adapters returning external S3/CDN URLs only need BlogUploadStorageInterface.
 */
interface BlogUploadReaderInterface extends BlogUploadStorageInterface
{
    /**
     * Load previously uploaded image bytes by filename, or null when missing.
     *
     * @return array{bytes:string,contentType:string}|null
     */
    public function load(string $filename): ?array;
}
