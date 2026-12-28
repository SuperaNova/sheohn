// Pure admission logic for /api/chat; Redis and limiter I/O is injected so it stays testable.

// Model calls, not requests: one chat can make several. Kept under Gemini's free-tier
// 15 RPM / 500 RPD per model, leaving headroom for scheduled evals.
export const CHAT_GLOBAL_PER_MINUTE = 12;
export const CHAT_DAILY_BUDGET = 400;
// One IP must not be able to drain the shared daily budget.
export const CHAT_IP_DAILY_BUDGET = 40;
// Held in memory per instance; the daily cap above is the cross-instance bound.
export const CHAT_IP_PER_MINUTE = 10;

const CHAT_REJECTION_REASONS = [
  'rate_limited',
  'quota',
  'busy',
  'offline',
] as const;

export type ChatRejectionReason = (typeof CHAT_REJECTION_REASONS)[number];

export interface LimitOutcome {
  success: boolean;
  limit: number;
  remaining: number;
  reset: number;
}

export type ChatAdmission =
  | { admit: true }
  | {
      admit: false;
      reason: ChatRejectionReason;
      status: 429 | 503;
      retryAfterSeconds?: number;
      ipLimit?: LimitOutcome;
    };

// Any value except unset, empty, "0" or "false" turns the switch on.
export function isKillSwitchOn(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false;
  const normalized = String(value).trim().toLowerCase();
  return normalized !== '' && normalized !== '0' && normalized !== 'false';
}

export function secondsUntil(resetMs: number, nowMs: number): number {
  return Math.max(1, Math.ceil((resetMs - nowMs) / 1000));
}

// Local dev, evals and the red team hit `astro dev` on loopback against the production Redis,
// so loopback skips the per-IP daily cap; Vercel never reports loopback for a real visitor.
export function isLoopbackAddress(ip: string): boolean {
  return /^(::ffff:)?127(\.\d{1,3}){3}$/i.test(ip) || ip === '::1';
}

// Both phases run their guards in order and stop at the first rejection, so a rejected
// request never spends a later guard's budget. A null result means the check failed open.

/** Cheap guards that run before the request body is read. */
export async function decideChatEntry(checks: {
  readKillSwitch: () => Promise<unknown>;
  limitIp: () => Promise<LimitOutcome | null>;
  now?: () => number;
}): Promise<ChatAdmission> {
  const nowMs = (checks.now ?? Date.now)();

  if (isKillSwitchOn(await checks.readKillSwitch())) {
    return { admit: false, reason: 'offline', status: 503 };
  }

  const ipLimit = await checks.limitIp();
  if (ipLimit && !ipLimit.success) {
    return {
      admit: false,
      reason: 'rate_limited',
      status: 429,
      retryAfterSeconds: secondsUntil(ipLimit.reset, nowMs),
      ipLimit,
    };
  }

  return { admit: true };
}

/** Guards that spend Redis budgets, so they only run for a well-formed body. */
export async function decideChatAdmission(checks: {
  limitIpDaily: () => Promise<LimitOutcome | null>;
  limitGlobal: () => Promise<LimitOutcome | null>;
  limitDaily: () => Promise<LimitOutcome | null>;
  now?: () => number;
}): Promise<ChatAdmission> {
  const nowMs = (checks.now ?? Date.now)();

  const ipDailyLimit = await checks.limitIpDaily();
  if (ipDailyLimit && !ipDailyLimit.success) {
    return {
      admit: false,
      reason: 'quota',
      status: 429,
      retryAfterSeconds: secondsUntil(ipDailyLimit.reset, nowMs),
      ipLimit: ipDailyLimit,
    };
  }

  const globalLimit = await checks.limitGlobal();
  if (globalLimit && !globalLimit.success) {
    return {
      admit: false,
      reason: 'busy',
      status: 503,
      retryAfterSeconds: secondsUntil(globalLimit.reset, nowMs),
    };
  }

  const dailyLimit = await checks.limitDaily();
  if (dailyLimit && !dailyLimit.success) {
    return {
      admit: false,
      reason: 'busy',
      status: 503,
      retryAfterSeconds: secondsUntil(dailyLimit.reset, nowMs),
    };
  }

  return { admit: true };
}

function isRejectionReason(value: unknown): value is ChatRejectionReason {
  return (CHAT_REJECTION_REASONS as readonly unknown[]).includes(value);
}

// The chat client throws Error(responseText) on a non-OK response, so the JSON
// rejection body arrives as the error message.
export function rejectionReasonFromError(
  error: unknown,
): ChatRejectionReason | null {
  if (!(error instanceof Error)) return null;
  try {
    const body: unknown = JSON.parse(error.message);
    if (typeof body !== 'object' || body === null) return null;
    const { reason } = body as { reason?: unknown };
    return isRejectionReason(reason) ? reason : null;
  } catch {
    return null;
  }
}

const REJECTION_NOTICES: Record<ChatRejectionReason, string> = {
  rate_limited: 'Easy — too many messages too fast. Try again in a moment.',
  quota:
    "That's today's limit for this connection. Resets at midnight UTC — type help to use the shell meanwhile.",
  busy: "The agent's swamped right now. Try again in a minute — or type help to use the shell meanwhile.",
  offline:
    'The agent is offline for maintenance. The shell still works — type help.',
};

const GENERIC_NOTICE = "Couldn't reach the agent. Try again.";

/** Error message for a reply that stopped before its `finish` chunk. */
export const REPLY_CUT_OFF = 'reply-cut-off';

export function chatErrorNotice(error: unknown): string {
  if (error instanceof Error && error.message === REPLY_CUT_OFF) {
    return 'The reply got cut off. Try again.';
  }
  const reason = rejectionReasonFromError(error);
  return reason ? REJECTION_NOTICES[reason] : GENERIC_NOTICE;
}
