// Pure admission logic for /mcp; request metadata and limiter I/O are injected so it stays testable.
import { isDeclaredBodyTooLarge } from './body-limit';
import { isKillSwitchOn, secondsUntil, type LimitOutcome } from './chat-guard';
import { hasMimeType, isSiteOrigin } from './request-guard';

export const MCP_MAX_BODY_BYTES = 16_384;

type McpRejectionReason =
  | 'forbidden_origin'
  | 'unsupported_media_type'
  | 'payload_too_large'
  | 'rate_limited'
  | 'offline';

export type McpAdmission =
  | { admit: true; body: string }
  | {
      admit: false;
      reason: McpRejectionReason;
      status: 403 | 413 | 415 | 429 | 503;
      retryAfterSeconds?: number;
    };

/**
 * Runs the guards in order and stops at the first rejection, so a rejected request never
 * spends a later guard's budget. A null limiter result means the check failed open.
 */
export async function decideMcpAdmission(
  request: {
    origin: string | null;
    contentType: string | null;
    contentLength?: string | null;
  },
  checks: {
    isDev: boolean;
    readKillSwitch: () => Promise<unknown>;
    limitIp: () => Promise<LimitOutcome | null>;
    /** Resolves null when the body is over MCP_MAX_BODY_BYTES. */
    readBody: () => Promise<string | null>;
    now?: () => number;
  },
): Promise<McpAdmission> {
  const nowMs = (checks.now ?? Date.now)();

  if (request.origin !== null && !isSiteOrigin(request.origin, checks.isDev)) {
    return { admit: false, reason: 'forbidden_origin', status: 403 };
  }

  if (!hasMimeType(request.contentType, ['application/json'])) {
    return { admit: false, reason: 'unsupported_media_type', status: 415 };
  }

  if (
    isDeclaredBodyTooLarge(request.contentLength ?? null, MCP_MAX_BODY_BYTES)
  ) {
    return { admit: false, reason: 'payload_too_large', status: 413 };
  }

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
    };
  }

  const body = await checks.readBody();
  if (body === null) {
    return { admit: false, reason: 'payload_too_large', status: 413 };
  }

  return { admit: true, body };
}
