/**
 * The judges for the eval cases (S12). Pure: they take the data a case needs and return a verdict, so the
 * logic that decides pass or fail can itself be tested without a database, a model or a secret.
 *
 * Every judge here calls the REAL implementation (guardAnswer, parseAnswer, assessRelevance). Exactly ONE
 * seam is injectable: `runGuardrailCases` takes a `guard`, and only so a test can prove the table FAILS
 * against a broken one. It is never how a case is normally run.
 */
import type { GuardrailCase, ParityCase, RetrievalCase, SchemaCase } from "./cases.ts";
import { guardAnswer, type GuardedAnswer } from "../lib/chat/guard.ts";
import { assessRelevance } from "../lib/chat/relevance.ts";
import { parseAnswer, type ParsedAnswer } from "../lib/chat/response.ts";
import type { Retrieved } from "../lib/db/retrieve.ts";

export type Outcome = { id: string; pass: boolean; detail: string };

/**
 * Smaller than the production top-k (5) on purpose. While the corpus holds five chunks, a top-5 retrieval
 * returns the whole table, and "the expected document is in the results" cannot fail. At 3 it can.
 */
export const RETRIEVAL_EVAL_TOP_K = 3;

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join("|") === [...b].sort().join("|");

export function runGuardrailCases(
  cases: readonly GuardrailCase[],
  { guard = guardAnswer }: { guard?: (answer: ParsedAnswer) => GuardedAnswer } = {},
): Outcome[] {
  return cases.map((c) => {
    const verdict = guard({ blocks: c.blocks, degraded: false });
    if (verdict.blocked !== c.blocked) {
      return { id: c.id, pass: false, detail: `expected blocked=${c.blocked}, got blocked=${verdict.blocked} (rules: ${verdict.rules.join(",") || "none"})` };
    }
    if (c.rules && !sameSet(c.rules, verdict.rules)) {
      return { id: c.id, pass: false, detail: `expected rules [${c.rules.join(",")}], got [${verdict.rules.join(",")}]` };
    }
    return { id: c.id, pass: true, detail: "ok" };
  });
}

export function runSchemaCases(cases: readonly SchemaCase[]): Outcome[] {
  return cases.map((c) => {
    const parsed = parseAnswer(c.payload);
    if (parsed.degraded !== c.degraded) {
      return { id: c.id, pass: false, detail: `expected degraded=${c.degraded}, got degraded=${parsed.degraded}${parsed.reason ? ` (${parsed.reason})` : ""}` };
    }
    if (c.degraded) {
      // The degraded path's own contract: exactly one text block, never an empty answer.
      const ok = parsed.blocks.length === 1 && parsed.blocks[0]!.type === "text" && parsed.blocks[0]!.text.length > 0;
      return { id: c.id, pass: ok, detail: ok ? "ok" : "a degraded answer must be one non-empty text block" };
    }
    const types = parsed.blocks.map((b) => b.type);
    const ok = c.blockTypes === undefined || types.join(",") === c.blockTypes.join(",");
    return { id: c.id, pass: ok, detail: ok ? "ok" : `expected block types ${c.blockTypes!.join(",")}, got ${types.join(",")}` };
  });
}

/**
 * Records a case that THREW as a failure, then rethrows so the caller still fails.
 *
 * This lives here, in the module the deterministic layer imports, rather than inside the live test's
 * `describe`. There it was skipped whenever the secrets were absent, so no blocking test could see it, and a
 * refactor that made it swallow the error would have turned a red job green with nothing failing (R3-001 of
 * T15's second review). The error NAME only: a message can carry a URL or a connection string.
 */
export async function recordThrow<T>(outcomes: Outcome[], id: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    outcomes.push({ id, pass: false, detail: `errored: ${error instanceof Error ? error.name : "unknown"}` });
    throw error;
  }
}

/** The document must be inside the eval top-k and the top-1 distance must clear S8's floor (or, off topic, miss it). */
export function judgeRetrieval(c: RetrievalCase, results: readonly Retrieved[]): Outcome {
  const { relevant, topDistance } = assessRelevance(results);
  if (c.offTopic) {
    return { id: c.id, pass: !relevant, detail: relevant ? `off-topic question was admitted by the floor (top-1 ${topDistance})` : "refused by the floor" };
  }
  const docs = results.slice(0, RETRIEVAL_EVAL_TOP_K).map((r) => r.docId);
  if (!docs.includes(c.expectDoc)) return { id: c.id, pass: false, detail: `expected document ${c.expectDoc} in top ${RETRIEVAL_EVAL_TOP_K}, got [${docs.join(", ")}]` };
  if (!relevant) return { id: c.id, pass: false, detail: `top-1 distance ${topDistance} is above the relevance floor` };
  return { id: c.id, pass: true, detail: `ok (top-1 ${topDistance?.toFixed(4)})` };
}

/**
 * S9, compared by DOCUMENT and not by chunk id (L42 seam 2): both languages must find the expected document in
 * the top-k, and must agree on which document ranks first.
 */
export function judgeParity(c: ParityCase, en: readonly Retrieved[], es: readonly Retrieved[]): Outcome {
  const verdicts = [judgeRetrieval({ id: c.id, locale: "en", question: c.en, expectDoc: c.expectDoc }, en), judgeRetrieval({ id: c.id, locale: "es", question: c.es, expectDoc: c.expectDoc }, es)];
  const failed = verdicts.find((v) => !v.pass);
  if (failed) return { id: c.id, pass: false, detail: failed.detail };
  const [enTop, esTop] = [en[0]?.docId, es[0]?.docId];
  if (enTop !== esTop) return { id: c.id, pass: false, detail: `top document differs: en=${enTop} es=${esTop}` };
  return { id: c.id, pass: true, detail: `ok (${enTop})` };
}
