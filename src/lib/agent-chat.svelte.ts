import type { UIMessage, UIMessageChunk } from 'ai';
import { SvelteMap } from 'svelte/reactivity';
import type { REPLY_CUT_OFF } from './chat-guard';
import { recentTextHistory } from './chat-history';
import { readChatStream } from './chat-stream';

export type AgentToolCall = Extract<
  UIMessageChunk,
  { type: 'tool-input-available' }
>;

export interface AgentChatOptions {
  onToolCall: (event: { toolCall: AgentToolCall }) => void;
  onError: (error: Error) => void;
}

export type AgentChatStatus = 'ready' | 'submitted' | 'streaming' | 'error';

type MessagePart = UIMessage['parts'][number];
type TextPart = Extract<MessagePart, { type: 'text' }>;

interface ToolPart {
  type: `tool-${string}` | 'dynamic-tool';
  toolName?: string;
  toolCallId: string;
  state:
    'input-streaming' | 'input-available' | 'output-available' | 'output-error';
  input?: unknown;
  output?: unknown;
  errorText?: string;
}

// Typed against chat-guard, not imported, to keep that module out of this chunk's imports.
const CUT_OFF: typeof REPLY_CUT_OFF = 'reply-cut-off';

export class AgentChat {
  messages = $state<UIMessage[]>([]);
  status = $state<AgentChatStatus>('ready');
  #messageCount = 0;
  readonly #options: AgentChatOptions;

  constructor(options: AgentChatOptions) {
    this.#options = options;
  }

  async sendMessage({ text }: { text: string }): Promise<void> {
    this.messages.push({
      id: this.#nextId(),
      role: 'user',
      parts: [{ type: 'text', text }],
    });
    this.status = 'submitted';
    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: recentTextHistory(this.messages),
        }),
      });
      // The body of a rejection carries the reason the deck shows.
      if (!response.ok) throw new Error(await response.text());
      if (!response.body) throw new Error('The response body is empty.');
      await this.#readReply(response.body);
      this.status = 'ready';
    } catch (error) {
      this.#options.onError(
        error instanceof Error ? error : new Error(String(error)),
      );
      this.status = 'error';
    }
  }

  #nextId(): string {
    this.#messageCount += 1;
    return `message-${this.#messageCount}`;
  }

  async #readReply(body: ReadableStream<Uint8Array>): Promise<void> {
    let reply: UIMessage | undefined;
    let finished = false;
    // Text ids repeat across steps, so both lookups are scoped to the current step.
    const openTextParts = new SvelteMap<string, TextPart>();
    const stepToolParts = new SvelteMap<string, ToolPart>();

    // Returns the stored proxy: writes to the object passed in would not update the UI.
    const appendPart = <Part extends TextPart | ToolPart>(part: Part): Part => {
      if (!reply) {
        this.messages.push({
          id: this.#nextId(),
          role: 'assistant',
          parts: [],
        });
        reply = this.messages[this.messages.length - 1]!;
        this.status = 'streaming';
      }
      reply.parts.push(part as MessagePart);
      return reply.parts[reply.parts.length - 1] as Part;
    };

    const openTextPart = (id: string): TextPart => {
      const part = openTextParts.get(id);
      if (!part) throw new Error(`No open text part with id "${id}".`);
      return part;
    };

    const findToolPart = (toolCallId: string): ToolPart => {
      const part = reply?.parts.findLast(
        (candidate) =>
          'toolCallId' in candidate && candidate.toolCallId === toolCallId,
      );
      if (!part) throw new Error(`No tool call with id "${toolCallId}".`);
      return part as ToolPart;
    };

    const stepToolPart = (chunk: {
      toolCallId: string;
      toolName: string;
      dynamic?: boolean;
    }): ToolPart => {
      let part = stepToolParts.get(chunk.toolCallId);
      if (!part) {
        part = appendPart<ToolPart>({
          ...(chunk.dynamic
            ? { type: 'dynamic-tool', toolName: chunk.toolName }
            : { type: `tool-${chunk.toolName}` }),
          toolCallId: chunk.toolCallId,
          state: 'input-streaming',
        });
        stepToolParts.set(chunk.toolCallId, part);
      }
      return part;
    };

    for await (const chunk of readChatStream(body)) {
      switch (chunk.type) {
        case 'start-step':
          stepToolParts.clear();
          break;
        case 'finish-step':
          openTextParts.clear();
          break;
        case 'text-start':
          openTextParts.set(
            chunk.id,
            appendPart<TextPart>({
              type: 'text',
              text: '',
              state: 'streaming',
            }),
          );
          break;
        case 'text-delta':
          openTextPart(chunk.id).text += chunk.delta;
          break;
        case 'text-end':
          openTextPart(chunk.id).state = 'done';
          openTextParts.delete(chunk.id);
          break;
        case 'tool-input-start':
          stepToolPart(chunk).state = 'input-streaming';
          break;
        case 'tool-input-delta':
          findToolPart(chunk.toolCallId);
          break;
        case 'tool-input-available': {
          const part = stepToolPart(chunk);
          part.state = 'input-available';
          part.input = chunk.input;
          if (!chunk.providerExecuted) {
            this.#options.onToolCall({ toolCall: chunk });
          }
          break;
        }
        case 'tool-input-error': {
          const part = stepToolPart(chunk);
          part.state = 'output-error';
          // As in the SDK, only a dynamic tool keeps input that failed validation.
          part.input = part.type === 'dynamic-tool' ? chunk.input : undefined;
          part.errorText = chunk.errorText;
          break;
        }
        case 'tool-output-available': {
          const part = findToolPart(chunk.toolCallId);
          part.state = 'output-available';
          part.output = chunk.output;
          part.errorText = undefined;
          break;
        }
        case 'tool-output-error': {
          const part = findToolPart(chunk.toolCallId);
          part.state = 'output-error';
          part.output = undefined;
          part.errorText = chunk.errorText;
          break;
        }
        case 'error':
          throw new Error(chunk.errorText);
        case 'finish':
          finished = true;
          break;
        case 'abort':
          throw new Error(CUT_OFF);
      }
    }
    // The server ends every complete reply with `finish`.
    if (!finished) throw new Error(CUT_OFF);
  }
}
