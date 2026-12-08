/**
 * The shell's request lifecycle, outside the component on purpose (R3-002, review-7d19dd5a04bc5790).
 *
 * It used to live inside `ChatShell`, where nothing could reach it: this project's test environment is
 * deliberately `node` with no DOM and no renderer, so the wiring between `sendChat`'s events and
 * `shellReducer` was the one part of the screen with no test at any level. The reviewer was right that the
 * answer is not to add a renderer for it. A request lifecycle is not rendering — it holds the message-id
 * sequence, owns the in-flight request, and translates events into actions — so it belongs in a plain
 * module the component calls, and the component is left with markup and state. Container and presentational,
 * which is also what makes the hole below provable.
 *
 * Pure in the sense that matters: `fetch` and `send` are injected, so a test needs neither a network nor a
 * browser. Not pure in the sense of stateless — it owns the id counter and the AbortController, because
 * those are exactly the things a test has to be able to observe.
 */
import { sendChat, type SendChatOptions } from "../../lib/chat/client.ts";
import { buildChatRequest, type ChatInput } from "../../lib/chat/input.ts";
import type { ChatLocale } from "../../lib/chat/request.ts";
import type { ShellAction } from "./shell-state.ts";

export type SubmitterOptions = {
  locale: ChatLocale;
  dispatch: (action: ShellAction) => void;
  fetch: typeof fetch;
  /** Injected so a test proves the wiring without a network. Defaults to the real client. */
  send?: (options: SendChatOptions) => Promise<void>;
};

export type Submitter = {
  submit: (input: ChatInput) => Promise<void>;
  /** Aborts whatever is in flight. The component calls it on unmount. */
  abort: () => void;
};

export function createSubmitter({ locale, dispatch, fetch: doFetch, send = sendChat }: SubmitterOptions): Submitter {
  // The message-id sequence. Named for what it is: `ShellState.counter` is the visitor's rate-limit counter
  // and the two have nothing to do with each other (R2-001).
  let nextMessageId = 0;
  let inFlight: AbortController | null = null;

  return {
    async submit(input) {
      const request = buildChatRequest(input, { locale });
      // Dispatched BEFORE the request leaves, so the visitor's own message is on screen while it waits.
      const id = `m${(nextMessageId += 1)}`;
      dispatch({ type: "submit", id: `${id}u`, text: request.message });

      // One request at a time. The previous one is abandoned rather than raced: its events would arrive
      // tagged with the older id and append an answer under a message the visitor has already moved past.
      inFlight?.abort();
      const controller = new AbortController();
      inFlight = controller;

      let emitted = false;
      await send({
        request,
        fetch: doFetch,
        signal: controller.signal,
        onEvent: (event) => {
          emitted = true;
          dispatch({ type: "event", id: `${id}a`, event });
        },
      });

      // `sendChat` never rejects: every failure is an event. So a return with NO event is the one shape that
      // leaves `status` on `streaming` forever — a cursor with nobody writing behind it and no way out but a
      // reload. An abort is the exception, and only the exception: there, another submit has already taken
      // over and dispatched its own `submit`, so adding an error here would overwrite a live request's state.
      if (!emitted && !controller.signal.aborted) {
        dispatch({ type: "event", id: `${id}a`, event: { type: "error", reason: "stream" } });
      }
    },
    abort() {
      inFlight?.abort();
    },
  };
}
