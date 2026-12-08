"use client";

/**
 * The five chips (S6). `variant="cards"` is the home screen's large cards with icons; `variant="pills"` is
 * the chat dock's compact horizontal scroller, which T11 mounts. One component, two layouts, one `onPick`:
 * a chip never has a code path of its own.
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
      <div className="no-scrollbar flex gap-xs overflow-x-auto">
        {CHIP_IDS.map((chip) => (
          <button
            key={chip}
            type="button"
            disabled={disabled}
            onClick={() => onPick(chip)}
            className="flex shrink-0 items-center gap-xs rounded-pill border border-border bg-surface px-md py-xs text-button text-ink disabled:opacity-40"
          >
            <ChipIcon chip={chip} className="size-4 text-accent" />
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
