import { afterEach, describe, expect, test, vi } from 'vitest';
import { fade, fly, scale, slide } from './reduced-motion';

function mockReducedMotion(reduce: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: reduce && query.includes('reduce'),
      media: query,
    })),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('motion-safe transitions', () => {
  const node = document.createElement('div');

  test.each([
    ['fade', fade],
    ['fly', fly],
    ['scale', scale],
    ['slide', slide],
  ] as const)('%s has no duration under reduced motion', (_, transition) => {
    mockReducedMotion(true);
    expect(transition(node, { duration: 300 }).duration).toBe(0);
  });

  test.each([
    ['fade', fade],
    ['fly', fly],
    ['scale', scale],
    ['slide', slide],
  ] as const)('%s keeps its duration otherwise', (_, transition) => {
    mockReducedMotion(false);
    expect(transition(node, { duration: 300 }).duration).toBe(300);
  });
});
