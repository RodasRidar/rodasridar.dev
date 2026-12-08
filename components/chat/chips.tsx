"use client";

/**
 * The five chips (S6). `variant="cards"` is the home screen's large cards with icons; `variant="pills"` is
 * the chat dock's compact horizontal scroller. BOTH are mounted by `chat-shell.tsx` already: the pills shipped
 * unstyled-but-tokened in T10 so the dock worked, and T11 restyled them (smaller, one row that scrolls
 * sideways with the scrollbar hidden) rather than mounting them. The comment here
 * used to say T11 mounts the pills, which would have had T11 looking for dead code (R2-002,
 * review-7d19dd5a04bc5790). One component, two layouts, one `onPick`: a chip never has a code path of its own.
 */
import { CHIP_IDS, type ChipId } from "../../lib/chat/input.ts";
import { ChipIcon } from "./chip-icons.tsx";
import type { ScreenCopy } from "./copy.ts";

export function Chips({
  copy,
  variant,
  disabled,
  onPick,
}: {
  copy: ScreenCopy;
  variant: "cards" | "pills";
  disabled: boolean;
  onPick: (chip: ChipId) => void;
}) {
  if (variant === "pills") {
    return (
      <div role="group" aria-label={copy.chipsLabel} className="no-scrollbar flex gap-xs overflow-x-auto">
        {CHIP_IDS.map((chip) => (
          <button
            key={chip}
            type="button"
            disabled={disabled}
            onClick={() => onPick(chip)}
            className="flex shrink-0 items-center gap-xs rounded-pill border border-border bg-surface px-sm py-xxs text-caption whitespace-nowrap text-ink transition-colors hover:border-accent disabled:opacity-40"
          >
            <ChipIcon chip={chip} className="size-3.5 text-accent" />
            {copy.chips[chip].label}
          </button>
        ))}
      </div>
    );
  }
  return (
    <div className="grid w-full grid-cols-2 gap-sm sm:grid-cols-3 md:grid-cols-5">
      {CHIP_IDS.map((chip) => (
        <button
          key={chip}
          type="button"
          disabled={disabled}
          onClick={() => onPick(chip)}
          className="flex flex-col items-start gap-xs rounded-lg border border-border bg-surface p-md text-left transition-colors hover:border-accent disabled:opacity-40"
        >
          <ChipIcon chip={chip} className="size-6 text-accent" />
          <span className="text-card-heading text-ink">{copy.chips[chip].label}</span>
          <span className="text-caption text-muted">{copy.chips[chip].hint}</span>
        </button>
      ))}
    </div>
  );
}
