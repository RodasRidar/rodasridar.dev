/**
 * The live counter (S7). Mounted in BOTH places already by `chat-shell.tsx` — the home footer and the chat
 * dock — not only the footer; T11 restyles the dock, it does not mount it (R2-002, review-7d19dd5a04bc5790).
 * `counterUnknown` is shown when the counter is `null`: the store could not be read, and a counter that
 * cannot read states the policy rather than inventing a number.
 */
import type { Counter } from "../../lib/chat/client.ts";
import type { ScreenCopy } from "./copy.ts";

export function CounterLabel({ copy, counter }: { copy: ScreenCopy; counter: Counter | null }) {
  return (
    <p className="text-center text-mono-label text-muted" aria-live="polite">
      {counter === null ? copy.counterUnknown : copy.counter(counter.used, counter.limit)}
    </p>
  );
}
