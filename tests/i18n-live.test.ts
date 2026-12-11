import { Client } from "@neondatabase/serverless";
import { describe, expect, it } from "vitest";
import { CHIP_IDS, CHIP_PROMPTS, type ChipId } from "../lib/chat/input.ts";
import { loadLocalEnv } from "../lib/db/local-env.ts";
import { attributionIds, retrieve, RETRIEVE_DEFAULTS, rowsOf } from "../lib/db/retrieve.ts";

loadLocalEnv();
const live = Boolean(process.env.DATABASE_URL_UNPOOLED && process.env.DATABASE_URL);
if (!live) console.warn("[i18n-live] SKIPPED: DATABASE_URL_UNPOOLED and/or DATABASE_URL not set");

// S9's acceptance, measured: "the same question in EN and ES is grounded on the same documents". The chip
// prompts are translations of each other, so they are the pairs.
//
// WHAT IS COMPARED, and why it changed (decided by the owner, 2026-12-10): the top TWO retrieved chunks,
// reduced to their DOCUMENT ids. The first version compared exact chunk-id sets at k=1,2,3 and the production
// k. That was only meaningful while the corpus held five chunks and top-k was five, so every query returned
// the whole table. With 40 chunks and k=5, ranks 3 to 5 are filler chunks of `bio` and `experience` whose
// order moves with the language of the question, while the chunks that anchor the answer (ranks 1 and 2) do
// not. Pinning exact ids across every chip and k would break on every corpus edit and fix nothing a visitor
// can feel. Ranks 3 to 5 are logged, not asserted.
//
// Measured 2026-12-10 against 40 chunks: the top-1 document agrees on all five chips; the top-2 documents
// agree on four, and the exception is pinned below.
// `contact` is answered before retrieval (route-input.ts) and never reaches it; it is still measured because
// the question here is about the embeddings, not about the route.
const ANCHOR_K = 2;
const LOGGED_K = RETRIEVE_DEFAULTS.topK;

const docOf = (chunkId: string): string => chunkId.split("#")[0] ?? chunkId;
const docsOf = (ids: string[]): string[] => [...new Set(ids.map(docOf))];

/**
 * The one chip whose top-2 DOCUMENTS differ between languages, measured 2026-12-10 and pinned to what it
 * actually returns rather than asserted away. For "What is Richard's professional experience?", both languages
 * put `experience` first; the second document is `skills` in English and `bio` in Spanish. It is a property of
 * the embedding model, not of the query path: same code, same table, same k, and the numbers repeat.
 *
 * It does not change the answer's anchor, because `experience` leads in both. Pinned both ways: if the
 * divergence disappears this fails and asks for a re-measurement; if a new chip starts diverging, the equality
 * assertion below fails.
 */
const KNOWN_DIVERGENCE: Partial<Record<ChipId, { en: string[]; es: string[] }>> = {
  experience: { en: ["experience", "skills"], es: ["experience", "bio"] },
};

describe.skipIf(!live)("S9: the same question is grounded on the same documents in English and Spanish", () => {
  it.each(CHIP_IDS)("%s", async (chip) => {
    const client = new Client({ connectionString: process.env.DATABASE_URL_UNPOOLED });
    await client.connect();
    try {
      const size = rowsOf(await client.query("select count(*)::int as n from corpus_chunk"))[0]?.n;
      const enAll = attributionIds(await retrieve(client, CHIP_PROMPTS.en[chip], { topK: LOGGED_K }));
      const esAll = attributionIds(await retrieve(client, CHIP_PROMPTS.es[chip], { topK: LOGGED_K }));
      console.log(`[i18n-live] ${chip} k=${LOGGED_K} (corpus ${size} chunks, logged only)\n  en: ${enAll.join(" ")}\n  es: ${esAll.join(" ")}`);

      const en = docsOf(enAll.slice(0, ANCHOR_K));
      const es = docsOf(esAll.slice(0, ANCHOR_K));
      expect(en[0], `${chip}: the top-1 document`).toBe(es[0]);
      const known = KNOWN_DIVERGENCE[chip];
      if (known === undefined) {
        expect([...es].sort(), `${chip}: the top-${ANCHOR_K} documents`).toEqual([...en].sort());
      } else {
        expect(en, `${chip}: top-${ANCHOR_K} documents (en, known divergence)`).toEqual(known.en);
        expect(es, `${chip}: top-${ANCHOR_K} documents (es, known divergence)`).toEqual(known.es);
      }
    } finally {
      await client.end();
    }
  }, 120_000);
});

/**
 * The corpus has outgrown top-k, so retrieval now CHOOSES and the comparison above is a real claim, not a
 * vacuous one. This used to fail on that day as a trip wire; it now fails in the other direction, if the
 * corpus ever shrinks back to the point where every query returns the whole table.
 */
describe.skipIf(!live)("the comparison is meaningful: the corpus is larger than top-k", () => {
  it("holds more chunks than top-k, so two languages can retrieve different things", async () => {
    const client = new Client({ connectionString: process.env.DATABASE_URL_UNPOOLED });
    await client.connect();
    try {
      const size = rowsOf(await client.query("select count(*)::int as n from corpus_chunk"))[0]?.n ?? 0;
      expect(size, "a corpus no larger than top-k makes the S9 comparison vacuous").toBeGreaterThan(RETRIEVE_DEFAULTS.topK);
    } finally {
      await client.end();
    }
  }, 60_000);
});
