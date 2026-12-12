import { describe, expect, test } from 'vitest';
import { toTextOnlyMessages } from './chat-messages';

describe('toTextOnlyMessages', () => {
  test('keeps text parts and their order', () => {
    const [message] = toTextOnlyMessages([
      {
        id: 'u1',
        role: 'user',
        parts: [
          { type: 'text', text: 'hello' },
          { type: 'text', text: 'there' },
        ],
      },
    ]);
    expect(message).toEqual({
      id: 'u1',
      role: 'user',
      parts: [
        { type: 'text', text: 'hello' },
        { type: 'text', text: 'there' },
      ],
    });
  });

  test('drops file, reasoning and tool parts', () => {
    const messages = toTextOnlyMessages([
      {
        role: 'user',
        parts: [
          { type: 'file', text: undefined },
          { type: 'text', text: 'what is this?' },
        ],
      },
      {
        role: 'assistant',
        parts: [
          { type: 'reasoning', text: 'thinking' },
          { type: 'tool-query_jared_memory' },
          { type: 'text', text: 'here you go' },
        ],
      },
    ]);
    expect(messages.map((m) => m.parts)).toEqual([
      [{ type: 'text', text: 'what is this?' }],
      [{ type: 'text', text: 'here you go' }],
    ]);
  });

  test('strips extra fields a caller adds to a text part', () => {
    const [message] = toTextOnlyMessages([
      {
        role: 'user',
        parts: [
          {
            type: 'text',
            text: 'hi',
            providerMetadata: { google: {} },
          } as { type: string; text: string },
        ],
      },
    ]);
    expect(message?.parts).toEqual([{ type: 'text', text: 'hi' }]);
  });

  test('uses content when a message has no parts', () => {
    const [message] = toTextOnlyMessages([{ role: 'user', content: 'hi' }]);
    expect(message?.parts).toEqual([{ type: 'text', text: 'hi' }]);
    expect(message?.id).toBe('msg-0');
  });

  test('drops messages left with no text', () => {
    expect(
      toTextOnlyMessages([
        { role: 'assistant', parts: [{ type: 'tool-set_theme' }] },
        { role: 'user', content: '' },
      ]),
    ).toEqual([]);
  });
});
