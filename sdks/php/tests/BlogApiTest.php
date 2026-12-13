<?php

declare(strict_types=1);

namespace BlogStudio\Blog\Tests;

use BlogStudio\Blog\Auth\AdminAuthenticatorInterface;
use BlogStudio\Blog\BibtexCitations;
use BlogStudio\Blog\BlogAi;
use BlogStudio\Blog\BlogApiResponse;
use BlogStudio\Blog\BlogApiRouter;
use BlogStudio\Blog\BlogAuth;
use BlogStudio\Blog\BlogConfig;
use BlogStudio\Blog\BlogHelper;
use BlogStudio\Blog\CitationFrontmatter;
use BlogStudio\Blog\PostUrl;
use BlogStudio\Blog\Storage\BlogUploadStorageInterface;
use BlogStudio\Blog\Tests\Fixtures\JsonFileBlogStore;
use BlogStudio\Blog\Tests\Fixtures\LocalTestUploadStorage;
use BlogStudio\Blog\Tests\Fixtures\SimpleMarkdown;
use PHPUnit\Framework\TestCase;

final class BlogApiTest extends TestCase
{
    private string $tempDir;
    private JsonFileBlogStore $store;
    private LocalTestUploadStorage $uploads;
    private BlogConfig $config;
    private BlogApiRouter $router;

    /** @var callable(string, array<string,mixed>, string, int): array{status:int,body:string}|null */
    private $aiTransport = null;

    protected function setUp(): void
    {
        $this->tempDir = sys_get_temp_dir() . '/blog-studio-php-test-' . bin2hex(random_bytes(4));
        mkdir($this->tempDir, 0775, true);

        $this->store = new JsonFileBlogStore($this->tempDir . '/store.json');
        $this->uploads = new LocalTestUploadStorage($this->tempDir . '/uploads', '/uploads');
        $this->config = new BlogConfig(
            siteUrl: 'https://example.com',
            siteTitle: 'Test Blog',
            features: ['posts' => true, 'comments' => true, 'links' => true],
            apiToken: 'bearer-secret-token-123456',
            adminUsername: 'admin',
            adminPasswordHash: password_hash('correct-horse', PASSWORD_BCRYPT),
            sessionSecret: 'test-session-secret',
            ai: ['apiKey' => 'sk-test-123', 'model' => 'gpt-4o-mini'],
        );

        $ai = new BlogAi(
            $this->config,
            $this->store,
            function (string $url, array $payload, string $key, int $timeout): array {
                if ($this->aiTransport !== null) {
                    return ($this->aiTransport)($url, $payload, $key, $timeout);
                }

                return ['status' => 500, 'body' => 'no mock configured'];
            }
        );

        $this->router = new BlogApiRouter(
            config: $this->config,
            store: $this->store,
            uploads: $this->uploads,
            ai: $ai,
            renderPostBody: static fn(string $md, array $ctx): string => BibtexCitations::renderMarkdownWithCitations($md, [
                'renderMarkdown' => [SimpleMarkdown::class, 'render'],
                'locale' => (string) ($ctx['locale'] ?? 'en'),
            ]),
            verifyCommentSubmission: static function (array $body): array {
                if (($body['guard'] ?? '') !== 'allow') {
                    return [
                        'ok' => false,
                        'status' => 400,
                        'message' => 'guard failed',
                        'data' => ['code' => 'GUARD_FAILED'],
                    ];
                }

                return ['ok' => true];
            },
            checkRateLimit: fn(string $bucket, int $windowMs, int $max): bool => $this->store->hitRateLimit($bucket, $windowMs, $max),
            clearRateLimit: fn(string $bucket) => $this->store->clearRateLimit($bucket),
        );
    }

    protected function tearDown(): void
    {
        $this->rmRecursive($this->tempDir);
    }

    private function rmRecursive(string $path): void
    {
        if (!file_exists($path)) {
            return;
        }
        if (is_dir($path)) {
            foreach (scandir($path) ?: [] as $entry) {
                if ($entry !== '.' && $entry !== '..') {
                    $this->rmRecursive($path . '/' . $entry);
                }
            }
            rmdir($path);

            return;
        }
        unlink($path);
    }

    public function testAdminAuthRateLimitDualHeadersManifestAndCustomAuthenticator(): void
    {
        $unauth = $this->router->handle(['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/api/admin/posts']);
        self::assertSame(401, $unauth->status);
        self::assertSame('2.2.4', BlogHelper::CLI_VERSION);
        self::assertSame(BlogHelper::CLI_VERSION, $unauth->headers['X-Blog-Studio-Cli-Version'] ?? null);
        self::assertSame(BlogHelper::CLI_VERSION, $unauth->headers['X-Mxr612-Cli-Version'] ?? null);
        self::assertSame((string) BlogHelper::PROTOCOL_VERSION, $unauth->headers['X-Blog-Studio-Protocol-Version'] ?? null);

        // /api/comments/challenge is not handled by the slimmed SDK router
        $chRes = $this->router->handle(['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/api/comments/challenge'], ['slug' => 'x']);
        self::assertSame(404, $chRes->status);

        for ($i = 0; $i < 10; $i++) {
            $bad = $this->router->handle(
                ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/login', 'REMOTE_ADDR' => '203.0.113.5'],
                [],
                [],
                json_encode(['username' => 'admin', 'password' => 'wrong']) ?: ''
            );
            self::assertSame(401, $bad->status);
        }
        $throttled = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/login', 'REMOTE_ADDR' => '203.0.113.5'],
            [],
            [],
            json_encode(['username' => 'admin', 'password' => 'correct-horse']) ?: ''
        );
        self::assertSame(429, $throttled->status);

        $ok = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/login', 'REMOTE_ADDR' => '203.0.113.6', 'HTTPS' => 'on'],
            [],
            [],
            json_encode(['username' => 'admin', 'password' => 'correct-horse']) ?: ''
        );
        self::assertSame(200, $ok->status);
        $setCookie = $ok->headers['Set-Cookie'] ?? '';
        self::assertStringContainsString('admin_session=', $setCookie);
        self::assertStringContainsString('HttpOnly', $setCookie);
        self::assertStringContainsString('Secure', $setCookie);
        preg_match('/admin_session=([^;]+)/', $setCookie, $m);
        $cookieVal = urldecode($m[1] ?? '');

        $authedList = $this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/api/admin/posts'],
            [],
            [BlogAuth::COOKIE_NAME => $cookieVal]
        );
        self::assertSame(200, $authedList->status);
        self::assertSame('[]', $authedList->body);

        // Custom AdminAuthenticatorInterface check
        $customAuth = new class implements AdminAuthenticatorInterface {
            public function verifyCredentials(string $username, string $password): bool
            {
                return $username === 'custom' && $password === 'pw';
            }
        };
        $blogAuth = new BlogAuth($this->config, $this->store, $customAuth);
        self::assertTrue($blogAuth->verifyCredentials('custom', 'pw'));
        self::assertFalse($blogAuth->verifyCredentials('custom', 'nope'));

        $headers = ['HTTP_AUTHORIZATION' => 'Bearer bearer-secret-token-123456'];
        $manifest = $this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/api/admin/cli/manifest'] + $headers
        );
        self::assertSame(200, $manifest->status);
        $manifestJson = json_decode($manifest->body, true);
        self::assertSame('2.2.4', $manifestJson['version']);
        self::assertSame(['posts' => true, 'comments' => true, 'links' => true], $manifestJson['features']);
        self::assertContains('links.crud', $manifestJson['capabilities']);

        $bundle = $this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/api/admin/cli/bundle'] + $headers
        );
        self::assertSame(501, $bundle->status);
    }

    public function testPostsCrudCitationFrontmatterAiPreservationAndUploads(): void
    {
        $bib = "@article{smith2024,\n  author = {Smith, Alice},\n  title = {Test Study},\n  journal = {J},\n  year = {2024}\n}";

        $this->aiTransport = function (string $url, array $payload): array {
            $sys = (string) ($payload['messages'][0]['content'] ?? '');
            $userJson = json_decode((string) ($payload['messages'][1]['content'] ?? '{}'), true);
            // Frontmatter citations must be stripped before hitting AI endpoints
            self::assertStringNotContainsString('@article{smith2024', (string) ($userJson['body'] ?? ''));

            if (str_contains($sys, 'Create concise summaries')) {
                return [
                    'status' => 200,
                    'body' => json_encode([
                        'choices' => [['message' => ['content' => json_encode(['zh' => 'AI 中文摘要', 'en' => 'AI English summary'])]]],
                    ]) ?: '',
                ];
            }

            return [
                'status' => 200,
                'body' => json_encode([
                    'choices' => [['message' => ['content' => json_encode([
                        'title' => 'Translated Title',
                        'summary' => 'Translated Summary',
                        'body' => "# Heading\n\nTranslated English markdown body referencing [@smith2024].",
                    ])]]],
                ]) ?: '',
            ];
        };

        $headers = ['HTTP_AUTHORIZATION' => 'Bearer bearer-secret-token-123456'];

        // Live post with ONLY citation frontmatter (empty markdown body) must be rejected
        $emptyStripped = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/posts'] + $headers,
            [],
            [],
            json_encode([
                'title' => 'Empty Stripped',
                'body' => CitationFrontmatter::embed('', $bib, 'apa'),
                'status' => 'published',
            ]) ?: ''
        );
        self::assertSame(400, $emptyStripped->status);

        $createRes = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/posts'] + $headers,
            [],
            [],
            json_encode([
                'title' => '测试文章',
                'summary' => '',
                'body' => "# 标题\n\n这里是一段测试中文正文 [@smith2024]，包含足够多汉字用来触发语言检测。",
                'status' => 'draft',
                'tags' => ['ai', 'cli', 'ai'],
            ]) ?: ''
        );
        self::assertSame(200, $createRes->status);
        $created = json_decode($createRes->body, true);
        self::assertStringStartsWith('draft-', $created['slug']);
        self::assertSame(['ai', 'cli'], $created['tags']);

        $id = (string) $created['id'];
        // Legacy top-level bibliography/citationStyle on write are folded into body YAML frontmatter
        $pubRes = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$id}"] + $headers,
            [],
            [],
            json_encode([
                'title' => '测试文章',
                'summary' => '',
                'body' => "# 标题\n\n这里是一段测试中文正文 [@smith2024]，包含足够多汉字用来触发语言检测。",
                'status' => 'published',
                'tags' => ['ai'],
                'bibliography' => $bib,
                'citationStyle' => 'apa',
            ]) ?: ''
        );
        self::assertSame(200, $pubRes->status);
        $pubPost = json_decode($pubRes->body, true);
        self::assertStringNotContainsString('draft-', $pubPost['slug']);
        self::assertArrayNotHasKey('bibliography', $pubPost);
        self::assertSame($bib, CitationFrontmatter::extract($pubPost['body'])['bibliography']);
        self::assertNotNull($pubRes->afterSend);
        ($pubRes->afterSend)();

        $afterAi = $this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => "/api/admin/posts/{$id}"] + $headers
        );
        $enriched = json_decode($afterAi->body, true);
        self::assertSame('AI 中文摘要', $enriched['summary']);
        self::assertSame('Translated Title', $enriched['translations']['en']['title']);
        self::assertSame($bib, CitationFrontmatter::extract($enriched['translations']['en']['body'])['bibliography']);

        // Identical staged draft with frontmatter clears draft cleanly
        $noopDraft = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$id}/draft"] + $headers,
            [],
            [],
            json_encode([
                'title' => '测试文章',
                'body' => CitationFrontmatter::embed(
                    "# 标题\n\n这里是一段测试中文正文 [@smith2024]，包含足够多汉字用来触发语言检测。\r\n",
                    $bib,
                    'apa'
                ),
                'tags' => ['ai'],
            ]) ?: ''
        );
        self::assertSame(200, $noopDraft->status);
        self::assertNull(json_decode($noopDraft->body, true)['draft']);

        // Staged draft & discard
        $stageRes = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$id}/draft"] + $headers,
            [],
            [],
            json_encode(['title' => 'Staged Title', 'body' => 'Staged body', 'tags' => ['staged']]) ?: ''
        );
        self::assertSame(200, $stageRes->status);
        self::assertSame('Staged Title', json_decode($stageRes->body, true)['draft']['title']);

        $discardRes = $this->router->handle(
            ['REQUEST_METHOD' => 'DELETE', 'REQUEST_URI' => "/api/admin/posts/{$id}/draft"] + $headers
        );
        self::assertNull(json_decode($discardRes->body, true)['draft']);

        // Public post HTML includes rendered citations from body frontmatter
        $publicSlug = PostUrl::publicSlug($enriched);
        self::assertSame(PostUrl::encodePostId($id) . '-translated-title', $publicSlug);
        $pubGet = $this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => "/api/posts/{$publicSlug}?locale=en"],
            ['locale' => 'en']
        );
        self::assertSame(200, $pubGet->status);
        $pubJson = json_decode($pubGet->body, true);
        self::assertSame($publicSlug, $pubJson['publicSlug']);
        self::assertStringContainsString('<h1>Heading</h1>', $pubJson['body']);
        self::assertStringContainsString('Smith, 2024', $pubJson['body']);
        self::assertArrayNotHasKey('translations', $pubJson);
        self::assertArrayNotHasKey('draft', $pubJson);
        self::assertArrayNotHasKey('bibliography', $pubJson);

        $pubGetZh = $this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => "/api/posts/{$publicSlug}?locale=zh"],
            ['locale' => 'zh']
        );
        self::assertSame(200, $pubGetZh->status);
        $pubZhJson = json_decode($pubGetZh->body, true);
        self::assertSame('测试文章', $pubZhJson['title']);
        self::assertSame($publicSlug, $pubZhJson['publicSlug']);
        self::assertArrayNotHasKey('translations', $pubZhJson);

        // Upload & serve + traversal rejection
        $pngBytes = "\x89PNG\r\n\x1a\n" . str_repeat("\0", 24);
        $tmpPng = $this->tempDir . '/src.png';
        file_put_contents($tmpPng, $pngBytes);
        $upRes = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/upload'] + $headers,
            [],
            [],
            null,
            ['file' => ['name' => 'demo.png', 'type' => 'image/png', 'tmp_name' => $tmpPng, 'error' => UPLOAD_ERR_OK]]
        );
        self::assertSame(200, $upRes->status);
        $upUrl = json_decode($upRes->body, true)['url'];
        $serveRes = $this->router->handle(['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => $upUrl]);
        self::assertSame(200, $serveRes->status);
        self::assertSame($pngBytes, $serveRes->body);

        $badServe = $this->router->handle(['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/uploads/..%2Fsecret.png']);
        self::assertSame(400, $badServe->status);

        // Friend links CRUD + duplicate 409
        $linkRes = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/links'] + $headers,
            [],
            [],
            json_encode(['name' => 'Alice', 'url' => 'https://alice.example', 'sort' => 1, 'isActive' => true]) ?: ''
        );
        self::assertSame(200, $linkRes->status);
        $link = json_decode($linkRes->body, true);

        $dupLink = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/links'] + $headers,
            [],
            [],
            json_encode(['name' => 'Alice 2', 'url' => 'https://alice.example']) ?: ''
        );
        self::assertSame(409, $dupLink->status);

        $pubLinks = $this->router->handle(['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/api/links']);
        self::assertCount(1, json_decode($pubLinks->body, true));

        $updLink = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => '/api/admin/links/' . $link['id']] + $headers,
            [],
            [],
            json_encode(['name' => 'Alice Updated', 'url' => 'https://alice.example', 'sort' => 2, 'isActive' => false]) ?: ''
        );
        self::assertSame(200, $updLink->status);
        self::assertCount(0, json_decode($this->router->handle(['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/api/links'])->body, true));

        $delLink = $this->router->handle(
            ['REQUEST_METHOD' => 'DELETE', 'REQUEST_URI' => '/api/admin/links/' . $link['id']] + $headers
        );
        self::assertSame(200, $delLink->status);

        // Archive post
        $delPost = $this->router->handle(['REQUEST_METHOD' => 'DELETE', 'REQUEST_URI' => "/api/admin/posts/{$id}"] + $headers);
        self::assertSame('archived', json_decode($delPost->body, true)['status']);
    }

    public function testUpload501AndStoreOnlyCdnAdapter(): void
    {
        $headers = ['HTTP_AUTHORIZATION' => 'Bearer bearer-secret-token-123456'];
        $pngBytes = "\x89PNG\r\n\x1a\n" . str_repeat("\0", 24);
        $tmpPng = $this->tempDir . '/cdn.png';
        file_put_contents($tmpPng, $pngBytes);
        $files = ['file' => ['name' => 'cdn.png', 'type' => 'image/png', 'tmp_name' => $tmpPng, 'error' => UPLOAD_ERR_OK]];

        // Unconfigured uploads returns 501
        $unconfigured = new BlogApiRouter($this->config, $this->store);
        self::assertFalse($unconfigured->isHandledPath('/uploads/test.png'));
        $res501 = $unconfigured->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/upload'] + $headers,
            [],
            [],
            null,
            $files
        );
        self::assertSame(501, $res501->status);

        // Store-only upload adapter (e.g. S3/CDN) omits /uploads serving
        $cdnUploads = new class implements BlogUploadStorageInterface {
            public function store(string $filename, string $bytes, string $contentType): array
            {
                return ['url' => 'https://cdn.example.test/' . $filename];
            }
        };
        $cdnRouter = new BlogApiRouter($this->config, $this->store, uploads: $cdnUploads);
        self::assertFalse($cdnRouter->isHandledPath('/uploads/test.png'));

        $upOk = $cdnRouter->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/upload'] + $headers,
            [],
            [],
            null,
            $files
        );
        self::assertSame(200, $upOk->status);
        $cdnUrl = (string) (json_decode($upOk->body, true)['url'] ?? '');
        self::assertStringStartsWith('https://cdn.example.test/', $cdnUrl);

        $serveMiss = $cdnRouter->handle(['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/uploads/anything.png']);
        self::assertSame(404, $serveMiss->status);
    }

    public function testCommentHooksSpamCascadeAndFeatureFlags(): void
    {
        $headers = ['HTTP_AUTHORIZATION' => 'Bearer bearer-secret-token-123456'];
        $createRes = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/posts'] + $headers,
            [],
            [],
            json_encode([
                'title' => 'Comment Target',
                'summary' => 'S',
                'body' => 'Body content',
                'status' => 'published',
                'tags' => [],
            ]) ?: ''
        );
        $post = json_decode($createRes->body, true);
        $slug = PostUrl::publicSlug($post);

        // Rejected by verifyCommentSubmission hook
        $rejected = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => "/api/posts/{$slug}/comments", 'REMOTE_ADDR' => '192.0.2.9'],
            [],
            [],
            json_encode(['author' => 'Bot', 'body' => 'Bad']) ?: ''
        );
        self::assertSame(400, $rejected->status);
        self::assertSame('GUARD_FAILED', json_decode($rejected->body, true)['data']['code'] ?? null);

        self::assertSame(200, $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => "/api/posts/{$slug}/comments", 'REMOTE_ADDR' => '192.0.2.10'],
            [],
            [],
            json_encode([
                'author' => 'Alice',
                'email' => 'alice@spammer.biz',
                'url' => 'https://spammer.biz/promo',
                'body' => 'Check https://example.com/ok and https://spammer.biz/deal',
                'guard' => 'allow',
            ]) ?: ''
        )->status);

        self::assertSame(200, $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => "/api/posts/{$slug}/comments", 'REMOTE_ADDR' => '192.0.2.12'],
            [],
            [],
            json_encode([
                'author' => 'Bob',
                'body' => 'Visit https://sub.spammer.biz/deal',
                'guard' => 'allow',
            ]) ?: ''
        )->status);

        $listJson = json_decode($this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/api/admin/comments'] + $headers
        )->body, true);
        $alice = array_values(array_filter($listJson['items'], static fn(array $c): bool => $c['author'] === 'Alice'))[0];

        $spamRes = $this->router->handle(
            ['REQUEST_METHOD' => 'PATCH', 'REQUEST_URI' => '/api/admin/comments/' . $alice['id'], 'HTTP_HOST' => 'example.com'] + $headers,
            [],
            [],
            json_encode(['status' => 'spam']) ?: ''
        );
        self::assertSame(200, $spamRes->status);
        $spamJson = json_decode($spamRes->body, true);
        self::assertSame(1, $spamJson['cascadedCount']);
        $ruleValues = array_column($spamJson['addedRules'], 'value');
        self::assertContains('alice@spammer.biz', $ruleValues);
        self::assertContains('spammer.biz', $ruleValues);
        self::assertNotContains('example.com', $ruleValues);

        // Disabled feature enforcement on a separate router instance
        $limitedCfg = new BlogConfig(
            features: ['posts' => true, 'comments' => false, 'links' => false],
            apiToken: 'tok',
        );
        $limitedRouter = new BlogApiRouter($limitedCfg, $this->store);
        $disabledLinks = $limitedRouter->handle([
            'REQUEST_METHOD' => 'GET',
            'REQUEST_URI' => '/api/admin/links',
            'HTTP_AUTHORIZATION' => 'Bearer tok',
        ]);
        self::assertSame(404, $disabledLinks->status);
        self::assertSame(['code' => 'FEATURE_DISABLED', 'feature' => 'links'], json_decode($disabledLinks->body, true)['data']);
    }

    public function testEmitOutputsBodyAndCatchesAfterSendExceptions(): void
    {
        $logFile = $this->tempDir . '/php-error.log';
        $prevLog = ini_set('error_log', $logFile);
        $afterSendRan = false;

        $response = new BlogApiResponse(
            200,
            ['Content-Type' => 'application/json; charset=utf-8'],
            '{"ok":true}',
            static function () use (&$afterSendRan): void {
                $afterSendRan = true;
                throw new \RuntimeException('simulated afterSend failure');
            }
        );

        ob_start();
        try {
            $response->emit();
            $output = ob_get_clean();
        } catch (\Throwable $e) {
            ob_end_clean();
            if ($prevLog !== false) {
                ini_set('error_log', $prevLog);
            } else {
                ini_restore('error_log');
            }
            throw $e;
        }

        if ($prevLog !== false) {
            ini_set('error_log', $prevLog);
        } else {
            ini_restore('error_log');
        }

        self::assertSame('{"ok":true}', $output);
        self::assertTrue($afterSendRan);
        self::assertFileExists($logFile);
        self::assertStringContainsString('simulated afterSend failure', (string) file_get_contents($logFile));
    }

    public function testRequestedSharedSlugAndConflictHandling(): void
    {
        $headers = ['HTTP_AUTHORIZATION' => 'Bearer bearer-secret-token-123456'];

        $createOne = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/posts'] + $headers,
            [],
            [],
            json_encode([
                'title' => 'Shared Slug One',
                'body' => 'Body one',
                'status' => 'hidden',
                'slug' => 'shared-slug-11223344',
            ]) ?: ''
        );
        self::assertSame(200, $createOne->status);
        $postOne = json_decode($createOne->body, true);
        self::assertSame('shared-slug-11223344', $postOne['slug']);

        // Duplicate slug on create -> 409
        $dupCreate = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/posts'] + $headers,
            [],
            [],
            json_encode([
                'title' => 'Dup Create',
                'body' => 'Body dup',
                'status' => 'draft',
                'slug' => 'shared-slug-11223344',
            ]) ?: ''
        );
        self::assertSame(409, $dupCreate->status);

        // Create second draft then update slug cleanly
        $createTwo = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/posts'] + $headers,
            [],
            [],
            json_encode([
                'title' => 'Draft Two',
                'body' => 'Body two',
                'status' => 'draft',
            ]) ?: ''
        );
        self::assertSame(200, $createTwo->status);
        $postTwo = json_decode($createTwo->body, true);
        $idTwo = (string) $postTwo['id'];

        $dupUpdate = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$idTwo}"] + $headers,
            [],
            [],
            json_encode([
                'title' => 'Draft Two',
                'body' => 'Body two',
                'status' => 'draft',
                'slug' => 'shared-slug-11223344',
            ]) ?: ''
        );
        self::assertSame(409, $dupUpdate->status);

        $alignTwo = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$idTwo}"] + $headers,
            [],
            [],
            json_encode([
                'title' => 'Draft Two',
                'body' => 'Body two',
                'status' => 'draft',
                'slug' => 'aligned-two-aabbccdd',
            ]) ?: ''
        );
        self::assertSame(200, $alignTwo->status);
        self::assertSame('aligned-two-aabbccdd', json_decode($alignTwo->body, true)['slug']);
    }

    public function testSummaryInStagedDraftsAndExplicitClearing(): void
    {
        $headers = ['HTTP_AUTHORIZATION' => 'Bearer bearer-secret-token-123456'];

        $createRes = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/posts'] + $headers,
            [],
            [],
            json_encode([
                'title' => 'PHP Summary Post',
                'summary' => 'Initial PHP summary',
                'body' => 'Initial body',
                'status' => 'published',
                'tags' => ['php'],
            ]) ?: ''
        );
        self::assertSame(200, $createRes->status);
        $created = json_decode($createRes->body, true);
        $id = (string) $created['id'];

        $stageRes = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$id}/draft"] + $headers,
            [],
            [],
            json_encode([
                'title' => 'PHP Summary Post',
                'summary' => 'Staged PHP summary',
                'body' => 'Initial body',
                'tags' => ['php'],
            ]) ?: ''
        );
        self::assertSame(200, $stageRes->status);
        $staged = json_decode($stageRes->body, true);
        self::assertSame('Initial PHP summary', $staged['summary']);
        self::assertSame('Staged PHP summary', $staged['draft']['summary']);

        $revertRes = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$id}/draft"] + $headers,
            [],
            [],
            json_encode([
                'title' => 'PHP Summary Post',
                'summary' => 'Initial PHP summary',
                'body' => 'Initial body',
                'tags' => ['php'],
            ]) ?: ''
        );
        self::assertSame(200, $revertRes->status);
        self::assertNull(json_decode($revertRes->body, true)['draft']);

        $clearRes = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$id}"] + $headers,
            [],
            [],
            json_encode([
                'title' => 'PHP Summary Post',
                'summary' => '',
                'body' => 'Initial body',
                'status' => 'published',
                'tags' => ['php'],
            ]) ?: ''
        );
        self::assertSame(200, $clearRes->status);
        self::assertSame('', json_decode($clearRes->body, true)['summary']);
    }

    public function testAuthorSummaryIsProtectedWhileAiSummaryRefreshesOnContentUpdate(): void
    {
        $summaryCalls = 0;
        $translateCalls = 0;
        $this->aiTransport = function (string $url, array $payload) use (&$summaryCalls, &$translateCalls): array {
            $sys = (string) ($payload['messages'][0]['content'] ?? '');
            $userJson = json_decode((string) ($payload['messages'][1]['content'] ?? '{}'), true);

            if (str_contains($sys, 'Create concise summaries')) {
                $summaryCalls += 1;
                $n = $summaryCalls;

                return [
                    'status' => 200,
                    'body' => json_encode([
                        'choices' => [['message' => ['content' => json_encode([
                            'zh' => "AI 中文摘要 #{$n}",
                            'en' => "AI English summary #{$n}",
                        ])]]],
                    ]) ?: '',
                ];
            }

            $translateCalls += 1;
            $t = $translateCalls;

            return [
                'status' => 200,
                'body' => json_encode([
                    'choices' => [['message' => ['content' => json_encode([
                        'title' => "Translated Title #{$t}",
                        'summary' => 'Translated: ' . (string) ($userJson['summary'] ?? ''),
                        'body' => "Translated body #{$t}",
                    ])]]],
                ]) ?: '',
            ];
        };

        $headers = ['HTTP_AUTHORIZATION' => 'Bearer bearer-secret-token-123456'];

        // 1. Draft with author summary -> summarySource = 'author'
        $createRes = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/posts'] + $headers,
            [],
            [],
            json_encode([
                'title' => '中文测试文章',
                'summary' => '人工撰写的初始摘要',
                'body' => '这是一段包含足够多汉字的中文初始正文，确保语种识别稳定。',
                'status' => 'draft',
                'tags' => ['php'],
            ]) ?: ''
        );
        self::assertSame(200, $createRes->status);
        $created = json_decode($createRes->body, true);
        $id = (string) $created['id'];
        self::assertSame('author', $created['translations']['zh']['summarySource'] ?? null);
        self::assertSame(0, $summaryCalls);

        // 2. Publish with body update while keeping author summary -> AI summary must NOT overwrite it
        $pubRes = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$id}"] + $headers,
            [],
            [],
            json_encode([
                'title' => '中文测试文章',
                'summary' => '人工撰写的初始摘要',
                'body' => '这是一段修改后的中文正文，包含足够多汉字确保依然识别为中文。',
                'status' => 'published',
                'tags' => ['php'],
            ]) ?: ''
        );
        self::assertSame(200, $pubRes->status);
        if ($pubRes->afterSend !== null) {
            ($pubRes->afterSend)();
        }
        self::assertSame(0, $summaryCalls);
        self::assertSame(1, $translateCalls);

        $afterPub = json_decode($this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => "/api/admin/posts/{$id}"] + $headers
        )->body, true);
        self::assertSame('人工撰写的初始摘要', $afterPub['summary']);
        self::assertSame('author', $afterPub['translations']['zh']['summarySource'] ?? null);
        self::assertSame('Translated: 人工撰写的初始摘要', $afterPub['translations']['en']['summary'] ?? null);
        self::assertSame('ai', $afterPub['translations']['en']['summarySource'] ?? null);

        // 3. Clearing summary triggers AI summary generation and sets summarySource = 'ai'
        $clearRes = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$id}"] + $headers,
            [],
            [],
            json_encode([
                'title' => '中文测试文章',
                'summary' => '',
                'body' => '这是一段修改后的中文正文，包含足够多汉字确保依然识别为中文。',
                'status' => 'published',
                'tags' => ['php'],
            ]) ?: ''
        );
        self::assertSame(200, $clearRes->status);
        if ($clearRes->afterSend !== null) {
            ($clearRes->afterSend)();
        }
        self::assertSame(1, $summaryCalls);

        $afterAiSum = json_decode($this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => "/api/admin/posts/{$id}"] + $headers
        )->body, true);
        self::assertSame('AI 中文摘要 #1', $afterAiSum['summary']);
        self::assertSame('ai', $afterAiSum['translations']['zh']['summarySource'] ?? null);

        // 4. Updating body while keeping AI summary refreshes AI summary
        $bodyUpdateRes = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$id}"] + $headers,
            [],
            [],
            json_encode([
                'title' => '中文测试文章',
                'summary' => 'AI 中文摘要 #1',
                'body' => '这是第三次更新后的中文正文，包含足够多汉字继续作为中文文章。',
                'status' => 'published',
                'tags' => ['php'],
            ]) ?: ''
        );
        self::assertSame(200, $bodyUpdateRes->status);
        if ($bodyUpdateRes->afterSend !== null) {
            ($bodyUpdateRes->afterSend)();
        }
        self::assertSame(2, $summaryCalls);

        $afterAiRefresh = json_decode($this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => "/api/admin/posts/{$id}"] + $headers
        )->body, true);
        self::assertSame('AI 中文摘要 #2', $afterAiRefresh['summary']);
        self::assertSame('ai', $afterAiRefresh['translations']['zh']['summarySource'] ?? null);

        // 5. Manual override promotes summarySource to 'author' and protects later body updates
        $overrideRes = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$id}"] + $headers,
            [],
            [],
            json_encode([
                'title' => '中文测试文章',
                'summary' => '作者接管后的摘要',
                'body' => '这是第三次更新后的中文正文，包含足够多汉字继续作为中文文章。',
                'status' => 'published',
                'tags' => ['php'],
            ]) ?: ''
        );
        self::assertSame(200, $overrideRes->status);
        if ($overrideRes->afterSend !== null) {
            ($overrideRes->afterSend)();
        }
        self::assertSame(2, $summaryCalls);

        $protectedRes = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$id}"] + $headers,
            [],
            [],
            json_encode([
                'title' => '中文测试文章',
                'summary' => '作者接管后的摘要',
                'body' => '这是第四次更新后的中文正文，包含足够多汉字仍不应覆盖人工摘要。',
                'status' => 'published',
                'tags' => ['php'],
            ]) ?: ''
        );
        self::assertSame(200, $protectedRes->status);
        if ($protectedRes->afterSend !== null) {
            ($protectedRes->afterSend)();
        }
        self::assertSame(2, $summaryCalls);

        $finalPost = json_decode($this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => "/api/admin/posts/{$id}"] + $headers
        )->body, true);
        self::assertSame('作者接管后的摘要', $finalPost['summary']);
        self::assertSame('author', $finalPost['translations']['zh']['summarySource'] ?? null);
    }
}
