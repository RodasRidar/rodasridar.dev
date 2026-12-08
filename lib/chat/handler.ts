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
 *   output guard     on every partial AND on the final answer
 *
 * A blocked answer is a FOURTH outcome, and it is deliberately not reported as any of the three above: it is
 * neither a formatting problem, nor a broken pipeline, nor a visitor who left.
 */
import { Output, streamText, type LanguageModel } from "ai";
import { guardAnswer, REFUSAL_TEXT, scanPartial } from "./guard.ts";
import { buildPrompt } from "./prompt.ts";
import { assessRelevance, offTopicAnswer } from "./relevance.ts";
import { parseChatRequest } from "./request.ts";
import { answerSchema, textBlock } from "./response.ts";
import { resolveAnswer } from "./stream.ts";
import { CHAT_EVENTS, encodeSseEvent, SSE_HEADERS } from "./sse.ts";
import { attributionIds, type Retrieved } from "../db/retrieve.ts";

export type ChatHandlerDeps = {
  retrieveChunks: (query: string) => Promise<Retrieved[]>;
  /** Takes the already-validated model id and returns the model. S13: the id is the only thing that varies. */
  languageModel: (modelId: string) => LanguageModel;
};

/** Copy for a failed pipeline. The cause is logged server-side and never sent to the visitor. */
export const PIPELINE_ERROR_TEXT = "Something went wrong answering that. Please try again.";

function badRequest(error: string): Response {
  return Response.json({ error }, { status: 400 });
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
    const { message, modelId, locale } = parsed.value;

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
          const results = await deps.retrieveChunks(message);

          // The floor is checked before `sources` so the protocol keeps its invariant (one sources event,
          // first) while an off-topic answer claims no attribution: badges for chunks that grounded nothing
          // would tell the visitor a refusal came from the corpus. `topDistance` is logged so S13's
          // threshold can be re-measured from real traffic instead of re-guessed.
          const relevance = assessRelevance(results);
          if (!relevance.relevant) {
            console.info(`[chat] off topic, top-1 distance ${relevance.topDistance ?? "none"}`);
            send(CHAT_EVENTS.sources, { ids: [], model: modelId });
            // Skips generation, not the embedding: retrieval already paid for that one. T9 guards the spend.
            send(CHAT_EVENTS.done, { blocks: offTopicAnswer(locale).blocks, degraded: false });
            return;
          }
          send(CHAT_EVENTS.sources, { ids: attributionIds(results), model: modelId });

          // Every retrieved chunk goes into the context, not only the top one: the floor is a go/no-go
          // decision about the question, never a filter on the evidence.
          const { system, prompt } = buildPrompt({ question: message, results, locale });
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

          // A schema miss never appears here: measured, this stream completes clean and empty. See stream.ts.
          //
          // The guard runs on each partial BEFORE it is forwarded. Measured on this very pipeline, an answer
          // containing "salary" reached the client as `His salary at ` while the final answer was still
          // being written, so checking only the finished answer guards nothing the visitor has not read.
          let blockedRules: string[] | undefined;
          for await (const partial of result.partialOutputStream) {
            const hits = scanPartial(partial);
            if (hits.length > 0) {
              blockedRules = hits;
              break;
            }
            send(CHAT_EVENTS.answer, partial);
          }

          if (blockedRules !== undefined) {
            // Rule names only, never the matched text: the same privacy rule the corpus linter follows.
            console.warn("[chat] answer blocked by the output guard:", blockedRules.join(", "));
            // The generation is abandoned, so stop paying for the rest of it. This sets `upstream.signal`,
            // which is why the branch returns here instead of falling through to the catch below, where an
            // aborted signal reads as a visitor who closed the tab.
            upstream.abort();
            // `done` is the final answer by contract (T7), so the client replaces the partials it already
            // rendered. The partials it received are clean; the one that tripped the guard was never sent.
            send(CHAT_EVENTS.done, { blocks: [textBlock(REFUSAL_TEXT)], degraded: false });
            return;
          }

          // Checked BEFORE resolving the answer: a provider failure is not a formatting problem.
          if (streamError !== undefined) throw streamError;

          const answer = guardAnswer(await resolveAnswer(result));
          // `reason` is documented in response.ts as being for logs and traces, so it stays server-side.
          // A model that quietly stops honouring the schema has to be countable from the backend.
          if (answer.degraded) console.warn("[chat] degraded answer:", answer.reason);
          // Still checked after the partial scan: a term cut mid-word survives every partial it spans, so
          // the final answer is the only place the completed term is certain to be visible.
          if (answer.blocked) {
            console.warn("[chat] answer blocked by the output guard:", answer.rules.join(", "));
          }
          send(CHAT_EVENTS.done, { blocks: answer.blocks, degraded: answer.degraded });
        } catch (error) {
          if (clientGone || request.signal.aborted || upstream.signal.aborted) {
            // Ordinary navigation. Logging it as a failure would bury real provider and database errors in
            // the only failure signal this route emits.
            console.info("[chat] client disconnected before the answer finished");
          } else {
            console.error("[chat] pipeline failed:", error);
            // The stream is already open, so the failure is delivered as an event rather than a status code;
            // closing silently would leave the client waiting for an answer that will never arrive.
            send(CHAT_EVENTS.error, { error: PIPELINE_ERROR_TEXT });
          }
        } finally {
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
