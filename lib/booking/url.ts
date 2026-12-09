/**
 * The booking adapter (S10): the one place that knows where a visitor goes to book a call.
 *
 * Returns a validated `https:` URL, or `undefined` when booking is not configured or the configured value is
 * unusable. `undefined` is a real answer and callers act on it: `/go/book` is a 404 and the CTA does not
 * render. A malformed value never becomes an `href` a visitor could click into nothing, and `javascript:`,
 * `data:` and plain `http:` are refused outright.
 *
 * Nothing here names a provider. Switching providers is changing `BOOKING_URL` in the environment. The
 * variable is server-only (no `NEXT_PUBLIC_` prefix) so the provider's address never reaches the browser
 * bundle; the browser only ever sees our own `/go/book`.
 *
 * The env is injectable so a test needs no `process.env` mutation.
 */
export function getBookingUrl(env: Record<string, string | undefined> = process.env): string | undefined {
  const raw = env.BOOKING_URL?.trim();
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  return url.protocol === "https:" ? url.href : undefined;
}
