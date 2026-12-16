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
     * @return array{username:string,authType:'bearer',needsRefresh:bool}|null
     */
    public function authenticateBearer(?string $authHeader): ?array
    {
        $expected = trim($this->config->apiToken);
        if ($expected === '' || !is_string($authHeader)) {
            return null;
        }
        if (preg_match('/\ABearer\s+(\S+)\z/i', trim($authHeader), $m) !== 1) {
            return null;
        }
        if (!hash_equals($expected, $m[1])) {
            return null;
        }

        return ['username' => 'api', 'authType' => 'bearer', 'needsRefresh' => false];
    }

    /**
     * @param array<string,mixed> $server
     * @param array<string,mixed> $cookies
     * @return array{username:string,authType:'bearer',needsRefresh:bool}|array{username:string,authType:'session',issuedAt:int,needsRefresh:bool}|null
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
