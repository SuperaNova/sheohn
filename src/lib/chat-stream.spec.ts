import { describe, expect, test, vi } from 'vitest';
import { readChatStream } from './chat-stream';

const encoder = new TextEncoder();

function streamOf(...pieces: (string | Uint8Array)[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) {
        controller.enqueue(
          typeof piece === 'string' ? encoder.encode(piece) : piece,
        );
      }
      controller.close();
    },
  });
}

async function readAll(stream: ReadableStream<Uint8Array>) {
  const chunks = [];
  for await (const chunk of readChatStream(stream)) chunks.push(chunk);
  return chunks;
}

const start = 'data: {"type":"start"}';

describe('readChatStream', () => {
  test.each(['\n', '\r\n'])('reads events delimited by %j', async (newline) => {
    const body = [start, '', 'data: {"type":"finish"}', '', ''].join(newline);
    expect(await readAll(streamOf(body))).toEqual([
      { type: 'start' },
      { type: 'finish' },
    ]);
  });

  test('gives the same result however the bytes are split', async () => {
    const bytes = encoder.encode(
      ': ping\r\n\r\n' +
        `${start}\r\n\r\n` +
        'data: {"type":"text-delta","id":"0",\r\ndata: "delta":"hi 👋 é"}\r\n\r\n' +
        'data: [DONE]\r\n\r\n',
    );
    const expected = [
      { type: 'start' },
      { type: 'text-delta', id: '0', delta: 'hi 👋 é' },
    ];

    for (let offset = 0; offset <= bytes.length; offset++) {
      const split = streamOf(bytes.slice(0, offset), bytes.slice(offset));
      expect(await readAll(split), `split at ${offset}`).toEqual(expected);
    }
    const single = streamOf(
      ...Array.from(bytes, (byte) => Uint8Array.of(byte)),
    );
    expect(await readAll(single)).toEqual(expected);
  });

  test('ignores comments, other fields and [DONE]', async () => {
    const body = `: keep-alive\n\nevent: message\nid: 1\nretry: 5\n${start}\n\ndata: [DONE]\n\n`;
    expect(await readAll(streamOf(body))).toEqual([{ type: 'start' }]);
  });

  test('accepts data without a space after the colon', async () => {
    expect(await readAll(streamOf('data:{"type":"start"}\n\n'))).toEqual([
      { type: 'start' },
    ]);
  });

  test('discards an unterminated trailing event', async () => {
    const body = `${start}\n\ndata: {"type":"finish"}\n`;
    expect(await readAll(streamOf(body))).toEqual([{ type: 'start' }]);
  });

  test.each([
    ['the consumer stops early', `${start}\n\n${start}\n\n`],
    ['the JSON is malformed', 'data: {oops\n\n'],
  ])('cancels the stream when %s', async (_name, body) => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(body));
      },
      cancel,
    });

    const read = async () => {
      for await (const chunk of readChatStream(stream)) {
        if (chunk.type === 'start') break;
      }
    };
    if (body.includes('oops'))
      await expect(read()).rejects.toThrow(SyntaxError);
    else await read();

    expect(cancel).toHaveBeenCalledOnce();
    expect(stream.locked).toBe(false);
  });
});
