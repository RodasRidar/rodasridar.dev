# rodasridar.dev: a portfolio you talk to

My portfolio is a chat. Instead of scrolling through cards, a visitor asks a question ("what projects have you built?", "what is your stack?") and an AI answers from my own content, in English or Spanish.

It is also a working reference for anyone moving from software engineering into **AI engineering**: a small, real RAG application with the parts a demo usually skips, namely guardrails, evals, observability and rate limiting. Fork it, swap the content for yours, and use it to practise.

Live: [rodasridar.dev](https://rodasridar.dev)

## How it works

```text
content/corpus/*.md ──ingest──▶ chunks + embeddings ──▶ Postgres (pgvector)
                                                              │
visitor question ─▶ input checks ─▶ rate limit + bot check    │
                                          │                   │
                                          ▼                   ▼
                                  embed the question ─▶ retrieve the closest chunks
                                                              │
                                                              ▼
                                   prompt + chunks ─▶ LLM (OpenRouter) ─▶ schema-validated answer
                                                              │
                                                              ▼
                                           output guard ─▶ streamed to the visitor
                                                              │
                                                              ▼
                                                  trace sent to Langfuse
```

1. **Corpus.** Everything the chat knows lives as markdown in `content/corpus/`. Nothing else feeds it. A lint step rejects client names and salary figures before they can be indexed.
2. **Retrieval.** `pnpm ingest` splits each file into chunks, embeds them and stores them in Postgres with pgvector (HNSW index). At question time the question is embedded and the closest chunks are retrieved.
3. **Generation.** The retrieved chunks go into the prompt. The model must return a structured payload that is validated against a schema; anything malformed degrades to a safe answer instead of reaching the visitor.
4. **Guardrails.** Input is checked before any work is done, and the output guard checks the answer against rules (including bypass attempts) before and while it streams.
5. **Limits.** Per-IP rate limiting and bot detection protect a public endpoint that spends model calls.
6. **Observability and evals.** Every answered request leaves a trace (retrieved chunk ids, exact prompt, answer, tokens). Evals run in CI and fail the build on regression.

## Stack

| Piece | Choice | Cost |
|-------|--------|------|
| Framework | Next.js 16, React 19, TypeScript, Tailwind 4 | Free |
| LLM calls | Vercel AI SDK 7 through OpenRouter | Chat models are `:free` ones |
| Embeddings | `openai/text-embedding-3-large` (1536 dims) via OpenRouter | **Paid**, a few cents at this corpus size |
| Database | Postgres with pgvector on Neon | Free tier |
| Rate limiting | Upstash Redis | Free tier |
| Bot detection | Vercel BotID | Included on Vercel |
| Tracing | Langfuse (own small OTLP emitter, no SDK) | Hobby plan, free |
| Tests | Vitest (unit + evals), Playwright (e2e) | Free |
| CI | GitHub Actions | Free |
| Hosting | Vercel | Free tier |

Free chat models cost you quality, not money. That constraint is deliberate: it pushes you to improve retrieval and prompts instead of hiding behind a bigger model. Switching models is a one-line edit in `lib/chat/models.ts`.

## Run it locally

You need Node 22 or newer (`.nvmrc` pins 24), [pnpm](https://pnpm.io), a Postgres database with the `vector` extension (a free Neon project works), and an [OpenRouter](https://openrouter.ai) API key.

```bash
pnpm install
# create .env.local with the variables listed in "Environment variables" below
pnpm db:migrate              # creates the tables
pnpm ingest                  # embeds content/corpus and loads it into Postgres
pnpm dev                     # http://localhost:3000
```

The minimum to get an answer is `OPENROUTER_API_KEY`, `DATABASE_URL` and `DATABASE_URL_UNPOOLED`. Langfuse, the booking button and the interview endpoint are optional and stay off when their variables are unset.

## Make it yours

1. Fork the repo.
2. Replace the files in `content/corpus/` with your own bio, projects, experience, skills and FAQ. The format and the sanitization rules are in [`content/corpus/README.md`](content/corpus/README.md).
3. Run `pnpm corpus:lint` until it prints `OK`, then `pnpm ingest`.
4. Update the `evals/cases.ts` retrieval cases so they point at your documents.
5. Deploy (see [Deploying](#deploying)).

## Scripts

| Command | What it does |
|---------|--------------|
| `pnpm dev` / `pnpm build` / `pnpm start` | Next.js dev server, production build, production server |
| `pnpm test` | Unit tests and the deterministic evals (no secrets needed) |
| `pnpm test:e2e` | Playwright end-to-end tests |
| `pnpm eval` | Live evals against the real database and embedding model (needs secrets) |
| `pnpm corpus:lint` | Validates the corpus and scans it against the denylist |
| `pnpm db:migrate` | Applies the SQL migrations in `db/` |
| `pnpm ingest` | Chunks, embeds and loads the corpus |
| `pnpm lint` | ESLint |

## Project layout

```text
app/[lang]/        the chat page, served in /en and /es
app/api/chat/      the chat endpoint and the usage-limit endpoint
app/api/corpus/    the corpus-authoring interview endpoint (secret-gated)
components/chat/   the chat UI
lib/chat/          request handling, prompt, model routing, guards, rate limiting, streaming
lib/corpus/        parsing, chunking, embedding, linting and the denylist
lib/db/            Postgres client, migrations runner, ingestion and retrieval
lib/telemetry/     Langfuse traces and eval scores
content/corpus/    the markdown the chat answers from
db/                SQL migrations and the HNSW index
evals/             eval cases and the runner
tests/             unit, pipeline and live tests
```

## Deeper notes

The sections below are reference material: configuration, how the booking funnel is measured, what a trace contains, and how evals and CI are wired, including what they cannot prove.

## Environment variables

Names only; never commit values. Set them in a local `.env.local` (not tracked) and in the Vercel project settings.

- `OPENROUTER_API_KEY`: OpenRouter API key used to route chat completions.
- `DATABASE_URL`: Postgres (pgvector) pooled connection string used at runtime.
- `DATABASE_URL_UNPOOLED`: Postgres direct (non-pooled) connection string used by ingestion and migrations.
- `UPSTASH_REDIS_REST_URL`: Upstash Redis REST URL used for per-IP rate limiting.
- `UPSTASH_REDIS_REST_TOKEN`: Upstash Redis REST token used for per-IP rate limiting.
- `LANGFUSE_PUBLIC_KEY`: Langfuse public key for tracing. Server-only.
- `LANGFUSE_SECRET_KEY`: Langfuse secret key for tracing. Server-only.
- `LANGFUSE_BASE_URL`: `https:` host of your Langfuse region (EU, US or Japan). Required and deliberately not defaulted, so the region is your choice and not an accident. Telemetry is on only when all three variables are set; otherwise it is silently off.
- `BOOKING_URL`: `https:` address of the booking page. Server-only (no `NEXT_PUBLIC_` prefix): visitors are sent through `/go/book`, so the provider's address never reaches the browser. When unset or not a valid `https:` URL, `/go/book` is a 404 and the booking button does not render.
- `CORPUS_INTERVIEW_SECRET`: shared secret for `POST /api/corpus/interview`, the corpus-authoring interview. Server-only. Sent in the `x-corpus-secret` request header (never a query string) and compared in constant time. When unset the route answers 404, as if it did not exist; when set and the request's secret is wrong or missing it answers 401. The route only proposes markdown and writes nothing: read it, save it under `content/corpus/` yourself and run `pnpm corpus:lint`. Every response says which denylist classes were checked and which cannot be (acronym and contracted bank names, and the gitignored specific-term list), so a clean scan is never a statement that no client name is present. **Generate at least 32 random characters** (`openssl rand -base64 32`): the route has no rate limit and no lockout, so brute-force resistance rests entirely on this value's entropy.

## The booking funnel: what each step measures, and what it cannot

No client analytics script is installed, so every step below is read from the platform's request logs.

| Step | Signal | Limit |
|------|--------|-------|
| Visits | CDN requests for `/en` and `/es` | Coarser than pageviews: counts bots and prefetches, and says nothing about a person. |
| Messages sent | `POST /api/chat` requests (log line `step: "message_received"`) | Counts requests the server accepted past parsing, including ones later refused by the bot check or the rate limit. |
| Chip clicks | the `source` field (`"chip"` or `"text"`) on those requests | Only requests that reach the server; a chip clicked while the limit is spent is still a request. |
| Booking-CTA clicks | `GET /go/book` requests (log line `step: "booking_click"`), with `from` naming the slot (`contact` or `limit`) | A click is a request, not a person: a double click or a prefetch counts twice. |

**Retention is the real limit.** These are platform logs, not a durable counter. They are kept for as long as the hosting plan keeps logs, and then they are gone. A funnel that survives needs either an analytics product or a table, and nobody has decided which.

**Separately, and not to be blurred into the above:** this measures *clicks to book*, never *calls booked*. There is no booking webhook, so the site cannot know whether a visitor who clicked then booked.

**Changing `BOOKING_URL` needs a redeploy, and the two halves move at different times.** `/go/book` reads the variable per request, so it starts or stops working immediately. Whether the button RENDERS is decided when `/en` and `/es` are prerendered, which keeps those pages static. So setting the variable without rebuilding gives a working `/go/book` and no button, and unsetting it without rebuilding gives a visible button that 404s — the one thing the button is designed never to do. Redeploy after changing it; Vercel offers to.

## Observability: what a trace contains

Every answered chat request sends one trace to Langfuse (S11), from a small first-party emitter in `lib/telemetry/` that posts to Langfuse's OTLP endpoint. No Langfuse or OpenTelemetry package is installed (see L38 in the feature log for why).

**The visitor's own message is sent to Langfuse.** S11 asks for the final prompt to be traced, and the prompt contains whatever the visitor typed. The corpus is sanitized at authoring time, so retrieved text is safe; a visitor's typing is arbitrary and may contain personal data. The trace also holds the full system prompt and the answer the visitor received. If that is not acceptable, leave the three `LANGFUSE_*` variables unset: nothing is sent.

What one trace holds:

- the retrieved chunk ids with their cosine distances, as one `retriever` observation
- the model id, the exact system and user prompt, the answer and the token usage, as one `generation` observation

**Cost arrives empty, and that is correct rather than broken.** Measured against a real request on
2026-12-09: token usage lands (`{"input":690,"output":904,"total":1594}`) and so does latency, but
`modelId`, `costDetails` and every cost field come back null. Langfuse derives cost by matching the model id
against its own pricing registry, and OpenRouter ids such as `nvidia/nemotron-3.5-super-vl:free` are not in
it, so there is nothing to match. Every model this project uses is a `:free` one, so the real cost is zero
and a blank cost field is an accurate reading of it, not a missing feature. If a paid model is ever added,
cost will still read blank until a price is configured in Langfuse.
- the locale, the request `source` (`chip` or `text`), the interaction level, and the flags `degraded`, `blocked` and `suppressed` (a streamed prefix tripped the output guard that the finished answer did not confirm)
- the outcome (`scripted`, `off_topic`, `answered`, `degraded`, `blocked`, `error`, `disconnected`) and the latency of retrieval, generation and the whole request

Requests refused before any work (a bad body, a bot, the rate limit) are not traced.

**It can never block or fail an answer.** The send is scheduled with Next's `after()`, so it runs once the response has been sent. It is one attempt, bounded by a 5 second timeout, with every failure caught and no retry, an HTTP 429 included. A failure logs a status code or an error name, never a key or a message.

**The budget.** Hobby is free up to 50,000 units a month, and a unit is a trace or an observation (or a score). A traced request is one trace plus at most two observations, so 3 units, which is roughly 16,600 traced requests a month. Do not add an observation per retrieved chunk: on a five-chunk corpus that is 7 units a request and about 7,100 requests. What happens when the allowance runs out is not documented by Langfuse, so nothing here assumes it degrades gracefully. On Hobby, the 30-day figure is how far back the UI and API let you read; Langfuse's FAQ says older data is still stored and that nothing is deleted automatically without a retention policy.

## Evals and CI

`.github/workflows/ci.yml` has two jobs, and only one of them is allowed to block.

**`verify` (required, no secrets).** Installs, runs `next typegen` (before `tsc`, because the generated route types live in the gitignored `.next/`), `tsc --noEmit`, lint, `pnpm vitest run`, `pnpm corpus:lint` and `pnpm build`. It is green on a repository with no secrets at all. The deterministic eval layer runs inside it (`tests/evals.test.ts`, cases in `evals/cases.ts`):

- *Guardrails (S8):* fixed model outputs with their expected verdicts, run through the real output guard, including bypass attempts and answers that must pass untouched.
- *Schema validity (S5):* recorded model outputs parsed with the real `answerSchema`, including every degraded path.
- *Proof the evals can fail:* case counts are checked against a floor, every case is re-run with its expectation inverted and must then fail, and a guard that blocks nothing or everything must fail the table.

**`evals` (live, secrets-gated, `pnpm eval`).** Retrieval correctness and EN/ES parity against the real table and embedding model. Cases assert the *document* (it must appear in the top 3 and the top-1 distance must sit under the S8 floor), never an ordered chunk-id list, so filling in the corpus does not break them. Without secrets the job reports a notice and skips every other step. With them, scores are written to Langfuse (`EVAL_RECORD_SCORES=1`, set by the workflow only; a local `pnpm eval` records nothing).

Repository secrets for the live job (names only): `DATABASE_URL_UNPOOLED`, `OPENROUTER_API_KEY`, and optionally `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL` (without all three the evals still run, nothing is recorded).

**What this cannot prove.** The blocking layer proves the rules and the parser, not the model. A prompt change that makes the model worse while still producing valid, guard-passing output is invisible to it, and visible only to the live job, which checks retrieval and not generated answers. S12's rationale (change a prompt without silently breaking behaviour) is therefore only partly met until generation is evaluated too.

**Score cost.** Scores cannot travel over OTLP (measured: the endpoint returns 200 and stores nothing), so they use `POST /api/public/scores`. One run is 1 trace + 1 observation + one score per live case, 18 units today (16 live cases) against the 50,000 a month Hobby allows. Score ids are derived from the run id. Without an `id` a re-post is STORED as a second score, which was measured: the same object posted twice read back as two. The run id is one per GitHub workflow RUN and deliberately ignores the attempt number, so clicking "Re-run jobs" rewrites that run's trace and scores under the same ids instead of storing a second set.

**What that saves in billed units is not claimed here, because it was not measured.** Stable ids are proven to keep the STORED record from multiplying; whether Langfuse charges a unit for ingesting a re-sent event under an existing id is not something this project has established, and the usage API does not expose it. The honest claim is the stored one. Two further limits of the same choice: an attempt that fails before the recording step leaves the previous attempt's verdict in place under that id, so Langfuse can show a stale pass for a run whose latest attempt failed; and a run's history of attempts is not kept, only its latest verdict.

## Deploying

Import the repository into [Vercel](https://vercel.com/new), add the variables from [Environment variables](#environment-variables) to the project settings, and deploy. Run `pnpm db:migrate` and `pnpm ingest` once against the production database, and again whenever the corpus changes.

Before pushing changes that trigger a build, run `pnpm lint`, `npx tsc --noEmit` and `pnpm build` locally, so compile errors never surface first in CI.

## License

The code is released under the [MIT License](LICENSE). The content in `content/corpus/` is personal and all rights are reserved ([`content/corpus/LICENSE`](content/corpus/LICENSE)); replace it with your own when you fork.
