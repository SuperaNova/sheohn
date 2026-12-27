import type { LimitOutcome } from './chat-guard';

export interface MemoryLimiter {
  limit(key: string): LimitOutcome;
}

// Per-instance fixed window aligned to the clock; needs no I/O.
export function createMemoryLimiter(
  tokens: number,
  windowMs: number,
  {
    maxKeys = 5000,
    now = () => Date.now(),
  }: { maxKeys?: number; now?: () => number } = {},
): MemoryLimiter {
  // Insertion order follows window order, so expired entries are always at the front.
  const entries = new Map<string, { count: number; reset: number }>();

  function makeRoom(time: number): void {
    for (const [key, entry] of entries) {
      if (entry.reset > time) break;
      entries.delete(key);
    }
    if (entries.size < maxKeys) return;
    const oldest = entries.keys().next();
    if (!oldest.done) entries.delete(oldest.value);
  }

  return {
    limit(key) {
      const time = now();
      const reset = (Math.floor(time / windowMs) + 1) * windowMs;
      let entry = entries.get(key);
      if (!entry || entry.reset !== reset) {
        entries.delete(key);
        if (entries.size >= maxKeys) makeRoom(time);
        entry = { count: 0, reset };
        entries.set(key, entry);
      }
      const success = entry.count < tokens;
      if (success) entry.count += 1;
      return { success, limit: tokens, remaining: tokens - entry.count, reset };
    },
  };
}
