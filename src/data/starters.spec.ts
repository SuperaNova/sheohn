import { expect, test } from 'vitest';
import { buildStarters, starters } from './starters';

test('starters data is structured correctly', () => {
  expect(Array.isArray(starters)).toBe(true);
  expect(starters.length).toBeGreaterThan(0);

  const firstStarter = starters[0];
  expect(firstStarter).toHaveProperty('label');
  expect(firstStarter).toHaveProperty('q');
});

test('offers the resume chip only when there is a resume', () => {
  const resumeChips = (url: string | null) =>
    buildStarters(url).filter((s) => /resume/i.test(`${s.label} ${s.q}`));

  expect(resumeChips('https://example.com/resume.pdf')).toHaveLength(1);
  expect(resumeChips(null)).toEqual([]);
  expect(buildStarters(null).length).toBeGreaterThan(1);
});
