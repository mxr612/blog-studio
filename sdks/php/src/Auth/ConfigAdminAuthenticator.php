<?php

declare(strict_types=1);

namespace BlogStudio\Blog\Auth;

use BlogStudio\Blog\BlogConfig;

/**
 * Authenticates admin username/password against BlogConfig (bcrypt hash or constant-time plain password).
 */
final class ConfigAdminAuthenticator implements AdminAuthenticatorInterface
{
    public function __construct(
        private readonly BlogConfig $config,
    ) {}

    public function verifyCredentials(string $username, string $password): bool
    {
        if (trim($username) === '' || $password === '') {
            return false;
        }
        $expectedUser = trim($this->config->adminUsername) !== '' ? trim($this->config->adminUsername) : 'admin';
        if (!hash_equals($expectedUser, trim($username))) {
            return false;
        }
        if ($this->config->adminPasswordHash !== '') {
            return password_verify($password, $this->config->adminPasswordHash);
        }
        if ($this->config->adminPassword !== '') {
            return hash_equals($this->config->adminPassword, $password);
        }

        return false;
    }
}
