import type { APIRoute } from 'astro';
import { z } from 'zod';
import { getCollection } from 'astro:content';
import { createRateLimiter, safeLimit } from '../../lib/ratelimit';
import { isDeclaredBodyTooLarge } from '../../lib/body-limit';
import {
  hasMimeType,
  isCrossSiteRequest,
  rateLimitIdentity,
  readBodyCapped,
} from '../../lib/request-guard';
import { isVitalValueInRange } from '../../lib/rum-metrics';
import {
  buildKnownRoutes,
  isKnownRoute,
  normalizeRoute,
} from '../../lib/rum-routes';
import {
  recordPageview,
  recordVital,
  utcDateString,
} from '../../lib/rum-redis';

export const prerender = false;

const MAX_BODY_BYTES = 2_000;

// Anonymous by construction: the schema has no ip/userAgent/cookie field.
const VitalsSchema = z.object({
  route: z.string().min(1).max(200),
  metric: z.enum(['lcp', 'cls', 'inp', 'pageview']),
  value: z.number().nonnegative().optional(),
});

// Global cap bounds total write volume; the per-IP cap stops one client using all of it.
// The IP is only a limiter key and is never stored.
const ratelimit = createRateLimiter(
  'ratelimit_vitals_daily',
  1000,
  '1 d',
  'fixed',
);
const ipRatelimit = createRateLimiter(
  'ratelimit_vitals_ip_daily',
  200,
  '1 d',
  'fixed',
);

export const POST: APIRoute = async ({ request, clientAddress }) => {
  if (!hasMimeType(request.headers.get('content-type'), ['application/json'])) {
    return new Response('Unsupported Media Type', { status: 415 });
  }

  if (
    isCrossSiteRequest(
      {
        origin: request.headers.get('origin'),
        secFetchSite: request.headers.get('sec-fetch-site'),
      },
      request.url,
      import.meta.env.DEV,
    )
  ) {
    return new Response('Forbidden', { status: 403 });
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
  const ipLimitResult = await safeLimit(ipRatelimit, `ratelimit_vitals_${ip}`);
  if (ipLimitResult && !ipLimitResult.success) {
    return new Response('Too Many Requests', { status: 429 });
  }

  const limitResult = await safeLimit(ratelimit, 'global');
  if (limitResult && !limitResult.success) {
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

  const parsed = VitalsSchema.safeParse(payload);
  if (!parsed.success) {
    return new Response('Bad Request', { status: 400 });
  }

  const { route: rawRoute, metric, value } = parsed.data;
  if (metric !== 'pageview' && value === undefined) {
    return new Response('Bad Request', { status: 400 });
  }

  // Out-of-range samples are dropped silently; sendBeacon ignores the response.
  if (metric !== 'pageview' && !isVitalValueInRange(metric, value as number)) {
    return new Response(null, { status: 204 });
  }

  // Route allowlist before any Redis write; arbitrary routes would mint unbounded keys.
  let knownRoutes: string[];
  try {
    const projects = await getCollection('projects');
    knownRoutes = buildKnownRoutes(projects.map((p) => ({ id: p.id })));
  } catch (err) {
    console.error('[vitals] failed to resolve known routes:', err);
    return new Response('Bad Request', { status: 400 });
  }

  const route = normalizeRoute(rawRoute);
  if (!isKnownRoute(route, knownRoutes)) {
    return new Response('Unknown route', { status: 400 });
  }

  const date = utcDateString();

  try {
    if (metric === 'pageview') {
      await recordPageview({ route, date });
    } else {
      await recordVital({ route, metric, value: value as number, date });
    }
  } catch (err) {
    // sendBeacon ignores the response; log and return 204 so the browser doesn't retry.
    console.error('[vitals] record failed:', err);
  }

  return new Response(null, { status: 204 });
};
