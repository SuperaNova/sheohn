import { describe, expect, test } from 'vitest';
import { createMemoryLimiter } from './memory-limit';

function clock(start = 0) {
  let time = start;
  return { now: () => time, set: (value: number) => (time = value) };
}

describe('createMemoryLimiter', () => {
  test('rejects past the token count and resets on the clock-aligned window', () => {
    const time = clock(1_500);
    const limiter = createMemoryLimiter(2, 1_000, { now: time.now });
    expect(limiter.limit('a')).toEqual({
      success: true,
      limit: 2,
      remaining: 1,
      reset: 2_000,
    });
    expect(limiter.limit('a').success).toBe(true);
    expect(limiter.limit('a')).toEqual({
      success: false,
      limit: 2,
      remaining: 0,
      reset: 2_000,
    });
    time.set(2_000);
    expect(limiter.limit('a')).toMatchObject({ success: true, reset: 3_000 });
  });

  test('counts each key separately', () => {
    const limiter = createMemoryLimiter(1, 1_000, { now: () => 0 });
    expect(limiter.limit('a').success).toBe(true);
    expect(limiter.limit('b').success).toBe(true);
    expect(limiter.limit('a').success).toBe(false);
  });

  test('rejected calls do not extend the window', () => {
    const time = clock();
    const limiter = createMemoryLimiter(1, 1_000, { now: time.now });
    limiter.limit('a');
    time.set(999);
    expect(limiter.limit('a')).toMatchObject({ success: false, reset: 1_000 });
    time.set(1_000);
    expect(limiter.limit('a').success).toBe(true);
  });

  test('evicts the oldest key once full', () => {
    const limiter = createMemoryLimiter(1, 1_000, {
      maxKeys: 2,
      now: () => 0,
    });
    limiter.limit('a');
    limiter.limit('b');
    limiter.limit('c');
    expect(limiter.limit('b').success).toBe(false);
    expect(limiter.limit('c').success).toBe(false);
    expect(limiter.limit('a').success).toBe(true);
  });

  test('drops expired keys before live ones', () => {
    const time = clock();
    const limiter = createMemoryLimiter(1, 1_000, {
      maxKeys: 3,
      now: time.now,
    });
    limiter.limit('stale');
    time.set(1_000);
    limiter.limit('b');
    limiter.limit('c');
    limiter.limit('d');
    expect(limiter.limit('b').success).toBe(false);
  });
});
