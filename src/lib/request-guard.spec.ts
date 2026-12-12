import { describe, expect, test } from 'vitest';
import {
  hasMimeType,
  isCrossSiteRequest,
  isSiteOrigin,
  rateLimitIdentity,
  readBodyCapped,
} from './request-guard';

describe('hasMimeType', () => {
  test('matches the essence, ignoring parameters and case', () => {
    expect(hasMimeType('application/json', ['application/json'])).toBe(true);
    expect(
      hasMimeType('Application/JSON; charset=utf-8', ['application/json']),
    ).toBe(true);
  });

  test('rejects a safelisted type that merely mentions json', () => {
    expect(
      hasMimeType('text/plain; x=application/json', ['application/json']),
    ).toBe(false);
  });

  test('rejects a missing header', () => {
    expect(hasMimeType(null, ['application/json'])).toBe(false);
  });
});

describe('isSiteOrigin', () => {
  test('allows the production origins', () => {
    expect(isSiteOrigin('https://www.sheohn.dev', false)).toBe(true);
    expect(isSiteOrigin('https://sheohn.dev', false)).toBe(true);
  });

  test('allows localhost only in dev', () => {
    expect(isSiteOrigin('http://localhost:4321', true)).toBe(true);
    expect(isSiteOrigin('http://localhost:4321', false)).toBe(false);
  });

  test('rejects lookalike origins', () => {
    expect(isSiteOrigin('https://sheohn.dev.evil.example', false)).toBe(false);
  });
});

const SITE_URL = 'https://www.sheohn.dev/api/chat';

describe('isCrossSiteRequest', () => {
  test('passes requests with neither header', () => {
    expect(
      isCrossSiteRequest({ origin: null, secFetchSite: null }, SITE_URL, false),
    ).toBe(false);
  });

  test('passes a same-origin browser request', () => {
    expect(
      isCrossSiteRequest(
        { origin: 'https://www.sheohn.dev', secFetchSite: 'same-origin' },
        SITE_URL,
        false,
      ),
    ).toBe(false);
  });

  test('rejects a foreign origin', () => {
    expect(
      isCrossSiteRequest(
        { origin: 'https://evil.example', secFetchSite: null },
        SITE_URL,
        false,
      ),
    ).toBe(true);
  });

  test('passes a same-origin request on a preview deployment', () => {
    expect(
      isCrossSiteRequest(
        {
          origin: 'https://sheohn-abc123-team.vercel.app',
          secFetchSite: 'same-origin',
        },
        'https://sheohn-abc123-team.vercel.app/api/vitals',
        false,
      ),
    ).toBe(false);
  });

  test("rejects another preview's origin", () => {
    expect(
      isCrossSiteRequest(
        { origin: 'https://evil.vercel.app', secFetchSite: null },
        'https://sheohn-abc123-team.vercel.app/api/vitals',
        false,
      ),
    ).toBe(true);
  });

  test('rejects cross-site fetch metadata even without an origin', () => {
    expect(
      isCrossSiteRequest(
        { origin: null, secFetchSite: 'cross-site' },
        SITE_URL,
        false,
      ),
    ).toBe(true);
  });
});

describe('rateLimitIdentity', () => {
  test('keeps IPv4 addresses as-is', () => {
    expect(rateLimitIdentity('203.0.113.9')).toBe('203.0.113.9');
  });

  test('unwraps IPv4-mapped IPv6', () => {
    expect(rateLimitIdentity('::ffff:203.0.113.9')).toBe('203.0.113.9');
  });

  test('collapses an IPv6 address to its /64', () => {
    expect(rateLimitIdentity('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe(
      '2001:0db8:0001:0002::/64',
    );
  });

  test('gives every address in one /64 the same identity', () => {
    expect(rateLimitIdentity('2001:db8:1:2::1')).toBe(
      rateLimitIdentity('2001:db8:1:2:ffff::9'),
    );
  });

  test('expands compressed prefixes', () => {
    expect(rateLimitIdentity('2001:db8::1')).toBe('2001:0db8:0000:0000::/64');
    expect(rateLimitIdentity('::1')).toBe('0000:0000:0000:0000::/64');
  });

  test('falls back to the raw value for malformed input', () => {
    expect(rateLimitIdentity('not:an:ip::x::y')).toBe('not:an:ip::x::y');
  });
});

describe('readBodyCapped', () => {
  function chunkedRequest(chunks: string[]): Request {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });
    return new Request('http://localhost/x', {
      method: 'POST',
      body,
      duplex: 'half',
    } as RequestInit);
  }

  test('returns the body when it fits', async () => {
    expect(await readBodyCapped(chunkedRequest(['{"a":', '1}']), 100)).toBe(
      '{"a":1}',
    );
  });

  test('returns null once the cap is crossed, without a content-length', async () => {
    expect(await readBodyCapped(chunkedRequest(['12345', '67890']), 8)).toBe(
      null,
    );
  });

  test('counts bytes, not characters', async () => {
    expect(await readBodyCapped(chunkedRequest(['éé']), 3)).toBe(null);
  });

  test('returns an empty string for a bodiless request', async () => {
    expect(await readBodyCapped(new Request('http://localhost/x'), 10)).toBe(
      '',
    );
  });
});
