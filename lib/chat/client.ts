/**
 * The browser side of the chat protocol (T10, S4, S5, S7).
 *
 * Framework-free and free of globals: no React, no `window`, and `fetch` is INJECTED. T11 consumes this
 * unchanged, and the tests drive it with a `Response` built from a string, so the whole contract the
 * browser depends on is exercised without a browser or a server.
 *
 * It reads exactly the four events `sse.ts` defines (`sources`, `answer`, `done`, `error`) and the two
 * non-stream answers `handler.ts` can give before the stream opens:
 *
 *   429  the visitor spent their ten messages  -> a `limit` event, the S7 limit state. NOT a generic error:
 *        the UI answers it with a card and a booking CTA, and an error toast would tell a visitor who used
 *        the site as intended that something broke.
 *   503  the rate-limit store is down          -> an `unavailable` event. The site is broken, the visitor
 *        did nothing; the two must not be shown as the same thing (the handler tells them apart for the
 *        same reason).
 *
 * One consumer-facing stream of events regardless of which door the request came through, so the thread
 * has one code path for an answer that was generated, one that was routed locally (route-input.ts) and one
 * that was refused.
 */
import { CHAT_EVENTS, type ChatEventName } from "./sse.ts";
import { isAnswerLevel, type AnswerLevel } from "./level.ts";
import { parseAnswer, type ParsedAnswer } from "./response.ts";
import type { ChatRequest } from "./request.ts";

/** What `sources` may carry for the counter. Every field is optional: see `mergeCounter`. */
export type CounterUpdate = { limit?: number; used?: number; remaining?: number };

/** The visitor's counter as the UI holds it. `null` until the server has said anything about it. */
export type Counter = { limit: number; used: number; remaining: number };

export type LimitState = {
  limit: number;
  used: number;
  remaining: number;
  /** Epoch ms at which the oldest counted message ages out. */
  resetAt: number;
  retryAfterSeconds: number;
};

export type ChatClientEvent =
  | { type: "sources"; ids: string[]; model: string; counter: CounterUpdate }
  /** A partial payload as the object fills. Unvalidated by design: `done` replaces it with the real answer. */
  | { type: "answer"; partial: unknown }
  /** `level` is provenance the SERVER decided (level.ts); absent for a degraded answer or an unknown value. */
  | { type: "done"; answer: ParsedAnswer; level?: AnswerLevel }
  | { type: "limit"; limit: LimitState }
  | { type: "unavailable" }
  | { type: "error"; reason: "pipeline" | "http" | "network" | "stream"; message?: string };

/**
 * The counter after a `sources` event. A field the server did not send means "no new information", never
 * zero: a locally routed answer never consults the window (handler.ts), so reading its missing `used` as 0
 * would reset the visitor's counter to "0 / 10" on the very click that cost them nothing.
 *
 * All three fields are needed to display a counter, so a partial update on top of nothing stays `null`
 * rather than being completed with a guess.
 */
export function mergeCounter(previous: Counter | null, update: CounterUpdate): Counter | null {
  const limit = update.limit ?? previous?.limit;
  const used = update.used ?? previous?.used;
  const remaining = update.remaining ?? previous?.remaining;
  if (limit === undefined || used === undefined || remaining === undefined) return previous;
  return { limit, used, remaining };
}

/** A counter from the 429 body, which is the one place the client learns the window is spent. */
export function counterFromLimit(limit: LimitState): Counter {
  return { limit: limit.limit, used: limit.used, remaining: limit.remaining };
}

type SseRecord = { event: string; data: string };

/** One blank-line-terminated block into `{ event, data }`; `undefined` for a comment or an empty block. */
function parseBlock(block: string): SseRecord | undefined {
  let event = "message";
  const data: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith(":")) continue;
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
  }
  return data.length === 0 ? undefined : { event, data: data.join("\n") };
}

/**
 * Server-Sent Events from a byte stream. Events are split on a blank line, and a chunk boundary can fall
 * anywhere (mid-line, mid-multibyte-character), so decoding is streamed and the tail is carried over.
 */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseRecord> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? "";
      for (const block of blocks) {
        const record = parseBlock(block);
        if (record !== undefined) yield record;
      }
      if (done) break;
    }
    const tail = parseBlock(buffer);
    if (tail !== undefined) yield tail;
  } finally {
    reader.releaseLock();
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const finite = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/** The counter fields of a `sources` payload, each kept only if it is a real number. */
function counterOf(data: Record<string, unknown>): CounterUpdate {
  const update: CounterUpdate = {};
  const limit = finite(data.limit);
  const used = finite(data.used);
  const remaining = finite(data.remaining);
  if (limit !== undefined) update.limit = limit;
  if (used !== undefined) update.used = used;
  if (remaining !== undefined) update.remaining = remaining;
  return update;
}

/** A 429 body into the limit state, or `undefined` when the body is not the shape the handler sends. */
export function parseLimitBody(body: unknown): LimitState | undefined {
  if (!isRecord(body)) return undefined;
  const limit = finite(body.limit);
  const used = finite(body.used);
  const remaining = finite(body.remaining);
  const resetAt = finite(body.resetAt);
  const retryAfterSeconds = finite(body.retryAfterSeconds);
  if ([limit, used, remaining, resetAt, retryAfterSeconds].some((v) => v === undefined)) return undefined;
  return { limit: limit!, used: used!, remaining: remaining!, resetAt: resetAt!, retryAfterSeconds: retryAfterSeconds! };
}

/**
 * Turn one response into events. Emits nothing and throws nothing for a visitor who navigated away
 * (`signal` aborted): that is not an error, and a toast for it would greet them on the next page.
 */
export async function readChatResponse(
  response: Response,
  onEvent: (event: ChatClientEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (response.status === 429) {
    const limit = parseLimitBody(await response.json().catch(() => undefined));
    // A 429 that does not carry the facts is still a limit, but not one the card can fill in; it falls to
    // a plain error rather than inventing numbers for it.
    onEvent(limit ? { type: "limit", limit } : { type: "error", reason: "http", message: "rate_limited" });
    return;
  }
  if (response.status === 503) {
    onEvent({ type: "unavailable" });
    return;
  }
  if (!response.ok || response.body === null) {
    onEvent({ type: "error", reason: "http", message: String(response.status) });
    return;
  }

  let finished = false;
  try {
    for await (const record of readSse(response.body)) {
      let data: unknown;
      try {
        data = JSON.parse(record.data);
      } catch {
        continue; // One unreadable event must not take the rest of the answer down with it.
      }
      const name = record.event as ChatEventName;
      if (name === CHAT_EVENTS.sources && isRecord(data)) {
        const ids = Array.isArray(data.ids) ? data.ids.filter((id): id is string => typeof id === "string") : [];
        onEvent({ type: "sources", ids, model: typeof data.model === "string" ? data.model : "", counter: counterOf(data) });
      } else if (name === CHAT_EVENTS.answer) {
        onEvent({ type: "answer", partial: data });
      } else if (name === CHAT_EVENTS.done && isRecord(data)) {
        // Validated again here. The server already did, but the client renders what it receives and the
        // schema is the only thing standing between a malformed payload and a component that expects shape.
        //
        // The server's own `degraded` flag is OR-ed in rather than recomputed, and this is not belt and
        // braces: a degraded answer IS a valid single text block by construction, so re-parsing one reports
        // CLEAN. Dropping the flag made the UI record a fallback as a real answer, and no amount of
        // re-validation can recover it — only the server knows its model returned prose. Degrading is
        // one-way: either side saying so makes it so. `reason` exists only on the server's side, so it is
        // carried when the client did not degrade on its own. (R3-001, review review-7d19dd5a04bc5790.)
        const parsed = parseAnswer({ blocks: data.blocks });
        const answer: ParsedAnswer = parsed.degraded
          ? parsed
          : data.degraded === true
            ? { blocks: parsed.blocks, degraded: true, ...(typeof data.reason === "string" ? { reason: data.reason } : {}) }
            : parsed;
        // The level is read, validated, and never derived. An unknown string is no level. A degraded answer
        // carries none whichever side noticed the degradation: this side may have degraded a payload the
        // server called structured, and a label on that would describe an answer the visitor is not reading.
        const level = !answer.degraded && isAnswerLevel(data.level) ? data.level : undefined;
        onEvent({ type: "done", answer, ...(level !== undefined ? { level } : {}) });
        finished = true;
      } else if (name === CHAT_EVENTS.error) {
        onEvent({ type: "error", reason: "pipeline", message: isRecord(data) && typeof data.error === "string" ? data.error : undefined });
        finished = true;
      }
    }
  } catch (error) {
    if (signal?.aborted) return;
    onEvent({ type: "error", reason: "stream", message: error instanceof Error ? error.message : undefined });
    return;
  }
  // A stream that closes with neither `done` nor `error` is a connection that died, not an answer.
  if (!finished && !signal?.aborted) onEvent({ type: "error", reason: "stream" });
}

export type SendChatOptions = {
  request: ChatRequest;
  onEvent: (event: ChatClientEvent) => void;
  /** Injected so tests need no network and the caller decides the base URL. */
  fetch: typeof fetch;
  signal?: AbortSignal;
  endpoint?: string;
};

/** `POST /api/chat` and relay its events. Never rejects: every failure is an event. */
export async function sendChat({ request, onEvent, fetch: doFetch, signal, endpoint = "/api/chat" }: SendChatOptions): Promise<void> {
  let response: Response;
  try {
    response = await doFetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
      signal,
    });
  } catch {
    if (!signal?.aborted) onEvent({ type: "error", reason: "network" });
    return;
  }
  await readChatResponse(response, onEvent, signal);
}

/** The counter the footer shows on first paint, from `GET /api/chat/limit`. `null` when it cannot be read. */
export async function fetchCounter(doFetch: typeof fetch, signal?: AbortSignal): Promise<Counter | null> {
  try {
    const response = await doFetch("/api/chat/limit", { signal });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    if (!isRecord(body)) return null;
    return mergeCounter(null, counterOf(body));
  } catch {
    return null;
  }
}
