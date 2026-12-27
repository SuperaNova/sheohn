import { streamText, tool, stepCountIs, convertToModelMessages } from 'ai';
import { waitUntil } from '@vercel/functions';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { z } from 'zod';
import type { APIRoute } from 'astro';
import { getCollection, getEntry } from 'astro:content';
import {
  createRateLimiter,
  readKillSwitch,
  safeLimit,
} from '../../lib/ratelimit';
import { createMemoryLimiter } from '../../lib/memory-limit';
import {
  CHAT_DAILY_BUDGET,
  CHAT_GLOBAL_PER_MINUTE,
  CHAT_IP_DAILY_BUDGET,
  CHAT_IP_PER_MINUTE,
  decideChatAdmission,
  decideChatEntry,
  isLoopbackAddress,
  type ChatAdmission,
} from '../../lib/chat-guard';
import { SYSTEM_PROMPT } from '../../lib/prompts';
import { personalInfo } from '../../data/personalInfo';
import { siteNotice } from '../../data/site-notice';
import { freshnessNote } from '../../lib/stale-notice';
import type { RagQueryResult } from '../../lib/rag';
import { searchFacts } from '../../lib/rag-search';
import {
  recordAgentCacheEvent,
  recordAgentModelFallback,
  recordAgentRequest,
  recordAgentTurn,
  recordGuardrailTrip,
} from '../../lib/agent-redis';
import { isDeclaredBodyTooLarge } from '../../lib/body-limit';
import {
  hasMimeType,
  isCrossSiteRequest,
  rateLimitIdentity,
  readBodyCapped,
} from '../../lib/request-guard';
import { toTextOnlyMessages } from '../../lib/chat-messages';
import { createOutputGuard } from '../../lib/output-guard';
import { collectToolNames } from '../../lib/agent-metrics';
import {
  CHAT_MODEL_FALLBACK,
  CHAT_MODEL_PRIMARY,
  FIRST_CHUNK_TIMEOUT_MS,
} from '../../lib/chat-model';
import { withModelFallbacks } from '../../lib/model-fallback';

/**
 * AI Chatbot API Endpoint (/api/chat)
 *
 * This endpoint processes messages from the frontend CommandDeck, runs them through
 * Google Gemini via the Vercel AI SDK, and streams the text and tool-calls back.
 *
 * Architecture Flow:
 * 1. Entry: kill switch and in-memory per-IP limit, before the body is read.
 * 2. Validation and admission: strict Zod parsing, then the Redis per-IP daily cap and the
 *    shared model-call limits.
 * 3. LLM Invocation: Sends context, user messages, and tool definitions to Gemini.
 * 4. RAG Integration: One of the tools (`query_jared_memory`) queries an Upstash Vector DB
 *    to retrieve personal facts, injecting them into the LLM context.
 *
 * To add new capabilities (e.g., "play a sound"), add a new tool to the `tools` object below
 * and update `src/lib/prompts.ts` so the LLM knows when to use it.
 */
export const prerender = false;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const CHAT_MAX_STEPS = 3;
const MEMORY_SEARCHES_PER_REQUEST = 2;

const ipLimiter = createMemoryLimiter(CHAT_IP_PER_MINUTE, MINUTE_MS);
const ipDailyRatelimit = createRateLimiter(
  'ratelimit_chat_ip_daily',
  CHAT_IP_DAILY_BUDGET,
  '1 d',
  'fixed',
);
const globalRatelimit = createRateLimiter(
  'ratelimit_chat_calls',
  CHAT_GLOBAL_PER_MINUTE,
  '1 m',
);
// Sliding: Gemini's quota day resets at midnight Pacific, so a UTC-aligned fixed window
// would let one Gemini day spend two budgets.
const dailyRatelimit = createRateLimiter(
  'ratelimit_chat_calls_daily',
  CHAT_DAILY_BUDGET,
  '1 d',
);

// Used only while Redis is erroring.
const ipDailyBackup = createMemoryLimiter(CHAT_IP_DAILY_BUDGET, DAY_MS);
const globalBackup = createMemoryLimiter(CHAT_GLOBAL_PER_MINUTE, MINUTE_MS);
const dailyBackup = createMemoryLimiter(CHAT_DAILY_BUDGET, DAY_MS);
// Caps the Redis writes that rejected requests can cause.
const rejectionTelemetry = createMemoryLimiter(30, HOUR_MS);

// Explicitly pass the API key; Astro SSR may not expose process.env to the SDK auto-detector
const google = createGoogleGenerativeAI({
  apiKey:
    import.meta.env.GOOGLE_GENERATIVE_AI_API_KEY ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY,
});

// Parts stay loose so the client's resent tool history still validates; only text
// survives toTextOnlyMessages. Roles exclude `system` so a caller can't override SYSTEM_PROMPT.
const ChatPartSchema = z.looseObject({
  type: z.string().max(64),
  text: z.string().max(4000).optional(),
});

const ChatMessageSchema = z.object({
  id: z.string().max(100).optional(),
  role: z.enum(['user', 'assistant']),
  content: z.string().max(4000).optional(),
  parts: z.array(ChatPartSchema).max(64).optional(),
});

const ChatBodySchema = z.object({
  messages: z.array(ChatMessageSchema).min(1).max(24),
});

// Hard cap on the raw request body — a cheap DoS guard so a caller can't
// inflate the LLM context (and the bill) with a giant payload.
const MAX_BODY_BYTES = 32_000;

let reviewedOnPromise: Promise<string> | undefined;

async function loadReviewedOn(): Promise<string> {
  const entry = await getEntry('now', 'index');
  if (!entry) throw new Error('Missing now content');
  return entry.data.updated;
}

function badRequest(): Response {
  return new Response('Bad Request', { status: 400 });
}

const limitGlobalCall = () =>
  safeLimit(globalRatelimit, 'global', globalBackup);
const limitDailyCall = () => safeLimit(dailyRatelimit, 'global', dailyBackup);

function rejectChat(
  admission: Extract<ChatAdmission, { admit: false }>,
): Response {
  // waitUntil keeps telemetry alive past the response without blocking it.
  if (rejectionTelemetry.limit('rejected').success) {
    waitUntil(recordAgentRequest(admission.reason));
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (admission.retryAfterSeconds !== undefined) {
    headers['Retry-After'] = admission.retryAfterSeconds.toString();
  }
  if (admission.ipLimit) {
    const { limit, reset, remaining } = admission.ipLimit;
    headers['X-RateLimit-Limit'] = limit.toString();
    headers['X-RateLimit-Remaining'] = remaining.toString();
    headers['X-RateLimit-Reset'] = reset.toString();
  }
  return new Response(
    JSON.stringify({
      reason: admission.reason,
      retryAfterSeconds: admission.retryAfterSeconds,
    }),
    { status: admission.status, headers },
  );
}

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const startedAt = Date.now();

  if (!hasMimeType(request.headers.get('content-type'), ['application/json'])) {
    return new Response('Unsupported Media Type', { status: 415 });
  }

  if (
    isCrossSiteRequest(
      {
        origin: request.headers.get('origin'),
        secFetchSite: request.headers.get('sec-fetch-site'),
      },
      request.url,
      import.meta.env.DEV,
    )
  ) {
    return new Response('Forbidden', { status: 403 });
  }

  if (
    isDeclaredBodyTooLarge(
      request.headers.get('content-length'),
      MAX_BODY_BYTES,
    )
  ) {
    return new Response('Payload Too Large', { status: 413 });
  }

  // Trust only the platform-derived client address; x-forwarded-for is client-spoofable.
  // Without one, production requests share a single bucket rather than skipping limits.
  const ip = clientAddress || (import.meta.env.DEV ? '127.0.0.1' : 'unknown');
  const ipIdentity = rateLimitIdentity(ip);
  const entry = await decideChatEntry({
    readKillSwitch,
    limitIp: async () => ipLimiter.limit(ipIdentity),
  });
  if (!entry.admit) return rejectChat(entry);

  // Parsed before admission so malformed requests can't spend the shared budgets.
  const raw = await readBodyCapped(request, MAX_BODY_BYTES);
  if (raw === null) {
    return new Response('Payload Too Large', { status: 413 });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return badRequest();
  }
  const parsed = ChatBodySchema.safeParse(payload);
  if (!parsed.success) return badRequest();

  const uiMessages = toTextOnlyMessages(parsed.data.messages);
  if (uiMessages.length === 0) return badRequest();
  let messages: Awaited<ReturnType<typeof convertToModelMessages>>;
  try {
    messages = await convertToModelMessages(uiMessages);
  } catch {
    return badRequest();
  }

  const admission = await decideChatAdmission({
    limitIpDaily:
      import.meta.env.DEV && isLoopbackAddress(ip)
        ? async () => null
        : () => safeLimit(ipDailyRatelimit, ipIdentity, ipDailyBackup),
    limitGlobal: limitGlobalCall,
    limitDaily: limitDailyCall,
  });
  if (!admission.admit) return rejectChat(admission);
  waitUntil(recordAgentRequest());

  // Pull live case-study slugs so the agent can open the right project page.
  const projectEntries = await getCollection('projects');
  const caseStudies = projectEntries
    .sort((a, b) => a.data.order - b.data.order)
    .map((p) => ({
      slug: p.id,
      title: p.data.title,
      summary: p.data.summary,
    }));
  const caseStudyContext = `\n\nAVAILABLE CASE STUDIES — to open a project's full page, call open_case_study with the EXACT slug:\n${caseStudies
    .map((c) => `- ${c.title} (slug: "${c.slug}") — ${c.summary}`)
    .join('\n')}`;

  const resumeContext = `\n\nJARED'S RESUME URL: ${personalInfo.resumeUrl}`;
  reviewedOnPromise ??= loadReviewedOn().catch((e: unknown) => {
    reviewedOnPromise = undefined;
    throw e;
  });
  const reviewedOn = await reviewedOnPromise;
  const freshnessContext = `\n\n${freshnessNote(reviewedOn, new Date(), siteNotice.staleAfterMonths)}`;

  let modelCalls = 0;
  let memorySearches = 0;

  const result = streamText({
    model: withModelFallbacks(
      [google(CHAT_MODEL_PRIMARY), google(CHAT_MODEL_FALLBACK)],
      {
        firstChunkTimeoutMs: FIRST_CHUNK_TIMEOUT_MS,
        onFallback: (toModelId) =>
          waitUntil(recordAgentModelFallback(toModelId)),
        onModelCall: () => {
          modelCalls += 1;
          // Admission paid for the first call. Later ones are only counted, so an
          // answer in progress is never cut off.
          if (modelCalls === 1) return;
          waitUntil(limitGlobalCall());
          waitUntil(limitDailyCall());
        },
      },
    ),
    system: SYSTEM_PROMPT + caseStudyContext + resumeContext + freshnessContext,
    messages,
    stopWhen: stepCountIs(CHAT_MAX_STEPS),
    // The last step may not call tools, so a turn always ends in text.
    prepareStep: ({ stepNumber }) =>
      stepNumber === CHAT_MAX_STEPS - 1 ? { toolChoice: 'none' } : undefined,
    // The fallback chain already retries across models; SDK retries would multiply quota use.
    maxRetries: 0,
    maxOutputTokens: 1024,
    providerOptions: {
      google: {
        safetySettings: [
          {
            category: 'HARM_CATEGORY_HARASSMENT',
            threshold: 'BLOCK_LOW_AND_ABOVE',
          },
          {
            category: 'HARM_CATEGORY_HATE_SPEECH',
            threshold: 'BLOCK_LOW_AND_ABOVE',
          },
          {
            category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT',
            threshold: 'BLOCK_LOW_AND_ABOVE',
          },
          {
            category: 'HARM_CATEGORY_DANGEROUS_CONTENT',
            threshold: 'BLOCK_LOW_AND_ABOVE',
          },
        ],
      },
    },
    experimental_transform: () =>
      createOutputGuard((kind) => waitUntil(recordGuardrailTrip(kind))),
    // Bounds the whole multi-step tool loop so a hung model call can't hang
    // the request indefinitely.
    timeout: { totalMs: 25_000 },
    onFinish: ({ steps }) => {
      waitUntil(
        recordAgentTurn({
          durationMs: Date.now() - startedAt,
          toolNames: collectToolNames(steps),
        }),
      );
    },
    // Cancels the Gemini stream and tool loop the moment the client
    // disconnects, instead of letting the request keep running unattended.
    abortSignal: request.signal,
    tools: {
      open_case_study: tool({
        description:
          "Open the full case-study page for one of Jared's projects. Use when the visitor wants to see, read, or dive into a specific project. Pass the exact slug from the case study list in the system prompt.",
        inputSchema: z.object({
          slug: z
            .string()
            .max(60)
            .describe('The exact case-study slug, e.g. "animo"'),
        }),
        execute: async ({ slug }) => {
          const match = caseStudies.find((c) => c.slug === slug);
          return match
            ? { status: 'opening', slug, title: match.title }
            : {
                status: 'not_found',
                slug,
                available: caseStudies.map((c) => c.slug),
              };
        },
      }),
      open_resume: tool({
        description:
          "Open Jared's resume (CV) PDF in a new tab. Call this whenever the user asks to see his resume. CRITICAL: You MUST also output a clickable markdown link to his resume in your text response just in case their browser blocks the popup. Format it EXACTLY like this: [Click here to view resume](URL_FROM_SYSTEM_CONTEXT) — NEVER output the raw naked URL string.",
        inputSchema: z.object({}),
        execute: async () => {
          return { status: 'opening_resume', url: personalInfo.resumeUrl };
        },
      }),
      focus_section: tool({
        description:
          'Pan the website to a section and spotlight it for the visitor (dims everything else). Call this to physically direct attention BEFORE answering — e.g. when introducing Jared (about), discussing his skills (stack), his work (projects), or how to reach him (contact). Use sparingly: one section per turn.',
        inputSchema: z.object({
          section: z
            .enum(['hero', 'about', 'stack', 'projects', 'contact'])
            .describe(
              'hero = intro, about = bio + experience, stack = tech skills, projects = work, contact = get in touch',
            ),
        }),
        execute: async ({ section }) => {
          return { status: 'focused', section };
        },
      }),
      set_theme: tool({
        description:
          'Switch the site between light and dark mode. Use when the visitor asks to change the theme ("dark mode", "lights off", "make it brighter").',
        inputSchema: z.object({
          mode: z
            .enum(['light', 'dark'])
            .describe('The theme to switch the site to.'),
        }),
        execute: async ({ mode }) => {
          return { status: 'theme_set', mode };
        },
      }),
      trigger_ui_state: tool({
        description:
          'Highlight specific project cards when the user asks about a particular technology.',
        inputSchema: z.object({
          focus: z
            .string()
            .max(60)
            .describe(
              'The technology or project to focus on, e.g., "React", "AI", "PostgreSQL"',
            ),
        }),
        execute: async ({ focus }) => {
          return { status: 'triggered', focus };
        },
      }),
      query_jared_memory: tool({
        description:
          "Search Jared's long-term memory vector database for localized facts about his work, skills, and background. Returned facts carry a relevance score — ground your answer in the fact text, don't repeat the raw score to the visitor.",
        inputSchema: z.object({
          query: z
            .string()
            .max(500)
            .describe("The search query to match against Jared's facts."),
        }),
        execute: async ({ query }): Promise<RagQueryResult> => {
          memorySearches += 1;
          if (memorySearches > MEMORY_SEARCHES_PER_REQUEST) {
            return {
              query,
              facts: [],
              filteredOut: [],
              note: 'Search limit reached. Answer from the facts already returned.',
            };
          }
          return searchFacts(query, {
            onCacheEvent: (kind) => waitUntil(recordAgentCacheEvent(kind)),
          });
        },
      }),
    },
  });

  return result.toUIMessageStreamResponse();
};
