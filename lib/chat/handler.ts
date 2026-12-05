/**
 * The chat pipeline as a handler (T7, S1, S4, S13).
 *
 * Dependencies are injected so the whole route is testable offline: retrieval and the language model are
 * functions, and the real ones are wired in `app/api/chat/route.ts`. That is also why there is no `fetch`,
 * no `process.env` and no database import here.
 *
 * Order of work: validate, retrieve, then stream. Retrieval finishes before the response begins, which is
 * what lets the `sources` event go out first and the attribution badge render while the answer is written.
 */
import { Output, streamText, type LanguageModel } from "ai";
import { buildPrompt } from "./prompt.ts";
import { parseChatRequest } from "./request.ts";
import { answerSchema } from "./response.ts";
import { resolveAnswer } from "./stream.ts";
import { CHAT_EVENTS, encodeSseEvent, SSE_HEADERS } from "./sse.ts";
import type { Retrieved } from "../db/retrieve.ts";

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
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: Parameters<typeof encodeSseEvent>[0], data: unknown) =>
          controller.enqueue(encoder.encode(encodeSseEvent(event, data)));
        try {
          const results = await deps.retrieveChunks(message);
          send(CHAT_EVENTS.sources, { ids: results.map((r) => r.id), model: modelId });

          const { system, prompt } = buildPrompt({ question: message, results, locale });
          const result = streamText({
            model: deps.languageModel(modelId),
            system,
            prompt,
            output: Output.object({ schema: answerSchema }),
          });

          // A schema miss never appears here: measured, this stream completes clean and empty. See stream.ts.
          for await (const partial of result.partialOutputStream) send(CHAT_EVENTS.answer, partial);

          send(CHAT_EVENTS.done, await resolveAnswer(result));
        } catch (error) {
          // The stream is already open, so the failure is delivered as an event rather than a status code;
          // closing silently would leave the client waiting for an answer that will never arrive.
          console.error("[chat] pipeline failed:", error);
          send(CHAT_EVENTS.error, { error: PIPELINE_ERROR_TEXT });
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, { status: 200, headers: SSE_HEADERS });
  };
}
