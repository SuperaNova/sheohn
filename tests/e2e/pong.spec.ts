import { test, expect } from './fixtures';

test.describe('404 Pong', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/this-page-does-not-exist');
  });

  test('waits for the first input before serving', async ({ page }) => {
    await expect(
      page.getByRole('application', { name: /pong/i }),
    ).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page.getByText(/to start/)).toBeVisible();
  });

  test('plays from the keyboard', async ({ page }) => {
    const game = page.getByRole('application', { name: /pong/i });
    await expect(async () => {
      await game.focus();
      await page.keyboard.press('ArrowUp');
      await expect(page.getByText(/to start/)).toBeHidden({ timeout: 1000 });
    }).toPass({ timeout: 15000 });
    await expect(page.getByRole('status')).toHaveText(/you 0.*sys\.ai 0/i);
  });
});
