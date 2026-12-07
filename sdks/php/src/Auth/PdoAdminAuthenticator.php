<?php

declare(strict_types=1);

namespace BlogStudio\Blog\Auth;

use PDO;

/**
 * Authenticates admin users stored in a SQL table (defaults to admin_users(username, password_hash)).
 */
final class PdoAdminAuthenticator implements AdminAuthenticatorInterface
{
    public function __construct(
        private readonly PDO $pdo,
        private readonly string $table = 'admin_users',
    ) {}

    public function verifyCredentials(string $username, string $password): bool
    {
        $user = trim($username);
        if ($user === '' || $password === '') {
            return false;
        }
        if (!preg_match('/\A[a-zA-Z0-9_]+\z/', $this->table)) {
            throw new \InvalidArgumentException('Invalid admin users table name');
        }
        $stmt = $this->pdo->prepare("SELECT password_hash FROM {$this->table} WHERE username = :username LIMIT 1");
        $stmt->execute([':username' => $user]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!is_array($row) || !is_string($row['password_hash'] ?? null)) {
            return false;
        }

        return password_verify($password, $row['password_hash']);
    }
}
