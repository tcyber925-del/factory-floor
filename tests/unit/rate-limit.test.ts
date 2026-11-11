import { describe, expect, it } from 'vitest';
import { createRateLimiter } from '../../src/core/rate-limit';

describe('createRateLimiter', () => {
  it('blocks after the limit and resets after the window', () => {
    let now = 0;
    const limiter = createRateLimiter({ limit: 5, windowMs: 60_000, now: () => now });
    for (let index = 0; index < 5; index += 1) limiter.fail('key');
    expect(limiter.check('key').allowed).toBe(false);
    expect(limiter.check('key').retryAfterSeconds).toBeGreaterThan(0);

    now = 60_001;
    expect(limiter.check('key').allowed).toBe(true);
  });

  it('resets a key after a successful login', () => {
    const now = 0;
    const limiter = createRateLimiter({ limit: 1, windowMs: 60_000, now: () => now });
    limiter.fail('key');
    expect(limiter.check('key').allowed).toBe(false);
    limiter.reset('key');
    expect(limiter.check('key').allowed).toBe(true);
  });
});
