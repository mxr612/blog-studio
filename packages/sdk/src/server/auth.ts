import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import bcrypt from "bcryptjs";
import type { BlogAdminAuthConfig } from "./types.js";

export const ADMIN_COOKIE_NAME = "admin_session";
export const API_KEY_TOKEN_PREFIX = "bsk1";
export const SESSION_LIFETIME_MS = 60 * 60 * 24 * 7 * 1000;
export const SESSION_REFRESH_THRESHOLD_MS = 60 * 60 * 24 * 1000;
export const SESSION_MAX_AGE_SECONDS = SESSION_LIFETIME_MS / 1000;

export interface VerifiedApiKey {
  username: string;
  issuedAt: number;
}

function encodeBase64UrlUtf8(raw: string): string {
  return Buffer.from(raw, "utf8").toString("base64url");
}

function decodeBase64UrlUtf8(encoded: string): string | null {
  if (!encoded || !/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  const decoded = Buffer.from(encoded, "base64url").toString("utf8");
  if (encodeBase64UrlUtf8(decoded) !== encoded) return null;
  return decoded;
}

function extractBearerToken(header: string | undefined): string | null {
  const match = /^Bearer\s+(.+)$/i.exec((header ?? "").trim());
  const presented = match?.[1]?.trim() ?? "";
  return presented || null;
}

/**
 * Extract the millisecond `issuedAt` timestamp from a session token or payload.
 */
export function sessionIssuedAt(tokenOrValue: string): number | null {
  if (!tokenOrValue) return null;
  let value = tokenOrValue;
  const dot = value.lastIndexOf(".");
  if (dot > 0 && /^[0-9a-f]{64}$/i.test(value.slice(dot + 1))) {
    value = value.slice(0, dot);
  }
  const colon = value.lastIndexOf(":");
  if (colon < 0) return null;
  const written = value.slice(colon + 1);
  if (!written || !/^\d+$/.test(written)) return null;
  const at = Number(written);
  return Number.isFinite(at) && at > 0 ? at : null;
}

export function sessionIsFresh(value: string, now = Date.now()): boolean {
  const at = sessionIssuedAt(value);
  return at !== null && at <= now + 60_000 && now - at < sessionLifetimeMsCheck();
}

/**
 * Determine whether a valid session token should be slidingly refreshed.
 */
export function sessionNeedsRefresh(
  tokenOrValue: string,
  now = Date.now(),
  thresholdMs = SESSION_REFRESH_THRESHOLD_MS,
): boolean {
  const at = sessionIssuedAt(tokenOrValue);
  return (
    at !== null &&
    at <= now + 60_000 &&
    now - at >= thresholdMs &&
    now - at < SESSION_LIFETIME_MS
  );
}

function sessionLifetimeMsCheck(): number {
  return SESSION_LIFETIME_MS;
}

export function isValidBearerToken(
  header: string | undefined,
  expectedToken: string | undefined,
): boolean {
  const expected = expectedToken?.trim() ?? "";
  if (!expected) return false;
  const presented = extractBearerToken(header);
  if (!presented) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(presented), digest(expected));
}

export function createApiKeyToken(
  username: string,
  secret: string,
  options: { nowSeconds?: number; nonce?: string } = {},
): string {
  const cleanUser = username.trim();
  if (!cleanUser) {
    throw new Error("username is required to create an API key token");
  }
  if (!secret || !secret.trim()) {
    throw new Error("secret is required to create an API key token");
  }
  const issuedAtSec = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(issuedAtSec) || issuedAtSec <= 0) {
    throw new Error("nowSeconds must be a positive safe integer");
  }
  const nonce = (options.nonce ?? randomBytes(8).toString("hex")).toLowerCase();
  if (!/^[0-9a-f]{16}$/.test(nonce)) {
    throw new Error("nonce must be a 16-character hex string");
  }
  const userB64Url = encodeBase64UrlUtf8(cleanUser);
  const payload = `${API_KEY_TOKEN_PREFIX}.${userB64Url}.${issuedAtSec}.${nonce}`;
  const sig = createHmac("sha256", secret).update(payload).digest("hex");
  return `${payload}.${sig}`;
}

export function verifyApiKeyToken(
  token: string,
  secret: string,
): VerifiedApiKey | null {
  if (!token || !secret || !secret.trim()) return null;
  const parts = token.split(".");
  if (parts.length !== 5) return null;
  const [prefix, userB64Url, issuedStr, nonce, sig] = parts;
  if (prefix !== API_KEY_TOKEN_PREFIX) return null;
  if (!userB64Url || !/^[A-Za-z0-9_-]+$/.test(userB64Url)) return null;
  if (!issuedStr || !/^\d+$/.test(issuedStr)) return null;
  const issuedAt = Number(issuedStr);
  if (!Number.isSafeInteger(issuedAt) || issuedAt <= 0) return null;
  if (!nonce || !/^[0-9a-f]{16}$/i.test(nonce)) return null;
  if (!sig || !/^[0-9a-f]{64}$/i.test(sig)) return null;
  const payload = `${prefix}.${userB64Url}.${issuedStr}.${nonce}`;
  const expected = createHmac("sha256", secret).update(payload).digest("hex");
  if (
    sig.length !== expected.length ||
    !timingSafeEqual(Buffer.from(sig.toLowerCase()), Buffer.from(expected))
  ) {
    return null;
  }
  const decodedUser = decodeBase64UrlUtf8(userB64Url);
  const username = decodedUser?.trim() ?? "";
  if (!username) return null;
  return { username, issuedAt };
}

export function authenticateBearerApiKey(
  header: string | undefined,
  sessionSecret: string,
): VerifiedApiKey | null {
  const presented = extractBearerToken(header);
  if (!presented) return null;
  return verifyApiKeyToken(presented, sessionSecret);
}

export function createSessionToken(
  username: string,
  secret: string,
  now = Date.now(),
): string {
  const value = `${username}:${now}`;
  const sig = createHmac("sha256", secret).update(value).digest("hex");
  return `${value}.${sig}`;
}

export function verifySessionToken(
  token: string,
  secret: string,
  now = Date.now(),
): string | null {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const value = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!/^[0-9a-f]{64}$/i.test(sig)) return null;
  const expected = createHmac("sha256", secret).update(value).digest("hex");
  if (
    sig.length !== expected.length ||
    !timingSafeEqual(Buffer.from(sig.toLowerCase()), Buffer.from(expected))
  ) {
    return null;
  }
  if (!sessionIsFresh(value, now)) return null;
  const colon = value.lastIndexOf(":");
  if (colon <= 0) return null;
  return value.slice(0, colon);
}

export function extractCookieValue(
  cookieHeader: string | undefined,
  name: string,
): string | undefined {
  if (!cookieHeader) return undefined;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|;\\s*)${escaped}=([^;]+)`).exec(cookieHeader);
  if (!match?.[1]) return undefined;
  try {
    return decodeURIComponent(match[1].trim());
  } catch {
    return match[1].trim();
  }
}

export function buildSessionCookieHeader(
  token: string,
  maxAgeSeconds: number,
  secure: boolean,
): string {
  const parts = [
    `${ADMIN_COOKIE_NAME}=${token ? encodeURIComponent(token) : ""}`,
    "HttpOnly",
    "SameSite=Strict",
    "Path=/",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const digest = (val: string) => createHash("sha256").update(val).digest();
  return timingSafeEqual(digest(a), digest(b));
}

export async function verifyAdminCredentials(
  auth: BlogAdminAuthConfig,
  username: string,
  password: string,
): Promise<boolean> {
  const trimmedUser = username.trim();
  if (!trimmedUser || !password) return false;
  if (auth.verifyCredentials) {
    return Boolean(await auth.verifyCredentials(trimmedUser, password));
  }
  const expectedUser = (auth.username ?? "admin").trim();
  if (!timingSafeStringEqual(trimmedUser, expectedUser)) {
    return false;
  }
  if (auth.passwordHash) {
    return bcrypt.compare(password, auth.passwordHash);
  }
  if (typeof auth.password === "string" && auth.password.length > 0) {
    return timingSafeStringEqual(password, auth.password);
  }
  return false;
}

export interface AuthenticatedAdmin {
  username: string;
  authType: "bearer" | "cookie";
  issuedAt?: number;
  needsRefresh?: boolean;
}

export function authenticateAdminRequest(
  request: Request,
  auth: BlogAdminAuthConfig,
  sessionSecret: string,
  now = Date.now(),
): AuthenticatedAdmin | null {
  const authHeader = request.headers.get("authorization") ?? undefined;
  if (isValidBearerToken(authHeader, auth.apiToken)) {
    return {
      username: (auth.username ?? "admin").trim() || "admin",
      authType: "bearer",
      needsRefresh: false,
    };
  }
  const signedKey = authenticateBearerApiKey(authHeader, sessionSecret);
  if (signedKey) {
    return {
      username: signedKey.username,
      authType: "bearer",
      issuedAt: signedKey.issuedAt * 1000,
      needsRefresh: false,
    };
  }
  const token = extractCookieValue(
    request.headers.get("cookie") ?? undefined,
    ADMIN_COOKIE_NAME,
  );
  if (!token) return null;
  const user = verifySessionToken(token, sessionSecret, now);
  if (!user) return null;
  const issuedAtMs = sessionIssuedAt(token);
  return {
    username: user,
    authType: "cookie",
    ...(issuedAtMs !== null ? { issuedAt: issuedAtMs } : {}),
    needsRefresh: sessionNeedsRefresh(token, now),
  };
}
