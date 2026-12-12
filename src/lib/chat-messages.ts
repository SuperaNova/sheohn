import type { UIMessage } from 'ai';

export interface IncomingChatMessage {
  id?: string;
  role: 'user' | 'assistant';
  content?: string;
  parts?: { type: string; text?: string }[];
}

// Keeps only text from the client-supplied history. The client resends tool calls,
// files and provider metadata too, and none of those may reach the model from a caller:
// file parts make the server fetch arbitrary URLs, and resent tool outputs could be forged.
export function toTextOnlyMessages(
  messages: readonly IncomingChatMessage[],
): UIMessage[] {
  const result: UIMessage[] = [];
  messages.forEach((message, index) => {
    const texts = message.parts
      ? message.parts.flatMap((part) =>
          part.type === 'text' && typeof part.text === 'string' && part.text
            ? [part.text]
            : [],
        )
      : message.content
        ? [message.content]
        : [];
    if (texts.length === 0) return;
    result.push({
      id: message.id ?? `msg-${index}`,
      role: message.role,
      parts: texts.map((text) => ({ type: 'text', text })),
    });
  });
  return result;
}
