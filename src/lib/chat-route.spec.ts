import { beforeEach, describe, expect, test, vi } from 'vitest';

const calls: string[] = [];
const rejecting = new Set<string>();

vi.mock('./ratelimit', () => ({
  createRateLimiter: (prefix: string) => ({ prefix }),
  safeLimit: async (limiter: { prefix: string }) => {
    calls.push(limiter.prefix);
    const success = !rejecting.has(limiter.prefix);
    return { success, limit: 1, remaining: 0, reset: Date.now() };
  },
  readKillSwitch: async () => {
    calls.push('killswitch');
    return null;
  },
}));

const streamOptions = vi.hoisted(() => vi.fn());
vi.mock('ai', async () => ({
  ...(await vi.importActual<typeof import('ai')>('ai')),
  streamText: (options: unknown) => {
    streamOptions(options);
    return { toUIMessageStreamResponse: () => new Response('ok') };
  },
}));

vi.mock('@ai-sdk/google', () => ({
  createGoogleGenerativeAI: () => (modelId: string) => ({
    specificationVersion: 'v3',
    provider: 'mock',
    modelId,
    supportedUrls: {},
    doGenerate: async () => ({}),
  }),
}));

const searchFacts = vi.hoisted(() =>
  vi.fn(async (query: string) => ({ query, facts: [], filteredOut: [] })),
);
vi.mock('./rag-search', () => ({ searchFacts }));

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

import type { LanguageModelV3 } from './model-fallback';
import type { RagQueryResult } from './rag';
import { POST } from '../pages/api/chat';

// The per-IP limiter lives in the module, so each test gets its own address.
let ipCount = 0;
let clientAddress = '';

function post(
  body: string,
  headers: Record<string, string> = { 'content-type': 'application/json' },
) {
  const request = new Request('http://localhost/api/chat', {
    method: 'POST',
    headers,
    body,
  });
  return POST({ request, clientAddress } as never);
}

const validBody = JSON.stringify({
  messages: [{ role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
});

beforeEach(() => {
  calls.length = 0;
  rejecting.clear();
  searchFacts.mockClear();
  recordAgentRequest.mockClear();
  clientAddress = `203.0.113.${++ipCount}`;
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
    expect(calls).toEqual(['killswitch']);
    expect(recordAgentRequest).not.toHaveBeenCalled();
  });

  test('400s a body that fails the schema before spending any budget', async () => {
    const response = await post(JSON.stringify({}));
    expect(response.status).toBe(400);
    expect(calls).toEqual(['killswitch']);
    expect(recordAgentRequest).not.toHaveBeenCalled();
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
    expect(calls).toEqual(['killswitch']);
    expect(recordAgentRequest).not.toHaveBeenCalled();
  });

  test('an over-limit IP gets 429 without its body being read or Redis asked', async () => {
    for (let i = 0; i < 10; i++) await post('{not json');
    calls.length = 0;
    const request = new Request('http://localhost/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: validBody,
    });

    const response = await POST({ request, clientAddress } as never);

    expect(response.status).toBe(429);
    expect(response.headers.get('X-RateLimit-Limit')).toBe('10');
    expect(response.headers.get('Retry-After')).not.toBeNull();
    expect(await response.json()).toMatchObject({ reason: 'rate_limited' });
    expect(request.bodyUsed).toBe(false);
    expect(calls).toEqual(['killswitch']);
    expect(recordAgentRequest.mock.calls).toEqual([['rate_limited']]);
  });

  test('a valid request passes both phases and is recorded once', async () => {
    const response = await post(validBody);
    expect(response.status).toBe(200);
    expect(calls).toEqual([
      'killswitch',
      'ratelimit_chat_ip_daily',
      'ratelimit_chat_calls',
      'ratelimit_chat_calls_daily',
    ]);
    expect(recordAgentRequest.mock.calls).toEqual([[]]);
  });

  test('an admission rejection is recorded once, with its reason', async () => {
    rejecting.add('ratelimit_chat_calls');
    const response = await post(validBody);
    expect(response.status).toBe(503);
    expect(recordAgentRequest.mock.calls).toEqual([['busy']]);
  });

  test('records at most 30 rejections an hour', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
      rejecting.add('ratelimit_chat_ip_daily');
      for (let i = 0; i < 35; i++) await post(validBody);
      expect(recordAgentRequest).toHaveBeenCalledTimes(30);
      expect(recordAgentRequest).toHaveBeenLastCalledWith('rate_limited');

      vi.setSystemTime(new Date('2030-01-01T01:00:00Z'));
      await post(validBody);
      expect(recordAgentRequest).toHaveBeenCalledTimes(31);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('POST /api/chat tool loop', () => {
  interface StreamOptions {
    model: LanguageModelV3;
    stopWhen: (state: { steps: unknown[] }) => boolean;
    prepareStep: (state: { stepNumber: number }) => unknown;
    tools: {
      query_jared_memory: {
        execute: (input: { query: string }) => Promise<RagQueryResult>;
      };
    };
  }

  async function start(): Promise<StreamOptions> {
    await post(validBody);
    calls.length = 0;
    return streamOptions.mock.lastCall![0] as StreamOptions;
  }

  test('charges both call limits for every model call after the first', async () => {
    const { model } = await start();

    await model.doGenerate({ prompt: [] });
    expect(calls).toEqual([]);

    await model.doGenerate({ prompt: [] });
    await model.doGenerate({ prompt: [] });
    const charge = ['ratelimit_chat_calls', 'ratelimit_chat_calls_daily'];
    expect(calls).toEqual([...charge, ...charge]);
  });

  test('stops after 3 steps and forces text on the last one', async () => {
    const { stopWhen, prepareStep } = await start();

    expect(stopWhen({ steps: [{}, {}] })).toBe(false);
    expect(stopWhen({ steps: [{}, {}, {}] })).toBe(true);
    expect(prepareStep({ stepNumber: 0 })).toBeUndefined();
    expect(prepareStep({ stepNumber: 1 })).toBeUndefined();
    expect(prepareStep({ stepNumber: 2 })).toEqual({ toolChoice: 'none' });
  });

  test('searches memory at most twice per request', async () => {
    const { execute } = (await start()).tools.query_jared_memory;

    await execute({ query: 'one' });
    await execute({ query: 'two' });
    const third = await execute({ query: 'three' });

    expect(searchFacts).toHaveBeenCalledTimes(2);
    expect(third).toMatchObject({ query: 'three', facts: [] });
    expect(third.note).toMatch(/limit reached/);
  });
});
