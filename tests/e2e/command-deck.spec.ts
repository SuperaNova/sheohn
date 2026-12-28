import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { personalInfo } from '../../src/data/personalInfo';
import { starters } from '../../src/data/starters';
import { CHAT_MAX_TEXT_LENGTH } from '../../src/lib/chat-history';

// Covers the deck's keyboard-driven flows. The agent endpoint is mocked (see mockAgent) so the
// suite is deterministic and never touches Gemini/Upstash.

// AI SDK UI message stream wire format; the reply includes a markdown link to assert the
// linkifier renders a real anchor.
const sse = (obj: unknown) => `data: ${JSON.stringify(obj)}\n\n`;
const RESUME_LINK = 'https://sheohn.dev/resume.pdf';
const MOCK_REPLY_BODY =
  sse({ type: 'start' }) +
  sse({ type: 'start-step' }) +
  sse({ type: 'text-start', id: '0' }) +
  sse({ type: 'text-delta', id: '0', delta: "Opening Jared's resume. " }) +
  sse({
    type: 'text-delta',
    id: '0',
    delta: `[Click here to view resume](${RESUME_LINK})`,
  }) +
  sse({ type: 'text-end', id: '0' }) +
  sse({ type: 'finish-step' }) +
  sse({ type: 'finish' }) +
  'data: [DONE]\n\n';

// The first chips exist whatever data is switched off.
const [firstChip, secondChip] = starters.map((s) => s.label) as [
  string,
  string,
];

async function mockAgent(page: Page) {
  await page.route('**/api/chat', async (route) => {
    await route.fulfill({
      status: 200,
      headers: {
        'content-type': 'text/event-stream',
        'x-vercel-ai-ui-message-stream': 'v1',
        'cache-control': 'no-cache',
      },
      body: MOCK_REPLY_BODY,
    });
  });
}

const deckInput = (page: Page) =>
  page.locator('input[aria-label^="Command deck"]');
const deck = (page: Page) => page.locator('aside[aria-label="Command Deck"]');

// The deck is a `client:idle` island: before hydration Enter would fall through to a native
// submit. Poll until the panel opens, then reset to a closed state.
async function waitForDeck(page: Page) {
  await expect(deckInput(page)).toBeVisible();

  // toPass() retries until hydration finishes; a suggestion chip only renders when expanded.
  await expect(async () => {
    await deckInput(page).blur();
    await deckInput(page).focus();
    await expect(
      deck(page).getByRole('button', { name: firstChip }),
    ).toBeVisible();
  }).toPass({ timeout: 15000 });

  await page.keyboard.press('Escape');
  await expect(
    deck(page).getByRole('button', { name: firstChip }),
  ).toBeHidden();
}

test.describe('Command deck', () => {
  test('opens with Ctrl+K and closes with Escape', async ({ page }) => {
    await page.goto('/');
    await waitForDeck(page);

    await page.keyboard.press('Control+k');
    await expect(
      deck(page).getByRole('button', { name: firstChip }),
    ).toBeVisible();
    // Focus isn't asserted: programmatic focus() is a no-op in a headless, unfocused document,
    // which would flake without signaling a regression.

    await page.keyboard.press('Escape');
    await expect(
      deck(page).getByRole('button', { name: firstChip }),
    ).toBeHidden();
  });

  test('offers the resume only while one is available', async ({ page }) => {
    const count = personalInfo.resumeUrl ? 1 : 0;
    await page.goto('/');
    await waitForDeck(page);

    await page.keyboard.press('Control+k');
    await expect(
      deck(page).getByRole('button', { name: firstChip }),
    ).toBeVisible();
    await expect(
      deck(page).getByRole('button', { name: /resume/i }),
    ).toHaveCount(count);

    await deckInput(page).fill('/');
    await expect(page.getByRole('option').first()).toBeVisible();
    await expect(page.getByRole('option', { name: /résumé/i })).toHaveCount(
      count,
    );

    await deckInput(page).fill('help');
    await deckInput(page).press('Enter');
    const output = page.getByRole('log', { name: 'Shell output' });
    await expect(output).toContainText('theme');
    await expect(output.getByText(/résumé/i)).toHaveCount(count);
  });

  test('runs a slash-command to navigate (offline, no agent)', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDeck(page);
    await deckInput(page).fill('/about');
    await deckInput(page).press('Enter');

    await page.waitForURL('**/about');
    await expect(page.getByRole('heading', { name: 'About Me' })).toBeVisible();
  });

  test('keyboard-navigates the recommended chips with ←/→', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDeck(page);
    // Focus (not click): the keyboard-only entry point.
    await deckInput(page).focus();

    const current = deck(page).locator('button[aria-current="true"]');

    await deckInput(page).press('ArrowRight');
    await expect(current).toHaveText(firstChip);
    await deckInput(page).press('ArrowRight');
    await expect(current).toHaveText(secondChip);
    await deckInput(page).press('ArrowLeft');
    await expect(current).toHaveText(firstChip);

    await deckInput(page).press('ArrowDown');
    await expect(current).toHaveText(secondChip);
  });

  test('ArrowUp on an empty prompt recalls the last shell command', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDeck(page);
    await deckInput(page).fill('ls');
    await deckInput(page).press('Enter');
    await expect(deckInput(page)).toHaveValue('');

    await deckInput(page).press('ArrowUp');
    await expect(deckInput(page)).toHaveValue('ls');
  });

  test('the open command list passes axe, matches or not', async ({ page }) => {
    await page.goto('/');
    await waitForDeck(page);
    const audit = async () =>
      (
        await new AxeBuilder({ page })
          .include('aside[aria-label="Command Deck"]')
          .analyze()
      ).violations.map((v) => v.id);

    await deckInput(page).fill('/');
    await expect(page.getByRole('option').first()).toBeVisible();
    expect(await audit()).toEqual([]);

    await deckInput(page).fill('/zzz');
    await expect(deck(page).getByText('no command matches')).toBeVisible();
    expect(await audit()).toEqual([]);
  });

  test('Enter on a highlighted chip sends it and renders the reply', async ({
    page,
  }) => {
    await mockAgent(page);
    await page.goto('/');
    await waitForDeck(page);
    await deckInput(page).focus();

    await deckInput(page).press('ArrowRight');
    await deckInput(page).press('Enter');

    const link = deck(page).getByRole('link', {
      name: 'Click here to view resume',
    });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', RESUME_LINK);
    await expect(link).toHaveAttribute('target', '_blank');
  });

  test('caps typed or pasted text at the chat limit', async ({ page }) => {
    await page.goto('/');
    await waitForDeck(page);

    await deckInput(page).focus();
    // Unlike fill(), insertText is bound by maxlength, as typing and pasting are.
    await page.keyboard.insertText('a'.repeat(CHAT_MAX_TEXT_LENGTH + 50));

    await expect(deckInput(page)).toHaveValue('a'.repeat(CHAT_MAX_TEXT_LENGTH));
  });

  test('typed free-text question gets an agent reply', async ({ page }) => {
    await mockAgent(page);
    await page.goto('/');
    await waitForDeck(page);

    await deckInput(page).fill('What is his tech stack?');
    await deckInput(page).press('Enter');

    await expect(deck(page).getByText('What is his tech stack?')).toBeVisible();
    await expect(deck(page).getByText(/Opening Jared's resume/i)).toBeVisible();
  });

  test('walks through the common prompts visitors type', async ({ page }) => {
    await mockAgent(page);
    await page.goto('/');

    const prompts = [
      'What has he built?',
      'What is his tech stack?',
      'Is he available for opportunities?',
      'How do I get in touch?',
    ];

    await waitForDeck(page);

    const replyLink = deck(page).getByRole('link', {
      name: 'Click here to view resume',
    });

    for (const [i, prompt] of prompts.entries()) {
      await deckInput(page).fill(prompt);
      await deckInput(page).press('Enter');
      // The guest message and a fresh reply land before the next send, proving the queue drains in order.
      await expect(deck(page).getByText(prompt)).toBeVisible();
      await expect(replyLink).toHaveCount(i + 1);
    }
  });

  test('applies a tool call and then shows the reply text', async ({
    page,
  }) => {
    const body = [
      { type: 'start' },
      { type: 'start-step' },
      {
        type: 'tool-input-available',
        toolCallId: 'theme-call',
        toolName: 'set_theme',
        input: { mode: 'light' },
      },
      {
        type: 'tool-output-available',
        toolCallId: 'theme-call',
        output: { mode: 'light' },
      },
      { type: 'finish-step' },
      { type: 'start-step' },
      { type: 'text-start', id: '0' },
      { type: 'text-delta', id: '0', delta: 'Lights are on.' },
      { type: 'text-end', id: '0' },
      { type: 'finish-step' },
      { type: 'finish' },
    ]
      .map(sse)
      .join('');
    await page.route('**/api/chat', (route) =>
      route.fulfill({ status: 200, contentType: 'text/event-stream', body }),
    );
    await page.goto('/?theme=dark');
    await waitForDeck(page);
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);

    await deckInput(page).fill('turn the lights on please');
    await deckInput(page).press('Enter');

    await expect(deck(page).getByText('Lights are on.')).toBeVisible();
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
  });

  test('persists recommended chips after a conversation starts', async ({
    page,
  }) => {
    await mockAgent(page);
    await page.goto('/');
    await waitForDeck(page);

    await deckInput(page).fill('What has he built?');
    await deckInput(page).press('Enter');
    await expect(deck(page).getByText(/Opening Jared's resume/i)).toBeVisible();

    await expect(
      deck(page).getByRole('button', { name: firstChip }),
    ).toBeVisible();
  });

  const rejections = [
    {
      status: 429,
      reason: 'rate_limited',
      message: /too many messages too fast/i,
    },
    { status: 503, reason: 'busy', message: /swamped right now/i },
    { status: 503, reason: 'offline', message: /offline for maintenance/i },
  ];

  for (const { status, reason, message } of rejections) {
    test(`shows the ${reason} line when the agent answers ${status}`, async ({
      page,
    }) => {
      await page.route('**/api/chat', (route) =>
        route.fulfill({
          status,
          contentType: 'application/json',
          headers: { 'Retry-After': '30' },
          body: JSON.stringify({ reason, retryAfterSeconds: 30 }),
        }),
      );
      await page.goto('/');
      await waitForDeck(page);

      await deckInput(page).fill('What is his tech stack?');
      await deckInput(page).press('Enter');

      await expect(deck(page).getByRole('status')).toHaveText(message);
    });
  }

  test('shows the generic line for an unrecognised failure', async ({
    page,
  }) => {
    await page.route('**/api/chat', (route) =>
      route.fulfill({ status: 500, body: 'Internal Server Error' }),
    );
    await page.goto('/');
    await waitForDeck(page);

    await deckInput(page).fill('What is his tech stack?');
    await deckInput(page).press('Enter');

    await expect(deck(page).getByRole('status')).toHaveText(
      /couldn't reach the agent/i,
    );
  });
});

test.describe('Command deck while busy or booting', () => {
  // The boot log only animates, and so only holds the deck, with motion allowed.
  async function openOnBootLog(page: Page) {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/about');
    await expect(deckInput(page)).toBeVisible();
    const bootLog = deck(page).getByRole('log', { name: 'Boot sequence' });
    await expect(async () => {
      await deckInput(page).blur();
      await deckInput(page).focus();
      await expect(bootLog).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15000 });
    return bootLog;
  }

  test('keeps the key press that skips the boot log', async ({ page }) => {
    const bootLog = await openOnBootLog(page);

    await page.keyboard.press('w');
    await expect(bootLog).toBeHidden();
    await page.keyboard.type('hat now');
    await expect(deckInput(page)).toHaveValue('what now');
  });

  test('submits on Enter while the boot log plays', async ({ page }) => {
    await mockAgent(page);
    const bootLog = await openOnBootLog(page);

    // fill() sends no key events, so the log is still playing when Enter lands.
    await deckInput(page).fill('What has he built?');
    await page.keyboard.press('Enter');

    await expect(bootLog).toBeHidden();
    await expect(deck(page).getByText(/Opening Jared's resume/i)).toBeVisible();
  });

  const textReply = (text: string) =>
    [
      { type: 'start' },
      { type: 'start-step' },
      { type: 'text-start', id: '0' },
      { type: 'text-delta', id: '0', delta: text },
      { type: 'text-end', id: '0' },
      { type: 'finish-step' },
      { type: 'finish' },
    ]
      .map(sse)
      .join('');

  async function submit(page: Page, question: string) {
    await deckInput(page).fill(question);
    await deckInput(page).press('Enter');
    await expect(deckInput(page)).toHaveValue('');
  }

  test('sends every question typed during a reply, in order', async ({
    page,
  }) => {
    const asked: string[] = [];
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/chat', async (route) => {
      const { messages } = route.request().postDataJSON() as {
        messages: { parts: { text: string }[] }[];
      };
      asked.push(messages.at(-1)!.parts[0]!.text);
      const answer = `answer ${asked.length}`;
      await held;
      await route.fulfill({
        contentType: 'text/event-stream',
        body: textReply(answer),
      });
    });
    await page.goto('/');
    await waitForDeck(page);

    await submit(page, 'first question');
    await expect.poll(() => asked.length).toBe(1);
    await submit(page, 'second question');
    await expect(deckInput(page)).toHaveAttribute(
      'placeholder',
      /^queued — sends/,
    );
    await submit(page, 'third question');
    await submit(page, 'fourth question');
    await expect(deckInput(page)).toHaveAttribute('placeholder', /^3 queued/);
    expect(asked).toHaveLength(1);

    release();
    await expect(deck(page).getByText('answer 4')).toBeVisible();
    expect(asked).toEqual([
      'first question',
      'second question',
      'third question',
      'fourth question',
    ]);
  });

  test('holds the queue after a failure and caps it', async ({ page }) => {
    const asked: string[] = [];
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/chat', async (route) => {
      const { messages } = route.request().postDataJSON() as {
        messages: { parts: { text: string }[] }[];
      };
      asked.push(messages.at(-1)!.parts[0]!.text);
      if (asked.length === 1) {
        await held;
        await route.fulfill({ status: 500, body: 'Internal Server Error' });
        return;
      }
      await route.fulfill({
        contentType: 'text/event-stream',
        body: textReply(`answer ${asked.length}`),
      });
    });
    await page.goto('/');
    await waitForDeck(page);

    await submit(page, 'question 0');
    await expect.poll(() => asked.length).toBe(1);
    for (const n of [1, 2, 3, 4, 5]) await submit(page, `question ${n}`);
    await deckInput(page).fill('question 6');
    await deckInput(page).press('Enter');
    await expect(deckInput(page)).toHaveValue('question 6');

    release();
    await expect(deck(page).getByRole('status')).toHaveText(
      /couldn't reach the agent/i,
    );
    await expect(deckInput(page)).toHaveAttribute('placeholder', /^5 queued/);
    expect(asked).toHaveLength(1);

    // Full queue: this press restarts sending and keeps the text for the next one.
    await deckInput(page).press('Enter');
    await expect(deck(page).getByText('answer 6')).toBeVisible();
    await expect(deckInput(page)).toHaveValue('question 6');
    await deckInput(page).press('Enter');
    await expect(deck(page).getByText('answer 7')).toBeVisible();
    expect(asked).toEqual([0, 1, 2, 3, 4, 5, 6].map((n) => `question ${n}`));
  });

  test('flags a cut-off reply and keeps its partial text', async ({ page }) => {
    const body = [
      { type: 'start' },
      { type: 'start-step' },
      { type: 'text-start', id: '0' },
      { type: 'text-delta', id: '0', delta: 'He has built' },
    ]
      .map(sse)
      .join('');
    await page.route('**/api/chat', (route) =>
      route.fulfill({ contentType: 'text/event-stream', body }),
    );
    await page.goto('/');
    await waitForDeck(page);

    await deckInput(page).fill('What has he built?');
    await deckInput(page).press('Enter');

    await expect(deck(page).getByRole('status')).toHaveText(
      /the reply got cut off/i,
    );
    await expect(deck(page).getByText('He has built')).toBeVisible();
  });
});

test.describe('Lazy chat transport', () => {
  test('fetches the chat chunk only once the deck is engaged', async ({
    page,
  }) => {
    await mockAgent(page);
    const chunkRequests: string[] = [];
    page.on('request', (request) => {
      if (/\/_astro\/agent-chat\.[^/]*\.js/.test(request.url())) {
        chunkRequests.push(request.url());
      }
    });

    await page.goto('/', { waitUntil: 'networkidle' });
    await expect(deckInput(page)).toBeVisible();
    expect(chunkRequests).toHaveLength(0);

    await waitForDeck(page);
    await deckInput(page).fill('help');
    await deckInput(page).press('Enter');
    await expect(
      deck(page)
        .getByText(/commands|usage|help/i)
        .first(),
    ).toBeVisible();

    await deckInput(page).fill('What is his tech stack?');
    await deckInput(page).press('Enter');
    await expect(deck(page).getByText(/Opening Jared's resume/i)).toBeVisible();
    expect(chunkRequests.length).toBeGreaterThan(0);
  });
});

test.describe('Command deck on touch', () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 360, height: 740 },
  });
  test.skip(
    ({ browserName }) => browserName !== 'chromium',
    'isMobile is Chromium-only',
  );

  test('typing a slash opens the command list on a page with no hero CTA', async ({
    page,
  }) => {
    await page.goto('/about');
    await expect(deckInput(page)).toBeVisible();
    await expect(async () => {
      await deckInput(page).tap();
      await deckInput(page).fill('/');
      await expect(page.locator('#deck-command-list')).toBeVisible({
        timeout: 1000,
      });
    }).toPass({ timeout: 15000 });
  });
});
