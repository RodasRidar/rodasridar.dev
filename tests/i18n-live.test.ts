import { Client } from "@neondatabase/serverless";
import { describe, expect, it } from "vitest";
import { CHIP_IDS, CHIP_PROMPTS, type ChipId } from "../lib/chat/input.ts";
import { loadLocalEnv } from "../lib/db/local-env.ts";
import { attributionIds, retrieve, RETRIEVE_DEFAULTS, rowsOf } from "../lib/db/retrieve.ts";

loadLocalEnv();
const live = Boolean(process.env.DATABASE_URL_UNPOOLED && process.env.DATABASE_URL);
if (!live) console.warn("[i18n-live] SKIPPED: DATABASE_URL_UNPOOLED and/or DATABASE_URL not set");

// S9's acceptance, measured: "the same question in EN and ES retrieves the same chunk ids". The chip prompts
// are translations of each other, so they are the pairs. The comparison is the retrieved SET, not top-1.
//
// A set comparison at the production top-k alone is VACUOUS while the corpus holds no more chunks than top-k:
// every query then returns the whole table, in some order, and two sets cannot differ. Measured 2026-12-08:
// five chunks, top-k five. So the set is also compared at smaller k, where it can differ, and the corpus size
// is logged so the next reader can see when the production-k comparison starts to mean something.
// `contact` is answered before retrieval (route-input.ts) and never reaches it; it is still measured because
// the question here is about the embeddings, not about the route.
const TOP_K = [1, 2, 3, RETRIEVE_DEFAULTS.topK] as const;

/**
 * The one pair that does NOT retrieve the same chunks, measured 2026-12-08 and pinned to what it actually
 * returns rather than asserted away.
 *
 * `me` agrees at k=1, k=2 and k=5 and disagrees at k=3: both languages put `experience` first and the
 * WhatsApp chatbots second, and then English takes `hermes` where Spanish takes `4castly`.
 *
 * NOT a near-tie, and not jitter. Measured 2026-12-09, three runs per locale, identical to six decimals:
 *
 *   en  experience .658939  ai-whatsapp .735524  hermes .795152  4castly .806096  magrolabs .815225
 *   es  experience .657494  ai-whatsapp .755319  4castly .820438  magrolabs .822508  hermes .840742
 *
 * English ranks `hermes` THIRD and Spanish ranks it LAST, a difference of .0456 in its distance while
 * `experience` moves by .0014. So the embedding's view of that one document really does depend on the
 * language of the question. It is a property of the model, not a bug in the query path: same code, same
 * table, same k, and the numbers repeat exactly.
 *
 * It does not break S9 TODAY, because the handler retrieves top-k 5 from a five-chunk corpus and therefore
 * hands the model the whole table in both languages. It is recorded because that stops being true the moment
 * the corpus grows past five chunks, and then a Spanish visitor and an English one are grounded on different
 * documents for the same question. The trip wire below fires on exactly that day.
 *
 * Pinned both ways: if the divergence disappears, these literals fail and ask for a re-measurement; if a new
 * pair starts diverging, the equality assertion below fails.
 */
const KNOWN_DIVERGENCE: Partial<Record<ChipId, Partial<Record<number, { en: string[]; es: string[] }>>>> = {
  me: {
    3: {
      en: ["experience#_intro", "ai-whatsapp-chatbots#_intro", "hermes#_intro"],
      es: ["experience#_intro", "ai-whatsapp-chatbots#_intro", "4castly#_intro"],
    },
  },
};

describe.skipIf(!live)("S9: the same question retrieves the same chunks in English and Spanish", () => {
  it.each(CHIP_IDS)("%s", async (chip) => {
    const client = new Client({ connectionString: process.env.DATABASE_URL_UNPOOLED });
    await client.connect();
    try {
      const size = rowsOf(await client.query("select count(*)::int as n from corpus_chunk"))[0]?.n;
      for (const topK of TOP_K) {
        const en = attributionIds(await retrieve(client, CHIP_PROMPTS.en[chip], { topK }));
        const es = attributionIds(await retrieve(client, CHIP_PROMPTS.es[chip], { topK }));
        console.log(`[i18n-live] ${chip} k=${topK} (corpus ${size} chunks)\n  en: ${en.join(" ")}\n  es: ${es.join(" ")}`);
        const known = KNOWN_DIVERGENCE[chip]?.[topK];
        if (known === undefined) {
          expect([...es].sort(), `${chip} @ k=${topK}`).toEqual([...en].sort());
        } else {
          // Not a looser assertion: a stricter one. The ids themselves are pinned, in rank order.
          expect(en, `${chip} @ k=${topK} (en, known divergence)`).toEqual(known.en);
          expect(es, `${chip} @ k=${topK} (es, known divergence)`).toEqual(known.es);
        }
      }
    } finally {
      await client.end();
    }
  }, 120_000);
});

/**
 * TRIP WIRE for the exemption above. The comparison at the production top-k currently proves nothing: five
 * chunks, top-k five, so every query returns the whole table and two sets CANNOT differ. Every distance and
 * every id in this repository is a fixture of that five-chunk table (L30).
 *
 * The day the corpus grows past top-k, retrieval starts choosing, S9's acceptance becomes a real claim for
 * the first time, and the `me` divergence above stops being harmless. This fails on that day and says so,
 * rather than letting a green suite imply a cross-language guarantee nobody has measured.
 */
describe.skipIf(!live)("the production-k comparison is still vacuous, and says so", () => {
  it("fails once the corpus outgrows top-k, because then the comparison starts to mean something", async () => {
    const client = new Client({ connectionString: process.env.DATABASE_URL_UNPOOLED });
    await client.connect();
    try {
      const size = rowsOf(await client.query("select count(*)::int as n from corpus_chunk"))[0]?.n ?? 0;
      expect(
        size,
        `the corpus now holds ${size} chunks against top-k ${RETRIEVE_DEFAULTS.topK}: re-measure the EN/ES ` +
          "pairs at the production k and move any divergence it reveals into KNOWN_DIVERGENCE above",
      ).toBeLessThanOrEqual(RETRIEVE_DEFAULTS.topK);
    } finally {
      await client.end();
    }
  }, 60_000);
});
