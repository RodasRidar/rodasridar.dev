/**
 * Score recording for the eval suite (S12, T15): the SECOND HTTP path, and the reason it exists.
 *
 * Measured against the live service on 2026-12-09, not assumed: Langfuse's OTLP endpoint accepts a span that
 * carries score-shaped attributes or events with HTTP 200 and creates NO score. Langfuse documents no score
 * attribute in its OpenTelemetry mapping either. A score therefore needs `POST /api/public/scores`, which takes
 * the same Basic credentials and the same three variables, so `getLangfuseConfig()` is reused unchanged and
 * nothing new has to be configured. The legacy ingestion API (the other way to post a score) was sunset on
 * Langfuse Cloud on 2026-11-16 and is never used.
 *
 * The id is the whole point of `scoreId`. Omitting `id` DUPLICATES the score on every post (measured: the same
 * object posted twice read back as two stored scores), and a score is a billable unit. A stable id per run and
 * per case therefore keeps the STORED record from multiplying when a run is repeated.
 *
 * What that costs is NOT claimed here. Whether Langfuse bills a unit for ingesting an event re-sent under an
 * existing id was never measured, and the usage API does not expose it. An earlier version of this paragraph
 * promised an "overwrite instead of a second charge"; the README's own section says the billing was not
 * measured, and a review found this module -- the place the README points at for the cost reasoning --
 * still carrying the guarantee the README had retracted. Say the stored behaviour, not the invoice.
 *
 * UNIT ARITHMETIC (Hobby: 50,000 units a month; units = traces + observations + scores):
 *   one eval run = 1 trace + 2 observations + N scores, N being the number of LIVE cases (16 today)
 *   => 19 units a run, roughly 2,631 runs a month before the allowance is gone.
 * The TWO observations were measured on 2026-12-09, not derived: `recordRun` passes two span ids, and a
 * read-back of `GET /api/public/v2/observations` shows every such trace holding two, a GENERATION and a
 * RETRIEVER. This paragraph said one observation and 18 units until that read-back corrected it.
 * The run still shares ONE trace instead of one per case (4 units a case, 64 a run), and only the live job
 * records at all: the deterministic layer runs on every push and has nothing a model could regress.
 */
import { createHash } from "node:crypto";
import type { LangfuseConfig } from "./langfuse.ts";

export const SCORES_PATH = "/api/public/scores";
export const SCORE_TIMEOUT_MS = 5_000;

export type Score = {
  id: string;
  traceId: string;
  name: string;
  value: number;
  /** BOOLEAN must be explicit: a bare 0/1 is inferred as NUMERIC. */
  dataType: "BOOLEAN";
  comment?: string;
};

/** Deterministic and opaque: the same run and case always map to the same id. */
export function scoreId(runId: string, name: string): string {
  return createHash("sha256").update(`${runId}\u0000${name}`).digest("hex").slice(0, 32);
}

export function buildScore({ runId, traceId, name, pass, comment }: { runId: string; traceId: string; name: string; pass: boolean; comment?: string }): Score {
  return { id: scoreId(runId, name), traceId, name, value: pass ? 1 : 0, dataType: "BOOLEAN", ...(comment ? { comment: comment.slice(0, 500) } : {}) };
}

/**
 * One bounded attempt, everything caught, resolves a boolean. Same contract as `sendTrace`: telemetry about a
 * test run must never be able to fail the run. The body is a JSON ARRAY, which the API answers with 202.
 */
export async function sendScores({
  config,
  scores,
  fetch: fetchImpl = globalThis.fetch,
  timeoutMs = SCORE_TIMEOUT_MS,
}: {
  config: LangfuseConfig;
  scores: readonly Score[];
  fetch?: typeof fetch;
  timeoutMs?: number;
}): Promise<boolean> {
  if (scores.length === 0) return true;
  try {
    const response = await fetchImpl(`${config.baseUrl}${SCORES_PATH}`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${config.publicKey}:${config.secretKey}`).toString("base64")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(scores),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.ok) return true;
    console.warn(`[eval] langfuse scores answered HTTP ${response.status}; scores dropped`);
    return false;
  } catch (error) {
    console.warn(`[eval] langfuse scores failed (${error instanceof Error ? error.name : "unknown"}); scores dropped`);
    return false;
  }
}
