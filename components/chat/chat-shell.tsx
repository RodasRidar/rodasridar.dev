"use client";

/**
 * The one client component of the screen (S14): it owns `{ messages, status }`, and shows the home state
 * while there are no messages and the thread after the first one.
 *
 * T11's seam is `thread.tsx` and `blocks.tsx`. This file only wires: a chip and typed text both end in
 * `submit`, which builds the request with `buildChatRequest`, so S6's "same pipeline" is true by
 * construction and not by convention.
 */
import { useCallback, useEffect, useReducer, useRef } from "react";
import { fetchCounter, sendChat } from "../../lib/chat/client.ts";
import { buildChatRequest, type ChatInput as Input, type ChipId } from "../../lib/chat/input.ts";
import type { ChatLocale } from "../../lib/chat/request.ts";
import { ChatInput } from "./chat-input.tsx";
import { Chips } from "./chips.tsx";
import { SCREEN_COPY } from "./copy.ts";
import { CounterLabel } from "./counter.tsx";
import { HomeScreen } from "./home-screen.tsx";
import { initialShellState, isHome, shellReducer } from "./shell-state.ts";
import { Thread } from "./thread.tsx";

export function ChatShell({ locale }: { locale: ChatLocale }) {
  const copy = SCREEN_COPY[locale];
  const [state, dispatch] = useReducer(shellReducer, initialShellState);
  const counter = useRef(0);
  const inFlight = useRef<AbortController | null>(null);

  // First paint of the counter. `GET /api/chat/limit` only peeks, so loading the page spends nothing.
  useEffect(() => {
    const controller = new AbortController();
    void fetchCounter((...args) => fetch(...args), controller.signal).then((value) =>
      dispatch({ type: "counter", counter: value }),
    );
    return () => controller.abort();
  }, []);

  useEffect(() => () => inFlight.current?.abort(), []);

  const submit = useCallback(
    (input: Input) => {
      const request = buildChatRequest(input, { locale });
      const id = `m${(counter.current += 1)}`;
      dispatch({ type: "submit", id: `${id}u`, text: request.message });
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      void sendChat({
        request,
        fetch: (...args) => fetch(...args),
        signal: controller.signal,
        onEvent: (event) => dispatch({ type: "event", id: `${id}a`, event }),
      });
    },
    [locale],
  );

  const busy = state.status === "streaming";
  const onSubmitText = useCallback((text: string) => submit({ kind: "text", text }), [submit]);
  const onPickChip = useCallback((chip: ChipId) => submit({ kind: "chip", chip }), [submit]);

  if (isHome(state)) {
    return (
      <HomeScreen
        copy={copy}
        counter={state.counter}
        disabled={busy}
        onSubmitText={onSubmitText}
        onPickChip={onPickChip}
      />
    );
  }

  return (
    <main className="flex flex-1 flex-col items-center gap-lg px-md py-xl">
      <Thread copy={copy} messages={state.messages} status={state.status} limit={state.limit} />
      <div className="mt-auto flex w-full max-w-3xl flex-col gap-sm">
        <Chips copy={copy} variant="pills" disabled={busy} onPick={onPickChip} />
        <ChatInput copy={copy} disabled={busy} onSubmit={onSubmitText} />
        <CounterLabel copy={copy} counter={state.counter} />
      </div>
    </main>
  );
}
