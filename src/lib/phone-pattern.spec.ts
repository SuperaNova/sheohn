import { expect, test } from 'vitest';
import { PHONE_LOOKALIKES, PHONE_SAMPLES } from '../../tests/phone-samples';
import { PH_MOBILE_PATTERN } from './phone-pattern';

test.each(Object.entries(PHONE_SAMPLES))('matches %s', (_label, sample) => {
  expect(PH_MOBILE_PATTERN.test(sample)).toBe(true);
});

test.each(Object.entries(PHONE_LOOKALIKES))('ignores %s', (_label, sample) => {
  expect(PH_MOBILE_PATTERN.test(sample)).toBe(false);
});
