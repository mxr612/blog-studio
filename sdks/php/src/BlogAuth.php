<?php

declare(strict_types=1);

namespace BlogStudio\Blog;

use BlogStudio\Blog\Auth\AdminAuthenticatorInterface;
use BlogStudio\Blog\Auth\ConfigAdminAuthenticator;
use BlogStudio\Blog\Storage\BlogStorageInterface;

/**
 * Bearer-token & HMAC-signed admin_session cookie authenticator.
 */
final class BlogAuth
{
    public const COOKIE_NAME = 'admin_session';
    public const API_KEY_PREFIX = 'bsk1';
    public const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
    public const SESSION_REFRESH_THRESHOLD_SECONDS = 60 * 60 * 24;

    private readonly AdminAuthenticatorInterface $authenticator;
    private ?string $ephemeralSecret = null;

    public function __construct(
        private readonly BlogConfig $config,
        private readonly ?BlogStorageInterface $store = null,
        ?AdminAuthenticatorInterface $authenticator = null,
    ) {
        $this->authenticator = $authenticator ?? new ConfigAdminAuthenticator($config);
    }

    public function getSessionSecret(): string
    {
        $configured = trim($this->config->sessionSecret);
        if ($configured !== '') {
            return $configured;
        }

        if ($this->store !== null) {
            $stored = $this->store->getMeta('blog_session_secret');
            if ($stored !== null && trim($stored) !== '') {
                return trim($stored);
            }

            $generated = bin2hex(random_bytes(32));

            return $this->store->setMetaIfMissing('blog_session_secret', $generated);
        }

        if ($this->ephemeralSecret === null) {
            $this->ephemeralSecret = bin2hex(random_bytes(32));
        }

        return $this->ephemeralSecret;
    }

    public function createSessionToken(string $username, ?int $nowSeconds = null): string
    {
        $now = $nowSeconds ?? time();
        $payload = $username . ':' . $now;
        $sig = hash_hmac('sha256', $payload, $this->getSessionSecret());

        return $payload . '.' . $sig;
    }

    public function createApiKeyToken(string $username, ?int $nowSeconds = null, ?string $nonceHex = null): string
    {
        $cleanUser = trim($username);
        if ($cleanUser === '') {
            throw new \InvalidArgumentException('username is required to create an API key token');
        }
        $secret = $this->getSessionSecret();
        if (trim($secret) === '') {
            throw new \InvalidArgumentException('session secret is required to create an API key token');
        }
        $issuedAt = $nowSeconds ?? time();
        if ($issuedAt <= 0) {
            throw new \InvalidArgumentException('nowSeconds must be a positive integer');
        }
        $nonce = $nonceHex !== null ? strtolower($nonceHex) : bin2hex(random_bytes(8));
        if (preg_match('/\A[0-9a-f]{16}\z/', $nonce) !== 1) {
            throw new \InvalidArgumentException('nonceHex must be a 16-character hex string');
        }

        $userB64Url = self::base64UrlEncode($cleanUser);
        $payload = self::API_KEY_PREFIX . '.' . $userB64Url . '.' . $issuedAt . '.' . $nonce;
        $sig = hash_hmac('sha256', $payload, $secret);

        return $payload . '.' . $sig;
    }

    /**
     * @return array{username:string,authType:'bearer',issuedAt:int,needsRefresh:bool}|null
     */
    public function verifyApiKeyToken(?string $rawToken): ?array
    {
        if (!is_string($rawToken) || $rawToken === '') {
            return null;
        }
        $secret = $this->getSessionSecret();
        if (trim($secret) === '') {
            return null;
        }
        $parts = explode('.', $rawToken);
        if (count($parts) !== 5) {
            return null;
        }
        [$prefix, $userB64Url, $issuedStr, $nonce, $sig] = $parts;
        if ($prefix !== self::API_KEY_PREFIX) {
            return null;
        }
        if ($userB64Url === '' || preg_match('/\A[A-Za-z0-9_-]+\z/', $userB64Url) !== 1) {
            return null;
        }
        if ($issuedStr === '' || !ctype_digit($issuedStr)) {
            return null;
        }
        $issuedAt = (int) $issuedStr;
        if ($issuedAt <= 0) {
            return null;
        }
        if ($nonce === '' || preg_match('/\A[0-9a-f]{16}\z/i', $nonce) !== 1) {
            return null;
        }
        if ($sig === '' || preg_match('/\A[0-9a-f]{64}\z/i', $sig) !== 1) {
            return null;
        }

        $payload = $prefix . '.' . $userB64Url . '.' . $issuedStr . '.' . $nonce;
        $expected = hash_hmac('sha256', $payload, $secret);
        if (!hash_equals($expected, strtolower($sig))) {
            return null;
        }

        $decodedUser = self::base64UrlDecode($userB64Url);
        if ($decodedUser === null || trim($decodedUser) === '') {
            return null;
        }

        return [
            'username' => trim($decodedUser),
            'authType' => 'bearer',
            'issuedAt' => $issuedAt,
            'needsRefresh' => false,
        ];
    }

    /**
     * @return array{username:string,authType:'session',issuedAt:int,needsRefresh:bool}|null
     */
    public function verifySessionToken(?string $rawCookie, ?int $nowSeconds = null): ?array
    {
        if (!is_string($rawCookie) || $rawCookie === '') {
            return null;
        }
        $dotPos = strrpos($rawCookie, '.');
        if ($dotPos === false || $dotPos < 1) {
            return null;
        }
        $payload = substr($rawCookie, 0, $dotPos);
        $sig = substr($rawCookie, $dotPos + 1);
        $expected = hash_hmac('sha256', $payload, $this->getSessionSecret());
        if (!hash_equals($expected, $sig)) {
            return null;
        }

        $colonPos = strrpos($payload, ':');
        if ($colonPos === false || $colonPos < 1) {
            return null;
        }
        $username = substr($payload, 0, $colonPos);
        $issuedStr = substr($payload, $colonPos + 1);
        if ($issuedStr === '' || !ctype_digit($issuedStr)) {
            return null;
        }
        $issuedAt = (int) $issuedStr;
        $now = $nowSeconds ?? time();
        if ($issuedAt <= 0 || $issuedAt > ($now + 60) || ($now - $issuedAt) > self::SESSION_TTL_SECONDS) {
            return null;
        }

        return [
            'username' => $username,
            'authType' => 'session',
            'issuedAt' => $issuedAt,
            'needsRefresh' => ($now - $issuedAt) >= self::SESSION_REFRESH_THRESHOLD_SECONDS,
        ];
    }

    public function sessionNeedsRefresh(
        ?string $rawCookie,
        ?int $nowSeconds = null,
        int $thresholdSeconds = self::SESSION_REFRESH_THRESHOLD_SECONDS,
    ): bool {
        $verified = $this->verifySessionToken($rawCookie, $nowSeconds);
        if ($verified === null) {
            return false;
        }
        $now = $nowSeconds ?? time();

        return ($now - $verified['issuedAt']) >= $thresholdSeconds;
    }

    /**
     * @return array{username:string,authType:'bearer',needsRefresh:bool}|array{username:string,authType:'bearer',issuedAt:int,needsRefresh:bool}|null
     */
    public function authenticateBearer(?string $authHeader): ?array
    {
        if (!is_string($authHeader)) {
            return null;
        }
        if (preg_match('/\ABearer\s+(\S+)\z/i', trim($authHeader), $m) !== 1) {
            return null;
        }
        $presented = $m[1];
        $expected = trim($this->config->apiToken);
        if ($expected !== '' && hash_equals($expected, $presented)) {
            return ['username' => 'api', 'authType' => 'bearer', 'needsRefresh' => false];
        }

        return $this->verifyApiKeyToken($presented);
    }

    /**
     * @param array<string,mixed> $server
     * @param array<string,mixed> $cookies
     * @return array{username:string,authType:'bearer',needsRefresh:bool}|array{username:string,authType:'bearer',issuedAt:int,needsRefresh:bool}|array{username:string,authType:'session',issuedAt:int,needsRefresh:bool}|null
     */
    public function authenticateRequest(array $server, array $cookies = [], ?int $nowSeconds = null): ?array
    {
        $authHeader = $server['HTTP_AUTHORIZATION'] ?? $server['REDIRECT_HTTP_AUTHORIZATION'] ?? null;
        if (!is_string($authHeader) && isset($server['HTTP_COOKIE']) && is_string($server['HTTP_COOKIE'])) {
            $parsedCookies = self::parseCookieHeader($server['HTTP_COOKIE']);
            $cookies = $cookies + $parsedCookies;
        }
        $bearer = $this->authenticateBearer(is_string($authHeader) ? $authHeader : null);
        if ($bearer !== null) {
            return $bearer;
        }

        $rawCookie = $cookies[self::COOKIE_NAME] ?? null;
        if (!is_string($rawCookie) && isset($server['HTTP_COOKIE']) && is_string($server['HTTP_COOKIE'])) {
            $parsedCookies = self::parseCookieHeader($server['HTTP_COOKIE']);
            $rawCookie = $parsedCookies[self::COOKIE_NAME] ?? null;
        }

        return $this->verifySessionToken(is_string($rawCookie) ? $rawCookie : null, $nowSeconds);
    }

    public function verifyCredentials(string $username, string $password): bool
    {
        return $this->authenticator->verifyCredentials($username, $password);
    }

    public static function buildSessionCookie(string $value, int $maxAgeSeconds, bool $secure): string
    {
        $parts = [
            self::COOKIE_NAME . '=' . rawurlencode($value),
            'Path=/',
            'HttpOnly',
            'SameSite=Lax',
            'Max-Age=' . max(0, $maxAgeSeconds),
        ];
        if ($maxAgeSeconds <= 0) {
            $parts[] = 'Expires=Thu, 01 Jan 1970 00:00:00 GMT';
        }
        if ($secure) {
            $parts[] = 'Secure';
        }

        return implode('; ', $parts);
    }

    private static function base64UrlEncode(string $raw): string
    {
        return rtrim(strtr(base64_encode($raw), '+/', '-_'), '=');
    }

    private static function base64UrlDecode(string $encoded): ?string
    {
        if ($encoded === '' || preg_match('/\A[A-Za-z0-9_-]+\z/', $encoded) !== 1) {
            return null;
        }
        $padded = strtr($encoded, '-_', '+/');
        $rem = strlen($padded) % 4;
        if ($rem === 1) {
            return null;
        }
        if ($rem > 0) {
            $padded .= str_repeat('=', 4 - $rem);
        }
        $decoded = base64_decode($padded, true);
        if (!is_string($decoded)) {
            return null;
        }
        if (self::base64UrlEncode($decoded) !== $encoded) {
            return null;
        }

        return $decoded;
    }

    /**
     * @return array<string,string>
     */
    private static function parseCookieHeader(string $header): array
    {
        $out = [];
        foreach (explode(';', $header) as $pair) {
            $eq = strpos($pair, '=');
            if ($eq === false) {
                continue;
            }
            $k = trim(substr($pair, 0, $eq));
            $v = trim(substr($pair, $eq + 1));
            if ($k !== '') {
                $out[$k] = urldecode($v);
            }
        }

        return $out;
    }
}
