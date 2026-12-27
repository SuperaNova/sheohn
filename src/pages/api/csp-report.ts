import type { APIRoute } from 'astro';
import { createRateLimiter, safeLimit } from '../../lib/ratelimit';
import { isDeclaredBodyTooLarge } from '../../lib/body-limit';
import {
  hasMimeType,
  rateLimitIdentity,
  readBodyCapped,
} from '../../lib/request-guard';
import { normalizeCspReportBody } from '../../lib/csp-report-shape';
import { recordViolation } from '../../lib/csp-redis';

export const prerender = false;

const MAX_BODY_BYTES = 16_000;

// `report-uri` sends application/csp-report; `report-to` sends application/reports+json; vercel.json sets both.
const ALLOWED_CONTENT_TYPES = [
  'application/csp-report',
  'application/reports+json',
];

// Long fixed windows: once blocked, Upstash's in-process cache answers without Redis until reset.
const ratelimit = createRateLimiter(
  'ratelimit_csp_report_daily',
  20,
  '1 d',
  'fixed',
);
const globalRatelimit = createRateLimiter(
  'ratelimit_csp_report_global_daily',
  100,
  '1 d',
  'fixed',
);

export const POST: APIRoute = async ({ request, clientAddress }) => {
  if (
    !hasMimeType(request.headers.get('content-type'), ALLOWED_CONTENT_TYPES)
  ) {
    return new Response('Unsupported Media Type', { status: 415 });
  }

  if (
    isDeclaredBodyTooLarge(
      request.headers.get('content-length'),
      MAX_BODY_BYTES,
    )
  ) {
    return new Response('Payload Too Large', { status: 413 });
  }

  const ip = rateLimitIdentity(
    clientAddress || (import.meta.env.DEV ? '127.0.0.1' : 'unknown'),
  );
  const limitResult = await safeLimit(ratelimit, `ratelimit_csp_report_${ip}`);
  if (limitResult && !limitResult.success) {
    return new Response('Too Many Requests', { status: 429 });
  }

  const globalResult = await safeLimit(globalRatelimit, 'global');
  if (globalResult && !globalResult.success) {
    return new Response('Too Many Requests', { status: 429 });
  }

  const raw = await readBodyCapped(request, MAX_BODY_BYTES);
  if (raw === null) {
    return new Response('Payload Too Large', { status: 413 });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return new Response('Bad Request', { status: 400 });
  }

  const violations = normalizeCspReportBody(payload);

  // Sequential: recordViolation reads-then-writes the entry cap, so concurrent calls could race.
  for (const violation of violations) {
    try {
      await recordViolation(violation);
    } catch (err) {
      // Browsers ignore the report response; log and keep 204ing.
      console.error('[csp-report] recordViolation failed:', err);
    }
  }

  return new Response(null, { status: 204 });
};
