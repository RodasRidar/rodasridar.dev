/**
 * `contact_card` (S5): the note, and a slot.
 *
 * The card carries NO address and NO booking URL, by design (response.ts): a hallucinated contact address
 * reaches a recruiter and looks correct. The design's placeholder address is on a different domain from the
 * real one (`rodasridar.dev`) and the owner has not confirmed the right one (S14), so none is written here. The address
 * and the booking link are app configuration. The CTA below links to our own `/go/book` and appears only
 * when booking is configured (`bookingEnabled`, a boolean decided on the server); S10 forbids loading a
 * booking script, so it is an anchor and nothing more.
 */
import { BookingCta } from "./booking-cta.tsx";
import type { ScreenCopy } from "./copy.ts";

export function ContactCard({ copy, note, bookingEnabled }: { copy: ScreenCopy; note?: string; bookingEnabled: boolean }) {
  return (
    <section className="flex flex-col gap-md rounded-xl border border-border bg-surface p-lg text-ink shadow-sm">
      <h3 className="text-card-heading text-ink">{copy.contactTitle}</h3>
      {note !== undefined && <p className="text-caption whitespace-pre-wrap text-muted">{note}</p>}
      <BookingCta label={copy.bookingCta} from="contact" enabled={bookingEnabled} />
    </section>
  );
}
