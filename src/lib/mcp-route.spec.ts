import { describe, expect, test, vi } from 'vitest';

const limited: string[] = [];

vi.mock('./ratelimit', () => ({
  createRateLimiter: (prefix: string) => ({ prefix }),
  safeLimit: async (limiter: { prefix: string }) => {
    limited.push(limiter.prefix);
    return { success: true, limit: 500, remaining: 1, reset: 0 };
  },
  readKillSwitch: async () => null,
}));

vi.mock('./agent-redis', () => ({ recordMcpToolCall: async () => {} }));
vi.mock('./rag-search', () => ({
  isFactsCached: () => false,
  searchFacts: async () => ({}),
}));
vi.mock('@vercel/functions', () => ({ waitUntil: () => {} }));
vi.mock('astro:content', () => ({ getCollection: async () => [] }));

import { POST } from '../pages/mcp';

// A batch is rejected right after admission, so the SDK never runs.
function post() {
  const request = new Request('http://localhost/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '[]',
  });
  return POST({ request, clientAddress: '203.0.113.9' } as never);
}

describe('POST /mcp', () => {
  test('rejects a burst without asking Redis', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
      for (let i = 0; i < 30; i++) expect((await post()).status).toBe(400);
      const response = await post();
      expect(response.status).toBe(429);
      expect(response.headers.get('Retry-After')).toBe('60');
      expect(limited).toEqual(Array(30).fill('ratelimit_mcp_daily'));
    } finally {
      vi.useRealTimers();
    }
  });
});
