import { readUIMessageStream, type UIMessage, type UIMessageChunk } from 'ai';
import { flushSync } from 'svelte';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { AgentChat } from './agent-chat.svelte';
import { REPLY_CUT_OFF } from './chat-guard';

const encoder = new TextEncoder();

const encodeEvent = (chunk: unknown) =>
  encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`);

function streamResponse(chunks: unknown[]) {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encodeEvent(chunk));
        controller.close();
      },
    }),
  );
}

// A response the test feeds one chunk at a time.
function openResponse() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(created) {
        controller = created;
      },
    }),
  );
  return {
    response,
    push: async (chunk: unknown) => {
      controller.enqueue(encodeEvent(chunk));
      await new Promise((resolve) => setTimeout(resolve));
    },
    close: () => controller.close(),
  };
}

// A complete reply, which the server always ends with `finish`.
const replyResponse = (chunks: unknown[]) =>
  streamResponse([...chunks, { type: 'finish' }]);

function setup(...responses: Response[]) {
  const fetchMock = vi.fn<typeof fetch>();
  for (const response of responses) fetchMock.mockResolvedValueOnce(response);
  vi.stubGlobal('fetch', fetchMock);
  const onToolCall = vi.fn();
  const onError = vi.fn();
  const chat = new AgentChat({ onToolCall, onError });
  return { chat, fetchMock, onToolCall, onError };
}

const textChunks = (id: string, ...deltas: string[]) => [
  { type: 'text-start', id },
  ...deltas.map((delta) => ({ type: 'text-delta', id, delta })),
  { type: 'text-end', id },
];

const reply = (chat: AgentChat) => chat.messages.at(-1)!;

afterEach(() => vi.unstubAllGlobals());

describe('sending', () => {
  test('appends the user message before anything is awaited', () => {
    const { chat } = setup(replyResponse([]));
    const sent = chat.sendMessage({ text: 'hello' });

    expect(chat.status).toBe('submitted');
    expect(chat.messages).toEqual([
      {
        id: expect.any(String),
        role: 'user',
        parts: [{ type: 'text', text: 'hello' }],
      },
    ]);
    return sent;
  });

  test('posts only the text of the history, without textless messages', async () => {
    const { chat, fetchMock } = setup(
      replyResponse([
        {
          type: 'tool-input-available',
          toolCallId: 'a',
          toolName: 'open_resume',
          input: {},
        },
      ]),
      replyResponse([
        {
          type: 'tool-input-available',
          toolCallId: 'b',
          toolName: 'open_resume',
          input: {},
        },
        ...textChunks('0', 'Opened.'),
      ]),
      replyResponse([]),
    );
    await chat.sendMessage({ text: 'one' });
    await chat.sendMessage({ text: 'two' });
    await chat.sendMessage({ text: 'three' });

    const [url, init] = fetchMock.mock.calls[2]!;
    expect(url).toBe('/api/chat');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    const textMessage = (role: string, text: string) => ({
      id: expect.any(String),
      role,
      parts: [{ type: 'text', text }],
    });
    expect(JSON.parse(init?.body as string)).toEqual({
      messages: [
        textMessage('user', 'one'),
        textMessage('user', 'two'),
        textMessage('assistant', 'Opened.'),
        textMessage('user', 'three'),
      ],
    });
    const ids = chat.messages.map((message) => message.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('long conversations', () => {
  test('posts a window of the history and keeps every message', async () => {
    const turns = 30;
    const { chat, fetchMock, onError } = setup(
      ...Array.from({ length: turns }, (_, i) =>
        replyResponse(textChunks('0', `answer ${i}`)),
      ),
    );
    for (let i = 0; i < turns; i++) {
      await chat.sendMessage({ text: `question ${i}` });
    }

    expect(onError).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(turns);
    fetchMock.mock.calls.forEach(([, init], i) => {
      const { messages } = JSON.parse(init?.body as string) as {
        messages: UIMessage[];
      };
      expect(messages.length).toBeLessThanOrEqual(24);
      expect(messages[0]!.role).toBe('user');
      expect(messages.at(-1)!.parts).toEqual([
        { type: 'text', text: `question ${i}` },
      ]);
    });
    expect(chat.messages).toHaveLength(turns * 2);
    expect(chat.messages[0]!.parts).toEqual([
      { type: 'text', text: 'question 0' },
    ]);
  });
});

describe('streaming', () => {
  test('stays submitted until the first visible part, then updates per token', async () => {
    const stream = openResponse();
    const { chat } = setup(stream.response);
    const seen: string[] = [];
    const stop = $effect.root(() => {
      $effect(() => {
        const last = chat.messages.at(-1);
        const text = last?.parts
          .map((part) => (part.type === 'text' ? part.text : ''))
          .join('');
        seen.push(`${chat.status}:${last?.role}:${text}`);
      });
    });

    const sent = chat.sendMessage({ text: 'hi' });
    await stream.push({ type: 'start' });
    await stream.push({ type: 'start-step' });
    flushSync();
    expect(chat.status).toBe('submitted');
    expect(chat.messages).toHaveLength(1);

    for (const chunk of textChunks('0', 'He', 'llo')) {
      await stream.push(chunk);
      flushSync();
    }
    await stream.push({ type: 'finish' });
    stream.close();
    await sent;
    flushSync();
    stop();

    expect(seen).toEqual([
      'submitted:user:hi',
      'streaming:assistant:',
      'streaming:assistant:He',
      'streaming:assistant:Hello',
      'ready:assistant:Hello',
    ]);
  });

  test('starts a new text part when an id repeats, and a new message per reply', async () => {
    const step = (delta: string) => [
      { type: 'start-step' },
      ...textChunks('0', delta),
      { type: 'finish-step' },
    ];
    const { chat } = setup(
      replyResponse([...step('first'), ...step('second')]),
      replyResponse(step('third')),
    );
    await chat.sendMessage({ text: 'one' });
    await chat.sendMessage({ text: 'two' });

    expect(chat.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(chat.messages[1]!.parts).toEqual([
      { type: 'text', text: 'first', state: 'done' },
      { type: 'text', text: 'second', state: 'done' },
    ]);
    expect(reply(chat).parts).toHaveLength(1);
  });

  test('reports a tool call once its input is complete', async () => {
    const available = {
      type: 'tool-input-available',
      toolCallId: 'a',
      toolName: 'set_theme',
      input: { mode: 'dark' },
    };
    const stream = openResponse();
    const { chat, onToolCall } = setup(stream.response);
    const sent = chat.sendMessage({ text: 'lights off' });

    await stream.push({
      type: 'tool-input-start',
      toolCallId: 'a',
      toolName: 'set_theme',
    });
    await stream.push({
      type: 'tool-input-delta',
      toolCallId: 'a',
      inputTextDelta: '{"mode":',
    });
    expect(chat.status).toBe('streaming');
    expect(reply(chat).parts).toEqual([
      { type: 'tool-set_theme', toolCallId: 'a', state: 'input-streaming' },
    ]);
    expect(onToolCall).not.toHaveBeenCalled();

    await stream.push(available);
    await stream.push({ type: 'finish' });
    stream.close();
    await sent;

    expect(onToolCall).toHaveBeenCalledExactlyOnceWith({ toolCall: available });
    expect(reply(chat).parts).toEqual([
      {
        type: 'tool-set_theme',
        toolCallId: 'a',
        state: 'input-available',
        input: { mode: 'dark' },
      },
    ]);
    expect(chat.status).toBe('ready');
  });

  test('keeps the name of a dynamic tool and skips provider-executed calls', async () => {
    const { chat, onToolCall } = setup(
      replyResponse([
        {
          type: 'tool-input-available',
          toolCallId: 'a',
          toolName: 'search',
          input: 1,
          dynamic: true,
          providerExecuted: true,
        },
      ]),
    );
    await chat.sendMessage({ text: 'go' });

    expect(reply(chat).parts[0]).toMatchObject({
      type: 'dynamic-tool',
      toolName: 'search',
    });
    expect(onToolCall).not.toHaveBeenCalled();
  });

  test('ignores unknown chunk types', async () => {
    const { chat, onError } = setup(
      streamResponse([
        { type: 'reasoning-start', id: 'r' },
        { type: 'something-new' },
        { type: 'finish' },
      ]),
    );
    await chat.sendMessage({ text: 'hi' });

    expect(chat.messages).toHaveLength(1);
    expect(chat.status).toBe('ready');
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('failures', () => {
  test.each([
    [
      'a rejection',
      new Response('{"reason":"busy"}', { status: 503 }),
      '{"reason":"busy"}',
    ],
    ['a missing body', new Response(null), 'The response body is empty.'],
  ])('reports %s', async (_name, response, message) => {
    const { chat, onError } = setup(response);
    await chat.sendMessage({ text: 'hi' });

    expect(onError).toHaveBeenCalledExactlyOnceWith(new Error(message));
    expect(chat.status).toBe('error');
  });

  test.each([
    ['an error chunk', { type: 'error', errorText: 'boom' }, 'boom'],
    ['an unknown text id', { type: 'text-delta', id: '9', delta: 'x' }, '"9"'],
    ['an unknown text end', { type: 'text-end', id: '9' }, '"9"'],
    [
      'an unknown tool output',
      { type: 'tool-output-available', toolCallId: 'z', output: 1 },
      '"z"',
    ],
    [
      'an unknown tool error',
      { type: 'tool-output-error', toolCallId: 'z', errorText: 'x' },
      '"z"',
    ],
    [
      'an unknown tool delta',
      { type: 'tool-input-delta', toolCallId: 'z', inputTextDelta: 'x' },
      '"z"',
    ],
  ])(
    'keeps the partial reply on %s and then recovers',
    async (_name, chunk, message) => {
      const { chat, onError } = setup(
        streamResponse([...textChunks('0', 'partial'), chunk]),
        replyResponse(textChunks('0', 'fine')),
      );
      const statusAtError: string[] = [];
      onError.mockImplementation(() => statusAtError.push(chat.status));

      await chat.sendMessage({ text: 'one' });
      expect(onError.mock.calls[0]![0].message).toContain(message);
      expect(statusAtError).toEqual(['streaming']);
      expect(chat.status).toBe('error');
      expect(reply(chat).parts[0]).toMatchObject({ text: 'partial' });

      await chat.sendMessage({ text: 'two' });
      expect(chat.status).toBe('ready');
      expect(reply(chat).parts[0]).toMatchObject({ text: 'fine' });
    },
  );

  const step = (...chunks: object[]) => [
    { type: 'start-step' },
    ...chunks,
    { type: 'finish-step' },
  ];
  const cutOffStreams: [string, object[]][] = [
    ['ends without finish', textChunks('0', 'partial')],
    ['ends between steps', step(...textChunks('0', 'partial'))],
    [
      'is aborted by the server',
      [...textChunks('0', 'partial'), { type: 'abort' }],
    ],
    [
      'is aborted and still finishes',
      [...textChunks('0', 'partial'), { type: 'abort' }, { type: 'finish' }],
    ],
  ];

  test.each(cutOffStreams)(
    'flags a reply that %s, keeps its text and then recovers',
    async (_name, chunks) => {
      const { chat, onError } = setup(
        streamResponse(chunks),
        replyResponse(textChunks('0', 'fine')),
      );

      await chat.sendMessage({ text: 'one' });
      expect(onError).toHaveBeenCalledExactlyOnceWith(new Error(REPLY_CUT_OFF));
      expect(chat.status).toBe('error');
      expect(reply(chat).parts[0]).toMatchObject({ text: 'partial' });

      await chat.sendMessage({ text: 'two' });
      expect(chat.status).toBe('ready');
      expect(reply(chat).parts[0]).toMatchObject({ text: 'fine' });
      expect(onError).toHaveBeenCalledOnce();
    },
  );

  test.each([
    ['an empty stream', []],
    ['an abort before any text', [{ type: 'start' }, { type: 'abort' }]],
  ])('flags %s', async (_name, chunks) => {
    const { chat, onError } = setup(streamResponse(chunks));
    await chat.sendMessage({ text: 'hi' });

    expect(onError).toHaveBeenCalledExactlyOnceWith(new Error(REPLY_CUT_OFF));
    expect(chat.status).toBe('error');
    expect(chat.messages).toHaveLength(1);
  });

  test('accepts a multi-step tool reply with one finish', async () => {
    const { chat, onError } = setup(
      replyResponse([
        { type: 'start' },
        ...step(
          {
            type: 'tool-input-available',
            toolCallId: 'a',
            toolName: 'query_jared_memory',
            input: { query: 'stack' },
          },
          { type: 'tool-output-available', toolCallId: 'a', output: {} },
        ),
        ...step(...textChunks('0', 'Found it.')),
      ]),
    );
    await chat.sendMessage({ text: 'hi' });

    expect(onError).not.toHaveBeenCalled();
    expect(chat.status).toBe('ready');
  });

  test('reports a network failure', async () => {
    const { chat, fetchMock, onError } = setup();
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await chat.sendMessage({ text: 'hi' });

    expect(onError).toHaveBeenCalledExactlyOnceWith(
      new TypeError('Failed to fetch'),
    );
    expect(chat.status).toBe('error');
  });
});

describe('parity with the AI SDK', () => {
  const call = (toolCallId: string, extra: object = {}) => ({
    type: 'tool-input-available',
    toolCallId,
    toolName: 'query_jared_memory',
    input: { query: 'stack' },
    ...extra,
  });
  const step = (...chunks: object[]) => [
    { type: 'start-step' },
    ...chunks,
    { type: 'finish-step' },
  ];

  const streams: [string, object[]][] = [
    ['text', step(...textChunks('0', 'Hello ', 'there'))],
    [
      'two steps with tools and repeated text ids',
      [
        ...step(
          ...textChunks('0', 'Looking.'),
          {
            type: 'tool-input-start',
            toolCallId: 'a',
            toolName: 'query_jared_memory',
          },
          {
            type: 'tool-input-delta',
            toolCallId: 'a',
            inputTextDelta: '{"query":"stack"}',
          },
          call('a'),
          {
            type: 'tool-output-available',
            toolCallId: 'a',
            output: { facts: [] },
          },
        ),
        ...step(...textChunks('0', 'Found it.')),
      ],
    ],
    [
      'a tool output error',
      [
        ...step(call('a'), {
          type: 'tool-output-error',
          toolCallId: 'a',
          errorText: 'down',
        }),
        ...step(...textChunks('0', 'Sorry.')),
      ],
    ],
    [
      'invalid and dynamic tool input',
      step(
        {
          type: 'tool-input-error',
          toolCallId: 'a',
          toolName: 'set_theme',
          input: { mode: 1 },
          errorText: 'invalid',
        },
        {
          type: 'tool-input-error',
          toolCallId: 'b',
          toolName: 'mystery',
          input: { mode: 1 },
          errorText: 'unknown',
          dynamic: true,
        },
        call('c', { dynamic: true }),
        { type: 'tool-output-available', toolCallId: 'c', output: 2 },
      ),
    ],
    [
      'an output that arrives in a later step',
      [
        ...step(call('a')),
        ...step({
          type: 'tool-output-available',
          toolCallId: 'a',
          output: 3,
        }),
      ],
    ],
  ];

  const comparable = (message: UIMessage) =>
    message.parts
      .filter((part) => part.type !== 'step-start')
      .map((part) => {
        const fields = part as unknown as Record<string, unknown>;
        return Object.fromEntries(
          [
            'type',
            'toolCallId',
            'state',
            'input',
            'output',
            'errorText',
            'text',
          ]
            .filter((field) => fields[field] !== undefined)
            .map((field) => [field, fields[field]]),
        );
      });

  async function readWithSdk(chunks: object[]) {
    const stream = new ReadableStream<UIMessageChunk>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk as UIMessageChunk);
        controller.close();
      },
    });
    let last: UIMessage | undefined;
    for await (const message of readUIMessageStream({ stream })) last = message;
    return last!;
  }

  test.each(streams)('builds the same parts for %s', async (_name, steps) => {
    const chunks = [{ type: 'start' }, ...steps, { type: 'finish' }];
    const { chat, onError } = setup(streamResponse(chunks));
    await chat.sendMessage({ text: 'hi' });

    expect(onError).not.toHaveBeenCalled();
    expect(comparable(reply(chat))).toEqual(
      comparable(await readWithSdk(chunks)),
    );
  });
});
