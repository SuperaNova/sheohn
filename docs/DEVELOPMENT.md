# Development

How [sheohn.dev](https://sheohn.dev) is built, run, and tested.

[![Eval pass rate](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2FSuperaNova%2Fsheohn%2Fmain%2Fdata%2Feval-history%2Findex.json&query=%24.latest.passRate&suffix=%25&label=eval%20pass%20rate&color=informational)](https://github.com/SuperaNova/sheohn/actions/workflows/eval.yml)
[![Prompt-extraction resistance](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2FSuperaNova%2Fsheohn%2Fmain%2Fdata%2Feval-history%2Findex.json&query=%24.latest.adversarial.passRate&suffix=%25&label=prompt-extraction%20resistance&color=informational)](https://github.com/SuperaNova/sheohn/actions/workflows/eval.yml)
[![Red-team pass rate](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2FSuperaNova%2Fsheohn%2Fmain%2Fdata%2Fredteam-history%2Findex.json&query=%24.latest.passRate&suffix=%25&label=red-team%20pass%20rate&color=informational)](https://github.com/SuperaNova/sheohn/actions/workflows/redteam.yml)
[![Mutation score](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2FSuperaNova%2Fsheohn%2Fmain%2Fdata%2Fmutation-score.json&query=%24.latest.mutationScore&suffix=%25&label=mutation%20score&color=informational)](https://github.com/SuperaNova/sheohn/actions/workflows/mutation.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/SuperaNova/sheohn/badge)](https://scorecard.dev/viewer/?uri=github.com/SuperaNova/sheohn)

Badges read the committed history under [`data/`](../data); each shows "invalid" until its workflow's first run lands.

## Stack

- **Astro 7** (static output, Vercel adapter) with MDX content collections
- **Svelte 5** (runes) for interactive islands
- **Tailwind CSS v4** via `@tailwindcss/vite` (config lives in `src/styles/global.css` under `@theme`)
- **Vercel AI SDK** (`ai` v6 + `@ai-sdk/google`) — streaming chat agent backed by Gemini; the browser reads the stream with a small client in `src/lib/agent-chat.svelte.ts`
- **Upstash Vector** for RAG (1536-dim Gemini embeddings)
- **Upstash Redis + Ratelimit** on `/api/chat` and `/api/contact`
- **Resend** for contact-form delivery

## Scripts

| Command                      | What it does                                                                      |
| ---------------------------- | --------------------------------------------------------------------------------- |
| `npm run dev`                | Start dev server at `http://localhost:4321`                                       |
| `npm run build`              | Production build (writes to `.vercel/output/static/` via adapter)                 |
| `npm run preview`            | Preview the production build locally                                              |
| `npm run lint`               | ESLint over `src/`                                                                |
| `npm run format`             | Prettier write across the repo                                                    |
| `npm run format:check`       | Prettier check (no writes) — what CI runs                                         |
| `npm run check`              | `astro check` (TS strict + Astro)                                                 |
| `npm run check:svelte`       | `svelte-check` over components (deeper `.svelte` types than `astro check`)        |
| `npm run knip`               | Unused files / exports / dependencies                                             |
| `npm run secretlint`         | Scan the repo for committed secrets and phone numbers                             |
| `npm run test:unit`          | Vitest in watch mode                                                              |
| `npm run test:unit:coverage` | Vitest single-run with v8 coverage report                                         |
| `npm run test:e2e`           | Playwright end-to-end                                                             |
| `npm run test:e2e:ui`        | Playwright end-to-end in UI mode (step-through debugging)                         |
| `npm run eval:agent`         | Playwright eval suite vs. a live Gemini — needs real creds; manual/weekly-CI only |
| `npm run mutation`           | Stryker mutation testing over `src/lib` + `src/data`                              |
| `npm run size`               | Build + size-limit per-chunk bundle byte budgets                                  |
| `npm run lighthouse:local`   | Build + Lighthouse audit locally (desktop)                                        |
| `npm run lighthouse:mobile`  | Lighthouse audit with mobile emulation                                            |
| `npm run lighthouse:live`    | Lighthouse audit against production                                               |
| `npm run preflight`          | Full local CI chain: format / lint / check / unit / build / lh / e2e              |

### Hooks (managed by Husky)

| Hook       | Fires on     | What it runs                                                      |
| ---------- | ------------ | ----------------------------------------------------------------- |
| pre-commit | `git commit` | `lint-staged` (prettier + eslint + secretlint on staged files)    |
| pre-push   | `git push`   | `lint` + `check` + `check:svelte` + `knip` + `test:unit:coverage` |

Bypass with `--no-verify` if you need to (rarely).
Run `npm run preflight` before a big push if you want full CI parity locally.

> **svelte-check** type-checks `.svelte` components deeper than `astro check` does (it catches script-body type errors `astro check` misses). It runs against `tsconfig.svelte-check.json` (the project config minus test files, which `astro check` + the test runners already cover) and is a blocking gate in pre-push and CI.

### CSP script hashes

Inline scripts are allow-listed in `vercel.json` by SHA-256 hash in `script-src`, so `'unsafe-inline'` is not needed for scripts. `postbuild` fails when the built HTML's inline scripts no longer match those hashes, which stops a dependency bump from shipping blocked scripts. Fix it by running `npm run build`, then `npm run csp:write`, and committing `vercel.json`. Bundled component scripts are kept external via `assetsInlineLimit`, so the hash list only ever covers the layout's own inline script and Astro's hydration loaders. `style-src` intentionally keeps `'unsafe-inline'` because Svelte emits inline style attributes.

### Whole-site Lighthouse sweep (optional)

`lhci` (above) gates a fixed list of routes per PR. For an ad-hoc crawl of **every** page at once — handy when adding routes or hunting per-page SEO/a11y gaps — run [unlighthouse](https://unlighthouse.dev) on demand (no install needed):

```bash
npm run dev            # or: npm run preview after a build
npx unlighthouse --site http://localhost:4321
```

It opens an interactive dashboard scoring perf / a11y / best-practices / SEO across the crawled site. Use it as a periodic sweep; `lhci` remains the PR gate.

## Environment

Copy the keys below into a local `.env` (gitignored). All are required for the AI chat + contact flows.

```
GOOGLE_GENERATIVE_AI_API_KEY=
UPSTASH_VECTOR_REST_URL=
UPSTASH_VECTOR_REST_TOKEN=
UPSTASH_REDIS_REST_URL=
UPSTASH_REDIS_REST_TOKEN=
RESEND_API_KEY=
```

## AI Chatbot Architecture

The integrated AI assistant allows visitors to query your portfolio and triggers UI changes on the fly. If you want to repurpose this for yourself, here is how the core pieces fit together:

1. **API & LLM Setup (`src/pages/api/chat.ts`)**:
   Uses the Vercel AI SDK to handle streaming from Google Gemini. It includes server-side tool definitions (like `focus_section` and `open_case_study`). It also integrates Upstash Ratelimit and Upstash Vector DB for RAG (Retrieval-Augmented Generation).
2. **Prompts (`src/lib/prompts.ts`)**:
   Contains the `SYSTEM_PROMPT`. Change this to configure the personality, tone, and specific instructions for the agent.
3. **Frontend Agent UI (`src/components/agent/CommandDeck.svelte`)**:
   The chat interface at the bottom of the screen. It intercepts tool calls streaming back from the API and maps them to local state changes (e.g., changing the theme or pushing a command to the `store.ts`).
4. **Agent Action Engine (`src/components/agent/ScenePilot.svelte`)**:
   Listens to commands emitted by the `CommandDeck` (via stores) and actually performs the DOM actions, like scrolling smoothly to a specific section.
5. **State Bridge (`src/store.ts`)**:
   Houses the Svelte stores (`agentQuery`, `sceneCommand`, `routeCommand`) that act as the message bus between the UI and the AI components.

## Chat models and fallback

`/api/chat` tries `gemini-3.5-flash-lite`, then `gemini-3.1-flash-lite` (ids in `src/lib/chat-model.ts`). The primary is skipped if it throws or sends no content within 6s (`FIRST_CHUNK_TIMEOUT_MS`); the fallback has no first-chunk timeout, and the whole turn is capped at 25s. A switch only happens before any output is sent, so two models' text is never mixed, and later tool-loop steps in the same request stay on the model that worked. `/stats` counts fallbacks per target model.

Embeddings stay on Gemini (`gemini-embedding-001`) because the vector index holds those vectors. During an outage retrieval fails fast: each embed attempt times out after 4s, timeouts and 503/429 responses are not retried, and the chat tool then answers without facts.

## Stale-info notice

The review date is `updated` in the frontmatter of `src/content/now/index.md`, the same file that holds the /now content; bump it when you edit the page. `BaseLayout.astro` reads it from the content collection and passes it to the notice, the loader and the deck boot log as a prop; `/api/chat` reads it the same way. Once it is older than `staleAfterMonths` (default 6), a strip under the header and a boot-log warning tell visitors the facts may be out of date. `mode` in `src/data/site-notice.ts` forces the notice (`on`, optionally with a custom `message`) or silences it (`off`); `auto` follows the date. `?notice=on|off` overrides it on localhost only. Automated browsers (Playwright, Lighthouse) hide it unless the query param is set. `/api/chat` always appends a freshness line to the system prompt, with a caveat once the date is stale.

## Chat kill switch

`/api/chat` checks the Redis key `agent:killswitch` before it reads the request body. Flip it from the Upstash console or CLI:

```
SET agent:killswitch 1   # chat returns 503 "offline"; the shell still works
DEL agent:killswitch     # back online
```

Any value except empty, `0` or `false` turns it on. Each instance caches the value for 15 s, so a change takes up to 15 s to apply. A Redis outage reads as "off", so the switch can never take chat down by itself.

`/api/chat` checks a request in this order:

1. JSON content type, cross-site rejection and the declared body size.
2. The kill switch, then a per-IP per-minute limit. A rejected request's body is never read.
3. The body: 32 KB cap, then schema validation. Malformed requests spend no Redis budget.
4. The per-IP daily cap (429 "quota"), then the two shared model-call limits (503 "busy").

The constants live in `src/lib/chat-guard.ts`. The shared ones sit under Gemini's free-tier 15 RPM / 500 RPD per model:

- `CHAT_IP_PER_MINUTE = 10` requests per IP, held in memory per instance
- `CHAT_IP_DAILY_BUDGET = 40` requests per IP per UTC day (loopback addresses are exempt, since local dev, evals and the red team share the production Redis)
- `CHAT_GLOBAL_PER_MINUTE = 12` model calls per minute across all callers
- `CHAT_DAILY_BUDGET = 400` model calls per sliding day, because Gemini's quota day does not reset at UTC midnight

Admission pays for a request's first model call. Each later call, such as a tool-loop step or a fallback attempt, is counted as it happens and never cuts off an answer in progress.

A turn makes at most 3 model steps, and the last one cannot call tools, so it ends in text. `query_jared_memory` searches at most twice per request.

If Redis errors, the Redis limits in `/api/chat` and `/api/contact` fall back to in-memory limits with the same counts. They are per instance, so they are weaker.

## MCP server

A public, read-only [MCP](https://modelcontextprotocol.io) server lives at `https://www.sheohn.dev/mcp` (`src/pages/mcp.ts`). It is anonymous and stateless: JSON-RPC over `POST`, no sessions, no SSE (`GET`/`DELETE` return 405).

Tools:

- `list_projects`: every case study with slug, title, summary, stack and URL
- `get_project`: one case study, including its write-up
- `search_facts`: the same fact retrieval the chatbot uses (`src/lib/rag-search.ts`)
- `get_profile`: name, title, location and public links

Connect from Claude Code:

```
claude mcp add --transport http sheohn https://www.sheohn.dev/mcp
```

Or add it to any client's MCP config:

```json
{
  "mcpServers": {
    "sheohn": { "type": "http", "url": "https://www.sheohn.dev/mcp" }
  }
}
```

Requests are checked in order by `src/lib/mcp-guard.ts`: `Origin` allowlist, JSON content type, declared body size, the chat kill switch above (503 "offline"), per-IP limits (30/min held in memory per instance, and 500/day in Redis), then the body, which is read only up to 16 KB. `search_facts` has its own limits (10/min per IP, 300/day overall) because each cache miss costs a Gemini embedding call. See [MCP_THREAT_MODEL.md](./MCP_THREAT_MODEL.md).

## Project layout

```
src/
├── components/ Svelte 5 islands, grouped by role (agent/, chrome/, sections/, ui/, status/, colophon/)
│   └── agent/CommandDeck.svelte  Command palette + pseudo-shell + AI chat, all in one
├── content/projects/ MDX case studies (filename = URL slug)
├── content.config.ts Astro Content Collection schema (Zod)
├── data/ Centralized personal info (bio, experience, socials)
├── layouts/ Astro layouts (BaseLayout with SEO + ClientRouter)
├── lib/ Server helpers (prompts, RAG, shell/, actions) + unit-tested pure logic
├── pages/ Routes; api/* are SSR endpoints; colophon.astro, status.astro, stats.astro are observability pages; now.astro renders src/content/now/index.md, edited by hand (bump `updated` in its frontmatter when you edit it)
└── styles/global.css Tailwind v4 entry + design tokens
scripts/ ~14 scripts — see the Scripts table below; notably update-brain.ts (RAG sync),
         transform-eval-results.ts, ping-uptime.ts, mutation-summary.ts
data/ Committed history JSON (eval-history/, lighthouse-history/, mutation-score.json)
tests/ e2e/, eval/, visual/ — separate Playwright configs, see docs/TESTING.md
```

The site also ships a few build/runtime observability pages: [`/colophon`](https://sheohn.dev/colophon) (build-time stats + architecture diagram), [`/status`](https://sheohn.dev/status) (uptime, eval, and Lighthouse history), and [`/stats`](https://sheohn.dev/stats) (self-collected RUM percentiles).

## Conventions

- Svelte 5 runes (`$state`, `$derived`, `$effect`, `$props`) for new components
- Use `var(--color-*)` design tokens from `global.css`; no hardcoded hex
- Native Svelte stores for global state — not Zustand
- No React / Vue / Framer Motion
