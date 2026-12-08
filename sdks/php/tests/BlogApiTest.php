<?php

declare(strict_types=1);

namespace BlogStudio\Blog\Tests;

use BlogStudio\Blog\Auth\PdoAdminAuthenticator;
use BlogStudio\Blog\BlogAi;
use BlogStudio\Blog\BlogApiResponse;
use BlogStudio\Blog\BlogApiRouter;
use BlogStudio\Blog\BlogAuth;
use BlogStudio\Blog\BlogConfig;
use BlogStudio\Blog\BlogDatabase;
use BlogStudio\Blog\BlogHelper;
use BlogStudio\Blog\BlogStore;
use BlogStudio\Blog\PostUrl;
use BlogStudio\Blog\RateLimiter;
use PDO;
use PHPUnit\Framework\TestCase;

final class BlogApiTest extends TestCase
{
    private string $tempDir;
    private PDO $pdo;
    private BlogConfig $config;
    private BlogApiRouter $router;

    /** @var callable(string, array<string,mixed>, string, int): array{status:int,body:string}|null */
    private $aiTransport = null;

    protected function setUp(): void
    {
        $this->tempDir = sys_get_temp_dir() . '/blog-studio-php-test-' . bin2hex(random_bytes(4));
        mkdir($this->tempDir, 0775, true);

        $this->pdo = BlogDatabase::open(':memory:');
        $this->config = new BlogConfig(
            sqlitePath: ':memory:',
            uploadDir: $this->tempDir . '/uploads',
            siteUrl: 'https://example.com',
            siteTitle: 'Test Blog',
            features: ['posts' => true, 'comments' => true, 'links' => true],
            apiToken: 'bearer-secret-token-123456',
            adminUsername: 'admin',
            adminPasswordHash: password_hash('correct-horse', PASSWORD_BCRYPT),
            sessionSecret: 'test-session-secret',
            powMaxNumber: 20_000,
            ai: ['apiKey' => 'sk-test-123', 'model' => 'gpt-4o-mini'],
        );

        $store = new BlogStore($this->pdo, $this->config->siteKey);
        $ai = new BlogAi(
            $this->config,
            $store,
            function (string $url, array $payload, string $key, int $timeout): array {
                if ($this->aiTransport !== null) {
                    return ($this->aiTransport)($url, $payload, $key, $timeout);
                }

                return ['status' => 500, 'body' => 'no mock configured'];
            }
        );
        $this->router = new BlogApiRouter($this->config, $this->pdo, $store, null, null, null, $ai);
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

    /**
     * @param array{salt:string,challenge:string,maxNumber:int} $challenge
     */
    private function solveChallenge(array $challenge): int
    {
        $salt = (string) $challenge['salt'];
        $target = (string) $challenge['challenge'];
        $max = (int) $challenge['maxNumber'];
        for ($i = 0; $i <= $max; $i++) {
            if (hash('sha256', $salt . ':' . $i) === $target) {
                return $i;
            }
        }
        self::fail('Could not solve test PoW challenge');
    }

    public function testAdminAuthRateLimitDualHeadersManifestAndPdoAuthenticator(): void
    {
        $unauth = $this->router->handle(['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/api/admin/posts']);
        self::assertSame(401, $unauth->status);
        self::assertSame(BlogHelper::CLI_VERSION, $unauth->headers['X-Blog-Studio-Cli-Version'] ?? null);
        self::assertSame(BlogHelper::CLI_VERSION, $unauth->headers['X-Mxr612-Cli-Version'] ?? null);
        self::assertSame((string) BlogHelper::PROTOCOL_VERSION, $unauth->headers['X-Blog-Studio-Protocol-Version'] ?? null);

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

        // PdoAdminAuthenticator verification
        $this->pdo->exec('CREATE TABLE admin_users (username TEXT PRIMARY KEY, password_hash TEXT NOT NULL)');
        $stmt = $this->pdo->prepare('INSERT INTO admin_users (username, password_hash) VALUES (:u, :h)');
        $stmt->execute([':u' => 'pdo-admin', ':h' => password_hash('pdo-secret', PASSWORD_BCRYPT)]);
        $pdoAuth = new PdoAdminAuthenticator($this->pdo);
        self::assertTrue($pdoAuth->verifyCredentials('pdo-admin', 'pdo-secret'));
        self::assertFalse($pdoAuth->verifyCredentials('pdo-admin', 'wrong'));

        // Manifest & unhosted bundle
        $headers = ['HTTP_AUTHORIZATION' => 'Bearer bearer-secret-token-123456'];
        $manifest = $this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/api/admin/cli/manifest'] + $headers
        );
        self::assertSame(200, $manifest->status);
        $manifestJson = json_decode($manifest->body, true);
        self::assertSame(['posts' => true, 'comments' => true, 'links' => true], $manifestJson['features']);
        self::assertContains('links.crud', $manifestJson['capabilities']);

        $bundle = $this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/api/admin/cli/bundle'] + $headers
        );
        self::assertSame(501, $bundle->status);
    }

    public function testPostsCrudStagedDraftsAiEnrichmentUploadAndLinks(): void
    {
        $this->aiTransport = static function (string $url, array $payload): array {
            $sys = (string) ($payload['messages'][0]['content'] ?? '');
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
                        'body' => "# Heading\n\nTranslated English markdown body.",
                    ])]]],
                ]) ?: '',
            ];
        };

        $headers = ['HTTP_AUTHORIZATION' => 'Bearer bearer-secret-token-123456'];

        $createRes = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/api/admin/posts'] + $headers,
            [],
            [],
            json_encode([
                'title' => '测试文章',
                'summary' => '',
                'body' => "# 标题\n\n这里是一段测试中文正文，包含足够多汉字用来触发语言检测。",
                'status' => 'draft',
                'tags' => ['ai', 'cli', 'ai'],
            ]) ?: ''
        );
        self::assertSame(200, $createRes->status);
        $created = json_decode($createRes->body, true);
        self::assertStringStartsWith('draft-', $created['slug']);
        self::assertSame(['ai', 'cli'], $created['tags']);

        $id = (string) $created['id'];
        $pubRes = $this->router->handle(
            ['REQUEST_METHOD' => 'PUT', 'REQUEST_URI' => "/api/admin/posts/{$id}"] + $headers,
            [],
            [],
            json_encode([
                'title' => '测试文章',
                'summary' => '',
                'body' => "# 标题\n\n这里是一段测试中文正文，包含足够多汉字用来触发语言检测。",
                'status' => 'published',
                'tags' => ['ai'],
            ]) ?: ''
        );
        self::assertSame(200, $pubRes->status);
        $pubPost = json_decode($pubRes->body, true);
        self::assertStringNotContainsString('draft-', $pubPost['slug']);
        self::assertNotNull($pubRes->afterSend);
        ($pubRes->afterSend)();

        $afterAi = $this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => "/api/admin/posts/{$id}"] + $headers
        );
        $enriched = json_decode($afterAi->body, true);
        self::assertSame('AI 中文摘要', $enriched['summary']);
        self::assertSame('Translated Title', $enriched['translations']['en']['title']);

        // Staged draft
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

        // Public post HTML
        $publicSlug = PostUrl::publicSlug($enriched);
        $pubGet = $this->router->handle(['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => "/api/posts/{$publicSlug}"]);
        self::assertSame(200, $pubGet->status);
        $pubJson = json_decode($pubGet->body, true);
        self::assertStringContainsString('<h1>标题</h1>', $pubJson['body']);
        self::assertArrayNotHasKey('translations', $pubJson);
        self::assertArrayNotHasKey('draft', $pubJson);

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

    public function testCommentsPowSpamCascadeAndFeatureFlags(): void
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

        $chRes = $this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/api/comments/challenge', 'REMOTE_ADDR' => '192.0.2.10'],
            ['slug' => $slug]
        );
        $ch = json_decode($chRes->body, true);
        $sol = $this->solveChallenge($ch);
        $subPayload = json_encode([
            'author' => 'Alice',
            'email' => 'alice@spammer.biz',
            'url' => 'https://spammer.biz/promo',
            'body' => 'Check https://example.com/ok and https://spammer.biz/deal',
            'pow' => $ch + ['number' => $sol],
        ]) ?: '';

        self::assertSame(200, $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => "/api/posts/{$slug}/comments", 'REMOTE_ADDR' => '192.0.2.10'],
            [],
            [],
            $subPayload
        )->status);

        // Replay rejected
        $replay = $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => "/api/posts/{$slug}/comments", 'REMOTE_ADDR' => '192.0.2.11'],
            [],
            [],
            $subPayload
        );
        self::assertSame(400, $replay->status);
        self::assertSame('POW_INVALID', json_decode($replay->body, true)['data']['code']);

        // Second comment sharing domain to test cascade
        $ch2 = json_decode($this->router->handle(
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/api/comments/challenge', 'REMOTE_ADDR' => '192.0.2.12'],
            ['slug' => $slug]
        )->body, true);
        $sol2 = $this->solveChallenge($ch2);
        self::assertSame(200, $this->router->handle(
            ['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => "/api/posts/{$slug}/comments", 'REMOTE_ADDR' => '192.0.2.12'],
            [],
            [],
            json_encode([
                'author' => 'Bob',
                'body' => 'Visit https://sub.spammer.biz/deal',
                'pow' => $ch2 + ['number' => $sol2],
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
        $limitedRouter = new BlogApiRouter($limitedCfg);
        $disabledLinks = $limitedRouter->handle([
            'REQUEST_METHOD' => 'GET',
            'REQUEST_URI' => '/api/admin/links',
            'HTTP_AUTHORIZATION' => 'Bearer tok',
        ]);
        self::assertSame(404, $disabledLinks->status);
        self::assertSame(['code' => 'FEATURE_DISABLED', 'feature' => 'links'], json_decode($disabledLinks->body, true)['data']);
    }

    public function testReplacesLegacyBlogRateLimitsSchema(): void
    {
        $dbPath = $this->tempDir . '/legacy-rate-limits.sqlite';
        $legacyPdo = new PDO('sqlite:' . $dbPath, null, null, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        ]);
        $legacyPdo->exec(
            'CREATE TABLE blog_rate_limits (
                bucket TEXT NOT NULL,
                hit_at INTEGER NOT NULL
            )'
        );
        $legacyPdo->exec('CREATE INDEX idx_blog_rate_limits_bucket_hit ON blog_rate_limits (bucket, hit_at)');
        $legacyPdo->exec("INSERT INTO blog_rate_limits (bucket, hit_at) VALUES ('challenge:127.0.0.1', 1700000000000)");
        unset($legacyPdo);

        $migratedPdo = BlogDatabase::open($dbPath);
        try {
            self::assertFalse($migratedPdo->inTransaction());
            $columns = array_column($migratedPdo->query("PRAGMA table_info('blog_rate_limits')")->fetchAll(PDO::FETCH_ASSOC), 'name');
            self::assertSame(['bucket', 'ts_ms'], $columns);

            $limiter = new RateLimiter($migratedPdo);
            self::assertTrue($limiter->hit('challenge:127.0.0.1', 60_000, 10));

            $store = new BlogStore($migratedPdo, 'default');
            $created = $store->createPost([
                'title' => 'Legacy Migration Test',
                'body' => 'Initial body',
                'status' => 'published',
                'publishedAt' => '2026-12-01T00:00:00.000Z',
            ]);
            self::assertNotSame('', (string) ($created['id'] ?? ''));

            $updated = $store->updatePost((string) $created['id'], [
                'title' => 'Legacy Migration Updated',
                'body' => 'Updated body after migration',
                'summary' => 'Updated summary',
                'status' => 'published',
                'slug' => (string) $created['slug'],
                'publishedAt' => '2026-12-01T00:00:00.000Z',
                'updatedAt' => '2026-12-08T16:50:00.000Z',
                'contentUpdatedAt' => '2026-12-08T16:50:00.000Z',
            ]);
            self::assertNotNull($updated);
            self::assertFalse($migratedPdo->inTransaction());

            $postId = (string) $created['id'];
            unset($store, $limiter, $migratedPdo);

            // Reopen in a fresh connection (without BlogDatabase::open) to ensure migration & writes committed to disk.
            $verifyPdo = new PDO('sqlite:' . $dbPath, null, null, [
                PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            ]);
            $persistedCols = array_column($verifyPdo->query("PRAGMA table_info('blog_rate_limits')")->fetchAll(PDO::FETCH_ASSOC), 'name');
            self::assertSame(['bucket', 'ts_ms'], $persistedCols);

            $hitCount = (int) $verifyPdo->query("SELECT COUNT(*) FROM blog_rate_limits WHERE bucket = 'challenge:127.0.0.1'")->fetchColumn();
            self::assertSame(1, $hitCount);

            $rowStmt = $verifyPdo->prepare('SELECT title, body, summary FROM blog_posts WHERE id = :id');
            $rowStmt->execute([':id' => $postId]);
            $row = $rowStmt->fetch(PDO::FETCH_ASSOC);
            self::assertSame([
                'title' => 'Legacy Migration Updated',
                'body' => 'Updated body after migration',
                'summary' => 'Updated summary',
            ], $row);
            unset($rowStmt, $verifyPdo);
        } finally {
            unset($store, $limiter, $migratedPdo, $verifyPdo);
            @unlink($dbPath);
            @unlink($dbPath . '-wal');
            @unlink($dbPath . '-shm');
        }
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
}
