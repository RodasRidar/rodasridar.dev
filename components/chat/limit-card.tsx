/**
 * S7's limit card: a spent window, told as the visitor having used the site as intended. It is not an error
 * and is styled as neither, which is why it has its own component and its own status (`limit`, never
 * folded into `error` or `unavailable`: one visitor must not be shown another's screen).
 *
 * The booking CTA links to our own `/go/book` and renders only when booking is configured; S10 forbids a
 * booking script, so it is a plain anchor.
 */
import type { LimitState } from "../../lib/chat/client.ts";
import { BookingCta } from "./booking-cta.tsx";
import type { ScreenCopy } from "./copy.ts";

export function LimitCard({ copy, limit, bookingEnabled }: { copy: ScreenCopy; limit: LimitState; bookingEnabled: boolean }) {
  return (
    <section data-testid="limit-state" className="flex flex-col gap-sm rounded-lg border border-border bg-surface p-md">
      <h2 className="text-card-heading text-ink">{copy.limitTitle}</h2>
      <p className="text-body text-ink-secondary">{copy.limitBody}</p>
      <p className="text-caption text-muted">{copy.limitReset(limit.retryAfterSeconds)}</p>
      <BookingCta label={copy.bookingCta} from="limit" enabled={bookingEnabled} />
    </section>
  );
}
