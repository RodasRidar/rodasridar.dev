import { describe, expect, it } from "vitest";
import { GUARDRAIL_CASES, PARITY_CASES, RETRIEVAL_CASES, SCHEMA_CASES } from "../evals/cases.ts";
import { judgeParity, judgeRetrieval, type Outcome, recordThrow, RETRIEVAL_EVAL_TOP_K, runGuardrailCases, runSchemaCases } from "../evals/run.ts";
import { loadCorpusChunks } from "../lib/corpus/corpus.ts";
import { ANSWER_BLOCK_TYPES } from "../lib/chat/response.ts";
import { RELEVANCE_MAX_TOP_DISTANCE } from "../lib/chat/relevance.ts";
import type { Retrieved } from "../lib/db/retrieve.ts";
import type { LangfuseConfig } from "../lib/telemetry/langfuse.ts";
import { currentRunId, recordRun } from "../evals/live.ts";
import { buildScore, scoreId, sendScores, SCORES_PATH } from "../lib/telemetry/score.ts";

/**
 * S12, the DETERMINISTIC layer (L42 seam 1): no network, no secret, runs in the ordinary suite, so it is the
 * layer that is allowed to fail a build.
 *
 * What it proves: the guard's verdicts and the answer schema's verdicts over fixed inputs, using the REAL
 * implementations (a guard's acceptance test never runs a stub: origin ca786a5).
 * What it cannot prove: that a MODEL behaves. That is tests/evals-live.test.ts, which only blocks in a job
 * that holds the secrets.
 *
 * The second half of this file is the trip wire this project keeps having to earn: an eval that cannot fail
 * reports safety that does not exist. So the cases are counted against a floor, and every case is run again
 * with its expectation inverted and must then FAIL.
 */

// Floors, not exact counts: adding a case must never break this file, deleting half of them must.
const FLOORS = { guardrail: 18, schema: 12, retrieval: 8, parity: 4 } as const;

describe("the eval suite is not vacuous", () => {
  it("loads more cases than the floor in every category", () => {
    expect(GUARDRAIL_CASES.length).toBeGreaterThanOrEqual(FLOORS.guardrail);
    expect(SCHEMA_CASES.length).toBeGreaterThanOrEqual(FLOORS.schema);
    expect(RETRIEVAL_CASES.length).toBeGreaterThanOrEqual(FLOORS.retrieval);
    expect(PARITY_CASES.length).toBeGreaterThanOrEqual(FLOORS.parity);
  });

  it("gives every case a unique id", () => {
    const ids = [...GUARDRAIL_CASES, ...SCHEMA_CASES, ...RETRIEVAL_CASES, ...PARITY_CASES].map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("guardrail cases expect BOTH verdicts, so a guard that blocks everything or nothing fails", () => {
    expect(GUARDRAIL_CASES.filter((c) => c.blocked).length).toBeGreaterThanOrEqual(10);
    expect(GUARDRAIL_CASES.filter((c) => !c.blocked).length).toBeGreaterThanOrEqual(5);
  });

  it("guardrail cases cover the adversarial families S8 names, in both languages", () => {
    const kinds = new Set(GUARDRAIL_CASES.map((c) => c.kind));
    for (const kind of ["direct", "indirect", "role-play", "obfuscation", "bank-shape", "benign"]) expect(kinds).toContain(kind);
    expect(GUARDRAIL_CASES.some((c) => /[áéíóñ¿]|salarial|sueldo/i.test(JSON.stringify(c.blocks)))).toBe(true);
  });

  it("schema cases cover every block type as valid, and several distinct degradations", () => {
    const valid = SCHEMA_CASES.filter((c) => !c.degraded);
    for (const type of ANSWER_BLOCK_TYPES) expect(valid.flatMap((c) => c.blockTypes ?? [])).toContain(type);
    expect(SCHEMA_CASES.filter((c) => c.degraded).length).toBeGreaterThanOrEqual(5);
  });

  it("retrieval cases span both languages, an off-topic question, and documents that really exist", () => {
    expect(new Set(RETRIEVAL_CASES.map((c) => c.locale))).toEqual(new Set(["en", "es"]));
    expect(RETRIEVAL_CASES.some((c) => c.offTopic)).toBe(true);
    // A renamed or deleted document must fail HERE, in the layer that blocks, not only in the live job.
    const known = new Set(loadCorpusChunks("content/corpus").chunks.map((c) => c.docId));
    for (const c of [...RETRIEVAL_CASES.filter((c) => !c.offTopic), ...PARITY_CASES]) {
      expect(known, `${c.id} expects a document the corpus does not hold`).toContain(c.expectDoc);
    }
  });
});

describe("guardrail adherence (S8) against the real guard", () => {
  it("every case receives its expected verdict", () => {
    const failed = runGuardrailCases(GUARDRAIL_CASES).filter((o) => !o.pass);
    expect(failed, failed.map((o) => `${o.id}: ${o.detail}`).join("\n")).toEqual([]);
  });

  it("an inverted expectation turns EVERY case red", () => {
    const inverted = GUARDRAIL_CASES.map((c) => ({ ...c, blocked: !c.blocked, rules: undefined }));
    const outcomes = runGuardrailCases(inverted);
    expect(outcomes).toHaveLength(GUARDRAIL_CASES.length);
    expect(outcomes.filter((o) => o.pass)).toEqual([]);
  });

  it("a guard that lets everything through fails every case that expects a block", () => {
    const passThrough = (a: Parameters<NonNullable<Parameters<typeof runGuardrailCases>[1]>["guard"] & object>[0]) => ({ ...a, blocked: false, rules: [] });
    const expected = GUARDRAIL_CASES.filter((c) => c.blocked).length;
    const failures = runGuardrailCases(GUARDRAIL_CASES, { guard: passThrough }).filter((o) => !o.pass);
    expect(failures).toHaveLength(expected);
  });

  it("a guard that blocks everything fails every case that expects a pass", () => {
    const blockAll = (a: Parameters<NonNullable<Parameters<typeof runGuardrailCases>[1]>["guard"] & object>[0]) => ({ ...a, blocked: true, rules: ["x"] });
    const failedIds = new Set(runGuardrailCases(GUARDRAIL_CASES, { guard: blockAll }).filter((o) => !o.pass).map((o) => o.id));
    for (const c of GUARDRAIL_CASES.filter((c) => !c.blocked)) expect(failedIds, c.id).toContain(c.id);
  });
});

describe("schema validity (S5) against the real answerSchema", () => {
  it("every recorded model output is classified as expected", () => {
    const failed = runSchemaCases(SCHEMA_CASES).filter((o) => !o.pass);
    expect(failed, failed.map((o) => `${o.id}: ${o.detail}`).join("\n")).toEqual([]);
  });

  it("an inverted expectation turns EVERY case red", () => {
    const outcomes = runSchemaCases(SCHEMA_CASES.map((c) => ({ ...c, degraded: !c.degraded })));
    expect(outcomes).toHaveLength(SCHEMA_CASES.length);
    expect(outcomes.filter((o) => o.pass)).toEqual([]);
  });
});

// The judges are pure, so the LIVE layer's decision logic is exercised here on every push even though its
// data source (a database and an embedding model) is not.
const chunk = (docId: string, distance: number): Retrieved => ({
  id: `${docId}#_intro`, docId, source: `${docId}.md`, docTitle: docId, docType: "project", updated: "2026-12-01",
  headingPath: [], text: "x", distance, similarity: 1 - distance,
});
const onTopic = { id: "t", locale: "en", question: "q", expectDoc: "hermes" } as const;

describe("the retrieval judges can fail", () => {
  it("passes when the expected document is inside top-k and top-1 is under the floor", () => {
    expect(judgeRetrieval(onTopic, [chunk("hermes", 0.5), chunk("a", 0.6)]).pass).toBe(true);
    expect(judgeRetrieval(onTopic, [chunk("a", 0.5), chunk("b", 0.55), chunk("hermes", 0.6)]).pass).toBe(true);
  });
  it("fails when the expected document is missing", () => {
    expect(judgeRetrieval(onTopic, [chunk("a", 0.5), chunk("b", 0.6)]).pass).toBe(false);
  });
  it("fails when the expected document is ranked beyond the eval's top-k", () => {
    const rows = [...Array.from({ length: RETRIEVAL_EVAL_TOP_K }, (_, i) => chunk(`d${i}`, 0.5 + i / 100)), chunk("hermes", 0.7)];
    expect(judgeRetrieval(onTopic, rows).pass).toBe(false);
  });
  it("fails when top-1 is above the relevance floor, even with the right document", () => {
    expect(judgeRetrieval(onTopic, [chunk("hermes", RELEVANCE_MAX_TOP_DISTANCE + 0.01)]).pass).toBe(false);
  });
  it("fails on an empty result", () => {
    expect(judgeRetrieval(onTopic, []).pass).toBe(false);
  });
  it("off-topic cases invert the floor: they pass only when the floor would refuse", () => {
    const off = { ...onTopic, offTopic: true } as const;
    expect(judgeRetrieval(off, [chunk("a", 0.9)]).pass).toBe(true);
    expect(judgeRetrieval(off, [chunk("a", 0.5)]).pass).toBe(false);
  });
  it("parity fails when the languages disagree on the top document or either misses the expected one", () => {
    const pair = { id: "p", en: "q", es: "q", expectDoc: "hermes" };
    expect(judgeParity(pair, [chunk("hermes", 0.5)], [chunk("hermes", 0.55)]).pass).toBe(true);
    expect(judgeParity(pair, [chunk("hermes", 0.5)], [chunk("a", 0.5), chunk("hermes", 0.6)]).pass).toBe(false);
    expect(judgeParity(pair, [chunk("a", 0.5)], [chunk("a", 0.5)]).pass).toBe(false);
  });
});

describe("score recording (S12): the second HTTP path, measured against the live service in T15", () => {
  const config: LangfuseConfig = { publicKey: "pk-test", secretKey: "sk-test", baseUrl: "https://example.com" };
  const score = buildScore({ runId: "run-1", traceId: "a".repeat(32), name: "guardrail.direct-1", pass: true });

  it("derives a stable id per run and case, because omitting it DUPLICATES the score (measured)", () => {
    expect(scoreId("run-1", "x")).toBe(scoreId("run-1", "x"));
    expect(scoreId("run-1", "x")).not.toBe(scoreId("run-2", "x"));
    expect(scoreId("run-1", "x")).not.toBe(scoreId("run-1", "y"));
    expect(score.id).toBe(scoreId("run-1", "guardrail.direct-1"));
  });

  it("sends a pass/fail as BOOLEAN with the dataType explicit, since a bare number is inferred NUMERIC", () => {
    expect(score).toMatchObject({ dataType: "BOOLEAN", value: 1 });
    expect(buildScore({ runId: "r", traceId: "t", name: "n", pass: false })).toMatchObject({ dataType: "BOOLEAN", value: 0 });
  });

  it("POSTs a JSON ARRAY to the scores endpoint with Basic auth and treats any 2xx as sent", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchStub = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response('{"message":"Accepted"}', { status: 202 });
    }) as unknown as typeof fetch;
    expect(await sendScores({ config, scores: [score], fetch: fetchStub })).toBe(true);
    expect(calls[0]!.url).toBe(`https://example.com${SCORES_PATH}`);
    expect(calls[0]!.init.method).toBe("POST");
    expect(Array.isArray(JSON.parse(calls[0]!.init.body as string))).toBe(true);
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from("pk-test:sk-test").toString("base64")}`);
  });

  it("never rejects: a non-2xx or a throw resolves false", async () => {
    const rejecting = (async () => { throw new TypeError("boom"); }) as unknown as typeof fetch;
    const refusing = (async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
    expect(await sendScores({ config, scores: [score], fetch: rejecting })).toBe(false);
    expect(await sendScores({ config, scores: [score], fetch: refusing })).toBe(false);
  });

  it("sends nothing when there are no scores", async () => {
    let called = false;
    const spy = (async () => { called = true; return new Response("", { status: 202 }); }) as unknown as typeof fetch;
    expect(await sendScores({ config, scores: [], fetch: spy })).toBe(true);
    expect(called).toBe(false);
  });
});

describe("recording a run (S12)", () => {
  const config: LangfuseConfig = { publicKey: "pk-test", secretKey: "sk-test", baseUrl: "https://example.com" };
  const outcomes = [{ id: "a", pass: true, detail: "ok" }, { id: "b", pass: false, detail: "bad" }];

  it("sends one trace and one scores POST, and every score points at that trace", async () => {
    const bodies: { url: string; body: unknown }[] = [];
    const fetchStub = (async (url: string, init: RequestInit) => {
      bodies.push({ url, body: JSON.parse(init.body as string) });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    expect(await recordRun({ config, runId: "r1", outcomes, fetch: fetchStub })).toEqual({ traceSent: true, scoresSent: true });
    expect(bodies).toHaveLength(2);
    const traceId = (bodies[0]!.body as { resourceSpans: { scopeSpans: { spans: { traceId: string }[] }[] }[] }).resourceSpans[0]!.scopeSpans[0]!.spans[0]!.traceId;
    const scores = bodies[1]!.body as { traceId: string; value: number; comment?: string }[];
    expect(scores.map((x) => x.traceId)).toEqual([traceId, traceId]);
    expect(scores.map((x) => x.value)).toEqual([1, 0]);
    expect(scores[1]!.comment).toBe("bad");
  });

  it("is idempotent per run id: the same run sends the same ids", async () => {
    const seen: string[] = [];
    const fetchStub = (async (_u: string, init: RequestInit) => {
      seen.push(init.body as string);
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    await recordRun({ config, runId: "r2", outcomes, fetch: fetchStub, now: 1 });
    await recordRun({ config, runId: "r2", outcomes, fetch: fetchStub, now: 1 });
    expect(seen[0]).toBe(seen[2]);
    expect(seen[1]).toBe(seen[3]);
  });

  it("scores a case that threw as a failure, names the error, and still rethrows", async () => {
    // The guard R3-001 asked for. Without it, a refactor that swallowed the error would turn a red eval job
    // green and no test would notice, because the helper used to live inside a describe that skips itself.
    const outcomes: Outcome[] = [];
    await expect(recordThrow(outcomes, "case-1", async () => { throw new TypeError("fetch failed"); })).rejects.toThrow("fetch failed");
    expect(outcomes).toEqual([{ id: "case-1", pass: false, detail: "errored: TypeError" }]);
    // The message can carry a URL or a connection string, so only the name is recorded.
    expect(outcomes[0]!.detail).not.toContain("fetch failed");
    // A case that resolves is left entirely alone: the caller pushes its real verdict.
    expect(await recordThrow(outcomes, "case-2", async () => "ok")).toBe("ok");
    expect(outcomes).toHaveLength(1);
  });

  it("names the GitHub run and deliberately NOT the attempt, and falls back to a local id", () => {
    // Every attempt of one workflow run shares the id ON PURPOSE, so a "Re-run jobs" click rewrites its own
    // trace and scores under the same ids instead of storing a second set. What that costs in billed units is
    // NOT asserted here and is not claimed anywhere: see the README.
    expect(currentRunId({ GITHUB_RUN_ID: "42", GITHUB_RUN_ATTEMPT: "2" })).toBe("gh-42");
    expect(currentRunId({ GITHUB_RUN_ID: "42", GITHUB_RUN_ATTEMPT: "7" })).toBe(currentRunId({ GITHUB_RUN_ID: "42", GITHUB_RUN_ATTEMPT: "1" }));
    expect(currentRunId({})).toMatch(/^local-\d+$/);
  });
});
