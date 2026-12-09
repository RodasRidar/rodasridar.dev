/**
 * The chat pipeline as a handler (T7, S1, S4, S13).
 *
 * Dependencies are injected so the whole route is testable offline: retrieval and the language model are
 * functions, and the real ones are wired in `app/api/chat/route.ts`. That is also why there is no `fetch`,
 * no `process.env` and no database import here.
 *
 * Order of work: validate, retrieve, then stream. Retrieval finishes before the response begins, which is
 * what lets the `sources` event go out first and the attribution badge render while the answer is written.
 *
 * Three failures are told apart on purpose, because reporting one as another is the kind of mistake that
 * survives for months:
 *
 *   schema miss        the model answered, not in the schema  -> `done`, degraded, logged
 *   pipeline failure   retrieval or the provider broke        -> `error`, logged
 *   client disconnect  the visitor closed the tab             -> no event, upstream aborted, logged as info
 *
 * A stream-time provider error arrives through `onError`, never by throwing from the partial stream, and it
 * leaves `output` rejecting exactly as a schema miss does. Without the `onError` check below, a 429 would be
 * delivered as "I could not format that answer" and T14 would count an outage as a schema miss.
 *
 * S8's guardrails are APPLIED here; they are decided elsewhere (relevance.ts, guard.ts, prompt.ts):
 *
 *   relevance floor  before generation, so an off-topic question costs no model call
 *   output guard     scanned on every partial, DECIDED once on the final answer
 *
 * A blocked answer is a FOURTH outcome, and it is deliberately not reported as any of the three above: it is
 * neither a formatting problem, nor a broken pipeline, nor a visitor who left.
 *
 * T9 / S7 / S15 admission, in this order, each gate cheaper than the one it protects:
 *
 *   JSON + schema   free, so a malformed body consumes neither a bot check nor a rate-limit slot
 *   bot check       S15: "traffic that never should have reached it". A bot must not spend a visitor's quota
 *   client address  an unkeyable request is refused, never pooled (see client-ip.ts for why)
 *   input routing   T10: the Contact chip and a bare greeting are answered locally (route-input.ts says why)
 *   rate limit      S7, the cost ceiling, checked BEFORE retrieval, which is the first paid call
 *
 * The malformed-body gap is deliberate and belongs to the firewall half of S15: a client can hammer invalid
 * bodies for free here, because making validation consume a slot would let one bad request lock out a real
 * visitor behind the same NAT. Burst traffic is Vercel Firewall's problem, not this handler's.
 */
import { Output, streamText, type LanguageModel } from "ai";
import { guardAnswer, scanPartial } from "./guard.ts";
import { doneData } from "./level.ts";
import { buildPrompt } from "./prompt.ts";
import { assessRelevance, offTopicAnswer } from "./relevance.ts";
import { parseChatRequest } from "./request.ts";
import { answerSchema } from "./response.ts";
import { routeInput } from "./route-input.ts";
import { resolveAnswer } from "./stream.ts";
import { CHAT_EVENTS, encodeSseEvent, SSE_HEADERS } from "./sse.ts";
import type { RateLimiter } from "./ratelimit.ts";
import { attributionIds, type Retrieved } from "../db/retrieve.ts";
import type { TraceOutcome, TraceRecord } from "../telemetry/trace.ts";

/** What the handler needs from a bot check; the shape `checkBotId()` already returns. */
export type BotVerdict = {
  isBot: boolean;
  isVerifiedBot?: boolean;
  verifiedBotName?: string;
};

export type ChatHandlerDeps = {
  retrieveChunks: (query: string) => Promise<Retrieved[]>;
  /** Takes the already-validated model id and returns the model. S13: the id is the only thing that varies. */
  languageModel: (modelId: string) => LanguageModel;
  /**
   * S15. Required, never optional: an optional guard that nobody wires is a guard that is off, and nothing
   * would fail to say so. The route decides what a bot IS; this handler only decides what to do about one.
   */
  checkBot: () => Promise<BotVerdict>;
  /**
   * The rate-limit bucket for this request, or `null` when the visitor cannot be identified. The route owns
   * the environment half of that answer (see `app/api/chat/route.ts`); `clientIp` owns the parsing half.
   */
  rateLimitKey: (request: Request) => string | null;
  /** S7. `check` consumes a slot; `peek` exists for the counter endpoints T10 and T11 will add. */
  rateLimit: RateLimiter;
  /**
   * S11, T14. Required, never optional, for the reason `checkBot` is: an optional dependency nobody wires is
   * telemetry that is off, and nothing would fail to say so. Called EXACTLY ONCE per answered request, on
   * every path that produces an answer or an attempt at one (scripted, off-topic, blocked, degraded, success,
   * pipeline error, client disconnect), and not for an admission refusal (400, 403, 429, 503), where nothing
   * was retrieved or generated. It is synchronous and its failure is swallowed: what it does (the route hands
   * it to `after()`) is the route's business, and nothing it does may reach the visitor. This handler never
   * imports `next/server`, so the framework's request scope stays at the Next boundary.
   */
  trace: (record: TraceRecord) => void;
};

/** Copy for a failed pipeline. The cause is logged server-side and never sent to the visitor. */
export const PIPELINE_ERROR_TEXT = "Something went wrong answering that. Please try again.";

function badRequest(error: string): Response {
  return Response.json({ error }, { status: 400 });
}

/**
 * The limit card's facts, not its copy (S7). The wording is i18n (T12) and the booking URL is app config
 * (S10, T13), exactly as `contact_card` carries no address: a payload that embedded either would make this
 * handler the second place the site's contact details live.
 */
function rateLimited(verdict: Extract<Awaited<ReturnType<RateLimiter["check"]>>, { reason: "limit" }>): Response {
  return Response.json(
    {
      error: "rate_limited",
      limit: verdict.limit,
      used: verdict.used,
      remaining: verdict.remaining,
      resetAt: verdict.resetAt,
      retryAfterSeconds: verdict.retryAfterSeconds,
    },
    { status: 429, headers: { "Retry-After": String(verdict.retryAfterSeconds) } },
  );
}

export function createChatHandler(deps: ChatHandlerDeps) {
  return async function handleChat(request: Request): Promise<Response> {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      // Answered before anything is retrieved or generated: a malformed body costs no tokens.
      return badRequest("request body is not valid JSON");
    }

    const parsed = parseChatRequest(body);
    if (!parsed.ok) return badRequest(parsed.error);
    const { message, modelId, locale, source } = parsed.value;
    // Observation only (S10's funnel): which door the message came in by. Nothing branches on it.
    console.info(JSON.stringify({ step: "message_received", source }));

    // T14 / S11. Observation only: nothing below branches on this. `emitTrace` is the single place the record
    // is built and handed over, guarded so it fires once however many paths reach it.
    const tr = {
      startedAtMs: Date.now(),
      t0: performance.now(),
      outcome: "error" as TraceOutcome,
      level: undefined as TraceRecord["level"],
      chunks: [] as TraceRecord["chunks"],
      degraded: false,
      blocked: false,
      suppressed: false,
      prompt: undefined as TraceRecord["prompt"],
      output: undefined as string | undefined,
      usage: undefined as TraceRecord["usage"],
      retrievalStart: undefined as number | undefined,
      retrievalEnd: undefined as number | undefined,
      generationStart: undefined as number | undefined,
      generationEnd: undefined as number | undefined,
    };
    let traced = false;
    const emitTrace = () => {
      if (traced) return;
      traced = true;
      try {
        const end = performance.now();
        // A phase that started and never ended (a throw, a disconnect) is timed up to now: a retrieval that
        // hangs is exactly the latency worth seeing.
        const span = (start: number | undefined, stop: number | undefined) =>
          start === undefined ? undefined : Math.max(0, (stop ?? end) - start);
        deps.trace({
          outcome: tr.outcome,
          ...(tr.level !== undefined ? { level: tr.level } : {}),
          locale,
          source,
          modelId,
          message,
          chunks: tr.chunks,
          degraded: tr.degraded,
          blocked: tr.blocked,
          suppressed: tr.suppressed,
          ...(tr.prompt !== undefined ? { prompt: tr.prompt } : {}),
          ...(tr.output !== undefined ? { output: tr.output } : {}),
          ...(tr.usage !== undefined ? { usage: tr.usage } : {}),
          startedAtMs: tr.startedAtMs,
          ...(tr.retrievalStart !== undefined ? { retrievalMs: span(tr.retrievalStart, tr.retrievalEnd)! } : {}),
          ...(tr.generationStart !== undefined ? { generationMs: span(tr.generationStart, tr.generationEnd)! } : {}),
          totalMs: end - tr.t0,
        });
      } catch {
        // Telemetry must never fail the response (S11). Not even the error is logged with detail: it could
        // carry whatever the hook touched.
        console.warn("[chat] trace hook failed");
      }
    };

    // A verified bot is let through: its signal IS valid, which is what S15 asks for, and a recruiter's agent
    // reading this site is the audience, not the threat. The spend stays bounded because it is keyed and rate
    // limited like any other visitor. Narrowing this to an allowlist of names is the owner's call, recorded as
    // such rather than decided here.
    const bot = await deps.checkBot();
    if (bot.isBot && !bot.isVerifiedBot) {
      console.warn("[chat] rejected by the bot check");
      return Response.json({ error: "Access denied" }, { status: 403 });
    }

    const key = deps.rateLimitKey(request);
    if (key === null) {
      // Not pooled under a placeholder: one shared bucket would let a single client spend the quota of every
      // visitor whose address could not be read (client-ip.ts carries the measurement behind that).
      console.warn("[chat] refused: no usable client address");
      return badRequest("client address could not be determined");
    }

    // After the address check and BEFORE the limiter, in that order on purpose (decided for T10, not open).
    // A locally routed answer calls neither retrieval nor the model, so it costs the owner nothing, and so
    // it must not cost the visitor one of their ten messages either: the Contact chip is a button the site
    // itself puts on screen, and spending a message on it would make the site charge visitors for using it.
    // The limiter is therefore never touched on this path. The price is that the path is unmetered, which is
    // bounded by what it can return: two fixed answers, no I/O. Burst traffic is the firewall's (S15).
    const routed = routeInput({ message, locale });
    if (routed.kind === "local") {
      // The same protocol as any other answer, so the client has one code path: `sources`, then `done`.
      // The counter fields are OMITTED rather than faked. The window was not consulted, so `used` and
      // `remaining` would be inventions, and `limit` alone would be a value the limiter did not just
      // report. The client treats a missing counter as "no new information", never as zero.
      // Scripted by provenance: the router answered, no model was called (level.ts).
      const localDone = doneData({ origin: "scripted", blocks: routed.answer.blocks, degraded: false });
      tr.outcome = "scripted";
      tr.level = localDone.level;
      tr.output = JSON.stringify({ blocks: localDone.blocks });
      emitTrace();
      return new Response(
        encodeSseEvent(CHAT_EVENTS.sources, { ids: [], model: modelId }) + encodeSseEvent(CHAT_EVENTS.done, localDone),
        { status: 200, headers: SSE_HEADERS },
      );
    }

    const limit = await deps.rateLimit.check(key);
    if (!limit.allowed) {
      // Told apart on purpose. A spent window is the visitor using their ten messages; an unreachable store is
      // the site being broken. Reporting the second as the first would show a limit card to someone who never
      // sent a message, and would hide an outage from whoever is watching the error rate.
      if (limit.reason === "limit") return rateLimited(limit);
      console.error("[chat] rate limit store unavailable; failing closed");
      return Response.json({ error: "service_unavailable" }, { status: 503 });
    }

    /** S7's counter, carried on `sources` so it arrives with the first event the client receives. */
    const counter = { limit: limit.limit, used: limit.used, remaining: limit.remaining };

    const encoder = new TextEncoder();
    // Aborted when the reader goes away, and combined with the request's own signal so that generation stops
    // instead of running on unread. Without it a client could open many streams, drop them all, and still
    // spend the owner's quota.
    const upstream = new AbortController();
    let clientGone = false;
    let closed = false;

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: Parameters<typeof encodeSseEvent>[0], data: unknown) => {
          if (clientGone || closed) return;
          try {
            controller.enqueue(encoder.encode(encodeSseEvent(event, data)));
          } catch {
            // The reader cancelled between the check and the write. Not a pipeline failure.
            clientGone = true;
            upstream.abort();
          }
        };
        try {
          tr.retrievalStart = performance.now();
          const results = await deps.retrieveChunks(message);
          tr.retrievalEnd = performance.now();
          tr.chunks = results.map((r) => ({ id: r.id, distance: r.distance }));

          // The floor is checked before `sources` so the protocol keeps its invariant (one sources event,
          // first) while an off-topic answer claims no attribution: badges for chunks that grounded nothing
          // would tell the visitor a refusal came from the corpus. `topDistance` is logged so S13's
          // threshold can be re-measured from real traffic instead of re-guessed.
          const relevance = assessRelevance(results);
          if (!relevance.relevant) {
            console.info(`[chat] off topic, top-1 distance ${relevance.topDistance ?? "none"}`);
            send(CHAT_EVENTS.sources, { ids: [], model: modelId, ...counter });
            // Skips generation, not the embedding: retrieval already paid for that one. T9 guards the spend.
            // Scripted, not free: a refusal is the server's sentence, and no model wrote it (level.ts).
            const offTopicDone = doneData({ origin: "scripted", blocks: offTopicAnswer(locale).blocks, degraded: false });
            tr.outcome = "off_topic";
            tr.level = offTopicDone.level;
            tr.output = JSON.stringify({ blocks: offTopicDone.blocks });
            send(CHAT_EVENTS.done, offTopicDone);
            return;
          }
          send(CHAT_EVENTS.sources, { ids: attributionIds(results), model: modelId, ...counter });

          // Every retrieved chunk goes into the context, not only the top one: the floor is a go/no-go
          // decision about the question, never a filter on the evidence.
          const { system, prompt } = buildPrompt({ question: message, results, locale });
          tr.prompt = { system, prompt };
          tr.generationStart = performance.now();
          let streamError: unknown;
          const result = streamText({
            model: deps.languageModel(modelId),
            system,
            prompt,
            output: Output.object({ schema: answerSchema }),
            abortSignal: AbortSignal.any([request.signal, upstream.signal]),
            onError: ({ error }) => {
              streamError = error;
            },
          });

          // Token usage is READ, never awaited on the request path: this callback fills `tr.usage` whenever the
          // provider reports it, and the trace carries whatever has arrived by the time the stream closes. A
          // provider that never reports usage must not be able to hold the stream open (S11). The rejection
          // handler is what keeps a failed stream from surfacing as an unhandled rejection.
          Promise.resolve(result.totalUsage).then(
            (usage) => {
              tr.usage = {
                ...(usage.inputTokens !== undefined && { inputTokens: usage.inputTokens }),
                ...(usage.outputTokens !== undefined && { outputTokens: usage.outputTokens }),
                ...(usage.totalTokens !== undefined && { totalTokens: usage.totalTokens }),
              };
            },
            () => {},
          );

          // A schema miss never appears here: measured, this stream completes clean and empty. See stream.ts.
          //
          // The guard runs on each partial BEFORE it is forwarded. Measured on this very pipeline, an answer
          // containing "salary" reached the client as `His salary at ` while the final answer was still
          // being written, so checking only the finished answer guards nothing the visitor has not read.
          // A partial hit WITHHOLDS output; it does not decide. A pattern can match a prefix that the
          // finished text does not: `k-figure` is `\b\d+\s?k\b`, so the streamed "3 k" matches while the
          // completed "3 k8s" does not. Deciding on the prefix made this scan stricter than the final guard
          // and refused valid answers — the convention of 336c477 inverted, found by the verifier of
          // 261562f. So once a partial trips, streaming stops and `guardAnswer` alone rules on the result.
          let suppressed = false;
          for await (const partial of result.partialOutputStream) {
            if (suppressed) continue;
            if (scanPartial(partial).length > 0) {
              suppressed = true;
              continue;
            }
            send(CHAT_EVENTS.answer, partial);
          }

          // Checked BEFORE resolving the answer: a provider failure is not a formatting problem.
          if (streamError !== undefined) throw streamError;

          // The only decider. Reached on every path, including degraded prose, which produces no partials
          // at all and is therefore the one case the streaming scan can never see.
          const answer = guardAnswer(await resolveAnswer(result));
          tr.generationEnd = performance.now();
          // `reason` is documented in response.ts as being for logs and traces, so it stays server-side.
          // A model that quietly stops honouring the schema has to be countable from the backend.
          if (answer.degraded) console.warn("[chat] degraded answer:", answer.reason);
          if (answer.blocked) {
            // Rule names only, never the matched text: the same privacy rule the corpus linter follows.
            console.warn("[chat] answer blocked by the output guard:", answer.rules.join(", "));
          } else if (suppressed) {
            // Worth counting in T14: it means a pattern is matching prefixes of answers that are fine, and
            // the visitor saw the answer appear all at once instead of streaming.
            console.info("[chat] partial stream suppressed by a prefix the finished answer did not confirm");
          }
          // `done` carries the final answer by contract (T7), so a client that rendered partials replaces
          // them here. Sent exactly once on every path.
          // The level is decided here and nowhere else: it is not known at `sources` (generation has not run) and
          // the client cannot recover it from the blocks (level.ts). A degraded answer carries none.
          const modelDone = doneData({ origin: "model", blocks: answer.blocks, degraded: answer.degraded, blocked: answer.blocked });
          tr.outcome = answer.blocked ? "blocked" : answer.degraded ? "degraded" : "answered";
          tr.level = modelDone.level;
          tr.degraded = answer.degraded;
          tr.blocked = answer.blocked;
          tr.suppressed = suppressed && !answer.blocked;
          tr.output = JSON.stringify({ blocks: modelDone.blocks });
          // A provider that ignores the abort can still finish after the reader left. Nobody read that answer,
          // so it is counted as the disconnect it was, not as a delivered one.
          if (clientGone || upstream.signal.aborted || request.signal.aborted) tr.outcome = "disconnected";
          send(CHAT_EVENTS.done, modelDone);
        } catch (error) {
          if (clientGone || request.signal.aborted || upstream.signal.aborted) {
            // Ordinary navigation. Logging it as a failure would bury real provider and database errors in
            // the only failure signal this route emits.
            console.info("[chat] client disconnected before the answer finished");
            tr.outcome = "disconnected";
          } else {
            console.error("[chat] pipeline failed:", error);
            tr.outcome = "error";
            // The stream is already open, so the failure is delivered as an event rather than a status code;
            // closing silently would leave the client waiting for an answer that will never arrive.
            send(CHAT_EVENTS.error, { error: PIPELINE_ERROR_TEXT });
          }
        } finally {
          // Before the stream closes, once, on every path. The hook only SCHEDULES work (the route hands it to
          // `after()`), so nothing here waits on the network.
          emitTrace();
          closed = true;
          try {
            controller.close();
          } catch {
            // Already cancelled by the reader.
          }
        }
      },
      cancel() {
        clientGone = true;
        upstream.abort();
      },
    });

    return new Response(stream, { status: 200, headers: SSE_HEADERS });
  };
}
