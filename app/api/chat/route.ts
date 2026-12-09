/**
 * POST /api/chat (T7, S1, S4, and T9's admission for S7 and S15).
 *
 * A wiring file on purpose: the pipeline lives in `lib/chat/handler.ts`, which is injectable and tested
 * offline. Everything here is the part that cannot be unit tested — the real database, the real provider,
 * the real bot check, and the environment they read.
 *
 * S1: the default Node.js runtime on Fluid Compute. There is deliberately no `export const runtime = "edge"`;
 * SSE streams from the Node runtime with no configuration, and the Edge runtime is deprecated.
 *
 * The rate limit runs on the Neon Postgres this project already uses (S7, changed from Upstash on the
 * owner's decision; see L25). A deployment with no DATABASE_URL gets a store that fails every call, so every
 * request answers 503 rather than running on a per-process counter that bounds nothing — the reasoning is in
 * ratelimit-store.ts.
 *
 * STILL MISSING BEFORE A PUBLIC DEPLOYMENT: S15's firewall half (Vercel Firewall rules for burst traffic),
 * and `OPENROUTER_API_KEY`, which is absent from the project environment and would make every chat request
 * answer `error`.
 *
 * There is also no `export const dynamic`: this project runs with `cacheComponents`, which rejects that
 * segment config outright ("Route segment config \"dynamic\" is not compatible with
 * `nextConfig.cacheComponents`"). A POST handler is never prerendered, so nothing is lost.
 */
import { after } from "next/server";
import { checkBotId } from "botid/server";
import { getDb } from "../../../lib/db/client.ts";
import { retrieve } from "../../../lib/db/retrieve.ts";
import { clientIp, ipBucket } from "../../../lib/chat/client-ip.ts";
import { createChatHandler, type BotVerdict } from "../../../lib/chat/handler.ts";
import { createChatProvider } from "../../../lib/chat/provider.ts";
import { createRateLimiter } from "../../../lib/chat/ratelimit.ts";
import { resolveWindowStore } from "../../../lib/chat/ratelimit-store.ts";
import { createTraceHook, getLangfuseConfig } from "../../../lib/telemetry/langfuse.ts";
import type { TraceRecord } from "../../../lib/telemetry/trace.ts";

/** Set on every Vercel deployment, production and preview alike. Absent locally. */
const onVercel = process.env.VERCEL_ENV !== undefined;

// The runner is a factory on purpose: `getDb()` reads DATABASE_URL, and building it at module load would
// break `next build` without credentials. Resolution reads only whether the variable is set.
const { store, durable, reason } = resolveWindowStore(
  { VERCEL_ENV: process.env.VERCEL_ENV, DATABASE_URL: process.env.DATABASE_URL },
  getDb,
);
if (!durable) console.warn(`[chat] rate limit is not durable: ${reason}`);

const rateLimit = createRateLimiter({ store });

/**
 * `checkBotId()` needs Vercel's request context and an OIDC token; outside Vercel it throws
 * ("VERCEL_OIDC_TOKEN is not set"), and under `next dev` it reports human. So the environment decides which
 * way a FAILURE falls, and the two directions are not symmetric:
 *
 *   on Vercel   a failing bot check is an open door on a paid endpoint -> treat the caller as a bot
 *   locally     a failing bot check is just the absence of the platform -> let the request through
 *
 * Failing open on Vercel would make an outage in the check indistinguishable from no protection at all.
 */
async function checkBot(): Promise<BotVerdict> {
  if (!onVercel) return { isBot: false };
  try {
    return await checkBotId();
  } catch (error) {
    console.error("[chat] bot check failed; failing closed:", error);
    return { isBot: true };
  }
}

/**
 * The rate-limit bucket for a request.
 *
 * On Vercel, `x-forwarded-for` is written by the platform and external values are not forwarded, so the
 * leftmost entry is the real client. An address that cannot be read there means that contract broke, and the
 * request is refused rather than pooled under a placeholder — one shared bucket would let a single client
 * spend every unidentified visitor's quota.
 *
 * Locally there is no such contract: `next dev` forwards whatever the caller sends, so a header could be
 * chosen by the client. A fixed key makes every local request share one window, which is the point: it keeps
 * the limit testable by hand without pretending the value means anything.
 */
function rateLimitKey(request: Request): string | null {
  const ip = clientIp(request);
  // `ipBucket` is what makes the key a bucket rather than an address: an IPv6 client owns a whole /64 and
  // would otherwise get a fresh window per address it picks. The tradeoff is documented where it is made.
  if (ip !== undefined) return ipBucket(ip);
  return onVercel ? null : "local-development";
}

/**
 * S11, T14. The ONLY place `after` is imported, so Next's request scope stays at the Next boundary and the
 * handler stays testable with a spy. The send is scheduled with `after()`, which runs once the response has
 * been sent: nothing here is on the visitor's path.
 *
 * Resolved per request, like the model: a deployment without the three LANGFUSE_* variables gets an explicit
 * no-op, not a missing dependency, so telemetry is off by configuration and never by accident.
 */
function trace(record: TraceRecord): void {
  const config = getLangfuseConfig();
  if (config === undefined) return;
  createTraceHook({ config, schedule: (task) => after(task) })(record);
}

const handler = createChatHandler({
  retrieveChunks: (query) => retrieve(getDb(), query),
  // Built per request so a missing key fails this request rather than the build, and so a rotated key is
  // picked up without a redeploy.
  languageModel: (modelId) => createChatProvider().chatModel(modelId),
  checkBot,
  rateLimitKey,
  rateLimit,
  trace,
});

export const POST = handler;
