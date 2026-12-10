/**
 * Recording a live eval run to Langfuse (S12). The cost reasoning lives in `lib/telemetry/score.ts`; the short
 * version is that a whole run shares ONE trace and its scores hang off it.
 *
 * Ids are derived from the run id, never random. A CI re-run attempt of the same run then overwrites its own
 * trace and scores instead of buying a second set, and the same hash feeds both so the score always points at
 * the trace that was sent with it.
 */
import { createHash } from "node:crypto";
import { sendTrace, type LangfuseConfig } from "../lib/telemetry/langfuse.ts";
import { buildScore, sendScores } from "../lib/telemetry/score.ts";
import { buildTrace } from "../lib/telemetry/trace.ts";
import type { Outcome } from "./run.ts";

const hex = (seed: string, length: number) => createHash("sha256").update(seed).digest("hex").slice(0, length);

/** One id per workflow run attempt on GitHub; a fresh one per local run. */
export function currentRunId(env: Record<string, string | undefined> = process.env): string {
  if (env.GITHUB_RUN_ID) return `gh-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT ?? "1"}`;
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
