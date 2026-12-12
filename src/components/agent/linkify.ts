// Splits streamed text into link/text segments so Svelte auto-escapes each piece.
// Only http/https/mailto hrefs are allowed, so injected javascript: links never render.
export type Segment =
  | { kind: 'text'; value: string }
  | { kind: 'link'; label: string; href: string };

function safeHref(url: string): string | null {
  try {
    const u = new URL(url, 'https://sheohn.dev');
    if (
      u.protocol === 'http:' ||
      u.protocol === 'https:' ||
      u.protocol === 'mailto:'
    ) {
      return u.href;
    }
  } catch {
    /* malformed URL — fall through */
  }
  return null;
}

const TRAILING_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?', "'", '"']);

export function linkify(text: string): Segment[] {
  const segments: Segment[] = [];
  const re = /\[([^\]]+)\]\(([^)\s]+)\)|((?:https?:\/\/)[^\s<>()]+)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last)
      segments.push({ kind: 'text', value: text.slice(last, m.index) });
    if (m[1] !== undefined) {
      const label = m[1];
      const href = safeHref(m[2] ?? '');
      segments.push(
        href ? { kind: 'link', label, href } : { kind: 'text', value: m[0] },
      );
    } else {
      const raw = m[3] ?? '';
      // Strip trailing punctuation so "see https://x.com." links without the period.
      // A backward scan, not a regex: /[.,;:!?'"]+$/ backtracks quadratically.
      let end = raw.length;
      while (end > 0 && TRAILING_PUNCTUATION.has(raw[end - 1] ?? '')) end--;
      const trailing = raw.slice(end);
      const label = raw.slice(0, end);
      const href = safeHref(label);
      if (href) {
        segments.push({ kind: 'link', label, href });
        if (trailing) segments.push({ kind: 'text', value: trailing });
      } else {
        segments.push({ kind: 'text', value: m[0] });
      }
    }
    last = re.lastIndex;
  }
  if (last < text.length)
    segments.push({ kind: 'text', value: text.slice(last) });
  return segments;
}
