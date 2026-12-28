import type { UIMessage } from 'ai';
import { describe, expect, test } from 'vitest';
import {
  CHAT_MAX_BODY_BYTES,
  CHAT_MAX_MESSAGES,
  CHAT_MAX_TEXT_LENGTH,
  recentTextHistory,
} from './chat-history';

const message = (
  index: number,
  text: string,
  role: UIMessage['role'] = index % 2 === 0 ? 'user' : 'assistant',
): UIMessage => ({
  id: `message-${index}`,
  role,
  parts: [{ type: 'text', text }],
});

// Alternates roles and ends on a user question, as the client's history does.
const conversation = (count: number, text = 'hi') =>
  Array.from({ length: count }, (_, i) => message(i, text));

const bodyBytes = (messages: UIMessage[]) =>
  new TextEncoder().encode(JSON.stringify({ messages })).length;

const textOf = (entry: UIMessage) =>
  entry.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');

describe('recentTextHistory', () => {
  test('leaves a short history unchanged', () => {
    const history = conversation(5);
    expect(recentTextHistory(history)).toEqual(history);
    expect(recentTextHistory([])).toEqual([]);
  });

  test('keeps the newest messages up to the count limit', () => {
    const history = conversation(CHAT_MAX_MESSAGES + 1);
    // The window of 24 would open on a reply, which is dropped too.
    expect(recentTextHistory(history)).toEqual(history.slice(2));
  });

  test('keeps a full window when it opens on a question', () => {
    const history = conversation(CHAT_MAX_MESSAGES + 2);
    expect(recentTextHistory(history)).toHaveLength(CHAT_MAX_MESSAGES);
  });

  test('fits the request body under the byte limit with multibyte text', () => {
    const history = Array.from({ length: 21 }, (_, i) =>
      message(i, '€'.repeat(1000), 'user'),
    );
    const trimmed = recentTextHistory(history);

    expect(trimmed).toEqual(history.slice(-trimmed.length));
    expect(trimmed.length).toBeLessThan(history.length);
    expect(bodyBytes(trimmed)).toBeLessThanOrEqual(CHAT_MAX_BODY_BYTES);
    expect(bodyBytes(history.slice(-trimmed.length - 1))).toBeGreaterThan(
      CHAT_MAX_BODY_BYTES,
    );
  });

  test.each([
    [0, 2],
    [1, 1],
  ])('applies the byte limit exactly at %i bytes over', (excess, kept) => {
    const newest: UIMessage = {
      id: 'newest',
      role: 'user',
      parts: Array.from({ length: 7 }, () => ({
        type: 'text',
        text: 'a'.repeat(CHAT_MAX_TEXT_LENGTH),
      })),
    };
    const room = CHAT_MAX_BODY_BYTES - bodyBytes([message(0, ''), newest]);
    const history = [message(0, 'a'.repeat(room + excess)), newest];

    expect(bodyBytes(history)).toBe(CHAT_MAX_BODY_BYTES + excess);
    expect(recentTextHistory(history)).toHaveLength(kept);
  });

  test('cuts a long part to the text limit', () => {
    const [trimmed] = recentTextHistory([
      message(0, 'a'.repeat(CHAT_MAX_TEXT_LENGTH + 100)),
    ]);
    expect(textOf(trimmed!)).toBe('a'.repeat(CHAT_MAX_TEXT_LENGTH));
  });

  test('does not leave half a surrogate pair at the cut', () => {
    const head = 'a'.repeat(CHAT_MAX_TEXT_LENGTH - 1);
    const [split] = recentTextHistory([message(0, `${head}😀`)]);
    expect(textOf(split!)).toBe(head);

    const whole = `${'a'.repeat(CHAT_MAX_TEXT_LENGTH - 2)}😀`;
    const [kept] = recentTextHistory([message(0, `${whole}tail`)]);
    expect(textOf(kept!)).toBe(whole);
  });

  test('never starts the window with a reply', () => {
    const history = [
      message(1, 'welcome'),
      message(3, 'again'),
      message(4, 'question'),
    ];
    expect(recentTextHistory(history)).toEqual(history.slice(2));
  });

  test('keeps the newest message even when it alone is over the limit', () => {
    const newest: UIMessage = {
      id: 'big',
      role: 'user',
      parts: Array.from({ length: 9 }, () => ({
        type: 'text',
        text: 'a'.repeat(CHAT_MAX_TEXT_LENGTH),
      })),
    };
    expect(recentTextHistory([...conversation(2), newest])).toEqual([newest]);
  });

  test('drops textless parts and messages without mutating the input', () => {
    const history: UIMessage[] = [
      {
        id: 'question',
        role: 'user',
        parts: [{ type: 'text', text: 'a'.repeat(CHAT_MAX_TEXT_LENGTH + 1) }],
      },
      { id: 'empty', role: 'assistant', parts: [{ type: 'text', text: '' }] },
      {
        id: 'answer',
        role: 'assistant',
        parts: [
          { type: 'step-start' },
          { type: 'text', text: 'done', state: 'done' },
        ],
      },
    ];
    const original = structuredClone(history);

    expect(recentTextHistory(history)).toEqual([
      {
        id: 'question',
        role: 'user',
        parts: [{ type: 'text', text: 'a'.repeat(CHAT_MAX_TEXT_LENGTH) }],
      },
      {
        id: 'answer',
        role: 'assistant',
        parts: [{ type: 'text', text: 'done' }],
      },
    ]);
    expect(history).toEqual(original);
  });
});
