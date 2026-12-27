import { waitUntil } from '@vercel/functions';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { createRateLimiter, readKillSwitch, safeLimit } from '../lib/ratelimit';
import { createMemoryLimiter } from '../lib/memory-limit';
import { MCP_MAX_BODY_BYTES, decideMcpAdmission } from '../lib/mcp-guard';
import { createMcpServer } from '../lib/mcp-tools';
import { isFactsCached, searchFacts } from '../lib/rag-search';
import { recordMcpToolCall } from '../lib/agent-redis';
import { rateLimitIdentity, readBodyCapped } from '../lib/request-guard';

/**
 * Public read-only MCP server (/mcp). Stateless Streamable HTTP: a fresh server and
 * transport per request, JSON responses only. Tools live in src/lib/mcp-tools.ts.
 */
export const prerender = false;

// The in-memory burst check runs first, so a flood costs no Redis commands.
const ipBurstLimiter = createMemoryLimiter(30, 60_000);
const ipDailyRatelimit = createRateLimiter(
  'ratelimit_mcp_daily',
  500,
  '1 d',
  'fixed',
);
// Each search cache miss costs a Gemini embedding call, so search gets its own budgets.
const searchIpRatelimit = createRateLimiter('ratelimit_mcp_search', 10, '1 m');
const searchDailyRatelimit = createRateLimiter(
  'ratelimit_mcp_search_daily',
  300,
  '1 d',
  'fixed',
);

function jsonResponse(
  body: unknown,
  status: number,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

export const POST: APIRoute = async ({ request, clientAddress }) => {
  // Trust only the platform-derived client address; x-forwarded-for is client-spoofable.
  const ip = rateLimitIdentity(
    clientAddress || (import.meta.env.DEV ? '127.0.0.1' : 'unknown'),
  );
  const admission = await decideMcpAdmission(
    {
      origin: request.headers.get('origin'),
      contentType: request.headers.get('content-type'),
      contentLength: request.headers.get('content-length'),
    },
    {
      isDev: import.meta.env.DEV,
      limitIp: async () => {
        const burst = ipBurstLimiter.limit(ip);
        return burst.success
          ? safeLimit(ipDailyRatelimit, `ratelimit_mcp_${ip}`)
          : burst;
      },
      readKillSwitch,
      readBody: () => readBodyCapped(request, MCP_MAX_BODY_BYTES),
    },
  );

  if (!admission.admit) {
    const headers: Record<string, string> = {};
    if (admission.retryAfterSeconds !== undefined) {
      headers['Retry-After'] = admission.retryAfterSeconds.toString();
    }
    return jsonResponse(
      {
        reason: admission.reason,
        retryAfterSeconds: admission.retryAfterSeconds,
      },
      admission.status,
      headers,
    );
  }

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(admission.body);
  } catch {
    return jsonResponse(
      {
        jsonrpc: '2.0',
        error: { code: -32700, message: 'Parse error' },
        id: null,
      },
      400,
    );
  }

  // The SDK accepts JSON-RPC batches of up to 100 calls, which would multiply every
  // per-request limit; this server takes one call per request.
  if (Array.isArray(parsedBody)) {
    return jsonResponse(
      {
        jsonrpc: '2.0',
        error: { code: -32600, message: 'Batch requests are not supported.' },
        id: null,
      },
      400,
    );
  }

  const server = createMcpServer({
    loadProjects: () => getCollection('projects'),
    searchFacts,
    isFactsCached,
    limitSearchIp: () =>
      safeLimit(searchIpRatelimit, `ratelimit_mcp_search_${ip}`),
    limitSearchDaily: () => safeLimit(searchDailyRatelimit, 'global'),
    onToolCall: (toolName) => waitUntil(recordMcpToolCall(toolName)),
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  try {
    await server.connect(transport);
    return await transport.handleRequest(request, { parsedBody });
  } catch (err) {
    console.error('[mcp] request failed:', err);
    return jsonResponse(
      {
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal server error' },
        id: null,
      },
      500,
    );
  } finally {
    await server.close().catch(() => undefined);
  }
};

// No SSE stream and no sessions: every other method is rejected.
export const ALL: APIRoute = () =>
  jsonResponse(
    {
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed.' },
      id: null,
    },
    405,
    { Allow: 'POST' },
  );
