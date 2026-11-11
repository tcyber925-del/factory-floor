export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  check(key: string): RateLimitResult;
  fail(key: string): void;
  reset(key: string): void;
}

export function createRateLimiter(options: {
  limit: number;
  windowMs: number;
  now?: () => number;
}): RateLimiter {
  const entries = new Map<string, { count: number; resetAt: number }>();
  const now = options.now ?? Date.now;

  const current = (key: string) => {
    const entry = entries.get(key);
    if (!entry) return null;
    if (entry.resetAt <= now()) {
      entries.delete(key);
      return null;
    }
    return entry;
  };

  return {
    check(key) {
      const entry = current(key);
      if (!entry) return { allowed: true, retryAfterSeconds: 0 };
      if (entry.count < options.limit) return { allowed: true, retryAfterSeconds: 0 };
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now()) / 1000)),
      };
    },
    fail(key) {
      const entry = current(key);
      if (entry) {
        entry.count += 1;
        return;
      }
      entries.set(key, { count: 1, resetAt: now() + options.windowMs });
    },
    reset(key) {
      entries.delete(key);
    },
  };
}
