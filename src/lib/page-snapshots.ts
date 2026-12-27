// Cached Redis reads behind /stats and /status: query strings bypass the CDN cache.
import { createHash } from 'node:crypto';
import { Redis } from '@upstash/redis';
import { z } from 'zod';
import { AGENT_TOOL_NAMES } from './agent-metrics';
import { getAgentStats, getMcpToolCounts } from './agent-redis';
import { getRecentViolations } from './csp-redis';
import { getRouteStats } from './rum-redis';
import { createSnapshot, type Snapshot } from './snapshot-cache';
import { getRecentPings } from './uptime-redis';

// Read defensively so this also works where import.meta.env is undefined (e.g. vitest).
const metaEnv = (
  import.meta as ImportMeta & { env?: Record<string, string | undefined> }
).env;

const redis = new Redis({
  url: metaEnv?.UPSTASH_REDIS_REST_URL || process.env.UPSTASH_REDIS_REST_URL,
  token:
    metaEnv?.UPSTASH_REDIS_REST_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN,
});

const MEMORY_TTL_MS = 5 * 60_000;
const STATS_SHARED_TTL_SECONDS = 60 * 60;
const STATUS_SHARED_TTL_SECONDS = 30 * 60;

// Bump the key version when a shape changes.
const STATS_KEY_PREFIX = 'snapshot:stats:v1';
const STATUS_KEY = 'snapshot:status:v1';

const PercentilesSchema = z.object({
  p50: z.number(),
  p75: z.number(),
  p95: z.number(),
});

const StatsSchema = z.object({
  routeStats: z.array(
    z.object({
      route: z.string(),
      stats: z.object({
        pageviews: z.number(),
        percentiles: z.object({
          lcp: PercentilesSchema,
          cls: PercentilesSchema,
          inp: PercentilesSchema,
        }),
      }),
    }),
  ),
  agentStats: z.object({
    requests: z.object({
      total: z.number(),
      rejected: z.number(),
      busy: z.number(),
      offline: z.number(),
      quota: z.number(),
      rejectionRate: z.number(),
    }),
    toolCalls: z.array(
      z.object({ name: z.enum(AGENT_TOOL_NAMES), count: z.number() }),
    ),
    latency: z.object({ p50: z.number(), p95: z.number() }),
    cache: z.object({
      hits: z.number(),
      misses: z.number(),
      hitRate: z.number(),
    }),
    guardrail: z.object({ safety: z.number(), outputFilter: z.number() }),
    modelFallbacks: z.array(
      z.object({ modelId: z.string(), count: z.number() }),
    ),
  }),
  mcpToolCounts: z.record(z.string(), z.number()),
});

const StatusSchema = z.object({
  pings: z.array(
    z.object({
      ts: z.number(),
      endpoint: z.string(),
      ms: z.number(),
      status: z.number(),
    }),
  ),
  violations: z.array(
    z.object({
      directive: z.string(),
      blockedUri: z.string(),
      count: z.number(),
      lastSeen: z.number(),
    }),
  ),
});

type StatsSnapshot = z.infer<typeof StatsSchema>;
type StatusSnapshot = z.infer<typeof StatusSchema>;

function redisSnapshot<T>(
  key: string,
  schema: z.ZodType<T>,
  sharedTtlSeconds: number,
  load: () => Promise<{ value: T; complete: boolean }>,
): Snapshot<T> {
  return createSnapshot<T>({
    load,
    readShared: async () => {
      const parsed = schema.safeParse(await redis.get(key));
      return parsed.success ? parsed.data : null;
    },
    writeShared: async (value) => {
      await redis.set(key, value, { ex: sharedTtlSeconds });
    },
    memoryTtlMs: MEMORY_TTL_MS,
  });
}

async function loadStats(knownRoutes: string[]) {
  let complete = true;
  const onError = () => {
    complete = false;
  };
  const [routeStats, agentStats, mcpToolCounts] = await Promise.all([
    Promise.all(
      knownRoutes.map(async (route) => ({
        route,
        stats: await getRouteStats(route, onError),
      })),
    ),
    getAgentStats(onError),
    getMcpToolCounts(onError),
  ]);
  return { value: { routeStats, agentStats, mcpToolCounts }, complete };
}

async function loadStatus() {
  let complete = true;
  const onError = () => {
    complete = false;
  };
  const [pings, violations] = await Promise.all([
    getRecentPings(150, onError),
    getRecentViolations(20, onError),
  ]);
  return { value: { pings, violations }, complete };
}

const statsSnapshots = new Map<string, Snapshot<StatsSnapshot>>();

export function getStatsSnapshot(
  knownRoutes: string[],
): Promise<StatsSnapshot> {
  // A deployment can add routes, so the route list is part of the key.
  const routesHash = createHash('sha256')
    .update(knownRoutes.join('\n'))
    .digest('hex')
    .slice(0, 12);
  const key = `${STATS_KEY_PREFIX}:${routesHash}`;
  let snapshot = statsSnapshots.get(key);
  if (!snapshot) {
    snapshot = redisSnapshot(key, StatsSchema, STATS_SHARED_TTL_SECONDS, () =>
      loadStats(knownRoutes),
    );
    statsSnapshots.set(key, snapshot);
  }
  return snapshot.get();
}

const statusSnapshot = redisSnapshot(
  STATUS_KEY,
  StatusSchema,
  STATUS_SHARED_TTL_SECONDS,
  loadStatus,
);

export function getStatusSnapshot(): Promise<StatusSnapshot> {
  return statusSnapshot.get();
}
