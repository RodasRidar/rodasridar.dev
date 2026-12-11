import { connection } from "next/server";
import { getBookingUrl } from "../../../lib/booking/url.ts";

/**
 * `GET /go/book`: the first-party hop that makes the booking-CTA click measurable (S10, L36).
 *
 * The visitor's click becomes a server request on its way out, which the platform logs; no analytics script
 * is needed. Hence `no-store`: a cached redirect would swallow the clicks the funnel exists to count.
 *
 * SECURITY: the redirect destination comes ONLY from `getBookingUrl()`, never from the request. A
 * destination read from a query parameter would be an open redirect: anyone could send
 * `/go/book?url=https://evil.example/` and this domain would lend its reputation to the hop. `from` is read
 * for the log and nothing else; it is checked against a small allowlist, never echoed, and never placed in
 * the `Location` header.
 *
 * With no usable `BOOKING_URL` this is a 404, not a redirect to a guess and not a 500. Reading the request is NOT
 * enough to make a handler dynamic under `cacheComponents`, so `connection()` does it; `dynamic` and
 * `runtime` are deliberately not exported (`cacheComponents` rejects them).
 */
const SLOTS = ["contact", "limit", "header"] as const;
type Slot = (typeof SLOTS)[number];

const NO_STORE = { "Cache-Control": "no-store" };

function slotOf(value: string | null): Slot | null {
  return SLOTS.find((slot) => slot === value) ?? null;
}

export async function GET(request: Request): Promise<Response> {
  // Opts this handler out of build-time prerendering. Without it `cacheComponents` treats a GET that reads
  // no dynamic data as static, bakes the redirect in at build and serves it from the CDN, which would
  // freeze `BOOKING_URL` at build time and make the click invisible to the logs.
  await connection();
  const destination = getBookingUrl();
  if (destination === undefined) return new Response(null, { status: 404, headers: NO_STORE });

  const from = slotOf(new URL(request.url).searchParams.get("from"));
  console.info(JSON.stringify({ step: "booking_click", from }));
  return new Response(null, { status: 307, headers: { ...NO_STORE, Location: destination } });
}
