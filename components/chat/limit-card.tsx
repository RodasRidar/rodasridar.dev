/**
 * S7's limit card: a spent window, told as the visitor having used the site as intended. It is not an error
 * and is styled as neither, which is why it has its own component and its own status (`limit`, never
 * folded into `error` or `unavailable`: one visitor must not be shown another's screen). Drawn as the
 * prototype's notice: a round icon, the words, and the booking CTA on the right from `sm` up.
 *
 * The booking CTA links to our own `/go/book` and renders only when booking is configured; S10 forbids a
 * booking script, so it is a plain anchor.
 */
import type { LimitState } from "../../lib/chat/client.ts";
import { BookingCta } from "./booking-cta.tsx";
import { Icon } from "./chip-icons.tsx";
import type { ScreenCopy } from "./copy.ts";

export function LimitCard({ copy, limit, bookingEnabled }: { copy: ScreenCopy; limit: LimitState; bookingEnabled: boolean }) {
  return (
    <section
      data-testid="limit-state"
      className="flex animate-card-reveal flex-col justify-between gap-md rounded-xl border border-border bg-surface p-md shadow-sm sm:flex-row sm:items-center"
    >
      <div className="flex items-start gap-sm">
        <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-pill bg-accent-soft text-accent">
          <Icon name="hand" className="size-5" />
        </span>
        <div className="flex flex-col gap-xxs">
          <h2 className="text-button font-semibold text-ink">{copy.limitTitle}</h2>
          <p className="text-caption text-pretty text-muted">{copy.limitBody}</p>
          <p className="text-caption text-muted">{copy.limitReset(limit.retryAfterSeconds)}</p>
        </div>
      </div>
      <BookingCta label={copy.bookingCta} from="limit" enabled={bookingEnabled} />
    </section>
  );
}
