/**
 * The booking call to action (S10): a plain anchor to our own `/go/book`, in a new tab so the conversation
 * survives the visitor going to book. It loads nothing from a third party, at any point.
 *
 * `enabled` is a BOOLEAN decided on the server (`getBookingUrl() !== undefined`), never a URL: the provider's
 * address does not reach the browser. When booking is not configured this renders nothing, because a button
 * that looks like a way to book and goes nowhere is worse than no button.
 *
 * `from` names the slot, so the funnel can tell which one converted. Not a client component: it has no state.
 */
export type BookingSlot = "contact" | "limit";

export function BookingCta({ label, from, enabled }: { label: string; from: BookingSlot; enabled: boolean }) {
  if (!enabled) return null;
  return (
    <a
      href={`/go/book?from=${from}`}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex w-fit items-center rounded-pill bg-accent px-md py-xs text-button text-white transition-opacity hover:opacity-90"
    >
      {label}
    </a>
  );
}
