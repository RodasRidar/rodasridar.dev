/**
 * GET /api/chat/limit (T10, S7): the counter the footer and the dock read.
 *
 * READ-ONLY. It calls `rateLimit.peek`, which never records anything (that is its contract in
 * `lib/chat/ratelimit.ts`), so a visitor can load the page, refresh it, or leave the footer polling without
 * spending a message. A test proves two calls leave the counter where it was.
 *
 * The limiter is built the way `app/api/chat/route.ts` builds it, from the same `resolveWindowStore` and
 * `createRateLimiter`: one way to get a store. Both routes read the same table, which is the point; a
 * counter backed by anything else would show a number the server is not enforcing.
 *
 * Covered by the published Vercel firewall rule that rate-limits `path starts with /api/chat` at 20
 * requests per 60 seconds per IP, so this endpoint needs no limiter of its own and cannot be used to hammer
 * the database for free. (Rule `rule_chat_burst_2zARXa`, recorded as L28.)
 *
 * Like the chat route, there is no `export const dynamic`: `cacheComponents` rejects it. Reading the request
 * headers is what makes the handler dynamic, and a GET that reads them is never prerendered.
 */
import { getDb } from "../../../../lib/db/client.ts";
import { clientIp, ipBucket } from "../../../../lib/chat/client-ip.ts";
import { createRateLimiter } from "../../../../lib/chat/ratelimit.ts";
import { resolveWindowStore } from "../../../../lib/chat/ratelimit-store.ts";

const onVercel = process.env.VERCEL_ENV !== undefined;

const { store, durable, reason } = resolveWindowStore(
  { VERCEL_ENV: process.env.VERCEL_ENV, DATABASE_URL: process.env.DATABASE_URL },
  getDb,
);
if (!durable) console.warn(`[chat] rate limit is not durable: ${reason}`);

const rateLimit = createRateLimiter({ store });

/**
 * Fresh on every call. The number is only worth showing if it is current, and a cached copy of someone's
 * counter served to the next visitor would be somebody else's usage.
 */
const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function GET(request: Request): Promise<Response> {
  const ip = clientIp(request);
  // The same two-way answer as the chat route: an unreadable address is refused on Vercel (one shared bucket
  // would show every unidentified visitor the same number) and keyed to a fixed value locally.
  const key = ip !== undefined ? ipBucket(ip) : onVercel ? null : "local-development";
  if (key === null) {
    return Response.json({ error: "client address could not be determined" }, { status: 400, headers: NO_STORE });
  }

  // `peek`, never `check`: this is the line that makes the endpoint free to call.
  const verdict = await rateLimit.peek(key);
  if (!verdict.allowed && verdict.reason === "unavailable") {
    // Told apart from a spent window for the reason `handler.ts` gives: the store being down is the site
    // being broken, not the visitor having used their messages.
    console.error("[chat] rate limit store unavailable on the counter endpoint");
    return Response.json({ error: "service_unavailable" }, { status: 503, headers: NO_STORE });
  }
  // `peek` reports a spent window as `allowed: false, reason: "limit"`, which is a perfectly good counter
  // reading here ("10 / 10"), so it is a 200 and not a 429: nothing was refused, the visitor only looked.
  return Response.json(
    { limit: verdict.limit, used: verdict.used, remaining: verdict.remaining, resetAt: verdict.resetAt },
    { headers: NO_STORE },
  );
}
