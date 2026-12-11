/**
 * The home state (S14), laid out like the Stitch home screens: a glow, a cropped watermark, the top bar (the
 * layout's `SiteHeader`, absolute over the glow, hence the top padding), a
 * floating avatar over a short greeting, the input pill and one row of chips, and the counter underneath.
 *
 * Desktop stacks the hero, input and chips in the centre. On a phone the prototype pins the chips, the input
 * and the counter to the bottom as a dock, so `main` stops being a box (`max-md:contents`) and its two
 * children, the hero and the dock, become rows of the page column: the same elements, two layouts, no
 * duplicated input. The counter is drawn once per layout (one is `display: none`).
 */
import type { ChipId } from "../../lib/chat/input.ts";
import type { Counter } from "../../lib/chat/client.ts";
import { Avatar } from "./avatar.tsx";
import { ChatInput } from "./chat-input.tsx";
import { Icon } from "./chip-icons.tsx";
import { Chips } from "./chips.tsx";
import type { ScreenCopy } from "./copy.ts";
import { CounterLabel } from "./counter.tsx";
import { AVATAR_IMAGE } from "./images.ts";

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
    <div data-screen="home" className="bg-glow relative flex flex-1 flex-col justify-between overflow-hidden pt-16 md:pt-20">
      {/* Decorative cropped watermark. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute right-0 bottom-16 left-0 z-0 flex justify-center overflow-hidden select-none md:bottom-0"
      >
        <span className="translate-y-10 text-watermark-display tracking-tight whitespace-nowrap text-watermark opacity-[0.035] md:translate-y-12">
          RICHARD
        </span>
      </div>

      <main className="max-md:contents md:relative md:z-10 md:mx-auto md:flex md:w-full md:max-w-3xl md:flex-1 md:flex-col md:items-center md:justify-center md:gap-lg md:px-lg md:py-xl">
        <div className="flex w-full flex-col items-center gap-md text-center max-md:relative max-md:z-10 max-md:flex-1 max-md:justify-center max-md:px-md max-md:py-lg md:gap-lg">
          <div className="relative motion-safe:animate-float-avatar">
            <Avatar
              src={AVATAR_IMAGE}
              alt={copy.images.avatar}
              sizes="128px"
              eager
              framed
              className="size-24 shadow-md sm:size-28 md:size-32"
            />
            <span
              title={copy.availability}
              className="absolute right-0.5 bottom-0.5 size-3.5 rounded-pill border-2 border-surface bg-success md:right-1 md:bottom-1 md:size-4"
            >
              <span className="sr-only">{copy.availability}</span>
            </span>
          </div>
          <div className="flex flex-col items-center gap-xs">
            <h1 className="inline-flex items-center justify-center gap-xs text-hero-display-mobile text-balance text-ink md:text-hero-display">
              {copy.heroTitle}
              <Icon name="hand" className="size-7 origin-bottom text-accent motion-safe:animate-wave md:size-8" />
            </h1>
            <p className="max-w-measure text-body text-pretty text-ink-secondary md:text-body-large">
              {copy.heroSubtitle}
            </p>
          </div>
        </div>

        <div className="flex w-full flex-col gap-sm max-md:sticky max-md:bottom-0 max-md:z-20 max-md:border-t max-md:border-border max-md:bg-background-glass max-md:px-md max-md:pt-sm max-md:pb-md max-md:backdrop-blur-md md:items-center md:gap-lg">
          <div className="flex w-full flex-col gap-sm max-md:flex-col-reverse md:items-center md:gap-lg">
            <div className="w-full md:max-w-2xl">
              <ChatInput copy={copy} variant="home" disabled={disabled} onSubmit={onSubmitText} />
            </div>
            <Chips copy={copy} variant="inline" disabled={disabled} onPick={onPickChip} />
          </div>
          <div className="md:hidden">
            <CounterLabel copy={copy} counter={counter} />
          </div>
        </div>
      </main>

      <footer className="relative z-10 w-full px-lg py-md max-md:hidden">
        <CounterLabel copy={copy} counter={counter} />
      </footer>
    </div>
  );
}
