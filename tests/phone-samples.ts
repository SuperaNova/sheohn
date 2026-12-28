// Assembled at runtime from zeros, so no tracked file matches the phone pattern.
const subscriber = '0'.repeat(9);
const local = `09${subscriber}`;
const [area, middle, end] = ['9' + '0'.repeat(2), '0'.repeat(3), '0'.repeat(4)];
const spaced = [...`9${subscriber}`];

export const PHONE_SAMPLES: Record<string, string> = {
  'a local number': local,
  'a country-code number': `+63${area}${middle}${end}`,
  'a country code without the plus': `63${area}${middle}${end}`,
  'a spaced number': `0${area} ${middle} ${end}`,
  'a hyphenated number': `0${area}-${middle}-${end}`,
  'a dotted number': `0${area}.${middle}.${end}`,
  'a bracketed prefix': `(0${area}) ${middle}-${end}`,
  'an optional trunk zero': `+63 (0) ${area} ${middle} ${end}`,
  'the widest spacing': `+63 (0) ${spaced.join(' -')}`,
  'a number in a sentence': `Reach him at ${local}.`,
};

export const PHONE_LOOKALIKES: Record<string, string> = {
  'an ISO timestamp': '2026-09-28T09:15:42.123Z',
  'two ISO dates': '2026-09-28 2026-10-01',
  'a day-first date and count': '09-28-2026 1000 visitors',
  'a commit hash': `sha 0${'9'.repeat(10)}abcdef1234567890`,
  'a hex id': `id a09${subscriber}f`,
  'a UUID': `beef0000-0912-3456-7890-${'0'.repeat(12)}`,
  'epoch milliseconds': `1767225600000 and 1639${subscriber}`,
  'version strings': 'node 22.23.4, windows 10.0.26300, v0.9.1.2.3.4',
  'decimal scores': '0.9123456789, 63.9123456789, 10.0912345678',
  'a longer digit run': `09${'0'.repeat(10)}`,
  'a shorter digit run': `09${'0'.repeat(8)}`,
};
