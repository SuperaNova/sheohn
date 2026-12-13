import { test, expect, type Page } from '@playwright/test';

const overlay = '#global-loader';

test.describe('Boot overlay', () => {
  test('is visible after load and gone within 4s on a fast link', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator(overlay)).toBeVisible();
    await expect(page.locator(overlay)).toBeHidden({ timeout: 4000 });
  });

  test('clears by 2.5s after domcontentloaded on a throttled link', async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'CDP throttling is Chromium-only');
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 400,
      downloadThroughput: (400 * 1024) / 8,
      uploadThroughput: (400 * 1024) / 8,
    });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page.locator(overlay)).toBeHidden({ timeout: 2500 });
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  });
});

test.describe('Boot overlay keyboard', () => {
  // Frozen clock: the boot sequence holds mid-play, so key handling is tested while it's up.
  async function openFrozenOverlay(page: Page) {
    await page.clock.install({ time: new Date('2026-01-01T00:00:00') });
    await page.clock.pauseAt(new Date('2026-01-01T00:00:01'));
    await page.goto('/');
    // The hydrated loader locks page scroll while it plays.
    await expect(page.locator('body')).toHaveCSS('overflow', 'hidden');
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { prevented: string[] }).prevented = seen;
      window.addEventListener('keydown', (e) => {
        queueMicrotask(() => e.defaultPrevented && seen.push(e.key));
      });
    });
  }
  const prevented = (page: Page) =>
    page.evaluate(
      () => (window as unknown as { prevented: string[] }).prevented,
    );

  test('skips on Tab without swallowing it', async ({ page }) => {
    await openFrozenOverlay(page);
    await page.keyboard.press('Tab');
    await expect(page.locator('body')).not.toHaveCSS('overflow', 'hidden');
    expect(await prevented(page)).toEqual([]);
  });

  test('leaves modifier shortcuts alone but still blocks scroll keys', async ({
    page,
  }) => {
    await openFrozenOverlay(page);
    await page.keyboard.press('Control+f');
    await expect(page.locator('body')).toHaveCSS('overflow', 'hidden');
    await page.keyboard.press(' ');
    await expect(page.locator('body')).not.toHaveCSS('overflow', 'hidden');
    expect(await prevented(page)).toEqual([' ']);
  });

  test('keeps the decorative log out of the accessibility tree', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator(overlay)).toHaveAttribute('aria-hidden', 'true');
    await expect(page.locator(overlay)).not.toHaveAttribute('aria-live', /.*/);
  });
});
