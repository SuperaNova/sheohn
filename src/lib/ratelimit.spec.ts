import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createMemoryLimiter } from './memory-limit';

const redisGet = vi.hoisted(() => vi.fn<() => Promise<unknown>>());
const upstashLimit = vi.hoisted(() => vi.fn<() => Promise<unknown>>());

vi.mock('@upstash/redis', () => ({
  Redis: class {
    get = redisGet;
  },
}));

vi.mock('@upstash/ratelimit', () => ({
  Ratelimit: class {
    static fixedWindow() {}
    static slidingWindow() {}
    limit = upstashLimit;
  },
}));

async function load() {
  const ratelimit = await import('./ratelimit');
  return {
    ...ratelimit,
    limiter: ratelimit.createRateLimiter('test', 1, '1 m'),
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(0);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  redisGet.mockReset();
  upstashLimit.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('safeLimit', () => {
  const outcome = { success: false, limit: 1, remaining: 0, reset: 5 };

  test('returns the Redis result without touching the backup', async () => {
    const { safeLimit, limiter } = await load();
    const backup = { limit: vi.fn() };
    upstashLimit.mockResolvedValue(outcome);
    expect(await safeLimit(limiter, 'key', backup)).toEqual(outcome);
    expect(backup.limit).not.toHaveBeenCalled();
  });

  test('returns null on an error without a backup', async () => {
    const { safeLimit, limiter } = await load();
    upstashLimit.mockRejectedValue(new Error('down'));
    expect(await safeLimit(limiter, 'key')).toBeNull();
  });

  test('enforces the backup on an error', async () => {
    const { safeLimit, limiter } = await load();
    const backup = createMemoryLimiter(1, 60_000);
    upstashLimit.mockRejectedValue(new Error('down'));
    expect((await safeLimit(limiter, 'key', backup))?.success).toBe(true);
    expect((await safeLimit(limiter, 'key', backup))?.success).toBe(false);
  });

  test('enforces the backup when Upstash times out', async () => {
    const { safeLimit, limiter } = await load();
    const backup = createMemoryLimiter(0, 60_000);
    upstashLimit.mockResolvedValue({ success: true, reason: 'timeout' });
    expect((await safeLimit(limiter, 'key', backup))?.success).toBe(false);
  });
});

describe('readKillSwitch', () => {
  test('reads once per 15 seconds', async () => {
    const { readKillSwitch } = await load();
    redisGet.mockResolvedValueOnce('1').mockResolvedValueOnce(null);
    expect(await readKillSwitch()).toBe('1');
    vi.setSystemTime(14_999);
    expect(await readKillSwitch()).toBe('1');
    expect(redisGet).toHaveBeenCalledTimes(1);
    vi.setSystemTime(15_000);
    expect(await readKillSwitch()).toBeNull();
    expect(redisGet).toHaveBeenCalledTimes(2);
  });

  test('shares one read between concurrent callers', async () => {
    const { readKillSwitch } = await load();
    redisGet.mockResolvedValue('1');
    expect(await Promise.all([readKillSwitch(), readKillSwitch()])).toEqual([
      '1',
      '1',
    ]);
    expect(redisGet).toHaveBeenCalledTimes(1);
  });

  test('reads a failure as off and caches it', async () => {
    const { readKillSwitch } = await load();
    redisGet.mockRejectedValue(new Error('down'));
    expect(await readKillSwitch()).toBeNull();
    vi.setSystemTime(14_999);
    expect(await readKillSwitch()).toBeNull();
    expect(redisGet).toHaveBeenCalledTimes(1);
  });
});
