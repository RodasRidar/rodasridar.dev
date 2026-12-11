"use client";

/**
 * The one client component of the screen (S14): it owns `{ messages, status }`, and shows the home state
 * while there are no messages and the thread after the first one.
 *
 * T11's seam is `thread.tsx` and `blocks.tsx`; the dock lives here because it is layout, not content. This
 * file only wires: a chip and typed text both end in the
 * one `submit` of `submit.ts`, which builds the request with `buildChatRequest`, so S6's "same pipeline" is
 * true by construction and not by convention.
 *
 * The request lifecycle itself lives in `submit.ts`, not here. It used to be inline and therefore
 * unreachable by a test, since this project's test environment is `node` with no renderer (R3-002,
 * review-7d19dd5a04bc5790). What is left here is markup and state.
 */
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import { fetchCounter } from "../../lib/chat/client.ts";
import type { ChatInput as Input, ChipId } from "../../lib/chat/input.ts";
import type { ChatLocale } from "../../lib/chat/request.ts";
import { ChatInput } from "./chat-input.tsx";
import { Chips } from "./chips.tsx";
import { SCREEN_COPY } from "./copy.ts";
import { CounterLabel } from "./counter.tsx";
import { HomeScreen } from "./home-screen.tsx";
import { initialShellState, isHome, shellReducer } from "./shell-state.ts";
import { createSubmitter } from "./submit.ts";
import { Thread } from "./thread.tsx";

export function ChatShell({ locale, bookingEnabled }: { locale: ChatLocale; bookingEnabled: boolean }) {
  const copy = SCREEN_COPY[locale];
  const [state, dispatch] = useReducer(shellReducer, initialShellState);
  // `dispatch` from `useReducer` is stable, so this is built once per locale and not once per render.
  const submitter = useMemo(
    () => createSubmitter({ locale, dispatch, fetch: (...args) => fetch(...args) }),
    [locale],
  );

  // First paint of the counter. `GET /api/chat/limit` only peeks, so loading the page spends nothing.
  useEffect(() => {
    const controller = new AbortController();
    void fetchCounter((...args) => fetch(...args), controller.signal).then((value) =>
      dispatch({ type: "counter", counter: value }),
    );
    return () => controller.abort();
  }, []);

  useEffect(() => () => submitter.abort(), [submitter]);

  const submit = useCallback((input: Input) => void submitter.submit(input), [submitter]);

  // A new question (a chip or typed text) brings its turn to the top of the screen, so the visitor sees what
  // was sent and the answer arriving under it, instead of staying wherever the previous answer left the page.
  const questions = state.messages.filter((message) => message.role === "user").length;
  useEffect(() => {
    if (questions === 0) return;
    const turns = document.querySelectorAll("[data-turn]");
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    turns[turns.length - 1]?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  }, [questions]);

  // While the answer is written, and when it lands, keep its end in view: scroll just enough to clear the dock,
  // never so far that the top of the answer leaves the screen, and never when the visitor has scrolled away
  // from this turn (its top is below the fold).
  useEffect(() => {
    const turns = document.querySelectorAll("[data-turn]");
    const end = turns[turns.length - 1]?.lastElementChild;
    if (!end) return;
    const dockTop = document.querySelector("[data-dock]")?.getBoundingClientRect().top ?? window.innerHeight;
    const turnTop = turns[turns.length - 1]!.getBoundingClientRect().top;
    if (turnTop >= dockTop) return;
    const hidden = end.getBoundingClientRect().bottom - dockTop + 16;
    const room = end.getBoundingClientRect().top - 72;
    if (hidden <= 0 || room <= 0) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollBy({ top: Math.min(hidden, room), behavior: reduced || state.status === "streaming" ? "auto" : "smooth" });
  }, [state.messages, state.partialText, state.status]);

  const busy = state.status === "streaming";
  const onSubmitText = useCallback((text: string) => submit({ kind: "text", text }), [submit]);
  // A chip asked once leaves the dock: the visitor sees what is left to ask, not the same five again.
  const [asked, setAsked] = useState<readonly ChipId[]>([]);
  const onPickChip = useCallback(
    (chip: ChipId) => {
      setAsked((previous) => (previous.includes(chip) ? previous : [...previous, chip]));
      submit({ kind: "chip", chip });
    },
    [submit],
  );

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
    <div data-screen="chat" className="flex flex-1 flex-col">
      <main className="mx-auto flex w-full max-w-thread flex-1 flex-col items-center px-md pt-xl pb-xxl md:px-lg">
        <Thread
          copy={copy}
          messages={state.messages}
          status={state.status}
          limit={state.limit}
          partialText={state.partialText}
          bookingEnabled={bookingEnabled}
        />
      </main>
      {/* The dock (S6, S14). Sticky so the input stays under the thumb however long the thread grows, and
          translucent with a blur like the prototype's, so an answer scrolling beneath it stays readable
          behind the pills without showing through them. The five chips, the input and the counter are one
          unit: a visitor mid-conversation can ask another question, or see how many messages are left,
          without scrolling back. */}
      <div data-dock className="sticky bottom-0 z-30 w-full border-t border-border bg-background-glass backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-thread flex-col gap-xs px-md py-sm md:px-lg">
          <Chips copy={copy} variant="pills" disabled={busy} hidden={asked} onPick={onPickChip} />
          <ChatInput copy={copy} variant="dock" disabled={busy} onSubmit={onSubmitText} />
          <CounterLabel copy={copy} counter={state.counter} />
        </div>
      </div>
    </div>
  );
}
