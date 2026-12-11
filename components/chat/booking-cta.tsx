/**
 * The booking call to action (S10): a plain anchor to our own `/go/book`, in a new tab so the conversation
 * survives the visitor going to book. It loads nothing from a third party, at any point.
 *
 * `enabled` is a BOOLEAN decided on the server (`getBookingUrl() !== undefined`), never a URL: the provider's
 * address does not reach the browser. When booking is not configured this renders nothing, because a button
 * that looks like a way to book and goes nowhere is worse than no button.
 *
 * `from` names the slot, so the funnel can tell which one converted. (`header` is the top bar's "Hire me";
 * until `app/go/book/route.ts` lists it in `SLOTS` the route logs it as `null`, which is harmless.)
 * Not a client component: it has no state.
 */
import { Icon } from "./chip-icons.tsx";

export type BookingSlot = "contact" | "limit" | "header";

export function BookingCta({
  label,
  from,
  enabled,
  icon = true,
}: {
  label: string;
  from: BookingSlot;
  enabled: boolean;
  icon?: boolean;
}) {
  if (!enabled) return null;
  return (
    <a
      href={`/go/book?from=${from}`}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex w-fit shrink-0 items-center gap-xs rounded-pill bg-primary px-md py-xs text-button whitespace-nowrap text-on-primary shadow-sm transition-opacity duration-150 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
    >
      {icon && <Icon name="calendar" className="size-4" />}
      {label}
    </a>
  );
}
