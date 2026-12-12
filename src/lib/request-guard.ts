// Shared request checks for the API routes: exact MIME match, cross-site rejection,
// rate-limit identity, and a body reader that stops at the byte cap.

const SITE_ORIGINS: readonly string[] = [
  'https://sheohn.dev',
  'https://www.sheohn.dev',
];
const DEV_ORIGIN_PATTERN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export function isSiteOrigin(origin: string, isDev: boolean): boolean {
  return (
    SITE_ORIGINS.includes(origin) || (isDev && DEV_ORIGIN_PATTERN.test(origin))
  );
}

// Compares the MIME essence only: `text/plain; x=application/json` must not pass,
// since a text/plain request skips the CORS preflight.
export function hasMimeType(
  contentType: string | null,
  allowed: readonly string[],
): boolean {
  const essence = (contentType ?? '').split(';')[0]?.trim().toLowerCase();
  return essence !== undefined && allowed.includes(essence);
}

// Browser-only endpoints: refuse anything a browser marks as cross-site. Non-browser
// clients send neither header and pass; the rate limits cover them. The deployment's own
// origin always counts, so preview URLs work.
export function isCrossSiteRequest(
  headers: { origin: string | null; secFetchSite: string | null },
  requestUrl: string,
  isDev: boolean,
): boolean {
  if (headers.secFetchSite === 'cross-site') return true;
  if (headers.origin === null) return false;
  return (
    headers.origin !== new URL(requestUrl).origin &&
    !isSiteOrigin(headers.origin, isDev)
  );
}

function expandIpv6(ip: string): string[] | null {
  const [head = '', tail, extra] = ip.split('::');
  if (extra !== undefined) return null;
  const headGroups = head ? head.split(':') : [];
  const tailGroups = tail ? tail.split(':') : [];
  const missing = 8 - headGroups.length - tailGroups.length;
  if (tail === undefined ? missing !== 0 : missing < 1) return null;
  const groups = [
    ...headGroups,
    ...Array<string>(tail === undefined ? 0 : missing).fill('0'),
    ...tailGroups,
  ];
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return null;
  return groups.map((g) => g.toLowerCase().padStart(4, '0'));
}

// One IPv6 host usually owns a whole /64, so keying on the full address lets it rotate
// past every per-IP limit.
export function rateLimitIdentity(ip: string): string {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mapped?.[1]) return mapped[1];
  if (!ip.includes(':')) return ip;
  const groups = expandIpv6(ip.split('%')[0] ?? ip);
  return groups ? `${groups.slice(0, 4).join(':')}::/64` : ip;
}

// Reads at most maxBytes; null when the body is larger, even without a content-length.
export async function readBodyCapped(
  request: Request,
  maxBytes: number,
): Promise<string | null> {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}
