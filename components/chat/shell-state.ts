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
  /** Present only while `status` is `limit`: the facts the limit card needs. */
  limit: LimitState | null;
  /** Attribution for the answer being written, known before the first token (S3). */
  pendingSources: string[];
};

export const initialShellState: ShellState = {
  messages: [],
  status: "idle",
  counter: null,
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
      // From `GET /api/chat/limit`. A failed read must not erase a number the screen already has.
      return action.counter === null ? state : { ...state, counter: mergeCounter(state.counter, action.counter) };
    case "event": {
      const event = action.event;
      switch (event.type) {
        case "sources":
          return { ...state, counter: mergeCounter(state.counter, event.counter), pendingSources: event.ids };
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
          return { ...state, status: "limit", limit: event.limit, counter: counterFromLimit(event.limit), pendingSources: [] };
        case "unavailable":
          return { ...state, status: "unavailable", pendingSources: [] };
        case "error":
          return { ...state, status: "error", pendingSources: [] };
      }
    }
  }
}
