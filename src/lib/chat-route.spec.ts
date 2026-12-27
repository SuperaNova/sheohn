import { beforeEach, describe, expect, test, vi } from 'vitest';

const calls: string[] = [];

vi.mock('./ratelimit', () => ({
  createRateLimiter: (prefix: string) => ({ prefix }),
  safeLimit: async (limiter: { prefix: string }) => {
    calls.push(limiter.prefix);
    return { success: false, limit: 1, remaining: 0, reset: Date.now() };
  },
  readKillSwitch: async () => {
    calls.push('killswitch');
    return null;
  },
}));

const recordAgentRequest = vi.hoisted(() =>
  vi.fn<(reason?: string) => Promise<void>>(async () => {}),
);

vi.mock('./agent-redis', () => ({
  recordAgentCacheEvent: async () => {},
  recordAgentModelFallback: async () => {},
  recordAgentRequest,
  recordAgentTurn: async () => {},
  recordGuardrailTrip: async () => {},
}));

vi.mock('@vercel/functions', () => ({ waitUntil: () => {} }));

vi.mock('astro:content', () => ({
  getCollection: async () => [],
  getEntry: async () => ({ data: { updated: '2026-01-01' } }),
}));

import { POST } from '../pages/api/chat';

function post(
  body: string,
  headers: Record<string, string> = { 'content-type': 'application/json' },
) {
  const request = new Request('http://localhost/api/chat', {
    method: 'POST',
    headers,
    body,
  });
  return POST({ request, clientAddress: '203.0.113.9' } as never);
}

const validBody = JSON.stringify({
  messages: [{ role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
});

beforeEach(() => {
  calls.length = 0;
});

describe('POST /api/chat', () => {
  test('415s text/plain that only mentions json', async () => {
    const response = await post(validBody, {
      'content-type': 'text/plain; x=application/json',
    });
    expect(response.status).toBe(415);
    expect(calls).toEqual([]);
  });

  test('403s a cross-site browser request before spending any budget', async () => {
    const response = await post(validBody, {
      'content-type': 'application/json',
      origin: 'https://evil.example',
    });
    expect(response.status).toBe(403);
    expect(calls).toEqual([]);
  });

  test('400s invalid JSON before spending any budget', async () => {
    const response = await post('{not json');
    expect(response.status).toBe(400);
    expect(calls).toEqual([]);
  });

  test('400s a body that fails the schema before spending any budget', async () => {
    const response = await post(JSON.stringify({}));
    expect(response.status).toBe(400);
    expect(calls).toEqual([]);
  });

  test('400s a history with no text before spending any budget', async () => {
    const response = await post(
      JSON.stringify({
        messages: [
          {
            role: 'user',
            parts: [
              {
                type: 'file',
                mediaType: 'text/html',
                url: 'https://x.example',
              },
            ],
          },
        ],
      }),
    );
    expect(response.status).toBe(400);
    expect(calls).toEqual([]);
  });

  test('a valid request reaches admission', async () => {
    const response = await post(validBody);
    expect(response.status).toBe(429);
    expect(calls).toEqual(['killswitch', 'ratelimit_chat']);
  });

  test('records at most 30 rejections a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
      recordAgentRequest.mockClear();
      for (let i = 0; i < 35; i++) await post(validBody);
      expect(recordAgentRequest).toHaveBeenCalledTimes(30);
      expect(recordAgentRequest).toHaveBeenLastCalledWith('rate_limited');

      vi.setSystemTime(new Date('2030-01-01T00:01:00Z'));
      await post(validBody);
      expect(recordAgentRequest).toHaveBeenCalledTimes(31);
    } finally {
      vi.useRealTimers();
    }
  });
});
