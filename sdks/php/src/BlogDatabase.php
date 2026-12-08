<?php

declare(strict_types=1);

namespace BlogStudio\Blog;

use PDO;

/**
 * SQLite PDO factory and idempotent schema initializer matching Protocol v2 storage tables.
 */
final class BlogDatabase
{
    public static function open(string $sqlitePath = ':memory:'): PDO
    {
        if ($sqlitePath !== ':memory:') {
            $dir = dirname($sqlitePath);
            if ($dir !== '' && $dir !== '.' && !is_dir($dir)) {
                mkdir($dir, 0775, true);
            }
        }

        $pdo = new PDO('sqlite:' . $sqlitePath, null, null, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        ]);

        if ($sqlitePath !== ':memory:') {
            $pdo->exec('PRAGMA journal_mode = WAL');
        }
        $pdo->exec('PRAGMA busy_timeout = 5000');
        $pdo->exec('PRAGMA foreign_keys = ON');

        self::ensureSchema($pdo);

        return $pdo;
    }

    public static function ensureSchema(PDO $pdo): void
    {
        $pdo->exec('PRAGMA foreign_keys = ON');

        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS blog_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            )'
        );

        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS blog_posts (
                id TEXT PRIMARY KEY,
                site_key TEXT NOT NULL DEFAULT \'default\',
                slug TEXT NOT NULL,
                title TEXT NOT NULL,
                summary TEXT NOT NULL DEFAULT \'\',
                body TEXT NOT NULL DEFAULT \'\',
                source_locale TEXT,
                translations_json TEXT,
                draft_json TEXT,
                bibliography TEXT,
                citation_style TEXT,
                status TEXT NOT NULL DEFAULT \'draft\',
                tags_json TEXT NOT NULL DEFAULT \'[]\',
                published_at TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                content_updated_at TEXT,
                UNIQUE (site_key, slug)
            )'
        );
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_blog_posts_site_status_pub ON blog_posts (site_key, status, published_at)');
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_blog_posts_site_updated ON blog_posts (site_key, updated_at)');

        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS blog_comments (
                id TEXT PRIMARY KEY,
                site_key TEXT NOT NULL DEFAULT \'default\',
                post_id TEXT NOT NULL REFERENCES blog_posts(id) ON DELETE CASCADE,
                author TEXT,
                email TEXT,
                url TEXT,
                body TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT \'pending\',
                parent_id TEXT REFERENCES blog_comments(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL
            )'
        );
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_blog_comments_post_status ON blog_comments (post_id, status, created_at)');
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_blog_comments_site_status ON blog_comments (site_key, status, created_at)');

        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS blog_comment_spam_rules (
                id TEXT PRIMARY KEY,
                site_key TEXT NOT NULL DEFAULT \'default\',
                kind TEXT NOT NULL,
                value TEXT NOT NULL,
                rule_key TEXT NOT NULL,
                created_at TEXT NOT NULL,
                UNIQUE (site_key, rule_key)
            )'
        );
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_blog_spam_rules_site_kind ON blog_comment_spam_rules (site_key, kind)');

        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS blog_friend_links (
                id TEXT PRIMARY KEY,
                site_key TEXT NOT NULL DEFAULT \'default\',
                name TEXT NOT NULL,
                url TEXT NOT NULL,
                description TEXT,
                image TEXT,
                sort INTEGER NOT NULL DEFAULT 0,
                is_active INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE (site_key, url)
            )'
        );
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_blog_friend_links_site_sort ON blog_friend_links (site_key, is_active, sort)');

        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS blog_pow_replays (
                signature TEXT PRIMARY KEY,
                expires_at INTEGER NOT NULL
            )'
        );
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_blog_pow_replays_exp ON blog_pow_replays (expires_at)');

        self::ensureLegacyRateLimitsMigrated($pdo);

        $pdo->exec(
            'CREATE TABLE IF NOT EXISTS blog_rate_limits (
                bucket TEXT NOT NULL,
                ts_ms INTEGER NOT NULL
            )'
        );
        $pdo->exec('CREATE INDEX IF NOT EXISTS idx_blog_rate_limits_bucket_ts ON blog_rate_limits (bucket, ts_ms)');
    }

    private static function ensureLegacyRateLimitsMigrated(PDO $pdo): void
    {
        $columns = array_column($pdo->query("PRAGMA table_info('blog_rate_limits')")->fetchAll(PDO::FETCH_ASSOC), 'name');
        if ($columns === [] || in_array('ts_ms', $columns, true)) {
            return;
        }

        $txActive = false;
        if (!$pdo->inTransaction()) {
            $pdo->exec('BEGIN IMMEDIATE');
            $txActive = true;
        }
        try {
            $rechecked = array_column($pdo->query("PRAGMA table_info('blog_rate_limits')")->fetchAll(PDO::FETCH_ASSOC), 'name');
            if ($rechecked !== [] && !in_array('ts_ms', $rechecked, true)) {
                $pdo->exec('DROP TABLE IF EXISTS blog_rate_limits');
                $pdo->exec(
                    'CREATE TABLE IF NOT EXISTS blog_rate_limits (
                        bucket TEXT NOT NULL,
                        ts_ms INTEGER NOT NULL
                    )'
                );
                $pdo->exec('CREATE INDEX IF NOT EXISTS idx_blog_rate_limits_bucket_ts ON blog_rate_limits (bucket, ts_ms)');
            }
            if ($txActive) {
                $pdo->exec('COMMIT');
                $txActive = false;
            }
        } catch (\Throwable $e) {
            if ($txActive) {
                try {
                    $pdo->exec('ROLLBACK');
                } catch (\Throwable) {
                    // Ignore rollback failure if SQLite already closed the transaction.
                }
            }
            throw $e;
        }
    }
}
