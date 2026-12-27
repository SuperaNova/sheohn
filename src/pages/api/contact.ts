import type { APIRoute } from 'astro';
import { z } from 'zod';
import { Resend } from 'resend';
import { isDeclaredBodyTooLarge } from '../../lib/body-limit';
import { createRateLimiter, safeLimit } from '../../lib/ratelimit';
import { createMemoryLimiter } from '../../lib/memory-limit';
import {
  hasMimeType,
  isCrossSiteRequest,
  rateLimitIdentity,
  readBodyCapped,
} from '../../lib/request-guard';

export const prerender = false;

const resend = new Resend(
  import.meta.env.RESEND_API_KEY || process.env.RESEND_API_KEY,
);

const HOUR_MS = 60 * 60_000;
const IP_PER_HOUR = 3;
const SENDS_PER_DAY = 30;

const ratelimit = createRateLimiter('ratelimit_contact', IP_PER_HOUR, '1 h');
// Resend's free tier sends 100 emails a day; IP rotation must not be able to use them all.
const dailyRatelimit = createRateLimiter(
  'ratelimit_contact_daily',
  SENDS_PER_DAY,
  '1 d',
  'fixed',
);
// Used only while Redis is erroring.
const ipBackup = createMemoryLimiter(IP_PER_HOUR, HOUR_MS);
const dailyBackup = createMemoryLimiter(SENDS_PER_DAY, 24 * HOUR_MS);

const ContactSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
  email: z.email('Invalid email address').max(254),
  message: z
    .string()
    .trim()
    .min(10, 'Message must be at least 10 characters')
    .max(5000),
});

const MAX_BODY_BYTES = 16_000;

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch] || ch);
}

function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
  });
}

export const POST: APIRoute = async ({ request, clientAddress }) => {
  if (!hasMimeType(request.headers.get('content-type'), ['application/json'])) {
    return jsonResponse({ error: 'Unsupported Media Type' }, 415);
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
    return jsonResponse({ error: 'Forbidden' }, 403);
  }

  if (
    isDeclaredBodyTooLarge(
      request.headers.get('content-length'),
      MAX_BODY_BYTES,
    )
  ) {
    return jsonResponse({ error: 'Payload too large' }, 413);
  }

  // Trust only the platform-derived client address; x-forwarded-for is
  // client-spoofable and would let a caller bypass the rate limiter.
  const ip = rateLimitIdentity(
    clientAddress || (import.meta.env.DEV ? '127.0.0.1' : 'unknown'),
  );
  const limitResult = await safeLimit(ratelimit, ip, ipBackup);

  if (limitResult && !limitResult.success) {
    const { limit, reset, remaining } = limitResult;
    return jsonResponse({ error: 'Too many requests' }, 429, {
      'X-RateLimit-Limit': limit.toString(),
      'X-RateLimit-Remaining': remaining.toString(),
      'X-RateLimit-Reset': reset.toString(),
    });
  }

  const raw = await readBodyCapped(request, MAX_BODY_BYTES);
  if (raw === null) {
    return jsonResponse({ error: 'Payload too large' }, 413);
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400);
  }
  const result = ContactSchema.safeParse(body);
  if (!result.success) {
    return jsonResponse({ error: result.error.issues }, 400);
  }

  // Counted only for valid submissions, so junk requests can't use up the day's sends.
  const dailyResult = await safeLimit(dailyRatelimit, 'global', dailyBackup);
  if (dailyResult && !dailyResult.success) {
    return jsonResponse({ error: 'Too many requests' }, 429);
  }

  try {
    const { name, email, message } = result.data;
    const safeName = escapeHtml(name);
    const safeEmail = escapeHtml(email);
    const safeMessage = escapeHtml(message).replace(/\n/g, '<br/>');

    const { error } = await resend.emails.send({
      from: 'Portfolio Contact <hello@contact.sheohn.dev>',
      to: 'jared.acebes@gmail.com',
      subject: `New Portfolio Message from ${name.replace(/[\r\n]+/g, ' ').slice(0, 60)}`,
      replyTo: email,
      html: `
        <h2>New Contact Form Submission</h2>
        <p><strong>Name:</strong> ${safeName}</p>
        <p><strong>Email:</strong> ${safeEmail}</p>
        <br/>
        <p><strong>Message:</strong></p>
        <p>${safeMessage}</p>
      `,
    });

    if (error) {
      console.error('Resend send error:', error);
      return jsonResponse({ error: 'Failed to send message' }, 500);
    }

    return jsonResponse({ success: true }, 200);
  } catch (error) {
    console.error('Contact API Error:', error);
    return jsonResponse({ error: 'Internal Server Error' }, 500);
  }
};
