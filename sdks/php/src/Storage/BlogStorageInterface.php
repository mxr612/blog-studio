<?php

declare(strict_types=1);

namespace BlogStudio\Blog\Storage;

/**
 * Storage contract for Protocol v2 posts, comments, spam rules, friend links, and metadata.
 */
interface BlogStorageInterface
{
    public function getMeta(string $key): ?string;

    public function setMetaIfMissing(string $key, string $value): string;

    /**
     * @return list<array<string,mixed>>
     */
    public function listAdminPosts(): array;

    /**
     * @return array<string,mixed>|null
     */
    public function getPostById(string $id): ?array;

    /**
     * @param array<string,mixed> $data
     * @return array<string,mixed>
     */
    public function createPost(array $data): array;

    /**
     * @param array<string,mixed> $data
     * @return array<string,mixed>|null
     */
    public function updatePost(string $id, array $data): ?array;

    /**
     * @return array{ok:true,id:string,status:string,updatedAt:string}|null
     */
    public function archivePost(string $id): ?array;

    /**
     * @param array<string,mixed>|null $draft
     * @return array<string,mixed>|null
     */
    public function savePostDraft(string $id, ?array $draft, string $contentUpdatedAt): ?array;

    /**
     * @return array<string,mixed>|null
     */
    public function discardPostDraft(string $id): ?array;

    /**
     * @param array<string,mixed> $translations
     * @return array<string,mixed>|null
     */
    public function updateEnrichment(
        string $id,
        string $sourceLocale,
        ?string $summary,
        array $translations,
        string $contentUpdatedAt,
        ?string $updatedAt = null,
    ): ?array;

    /**
     * @return list<array<string,mixed>>
     */
    public function listPublishedPosts(?string $locale = null, ?string $nowIso = null): array;

    /**
     * @return array<string,mixed>|null
     */
    public function findPublicPost(string $identifier, bool $includeScheduled = false, ?string $nowIso = null): ?array;

    /**
     * @return list<array<string,mixed>>
     */
    public function listPublicComments(string $postId): array;

    /**
     * @param array<string,mixed> $data
     */
    public function createComment(array $data): string;

    /**
     * @return array<string,mixed>|null
     */
    public function getCommentById(string $id): ?array;

    public function updateCommentStatus(string $id, string $status): bool;

    /**
     * @return array{items:list<array<string,mixed>>,mode:string,pendingCount:int,page:int,pageSize:int,total:int,totalPages:int,labels:list<?string>}
     */
    public function listAdminComments(int $requestedPage = 1, ?string $rawStatus = null): array;

    /**
     * @return list<array<string,mixed>>
     */
    public function listSpamRules(): array;

    /**
     * @param list<array{kind:string,value:string,key:string}> $rules
     * @return list<array<string,mixed>>
     */
    public function upsertSpamRules(array $rules): array;

    public function deleteSpamRule(string $id): bool;

    /**
     * @param iterable<array{kind:string,value:string}> $rules
     */
    public function sweepMatchingComments(iterable $rules, ?string $excludeCommentId = null): int;

    /**
     * @return list<array<string,mixed>>
     */
    public function listAdminLinks(): array;

    /**
     * @return list<array<string,mixed>>
     */
    public function listPublicLinks(): array;

    /**
     * @param array{name:string,url:string,description:?string,image:?string,sort:int,isActive:bool} $input
     * @return array<string,mixed>
     */
    public function createLink(array $input): array;

    /**
     * @param array{name:string,url:string,description:?string,image:?string,sort:int,isActive:bool} $input
     * @return array<string,mixed>|null
     */
    public function updateLink(string $id, array $input): ?array;

    public function deleteLink(string $id): bool;
}
