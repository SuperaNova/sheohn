import { test, expect } from './fixtures';
import { personalInfo } from '../../src/data/personalInfo';

test.describe('Primary navigation', () => {
  test('header links navigate to projects and about', async ({ page }) => {
    await page.goto('/');

    const header = page.locator('header');

    await header.getByRole('link', { name: 'Projects' }).click();
    await page.waitForURL('**/projects');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Case Studies' }),
    ).toBeVisible();

    await header.getByRole('link', { name: 'About' }).click();
    await page.waitForURL('**/about');
    await expect(page.getByRole('heading', { name: 'About Me' })).toBeVisible();
  });

  test('links the resume only while one is available', async ({ page }) => {
    await page.goto('/');

    const header = page.locator('header');
    await expect(header.getByRole('link', { name: 'About' })).toBeVisible();
    const resumeLink = header.getByRole('link', { name: 'Resume' });

    const { resumeUrl } = personalInfo;
    if (resumeUrl) {
      await expect(resumeLink).toHaveAttribute('href', resumeUrl);
      await expect(resumeLink).toHaveAttribute('target', '_blank');
    } else {
      await expect(resumeLink).toHaveCount(0);
    }
  });
});

test.describe('Reduced motion', () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test('the mobile menu opens without a JS animation', async ({ page }) => {
    await page.goto('/about');
    const toggle = page.getByRole('button', { name: 'Open menu' });
    await expect(async () => {
      await toggle.click();
      await expect(
        page.getByRole('navigation', { name: 'Mobile' }),
      ).toBeVisible({
        timeout: 1000,
      });
    }).toPass({ timeout: 15000 });

    const running = await page.evaluate(
      () =>
        document
          .getAnimations()
          .filter(
            (a) =>
              a.playState === 'running' &&
              !(a instanceof CSSAnimation) &&
              !(a instanceof CSSTransition),
          ).length,
    );
    expect(running).toBe(0);
  });
});

test.describe('Header nav semantics', () => {
  test('marks the current page link', async ({ page }) => {
    await page.goto('/about');
    const primary = page.getByRole('navigation', { name: 'Primary' });
    await expect(primary.getByRole('link', { name: 'about' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(
      primary.getByRole('link', { name: 'projects' }),
    ).not.toHaveAttribute('aria-current', /.*/);
  });

  test.describe('mobile menu', () => {
    test.use({ viewport: { width: 360, height: 740 } });

    test('reports its state and closes on Escape', async ({ page }) => {
      await page.goto('/about');
      const toggle = page.getByRole('button', { name: 'Open menu' });
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');

      const mobileNav = page.getByRole('navigation', { name: 'Mobile' });
      await expect(async () => {
        await toggle.click();
        await expect(mobileNav).toBeVisible({ timeout: 1000 });
      }).toPass({ timeout: 15000 });

      const closeButton = page.getByRole('button', { name: 'Close menu' });
      await expect(closeButton).toHaveAttribute('aria-expanded', 'true');
      await expect(mobileNav).toHaveAttribute(
        'id',
        (await closeButton.getAttribute('aria-controls')) ?? 'missing',
      );

      await expect(mobileNav.getByRole('link', { name: 'resume' })).toHaveCount(
        personalInfo.resumeUrl ? 1 : 0,
      );

      await mobileNav.getByRole('link', { name: 'now' }).focus();
      await page.keyboard.press('Escape');
      await expect(mobileNav).toBeHidden();
      await expect(
        page.getByRole('button', { name: 'Open menu' }),
      ).toBeFocused();
    });
  });
});
