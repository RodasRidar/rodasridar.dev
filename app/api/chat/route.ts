/**
 * POST /api/chat (T7, S1, S4).
 *
 * A wiring file on purpose: the pipeline lives in `lib/chat/handler.ts`, which is injectable and tested
 * offline. Everything here is the part that cannot be unit tested — the real database, the real provider
 * and the environment they read.
 *
 * S1: the default Node.js runtime on Fluid Compute. There is deliberately no `export const runtime = "edge"`;
 * SSE streams from the Node runtime with no configuration, and the Edge runtime is deprecated.
 *
 * NOT READY FOR A PUBLIC DEPLOYMENT YET. This route has no authentication, no rate limit and no bot check,
 * and every valid request runs a PAID embedding call on the owner's key before any generation happens, so an
 * anonymous client can spend credits by repeating requests. The chat models on the allowlist are `:free`
 * variants, so the direct cost is the embedding plus provider quota. T9 adds the per-IP limit and BotID;
 * until it lands, do not expose this endpoint. Raised by the risk lens of review-53d0d366ac3e6337.
 *
 * There is also no `export const dynamic`: this project runs with `cacheComponents`, which rejects that
 * segment config outright ("Route segment config \"dynamic\" is not compatible with
 * `nextConfig.cacheComponents`"). A POST handler is never prerendered, so nothing is lost.
 */
import { getDb } from "../../../lib/db/client.ts";
import { retrieve } from "../../../lib/db/retrieve.ts";
import { createChatHandler } from "../../../lib/chat/handler.ts";
import { createChatProvider } from "../../../lib/chat/provider.ts";

const handler = createChatHandler({
  retrieveChunks: (query) => retrieve(getDb(), query),
  // Built per request so a missing key fails this request rather than the build, and so a rotated key is
  // picked up without a redeploy.
  languageModel: (modelId) => createChatProvider().chatModel(modelId),
});

export const POST = handler;
