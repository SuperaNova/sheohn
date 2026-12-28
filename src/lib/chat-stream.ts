import type { UIMessageChunk } from 'ai';

/** Parses the server-sent events of a UI message stream. */
export async function* readChatStream(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<UIMessageChunk> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  let dataLines: string[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      const lines = (buffered + decoder.decode(value, { stream: true })).split(
        '\n',
      );
      // The last piece has no newline yet.
      buffered = lines.pop() ?? '';
      for (const rawLine of lines) {
        const line = rawLine.replace(/\r$/, '');
        if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).replace(/^ /, ''));
        } else if (line === '' && dataLines.length > 0) {
          const data = dataLines.join('\n');
          dataLines = [];
          if (data !== '[DONE]') yield JSON.parse(data) as UIMessageChunk;
        }
      }
    }
  } finally {
    // Not awaited: an already errored stream rejects, and the original error must win.
    reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
