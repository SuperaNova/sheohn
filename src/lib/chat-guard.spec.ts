import { describe, expect, test, vi } from 'vitest';
import {
  chatErrorNotice,
  decideChatAdmission,
  decideChatEntry,
  isKillSwitchOn,
  isLoopbackAddress,
  rejectionReasonFromError,
  REPLY_CUT_OFF,
  type LimitOutcome,
} from './chat-guard';

const NOW = 1_000_000;

const pass: LimitOutcome = {
  success: true,
  limit: 10,
  remaining: 9,
  reset: NOW + 60_000,
};
const fail: LimitOutcome = {
  success: false,
  limit: 10,
  remaining: 0,
  reset: NOW + 30_500,
};

function entryChecks(
  overrides: Partial<Parameters<typeof decideChatEntry>[0]> = {},
) {
  return {
    readKillSwitch: vi.fn(async () => null as unknown),
    limitIp: vi.fn(async () => pass as LimitOutcome | null),
    now: () => NOW,
    ...overrides,
  };
}

function checks(
  overrides: Partial<Parameters<typeof decideChatAdmission>[0]> = {},
) {
  return {
    limitIpDaily: vi.fn(async () => pass as LimitOutcome | null),
    limitGlobal: vi.fn(async () => pass as LimitOutcome | null),
    limitDaily: vi.fn(async () => pass as LimitOutcome | null),
    now: () => NOW,
    ...overrides,
  };
}

describe('decideChatEntry', () => {
  test('admits when both guards pass', async () => {
    expect(await decideChatEntry(entryChecks())).toEqual({ admit: true });
  });

  test('kill switch wins and skips the limiter', async () => {
    const c = entryChecks({ readKillSwitch: vi.fn(async () => '1') });
    expect(await decideChatEntry(c)).toEqual({
      admit: false,
      reason: 'offline',
      status: 503,
    });
    expect(c.limitIp).not.toHaveBeenCalled();
  });

  test('per-IP rejection is a 429 with the limit outcome', async () => {
    const c = entryChecks({ limitIp: vi.fn(async () => fail) });
    expect(await decideChatEntry(c)).toEqual({
      admit: false,
      reason: 'rate_limited',
      status: 429,
      retryAfterSeconds: 31,
      ipLimit: fail,
    });
  });

  test('a limiter failing open admits the request', async () => {
    const c = entryChecks({ limitIp: vi.fn(async () => null) });
    expect(await decideChatEntry(c)).toEqual({ admit: true });
  });

  test('retry-after never drops below one second', async () => {
    const c = entryChecks({
      limitIp: vi.fn(async () => ({ ...fail, reset: NOW - 5 })),
    });
    expect(await decideChatEntry(c)).toMatchObject({ retryAfterSeconds: 1 });
  });
});

describe('decideChatAdmission', () => {
  test('admits when every guard passes', async () => {
    expect(await decideChatAdmission(checks())).toEqual({ admit: true });
  });

  test('runs the daily cap, then the global and daily call limits', async () => {
    const order: string[] = [];
    const record = (name: string) =>
      vi.fn(async () => {
        order.push(name);
        return pass as LimitOutcome | null;
      });
    await decideChatAdmission(
      checks({
        limitIpDaily: record('ipDaily'),
        limitGlobal: record('global'),
        limitDaily: record('daily'),
      }),
    );
    expect(order).toEqual(['ipDaily', 'global', 'daily']);
  });

  test('per-IP daily cap is a 429 quota with the limit outcome and skips global guards', async () => {
    const c = checks({ limitIpDaily: vi.fn(async () => fail) });
    expect(await decideChatAdmission(c)).toEqual({
      admit: false,
      reason: 'quota',
      status: 429,
      retryAfterSeconds: 31,
      ipLimit: fail,
    });
    expect(c.limitGlobal).not.toHaveBeenCalled();
    expect(c.limitDaily).not.toHaveBeenCalled();
  });

  test('per-IP daily cap failing open admits the request', async () => {
    const c = checks({ limitIpDaily: vi.fn(async () => null) });
    expect(await decideChatAdmission(c)).toEqual({ admit: true });
  });

  test('global limit rejects as busy before the daily budget is spent', async () => {
    const c = checks({ limitGlobal: vi.fn(async () => fail) });
    expect(await decideChatAdmission(c)).toMatchObject({
      admit: false,
      reason: 'busy',
      status: 503,
      retryAfterSeconds: 31,
    });
    expect(c.limitDaily).not.toHaveBeenCalled();
  });

  test('daily budget rejects as busy', async () => {
    const c = checks({ limitDaily: vi.fn(async () => fail) });
    expect(await decideChatAdmission(c)).toMatchObject({
      admit: false,
      reason: 'busy',
      status: 503,
    });
  });

  test('every guard failing open admits the request', async () => {
    const c = checks({
      limitIpDaily: vi.fn(async () => null),
      limitGlobal: vi.fn(async () => null),
      limitDaily: vi.fn(async () => null),
    });
    expect(await decideChatAdmission(c)).toEqual({ admit: true });
  });
});

describe('isKillSwitchOn', () => {
  test.each(['1', 1, 'true', 'on', 'maintenance'])('%s is on', (value) => {
    expect(isKillSwitchOn(value)).toBe(true);
  });

  test.each([null, undefined, '', '0', 0, 'false', false, ' FALSE '])(
    '%s is off',
    (value) => {
      expect(isKillSwitchOn(value)).toBe(false);
    },
  );
});

describe('isLoopbackAddress', () => {
  test.each([
    ['127.0.0.1', true],
    ['127.8.9.10', true],
    ['::1', true],
    ['::ffff:127.0.0.1', true],
    ['::FFFF:127.0.0.1', true],
    ['10.0.0.1', false],
    ['::ffff:10.0.0.1', false],
    ['', false],
  ])('%s -> %s', (ip, expected) => {
    expect(isLoopbackAddress(ip)).toBe(expected);
  });
});

describe('rejection errors', () => {
  const rejection = (reason: string) =>
    new Error(JSON.stringify({ reason, retryAfterSeconds: 5 }));

  test('reads the reason out of the transport error message', () => {
    expect(rejectionReasonFromError(rejection('busy'))).toBe('busy');
    expect(rejectionReasonFromError(rejection('quota'))).toBe('quota');
  });

  test('returns null for unknown reasons, plain text and non-errors', () => {
    expect(rejectionReasonFromError(rejection('weird'))).toBeNull();
    expect(rejectionReasonFromError(new Error('Bad Request'))).toBeNull();
    expect(rejectionReasonFromError(new Error('null'))).toBeNull();
    expect(rejectionReasonFromError('busy')).toBeNull();
  });

  test('maps each reason to its in-persona line', () => {
    expect(chatErrorNotice(rejection('rate_limited'))).toMatch(/too many/);
    expect(chatErrorNotice(rejection('quota'))).toMatch(/today's limit/);
    expect(chatErrorNotice(rejection('busy'))).toMatch(/swamped/);
    expect(chatErrorNotice(rejection('offline'))).toMatch(/maintenance/);
  });

  test('says a cut-off reply was cut off', () => {
    expect(chatErrorNotice(new Error(REPLY_CUT_OFF))).toBe(
      'The reply got cut off. Try again.',
    );
  });

  test('falls back to the generic line', () => {
    expect(chatErrorNotice(new Error('Payload Too Large'))).toBe(
      "Couldn't reach the agent. Try again.",
    );
  });
});
