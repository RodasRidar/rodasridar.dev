/**
 * The top bar, rendered ONCE by the per-locale layout, which also passes the switcher in (tests/i18n.test.ts pins that it lives there
 * and not in the shell), so it is the same server markup in both of S14's states. It takes the prototype's
 * two forms by CSS alone: the shell marks its root `data-screen="home"` or `data-screen="chat"`, and
 * `group-has-[[data-screen=chat]]/body` (the layout's `<body className="group/body">`) switches this bar.
 *   - home: absolute over the glow, logo on the left, language switcher and the "Hire me" pill on the right;
 *   - chat: sticky, blurred, with a bottom rule, and the logo is followed by a rule and the name (no portrait here, by the
 *     owner's decision; the thread already shows it beside every answer).
 * The variant is written out in every class: Tailwind scans text and generates nothing for an interpolated one.
 *
 * Holds no state. "Hire me" is the booking CTA (S10), handed the server's boolean, so it is absent when
 * booking is not configured and goes through `/go/book` when it is. The logo goes to this language's home,
 * which in the chat state also ends the conversation (a new page load), as the prototype's "Back to Home" does.
 */
import Link from "next/link";
import type { ChatLocale } from "../../lib/chat/request.ts";
import { BookingCta } from "./booking-cta.tsx";
import { BrandLogo } from "./brand-logo.tsx";
import { SCREEN_COPY } from "./copy.ts";
import type { ReactNode } from "react";

export function SiteHeader({
  locale,
  bookingEnabled,
  children,
}: {
  locale: ChatLocale;
  bookingEnabled: boolean;
  /** The language switcher, placed by the layout that renders it (tests/i18n.test.ts). */
  children?: ReactNode;
}) {
  const copy = SCREEN_COPY[locale];
  return (
    <header
      className="absolute top-0 right-0 left-0 z-30 w-full border-b border-transparent group-has-[[data-screen=chat]]/body:sticky group-has-[[data-screen=chat]]/body:border-border group-has-[[data-screen=chat]]/body:bg-background-glass group-has-[[data-screen=chat]]/body:backdrop-blur-md"
    >
      <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-xs px-md py-sm md:gap-md md:px-lg md:py-md md:group-has-[[data-screen=chat]]/body:py-sm">
        <div className="flex min-w-0 items-center gap-xs md:gap-sm">
          <Link
            href={`/${locale}`}
            aria-label={copy.homeLabel}
            className="inline-flex rounded-sm focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          >
            <BrandLogo className="size-7 rounded-xs object-contain md:size-8" />
          </Link>
          <span aria-hidden className="hidden h-4 w-px bg-border group-has-[[data-screen=chat]]/body:md:block" />
          <div className="hidden min-w-0 items-center gap-xs group-has-[[data-screen=chat]]/body:flex">
            <span className="truncate text-caption font-semibold text-ink md:text-button">
              Richard<span className="max-sm:hidden"> Rodas</span>
            </span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-xs md:gap-sm">
          {children}
          <BookingCta label={copy.hireMe} from="header" enabled={bookingEnabled} icon={false} />
        </div>
      </div>
    </header>
  );
}
