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
