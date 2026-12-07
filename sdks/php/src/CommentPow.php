<?php

declare(strict_types=1);

namespace BlogStudio\Blog;

use PDO;

/**
 * SHA-256 Proof-of-Work challenge & verification matching @mxr612/blog-sdk/server.
 */
final class CommentPow
{
    public const ALGORITHM = 'SHA-256';
    public const DEFAULT_MAX_NUMBER = 150_000;
    public const DEFAULT_TTL_MS = 300_000;

    public function __construct(
        private readonly PDO $pdo,
    ) {}

    public static function isHoneypotTriggered(mixed $subject): bool
    {
        return is_string($subject) && trim($subject) !== '';
    }

    public static function normalizeMaxNumber(mixed $raw): int
    {
        $n = (int) $raw;

        return $n >= 1000 ? min($n, 5_000_000) : self::DEFAULT_MAX_NUMBER;
    }

    public static function normalizeTtlMs(mixed $raw): int
    {
        $n = (int) $raw;

        return $n >= 10_000 ? min($n, 3_600_000) : self::DEFAULT_TTL_MS;
    }

    /**
     * @return array{algorithm:string,challenge:string,salt:string,maxNumber:int,expiresAt:int,signature:string}
     */
    public function createChallenge(
        string $secret,
        string $slug,
        int $maxNumber = self::DEFAULT_MAX_NUMBER,
        int $ttlMs = self::DEFAULT_TTL_MS,
        ?int $nowMs = null,
    ): array {
        $now = $nowMs ?? (int) round(microtime(true) * 1000);
        $safeMax = self::normalizeMaxNumber($maxNumber);
        $safeTtl = self::normalizeTtlMs($ttlMs);
        $salt = bin2hex(random_bytes(16));
        $secretNumber = random_int(1, $safeMax);
        $challenge = hash('sha256', $salt . ':' . $secretNumber);
        $expiresAt = $now + $safeTtl;
        $signature = self::signChallenge($secret, $slug, self::ALGORITHM, $challenge, $salt, $safeMax, $expiresAt);

        return [
            'algorithm' => self::ALGORITHM,
            'challenge' => $challenge,
            'salt' => $salt,
            'maxNumber' => $safeMax,
            'expiresAt' => $expiresAt,
            'signature' => $signature,
        ];
    }

    /**
     * @return array{ok:bool,reason:string,signature:string,expiresAt:int}
     */
    public function verify(
        mixed $pow,
        string $secret,
        string $slug,
        bool $consume = false,
        ?int $nowMs = null,
    ): array {
        $now = $nowMs ?? (int) round(microtime(true) * 1000);
        if (!is_array($pow)) {
            return ['ok' => false, 'reason' => 'Verification required', 'signature' => '', 'expiresAt' => 0];
        }

        $algorithm = (string) ($pow['algorithm'] ?? '');
        $challenge = strtolower(trim((string) ($pow['challenge'] ?? '')));
        $salt = (string) ($pow['salt'] ?? '');
        $maxNumber = (int) ($pow['maxNumber'] ?? 0);
        $number = $pow['number'] ?? null;
        $expiresAt = (int) ($pow['expiresAt'] ?? 0);
        $signature = strtolower(trim((string) ($pow['signature'] ?? '')));

        if (
            $algorithm !== self::ALGORITHM
            || preg_match('/\A[a-f0-9]{64}\z/', $challenge) !== 1
            || $salt === ''
            || $maxNumber < 1
            || !is_int($number) && !is_numeric($number)
            || $expiresAt <= $now
            || preg_match('/\A[a-f0-9]{64}\z/', $signature) !== 1
        ) {
            return ['ok' => false, 'reason' => 'Invalid or expired verification challenge', 'signature' => '', 'expiresAt' => 0];
        }

        $numInt = (int) $number;
        if ($numInt < 0 || $numInt > $maxNumber) {
            return ['ok' => false, 'reason' => 'Invalid or expired verification challenge', 'signature' => '', 'expiresAt' => 0];
        }

        $expectedSig = self::signChallenge($secret, $slug, $algorithm, $challenge, $salt, $maxNumber, $expiresAt);
        if (!hash_equals($expectedSig, $signature)) {
            return ['ok' => false, 'reason' => 'Invalid verification signature', 'signature' => '', 'expiresAt' => 0];
        }

        if ($this->hasReplay($signature, $now)) {
            return ['ok' => false, 'reason' => 'Verification challenge already used', 'signature' => '', 'expiresAt' => 0];
        }

        $digest = hash('sha256', $salt . ':' . $numInt);
        if (!hash_equals($challenge, $digest)) {
            return ['ok' => false, 'reason' => 'Verification answer mismatch', 'signature' => '', 'expiresAt' => 0];
        }

        if ($consume && !$this->consumeReplay($signature, $expiresAt, $now)) {
            return ['ok' => false, 'reason' => 'Verification challenge already used', 'signature' => '', 'expiresAt' => 0];
        }

        return ['ok' => true, 'reason' => '', 'signature' => $signature, 'expiresAt' => $expiresAt];
    }

    public function hasReplay(string $signature, ?int $nowMs = null): bool
    {
        $now = $nowMs ?? (int) round(microtime(true) * 1000);
        $stmt = $this->pdo->prepare('SELECT expires_at FROM blog_pow_replays WHERE signature = :sig LIMIT 1');
        $stmt->execute([':sig' => $signature]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!is_array($row)) {
            return false;
        }
        if ((int) $row['expires_at'] < $now) {
            $del = $this->pdo->prepare('DELETE FROM blog_pow_replays WHERE signature = :sig');
            $del->execute([':sig' => $signature]);

            return false;
        }

        return true;
    }

    public function consumeReplay(string $signature, int $expiresAt, ?int $nowMs = null): bool
    {
        $now = $nowMs ?? (int) round(microtime(true) * 1000);
        $prune = $this->pdo->prepare('DELETE FROM blog_pow_replays WHERE expires_at < :now');
        $prune->execute([':now' => $now]);

        $ins = $this->pdo->prepare('INSERT OR IGNORE INTO blog_pow_replays (signature, expires_at) VALUES (:sig, :exp)');
        $ins->execute([':sig' => $signature, ':exp' => $expiresAt]);

        return $ins->rowCount() === 1;
    }

    private static function signChallenge(
        string $secret,
        string $slug,
        string $algorithm,
        string $challenge,
        string $salt,
        int $maxNumber,
        int $expiresAt,
    ): string {
        $payload = implode('|', [$algorithm, $challenge, $salt, (string) $maxNumber, (string) $expiresAt, $slug]);

        return hash_hmac('sha256', $payload, $secret);
    }
}
