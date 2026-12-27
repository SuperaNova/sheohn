// Reads uptime ping history for /status; scripts/ping-uptime.ts writes it over Upstash REST.
import { Redis } from '@upstash/redis';
import { parsePingEntry, PINGS_KEY, type PingEntry } from './uptime-ping';

// Read defensively so this also works where import.meta.env is undefined (e.g. vitest).
const metaEnv = (
  import.meta as ImportMeta & { env?: Record<string, string | undefined> }
).env;

const redis = new Redis({
  url: metaEnv?.UPSTASH_REDIS_REST_URL || process.env.UPSTASH_REDIS_REST_URL,
  token:
    metaEnv?.UPSTASH_REDIS_REST_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN,
});

/** Newest-first recent pings; returns [] on any Redis error so /status shows its empty state. */
export async function getRecentPings(
  limit = 150,
  onError?: () => void,
): Promise<PingEntry[]> {
  try {
    const raw = await redis.lrange<unknown>(PINGS_KEY, 0, limit - 1);
    return raw
      .map((item) => parsePingEntry(item))
      .filter((entry): entry is PingEntry => entry !== null);
  } catch (err) {
    console.error('[uptime-redis] getRecentPings failed — failing open:', err);
    onError?.();
    return [];
  }
}
