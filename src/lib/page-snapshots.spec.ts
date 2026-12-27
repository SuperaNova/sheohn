import { beforeEach, describe, expect, test, vi } from 'vitest';
import { EMPTY_AGENT_STATS } from './agent-metrics';

type OnError = () => void;

const mocks = vi.hoisted(() => ({
  get: vi.fn<(key: string) => Promise<unknown>>(),
  set: vi.fn<(...args: unknown[]) => Promise<void>>(),
  getRouteStats: vi.fn(),
  getAgentStats: vi.fn(),
  getMcpToolCounts: vi.fn(),
  getRecentPings: vi.fn(),
  getRecentViolations: vi.fn(),
}));

vi.mock('@upstash/redis', () => ({
  Redis: class {
    get = mocks.get;
    set = mocks.set;
  },
}));
vi.mock('./rum-redis', () => ({ getRouteStats: mocks.getRouteStats }));
vi.mock('./agent-redis', () => ({
  getAgentStats: mocks.getAgentStats,
  getMcpToolCounts: mocks.getMcpToolCounts,
}));
vi.mock('./uptime-redis', () => ({ getRecentPings: mocks.getRecentPings }));
vi.mock('./csp-redis', () => ({
  getRecentViolations: mocks.getRecentViolations,
}));

const percentiles = { p50: 0, p75: 0, p95: 0 };
const routeStats = {
  pageviews: 3,
  percentiles: { lcp: percentiles, cls: percentiles, inp: percentiles },
};

const load = () => import('./page-snapshots');

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  mocks.get.mockResolvedValue(null);
  mocks.getRouteStats.mockResolvedValue(routeStats);
  mocks.getAgentStats.mockResolvedValue(EMPTY_AGENT_STATS);
  mocks.getMcpToolCounts.mockResolvedValue({ get_profile: 1 });
  mocks.getRecentPings.mockResolvedValue([]);
  mocks.getRecentViolations.mockResolvedValue([]);
});

describe('getStatsSnapshot', () => {
  test('publishes for an hour and then does no Redis reads', async () => {
    const { getStatsSnapshot } = await load();
    const first = await getStatsSnapshot(['/']);
    expect(await getStatsSnapshot(['/'])).toEqual(first);
    expect(mocks.get).toHaveBeenCalledTimes(1);
    expect(mocks.getRouteStats).toHaveBeenCalledTimes(1);
    expect(mocks.getAgentStats).toHaveBeenCalledTimes(1);
    expect(mocks.set).toHaveBeenCalledWith(
      expect.stringMatching(/^snapshot:stats:v1:/),
      first,
      { ex: 3600 },
    );
  });

  test('keys the shared value by route list', async () => {
    const { getStatsSnapshot } = await load();
    await getStatsSnapshot(['/']);
    await getStatsSnapshot(['/', '/now']);
    expect(mocks.get.mock.calls[0]?.[0]).not.toBe(mocks.get.mock.calls[1]?.[0]);
  });

  test('does not publish when a read reports an error', async () => {
    mocks.getAgentStats.mockImplementation(async (onError: OnError) => {
      onError();
      return EMPTY_AGENT_STATS;
    });
    const { getStatsSnapshot } = await load();
    await getStatsSnapshot(['/']);
    expect(mocks.set).not.toHaveBeenCalled();
  });

  test('treats a malformed shared value as a miss', async () => {
    mocks.get.mockResolvedValue({ routeStats: 'nope' });
    const { getStatsSnapshot } = await load();
    const snapshot = await getStatsSnapshot(['/']);
    expect(snapshot.routeStats).toEqual([{ route: '/', stats: routeStats }]);
    expect(mocks.getRouteStats).toHaveBeenCalledTimes(1);
  });
});

describe('getStatusSnapshot', () => {
  test('serves a shared value without reading the sources', async () => {
    const shared = {
      pings: [{ ts: 1, endpoint: 'home', ms: 2, status: 200 }],
      violations: [],
    };
    mocks.get.mockResolvedValue(shared);
    const { getStatusSnapshot } = await load();
    expect(await getStatusSnapshot()).toEqual(shared);
    expect(mocks.getRecentPings).not.toHaveBeenCalled();
  });

  test('publishes for 30 minutes', async () => {
    const { getStatusSnapshot } = await load();
    await getStatusSnapshot();
    expect(mocks.set).toHaveBeenCalledWith(
      'snapshot:status:v1',
      { pings: [], violations: [] },
      { ex: 1800 },
    );
  });

  test('does not publish when a read reports an error', async () => {
    mocks.getRecentPings.mockImplementation(
      async (_limit: number, onError: OnError) => {
        onError();
        return [];
      },
    );
    const { getStatusSnapshot } = await load();
    await getStatusSnapshot();
    expect(mocks.set).not.toHaveBeenCalled();
  });
});
