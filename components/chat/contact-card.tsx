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
import { Icon, type ExtraIconName } from "./chip-icons.tsx";
import type { ScreenCopy } from "./copy.ts";

const LINK_ICON: Record<(typeof CONTACT_LINKS)[number]["id"], ExtraIconName> = {
  email: "mail",
  linkedin: "badge",
  github: "code",
};

/**
 * Title and note on the left with the availability pill on the right, the three links as one row of chips
 * (wrapping onto a second line when the card is narrow), then the booking CTA. The email shows its address; the other two show their name,
 * because the full URL is the `href`'s business and a long path would break the row.
 */
export function ContactCard({ copy, note, bookingEnabled }: { copy: ScreenCopy; note?: string; bookingEnabled: boolean }) {
  return (
    <section className="flex flex-col gap-md rounded-xl border border-border bg-surface p-md text-ink shadow-sm md:p-lg">
      <div className="flex flex-wrap items-start justify-between gap-sm">
        <div className="flex min-w-0 flex-col gap-xxs">
          <h3 className="text-card-heading text-ink">{copy.contactTitle}</h3>
          {note !== undefined && <p className="text-caption whitespace-pre-wrap text-muted">{note}</p>}
        </div>
        <span className="inline-flex items-center gap-xs rounded-pill bg-accent-soft px-sm py-xxs font-mono text-mono-label text-ink">
          <span aria-hidden className="size-2 rounded-pill bg-success" />
          {copy.availability}
        </span>
      </div>
      <ul className="flex flex-wrap gap-xs">
        {CONTACT_LINKS.map((link) => (
          <li key={link.id} className="max-w-full">
            <a
              href={link.href}
              {...(link.id === "email" ? {} : { target: "_blank", rel: "noopener noreferrer" })}
              className="flex items-center gap-xs rounded-md bg-surface-subtle px-sm py-xs text-button text-ink transition-opacity hover:opacity-80 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
            >
              <Icon name={LINK_ICON[link.id]} className="size-4 shrink-0 text-accent" />
              <span className="min-w-0 break-all">{link.id === "email" ? link.text : link.label}</span>
            </a>
          </li>
        ))}
      </ul>
      <BookingCta label={copy.bookingCta} from="contact" enabled={bookingEnabled} />
    </section>
  );
}
