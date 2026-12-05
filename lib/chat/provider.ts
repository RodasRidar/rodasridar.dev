/**
 * The OpenRouter transport (S13, T7).
 *
 * `@ai-sdk/openai-compatible` is used rather than the community `@openrouter/ai-sdk-provider`: OpenRouter's
 * API is OpenAI-compatible, and a first-party package keeps the provider on the AI SDK's own release
 * cadence. S13's requirement holds either way, since the model stays a string.
 *
 * `require_parameters`, and why it is injected into the body
 * OpenRouter routes a request to whichever upstream provider serves the model, and a provider "will receive
 * only the parameters they support, and ignore the rest". For a chat request that means `response_format`
 * can be dropped, the model answers in prose, `parseAnswer` degrades to a `text` block, and the generative
 * UI of S5 quietly becomes a plain chat — a failure with no error anywhere. T4b hit the same silent drop
 * with the embedding `dimensions` parameter and fixed it the same way.
 *
 * The SDK's settings model no extra body field, so the injectable `fetch` is the only seam left. The wrapper
 * is deliberately conservative: a body it cannot parse as a JSON object is forwarded untouched, because
 * failing a request to add an optimisation would be worse than not adding it.
 */
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const PROVIDER_NAME = "openrouter";

export function withRequireParameters(fetchImpl: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    if (!init?.body || typeof init.body !== "string") return fetchImpl(input, init);
    let parsed: unknown;
    try {
      parsed = JSON.parse(init.body);
    } catch {
      return fetchImpl(input, init);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fetchImpl(input, init);
    const body = JSON.stringify({
      ...(parsed as Record<string, unknown>),
      provider: { require_parameters: true },
    });
    return fetchImpl(input, { ...init, body });
  };
}

export type ChatProviderOptions = { apiKey?: string; fetchImpl?: typeof fetch };

/**
 * Lazy by construction: the key is read when a provider is asked for, not when this module is imported, so
 * `next build` never evaluates a missing environment variable.
 */
export function createChatProvider(options: ChatProviderOptions = {}) {
  const apiKey = options.apiKey ?? process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set");
  return createOpenAICompatible({
    name: PROVIDER_NAME,
    baseURL: OPENROUTER_BASE_URL,
    apiKey,
    supportsStructuredOutputs: true,
    fetch: withRequireParameters(options.fetchImpl ?? fetch),
  });
}
