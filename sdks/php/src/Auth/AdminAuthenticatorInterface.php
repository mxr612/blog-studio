<?php

declare(strict_types=1);

namespace BlogStudio\Blog\Auth;

/**
 * Pluggable admin credential verifier for password login.
 */
interface AdminAuthenticatorInterface
{
    public function verifyCredentials(string $username, string $password): bool;
}
