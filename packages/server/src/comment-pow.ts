import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto";
import type { PowChallenge } from "@blog-studio/protocol";

export const DEFAULT_POW_MAX_NUMBER = 500_000;
export const MIN_POW_MAX_NUMBER = 1_000;
export const MAX_POW_MAX_NUMBER = 5_000_000;

export const DEFAULT_POW_TTL_MS = 300_000;
export const MIN_POW_TTL_MS = 30_000;
export const MAX_POW_TTL_MS = 3_600_000;

const HEX64_RE = /^[0-9a-f]{64}$/;
const SALT_HEX_RE = /^[0-9a-f]{16,128}$/;

function normalizeBoundedInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  let parsed: number;
  if (typeof raw === "number") {
    parsed = raw;
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return fallback;
    parsed = Number(trimmed);
  } else {
    return fallback;
  }
  if (!Number.isInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function normalizePowMaxNumber(raw: unknown): number {
  return normalizeBoundedInt(
    raw,
    DEFAULT_POW_MAX_NUMBER,
    MIN_POW_MAX_NUMBER,
    MAX_POW_MAX_NUMBER,
  );
}

export function normalizePowTtlMs(raw: unknown): number {
  return normalizeBoundedInt(
    raw,
    DEFAULT_POW_TTL_MS,
    MIN_POW_TTL_MS,
    MAX_POW_TTL_MS,
  );
}

export function isHoneypotTriggered(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

export interface PowReplayStore {
  has(signature: string, now?: number): boolean | Promise<boolean>;
  consume(
    signature: string,
    expiresAt: number,
    now?: number,
  ): boolean | Promise<boolean>;
}

export function createMemoryPowReplayStore({
  maxTracked = 50_000,
}: {
  maxTracked?: number;
} = {}): PowReplayStore & { prune(now?: number): number; clear(): void; readonly size: number } {
  const cap =
    Number.isInteger(maxTracked) && maxTracked > 0 ? maxTracked : 50_000;
  const used = new Map<string, number>();

  const prune = (now = Date.now()): number => {
    let removed = 0;
    for (const [sig, expiresAt] of used) {
      if (expiresAt < now) {
        used.delete(sig);
        removed++;
      }
    }
    return removed;
  };

  return {
    has(signature: string, now = Date.now()): boolean {
      const expiresAt = used.get(signature);
      if (expiresAt === undefined) return false;
      if (expiresAt < now) {
        used.delete(signature);
        return false;
      }
      return true;
    },
    consume(signature: string, expiresAt: number, now = Date.now()): boolean {
      const existing = used.get(signature);
      if (existing !== undefined) {
        if (existing >= now) return false;
        used.delete(signature);
      }
      if (used.size >= cap) {
        prune(now);
      }
      while (used.size >= cap) {
        const oldest = used.keys().next().value;
        if (oldest === undefined) break;
        used.delete(oldest);
      }
      used.set(signature, expiresAt);
      return true;
    },
    prune,
    clear() {
      used.clear();
    },
    get size() {
      return used.size;
    },
  };
}

function signPowPayload(
  parts: {
    challenge: string;
    salt: string;
    maxNumber: number;
    expiresAt: number;
    slug: string;
  },
  secret: string,
): string {
  const canonical = `comment-pow-v1|${parts.challenge}|${parts.salt}|${parts.maxNumber}|${parts.expiresAt}|${encodeURIComponent(parts.slug)}`;
  return createHmac("sha256", secret).update(canonical).digest("hex");
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const bufA = Buffer.from(a, "hex");
  const bufB = Buffer.from(b, "hex");
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

export function createPowChallenge(options: {
  secret: string;
  slug: string;
  maxNumber?: number;
  ttlMs?: number;
  now?: number;
  salt?: string;
  secretNumber?: number;
}): PowChallenge {
  const maxNumber =
    options.maxNumber !== undefined
      ? options.maxNumber
      : DEFAULT_POW_MAX_NUMBER;
  if (
    !Number.isSafeInteger(maxNumber) ||
    maxNumber < 0 ||
    maxNumber > MAX_POW_MAX_NUMBER
  ) {
    throw new RangeError("Invalid PoW maxNumber");
  }

  const ttlMs =
    options.ttlMs !== undefined ? options.ttlMs : DEFAULT_POW_TTL_MS;
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) {
    throw new RangeError("Invalid PoW ttlMs");
  }

  const salt = options.salt ?? randomBytes(16).toString("hex");
  if (!SALT_HEX_RE.test(salt)) {
    throw new RangeError("Invalid PoW salt");
  }

  const secretNumber = options.secretNumber ?? randomInt(0, maxNumber + 1);
  if (
    !Number.isSafeInteger(secretNumber) ||
    secretNumber < 0 ||
    secretNumber > maxNumber
  ) {
    throw new RangeError("Invalid PoW secretNumber");
  }

  const now = options.now ?? Date.now();
  const expiresAt = now + ttlMs;
  const challenge = createHash("sha256")
    .update(`${salt}:${secretNumber}`)
    .digest("hex");
  const signature = signPowPayload(
    { challenge, salt, maxNumber, expiresAt, slug: options.slug },
    options.secret,
  );

  return {
    algorithm: "SHA-256",
    challenge,
    salt,
    maxNumber,
    expiresAt,
    signature,
  };
}

export type PowVerificationResult =
  | { ok: true; signature: string; expiresAt: number }
  | { ok: false; reason: string };

export async function verifyPowSolution(
  raw: unknown,
  options: {
    secret: string;
    slug: string;
    store?: PowReplayStore;
    consume?: boolean;
    now?: number;
  },
): Promise<PowVerificationResult> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, reason: "Invalid verification challenge" };
  }

  const candidate = raw as Record<string, unknown>;
  const {
    algorithm,
    challenge,
    salt,
    signature,
    maxNumber,
    number,
    expiresAt,
  } = candidate;

  if (
    algorithm !== "SHA-256" ||
    typeof challenge !== "string" ||
    !HEX64_RE.test(challenge) ||
    typeof salt !== "string" ||
    !SALT_HEX_RE.test(salt) ||
    typeof signature !== "string" ||
    !HEX64_RE.test(signature) ||
    typeof maxNumber !== "number" ||
    !Number.isSafeInteger(maxNumber) ||
    maxNumber < 0 ||
    maxNumber > MAX_POW_MAX_NUMBER ||
    typeof number !== "number" ||
    !Number.isSafeInteger(number) ||
    number < 0 ||
    number > maxNumber ||
    typeof expiresAt !== "number" ||
    !Number.isSafeInteger(expiresAt)
  ) {
    return { ok: false, reason: "Invalid verification challenge" };
  }

  const now = options.now ?? Date.now();
  if (now > expiresAt) {
    return { ok: false, reason: "Verification challenge expired" };
  }

  const expectedSignature = signPowPayload(
    { challenge, salt, maxNumber, expiresAt, slug: options.slug },
    options.secret,
  );
  if (!timingSafeHexEqual(signature, expectedSignature)) {
    return { ok: false, reason: "Invalid verification signature" };
  }

  if (options.store && (await options.store.has(signature, now))) {
    return { ok: false, reason: "Verification challenge already used" };
  }

  const computedChallenge = createHash("sha256")
    .update(`${salt}:${number}`)
    .digest("hex");
  if (!timingSafeHexEqual(computedChallenge, challenge)) {
    return { ok: false, reason: "Incorrect verification solution" };
  }

  if ((options.consume ?? true) && options.store) {
    if (!(await options.store.consume(signature, expiresAt, now))) {
      return { ok: false, reason: "Verification challenge already used" };
    }
  }

  return { ok: true, signature, expiresAt };
}
