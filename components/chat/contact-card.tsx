/**
 * `contact_card` (S5): the note, and a slot.
 *
 * The card carries NO address and NO booking URL, by design (response.ts): a hallucinated contact address
 * reaches a recruiter and looks correct. The design's placeholder address is on a different domain from the
 * real one (`rodasridar.dev`) and the owner has not confirmed the right one (S14), so none is written here. The address
 * and the booking link are app configuration; T13 fills the slot below and S10 forbids loading a booking
 * script in the initial page, which is why the slot is an empty element and not a link.
 */
import type { ScreenCopy } from "./copy.ts";

export function ContactCard({ copy, note }: { copy: ScreenCopy; note?: string }) {
  return (
    <section className="flex flex-col gap-sm rounded-lg border border-border bg-surface p-md">
      <h3 className="text-card-heading text-ink">{copy.contactTitle}</h3>
      {note !== undefined && <p className="whitespace-pre-wrap text-body text-ink-secondary">{note}</p>}
      <div data-slot="booking-cta" />
    </section>
  );
}
