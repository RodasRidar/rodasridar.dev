/** The live counter (S7): the footer on the home screen, and the dock when T11 mounts it. */
import type { Counter } from "../../lib/chat/client.ts";
import type { ScreenCopy } from "./copy.ts";

export function CounterLabel({ copy, counter }: { copy: ScreenCopy; counter: Counter | null }) {
  return (
    <p className="text-mono-label text-muted" aria-live="polite">
      {counter === null ? copy.counterUnknown : copy.counter(counter.used, counter.limit)}
    </p>
  );
}
