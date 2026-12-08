/**
 * The state of the one screen (T10, S14): `{ messages, status }` and the little that rides with them.
 *
 * A pure reducer, kept apart from the React component that owns it, for two reasons. The tests need to
 * drive the whole screen's behaviour without a DOM (the project's Vitest runs in Node), and T11 swaps the
 * thread's rendering without touching how an event becomes state. T11 added three things here, each pure so
 * it is provable without a renderer: the level the server sent, the partial text of an answer being written,
 * and the document names behind the attribution badge.
 *
 * The state names the S7 limit as its own status rather than folding it into `error`: the UI answers a
 * spent window with a card and a booking CTA, and a broken pipeline with a retry, and one visitor must
 * never be shown the other's screen.
 */
import {
  counterFromLimit,
  mergeCounter,
  type ChatClientEvent,
  type Counter,
  type LimitState,
} from "../../lib/chat/client.ts";
import type { AnswerLevel } from "../../lib/chat/level.ts";
import type { AnswerBlock } from "../../lib/chat/response.ts";

export type ChatMessage =
  | { id: string; role: "user"; text: string }
  | {
      id: string;
      role: "assistant";
      blocks: AnswerBlock[];
      degraded: boolean;
      sources: string[];
      /**
       * What the SERVER said about where the answer came from (level.ts). Absent for a degraded answer and for
       * a value the client did not recognise; never derived from `blocks`.
       */
      level?: AnswerLevel;
    };

export type ChatStatus = "idle" | "streaming" | "limit" | "unavailable" | "error";

export type ShellState = {
  messages: ChatMessage[];
  status: ChatStatus;
  /** `null` until the server has said anything about it; see `mergeCounter`. */
  counter: Counter | null;
  /**
   * True once a reading came from the answer stream (`sources` or a 429), which makes any later peek stale.
   *
   * The shell fires `GET /api/chat/limit` on mount and a submit independently produces a `sources` event
   * carrying a fresher counter, and nothing orders the two. A slow peek landing after that event replaced
   * `used: 1` with the pre-admit `used: 0`, so the footer showed one message fewer than the server was
   * enforcing — the opposite of what the endpoint exists for. A peek is never NEWER than a stream reading,
   * so it may fill an empty counter and never overwrite one the stream set. Aborting the mount fetch on
   * submit does not fix this: the response can already have resolved. (R4-001, review-7d19dd5a04bc5790.)
   */
  counterFromStream: boolean;
  /** Present only while `status` is `limit`: the facts the limit card needs. */
  limit: LimitState | null;
  /** Attribution for the answer being written, known before the first token (S3). */
  pendingSources: string[];
  /**
   * The prose of the answer being written, while it is being written (S4). Only text: see `partialTextOf`.
   * `undefined` means "show the cursor alone".
   */
  partialText: string | undefined;
};

export const initialShellState: ShellState = {
  messages: [],
  status: "idle",
  counter: null,
  counterFromStream: false,
  limit: null,
  pendingSources: [],
  partialText: undefined,
};

export type ShellAction =
  | { type: "submit"; id: string; text: string }
  | { type: "event"; id: string; event: ChatClientEvent }
  | { type: "counter"; counter: Counter | null };

/**
 * The text of a partial answer, or `undefined` when there is none to show.
 *
 * The `answer` event carries a deliberately UNVALIDATED partial (sse.ts, client.ts): it is the model's object
 * as it fills, and every field may be missing, half-written or the wrong type. So this reads it defensively
 * and returns text only when the first block is a `text` block whose `text` is a non-empty string.
 *
 * Structured blocks are not rendered from a partial on purpose. A half-built project card is a card with a
 * missing summary and no stack, which looks broken; half a sentence reads naturally. They appear on `done`.
 */
export function partialTextOf(partial: unknown): string | undefined {
  if (typeof partial !== "object" || partial === null) return undefined;
  const blocks = (partial as { blocks?: unknown }).blocks;
  if (!Array.isArray(blocks)) return undefined;
  const first: unknown = blocks[0];
  if (typeof first !== "object" || first === null) return undefined;
  const { type, text } = first as { type?: unknown; text?: unknown };
  return type === "text" && typeof text === "string" && text !== "" ? text : undefined;
}

/**
 * The documents behind an answer's chunk ids, for S3's badge: `RAG: 4castly`, not `4castly#_intro`.
 *
 * A chunk id is `<docId>#<sectionKey>[:<n>]` (lib/corpus/chunk.ts), so the document is everything before the
 * first `#`. Several chunks of one document are common (top-k lands on one project's sections) and must not
 * print the document repeatedly; the first appearance keeps its rank, which is retrieval's order. An id with
 * no document part is dropped rather than shown as an empty badge.
 */
export function attributedDocuments(ids: readonly string[]): string[] {
  const documents: string[] = [];
  for (const id of ids) {
    const document = id.split("#")[0] ?? "";
    if (document !== "" && !documents.includes(document)) documents.push(document);
  }
  return documents;
}

/** Home state while nothing has been said; the thread takes over on the first message (S14). */
export const isHome = (state: ShellState): boolean => state.messages.length === 0;

export function shellReducer(state: ShellState, action: ShellAction): ShellState {
  switch (action.type) {
    case "submit":
      return {
        ...state,
        messages: [...state.messages, { id: action.id, role: "user", text: action.text }],
        status: "streaming",
        limit: null,
        pendingSources: [],
        partialText: undefined,
      };
    case "counter":
      // From `GET /api/chat/limit`. A failed read must not erase a number the screen already has, and a
      // late one must not replace a fresher stream reading (see `counterFromStream`).
      if (action.counter === null || state.counterFromStream) return state;
      return { ...state, counter: mergeCounter(state.counter, action.counter) };
    case "event": {
      const event = action.event;
      switch (event.type) {
        case "sources":
          // A routed answer omits the counter fields, so `mergeCounter` returns the previous value. The
          // flag is still set: the stream has spoken, and the peek that may still be in flight is older.
          return {
            ...state,
            counter: mergeCounter(state.counter, event.counter),
            counterFromStream: true,
            pendingSources: event.ids,
          };
        case "answer":
          // Text only, and only while an answer is being written: a straggler after `limit` or `error` must not
          // resurrect a bubble for an answer the visitor was told will not arrive.
          return state.status === "streaming" ? { ...state, partialText: partialTextOf(event.partial) } : state;
        case "done":
          return {
            ...state,
            messages: [
              ...state.messages,
              {
                id: action.id,
                role: "assistant",
                blocks: event.answer.blocks,
                degraded: event.answer.degraded,
                sources: state.pendingSources,
                ...(event.level !== undefined ? { level: event.level } : {}),
              },
            ],
            status: "idle",
            pendingSources: [],
            partialText: undefined,
          };
        case "limit":
          return {
            ...state,
            status: "limit",
            limit: event.limit,
            counter: counterFromLimit(event.limit),
            counterFromStream: true,
            pendingSources: [],
            partialText: undefined,
          };
        case "unavailable":
          return { ...state, status: "unavailable", pendingSources: [], partialText: undefined };
        case "error":
          return { ...state, status: "error", pendingSources: [], partialText: undefined };
      }
    }
  }
}
