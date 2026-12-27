import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import type { LimitOutcome } from './chat-guard';
import type { MemoryLimiter } from './memory-limit';

// Shared Upstash Redis client, built once at module load; import.meta.env first (Astro SSR),
// process.env as the runtime fallback.
const redis = new Redis({
  url:
    import.meta.env.UPSTASH_REDIS_REST_URL ||
    process.env.UPSTASH_REDIS_REST_URL,
  token:
    import.meta.env.UPSTASH_REDIS_REST_TOKEN ||
    process.env.UPSTASH_REDIS_REST_TOKEN,
});

const KILL_SWITCH_KEY = 'agent:killswitch';
const KILL_SWITCH_TTL_MS = 15_000;

// Sliding-window limiter on the shared client; each route passes its own prefix and window.
// `fixed` aligns windows to the clock (a '1 d' window resets at UTC midnight).
export function createRateLimiter(
  prefix: string,
  tokens: number,
  window: Parameters<typeof Ratelimit.slidingWindow>[1],
  algorithm: 'sliding' | 'fixed' = 'sliding',
): Ratelimit {
  return new Ratelimit({
    redis,
    limiter:
      algorithm === 'fixed'
        ? Ratelimit.fixedWindow(tokens, window)
        : Ratelimit.slidingWindow(tokens, window),
    // Nothing reads Upstash's analytics events, and each limit call would write them.
    analytics: false,
    prefix,
  });
}

async function fetchKillSwitch(): Promise<unknown> {
  try {
    return await redis.get(KILL_SWITCH_KEY);
  } catch (err) {
    console.error('[ratelimit] kill-switch read failed — failing open:', err);
    return null;
  }
}

let killSwitchCache: { value: Promise<unknown>; expiresAt: number } | undefined;

// Fails OPEN (reads as unset) so a Redis outage can't take chat down. Failures are cached
// too, so an outage isn't hammered.
export function readKillSwitch(): Promise<unknown> {
  if (killSwitchCache && Date.now() < killSwitchCache.expiresAt) {
    return killSwitchCache.value;
  }
  // Never expires while pending, so concurrent callers share the read.
  const entry = { value: fetchKillSwitch(), expiresAt: Infinity };
  killSwitchCache = entry;
  void entry.value.then(() => {
    entry.expiresAt = Date.now() + KILL_SWITCH_TTL_MS;
  });
  return entry.value;
}

// Fails OPEN on infrastructure errors, or falls back to the in-memory backup when given one.
export async function safeLimit(
  limiter: Ratelimit,
  key: string,
  backup?: MemoryLimiter,
): Promise<LimitOutcome | null> {
  try {
    const result = await limiter.limit(key);
    // Upstash reports a Redis timeout as a success instead of throwing.
    if (backup && result.reason === 'timeout') return backup.limit(key);
    return result;
  } catch (err) {
    console.error('[ratelimit] limit check failed — failing open:', err);
    return backup ? backup.limit(key) : null;
  }
}
