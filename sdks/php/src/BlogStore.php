<?php

declare(strict_types=1);

namespace BlogStudio\Blog;

use PDO;
use PDOException;

/**
 * Instance-based SQLite repository for posts, comments, spam rules, and friend links.
 */
final class BlogStore
{
    /** @var list<string> */
    private const COMMENT_STATUSES = ['pending', 'approved', 'rejected', 'spam'];

    public function __construct(
        private readonly PDO $pdo,
        private readonly string $siteKey = 'default',
    ) {}

    public function getPdo(): PDO
    {
        return $this->pdo;
    }

    public function getSiteKey(): string
    {
        return $this->siteKey;
    }

    /**
     * @return list<array<string,mixed>>
     */
    public function listAdminPosts(): array
    {
        $stmt = $this->pdo->prepare('SELECT * FROM blog_posts WHERE site_key = :site_key ORDER BY updated_at DESC, id DESC');
        $stmt->execute([':site_key' => $this->siteKey]);
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);

        return array_map(self::hydratePost(...), $rows);
    }

    /**
     * @return array<string,mixed>|null
     */
    public function getPostById(string $id): ?array
    {
        $stmt = $this->pdo->prepare('SELECT * FROM blog_posts WHERE id = :id AND site_key = :site_key LIMIT 1');
        $stmt->execute([':id' => $id, ':site_key' => $this->siteKey]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);

        return is_array($row) ? self::hydratePost($row) : null;
    }

    /**
     * @param array<string,mixed> $data
     * @return array<string,mixed>
     */
    public function createPost(array $data): array
    {
        $id = isset($data['id']) && is_string($data['id']) && PostUrl::isObjectId($data['id'])
            ? strtolower($data['id'])
            : PostUrl::generateObjectId();
        $now = (string) ($data['now'] ?? BlogHelper::nowIso());
        $slug = (string) ($data['slug'] ?? PostUrl::resolvePostSlug(null, (string) ($data['status'] ?? 'draft'), (string) ($data['title'] ?? '')));
        $tagsJson = json_encode(BlogHelper::normalizeTags($data['tags'] ?? []), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) ?: '[]';
        $translationsJson = self::encodeNullableObject($data['translations'] ?? null);
        $publishedAt = isset($data['publishedAt']) && is_string($data['publishedAt']) && $data['publishedAt'] !== '' ? $data['publishedAt'] : null;
        $createdAt = (string) ($data['createdAt'] ?? $now);
        $updatedAt = (string) ($data['updatedAt'] ?? $now);
        $contentUpdatedAt = (string) ($data['contentUpdatedAt'] ?? $now);

        $stmt = $this->pdo->prepare(
            'INSERT INTO blog_posts (
                id, site_key, slug, title, summary, body, source_locale, translations_json,
                draft_json, bibliography, citation_style, status, tags_json,
                published_at, created_at, updated_at, content_updated_at
            ) VALUES (
                :id, :site_key, :slug, :title, :summary, :body, :source_locale, :translations_json,
                :draft_json, :bibliography, :citation_style, :status, :tags_json,
                :published_at, :created_at, :updated_at, :content_updated_at
            )'
        );
        $stmt->execute([
            ':id' => $id,
            ':site_key' => $this->siteKey,
            ':slug' => $slug,
            ':title' => (string) ($data['title'] ?? ''),
            ':summary' => (string) ($data['summary'] ?? ''),
            ':body' => (string) ($data['body'] ?? ''),
            ':source_locale' => $data['sourceLocale'] ?? null,
            ':translations_json' => $translationsJson,
            ':draft_json' => self::encodeNullableObject($data['draft'] ?? null),
            ':bibliography' => $data['bibliography'] ?? null,
            ':citation_style' => $data['citationStyle'] ?? null,
            ':status' => (string) ($data['status'] ?? 'draft'),
            ':tags_json' => $tagsJson,
            ':published_at' => $publishedAt,
            ':created_at' => $createdAt,
            ':updated_at' => $updatedAt,
            ':content_updated_at' => $contentUpdatedAt,
        ]);

        return $this->getPostById($id) ?? [];
    }

    /**
     * @param array<string,mixed> $data
     * @return array<string,mixed>|null
     */
    public function updatePost(string $id, array $data): ?array
    {
        $stmt = $this->pdo->prepare(
            'UPDATE blog_posts SET
                title = :title,
                body = :body,
                summary = :summary,
                status = :status,
                tags_json = :tags_json,
                bibliography = :bibliography,
                citation_style = :citation_style,
                slug = :slug,
                source_locale = :source_locale,
                translations_json = :translations_json,
                draft_json = NULL,
                published_at = :published_at,
                updated_at = :updated_at,
                content_updated_at = :content_updated_at
             WHERE id = :id AND site_key = :site_key'
        );
        $stmt->execute([
            ':title' => (string) ($data['title'] ?? ''),
            ':body' => (string) ($data['body'] ?? ''),
            ':summary' => (string) ($data['summary'] ?? ''),
            ':status' => (string) ($data['status'] ?? 'draft'),
            ':tags_json' => json_encode(BlogHelper::normalizeTags($data['tags'] ?? []), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) ?: '[]',
            ':bibliography' => $data['bibliography'] ?? null,
            ':citation_style' => $data['citationStyle'] ?? null,
            ':slug' => (string) ($data['slug'] ?? ''),
            ':source_locale' => $data['sourceLocale'] ?? null,
            ':translations_json' => self::encodeNullableObject($data['translations'] ?? null),
            ':published_at' => $data['publishedAt'] ?? null,
            ':updated_at' => (string) ($data['updatedAt'] ?? BlogHelper::nowIso()),
            ':content_updated_at' => (string) ($data['contentUpdatedAt'] ?? BlogHelper::nowIso()),
            ':id' => $id,
            ':site_key' => $this->siteKey,
        ]);
        if ($stmt->rowCount() === 0 && $this->getPostById($id) === null) {
            return null;
        }

        return $this->getPostById($id);
    }

    /**
     * @return array{ok:true,id:string,status:string,updatedAt:string}|null
     */
    public function archivePost(string $id): ?array
    {
        if ($this->getPostById($id) === null) {
            return null;
        }
        $updatedAt = BlogHelper::nowIso();
        $stmt = $this->pdo->prepare(
            'UPDATE blog_posts
             SET status = \'archived\', published_at = NULL, draft_json = NULL, updated_at = :updated_at
             WHERE id = :id AND site_key = :site_key'
        );
        $stmt->execute([':updated_at' => $updatedAt, ':id' => $id, ':site_key' => $this->siteKey]);

        return ['ok' => true, 'id' => $id, 'status' => 'archived', 'updatedAt' => $updatedAt];
    }

    /**
     * @param array<string,mixed>|null $draft
     * @return array<string,mixed>|null
     */
    public function savePostDraft(string $id, ?array $draft, string $contentUpdatedAt): ?array
    {
        $updatedAt = BlogHelper::nowIso();
        $stmt = $this->pdo->prepare(
            'UPDATE blog_posts
             SET draft_json = :draft_json, updated_at = :updated_at, content_updated_at = :content_updated_at
             WHERE id = :id AND site_key = :site_key'
        );
        $stmt->execute([
            ':draft_json' => self::encodeNullableObject($draft),
            ':updated_at' => $updatedAt,
            ':content_updated_at' => $contentUpdatedAt,
            ':id' => $id,
            ':site_key' => $this->siteKey,
        ]);

        return $this->getPostById($id);
    }

    /**
     * @return array<string,mixed>|null
     */
    public function discardPostDraft(string $id): ?array
    {
        if ($this->getPostById($id) === null) {
            return null;
        }
        $updatedAt = BlogHelper::nowIso();
        $stmt = $this->pdo->prepare(
            'UPDATE blog_posts SET draft_json = NULL, updated_at = :updated_at WHERE id = :id AND site_key = :site_key'
        );
        $stmt->execute([':updated_at' => $updatedAt, ':id' => $id, ':site_key' => $this->siteKey]);

        return $this->getPostById($id);
    }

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
    ): ?array {
        $fields = [
            'source_locale = :source_locale',
            'translations_json = :translations_json',
            'content_updated_at = :content_updated_at',
        ];
        $params = [
            ':source_locale' => $sourceLocale,
            ':translations_json' => self::encodeNullableObject($translations),
            ':content_updated_at' => $contentUpdatedAt,
            ':id' => $id,
            ':site_key' => $this->siteKey,
        ];
        if ($summary !== null) {
            $fields[] = 'summary = :summary';
            $params[':summary'] = $summary;
        }
        if ($updatedAt !== null && $updatedAt !== '') {
            $fields[] = 'updated_at = :updated_at';
            $params[':updated_at'] = $updatedAt;
        }

        $stmt = $this->pdo->prepare('UPDATE blog_posts SET ' . implode(', ', $fields) . ' WHERE id = :id AND site_key = :site_key');
        $stmt->execute($params);

        return $this->getPostById($id);
    }

    /**
     * @return list<array<string,mixed>>
     */
    public function listPublishedPosts(?string $locale = null, ?string $nowIso = null): array
    {
        $now = $nowIso ?? BlogHelper::nowIso();
        $stmt = $this->pdo->prepare(
            'SELECT * FROM blog_posts
             WHERE site_key = :site_key AND status = \'published\' AND published_at IS NOT NULL AND published_at <= :now
             ORDER BY published_at DESC, id DESC'
        );
        $stmt->execute([':site_key' => $this->siteKey, ':now' => $now]);
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);

        $posts = [];
        foreach ($rows as $row) {
            $hydrated = self::hydratePost($row);
            $posts[] = $locale !== null ? BlogHelper::localizePost($hydrated, BlogHelper::toApiLocale($locale)) : $hydrated;
        }

        return $posts;
    }

    public function hasPublishedPosts(?string $nowIso = null): bool
    {
        $now = $nowIso ?? BlogHelper::nowIso();
        $stmt = $this->pdo->prepare(
            'SELECT 1 FROM blog_posts
             WHERE site_key = :site_key AND status = \'published\' AND published_at IS NOT NULL AND published_at <= :now
             LIMIT 1'
        );
        $stmt->execute([':site_key' => $this->siteKey, ':now' => $now]);

        return $stmt->fetchColumn() !== false;
    }

    /**
     * @return array<string,mixed>|null
     */
    public function findPublicPost(string $identifier, bool $includeScheduled = false, ?string $nowIso = null): ?array
    {
        $identifier = trim($identifier);
        if ($identifier === '') {
            return null;
        }
        $prefix = explode('-', $identifier, 2)[0];
        $decodedId = PostUrl::decodePostId($prefix);

        $now = $nowIso ?? BlogHelper::nowIso();
        $where = 'site_key = :site_key AND status IN (\'published\', \'hidden\')';
        $params = [':site_key' => $this->siteKey];
        if (!$includeScheduled) {
            $where .= ' AND published_at IS NOT NULL AND published_at <= :now';
            $params[':now'] = $now;
        }
        if ($decodedId !== null) {
            $where .= ' AND id = :id';
            $params[':id'] = $decodedId;
        } else {
            $where .= ' AND slug = :slug';
            $params[':slug'] = $identifier;
        }

        $stmt = $this->pdo->prepare("SELECT * FROM blog_posts WHERE {$where} LIMIT 1");
        $stmt->execute($params);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);

        return is_array($row) ? self::hydratePost($row) : null;
    }

    /**
     * @return list<array<string,mixed>>
     */
    public function listPublicComments(string $postId): array
    {
        $stmt = $this->pdo->prepare(
            'SELECT id, author, url, body, created_at, parent_id
             FROM blog_comments
             WHERE post_id = :post_id AND site_key = :site_key AND status IN (\'approved\', \'pending\')
             ORDER BY created_at ASC, id ASC'
        );
        $stmt->execute([':post_id' => $postId, ':site_key' => $this->siteKey]);
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);

        return array_map(static fn(array $r): array => [
            'id' => (string) $r['id'],
            'author' => ($r['author'] ?? '') !== '' ? (string) $r['author'] : 'Anonymous',
            'url' => $r['url'] !== null && $r['url'] !== '' ? (string) $r['url'] : null,
            'body' => (string) $r['body'],
            'createdAt' => (string) $r['created_at'],
            'parentId' => $r['parent_id'] !== null && $r['parent_id'] !== '' ? (string) $r['parent_id'] : null,
        ], $rows);
    }

    /**
     * @param array<string,mixed> $data
     */
    public function createComment(array $data): string
    {
        $id = PostUrl::generateObjectId();
        $createdAt = (string) ($data['createdAt'] ?? BlogHelper::nowIso());
        $stmt = $this->pdo->prepare(
            'INSERT INTO blog_comments (id, site_key, post_id, author, email, url, body, status, parent_id, created_at)
             VALUES (:id, :site_key, :post_id, :author, :email, :url, :body, :status, :parent_id, :created_at)'
        );
        $stmt->execute([
            ':id' => $id,
            ':site_key' => $this->siteKey,
            ':post_id' => (string) $data['postId'],
            ':author' => $data['author'] ?? null,
            ':email' => $data['email'] ?? null,
            ':url' => $data['url'] ?? null,
            ':body' => (string) $data['body'],
            ':status' => (string) ($data['status'] ?? 'pending'),
            ':parent_id' => $data['parentId'] ?? null,
            ':created_at' => $createdAt,
        ]);

        return $id;
    }

    /**
     * @return array<string,mixed>|null
     */
    public function getCommentById(string $id): ?array
    {
        $stmt = $this->pdo->prepare('SELECT * FROM blog_comments WHERE id = :id AND site_key = :site_key LIMIT 1');
        $stmt->execute([':id' => $id, ':site_key' => $this->siteKey]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);

        return is_array($row) ? $row : null;
    }

    public function updateCommentStatus(string $id, string $status): bool
    {
        $stmt = $this->pdo->prepare('UPDATE blog_comments SET status = :status WHERE id = :id AND site_key = :site_key');
        $stmt->execute([':status' => $status, ':id' => $id, ':site_key' => $this->siteKey]);

        return $stmt->rowCount() > 0;
    }

    /**
     * @return array{items:list<array<string,mixed>>,mode:string,pendingCount:int,page:int,pageSize:int,total:int,totalPages:int,labels:list<?string>}
     */
    public function listAdminComments(int $requestedPage = 1, ?string $rawStatus = null): array
    {
        $page = max(1, $requestedPage);
        $pageSize = 20;

        $parsed = self::parseCommentStatusQuery($rawStatus);
        $whereParts = ['c.site_key = :site_key'];
        $params = [':site_key' => $this->siteKey];

        if ($parsed['kind'] === 'unspecified') {
            $pendingStmt = $this->pdo->prepare('SELECT COUNT(*) FROM blog_comments WHERE site_key = :site_key AND status = \'pending\'');
            $pendingStmt->execute([':site_key' => $this->siteKey]);
            $pendingTotal = (int) $pendingStmt->fetchColumn();
            if ($pendingTotal > 0) {
                $whereParts[] = 'c.status = \'pending\'';
                $mode = 'pending';
            } else {
                $whereParts[] = 'c.status = \'approved\'';
                $mode = 'all';
            }
            $orderBy = 'c.created_at DESC, c.id DESC';
        } elseif ($parsed['kind'] === 'all') {
            $mode = 'all';
            $orderBy = 'c.created_at DESC, c.id DESC';
        } else {
            $statuses = $parsed['statuses'];
            $mode = count($statuses) === 1 && $statuses[0] === 'pending' ? 'pending' : 'all';
            $placeholders = [];
            foreach ($statuses as $idx => $st) {
                $ph = ':st_' . $idx;
                $placeholders[] = $ph;
                $params[$ph] = $st;
            }
            $whereParts[] = 'c.status IN (' . implode(', ', $placeholders) . ')';
            $orderBy = (count($statuses) === 2 && in_array('pending', $statuses, true) && in_array('approved', $statuses, true))
                ? 'c.status DESC, c.created_at DESC, c.id DESC'
                : 'c.created_at DESC, c.id DESC';
        }

        $whereSql = implode(' AND ', $whereParts);

        $totalStmt = $this->pdo->prepare("SELECT COUNT(*) FROM blog_comments c WHERE {$whereSql}");
        $totalStmt->execute($params);
        $total = (int) $totalStmt->fetchColumn();

        $pendingCountStmt = $this->pdo->prepare('SELECT COUNT(*) FROM blog_comments WHERE site_key = :site_key AND status = \'pending\'');
        $pendingCountStmt->execute([':site_key' => $this->siteKey]);
        $pendingCount = (int) $pendingCountStmt->fetchColumn();

        $totalPages = max(1, (int) ceil($total / $pageSize));

        $datesStmt = $this->pdo->prepare("SELECT c.created_at FROM blog_comments c WHERE {$whereSql} ORDER BY {$orderBy} LIMIT :limit");
        foreach ($params as $k => $v) {
            $datesStmt->bindValue($k, $v, PDO::PARAM_STR);
        }
        $datesStmt->bindValue(':limit', $totalPages * $pageSize, PDO::PARAM_INT);
        $datesStmt->execute();
        $dateRows = $datesStmt->fetchAll(PDO::FETCH_COLUMN);

        $itemsStmt = $this->pdo->prepare(
            "SELECT c.*, p.id AS post_ref_id, p.title AS post_title, p.slug AS post_slug
             FROM blog_comments c
             LEFT JOIN blog_posts p ON p.id = c.post_id
             WHERE {$whereSql}
             ORDER BY {$orderBy}
             LIMIT :limit OFFSET :offset"
        );
        foreach ($params as $k => $v) {
            $itemsStmt->bindValue($k, $v, PDO::PARAM_STR);
        }
        $itemsStmt->bindValue(':limit', $pageSize, PDO::PARAM_INT);
        $itemsStmt->bindValue(':offset', ($page - 1) * $pageSize, PDO::PARAM_INT);
        $itemsStmt->execute();
        $rows = $itemsStmt->fetchAll(PDO::FETCH_ASSOC);

        $items = array_map(static function (array $r): array {
            $post = isset($r['post_ref_id']) && is_string($r['post_ref_id'])
                ? ['id' => $r['post_ref_id'], 'title' => (string) ($r['post_title'] ?? ''), 'slug' => (string) ($r['post_slug'] ?? '')]
                : null;

            return [
                'id' => (string) $r['id'],
                'author' => $r['author'] !== null ? (string) $r['author'] : null,
                'email' => $r['email'] !== null ? (string) $r['email'] : null,
                'url' => $r['url'] !== null ? (string) $r['url'] : null,
                'body' => (string) $r['body'],
                'status' => (string) $r['status'],
                'parentId' => $r['parent_id'] !== null && $r['parent_id'] !== '' ? (string) $r['parent_id'] : null,
                'createdAt' => (string) $r['created_at'],
                'post' => $post,
            ];
        }, $rows);

        $labels = [];
        for ($i = 0; $i < $totalPages; $i++) {
            $rawDate = $dateRows[$i * $pageSize] ?? null;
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

    /**
     * @return list<array<string,mixed>>
     */
    public function listSpamRules(): array
    {
        $stmt = $this->pdo->prepare('SELECT id, kind, value, rule_key, created_at FROM blog_comment_spam_rules WHERE site_key = :site_key ORDER BY created_at DESC');
        $stmt->execute([':site_key' => $this->siteKey]);

        return array_map(static fn(array $r): array => [
            'id' => (string) $r['id'],
            'kind' => (string) $r['kind'],
            'value' => (string) $r['value'],
            'key' => (string) $r['rule_key'],
            'createdAt' => (string) $r['created_at'],
        ], $stmt->fetchAll(PDO::FETCH_ASSOC));
    }

    /**
     * @param list<array{kind:string,value:string,key:string}> $rules
     * @return list<array<string,mixed>>
     */
    public function upsertSpamRules(array $rules): array
    {
        if ($rules === []) {
            return [];
        }
        $now = BlogHelper::nowIso();
        $stmt = $this->pdo->prepare(
            'INSERT OR IGNORE INTO blog_comment_spam_rules (id, site_key, kind, value, rule_key, created_at)
             VALUES (:id, :site_key, :kind, :value, :rule_key, :created_at)'
        );
        $added = [];
        foreach ($rules as $rule) {
            $id = PostUrl::generateObjectId();
            $stmt->execute([
                ':id' => $id,
                ':site_key' => $this->siteKey,
                ':kind' => $rule['kind'],
                ':value' => $rule['value'],
                ':rule_key' => $rule['key'],
                ':created_at' => $now,
            ]);
            if ($stmt->rowCount() > 0) {
                $added[] = [
                    'id' => $id,
                    'kind' => $rule['kind'],
                    'value' => $rule['value'],
                    'key' => $rule['key'],
                    'createdAt' => $now,
                ];
            }
        }

        return $added;
    }

    public function deleteSpamRule(string $id): bool
    {
        $stmt = $this->pdo->prepare('DELETE FROM blog_comment_spam_rules WHERE id = :id AND site_key = :site_key');
        $stmt->execute([':id' => $id, ':site_key' => $this->siteKey]);

        return $stmt->rowCount() > 0;
    }

    /**
     * @param iterable<array{kind:string,value:string}> $rules
     */
    public function sweepMatchingComments(iterable $rules, ?string $excludeCommentId = null): int
    {
        $lookup = CommentSpam::buildSpamRuleLookup($rules);
        if ($lookup['emails'] === [] && $lookup['domains'] === []) {
            return 0;
        }
        $sql = 'SELECT id, email, url, body FROM blog_comments WHERE site_key = :site_key AND status IN (\'pending\', \'rejected\')';
        $params = [':site_key' => $this->siteKey];
        if ($excludeCommentId !== null && $excludeCommentId !== '') {
            $sql .= ' AND id != :exclude_id';
            $params[':exclude_id'] = $excludeCommentId;
        }
        $stmt = $this->pdo->prepare($sql);
        $stmt->execute($params);
        $matchedIds = [];
        foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
            if (CommentSpam::matchesSpamRules($row, $lookup)) {
                $matchedIds[] = (string) $row['id'];
            }
        }
        if ($matchedIds === []) {
            return 0;
        }
        $placeholders = implode(', ', array_fill(0, count($matchedIds), '?'));
        $upd = $this->pdo->prepare("UPDATE blog_comments SET status = 'spam' WHERE site_key = ? AND id IN ({$placeholders})");
        $upd->execute(array_merge([$this->siteKey], $matchedIds));

        return $upd->rowCount();
    }

    /**
     * @return list<array<string,mixed>>
     */
    public function listAdminLinks(): array
    {
        $stmt = $this->pdo->prepare('SELECT * FROM blog_friend_links WHERE site_key = :site_key ORDER BY sort ASC, name ASC');
        $stmt->execute([':site_key' => $this->siteKey]);

        return array_map(self::hydrateLink(...), $stmt->fetchAll(PDO::FETCH_ASSOC));
    }

    /**
     * @return list<array<string,mixed>>
     */
    public function listPublicLinks(): array
    {
        $stmt = $this->pdo->prepare('SELECT * FROM blog_friend_links WHERE site_key = :site_key AND is_active = 1 ORDER BY sort ASC, name ASC');
        $stmt->execute([':site_key' => $this->siteKey]);

        return array_map(self::hydrateLink(...), $stmt->fetchAll(PDO::FETCH_ASSOC));
    }

    /**
     * @param array{name:string,url:string,description:?string,image:?string,sort:int,isActive:bool} $input
     * @return array<string,mixed>
     */
    public function createLink(array $input): array
    {
        $id = PostUrl::generateObjectId();
        $now = BlogHelper::nowIso();
        $stmt = $this->pdo->prepare(
            'INSERT INTO blog_friend_links (id, site_key, name, url, description, image, sort, is_active, created_at, updated_at)
             VALUES (:id, :site_key, :name, :url, :description, :image, :sort, :is_active, :created_at, :updated_at)'
        );
        try {
            $stmt->execute([
                ':id' => $id,
                ':site_key' => $this->siteKey,
                ':name' => $input['name'],
                ':url' => $input['url'],
                ':description' => $input['description'],
                ':image' => $input['image'],
                ':sort' => $input['sort'],
                ':is_active' => $input['isActive'] ? 1 : 0,
                ':created_at' => $now,
                ':updated_at' => $now,
            ]);
        } catch (PDOException $e) {
            if (str_contains($e->getMessage(), 'UNIQUE')) {
                throw new ApiHttpException(409, 'link url already exists');
            }
            throw $e;
        }

        $rowStmt = $this->pdo->prepare('SELECT * FROM blog_friend_links WHERE id = :id LIMIT 1');
        $rowStmt->execute([':id' => $id]);
        $row = $rowStmt->fetch(PDO::FETCH_ASSOC);

        return is_array($row) ? self::hydrateLink($row) : [];
    }

    /**
     * @param array{name:string,url:string,description:?string,image:?string,sort:int,isActive:bool} $input
     * @return array<string,mixed>|null
     */
    public function updateLink(string $id, array $input): ?array
    {
        $now = BlogHelper::nowIso();
        $stmt = $this->pdo->prepare(
            'UPDATE blog_friend_links SET
                name = :name, url = :url, description = :description, image = :image,
                sort = :sort, is_active = :is_active, updated_at = :updated_at
             WHERE id = :id AND site_key = :site_key'
        );
        try {
            $stmt->execute([
                ':name' => $input['name'],
                ':url' => $input['url'],
                ':description' => $input['description'],
                ':image' => $input['image'],
                ':sort' => $input['sort'],
                ':is_active' => $input['isActive'] ? 1 : 0,
                ':updated_at' => $now,
                ':id' => $id,
                ':site_key' => $this->siteKey,
            ]);
        } catch (PDOException $e) {
            if (str_contains($e->getMessage(), 'UNIQUE')) {
                throw new ApiHttpException(409, 'link url already exists');
            }
            throw $e;
        }
        if ($stmt->rowCount() === 0) {
            $check = $this->pdo->prepare('SELECT 1 FROM blog_friend_links WHERE id = :id AND site_key = :site_key LIMIT 1');
            $check->execute([':id' => $id, ':site_key' => $this->siteKey]);
            if ($check->fetchColumn() === false) {
                return null;
            }
        }

        $rowStmt = $this->pdo->prepare('SELECT * FROM blog_friend_links WHERE id = :id LIMIT 1');
        $rowStmt->execute([':id' => $id]);
        $row = $rowStmt->fetch(PDO::FETCH_ASSOC);

        return is_array($row) ? self::hydrateLink($row) : null;
    }

    public function deleteLink(string $id): bool
    {
        $stmt = $this->pdo->prepare('DELETE FROM blog_friend_links WHERE id = :id AND site_key = :site_key');
        $stmt->execute([':id' => $id, ':site_key' => $this->siteKey]);

        return $stmt->rowCount() > 0;
    }

    /**
     * @param array<string,mixed> $row
     * @return array<string,mixed>
     */
    private static function hydratePost(array $row): array
    {
        $tags = json_decode((string) ($row['tags_json'] ?? '[]'), true);
        $translations = null;
        if (isset($row['translations_json']) && is_string($row['translations_json']) && trim($row['translations_json']) !== '') {
            $decoded = json_decode($row['translations_json'], true);
            if (is_array($decoded) && $decoded !== []) {
                $translations = $decoded;
            }
        }
        $draft = null;
        if (isset($row['draft_json']) && is_string($row['draft_json']) && trim($row['draft_json']) !== '') {
            $decoded = json_decode($row['draft_json'], true);
            if (is_array($decoded) && $decoded !== []) {
                $draft = $decoded;
            }
        }

        return [
            'id' => (string) $row['id'],
            'slug' => (string) $row['slug'],
            'title' => (string) ($row['title'] ?? ''),
            'summary' => (string) ($row['summary'] ?? ''),
            'body' => (string) ($row['body'] ?? ''),
            'sourceLocale' => isset($row['source_locale']) && $row['source_locale'] !== '' ? (string) $row['source_locale'] : null,
            'translations' => $translations,
            'draft' => $draft,
            'bibliography' => isset($row['bibliography']) && $row['bibliography'] !== '' ? (string) $row['bibliography'] : null,
            'citationStyle' => isset($row['citation_style']) && $row['citation_style'] !== '' ? (string) $row['citation_style'] : null,
            'status' => (string) ($row['status'] ?? 'draft'),
            'tags' => BlogHelper::normalizeTags($tags),
            'publishedAt' => isset($row['published_at']) && $row['published_at'] !== '' ? (string) $row['published_at'] : null,
            'createdAt' => (string) $row['created_at'],
            'updatedAt' => (string) $row['updated_at'],
            'contentUpdatedAt' => isset($row['content_updated_at']) && $row['content_updated_at'] !== '' ? (string) $row['content_updated_at'] : null,
        ];
    }

    /**
     * @param array<string,mixed> $row
     * @return array<string,mixed>
     */
    private static function hydrateLink(array $row): array
    {
        return [
            'id' => (string) $row['id'],
            'name' => (string) $row['name'],
            'url' => (string) $row['url'],
            'description' => isset($row['description']) && $row['description'] !== '' ? (string) $row['description'] : null,
            'image' => isset($row['image']) && $row['image'] !== '' ? (string) $row['image'] : null,
            'sort' => (int) ($row['sort'] ?? 0),
            'isActive' => ((int) ($row['is_active'] ?? 1)) !== 0,
            'createdAt' => (string) $row['created_at'],
            'updatedAt' => (string) $row['updated_at'],
        ];
    }

    private static function encodeNullableObject(mixed $value): ?string
    {
        if (!is_array($value) || $value === []) {
            return null;
        }
        $encoded = json_encode($value, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

        return $encoded !== false ? $encoded : null;
    }

    /**
     * @return array{kind:'unspecified'|'all'|'statuses',statuses:list<string>}
     */
    private static function parseCommentStatusQuery(?string $raw): array
    {
        if ($raw === null) {
            return ['kind' => 'unspecified', 'statuses' => []];
        }
        $trimmed = trim($raw);
        if ($trimmed === '') {
            return ['kind' => 'unspecified', 'statuses' => []];
        }
        if ($trimmed === 'all') {
            return ['kind' => 'all', 'statuses' => []];
        }
        $statuses = [];
        foreach (explode(',', $trimmed) as $part) {
            $token = trim($part);
            if (in_array($token, self::COMMENT_STATUSES, true) && !in_array($token, $statuses, true)) {
                $statuses[] = $token;
            }
        }
        if ($statuses === []) {
            return ['kind' => 'all', 'statuses' => []];
        }

        return ['kind' => 'statuses', 'statuses' => $statuses];
    }
}
