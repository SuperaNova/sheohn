import { expect, test } from 'vitest';
import { personalInfo } from '../data/personalInfo';
import { PROMPT_CANARY, SYSTEM_PROMPT } from './prompts';

test('SYSTEM_PROMPT is correctly defined', () => {
  expect(typeof SYSTEM_PROMPT).toBe('string');
  expect(SYSTEM_PROMPT.length).toBeGreaterThan(0);
});

test('SYSTEM_PROMPT embeds the canary token', () => {
  expect(SYSTEM_PROMPT).toContain(PROMPT_CANARY);
});

test('SYSTEM_PROMPT withholds private details and offers a contact', () => {
  const rule = SYSTEM_PROMPT.split('\n').find((line) =>
    line.includes('phone number'),
  );
  expect(rule).toContain('home address');
  expect(rule).toContain('birth date');
  expect(rule).toContain(personalInfo.email);
  expect(rule).toContain(personalInfo.socials.linkedin);
});
