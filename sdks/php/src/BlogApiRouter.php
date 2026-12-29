<?php

declare(strict_types=1);

namespace BlogStudio\Blog;

use BlogStudio\Blog\Auth\AdminAuthenticatorInterface;
use BlogStudio\Blog\Storage\BlogStorageInterface;
use BlogStudio\Blog\Storage\BlogUploadReaderInterface;
use BlogStudio\Blog\Storage\BlogUploadStorageInterface;

/**
 * Storage-agnostic and renderer-agnostic Protocol v3 HTTP router for PHP backends.
 */
final class BlogApiRouter
{
    private const UPLOAD_NAME_PATTERN = '/\A[0-9a-f-]+\.(?:png|jpe?g|gif|webp)\z/i';

    private readonly BlogAuth $auth;

    /** @var (callable(string, array<string,mixed>): string)|null */
    private $renderPostBody;

    /** @var (callable(array<string,mixed>, array<string,mixed>): (array{ok:bool,status?:int,message?:string,data?:array<string,mixed>}|bool))|null */
    private $verifyCommentSubmission;

    /** @var (callable(string, int, int): bool)|null */
    private $checkRateLimit;

    /** @var (callable(string): void)|null */
    private $clearRateLimit;

    /**
     * @param (callable(string, array<string,mixed>): string)|null $renderPostBody
     * @param (callable(array<string,mixed>, array<string,mixed>): (array{ok:bool,status?:int,message?:string,data?:array<string,mixed>}|bool))|null $verifyCommentSubmission
     * @param (callable(string, int, int): bool)|null $checkRateLimit
     * @param (callable(string): void)|null $clearRateLimit
     */
    public function __construct(
        private readonly BlogConfig $config,
        private readonly BlogStorageInterface $store,
        ?BlogAuth $auth = null,
        private readonly ?BlogUploadStorageInterface $uploads = null,
        ?AdminAuthenticatorInterface $authenticator = null,
        ?callable $renderPostBody = null,
        ?callable $verifyCommentSubmission = null,
        ?callable $checkRateLimit = null,
        ?callable $clearRateLimit = null,
    ) {
        $this->auth = $auth ?? new BlogAuth($config, $this->store, $authenticator);
        $this->renderPostBody = $renderPostBody;
        $this->verifyCommentSubmission = $verifyCommentSubmission;
        $this->checkRateLimit = $checkRateLimit;
        $this->clearRateLimit = $clearRateLimit;
    }

    public function getStore(): BlogStorageInterface
    {
        return $this->store;
    }

    public function getAuth(): BlogAuth
    {
        return $this->auth;
    }

    public function getUploads(): ?BlogUploadStorageInterface
    {
        return $this->uploads;
    }

    public function isHandledPath(string $path): bool
    {
        $normalized = '/' . ltrim((string) (parse_url($path, PHP_URL_PATH) ?: $path), '/');
        $uploadPrefix = $this->uploadUrlPrefix();

        return $normalized === '/api'
            || str_starts_with($normalized, '/api/')
            || ($this->uploads instanceof BlogUploadReaderInterface && str_starts_with($normalized, $uploadPrefix . '/'));
    }

    public function handleFromGlobals(): BlogApiResponse
    {
        $server = $_SERVER;
        $hasAuth = (is_string($server['HTTP_AUTHORIZATION'] ?? null) && trim($server['HTTP_AUTHORIZATION']) !== '')
            || (is_string($server['REDIRECT_HTTP_AUTHORIZATION'] ?? null) && trim($server['REDIRECT_HTTP_AUTHORIZATION']) !== '');
        if (!$hasAuth && function_exists('getallheaders')) {
            $allHeaders = getallheaders();
            if (is_array($allHeaders)) {
                foreach ($allHeaders as $name => $value) {
                    if (is_string($name) && strcasecmp($name, 'Authorization') === 0 && is_string($value) && trim($value) !== '') {
                        $server['HTTP_AUTHORIZATION'] = $value;
                        break;
                    }
                }
            }
        }
        $rawBody = file_get_contents('php://input');

        return $this->handle(
            $server,
            $_GET,
            $_COOKIE,
            is_string($rawBody) ? $rawBody : null,
            $_FILES
        );
    }

    /**
     * @param array<string,mixed> $server
     * @param array<string,mixed> $query
     * @param array<string,mixed> $cookies
     * @param array<string,mixed>|null $files
     */
    public function handle(
        array $server,
        array $query = [],
        array $cookies = [],
        ?string $rawBody = null,
        ?array $files = null,
    ): BlogApiResponse {
        $method = strtoupper((string) ($server['REQUEST_METHOD'] ?? 'GET'));
        $requestUri = (string) ($server['REQUEST_URI'] ?? '/');
        $rawPath = (string) (parse_url($requestUri, PHP_URL_PATH) ?: '/');
        $rawQuery = parse_url($requestUri, PHP_URL_QUERY);
        if (is_string($rawQuery) && $rawQuery !== '') {
            $parsedQuery = [];
            parse_str($rawQuery, $parsedQuery);
            $query = $query + $parsedQuery;
        }
        $uploadPrefix = $this->uploadUrlPrefix();

        if (str_starts_with($rawPath, $uploadPrefix . '/') && $this->uploads instanceof BlogUploadReaderInterface) {
            return $this->handleServeUpload($method, substr($rawPath, strlen($uploadPrefix) + 1));
        }

        $apiPath = rtrim($rawPath, '/');
        if ($apiPath === '') {
            $apiPath = '/';
        }
        $isAdminRoute = $apiPath === '/api/admin' || str_starts_with($apiPath, '/api/admin/');
        $clientIp = self::extractClientIp($server);

        try {
            if ($apiPath === '/api/admin/login' && $method === 'POST') {
                return $this->handleLogin($server, $clientIp, $rawBody);
            }
            if ($apiPath === '/api/admin/logout' && $method === 'POST') {
                return $this->jsonResponse(
                    200,
                    ['ok' => true],
                    ['Set-Cookie' => BlogAuth::buildSessionCookie('', 0, self::isSecureRequest($server))],
                    true
                );
            }

            $auth = $this->auth->authenticateRequest($server, $cookies);
            if ($isAdminRoute) {
                if ($auth === null) {
                    return $this->errorResponse(401, 'Unauthorized', null, true);
                }

                $response = $this->handleAdminRoute($apiPath, $method, $server, $query, $rawBody, $files, $auth);

                return $this->maybeAttachRefreshedSessionCookie($response, $server, $auth);
            }

            return $this->handlePublicRoute($apiPath, $method, $query, $rawBody, $clientIp, $auth !== null);
        } catch (ApiHttpException $e) {
            return $this->errorResponse($e->statusCode, $e->getMessage(), $e->data, $isAdminRoute);
        } catch (\Throwable $e) {
            error_log('[blog-api] unexpected error: ' . $e->getMessage());

            return $this->errorResponse(500, 'Internal Server Error', null, $isAdminRoute);
        }
    }

    private function hitRate(string $bucket, int $windowMs, int $max): bool
    {
        if ($this->checkRateLimit === null) {
            return true;
        }

        return (bool) ($this->checkRateLimit)($bucket, $windowMs, $max);
    }

    private function clearRate(string $bucket): void
    {
        if ($this->clearRateLimit !== null) {
            ($this->clearRateLimit)($bucket);
        }
    }

    /**
     * @param array<string,mixed> $server
     */
    private function handleLogin(array $server, string $clientIp, ?string $rawBody): BlogApiResponse
    {
        $bucket = 'login:' . $clientIp;
        if (!$this->hitRate($bucket, 15 * 60_000, 10)) {
            throw new ApiHttpException(429, 'Too many attempts');
        }
        $body = self::decodeJsonBody($rawBody);
        $username = is_string($body['username'] ?? null) ? trim($body['username']) : '';
        $password = is_string($body['password'] ?? null) ? $body['password'] : '';
        if ($username === '' || $password === '' || !$this->auth->verifyCredentials($username, $password)) {
            throw new ApiHttpException(401, 'Invalid credentials');
        }
        $this->clearRate($bucket);
        $apiKey = $this->auth->createApiKeyToken($username);
        $sessionToken = $this->auth->createSessionToken($username);

        return $this->jsonResponse(
            200,
            [
                'ok' => true,
                'token' => $apiKey,
                'tokenType' => 'Bearer',
                'username' => $username,
                'expiresAt' => null,
            ],
            ['Set-Cookie' => BlogAuth::buildSessionCookie($sessionToken, BlogAuth::SESSION_TTL_SECONDS, self::isSecureRequest($server))],
            true
        );
    }

    /**
     * @param array<string,mixed> $server
     * @param array<string,mixed> $auth
     */
    private function maybeAttachRefreshedSessionCookie(
        BlogApiResponse $response,
        array $server,
        array $auth,
    ): BlogApiResponse {
        if (($auth['authType'] ?? '') !== 'session' || !($auth['needsRefresh'] ?? false)) {
            return $response;
        }
        if ($response->status === 401) {
            return $response;
        }
        $hasSetCookie = false;
        $hasCacheControl = false;
        foreach ($response->headers as $name => $_value) {
            if (strcasecmp((string) $name, 'Set-Cookie') === 0) {
                $hasSetCookie = true;
            }
            if (strcasecmp((string) $name, 'Cache-Control') === 0) {
                $hasCacheControl = true;
            }
        }
        if ($hasSetCookie) {
            return $response;
        }

        $refreshedToken = $this->auth->createSessionToken((string) ($auth['username'] ?? 'admin'));
        $headers = $response->headers;
        $headers['Set-Cookie'] = BlogAuth::buildSessionCookie(
            $refreshedToken,
            BlogAuth::SESSION_TTL_SECONDS,
            self::isSecureRequest($server),
        );
        if (!$hasCacheControl) {
            $headers['Cache-Control'] = 'no-store';
        }

        return new BlogApiResponse($response->status, $headers, $response->body, $response->afterSend);
    }

    /**
     * @param array<string,mixed> $server
     * @param array<string,mixed> $query
     * @param array<string,mixed>|null $files
     * @param array{username:string,authType:string} $auth
     */
    private function handleAdminRoute(
        string $apiPath,
        string $method,
        array $server,
        array $query,
        ?string $rawBody,
        ?array $files,
        array $auth,
    ): BlogApiResponse {
        if ($apiPath === '/api/admin/cli/manifest' && $method === 'GET') {
            $meta = $this->cliVersionMeta();
            $payload = [
                'version' => $meta['version'],
                'protocolVersion' => $meta['protocolVersion'],
                'minCliVersion' => $meta['minCliVersion'],
                'features' => $this->config->features,
                'capabilities' => BlogHelper::filterCapabilitiesForFeatures($meta['capabilities'], $this->config->features),
                'bundleSha256' => '',
                'skillSha256' => '',
                'files' => [],
            ];
            if ($this->config->features['posts'] ?? true) {
                $payload['postCount'] = method_exists($this->store, 'countAdminPosts')
                    ? (int) $this->store->countAdminPosts()
                    : count($this->store->listAdminPosts());
            }

            return $this->jsonResponse(200, $payload, [], true);
        }

        if ($apiPath === '/api/admin/cli/bundle' && $method === 'GET') {
            return $this->errorResponse(501, 'CLI bundle distribution is not hosted on this site', null, true);
        }

        if ($apiPath === '/api/admin/upload' && $method === 'POST') {
            $this->requireFeature('posts');

            return $this->handleAdminUpload($files);
        }

        if ($apiPath === '/api/admin/posts') {
            $this->requireFeature('posts');
            if ($method === 'GET') {
                $posts = $this->store->listAdminPosts();
                $isSummary = strtolower(trim((string) ($query['fields'] ?? ''))) === 'summary';
                $payload = $isSummary
                    ? array_map(BlogHelper::toAdminPostSummary(...), $posts)
                    : $posts;
                $body = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
                $etag = BlogHelper::computeJsonEtag($body);
                $ifNoneMatch = is_string($server['HTTP_IF_NONE_MATCH'] ?? null)
                    ? $server['HTTP_IF_NONE_MATCH']
                    : null;
                if (BlogHelper::etagMatchesIfNoneMatch($ifNoneMatch, $etag)) {
                    $headers = array_merge(
                        [
                            'Cache-Control' => 'no-store',
                            'ETag' => $etag,
                        ],
                        BlogHelper::buildProtocolHeaders(
                            $this->config->headerPrefix,
                            $this->config->emitLegacyHeaders,
                            $this->cliVersionMeta()['version'],
                            $this->cliVersionMeta()['minCliVersion'],
                            $this->cliVersionMeta()['protocolVersion'],
                        ),
                    );

                    return new BlogApiResponse(304, $headers, '');
                }

                return new BlogApiResponse(
                    200,
                    array_merge(
                        [
                            'Content-Type' => 'application/json; charset=utf-8',
                            'Cache-Control' => 'no-store',
                            'ETag' => $etag,
                        ],
                        BlogHelper::buildProtocolHeaders(
                            $this->config->headerPrefix,
                            $this->config->emitLegacyHeaders,
                            $this->cliVersionMeta()['version'],
                            $this->cliVersionMeta()['minCliVersion'],
                            $this->cliVersionMeta()['protocolVersion'],
                        ),
                    ),
                    $body,
                );
            }
            if ($method === 'POST') {
                return $this->handleAdminPostCreate($rawBody);
            }
        }

        if (preg_match('#\A/api/admin/posts/([^/]+)/draft\z#', $apiPath, $m) === 1) {
            $this->requireFeature('posts');
            $id = self::requireObjectId(rawurldecode($m[1]), 'post not found');
            if ($method === 'PUT') {
                return $this->handleAdminPostDraftSave($id, $rawBody);
            }
            if ($method === 'DELETE') {
                return $this->handleAdminPostDraftDiscard($id);
            }
        }

        if (preg_match('#\A/api/admin/posts/([^/]+)/translations\z#', $apiPath, $m) === 1 && $method === 'PUT') {
            $this->requireFeature('posts');

            return $this->handleAdminPostTranslations(self::requireObjectId(rawurldecode($m[1]), 'post not found'), $rawBody);
        }

        if (preg_match('#\A/api/admin/posts/([^/]+)\z#', $apiPath, $m) === 1) {
            $this->requireFeature('posts');
            $id = self::requireObjectId(rawurldecode($m[1]), 'post not found');
            if ($method === 'GET') {
                $post = $this->store->getPostById($id);
                if ($post === null) {
                    throw new ApiHttpException(404, 'post not found');
                }

                return $this->jsonResponse(200, $post, [], true);
            }
            if ($method === 'PUT') {
                return $this->handleAdminPostUpdate($id, $rawBody);
            }
            if ($method === 'DELETE') {
                $archived = $this->store->archivePost($id);
                if ($archived === null) {
                    throw new ApiHttpException(404, 'post not found');
                }

                return $this->jsonResponse(200, $archived, [], true);
            }
        }

        if ($apiPath === '/api/admin/comments' && $method === 'GET') {
            $this->requireFeature('comments');
            $page = max(1, (int) ($query['page'] ?? 1));
            $rawStatus = is_string($query['status'] ?? null) ? $query['status'] : null;

            return $this->jsonResponse(200, $this->store->listAdminComments($page, $rawStatus), [], true);
        }

        if (preg_match('#\A/api/admin/comments/([^/]+)\z#', $apiPath, $m) === 1 && $method === 'PATCH') {
            $this->requireFeature('comments');
            $id = self::requireObjectId(rawurldecode($m[1]), 'Comment not found');

            return $this->handleAdminCommentModerate($id, $server, $rawBody, $auth['username']);
        }

        if ($apiPath === '/api/admin/comment-spam-rules') {
            $this->requireFeature('comments');
            if ($method === 'GET') {
                return $this->jsonResponse(200, $this->store->listSpamRules(), [], true);
            }
            if ($method === 'POST') {
                return $this->handleAdminSpamRuleCreate($rawBody);
            }
        }

        if (preg_match('#\A/api/admin/comment-spam-rules/([^/]+)\z#', $apiPath, $m) === 1 && $method === 'DELETE') {
            $this->requireFeature('comments');
            $id = self::requireObjectId(rawurldecode($m[1]), 'Spam rule not found');
            if (!$this->store->deleteSpamRule($id)) {
                throw new ApiHttpException(404, 'Spam rule not found');
            }

            return $this->jsonResponse(200, ['ok' => true, 'id' => $id], [], true);
        }

        if ($apiPath === '/api/admin/links') {
            $this->requireFeature('links');
            if ($method === 'GET') {
                return $this->jsonResponse(200, $this->store->listAdminLinks(), [], true);
            }
            if ($method === 'POST') {
                $input = self::validateLinkInput(self::decodeJsonBody($rawBody));

                return $this->jsonResponse(200, $this->store->createLink($input), [], true);
            }
        }

        if (preg_match('#\A/api/admin/links/([^/]+)\z#', $apiPath, $m) === 1) {
            $this->requireFeature('links');
            $id = self::requireObjectId(rawurldecode($m[1]), 'link not found');
            if ($method === 'PUT') {
                $input = self::validateLinkInput(self::decodeJsonBody($rawBody));
                $updated = $this->store->updateLink($id, $input);
                if ($updated === null) {
                    throw new ApiHttpException(404, 'link not found');
                }

                return $this->jsonResponse(200, $updated, [], true);
            }
            if ($method === 'DELETE') {
                if (!$this->store->deleteLink($id)) {
                    throw new ApiHttpException(404, 'link not found');
                }

                return $this->jsonResponse(200, ['ok' => true], [], true);
            }
        }

        throw new ApiHttpException(404, 'Not found');
    }

    /**
     * @param array<string,mixed> $query
     */
    private function handlePublicRoute(
        string $apiPath,
        string $method,
        array $query,
        ?string $rawBody,
        string $clientIp,
        bool $isAdmin,
    ): BlogApiResponse {
        if ($apiPath === '/api/posts' && $method === 'GET') {
            $this->requireFeature('posts');
            $page = max(1, (int) ($query['page'] ?? 1));
            $locale = is_string($query['locale'] ?? null) && trim($query['locale']) !== ''
                ? trim($query['locale'])
                : null;
            $posts = $this->store->listPublishedPosts($locale);
            $paged = BlogHelper::paginatePosts($posts, $page, 10);
            $paged['items'] = array_map(BlogHelper::toPublicPost(...), $paged['items']);

            return $this->jsonResponse(200, $paged, [], false);
        }

        if ($apiPath === '/api/links' && $method === 'GET') {
            $this->requireFeature('links');

            return $this->jsonResponse(200, $this->store->listPublicLinks(), [], false);
        }

        if (preg_match('#\A/api/posts/([^/]+)/comments\z#', $apiPath, $m) === 1) {
            $this->requireFeature('posts');
            $this->requireFeature('comments');
            $slug = trim(rawurldecode($m[1]));
            $post = $this->store->findPublicPost($slug, $isAdmin);
            if ($post === null) {
                throw new ApiHttpException(404, 'Post not found');
            }

            if ($method === 'GET') {
                return $this->jsonResponse(200, $this->store->listPublicComments((string) $post['id']), [], false);
            }
            if ($method === 'POST') {
                return $this->handlePublicCommentSubmit((string) $post['id'], $slug, $clientIp, $rawBody);
            }
        }

        if (preg_match('#\A/api/posts/([^/]+)\z#', $apiPath, $m) === 1 && $method === 'GET') {
            $this->requireFeature('posts');
            $slug = trim(rawurldecode($m[1]));
            $post = $this->store->findPublicPost($slug, $isAdmin);
            if ($post === null) {
                throw new ApiHttpException(404, 'Post not found');
            }
            $rawLocale = is_string($query['locale'] ?? null) && trim($query['locale']) !== ''
                ? trim($query['locale'])
                : null;
            $localized = BlogHelper::localizePost($post, $rawLocale);
            $renderLocale = ($rawLocale === 'zh' || $rawLocale === 'en')
                ? $rawLocale
                : (($localized['sourceLocale'] ?? '') === 'zh' ? 'zh' : 'en');
            $rawBodyMarkdown = (string) ($localized['body'] ?? '');
            $bodyOut = $this->renderPostBody !== null
                ? (string) ($this->renderPostBody)($rawBodyMarkdown, [
                    'post' => $localized,
                    'locale' => $renderLocale,
                ])
                : $rawBodyMarkdown;
            $pub = BlogHelper::toPublicPost($localized);
            $pub['body'] = $bodyOut;

            return $this->jsonResponse(200, $pub, [], false);
        }

        throw new ApiHttpException(404, 'Not found');
    }

    private function handleAdminPostCreate(?string $rawBody): BlogApiResponse
    {
        $raw = self::decodeJsonBody($rawBody);
        $input = self::validatePostInput($raw);
        $now = new \DateTimeImmutable('now', new \DateTimeZone('UTC'));
        $nowIso = BlogHelper::formatIso($now) ?? BlogHelper::nowIso();
        $resolvedPub = BlogHelper::resolvePublishedAt(
            $input['status'],
            self::requestedPublishedAt($raw, $input['publishedAt'], null),
            $now
        );
        $hasSummarySource = array_key_exists('summarySource', $raw) && ($raw['summarySource'] === 'author' || $raw['summarySource'] === 'ai');
        $author = BlogHelper::mergeAuthorAndClientTranslations(
            null,
            $raw['translations'] ?? null,
            $raw['sourceLocale'] ?? null,
            $input['title'],
            $input['summary'],
            $input['body'],
            $nowIso,
            $hasSummarySource ? (string) $raw['summarySource'] : null,
            $hasSummarySource,
            array_key_exists('translations', $raw)
        );

        $slug = PostUrl::resolvePostSlug(null, $input['status'], $input['title'], null, $input['slug'], $author['translations']);
        if ($input['slug'] !== null) {
            foreach ($this->store->listAdminPosts() as $existing) {
                if (($existing['slug'] ?? '') === $slug) {
                    throw new ApiHttpException(409, 'slug already exists');
                }
            }
        }

        $created = $this->store->createPost([
            'title' => $input['title'],
            'body' => $input['body'],
            'summary' => $input['summary'],
            'status' => $input['status'],
            'excludeFromRss' => $input['excludeFromRss'] ?? false,
            'tags' => $input['tags'],
            'slug' => $slug,
            'sourceLocale' => $author['sourceLocale'],
            'translations' => $author['translations'],
            'publishedAt' => $resolvedPub,
            'now' => $nowIso,
        ]);

        return $this->jsonResponse(200, $created, [], true);
    }

    private function handleAdminPostUpdate(string $id, ?string $rawBody): BlogApiResponse
    {
        $current = $this->store->getPostById($id);
        if ($current === null) {
            throw new ApiHttpException(404, 'post not found');
        }

        $raw = self::decodeJsonBody($rawBody);
        $input = self::validatePostInput($raw);
        $now = new \DateTimeImmutable('now', new \DateTimeZone('UTC'));
        $nowIso = BlogHelper::formatIso($now) ?? BlogHelper::nowIso();

        $prevPubDt = is_string($current['publishedAt'] ?? null) ? BlogHelper::parseDateTime($current['publishedAt']) : null;
        $nextPubIso = BlogHelper::resolvePublishedAt(
            $input['status'],
            self::requestedPublishedAt($raw, $input['publishedAt'], $prevPubDt),
            $now
        );

        $summaryRes = BlogHelper::resolveUpdateSummary(
            array_key_exists('summary', $raw) ? $raw['summary'] : null,
            (string) ($current['summary'] ?? ''),
            false,
            is_array($current['translations'] ?? null) ? $current['translations'] : null,
            is_string($current['sourceLocale'] ?? null) ? $current['sourceLocale'] : null,
            null,
            $raw['summarySource'] ?? null
        );
        $effectiveSummary = $summaryRes['effectiveSummary'];

        $nextSnapshot = [
            'title' => $input['title'],
            'body' => $input['body'],
            'summary' => $effectiveSummary,
            'status' => $input['status'],
            'tags' => $input['tags'],
            'publishedAt' => $nextPubIso,
        ];
        $contentChanged = BlogHelper::publicContentChanged($current, $nextSnapshot);
        $nextContentUpdatedAt = $contentChanged
            ? $nowIso
            : (string) ($current['contentUpdatedAt'] ?? $current['updatedAt']);

        $author = BlogHelper::mergeAuthorAndClientTranslations(
            is_array($current['translations'] ?? null) ? $current['translations'] : null,
            $raw['translations'] ?? null,
            $raw['sourceLocale'] ?? null,
            $input['title'],
            $effectiveSummary,
            $input['body'],
            $nowIso,
            $summaryRes['summarySource'],
            true,
            array_key_exists('translations', $raw)
        );

        $nextSlug = PostUrl::resolvePostSlug(
            (string) $current['slug'],
            $input['status'],
            $input['title'],
            null,
            $input['slug'],
            $author['translations']
        );
        if ($nextSlug !== (string) $current['slug']) {
            foreach ($this->store->listAdminPosts() as $existing) {
                if (($existing['id'] ?? '') !== $id && ($existing['slug'] ?? '') === $nextSlug) {
                    throw new ApiHttpException(409, 'slug already exists');
                }
            }
        }

        $updated = $this->store->updatePost($id, [
            'title' => $input['title'],
            'body' => $input['body'],
            'summary' => $effectiveSummary,
            'status' => $input['status'],
            'excludeFromRss' => $input['excludeFromRss'] ?? !empty($current['excludeFromRss']),
            'tags' => $input['tags'],
            'slug' => $nextSlug,
            'sourceLocale' => $author['sourceLocale'],
            'translations' => $author['translations'],
            'publishedAt' => $nextPubIso,
            'updatedAt' => $nowIso,
            'contentUpdatedAt' => $nextContentUpdatedAt,
        ]);
        if ($updated === null) {
            throw new ApiHttpException(404, 'post not found');
        }

        return $this->jsonResponse(200, $updated, [], true);
    }

    private function handleAdminPostDraftSave(string $id, ?string $rawBody): BlogApiResponse
    {
        $current = $this->store->getPostById($id);
        if ($current === null) {
            throw new ApiHttpException(404, 'post not found');
        }
        if (!BlogHelper::isLivePostStatus((string) $current['status'])) {
            throw new ApiHttpException(400, 'staged drafts are only supported on published or hidden posts');
        }

        $parsed = self::parseDraftInput(
            self::decodeJsonBody($rawBody),
            is_string($current['publishedAt'] ?? null) ? $current['publishedAt'] : null
        );
        $nowIso = BlogHelper::nowIso();

        if (BlogHelper::draftMatchesPublished($parsed, $current)) {
            $nextDraft = null;
        } else {
            $nextDraft = [
                'title' => $parsed['title'],
                'body' => $parsed['body'],
                'tags' => $parsed['tags'],
                'publishedAt' => $parsed['publishedAt'],
                'updatedAt' => $nowIso,
            ];
            if (array_key_exists('summary', $parsed)) {
                $nextDraft['summary'] = $parsed['summary'];
            }
        }

        $updated = $this->store->savePostDraft(
            $id,
            $nextDraft,
            (string) ($current['contentUpdatedAt'] ?? $current['updatedAt'])
        );
        if ($updated === null) {
            throw new ApiHttpException(404, 'post not found');
        }

        return $this->jsonResponse(200, $updated, [], true);
    }

    private function handleAdminPostDraftDiscard(string $id): BlogApiResponse
    {
        $updated = $this->store->discardPostDraft($id);
        if ($updated === null) {
            throw new ApiHttpException(404, 'post not found');
        }

        return $this->jsonResponse(200, $updated, [], true);
    }

    private function handleAdminPostTranslations(string $id, ?string $rawBody): BlogApiResponse
    {
        $current = $this->store->getPostById($id);
        if ($current === null) {
            throw new ApiHttpException(404, 'post not found');
        }

        $body = self::decodeJsonBody($rawBody);
        $now = BlogHelper::nowIso();
        $applied = BlogHelper::applyPostTranslationsUpdate($current, $body, $now);

        $updated = $this->store->updateEnrichment(
            $id,
            $applied['sourceLocale'],
            $applied['summary'],
            $applied['translations'],
            $now,
            $now
        );
        if ($updated === null) {
            throw new ApiHttpException(404, 'post not found');
        }

        return $this->jsonResponse(200, $updated, [], true);
    }

    /**
     * @param array<string,mixed>|null $files
     */
    private function handleAdminUpload(?array $files): BlogApiResponse
    {
        if ($this->uploads === null) {
            throw new ApiHttpException(501, 'Upload storage not configured');
        }

        $sourceFiles = $files ?? $_FILES;
        $file = $sourceFiles['file'] ?? null;
        if (!is_array($file)) {
            throw new ApiHttpException(400, 'file is required');
        }
        $err = (int) ($file['error'] ?? UPLOAD_ERR_NO_FILE);
        if ($err === UPLOAD_ERR_INI_SIZE || $err === UPLOAD_ERR_FORM_SIZE) {
            throw new ApiHttpException(413, 'file too large');
        }
        $tmpName = is_string($file['tmp_name'] ?? null) ? $file['tmp_name'] : '';
        $origName = is_string($file['name'] ?? null) ? trim($file['name']) : '';
        if ($err !== UPLOAD_ERR_OK || $origName === '' || $tmpName === '' || !is_file($tmpName)) {
            throw new ApiHttpException(400, 'file is required');
        }

        $clientType = is_string($file['type'] ?? null) ? strtolower(trim($file['type'])) : '';
        if ($clientType !== '' && !in_array($clientType, ['image/png', 'image/jpeg', 'image/webp', 'image/gif'], true)) {
            throw new ApiHttpException(415, 'unsupported image type');
        }

        $bytes = file_get_contents($tmpName);
        if (!is_string($bytes) || $bytes === '') {
            throw new ApiHttpException(400, 'file is required');
        }
        if (strlen($bytes) > BlogHelper::MAX_IMAGE_BYTES) {
            throw new ApiHttpException(413, 'file too large');
        }

        $extension = BlogHelper::detectImageExtension($bytes);
        if ($extension === null) {
            throw new ApiHttpException(415, 'unsupported image type');
        }

        $filename = hash('sha256', $bytes) . $extension;
        $contentType = BlogHelper::imageMimeType($filename);
        $stored = $this->uploads->store($filename, $bytes, $contentType);
        $url = isset($stored['url']) && is_string($stored['url']) && $stored['url'] !== ''
            ? $stored['url']
            : ($this->uploadUrlPrefix() . '/' . $filename);

        return $this->jsonResponse(200, ['url' => $url], [], true);
    }

    /**
     * @param array<string,mixed> $server
     */
    private function handleAdminCommentModerate(
        string $id,
        array $server,
        ?string $rawBody,
        string $adminUsername,
    ): BlogApiResponse {
        $body = self::decodeJsonBody($rawBody);
        $status = is_string($body['status'] ?? null) ? trim($body['status']) : '';
        if (!in_array($status, ['pending', 'approved', 'rejected', 'spam'], true)) {
            throw new ApiHttpException(400, 'invalid moderation status');
        }
        $comment = $this->store->getCommentById($id);
        if ($comment === null) {
            throw new ApiHttpException(404, 'Comment not found');
        }

        $this->store->updateCommentStatus($id, $status);

        $reply = is_string($body['reply'] ?? null) ? mb_substr(trim($body['reply']), 0, 5000, 'UTF-8') : '';
        if ($reply !== '') {
            $this->store->createComment([
                'postId' => (string) ($comment['postId'] ?? $comment['post_id'] ?? ''),
                'parentId' => (string) $comment['id'],
                'author' => $adminUsername !== '' ? $adminUsername : 'admin',
                'body' => $reply,
                'status' => 'approved',
            ]);
        }

        $cascadedCount = 0;
        $addedRules = [];
        if ($status === 'spam') {
            $excludeDomains = $this->config->ownDomainHints();
            $httpHost = trim((string) ($server['HTTP_HOST'] ?? ''));
            if ($httpHost !== '') {
                $excludeDomains[] = preg_replace('/:\d+\z/', '', strtolower($httpHost)) ?? $httpHost;
            }
            $signals = CommentSpam::extractSpamSignalsFromComment($comment, $excludeDomains);
            if ($signals !== []) {
                $this->store->upsertSpamRules($signals);
                $cascadedCount = $this->store->sweepMatchingComments($signals, (string) $comment['id']);
                foreach ($signals as $signal) {
                    $addedRules[] = [
                        'kind' => $signal['kind'],
                        'value' => $signal['value'],
                    ];
                }
            }
        }

        return $this->jsonResponse(200, [
            'ok' => true,
            'status' => $status,
            'replied' => $reply !== '',
            'cascadedCount' => $cascadedCount,
            'addedRules' => $addedRules,
        ], [], true);
    }

    private function handleAdminSpamRuleCreate(?string $rawBody): BlogApiResponse
    {
        $body = self::decodeJsonBody($rawBody);
        $kind = is_string($body['kind'] ?? null) ? trim($body['kind']) : '';
        $value = is_string($body['value'] ?? null) ? $body['value'] : '';
        if ($kind !== 'email' && $kind !== 'domain') {
            throw new ApiHttpException(400, 'invalid rule kind');
        }
        $normalized = $kind === 'email'
            ? CommentSpam::normalizeSpamEmail($value)
            : CommentSpam::extractRootDomain($value);
        if ($normalized === null) {
            throw new ApiHttpException(400, 'invalid spam rule value');
        }
        $rule = ['kind' => $kind, 'value' => $normalized, 'key' => $kind . ':' . $normalized];
        $this->store->upsertSpamRules([$rule]);
        $applyExisting = ($body['applyExisting'] ?? true) === true;
        $cascadedCount = $applyExisting ? $this->store->sweepMatchingComments([$rule]) : 0;
        $rules = $this->store->listSpamRules();
        $createdRule = null;
        foreach ($rules as $item) {
            if (($item['key'] ?? '') === $rule['key']) {
                $createdRule = $item;
                break;
            }
        }

        return $this->jsonResponse(200, ['ok' => true, 'rule' => $createdRule, 'cascadedCount' => $cascadedCount], [], true);
    }

    private function handlePublicCommentSubmit(string $postId, string $slug, string $clientIp, ?string $rawBody): BlogApiResponse
    {
        if (!$this->hitRate('comment_burst:' . $clientIp, 60_000, 10)) {
            throw new ApiHttpException(429, 'Please wait before commenting again');
        }
        $body = self::decodeJsonBody($rawBody);
        if (is_string($body['subject'] ?? null) && trim($body['subject']) !== '') {
            return $this->jsonResponse(200, ['ok' => true, 'status' => 'pending'], [], false);
        }

        $author = self::cleanString($body['author'] ?? null, 80);
        $email = self::cleanString($body['email'] ?? null, 160);
        $url = self::cleanString($body['url'] ?? null, 300);
        $text = self::cleanString($body['body'] ?? null, 5000);
        if ($author === '' || $text === '') {
            throw new ApiHttpException(400, 'author and body are required');
        }
        if ($email !== '' && preg_match('/\A\S+@\S+\.\S+\z/u', $email) !== 1) {
            throw new ApiHttpException(400, 'invalid email');
        }
        if ($url !== '' && preg_match('/\Ahttps?:\/\//i', $url) !== 1) {
            throw new ApiHttpException(400, 'invalid url');
        }

        if ($this->verifyCommentSubmission !== null) {
            $verdict = ($this->verifyCommentSubmission)($body, [
                'slug' => $slug,
                'postId' => $postId,
                'clientIp' => $clientIp,
            ]);
            if ($verdict === false) {
                throw new ApiHttpException(400, 'Comment verification failed');
            }
            if (is_array($verdict) && ($verdict['ok'] ?? true) === false) {
                $status = isset($verdict['status']) && is_int($verdict['status']) ? $verdict['status'] : 400;
                $message = is_string($verdict['message'] ?? null) && $verdict['message'] !== ''
                    ? $verdict['message']
                    : 'Comment verification failed';
                $data = isset($verdict['data']) && is_array($verdict['data']) ? $verdict['data'] : null;
                throw new ApiHttpException($status, $message, $data);
            }
        }

        if (!$this->hitRate('comment_submit:' . $clientIp, 30_000, 1)) {
            throw new ApiHttpException(429, 'Please wait before commenting again');
        }

        $rules = $this->store->listSpamRules();
        $autoSpam = CommentSpam::matchesSpamRules([
            'email' => $email !== '' ? $email : null,
            'url' => $url !== '' ? $url : null,
            'body' => $text,
        ], $rules);

        $this->store->createComment([
            'postId' => $postId,
            'author' => $author,
            'email' => $email !== '' ? $email : null,
            'url' => $url !== '' ? $url : null,
            'body' => $text,
            'status' => $autoSpam ? 'spam' : 'pending',
        ]);

        return $this->jsonResponse(200, ['ok' => true, 'status' => 'pending'], [], false);
    }

    private function handleServeUpload(string $method, string $encodedName): BlogApiResponse
    {
        if (!$this->uploads instanceof BlogUploadReaderInterface) {
            return $this->errorResponse(404, 'Not found');
        }
        if ($method !== 'GET' && $method !== 'HEAD') {
            return $this->errorResponse(405, 'Method not allowed');
        }
        $name = rawurldecode($encodedName);
        if ($name === '' || preg_match(self::UPLOAD_NAME_PATTERN, $name) !== 1) {
            return $this->errorResponse(400, 'Invalid file name');
        }

        $loaded = $this->uploads->load($name);
        if ($loaded === null) {
            return $this->errorResponse(404, 'File not found');
        }

        $bytes = $loaded['bytes'];
        $contentType = $loaded['contentType'] !== '' ? $loaded['contentType'] : BlogHelper::imageMimeType($name);

        $headers = [
            'Content-Type' => $contentType,
            'X-Content-Type-Options' => 'nosniff',
            'Content-Length' => (string) strlen($bytes),
            'Cache-Control' => 'public, max-age=31536000, immutable',
        ];

        return new BlogApiResponse(200, $headers, $method === 'HEAD' ? '' : $bytes);
    }

    private function requireFeature(string $feature): void
    {
        if (!$this->config->hasFeature($feature)) {
            throw new ApiHttpException(404, 'Feature disabled', ['code' => 'FEATURE_DISABLED', 'feature' => $feature]);
        }
    }

    /**
     * @return array{version:string,protocolVersion:int,minCliVersion:string,capabilities:list<string>}
     */
    private function cliVersionMeta(): array
    {
        $custom = $this->config->cliVersionMeta;
        $version = is_string($custom['version'] ?? null) && $custom['version'] !== ''
            ? $custom['version']
            : BlogHelper::CLI_VERSION;
        $minCliVersion = is_string($custom['minCliVersion'] ?? null) && $custom['minCliVersion'] !== ''
            ? $custom['minCliVersion']
            : BlogHelper::MIN_CLI_VERSION;
        $protocolVersion = is_int($custom['protocolVersion'] ?? null) && $custom['protocolVersion'] > 0
            ? $custom['protocolVersion']
            : BlogHelper::PROTOCOL_VERSION;
        $capabilities = is_array($custom['capabilities'] ?? null)
            ? array_values(array_map('strval', $custom['capabilities']))
            : BlogHelper::DEFAULT_CAPABILITIES;

        return [
            'version' => $version,
            'protocolVersion' => $protocolVersion,
            'minCliVersion' => $minCliVersion,
            'capabilities' => $capabilities,
        ];
    }

    /**
     * @param array<string,string> $extraHeaders
     */
    private function jsonResponse(
        int $status,
        mixed $data,
        array $extraHeaders = [],
        bool $includeProtocolHeaders = false,
    ): BlogApiResponse {
        $meta = $this->cliVersionMeta();
        $headers = array_merge(
            ['Content-Type' => 'application/json; charset=utf-8'],
            $includeProtocolHeaders
                ? array_merge(
                    BlogHelper::buildProtocolHeaders(
                        $this->config->headerPrefix,
                        $this->config->emitLegacyHeaders,
                        $meta['version'],
                        $meta['minCliVersion'],
                        $meta['protocolVersion'],
                    ),
                    ['Cache-Control' => 'no-store'],
                )
                : [],
            $extraHeaders
        );
        $json = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

        return new BlogApiResponse($status, $headers, $json !== false ? $json : 'null');
    }

    /**
     * @param array<string,mixed>|null $data
     * @param array<string,string> $extraHeaders
     */
    private function errorResponse(
        int $statusCode,
        string $message,
        ?array $data = null,
        bool $includeProtocolHeaders = false,
        array $extraHeaders = [],
    ): BlogApiResponse {
        $payload = [
            'statusCode' => $statusCode,
            'statusMessage' => $message,
            'message' => $message,
        ];
        if ($data !== null) {
            $payload['data'] = $data;
        }

        return $this->jsonResponse($statusCode, $payload, $extraHeaders, $includeProtocolHeaders);
    }

    private function uploadUrlPrefix(): string
    {
        $prefix = '/' . trim($this->config->uploadUrlPrefix, '/');

        return $prefix === '/' ? '/uploads' : $prefix;
    }

    private static function requireObjectId(string $id, string $message): string
    {
        if (!PostUrl::isObjectId($id)) {
            throw new ApiHttpException(404, $message);
        }

        return strtolower($id);
    }

    /**
     * @return array<string,mixed>
     */
    private static function decodeJsonBody(?string $rawBody): array
    {
        if ($rawBody === null || trim($rawBody) === '') {
            return [];
        }
        $decoded = json_decode($rawBody, true);
        if (!is_array($decoded) || array_is_list($decoded)) {
            throw new ApiHttpException(400, 'invalid request body');
        }

        return $decoded;
    }

    /**
     * Fold legacy top-level `bibliography`/`citationStyle` fields into `body` YAML frontmatter
     * when `body` does not already carry citation frontmatter.
     *
     * @param array<string,mixed> $rawBody
     */
    private static function foldLegacyCitationFields(array $rawBody, string $content): string
    {
        $hasBib = array_key_exists('bibliography', $rawBody);
        $hasStyle = array_key_exists('citationStyle', $rawBody);
        if (!$hasBib && !$hasStyle) {
            return $content;
        }

        $legacyBib = null;
        if ($hasBib) {
            if ($rawBody['bibliography'] === null) {
                $legacyBib = null;
            } elseif (is_string($rawBody['bibliography'])) {
                if (strlen($rawBody['bibliography']) > BlogHelper::MAX_BIBLIOGRAPHY_BYTES) {
                    throw new ApiHttpException(400, 'bibliography too large');
                }
                $normalized = str_replace(["\r\n", "\r"], "\n", $rawBody['bibliography']);
                $legacyBib = trim($normalized) !== '' ? $normalized : null;
            } else {
                throw new ApiHttpException(400, 'invalid bibliography');
            }
        }

        $legacyStyle = null;
        if ($hasStyle) {
            if ($rawBody['citationStyle'] === null || $rawBody['citationStyle'] === '') {
                $legacyStyle = null;
            } elseif (is_string($rawBody['citationStyle'])) {
                $trimmed = strtolower(trim($rawBody['citationStyle']));
                if ($trimmed === '') {
                    $legacyStyle = null;
                } else {
                    $normalizedStyle = BlogHelper::normalizeCitationStyle($trimmed);
                    if ($normalizedStyle === null) {
                        throw new ApiHttpException(400, 'invalid citation style');
                    }
                    $legacyStyle = $normalizedStyle;
                }
            } else {
                throw new ApiHttpException(400, 'invalid citation style');
            }
        }

        $extracted = CitationFrontmatter::extract($content);
        if ($extracted['frontmatter'] !== null) {
            return $content;
        }

        return CitationFrontmatter::embed($extracted['body'], $legacyBib, $legacyStyle);
    }

    /**
     * @param array<string,mixed> $body
     * @return array{
     *   title:string,
     *   body:string,
     *   summary:string,
     *   status:string,
     *   excludeFromRss:?bool,
     *   tags:list<string>,
     *   publishedAt:?\DateTimeImmutable,
     *   slug:?string
     * }
     */
    private static function validatePostInput(array $body): array
    {
        $title = is_string($body['title'] ?? null) ? trim($body['title']) : '';
        $rawContent = is_string($body['body'] ?? null) ? $body['body'] : '';
        $status = $body['status'] ?? null;
        if (!is_string($status) || !in_array($status, BlogHelper::POST_STATUSES, true)) {
            throw new ApiHttpException(400, 'invalid post status');
        }
        $excludeFromRss = null;
        if (array_key_exists('excludeFromRss', $body)) {
            if ($body['excludeFromRss'] === null) {
                $excludeFromRss = false;
            } elseif (is_bool($body['excludeFromRss'])) {
                $excludeFromRss = $body['excludeFromRss'];
            } else {
                throw new ApiHttpException(400, 'invalid excludeFromRss');
            }
        }
        $slug = null;
        if (array_key_exists('slug', $body) && $body['slug'] !== null && $body['slug'] !== '') {
            if (!is_string($body['slug'])) {
                throw new ApiHttpException(400, 'invalid post slug');
            }
            $trimmedSlug = strtolower(trim($body['slug']));
            if ($trimmedSlug !== '') {
                if (!PostUrl::isValidSlug($trimmedSlug)) {
                    throw new ApiHttpException(400, 'invalid post slug');
                }
                $slug = $trimmedSlug;
            }
        }
        $content = self::foldLegacyCitationFields($body, $rawContent);
        if (BlogHelper::isLivePostStatus($status) && ($title === '' || trim(CitationFrontmatter::strip($content)) === '')) {
            throw new ApiHttpException(400, 'title and body are required');
        }

        $tags = BlogHelper::normalizeTags($body['tags'] ?? []);
        $publishedAt = null;
        if (isset($body['publishedAt']) && is_string($body['publishedAt']) && trim($body['publishedAt']) !== '') {
            $publishedAt = BlogHelper::parseDateTime($body['publishedAt']);
            if ($publishedAt === null) {
                throw new ApiHttpException(400, 'invalid published date');
            }
        } elseif (array_key_exists('publishedAt', $body) && $body['publishedAt'] !== null && $body['publishedAt'] !== '') {
            throw new ApiHttpException(400, 'invalid published date');
        }

        return [
            'title' => $title,
            'body' => $content,
            'summary' => is_string($body['summary'] ?? null) ? trim($body['summary']) : '',
            'status' => $status,
            'excludeFromRss' => $excludeFromRss,
            'tags' => $tags,
            'publishedAt' => $publishedAt,
            'slug' => $slug,
        ];
    }

    /**
     * @param array<string,mixed> $body
     * @return array{
     *   title:string,
     *   summary?:string,
     *   body:string,
     *   tags:list<string>,
     *   publishedAt:?string
     * }
     */
    private static function parseDraftInput(array $body, ?string $fallbackPublishedAt): array
    {
        $title = is_string($body['title'] ?? null) ? trim($body['title']) : '';
        $rawContent = is_string($body['body'] ?? null) ? $body['body'] : '';
        $content = self::foldLegacyCitationFields($body, $rawContent);
        $tags = BlogHelper::normalizeTags($body['tags'] ?? []);

        if (!array_key_exists('publishedAt', $body)) {
            $publishedAt = $fallbackPublishedAt !== null && $fallbackPublishedAt !== ''
                ? BlogHelper::formatIso(BlogHelper::parseDateTime($fallbackPublishedAt))
                : null;
        } elseif ($body['publishedAt'] === null || $body['publishedAt'] === '') {
            $publishedAt = null;
        } elseif (is_string($body['publishedAt'])) {
            $parsed = BlogHelper::parseDateTime($body['publishedAt']);
            if ($parsed === null) {
                throw new ApiHttpException(400, 'invalid published date');
            }
            $publishedAt = BlogHelper::formatIso($parsed);
        } else {
            throw new ApiHttpException(400, 'invalid published date');
        }

        $result = [
            'title' => $title,
            'body' => $content,
            'tags' => $tags,
            'publishedAt' => $publishedAt,
        ];
        if (array_key_exists('summary', $body) && is_string($body['summary'])) {
            $result['summary'] = trim($body['summary']);
        }

        return $result;
    }

    /**
     * @param array<string,mixed> $body
     * @return array{name:string,url:string,description:?string,image:?string,sort:int,isActive:bool}
     */
    private static function validateLinkInput(array $body): array
    {
        $name = is_string($body['name'] ?? null) ? trim($body['name']) : '';
        $url = is_string($body['url'] ?? null) ? trim($body['url']) : '';
        if ($name === '' || preg_match('/\Ahttps?:\/\//i', $url) !== 1) {
            throw new ApiHttpException(400, 'name and a valid http(s) url are required');
        }
        $sort = is_numeric($body['sort'] ?? null) ? (int) $body['sort'] : 0;

        return [
            'name' => $name,
            'url' => $url,
            'description' => is_string($body['description'] ?? null) && trim($body['description']) !== ''
                ? trim($body['description'])
                : null,
            'image' => is_string($body['image'] ?? null) && trim($body['image']) !== ''
                ? trim($body['image'])
                : null,
            'sort' => $sort,
            'isActive' => ($body['isActive'] ?? true) !== false,
        ];
    }

    /**
     * @param array<string,mixed> $rawBody
     */
    private static function requestedPublishedAt(
        array $rawBody,
        ?\DateTimeImmutable $parsed,
        ?\DateTimeImmutable $fallback,
    ): ?\DateTimeImmutable {
        if ($parsed !== null) {
            return $parsed;
        }
        if (array_key_exists('publishedAt', $rawBody) && ($rawBody['publishedAt'] === null || $rawBody['publishedAt'] === '')) {
            return null;
        }

        return $fallback;
    }

    private static function cleanString(mixed $raw, int $maxLength): string
    {
        if (!is_string($raw)) {
            return '';
        }

        return mb_substr(trim($raw), 0, $maxLength, 'UTF-8');
    }

    /**
     * @param array<string,mixed> $server
     */
    private static function extractClientIp(array $server): string
    {
        $forwarded = $server['HTTP_X_FORWARDED_FOR'] ?? null;
        if (is_string($forwarded) && trim($forwarded) !== '') {
            $parts = array_values(array_filter(array_map('trim', explode(',', $forwarded)), static fn(string $p): bool => $p !== ''));
            if ($parts !== []) {
                return $parts[count($parts) - 1];
            }
        }
        $addr = trim((string) ($server['REMOTE_ADDR'] ?? ''));

        return $addr !== '' ? $addr : '127.0.0.1';
    }

    /**
     * @param array<string,mixed> $server
     */
    private static function isSecureRequest(array $server): bool
    {
        $https = strtolower((string) ($server['HTTPS'] ?? ''));
        $proto = strtolower((string) ($server['HTTP_X_FORWARDED_PROTO'] ?? ''));

        return $https === 'on' || $https === '1' || $proto === 'https';
    }
}
