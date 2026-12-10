import { Client } from "@neondatabase/serverless";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PARITY_CASES, RETRIEVAL_CASES } from "../evals/cases.ts";
import { currentRunId, recordRun } from "../evals/live.ts";
import { judgeParity, judgeRetrieval, RETRIEVAL_EVAL_TOP_K, type Outcome } from "../evals/run.ts";
import { loadLocalEnv } from "../lib/db/local-env.ts";
import { retrieve } from "../lib/db/retrieve.ts";
import { getLangfuseConfig } from "../lib/telemetry/langfuse.ts";

/**
 * S12, the LIVE layer (L42 seam 1): retrieval correctness and bilingual parity against the real table and the
 * real embedding model. It needs secrets, so it gates itself exactly like tests/db-live.test.ts, and it only
 * blocks in a job that actually holds them.
 *
 * The cases assert the DOCUMENT and the relevance floor, never an ordered chunk-id list (L42 seam 2): the
 * corpus is a partial fixture about to be filled in, and an eval that must be rewritten whenever the data
 * changes is an eval that gets deleted.
 */
loadLocalEnv();
const live = Boolean(process.env.DATABASE_URL_UNPOOLED && process.env.OPENROUTER_API_KEY);
if (!live) console.warn("[evals-live] SKIPPED: DATABASE_URL_UNPOOLED and/or OPENROUTER_API_KEY not set");

// The trip wire against the silent skip. The CI live job sets this, so a secret that is present but misnamed,
// or a mapping that came through empty, FAILS the job instead of skipping every case and reporting green.
describe("the live layer is configured when a job says it must be", () => {
  it.skipIf(process.env.EVAL_REQUIRE_LIVE !== "1")("has both secrets", () => {
    expect(live, "EVAL_REQUIRE_LIVE=1 but DATABASE_URL_UNPOOLED and/or OPENROUTER_API_KEY is empty").toBe(true);
  });
});

describe.skipIf(!live)("live evals: retrieval correctness (S3) and bilingual parity (S9)", () => {
  let client: Client;
  const outcomes: Outcome[] = [];

  beforeAll(async () => {
    client = new Client({ connectionString: process.env.DATABASE_URL_UNPOOLED });
    await client.connect();
  });

  afterAll(async () => {
    await client?.end();
    // Scores are recorded from THIS layer only, and only when asked: a local `pnpm eval` must not spend the
    // owner's monthly units by default.
    const config = getLangfuseConfig();
    if (process.env.EVAL_RECORD_SCORES !== "1") return;
    if (!config) return console.warn("[evals-live] EVAL_RECORD_SCORES=1 but the Langfuse variables are not all set; nothing recorded");
    const result = await recordRun({ config, runId: currentRunId(), outcomes });
    console.log(`[evals-live] recorded ${outcomes.length} scores: trace ${result.traceSent ? "sent" : "NOT sent"}, scores ${result.scoresSent ? "sent" : "NOT sent"}`);
  });

  /** Scores a thrown case 0 with the error named, then rethrows so the job still goes red. */
  async function recordThrow<T>(id: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      outcomes.push({ id, pass: false, detail: `errored: ${error instanceof Error ? error.name : "unknown"}` });
      throw error;
    }
  }

  /**
   * A case that THROWS is recorded as a failure before the throw propagates. Without this, `outcomes.push` is
   * never reached, so the run posted to Langfuse omits the case entirely rather than scoring it 0, and its
   * `passed/N` summary undercounts N -- the record misreports a run that CI correctly failed. The failures this
   * suite actually hit were exactly this shape: nineteen `ConnectTimeoutError`s in one run, every one of them a
   * throw from `retrieve()` rather than a false verdict.
   */
  it.each(RETRIEVAL_CASES)("retrieval: $id", async (c) => {
    const results = await recordThrow(c.id, () => retrieve(client, c.question, { topK: RETRIEVAL_EVAL_TOP_K }));
    const outcome = judgeRetrieval(c, results);
    outcomes.push(outcome);
    expect(outcome.pass, outcome.detail).toBe(true);
  }, 60_000);

  it.each(PARITY_CASES)("parity: $id", async (c) => {
    const [en, es] = await recordThrow(c.id, async () => [
      await retrieve(client, c.en, { topK: RETRIEVAL_EVAL_TOP_K }),
      await retrieve(client, c.es, { topK: RETRIEVAL_EVAL_TOP_K }),
    ] as const);
    const outcome = judgeParity(c, en, es);
    outcomes.push(outcome);
    expect(outcome.pass, outcome.detail).toBe(true);
  }, 60_000);

  it("ran every case, so a filter that matched nothing cannot pass", () => {
    expect(outcomes).toHaveLength(RETRIEVAL_CASES.length + PARITY_CASES.length);
  });
});
