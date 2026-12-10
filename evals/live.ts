/**
 * Recording a live eval run to Langfuse (S12). The cost reasoning lives in `lib/telemetry/score.ts`; the short
 * version is that a whole run shares ONE trace and its scores hang off it.
 *
 * Ids are derived from the run id, never random, and the same hash feeds the trace and its scores so a score
 * always points at the trace that was sent with it.
 *
 * The run id deliberately EXCLUDES `GITHUB_RUN_ATTEMPT`. It used to include it, and the comment here claimed a
 * re-run would overwrite rather than buy a second set of units -- which was FALSE, because a different attempt
 * number is a different run id, hence a different trace id and a different id for all sixteen scores, hence a
 * fresh 18 units every time someone clicks "Re-run jobs". Two independent review lenses caught the claim and
 * the code disagreeing (R3/R4 of T15). The claim is the one worth keeping: a re-run evaluates the same commit,
 * so it overwrites its own record, and the arithmetic in `lib/telemetry/score.ts` stays true no matter how many
 * times a flaky network forces a re-run. The cost of that choice, stated: attempt 1's failure is overwritten by
 * attempt 2's pass, so Langfuse holds the latest verdict for a run rather than its history.
 */
import { createHash } from "node:crypto";
import { sendTrace, type LangfuseConfig } from "../lib/telemetry/langfuse.ts";
import { buildScore, sendScores } from "../lib/telemetry/score.ts";
import { buildTrace } from "../lib/telemetry/trace.ts";
import type { Outcome } from "./run.ts";

const hex = (seed: string, length: number) => createHash("sha256").update(seed).digest("hex").slice(0, length);

/** One id per workflow RUN on GitHub (attempts share it, see above); a fresh one per local run. */
export function currentRunId(env: Record<string, string | undefined> = process.env): string {
  if (env.GITHUB_RUN_ID) return `gh-${env.GITHUB_RUN_ID}`;
  return `local-${Date.now()}`;
}

export async function recordRun({
  config,
  runId,
  outcomes,
  fetch: fetchImpl,
  now = Date.now(),
}: {
  config: LangfuseConfig;
  runId: string;
  outcomes: readonly Outcome[];
  fetch?: typeof fetch;
  now?: number;
}): Promise<{ traceSent: boolean; scoresSent: boolean }> {
  const traceId = hex(`${runId}:trace`, 32);
  const passed = outcomes.filter((o) => o.pass).length;
  const payload = buildTrace({
    record: {
      outcome: "scripted",
      locale: "en",
      source: "eval",
      modelId: "none",
      message: `eval run ${runId}: ${passed}/${outcomes.length} passed`,
      chunks: [],
      degraded: false,
      blocked: false,
      suppressed: false,
      startedAtMs: now,
      totalMs: 1,
    },
    ids: { traceId, spanIds: [hex(`${runId}:span`, 16), hex(`${runId}:span2`, 16)] },
  });
  const traceSent = await sendTrace({ config, payload, fetch: fetchImpl });
  const scores = outcomes.map((o) => buildScore({ runId, traceId, name: o.id, pass: o.pass, comment: o.pass ? undefined : o.detail }));
  const scoresSent = await sendScores({ config, scores, fetch: fetchImpl });
  return { traceSent, scoresSent };
}
