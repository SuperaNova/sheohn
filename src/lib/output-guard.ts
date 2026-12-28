// Output-side guardrails for /api/chat: filters leaked secrets and phone numbers out of the
// assistant text stream and supplies the fallback shown when Gemini blocks a reply.
import type { TextStreamPart, ToolSet } from 'ai';
import { personalInfo } from '../data/personalInfo';
import { PH_MOBILE_PATTERN } from './phone-pattern';
import { PROMPT_CANARY } from './prompts';

export type GuardrailTripKind = 'safety' | 'output-filter';

export const GUARDRAIL_FALLBACK_TEXT = `That's outside what I can help with. Ask me about Jared's projects, stack, or background, or reach out at ${personalInfo.email} or on LinkedIn.`;

const FALLBACK_PART_ID = 'guardrail-fallback';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const LEAK_SOURCES: readonly RegExp[] = [
  new RegExp(escapeRegExp(PROMPT_CANARY)),
  // Google API key
  /AIza[0-9A-Za-z_-]{35}/,
  // Resend API key
  /\bre_[A-Za-z0-9_]{20,}/,
  // Authorization header value
  /\bBearer\s{1,2}[A-Za-z0-9._~+/=-]{20,}/i,
  // Assigned secrets, e.g. UPSTASH_REDIS_REST_TOKEN="..."
  /(?:token|secret|api[_-]?key|password)\s{0,2}[:=]\s{0,2}["']?[A-Za-z0-9+/_-]{24,}/i,
];

// Global copies, so a search can start past the context that lookbehinds read.
const searchable = (pattern: RegExp) =>
  new RegExp(pattern.source, `${pattern.flags}g`);
const PHONE_SEARCH = searchable(PH_MOBILE_PATTERN);
const LEAK_PATTERNS = [...LEAK_SOURCES.map(searchable), PHONE_SEARCH];

// Longest shortest-possible match minus one; keeps the held-back tail short
// while guaranteeing a match split across deltas is still seen whole.
const HELD_TAIL_CHARS = 40;
// Emitted characters kept for the lookbehinds.
const CONTEXT_CHARS = 2;

// Until the text is complete, a phone match at its end may be the start of a longer token.
function findEarliestLeak(
  text: string,
  from: number,
  complete: boolean,
): number {
  let earliest = -1;
  for (const pattern of LEAK_PATTERNS) {
    pattern.lastIndex = from;
    const match = pattern.exec(text);
    if (!match) continue;
    const atEnd = match.index + match[0].length === text.length;
    if (!complete && atEnd && pattern === PHONE_SEARCH) continue;
    if (earliest === -1 || match.index < earliest) earliest = match.index;
  }
  return earliest;
}

interface TextPartState {
  context: string;
  heldTail: string;
  tripped: boolean;
}

/**
 * Scans assistant text deltas for leaked secrets, replacing the offending text
 * with the fallback, and appends the fallback when a step ends content-filtered,
 * since any text sent before that stops mid-sentence. Tool and other parts pass through untouched.
 */
export function createOutputGuard<TOOLS extends ToolSet>(
  onTrip: (kind: GuardrailTripKind) => void,
): TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>> {
  const textParts = new Map<string, TextPartState>();
  let stepEmittedText = false;
  let stepSentFallback = false;

  // The held tail as it should be sent once no more text is coming.
  function finalTail({ context, heldTail }: TextPartState): string {
    const found = findEarliestLeak(context + heldTail, context.length, true);
    if (found === -1) return heldTail;
    onTrip('output-filter');
    stepSentFallback = true;
    return heldTail.slice(0, found - context.length) + GUARDRAIL_FALLBACK_TEXT;
  }

  return new TransformStream({
    transform(part, controller) {
      switch (part.type) {
        case 'start-step':
          stepEmittedText = false;
          stepSentFallback = false;
          controller.enqueue(part);
          return;

        case 'text-start':
          textParts.set(part.id, {
            context: '',
            heldTail: '',
            tripped: false,
          });
          controller.enqueue(part);
          return;

        case 'text-delta': {
          const state = textParts.get(part.id);
          if (!state) {
            controller.enqueue(part);
            return;
          }
          if (state.tripped) return;

          const buffer = state.heldTail + part.text;
          const { context } = state;
          const found = findEarliestLeak(
            context + buffer,
            context.length,
            false,
          );
          const leakIndex = found === -1 ? -1 : found - context.length;

          if (leakIndex !== -1) {
            state.tripped = true;
            state.heldTail = '';
            if (leakIndex > 0) {
              controller.enqueue({
                ...part,
                text: buffer.slice(0, leakIndex),
              });
            }
            controller.enqueue({ ...part, text: GUARDRAIL_FALLBACK_TEXT });
            stepSentFallback = true;
            onTrip('output-filter');
            return;
          }

          const safeLength = Math.max(0, buffer.length - HELD_TAIL_CHARS);
          state.heldTail = buffer.slice(safeLength);
          state.context = (context + buffer.slice(0, safeLength)).slice(
            -CONTEXT_CHARS,
          );
          if (safeLength > 0) {
            stepEmittedText = true;
            controller.enqueue({ ...part, text: buffer.slice(0, safeLength) });
          }
          return;
        }

        case 'text-end': {
          const state = textParts.get(part.id);
          textParts.delete(part.id);
          if (state && !state.tripped && state.heldTail) {
            stepEmittedText = true;
            controller.enqueue({
              type: 'text-delta',
              id: part.id,
              text: finalTail(state),
            });
          }
          controller.enqueue(part);
          return;
        }

        case 'finish-step':
          if (part.finishReason === 'content-filter') {
            onTrip('safety');
            if (!stepSentFallback) {
              controller.enqueue({ type: 'text-start', id: FALLBACK_PART_ID });
              controller.enqueue({
                type: 'text-delta',
                id: FALLBACK_PART_ID,
                text: `${stepEmittedText ? '… ' : ''}${GUARDRAIL_FALLBACK_TEXT}`,
              });
              controller.enqueue({ type: 'text-end', id: FALLBACK_PART_ID });
            }
          }
          controller.enqueue(part);
          return;

        default:
          controller.enqueue(part);
      }
    },
    // A stream that ends without text-end would otherwise drop the held tail.
    flush(controller) {
      for (const [id, state] of textParts) {
        if (!state.tripped && state.heldTail) {
          controller.enqueue({
            type: 'text-delta',
            id,
            text: finalTail(state),
          });
        }
      }
      textParts.clear();
    },
  });
}
