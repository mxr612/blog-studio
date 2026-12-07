export interface RateLimiter {
  hit(key: string, now?: number): boolean;
  clear(key: string): void;
}

export function createRateLimiter({
  windowMs,
  max,
  maxTracked = 10_000,
}: {
  windowMs: number;
  max: number;
  maxTracked?: number;
}): RateLimiter {
  const seen = new Map<string, number[]>();
  return {
    hit(key: string, now = Date.now()): boolean {
      const recent = (seen.get(key) ?? []).filter((at) => now - at < windowMs);
      if (recent.length >= max) {
        seen.set(key, recent);
        return false;
      }
      if (!seen.has(key) && seen.size >= maxTracked) {
        const oldest = seen.keys().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
      recent.push(now);
      seen.set(key, recent);
      return true;
    },
    clear(key: string) {
      seen.delete(key);
    },
  };
}

export function extractClientIp(request: Request, fallbackIp?: string): string {
  const forwarded = request.headers
    .get("x-forwarded-for")
    ?.split(",")
    .at(-1)
    ?.trim();
  if (forwarded) return forwarded;
  return fallbackIp?.trim() || "unknown";
}
