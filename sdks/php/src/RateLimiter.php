<?php

declare(strict_types=1);

namespace BlogStudio\Blog;

use PDO;

/**
 * SQLite-backed sliding-window rate limiter matching Protocol v2 endpoints.
 */
final class RateLimiter
{
    public function __construct(
        private readonly PDO $pdo,
    ) {}

    public function hit(string $bucket, int $windowMs, int $max, ?int $nowMs = null): bool
    {
        $now = $nowMs ?? (int) round(microtime(true) * 1000);
        $cutoff = $now - $windowMs;

        $del = $this->pdo->prepare('DELETE FROM blog_rate_limits WHERE bucket = :bucket AND ts_ms < :cutoff');
        $del->execute([':bucket' => $bucket, ':cutoff' => $cutoff]);

        $cntStmt = $this->pdo->prepare('SELECT COUNT(*) FROM blog_rate_limits WHERE bucket = :bucket AND ts_ms >= :cutoff');
        $cntStmt->execute([':bucket' => $bucket, ':cutoff' => $cutoff]);
        $count = (int) $cntStmt->fetchColumn();
        if ($count >= $max) {
            return false;
        }

        $ins = $this->pdo->prepare('INSERT INTO blog_rate_limits (bucket, ts_ms) VALUES (:bucket, :ts)');
        $ins->execute([':bucket' => $bucket, ':ts' => $now]);

        return true;
    }

    public function clear(string $bucket): void
    {
        $stmt = $this->pdo->prepare('DELETE FROM blog_rate_limits WHERE bucket = :bucket');
        $stmt->execute([':bucket' => $bucket]);
    }
}
