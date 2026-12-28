import { test, expect } from './fixtures';

test.describe('Projects', () => {
  test('projects list renders and opens a case study', async ({ page }) => {
    await page.goto('/projects');

    await expect(
      page.getByRole('heading', { level: 1, name: 'Case Studies' }),
    ).toBeVisible();

    const firstCard = page.locator('a[aria-label^="View case study:"]').first();
    await expect(firstCard).toBeVisible();

    const href = await firstCard.getAttribute('href');
    expect(href).toMatch(/^\/projects\//);

    await firstCard.click();
    await page.waitForURL(/\/projects\/.+/);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  });

  test('direct project slug loads content', async ({ page }) => {
    // Discover a real slug from the listing so this test stays valid as
    // case studies are added or renamed — no hardcoded titles.
    await page.goto('/projects');
    const firstHref = await page
      .locator('a[aria-label^="View case study:"]')
      .first()
      .getAttribute('href');

    if (!firstHref) {
      throw new Error('No case studies found on /projects');
    }

    await page.goto(firstHref);

    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  });
});

test.describe('PDF embed on demand', () => {
  const pdfPattern = /Crucible\.pdf/;

  test('desktop loads the PDF only after clicking Load document', async ({
    page,
  }) => {
    const pdfRequests: string[] = [];
    page.on('request', (request) => {
      if (pdfPattern.test(request.url())) pdfRequests.push(request.url());
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/projects/crucible');

    const link = page.getByRole('link', { name: 'Load document' });
    await link.scrollIntoViewIfNeeded();
    await expect(link).toBeVisible();
    await expect(
      page.locator('iframe[title="Crucible Architecture Deck"]'),
    ).toHaveCount(0);
    expect(pdfRequests).toHaveLength(0);

    // Before hydration the link would open a new tab instead.
    await page.locator('astro-island:not([ssr])', { has: link }).waitFor();
    await link.click();
    await expect(
      page.locator('iframe[title="Crucible Architecture Deck"]'),
    ).toHaveCount(1);
  });

  test('a click before hydration opens the PDF in a new tab', async ({
    page,
  }) => {
    let releaseIsland = () => {};
    const islandHeld = new Promise<void>((resolve) => {
      releaseIsland = resolve;
    });
    await page.route(/\/PdfEmbed\.[^/]*\.js/, async (route) => {
      await islandHeld;
      await route.continue();
    });
    await page
      .context()
      .route(pdfPattern, (route) =>
        route.fulfill({ contentType: 'text/plain', body: 'stub' }),
      );
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/projects/crucible', { waitUntil: 'domcontentloaded' });

    const link = page.getByRole('link', { name: 'Load document' });
    await link.scrollIntoViewIfNeeded();
    await expect(page.locator('astro-island[ssr]', { has: link })).toHaveCount(
      1,
    );
    const popupPromise = page.waitForEvent('popup');
    await link.click();
    await expect(await popupPromise).toHaveURL(pdfPattern);
    await expect(page).toHaveURL(/\/projects\/crucible/);
    releaseIsland();
  });

  test('a modified click keeps the browser default', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/projects/crucible');
    const link = page.getByRole('link', { name: 'Load document' });
    await link.scrollIntoViewIfNeeded();
    await page.locator('astro-island:not([ssr])', { has: link }).waitFor();

    const prevented = await link.evaluate((element) =>
      ['ctrlKey', 'metaKey', 'shiftKey', 'altKey'].map((modifier) => {
        let byComponent = true;
        // Runs after the island's handler, then stops the tab from opening.
        window.addEventListener(
          'click',
          (e) => {
            byComponent = e.defaultPrevented;
            e.preventDefault();
          },
          { once: true },
        );
        element.dispatchEvent(
          new MouseEvent('click', {
            bubbles: true,
            cancelable: true,
            [modifier]: true,
          }),
        );
        return byComponent;
      }),
    );

    expect(prevented).toEqual([false, false, false, false]);
    await expect(
      page.locator('iframe[title="Crucible Architecture Deck"]'),
    ).toHaveCount(0);
  });

  test('mobile never mounts the iframe', async ({ page }) => {
    const pdfRequests: string[] = [];
    page.on('request', (request) => {
      if (pdfPattern.test(request.url())) pdfRequests.push(request.url());
    });
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/projects/crucible');
    await page.getByText('Open document ↗').scrollIntoViewIfNeeded();

    await expect(
      page.locator('iframe[title="Crucible Architecture Deck"]'),
    ).toHaveCount(0);
    expect(pdfRequests).toHaveLength(0);
  });
});

test.describe('Lightbox keyboard', () => {
  test('a case-study image opens with Enter and returns focus on Escape', async ({
    page,
  }) => {
    await page.goto('/projects/animo');
    const image = page.locator('article img').first();
    await expect(image).toHaveAttribute('tabindex', '0');
    await expect(image).toHaveAttribute('role', 'button');

    await image.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(image).toBeFocused();
  });
});
