/**
 * `contact_card` (S5): the note, the owner's contact links, and a slot.
 *
 * The block itself carries NO address and NO booking URL, by design (response.ts): a hallucinated contact
 * address reaches a recruiter and looks correct. The links come from `lib/contact.ts`, owner-supplied
 * configuration, so they are always the real ones whatever the model said. The booking CTA below links to our
 * own `/go/book` and appears only when booking is configured (`bookingEnabled`, a boolean decided on the
 * server); S10 forbids loading a booking script, so it is an anchor and nothing more.
 */
import { CONTACT_LINKS } from "../../lib/contact.ts";
import { BookingCta } from "./booking-cta.tsx";
import type { ScreenCopy } from "./copy.ts";

export function ContactCard({ copy, note, bookingEnabled }: { copy: ScreenCopy; note?: string; bookingEnabled: boolean }) {
  return (
    <section className="flex flex-col gap-md rounded-xl border border-border bg-surface p-lg text-ink shadow-sm">
      <h3 className="text-card-heading text-ink">{copy.contactTitle}</h3>
      {note !== undefined && <p className="text-caption whitespace-pre-wrap text-muted">{note}</p>}
      <ul className="flex flex-col gap-xs">
        {CONTACT_LINKS.map((link) => (
          <li key={link.id} className="flex flex-wrap items-baseline gap-xs text-body">
            <span className="text-caption text-muted">{link.label}</span>
            <a
              href={link.href}
              {...(link.id === "email" ? {} : { target: "_blank", rel: "noopener noreferrer" })}
              className="text-ink underline underline-offset-4 hover:opacity-80 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
            >
              {link.text}
            </a>
          </li>
        ))}
      </ul>
      <BookingCta label={copy.bookingCta} from="contact" enabled={bookingEnabled} />
    </section>
  );
}
