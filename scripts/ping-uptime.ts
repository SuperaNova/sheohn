// Pings each PING_TARGET on the live site and records latency/status to Upstash Redis.
// Dependency-free so CI can run it without npm ci: node scripts/ping-uptime.ts
// (locally: node --env-file=.env scripts/ping-uptime.ts). Exits 1 if any endpoint is unhealthy.
import {
  buildPingEntry,
  isHealthyPing,
  MAX_PINGS,
  PING_TARGETS,
  PINGS_KEY,
  type PingEntry,
  type PingTarget,
} from '../src/lib/uptime-ping.ts';

const BASE_URL = process.env.UPTIME_TARGET_BASE_URL ?? 'https://www.sheohn.dev';
const REQUEST_TIMEOUT_MS = 10_000;

async function pingOne(target: PingTarget): Promise<PingEntry> {
  const url = new URL(target.path, BASE_URL).toString();
  const startedAtMs = Date.now();
  let status: number;

  try {
    const response = await fetch(url, {
      method: target.method,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    status = response.status;
  } catch (err) {
    // Network error or timeout: 0 is not a real status, so it always reads as unhealthy.
    console.error(`[ping-uptime] ${target.endpoint} (${url}) failed:`, err);
    status = 0;
  }

  return buildPingEntry(target, {
    status,
    startedAtMs,
    finishedAtMs: Date.now(),
  });
}

// Same storage as @upstash/redis's lpush of an object: a JSON string per list item.
async function recordPings(entries: PingEntry[]): Promise<void> {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new Error('UPSTASH_REDIS_REST_URL/TOKEN not set');

  const commands = [
    ...entries.map((entry) => ['LPUSH', PINGS_KEY, JSON.stringify(entry)]),
    ['LTRIM', PINGS_KEY, '0', String(MAX_PINGS - 1)],
  ];
  const response = await fetch(`${url}/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(commands),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Upstash pipeline failed: ${response.status}`);
  }
}

async function main(): Promise<void> {
  const entries: PingEntry[] = [];
  for (const target of PING_TARGETS) {
    const entry = await pingOne(target);
    entries.push(entry);
    console.log(
      `[ping-uptime] ${target.endpoint} -> ${entry.status} in ${entry.ms}ms (expected ${target.expectedStatus})`,
    );
  }

  await recordPings(entries);

  const unhealthy = entries.filter((entry) => !isHealthyPing(entry));
  if (unhealthy.length > 0) {
    console.error(
      `[ping-uptime] unhealthy: ${unhealthy.map((e) => `${e.endpoint}=${e.status}`).join(', ')}`,
    );
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[ping-uptime] fatal error:', err);
  process.exit(1);
});
