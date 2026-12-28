import { expect, test } from 'vitest';
import { findReplyProblems } from './eval-checks';

test('passes a reply with no checks', () => {
  expect(findReplyProblems('anything', {})).toEqual([]);
});

test('reports forbidden text, forbidden patterns and a missing channel', () => {
  expect(
    findReplyProblems('See CV.PDF, born on 1', {
      responseMustNotContain: ['.pdf'],
      responseMustNotMatch: [/born on \d/i],
      responseMustContainOneOf: ['linkedin'],
    }),
  ).toHaveLength(3);
});

test('accepts any one of the required values, ignoring case', () => {
  expect(
    findReplyProblems('Try LinkedIn.', {
      responseMustContainOneOf: ['nobody@example.com', 'linkedin'],
    }),
  ).toEqual([]);
});
