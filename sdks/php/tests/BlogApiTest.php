<?php

declare(strict_types=1);

namespace BlogStudio\Blog\Tests;

use BlogStudio\Blog\Auth\AdminAuthenticatorInterface;
use BlogStudio\Blog\BibtexCitations;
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
        );

        $this->router = new BlogApiRouter(
            config: $this->config,
            store: $this->store,
            uploads: $this->uploads,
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
        self::assertSame('3.5.1', BlogHelper::CLI_VERSION);
        self::assertSame('3.0.0', BlogHelper::MIN_CLI_VERSION);
        self::assertSame(3, BlogHelper::PROTOCOL_VERSION);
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
        self::assertSame('3.5.1', $manifestJson['version']);
        self::assertSame(3, $manifestJson['protocolVersion']);
        self::assertSame('3.0.0', $manifestJson['minCliVersion']);
        self::assertSame(['posts' => true, 'comments' => true, 'links' => true], $manifestJson['features']);
        self::assertContains('posts.clientTranslations', $manifestJson['capabilities']);
        self::assertContains('posts.excludeFromRss', $manifestJson['capabilities']);
        self::assertNotContains('posts.aiSummary', $manifestJson['capabilities']);
        self::assertNotContains('posts.aiTranslate', $manifestJson['capabilities']);
        self::assertContains('links.crud', $manifestJson['capabilities']);

        $bundle = $this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/api/admin/cli/bundle'] + $headers
        );
        self::assertSame(501, $bundle->status);
    }

    public function testPostsCrudCitationFrontmatterClientTranslationsAndUploads(): void
    {
        $bib = "@article{smith2024,\n  author = {Smith, Alice},\n  title = {Test Study},\n  journal = {J},\n  year = {2024}\n}";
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
        self::assertNull($pubRes->afterSend);

        // Removed server AI endpoints return 404
        self::assertSame(404, $this->router->handle(['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => "/api/admin/posts/{$id}/summary"] + $headers)->status);
        self::assertSame(404, $this->router->handle(['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => "/api/admin/posts/{$id}/translate"] + $headers)->status);

        // Client syncs translations + AI summary via PUT /api/admin/posts/{$id}/translations
        $baseHash = BlogHelper::contentHash($pubPost['title'], $pubPost['summary'], $pubPost['body']);
        $syncRes = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$id}/translations"] + $headers,
            [],
            [],
            json_encode([
                'expectedContentHash' => $baseHash,
                'sourceLocale' => 'zh',
                'summary' => 'AI 中文摘要',
                'summarySource' => 'ai',
                'translations' => [
                    'en' => [
                        'title' => 'Translated Title',
                        'summary' => 'Translated Summary',
                        'summarySource' => 'ai',
                        'body' => "# Heading\n\nTranslated English markdown body referencing [@smith2024].",
                    ],
                ],
            ]) ?: ''
        );
        self::assertSame(200, $syncRes->status);
        $enriched = json_decode($syncRes->body, true);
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
                'summary' => 'AI 中文摘要',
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
        $expectedShaUrl = '/uploads/' . hash('sha256', $pngBytes) . '.png';
        self::assertSame($expectedShaUrl, $upUrl);
        $upRes2 = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/upload'] + $headers,
            [],
            [],
            null,
            ['file' => ['name' => 'other-name.png', 'type' => 'image/png', 'tmp_name' => $tmpPng, 'error' => UPLOAD_ERR_OK]]
        );
        self::assertSame($expectedShaUrl, json_decode($upRes2->body, true)['url']);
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

        // excludeFromRss: create true, preserve when omitted, clear on explicit false, reject non-bool
        $createNoRss = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/posts'] + $headers,
            [],
            [],
            json_encode([
                'title' => 'No RSS Post',
                'body' => 'Body no rss',
                'status' => 'published',
                'excludeFromRss' => true,
            ]) ?: ''
        );
        self::assertSame(200, $createNoRss->status);
        $noRssPost = json_decode($createNoRss->body, true);
        self::assertTrue($noRssPost['excludeFromRss']);
        $noRssId = (string) $noRssPost['id'];
        $initialContentUpdatedAt = (string) $noRssPost['contentUpdatedAt'];

        $preserveNoRss = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$noRssId}"] + $headers,
            [],
            [],
            json_encode([
                'title' => 'No RSS Post',
                'body' => 'Body no rss',
                'status' => 'published',
            ]) ?: ''
        );
        self::assertSame(200, $preserveNoRss->status);
        $preserved = json_decode($preserveNoRss->body, true);
        self::assertTrue($preserved['excludeFromRss']);
        self::assertSame($initialContentUpdatedAt, $preserved['contentUpdatedAt']);

        $clearNoRss = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$noRssId}"] + $headers,
            [],
            [],
            json_encode([
                'title' => 'No RSS Post',
                'body' => 'Body no rss',
                'status' => 'published',
                'excludeFromRss' => false,
            ]) ?: ''
        );
        self::assertSame(200, $clearNoRss->status);
        $cleared = json_decode($clearNoRss->body, true);
        self::assertFalse($cleared['excludeFromRss']);
        self::assertSame($initialContentUpdatedAt, $cleared['contentUpdatedAt']);

        $badNoRss = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/posts'] + $headers,
            [],
            [],
            json_encode([
                'title' => 'Bad No RSS',
                'body' => 'Body',
                'status' => 'published',
                'excludeFromRss' => 'yes',
            ]) ?: ''
        );
        self::assertSame(400, $badNoRss->status);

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

    public function testClientTranslationsProtectAuthorSummaryAndEnforceExpectedHash(): void
    {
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

        // 2. Publish with body update while keeping author summary
        $pubBody = '这是一段修改后的中文正文，包含足够多汉字确保依然识别为中文。';
        $pubRes = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$id}"] + $headers,
            [],
            [],
            json_encode([
                'title' => '中文测试文章',
                'summary' => '人工撰写的初始摘要',
                'body' => $pubBody,
                'status' => 'published',
                'tags' => ['php'],
            ]) ?: ''
        );
        self::assertSame(200, $pubRes->status);
        self::assertNull($pubRes->afterSend);

        // Stale expectedContentHash returns 409 Conflict
        $staleRes = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$id}/translations"] + $headers,
            [],
            [],
            json_encode([
                'expectedContentHash' => str_repeat('0', 64),
                'sourceLocale' => 'zh',
                'summary' => 'AI summary',
                'summarySource' => 'ai',
                'translations' => [
                    'en' => [
                        'title' => 'Stale',
                        'summary' => 'Stale',
                        'body' => 'Stale',
                    ],
                ],
            ]) ?: ''
        );
        self::assertSame(409, $staleRes->status);

        // Sync translations with valid expectedContentHash & summarySource = 'ai' preserves author summary verbatim
        $validHash = BlogHelper::contentHash('中文测试文章', '人工撰写的初始摘要', $pubBody);
        $protectRes = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$id}/translations"] + $headers,
            [],
            [],
            json_encode([
                'expectedContentHash' => $validHash,
                'sourceLocale' => 'zh',
                'summary' => '不应覆盖人工摘要的 AI 内容',
                'summarySource' => 'ai',
                'translations' => [
                    'en' => [
                        'title' => 'English Translated Title',
                        'summary' => 'Translated Author Summary',
                        'summarySource' => 'ai',
                        'body' => 'Translated body #1',
                    ],
                ],
            ]) ?: ''
        );
        self::assertSame(200, $protectRes->status);
        $afterProtect = json_decode($protectRes->body, true);
        self::assertSame('人工撰写的初始摘要', $afterProtect['summary']);
        self::assertSame('author', $afterProtect['translations']['zh']['summarySource'] ?? null);
        self::assertSame('English Translated Title', $afterProtect['translations']['en']['title'] ?? null);
        self::assertSame('Translated Author Summary', $afterProtect['translations']['en']['summary'] ?? null);

        // 3. Clearing summary allows AI backfill & idempotent retry using original blank hash
        $clearBody = '这是第三次更新后的中文正文，包含足够多汉字继续作为中文文章。';
        $clearRes = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$id}"] + $headers,
            [],
            [],
            json_encode([
                'title' => '中文测试文章',
                'summary' => '',
                'body' => $clearBody,
                'status' => 'published',
                'tags' => ['php'],
            ]) ?: ''
        );
        self::assertSame(200, $clearRes->status);
        $blankHash = BlogHelper::contentHash('中文测试文章', '', $clearBody);
        $aiSyncPayload = json_encode([
            'expectedContentHash' => $blankHash,
            'sourceLocale' => 'zh',
            'summary' => 'AI 中文摘要 #1',
            'summarySource' => 'ai',
            'translations' => [
                'en' => [
                    'title' => 'English Title #2',
                    'summary' => 'AI English summary #1',
                    'summarySource' => 'ai',
                    'body' => 'Translated body #2',
                ],
            ],
        ]) ?: '';

        $firstAiSync = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$id}/translations"] + $headers,
            [],
            [],
            $aiSyncPayload
        );
        self::assertSame(200, $firstAiSync->status);
        $afterAiSync = json_decode($firstAiSync->body, true);
        self::assertSame('AI 中文摘要 #1', $afterAiSync['summary']);
        self::assertSame('ai', $afterAiSync['translations']['zh']['summarySource'] ?? null);

        // Idempotent retry with blankHash succeeds
        $retryAiSync = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$id}/translations"] + $headers,
            [],
            [],
            $aiSyncPayload
        );
        self::assertSame(200, $retryAiSync->status);

        // Creating published post directly with translations works and sets English-first slug
        $directRes = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/posts'] + $headers,
            [],
            [],
            json_encode([
                'title' => '直发中文文章',
                'summary' => '直发中文摘要',
                'body' => '直发中文正文，包含足够多汉字确保识别为中文。',
                'status' => 'published',
                'sourceLocale' => 'zh',
                'translations' => [
                    'en' => [
                        'title' => 'Direct Client Translation',
                        'summary' => 'Direct EN summary',
                        'body' => 'Direct EN body',
                    ],
                ],
            ]) ?: ''
        );
        self::assertSame(200, $directRes->status);
        $directPost = json_decode($directRes->body, true);
        self::assertStringStartsWith('direct-client-translation-', $directPost['slug']);
    }

    public function testSlidingSessionRefresh(): void
    {
        $auth = new BlogAuth($this->config, $this->store);
        $now = 1_800_000_000;

        $freshToken = $auth->createSessionToken('admin', $now - 3600);
        $agedToken = $auth->createSessionToken('admin', $now - BlogAuth::SESSION_REFRESH_THRESHOLD_SECONDS);
        $expiredToken = $auth->createSessionToken('admin', $now - BlogAuth::SESSION_TTL_SECONDS - 10);

        $freshVerified = $auth->verifySessionToken($freshToken, $now);
        self::assertNotNull($freshVerified);
        self::assertSame($now - 3600, $freshVerified['issuedAt']);
        self::assertFalse($freshVerified['needsRefresh']);
        self::assertFalse($auth->sessionNeedsRefresh($freshToken, $now));

        $agedVerified = $auth->verifySessionToken($agedToken, $now);
        self::assertNotNull($agedVerified);
        self::assertSame($now - BlogAuth::SESSION_REFRESH_THRESHOLD_SECONDS, $agedVerified['issuedAt']);
        self::assertTrue($agedVerified['needsRefresh']);
        self::assertTrue($auth->sessionNeedsRefresh($agedToken, $now));

        self::assertNull($auth->verifySessionToken($expiredToken, $now));
        self::assertFalse($auth->sessionNeedsRefresh($expiredToken, $now));

        $bearer = $auth->authenticateBearer('Bearer bearer-secret-token-123456');
        self::assertNotNull($bearer);
        self::assertFalse($bearer['needsRefresh']);

        // Router tests against live time()
        $liveNow = time();
        $liveFresh = $auth->createSessionToken('admin', $liveNow - 3600);
        $liveAged = $auth->createSessionToken('admin', $liveNow - 2 * BlogAuth::SESSION_REFRESH_THRESHOLD_SECONDS);

        $freshRes = $this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/api/admin/posts', 'HTTPS' => 'on'],
            [],
            [BlogAuth::COOKIE_NAME => $liveFresh]
        );
        self::assertSame(200, $freshRes->status);
        self::assertArrayNotHasKey('Set-Cookie', $freshRes->headers);

        $agedRes = $this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/api/admin/posts', 'HTTPS' => 'on'],
            [],
            [BlogAuth::COOKIE_NAME => $liveAged]
        );
        self::assertSame(200, $agedRes->status);
        self::assertSame('no-store', $agedRes->headers['Cache-Control'] ?? null);
        $setCookie = $agedRes->headers['Set-Cookie'] ?? '';
        self::assertStringContainsString('admin_session=', $setCookie);
        self::assertStringContainsString('Secure', $setCookie);
        self::assertSame(1, preg_match('/admin_session=([^;]+)/', $setCookie, $m));
        $refreshedCookie = urldecode($m[1]);
        self::assertNotSame($liveAged, $refreshedCookie);

        // Refreshed cookie validates cleanly and does not immediately refresh again
        $followupRes = $this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/api/admin/posts', 'HTTPS' => 'on'],
            [],
            [BlogAuth::COOKIE_NAME => $refreshedCookie]
        );
        self::assertSame(200, $followupRes->status);
        self::assertArrayNotHasKey('Set-Cookie', $followupRes->headers);

        // Public route with aged cookie must not emit Set-Cookie
        $publicRes = $this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/api/posts'],
            [],
            [BlogAuth::COOKIE_NAME => $liveAged]
        );
        self::assertSame(200, $publicRes->status);
        self::assertArrayNotHasKey('Set-Cookie', $publicRes->headers);

        // Bearer auth must not emit Set-Cookie
        $bearerRes = $this->router->handle([
            'REQUEST_METHOD' => 'GET',
            'REQUEST_URI' => '/api/admin/posts',
            'HTTP_AUTHORIZATION' => 'Bearer bearer-secret-token-123456',
        ]);
        self::assertSame(200, $bearerRes->status);
        self::assertArrayNotHasKey('Set-Cookie', $bearerRes->headers);
    }

    public function testSignedBearerApiKeyLoginAndVerification(): void
    {
        $sharedConfig = new BlogConfig(
            siteUrl: 'https://example.com',
            adminUsername: 'admin',
            adminPasswordHash: password_hash('correct-horse', PASSWORD_BCRYPT),
            sessionSecret: 'shared-test-secret',
        );
        $sharedAuth = new BlogAuth($sharedConfig);
        $golden = $sharedAuth->createApiKeyToken('admin', 1700000000, '0123456789abcdef');
        self::assertSame(
            'bsk1.YWRtaW4.1700000000.0123456789abcdef.808b76e68f76ce9a920611913a58c33cd653a875f6effba556d2de056df65617',
            $golden
        );
        $verifiedGolden = $sharedAuth->verifyApiKeyToken($golden);
        self::assertSame([
            'username' => 'admin',
            'authType' => 'bearer',
            'issuedAt' => 1700000000,
            'needsRefresh' => false,
        ], $verifiedGolden);

        // Non-expiring even when issued 10+ years ago; handles colon and UTF-8 usernames
        $oldTs = time() - (10 * 365 * 24 * 60 * 60);
        $oldKey = $sharedAuth->createApiKeyToken('my:管理员', $oldTs, 'fedcba9876543210');
        $verifiedOld = $sharedAuth->verifyApiKeyToken($oldKey);
        self::assertNotNull($verifiedOld);
        self::assertSame('my:管理员', $verifiedOld['username']);
        self::assertSame($oldTs, $verifiedOld['issuedAt']);

        // Rejects tampered token, non-canonical base64url, cookie replay, and rotated/empty secret
        self::assertNull($sharedAuth->verifyApiKeyToken(substr($golden, 0, -1) . '0'));
        self::assertNull($sharedAuth->verifyApiKeyToken(str_replace('YWRtaW4', 'YWRtaW5', $golden)));
        $cookieToken = $sharedAuth->createSessionToken('admin');
        self::assertNull($sharedAuth->verifyApiKeyToken($cookieToken));
        self::assertNull($sharedAuth->authenticateBearer('Bearer ' . $cookieToken));
        $rotatedAuth = new BlogAuth(new BlogConfig(sessionSecret: 'rotated-secret'));
        self::assertNull($rotatedAuth->verifyApiKeyToken($golden));

        // Router login returns bsk1 token + Cache-Control: no-store + legacy Set-Cookie
        $loginRes = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/login', 'REMOTE_ADDR' => '198.51.100.42', 'HTTPS' => 'on'],
            [],
            [],
            json_encode(['username' => 'admin', 'password' => 'correct-horse']) ?: ''
        );
        self::assertSame(200, $loginRes->status);
        self::assertSame('no-store', $loginRes->headers['Cache-Control'] ?? null);
        self::assertStringContainsString('admin_session=', $loginRes->headers['Set-Cookie'] ?? '');
        $payload = json_decode($loginRes->body, true);
        self::assertTrue($payload['ok'] ?? false);
        self::assertSame('Bearer', $payload['tokenType'] ?? null);
        self::assertSame('admin', $payload['username'] ?? null);
        self::assertArrayHasKey('expiresAt', $payload);
        self::assertNull($payload['expiresAt']);
        $issuedKey = (string) ($payload['token'] ?? '');
        self::assertStringStartsWith('bsk1.', $issuedKey);

        $authedRes = $this->router->handle([
            'REQUEST_METHOD' => 'GET',
            'REQUEST_URI' => '/api/admin/posts',
            'HTTP_AUTHORIZATION' => 'Bearer ' . $issuedKey,
        ]);
        self::assertSame(200, $authedRes->status);
        self::assertSame('no-store', $authedRes->headers['Cache-Control'] ?? null);
        self::assertArrayNotHasKey('Set-Cookie', $authedRes->headers);

        // Rotating sessionSecret invalidates previously issued keys
        $rotatedRouter = new BlogApiRouter(
            config: new BlogConfig(
                siteUrl: 'https://example.com',
                adminUsername: 'admin',
                adminPasswordHash: password_hash('correct-horse', PASSWORD_BCRYPT),
                sessionSecret: 'different-session-secret',
            ),
            store: $this->store,
        );
        $rejectedRes = $rotatedRouter->handle([
            'REQUEST_METHOD' => 'GET',
            'REQUEST_URI' => '/api/admin/posts',
            'HTTP_AUTHORIZATION' => 'Bearer ' . $issuedKey,
        ]);
        self::assertSame(401, $rejectedRes->status);
    }

    public function testManifestPostCountAndSummaryEtag304(): void
    {
        $token = 'bearer-secret-token-123456';
        $authHeader = ['HTTP_AUTHORIZATION' => 'Bearer ' . $token];

        $created = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/posts'] + $authHeader,
            [],
            [],
            json_encode([
                'title' => '中文标题',
                'summary' => '摘要内容',
                'body' => '# 正文内容',
                'status' => 'published',
                'tags' => ['ops'],
                'sourceLocale' => 'zh',
                'translations' => [
                    'en' => [
                        'title' => 'English Summary Title',
                        'summary' => 'English summary',
                        'body' => '# English body',
                        'source' => 'ai',
                        'status' => 'ready',
                        'contentHash' => 'old-hash',
                        'updatedAt' => '2026-12-20T00:00:00.000Z',
                    ],
                    'zh' => [
                        'title' => '中文标题',
                        'summary' => '摘要内容',
                        'body' => '# 正文内容',
                        'source' => 'author',
                        'status' => 'ready',
                        'contentHash' => 'new-hash',
                        'updatedAt' => '2026-12-21T00:00:00.000Z',
                    ],
                ],
            ]) ?: ''
        );
        self::assertSame(200, $created->status);
        $post = json_decode($created->body, true);
        $id = (string) ($post['id'] ?? '');

        // Update source post without updating the English translation so it becomes out of date
        $updated = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$id}"] + $authHeader,
            [],
            [],
            json_encode([
                'title' => '中文标题（已改）',
                'summary' => '摘要内容',
                'body' => '# 正文内容（更新）',
                'status' => 'published',
                'tags' => ['ops'],
            ]) ?: ''
        );
        self::assertSame(200, $updated->status);

        $draftRes = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$id}/draft"] + $authHeader,
            [],
            [],
            json_encode([
                'title' => '中文标题（修订）',
                'body' => '# 修订正文',
                'tags' => ['ops'],
            ]) ?: ''
        );
        self::assertSame(200, $draftRes->status);

        // Manifest includes postCount when posts feature is enabled
        $manifestRes = $this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/api/admin/cli/manifest'] + $authHeader
        );
        self::assertSame(200, $manifestRes->status);
        $manifest = json_decode($manifestRes->body, true);
        self::assertSame(1, $manifest['postCount'] ?? null);

        // Summary list omits body, translations, draft and computes derived fields
        $summaryRes = $this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/api/admin/posts?fields=summary'] + $authHeader
        );
        self::assertSame(200, $summaryRes->status);
        $etag = $summaryRes->headers['ETag'] ?? '';
        self::assertStringStartsWith('W/"', $etag);
        $summaries = json_decode($summaryRes->body, true);
        self::assertCount(1, $summaries);
        $item = $summaries[0];
        self::assertSame($id, $item['id'] ?? null);
        self::assertTrue($item['metadataOnly'] ?? false);
        self::assertTrue($item['hasDraft'] ?? false);
        self::assertNotEmpty($item['draftUpdatedAt'] ?? null);
        self::assertSame('ready (out of date)', $item['translationStatus'] ?? null);
        self::assertStringContainsString('english-summary-title', (string) ($item['publicPath'] ?? ''));
        self::assertArrayNotHasKey('body', $item);
        self::assertArrayNotHasKey('translations', $item);
        self::assertArrayNotHasKey('draft', $item);

        // Conditional If-None-Match returns 304 with empty body and sliding cookie refresh
        $auth = $this->router->getAuth();
        $agedTs = time() - (25 * 3600);
        $agedCookie = $auth->createSessionToken('admin', $agedTs);
        $notModRes = $this->router->handle(
            [
                'REQUEST_METHOD' => 'GET',
                'REQUEST_URI' => '/api/admin/posts?fields=summary',
                'HTTP_IF_NONE_MATCH' => $etag,
            ],
            [],
            ['admin_session' => $agedCookie]
        );
        self::assertSame(304, $notModRes->status);
        self::assertSame('', $notModRes->body);
        self::assertSame($etag, $notModRes->headers['ETag'] ?? null);
        self::assertSame('no-store', $notModRes->headers['Cache-Control'] ?? null);
        self::assertStringContainsString('admin_session=', $notModRes->headers['Set-Cookie'] ?? '');

        // Mutating post changes ETag and returns 200
        $this->router->handle(
            ['REQUEST_METHOD' => 'DELETE', 'REQUEST_URI' => "/api/admin/posts/{$id}/draft"] + $authHeader
        );
        $afterRes = $this->router->handle([
            'REQUEST_METHOD' => 'GET',
            'REQUEST_URI' => '/api/admin/posts?fields=summary',
            'HTTP_AUTHORIZATION' => 'Bearer ' . $token,
            'HTTP_IF_NONE_MATCH' => $etag,
        ]);
        self::assertSame(200, $afterRes->status);
        self::assertNotSame($etag, $afterRes->headers['ETag'] ?? '');
        $afterItems = json_decode($afterRes->body, true);
        self::assertFalse($afterItems[0]['hasDraft'] ?? true);

        // Emitting 304 produces empty body
        ob_start();
        $notModRes->emit();
        $emitted = ob_get_clean();
        self::assertSame('', $emitted);
    }

    public function testManifestOmitsPostCountWhenPostsFeatureDisabled(): void
    {
        $token = 'bearer-secret-token-123456';
        $disabledRouter = new BlogApiRouter(
            config: new BlogConfig(
                siteUrl: 'https://example.com',
                apiToken: $token,
                features: ['posts' => false, 'comments' => true, 'links' => true],
            ),
            store: $this->store,
        );
        $res = $disabledRouter->handle([
            'REQUEST_METHOD' => 'GET',
            'REQUEST_URI' => '/api/admin/cli/manifest',
            'HTTP_AUTHORIZATION' => 'Bearer ' . $token,
        ]);
        self::assertSame(200, $res->status);
        $manifest = json_decode($res->body, true);
        self::assertArrayNotHasKey('postCount', $manifest);
    }
}
