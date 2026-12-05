/**
 * The client contract for a streamed answer (T7, S4).
 *
 * A small explicit Server-Sent Events protocol rather than the AI SDK's UI stream. S13 keeps this a visible
 * retrieval pipeline rather than a framework call, and the same reasoning applies one layer up: a reviewer
 * reading the repository should be able to see what the browser receives. It also keeps T11 free to render
 * the thread however the design needs, instead of being bound to one hook's wire format.
 *
 * Four events, in this order:
 *   sources  exactly once, FIRST, before generation: `{ ids, model }`. S3's attribution badge is known from
 *            retrieval, so it renders while the answer is still being written.
 *   answer   zero or more partial payloads as the object fills.
 *   done     exactly once on success: `{ blocks, degraded, reason? }`, the validated answer.
 *   error    instead of `done` when the pipeline failed, so the client is never left on an open stream.
 */
export const CHAT_EVENTS = {
  sources: "sources",
  answer: "answer",
  done: "done",
  error: "error",
} as const;

export type ChatEventName = (typeof CHAT_EVENTS)[keyof typeof CHAT_EVENTS];

/**
 * `JSON.stringify` escapes newlines inside strings, so one payload is always one `data:` line. A raw
 * newline there would terminate the event early and split one payload into two broken ones.
 */
export function encodeSseEvent(event: ChatEventName, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** Headers that keep an SSE response unbuffered and uncached on the way to the browser. */
export const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
} as const;
