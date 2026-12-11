"use client";

/**
 * The five chips (S6). `variant="inline"` is the home screen's row of icon-and-label chips (the prototype's
 * `chip-with-icon`: one row, shadow, a hover lift, scrolling sideways when it does not fit);
 * `variant="pills"` is the chat dock's smaller version of the same. BOTH are mounted by the shell's two
 * states. One component, two sizes, one `onPick`: a chip never has a code path of its own.
 *
 * `py-xxs` on the row is room for the lift and the shadow: a box that scrolls sideways also clips vertically.
 * The lift is `motion-safe:` so nothing moves for a visitor who asked for reduced motion. The chips' `hint`
 * strings are no longer drawn (the prototype has none); they stay in the copy as the tooltip.
 */
import { CHIP_IDS, type ChipId } from "../../lib/chat/input.ts";
import { ChipIcon } from "./chip-icons.tsx";
import type { ScreenCopy } from "./copy.ts";

export function Chips({
  copy,
  variant,
  disabled,
  hidden = [],
  onPick,
}: {
  copy: ScreenCopy;
  variant: "inline" | "pills";
  disabled: boolean;
  /** Chips already asked in this conversation: not drawn again. When none is left the row is not drawn. */
  hidden?: readonly ChipId[];
  onPick: (chip: ChipId) => void;
}) {
  const pills = variant === "pills";
  const shown = CHIP_IDS.filter((chip) => !hidden.includes(chip));
  if (shown.length === 0) return null;
  return (
    <nav
      aria-label={copy.chipsLabel}
      className={`no-scrollbar flex w-full items-center overflow-x-auto py-xxs ${
        pills ? "gap-xs" : "justify-start gap-xs md:flex-wrap md:justify-center md:gap-sm md:overflow-visible"
      }`}
    >
      {shown.map((chip) => (
        <button
          key={chip}
          type="button"
          disabled={disabled}
          title={copy.chips[chip].hint}
          onClick={() => onPick(chip)}
          className={`inline-flex shrink-0 items-center border border-border bg-surface whitespace-nowrap text-ink shadow-sm transition duration-150 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none disabled:opacity-40 ${
            pills
              ? "gap-xxs rounded-pill px-sm py-xxs text-caption hover:border-accent motion-safe:enabled:hover:-translate-y-0.5"
              : "gap-xs rounded-md px-sm py-xs text-button enabled:hover:shadow-md motion-safe:enabled:hover:-translate-y-0.5 md:px-md md:py-sm"
          }`}
        >
          <ChipIcon chip={chip} className={pills ? "size-3.5 text-accent" : "size-4 text-accent"} />
          {copy.chips[chip].label}
        </button>
      ))}
    </nav>
  );
}
