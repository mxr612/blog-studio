<?php

declare(strict_types=1);

namespace BlogStudio\Blog\Tests\Fixtures;

use BlogStudio\Blog\ApiHttpException;
use BlogStudio\Blog\BlogHelper;
use BlogStudio\Blog\CommentSpam;
use BlogStudio\Blog\PostUrl;
use BlogStudio\Blog\Storage\BlogStorageInterface;

/**
 * Flock-synchronized JSON-file storage fixture (zero PDO / zero SQLite) for PHP unit tests and live `php -S` conformance tests.
 */
final class JsonFileBlogStore implements BlogStorageInterface
{
    public function __construct(
        private readonly string $filePath,
    ) {
        $dir = dirname($filePath);
        if ($dir !== '' && $dir !== '.' && !is_dir($dir)) {
            mkdir($dir, 0775, true);
        }
    }

    public function getMeta(string $key): ?string
    {
        return $this->readState()['meta'][$key] ?? null;
    }

    public function setMetaIfMissing(string $key, string $value): string
    {
        return $this->withStateLock(static function (array &$state) use ($key, $value): string {
            if (isset($state['meta'][$key]) && $state['meta'][$key] !== '') {
                return (string) $state['meta'][$key];
            }
            $state['meta'][$key] = $value;

            return $value;
        });
    }

    public function hitRateLimit(string $bucket, int $windowMs, int $max, ?int $nowMs = null): bool
    {
        $now = $nowMs ?? (int) round(microtime(true) * 1000);
        $cutoff = $now - $windowMs;

        return $this->withStateLock(static function (array &$state) use ($bucket, $cutoff, $max, $now): bool {
            $timestamps = array_values(array_filter(
                (array) ($state['rateLimits'][$bucket] ?? []),
                static fn(mixed $ts): bool => (int) $ts >= $cutoff
            ));
            if (count($timestamps) >= $max) {
                $state['rateLimits'][$bucket] = $timestamps;

                return false;
            }
            $timestamps[] = $now;
            $state['rateLimits'][$bucket] = $timestamps;

            return true;
        });
    }

    public function clearRateLimit(string $bucket): void
    {
        $this->withStateLock(static function (array &$state) use ($bucket): void {
            unset($state['rateLimits'][$bucket]);
        });
    }

    public function listAdminPosts(): array
    {
        $posts = array_values($this->readState()['posts']);
        usort($posts, static function (array $a, array $b): int {
            $cmp = strcmp((string) ($b['updatedAt'] ?? ''), (string) ($a['updatedAt'] ?? ''));

            return $cmp !== 0 ? $cmp : strcmp((string) ($b['id'] ?? ''), (string) ($a['id'] ?? ''));
        });

        return $posts;
    }

    public function getPostById(string $id): ?array
    {
        $state = $this->readState();

        return $state['posts'][$id] ?? null;
    }

    public function createPost(array $data): array
    {
        return $this->withStateLock(static function (array &$state) use ($data): array {
            $id = isset($data['id']) && is_string($data['id']) && PostUrl::isObjectId($data['id'])
                ? strtolower($data['id'])
                : PostUrl::generateObjectId();
            $slug = (string) ($data['slug'] ?? PostUrl::resolvePostSlug(null, (string) ($data['status'] ?? 'draft'), (string) ($data['title'] ?? '')));
            foreach ($state['posts'] as $existing) {
                if (($existing['slug'] ?? '') === $slug) {
                    throw new ApiHttpException(409, 'duplicate post slug');
                }
            }
            $now = (string) ($data['now'] ?? BlogHelper::nowIso());
            $post = [
                'id' => $id,
                'slug' => $slug,
                'title' => (string) ($data['title'] ?? ''),
                'summary' => (string) ($data['summary'] ?? ''),
                'body' => (string) ($data['body'] ?? ''),
                'sourceLocale' => $data['sourceLocale'] ?? null,
                'translations' => is_array($data['translations'] ?? null) && $data['translations'] !== [] ? $data['translations'] : null,
                'draft' => is_array($data['draft'] ?? null) && $data['draft'] !== [] ? $data['draft'] : null,
                'status' => (string) ($data['status'] ?? 'draft'),
                'excludeFromRss' => !empty($data['excludeFromRss']),
                'tags' => BlogHelper::normalizeTags($data['tags'] ?? []),
                'publishedAt' => isset($data['publishedAt']) && is_string($data['publishedAt']) && $data['publishedAt'] !== '' ? $data['publishedAt'] : null,
                'createdAt' => (string) ($data['createdAt'] ?? $now),
                'updatedAt' => (string) ($data['updatedAt'] ?? $now),
                'contentUpdatedAt' => (string) ($data['contentUpdatedAt'] ?? $now),
            ];
            $state['posts'][$id] = $post;

            return $post;
        });
    }

    public function updatePost(string $id, array $data): ?array
    {
        return $this->withStateLock(static function (array &$state) use ($id, $data): ?array {
            $existing = $state['posts'][$id] ?? null;
            if ($existing === null) {
                return null;
            }
            $slug = (string) ($data['slug'] ?? $existing['slug']);
            foreach ($state['posts'] as $otherId => $other) {
                if ($otherId !== $id && ($other['slug'] ?? '') === $slug) {
                    throw new ApiHttpException(409, 'duplicate post slug');
                }
            }
            $updated = [
                'id' => $id,
                'slug' => $slug,
                'title' => (string) ($data['title'] ?? ''),
                'summary' => (string) ($data['summary'] ?? ''),
                'body' => (string) ($data['body'] ?? ''),
                'sourceLocale' => $data['sourceLocale'] ?? null,
                'translations' => is_array($data['translations'] ?? null) && $data['translations'] !== [] ? $data['translations'] : null,
                'draft' => null,
                'status' => (string) ($data['status'] ?? 'draft'),
                'excludeFromRss' => !empty($data['excludeFromRss']),
                'tags' => BlogHelper::normalizeTags($data['tags'] ?? []),
                'publishedAt' => $data['publishedAt'] ?? null,
                'createdAt' => (string) ($existing['createdAt'] ?? BlogHelper::nowIso()),
                'updatedAt' => (string) ($data['updatedAt'] ?? BlogHelper::nowIso()),
                'contentUpdatedAt' => (string) ($data['contentUpdatedAt'] ?? BlogHelper::nowIso()),
            ];
            $state['posts'][$id] = $updated;

            return $updated;
        });
    }

    public function archivePost(string $id): ?array
    {
        return $this->withStateLock(static function (array &$state) use ($id): ?array {
            if (!isset($state['posts'][$id])) {
                return null;
            }
            $updatedAt = BlogHelper::nowIso();
            $state['posts'][$id]['status'] = 'archived';
            $state['posts'][$id]['publishedAt'] = null;
            $state['posts'][$id]['draft'] = null;
            $state['posts'][$id]['updatedAt'] = $updatedAt;

            return ['ok' => true, 'id' => $id, 'status' => 'archived', 'updatedAt' => $updatedAt];
        });
    }

    public function savePostDraft(string $id, ?array $draft, string $contentUpdatedAt): ?array
    {
        return $this->withStateLock(static function (array &$state) use ($id, $draft, $contentUpdatedAt): ?array {
            if (!isset($state['posts'][$id])) {
                return null;
            }
            $state['posts'][$id]['draft'] = is_array($draft) && $draft !== [] ? $draft : null;
            $state['posts'][$id]['updatedAt'] = BlogHelper::nowIso();
            $state['posts'][$id]['contentUpdatedAt'] = $contentUpdatedAt;

            return $state['posts'][$id];
        });
    }

    public function discardPostDraft(string $id): ?array
    {
        return $this->withStateLock(static function (array &$state) use ($id): ?array {
            if (!isset($state['posts'][$id])) {
                return null;
            }
            $state['posts'][$id]['draft'] = null;
            $state['posts'][$id]['updatedAt'] = BlogHelper::nowIso();

            return $state['posts'][$id];
        });
    }

    public function updateEnrichment(
        string $id,
        string $sourceLocale,
        ?string $summary,
        array $translations,
        string $contentUpdatedAt,
        ?string $updatedAt = null,
    ): ?array {
        return $this->withStateLock(static function (array &$state) use ($id, $sourceLocale, $summary, $translations, $contentUpdatedAt, $updatedAt): ?array {
            if (!isset($state['posts'][$id])) {
                return null;
            }
            $state['posts'][$id]['sourceLocale'] = $sourceLocale;
            $state['posts'][$id]['translations'] = $translations !== [] ? $translations : null;
            $state['posts'][$id]['contentUpdatedAt'] = $contentUpdatedAt;
            if ($summary !== null) {
                $state['posts'][$id]['summary'] = $summary;
            }
            if ($updatedAt !== null && $updatedAt !== '') {
                $state['posts'][$id]['updatedAt'] = $updatedAt;
            }

            return $state['posts'][$id];
        });
    }

    public function listPublishedPosts(?string $locale = null, ?string $nowIso = null): array
    {
        $now = $nowIso ?? BlogHelper::nowIso();
        $list = [];
        foreach ($this->readState()['posts'] as $post) {
            if (($post['status'] ?? '') !== 'published') {
                continue;
            }
            $pub = $post['publishedAt'] ?? null;
            if (!is_string($pub) || $pub === '' || $pub > $now) {
                continue;
            }
            $list[] = $locale !== null ? BlogHelper::localizePost($post, BlogHelper::toApiLocale($locale)) : $post;
        }
        usort($list, static function (array $a, array $b): int {
            $cmp = strcmp((string) ($b['publishedAt'] ?? ''), (string) ($a['publishedAt'] ?? ''));

            return $cmp !== 0 ? $cmp : strcmp((string) ($b['id'] ?? ''), (string) ($a['id'] ?? ''));
        });

        return $list;
    }

    public function findPublicPost(string $identifier, bool $includeScheduled = false, ?string $nowIso = null): ?array
    {
        $identifier = trim($identifier);
        if ($identifier === '') {
            return null;
        }
        $prefix = explode('-', $identifier, 2)[0];
        $decodedId = PostUrl::decodePostId($prefix);
        $now = $nowIso ?? BlogHelper::nowIso();

        foreach ($this->readState()['posts'] as $post) {
            $matched = $decodedId !== null ? ($post['id'] ?? '') === $decodedId : ($post['slug'] ?? '') === $identifier;
            if (!$matched) {
                continue;
            }
            if (!BlogHelper::isLivePostStatus((string) ($post['status'] ?? ''))) {
                return null;
            }
            if (!$includeScheduled) {
                $pub = $post['publishedAt'] ?? null;
                if (!is_string($pub) || $pub === '' || $pub > $now) {
                    return null;
                }
            }

            return $post;
        }

        return null;
    }

    public function listPublicComments(string $postId): array
    {
        $out = [];
        foreach ($this->readState()['comments'] as $c) {
            if (($c['postId'] ?? '') !== $postId) {
                continue;
            }
            $status = (string) ($c['status'] ?? '');
            if ($status !== 'approved' && $status !== 'pending') {
                continue;
            }
            $out[] = [
                'id' => (string) $c['id'],
                'author' => ($c['author'] ?? '') !== '' ? (string) $c['author'] : 'Anonymous',
                'url' => ($c['url'] ?? null) !== null && $c['url'] !== '' ? (string) $c['url'] : null,
                'body' => (string) $c['body'],
                'createdAt' => (string) $c['createdAt'],
                'parentId' => ($c['parentId'] ?? null) !== null && $c['parentId'] !== '' ? (string) $c['parentId'] : null,
            ];
        }
        usort($out, static fn(array $a, array $b): int => strcmp($a['createdAt'], $b['createdAt']) ?: strcmp($a['id'], $b['id']));

        return $out;
    }

    public function createComment(array $data): string
    {
        return $this->withStateLock(static function (array &$state) use ($data): string {
            $id = PostUrl::generateObjectId();
            $state['comments'][$id] = [
                'id' => $id,
                'postId' => (string) $data['postId'],
                'post_id' => (string) $data['postId'],
                'author' => $data['author'] ?? null,
                'email' => $data['email'] ?? null,
                'url' => $data['url'] ?? null,
                'body' => (string) $data['body'],
                'status' => (string) ($data['status'] ?? 'pending'),
                'parentId' => $data['parentId'] ?? null,
                'createdAt' => (string) ($data['createdAt'] ?? BlogHelper::nowIso()),
            ];

            return $id;
        });
    }

    public function getCommentById(string $id): ?array
    {
        return $this->readState()['comments'][$id] ?? null;
    }

    public function updateCommentStatus(string $id, string $status): bool
    {
        return $this->withStateLock(static function (array &$state) use ($id, $status): bool {
            if (!isset($state['comments'][$id])) {
                return false;
            }
            $state['comments'][$id]['status'] = $status;

            return true;
        });
    }

    public function listAdminComments(int $requestedPage = 1, ?string $rawStatus = null): array
    {
        $state = $this->readState();
        $page = max(1, $requestedPage);
        $pageSize = 20;

        $allComments = array_values($state['comments']);
        $pendingCount = count(array_filter($allComments, static fn(array $c): bool => ($c['status'] ?? '') === 'pending'));

        $trimmed = trim((string) ($rawStatus ?? ''));
        $statuses = null;
        $statusDescFirst = false;
        if ($trimmed === '') {
            if ($pendingCount > 0) {
                $statuses = ['pending'];
                $mode = 'pending';
            } else {
                $statuses = ['approved'];
                $mode = 'all';
            }
        } elseif ($trimmed === 'all') {
            $mode = 'all';
        } else {
            $picked = [];
            foreach (explode(',', $trimmed) as $part) {
                $t = trim($part);
                if (in_array($t, ['pending', 'approved', 'rejected', 'spam'], true) && !in_array($t, $picked, true)) {
                    $picked[] = $t;
                }
            }
            if ($picked === []) {
                $mode = 'all';
            } else {
                $statuses = $picked;
                $mode = count($picked) === 1 && $picked[0] === 'pending' ? 'pending' : 'all';
                $statusDescFirst = count($picked) === 2 && in_array('pending', $picked, true) && in_array('approved', $picked, true);
            }
        }

        $filtered = $statuses === null
            ? $allComments
            : array_values(array_filter($allComments, static fn(array $c): bool => in_array((string) ($c['status'] ?? ''), $statuses, true)));

        usort($filtered, static function (array $a, array $b) use ($statusDescFirst): int {
            if ($statusDescFirst) {
                $sCmp = strcmp((string) $b['status'], (string) $a['status']);
                if ($sCmp !== 0) {
                    return $sCmp;
                }
            }
            $cCmp = strcmp((string) $b['createdAt'], (string) $a['createdAt']);

            return $cCmp !== 0 ? $cCmp : strcmp((string) $b['id'], (string) $a['id']);
        });

        $total = count($filtered);
        $totalPages = max(1, (int) ceil($total / $pageSize));
        $slice = array_slice($filtered, ($page - 1) * $pageSize, $pageSize);

        $items = array_map(static function (array $c) use ($state): array {
            $post = $state['posts'][$c['postId']] ?? null;

            return [
                'id' => (string) $c['id'],
                'author' => $c['author'],
                'email' => $c['email'],
                'url' => $c['url'],
                'body' => (string) $c['body'],
                'status' => (string) $c['status'],
                'parentId' => ($c['parentId'] ?? null) !== null && $c['parentId'] !== '' ? (string) $c['parentId'] : null,
                'createdAt' => (string) $c['createdAt'],
                'post' => $post !== null
                    ? ['id' => (string) $post['id'], 'title' => (string) $post['title'], 'slug' => (string) $post['slug']]
                    : null,
            ];
        }, $slice);

        $labels = [];
        for ($i = 0; $i < $totalPages; $i++) {
            $rawDate = $filtered[$i * $pageSize]['createdAt'] ?? null;
            $dt = is_string($rawDate) ? BlogHelper::parseDateTime($rawDate) : null;
            $labels[] = $dt !== null ? substr($dt->format('Y'), -2) . '/' . $dt->format('m') : null;
        }

        return [
            'items' => $items,
            'mode' => $mode,
            'pendingCount' => $pendingCount,
            'page' => $page,
            'pageSize' => $pageSize,
            'total' => $total,
            'totalPages' => $totalPages,
            'labels' => $labels,
        ];
    }

    public function listSpamRules(): array
    {
        $rules = array_values($this->readState()['spamRules']);
        usort($rules, static fn(array $a, array $b): int => strcmp((string) $b['createdAt'], (string) $a['createdAt']));

        return $rules;
    }

    public function upsertSpamRules(array $rules): array
    {
        if ($rules === []) {
            return [];
        }

        return $this->withStateLock(static function (array &$state) use ($rules): array {
            $now = BlogHelper::nowIso();
            $added = [];
            foreach ($rules as $rule) {
                $exists = false;
                foreach ($state['spamRules'] as $existing) {
                    if (($existing['key'] ?? '') === $rule['key']) {
                        $exists = true;
                        break;
                    }
                }
                if ($exists) {
                    continue;
                }
                $id = PostUrl::generateObjectId();
                $entry = [
                    'id' => $id,
                    'kind' => $rule['kind'],
                    'value' => $rule['value'],
                    'key' => $rule['key'],
                    'createdAt' => $now,
                ];
                $state['spamRules'][$id] = $entry;
                $added[] = $entry;
            }

            return $added;
        });
    }

    public function deleteSpamRule(string $id): bool
    {
        return $this->withStateLock(static function (array &$state) use ($id): bool {
            if (!isset($state['spamRules'][$id])) {
                return false;
            }
            unset($state['spamRules'][$id]);

            return true;
        });
    }

    public function sweepMatchingComments(iterable $rules, ?string $excludeCommentId = null): int
    {
        $lookup = CommentSpam::buildSpamRuleLookup($rules);
        if ($lookup['emails'] === [] && $lookup['domains'] === []) {
            return 0;
        }

        return $this->withStateLock(static function (array &$state) use ($lookup, $excludeCommentId): int {
            $count = 0;
            foreach ($state['comments'] as $id => &$comment) {
                if ($excludeCommentId !== null && $excludeCommentId === $id) {
                    continue;
                }
                $status = (string) ($comment['status'] ?? '');
                if ($status !== 'pending' && $status !== 'rejected') {
                    continue;
                }
                if (CommentSpam::matchesSpamRules($comment, $lookup)) {
                    $comment['status'] = 'spam';
                    $count++;
                }
            }
            unset($comment);

            return $count;
        });
    }

    public function listAdminLinks(): array
    {
        $links = array_values($this->readState()['links']);
        usort($links, static fn(array $a, array $b): int => ((int) $a['sort'] <=> (int) $b['sort']) ?: strcmp((string) $a['name'], (string) $b['name']));

        return $links;
    }

    public function listPublicLinks(): array
    {
        $links = array_values(array_filter(
            $this->readState()['links'],
            static fn(array $l): bool => (bool) ($l['isActive'] ?? false)
        ));
        usort($links, static fn(array $a, array $b): int => ((int) $a['sort'] <=> (int) $b['sort']) ?: strcmp((string) $a['name'], (string) $b['name']));

        return $links;
    }

    public function createLink(array $input): array
    {
        return $this->withStateLock(static function (array &$state) use ($input): array {
            foreach ($state['links'] as $existing) {
                if (($existing['url'] ?? '') === $input['url']) {
                    throw new ApiHttpException(409, 'link url already exists');
                }
            }
            $id = PostUrl::generateObjectId();
            $now = BlogHelper::nowIso();
            $link = [
                'id' => $id,
                'name' => $input['name'],
                'url' => $input['url'],
                'description' => $input['description'],
                'image' => $input['image'],
                'sort' => $input['sort'],
                'isActive' => $input['isActive'],
                'createdAt' => $now,
                'updatedAt' => $now,
            ];
            $state['links'][$id] = $link;

            return $link;
        });
    }

    public function updateLink(string $id, array $input): ?array
    {
        return $this->withStateLock(static function (array &$state) use ($id, $input): ?array {
            if (!isset($state['links'][$id])) {
                return null;
            }
            foreach ($state['links'] as $otherId => $other) {
                if ($otherId !== $id && ($other['url'] ?? '') === $input['url']) {
                    throw new ApiHttpException(409, 'link url already exists');
                }
            }
            $updated = [
                'id' => $id,
                'name' => $input['name'],
                'url' => $input['url'],
                'description' => $input['description'],
                'image' => $input['image'],
                'sort' => $input['sort'],
                'isActive' => $input['isActive'],
                'createdAt' => (string) $state['links'][$id]['createdAt'],
                'updatedAt' => BlogHelper::nowIso(),
            ];
            $state['links'][$id] = $updated;

            return $updated;
        });
    }

    public function deleteLink(string $id): bool
    {
        return $this->withStateLock(static function (array &$state) use ($id): bool {
            if (!isset($state['links'][$id])) {
                return false;
            }
            unset($state['links'][$id]);

            return true;
        });
    }

    /**
     * @return array{meta:array<string,string>,posts:array<string,array<string,mixed>>,comments:array<string,array<string,mixed>>,spamRules:array<string,array<string,mixed>>,links:array<string,array<string,mixed>>,rateLimits:array<string,list<int>>}
     */
    private function readState(): array
    {
        return $this->withStateLock(static fn(array &$state): array => $state, false);
    }

    /**
     * @template T
     * @param callable(array<string,mixed>&): T $fn
     * @return T
     */
    private function withStateLock(callable $fn, bool $writeBack = true): mixed
    {
        $fp = fopen($this->filePath, 'c+b');
        if ($fp === false) {
            throw new \RuntimeException('Failed to open JSON store file: ' . $this->filePath);
        }
        try {
            if (!flock($fp, $writeBack ? LOCK_EX : LOCK_SH)) {
                throw new \RuntimeException('Failed to lock JSON store file');
            }
            rewind($fp);
            $raw = stream_get_contents($fp);
            $decoded = is_string($raw) && trim($raw) !== '' ? json_decode($raw, true) : null;
            $state = [
                'meta' => is_array($decoded['meta'] ?? null) ? $decoded['meta'] : [],
                'posts' => is_array($decoded['posts'] ?? null) ? $decoded['posts'] : [],
                'comments' => is_array($decoded['comments'] ?? null) ? $decoded['comments'] : [],
                'spamRules' => is_array($decoded['spamRules'] ?? null) ? $decoded['spamRules'] : [],
                'links' => is_array($decoded['links'] ?? null) ? $decoded['links'] : [],
                'rateLimits' => is_array($decoded['rateLimits'] ?? null) ? $decoded['rateLimits'] : [],
            ];

            $result = $fn($state);

            if ($writeBack) {
                $encoded = json_encode($state, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
                if ($encoded === false) {
                    throw new \RuntimeException('Failed to serialize JSON store state');
                }
                rewind($fp);
                ftruncate($fp, 0);
                fwrite($fp, $encoded);
                fflush($fp);
            }

            flock($fp, LOCK_UN);

            return $result;
        } finally {
            fclose($fp);
        }
    }
}
