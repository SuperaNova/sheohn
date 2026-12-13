import AxeBuilder from '@axe-core/playwright';
import { test, expect } from './fixtures';

// /stats and /status render on demand, so the static e2e server can't serve them.
const ROUTES = [
  '/',
  '/about',
  '/now',
  '/colophon',
  '/projects',
  '/projects/animo',
  '/projects/crucible',
  '/projects/lexicon',
];

for (const theme of ['light', 'dark'] as const) {
  for (const route of ROUTES) {
    test(`axe: ${route} (${theme})`, async ({ page }) => {
      await page.goto(`${route}?theme=${theme}`);
      await page.waitForLoadState('networkidle');

      const results = await new AxeBuilder({ page }).analyze();
      const summary = results.violations.map(
        (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`,
      );
      expect(summary).toEqual([]);
    });
  }
}
