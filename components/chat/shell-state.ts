/**
 * The state of the one screen (T10, S14): `{ messages, status }` and the little that rides with them.
 *
 * A pure reducer, kept apart from the React component that owns it, for two reasons. The tests need to
 * drive the whole screen's behaviour without a DOM (the project's Vitest runs in Node), and T11 swaps the
 * thread's rendering without touching how an event becomes state. T11 edits `thread.tsx` and `blocks.tsx`;
 * nothing in here needs to change for it.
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
import type { AnswerBlock } from "../../lib/chat/response.ts";

export type ChatMessage =
  | { id: string; role: "user"; text: string }
  | { id: string; role: "assistant"; blocks: AnswerBlock[]; degraded: boolean; sources: string[] };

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
};

export const initialShellState: ShellState = {
  messages: [],
  status: "idle",
  counter: null,
  counterFromStream: false,
  limit: null,
  pendingSources: [],
};

export type ShellAction =
  | { type: "submit"; id: string; text: string }
  | { type: "event"; id: string; event: ChatClientEvent }
  | { type: "counter"; counter: Counter | null };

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
          return state; // T11 renders partials; T10 shows the cursor until `done` replaces them.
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
              },
            ],
            status: "idle",
            pendingSources: [],
          };
        case "limit":
          return {
            ...state,
            status: "limit",
            limit: event.limit,
            counter: counterFromLimit(event.limit),
            counterFromStream: true,
            pendingSources: [],
          };
        case "unavailable":
          return { ...state, status: "unavailable", pendingSources: [] };
        case "error":
          return { ...state, status: "error", pendingSources: [] };
      }
    }
  }
}
