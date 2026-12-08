/**
 * The home state (S14): hero, input pill, five chip cards, footer counter. Shown while there are no messages.
 */
import type { ChipId } from "../../lib/chat/input.ts";
import type { Counter } from "../../lib/chat/client.ts";
import { ChatInput } from "./chat-input.tsx";
import { Chips } from "./chips.tsx";
import type { ScreenCopy } from "./copy.ts";
import { CounterLabel } from "./counter.tsx";

export function HomeScreen({
  copy,
  counter,
  disabled,
  onSubmitText,
  onPickChip,
}: {
  copy: ScreenCopy;
  counter: Counter | null;
  disabled: boolean;
  onSubmitText: (text: string) => void;
  onPickChip: (chip: ChipId) => void;
}) {
  return (
    <main className="bg-glow flex flex-1 flex-col items-center justify-between gap-section px-md py-section">
      <div className="flex w-full max-w-3xl flex-1 flex-col items-center justify-center gap-xl text-center">
        <h1 className="text-hero-display-mobile leading-tight font-bold text-ink md:text-hero-display">
          {copy.heroTitle}
        </h1>
        <p className="max-w-xl text-body-large text-muted">{copy.heroSubtitle}</p>
        <ChatInput copy={copy} disabled={disabled} onSubmit={onSubmitText} />
        <Chips copy={copy} variant="cards" disabled={disabled} onPick={onPickChip} />
      </div>
      <footer>
        <CounterLabel copy={copy} counter={counter} />
      </footer>
    </main>
  );
}
