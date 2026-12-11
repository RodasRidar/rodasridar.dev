/**
 * The live counter (S7), set in the prototype's footer style (micro, muted, tabular figures). Mounted in BOTH
 * places by the shell's two states: the home footer (and, on a phone, the home dock) and the chat dock.
 * `counterUnknown` is shown when the counter is `null`: the store could not be read, and a counter that
 * cannot read states the policy rather than inventing a number.
 */
import type { Counter } from "../../lib/chat/client.ts";
import type { ScreenCopy } from "./copy.ts";

export function CounterLabel({ copy, counter }: { copy: ScreenCopy; counter: Counter | null }) {
  return (
    <p className="text-center text-micro text-muted tabular-nums" aria-live="polite">
      {counter === null ? copy.counterUnknown : copy.counter(counter.used, counter.limit)}
    </p>
  );
}
