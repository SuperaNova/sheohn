import { beforeEach, describe, expect, test, vi } from 'vitest';

const calls: string[] = [];
let limitResults: Record<string, { success: boolean }> = {};
const send = vi.hoisted(() =>
  vi.fn<(args: unknown) => Promise<{ error: null }>>(async () => ({
    error: null,
  })),
);

vi.mock('./ratelimit', () => ({
  createRateLimiter: (prefix: string) => ({ prefix }),
  safeLimit: async (limiter: { prefix: string }) => {
    calls.push(limiter.prefix);
    return {
      limit: 1,
      remaining: 0,
      reset: 0,
      ...(limitResults[limiter.prefix] ?? { success: true }),
    };
  },
}));

vi.mock('resend', () => ({
  Resend: class {
    emails = { send };
  },
}));

import { POST } from '../pages/api/contact';

function post(
  body: string,
  headers: Record<string, string> = { 'content-type': 'application/json' },
) {
  const request = new Request('http://localhost/api/contact', {
    method: 'POST',
    headers,
    body,
  });
  return POST({ request, clientAddress: '203.0.113.9' } as never);
}

const validBody = JSON.stringify({
  name: 'Ada',
  email: 'ada@example.com',
  message: 'Hello there, nice site.',
});

beforeEach(() => {
  calls.length = 0;
  limitResults = {};
  send.mockClear();
});

describe('POST /api/contact', () => {
  test('sends a valid message after both limiters pass', async () => {
    const response = await post(validBody);
    expect(response.status).toBe(200);
    expect(calls).toEqual(['ratelimit_contact', 'ratelimit_contact_daily']);
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('400s invalid JSON instead of 500', async () => {
    const response = await post('{not json');
    expect(response.status).toBe(400);
  });

  test('does not spend the daily budget on an invalid submission', async () => {
    const response = await post(JSON.stringify({ name: 'A' }));
    expect(response.status).toBe(400);
    expect(calls).toEqual(['ratelimit_contact']);
  });

  test('rejects a whitespace-only message', async () => {
    const response = await post(
      JSON.stringify({
        name: 'Ada',
        email: 'ada@example.com',
        message: '            ',
      }),
    );
    expect(response.status).toBe(400);
  });

  test('429s once the daily budget is spent, without sending', async () => {
    limitResults['ratelimit_contact_daily'] = { success: false };
    const response = await post(validBody);
    expect(response.status).toBe(429);
    expect(send).not.toHaveBeenCalled();
  });

  test('403s a cross-site browser request', async () => {
    const response = await post(validBody, {
      'content-type': 'application/json',
      'sec-fetch-site': 'cross-site',
    });
    expect(response.status).toBe(403);
    expect(calls).toEqual([]);
  });

  test('keeps line breaks out of the email subject', async () => {
    await post(
      JSON.stringify({
        name: 'Ada\r\nBcc: x@example.com',
        email: 'ada@example.com',
        message: 'Hello there, nice site.',
      }),
    );
    const args = send.mock.calls[0]?.[0] as { subject: string };
    expect(args.subject).not.toMatch(/[\r\n]/);
  });
});
