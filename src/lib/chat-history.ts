import type { UIMessage } from 'ai';

export const CHAT_MAX_MESSAGES = 24;
export const CHAT_MAX_TEXT_LENGTH = 4000;
// Hard cap on the raw request body — a cheap DoS guard so a caller can't
// inflate the LLM context (and the bill) with a giant payload.
export const CHAT_MAX_BODY_BYTES = 32_000;

function cutText(text: string): string {
  if (text.length <= CHAT_MAX_TEXT_LENGTH) return text;
  // A trailing high surrogate has lost its other half to the cut.
  return text.slice(0, CHAT_MAX_TEXT_LENGTH).replace(/[\uD800-\uDBFF]$/, '');
}

// The newest text of a conversation that the chat endpoint will accept.
export function recentTextHistory(messages: UIMessage[]): UIMessage[] {
  // The server keeps only text, so tool parts would just count against its body cap.
  const history = messages.flatMap(({ id, role, parts }) => {
    const textParts = parts.flatMap((part) =>
      part.type === 'text' && part.text
        ? [{ type: 'text' as const, text: cutText(part.text) }]
        : [],
    );
    return textParts.length > 0 ? [{ id, role, parts: textParts }] : [];
  });

  const recent = history.slice(-CHAT_MAX_MESSAGES);
  while (
    recent.length > 1 &&
    (recent[0]!.role === 'assistant' ||
      new Blob([JSON.stringify({ messages: recent })]).size >
        CHAT_MAX_BODY_BYTES)
  ) {
    recent.shift();
  }
  return recent;
}
