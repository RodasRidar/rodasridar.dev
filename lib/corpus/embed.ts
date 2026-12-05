/**
 * Embedding call: plain `fetch` to OpenRouter, deliberately NOT an SDK wrapper.
 *
 * `provider.require_parameters: true` is the mitigation for a silent failure: OpenRouter's catalog does not
 * advertise `dimensions` for this model, and without `require_parameters` a provider "will receive only the
 * parameters they support, and ignore the rest". The request would succeed with a 3,072-element vector,
 * which exceeds pgvector's 2,000-dimension HNSW limit. An SDK that does not model that field would drop it
 * silently, so the request body stays explicit here.
 *
 * Every vector is validated before it can reach the database: exact length and unit L2 norm. Cosine
 * distance over a non-normalised vector does not error; it ranks badly in silence.
 */
export const EMBEDDING_MODEL = "openai/text-embedding-3-large";
export const EMBEDDING_DIMENSIONS = 1536;
const ENDPOINT = "https://openrouter.ai/api/v1/embeddings";
const BATCH_SIZE = 64;
const NORM_TOLERANCE = 1e-3;

export function l2Norm(vector: readonly number[]): number {
  let sum = 0;
  for (const x of vector) sum += x * x;
  return Math.sqrt(sum);
}

export function assertEmbedding(vector: readonly number[]): void {
  if (vector.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(`embedding has length ${vector.length}, expected ${EMBEDDING_DIMENSIONS}`);
  }
  const norm = l2Norm(vector);
  if (!(Math.abs(norm - 1) <= NORM_TOLERANCE)) {
    throw new Error(`embedding norm is ${norm.toFixed(6)}, expected 1.0 (+/- ${NORM_TOLERANCE})`);
  }
}

export type EmbedOptions = { apiKey?: string; fetchImpl?: typeof fetch };
export type EmbedResult = { vectors: number[][]; calls: number; tokens: number; cost: number };

export async function embedTexts(texts: readonly string[], options: EmbedOptions = {}): Promise<EmbedResult> {
  const apiKey = options.apiKey ?? process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set");
  const doFetch = options.fetchImpl ?? fetch;
  const result: EmbedResult = { vectors: [], calls: 0, tokens: 0, cost: 0 };

  for (let start = 0; start < texts.length; start += BATCH_SIZE) {
    const batch = texts.slice(start, start + BATCH_SIZE);
    const res = await doFetch(ENDPOINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: EMBEDDING_MODEL,
        input: batch,
        dimensions: EMBEDDING_DIMENSIONS,
        provider: { require_parameters: true },
      }),
    });
    result.calls += 1;
    const raw = await res.text();
    if (!res.ok) {
      throw new Error(`embedding request failed: HTTP ${res.status} ${raw.split(apiKey).join("[redacted]").slice(0, 300)}`);
    }
    const body = JSON.parse(raw) as {
      data: { index: number; embedding: number[] }[];
      usage?: { total_tokens?: number; cost?: number };
    };
    if (body.data.length !== batch.length) {
      throw new Error(`embedding response has ${body.data.length} vectors for ${batch.length} inputs`);
    }
    const ordered = [...body.data].sort((a, b) => a.index - b.index);
    for (const item of ordered) {
      assertEmbedding(item.embedding);
      result.vectors.push(item.embedding);
    }
    result.tokens += body.usage?.total_tokens ?? 0;
    result.cost += body.usage?.cost ?? 0;
  }
  return result;
}
