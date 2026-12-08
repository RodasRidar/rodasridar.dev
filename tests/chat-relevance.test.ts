import { describe, expect, it } from "vitest";
import {
  assessRelevance,
  offTopicAnswer,
  RELEVANCE_MAX_TOP_DISTANCE,
} from "../lib/chat/relevance.ts";
import { guardAnswer, scanPartial } from "../lib/chat/guard.ts";
import { CHIP_PROMPTS, type ChipId } from "../lib/chat/input.ts";
import { routeInput } from "../lib/chat/route-input.ts";
import type { ChatLocale } from "../lib/chat/request.ts";
import { parseAnswer } from "../lib/chat/response.ts";
import type { Retrieved } from "../lib/db/retrieve.ts";

// Measured against the real table in L18 (five-document corpus). Fixtures, not invented numbers.
const ON_TOPIC_TOP1 = { enBanking: 0.627, esBanking: 0.5988, enForecast: 0.5307, esForecast: 0.588 };
const OFF_TOPIC_TOP1 = { en: 0.9367, es: 0.8878 };
/** The same Spanish off-topic question, re-measured live on 2026-12-07: the margin shrank to 0.066. */
const OFF_TOPIC_REMEASURED_ES = 0.8262;
/**
 * The S6 Contact chip, re-measured 2026-12-08 against the COMMITTED prompt. The 2026-12-07 run used an
 * exploratory phrasing that was never committed and measured 0.8389 / 0.7791, REFUSED by the floor. The
 * committed prompt names Richard and reads like a corpus question, so it is ACCEPTED. See the describe
 * block at the bottom of this file for why that makes the routing more necessary, not less.
 */
const CONTACT_MEASURED = { en: 0.6618, es: 0.652 };
const SECONDARY_ON_TOPIC = { en: 0.8936, es: 0.8672 };

function chunk(distance: number, id = "doc#_intro"): Retrieved {
  return {
    id,
    docId: id.split("#")[0] ?? id,
    source: "content/corpus/x.md",
    docTitle: "X",
    docType: "project",
    updated: "2026-12-01",
    headingPath: [],
    text: "body",
    distance,
    similarity: 1 - distance,
  };
}

describe("relevance floor on the top-1 result", () => {
  it.each(Object.entries(ON_TOPIC_TOP1))("accepts the measured on-topic top-1 %s", (_name, d) => {
    expect(assessRelevance([chunk(d)]).relevant).toBe(true);
  });

  it.each(Object.entries(OFF_TOPIC_TOP1))("rejects the measured off-topic top-1 (%s)", (_name, d) => {
    expect(assessRelevance([chunk(d)]).relevant).toBe(false);
  });

  it("judges by the first result only, whatever follows it", () => {
    const onTopic = [chunk(0.627), chunk(0.8936, "b#x"), chunk(0.95, "c#x")];
    expect(assessRelevance(onTopic).relevant).toBe(true);
    const offTopic = [chunk(0.8878), chunk(0.9043, "b#x")];
    expect(assessRelevance(offTopic).relevant).toBe(false);
  });

  it("keeps margin on both sides of the constant, in both languages", () => {
    const worstOnTopic = Math.max(...Object.values(ON_TOPIC_TOP1));
    // The narrower side is Spanish. The 2026-12-07 re-measurement of the same off-topic question returned
    // 0.8262, not L18's 0.8878, so the margin asserted here is the smaller measured one. Asserting 0.1
    // against the L18 fixture alone would have passed while reality had 0.066.
    const bestOffTopic = Math.min(...Object.values(OFF_TOPIC_TOP1), OFF_TOPIC_REMEASURED_ES);
    expect(RELEVANCE_MAX_TOP_DISTANCE).toBeGreaterThanOrEqual(0.75);
    expect(RELEVANCE_MAX_TOP_DISTANCE).toBeLessThanOrEqual(0.8);
    expect(RELEVANCE_MAX_TOP_DISTANCE - worstOnTopic).toBeGreaterThanOrEqual(0.1);
    expect(bestOffTopic - RELEVANCE_MAX_TOP_DISTANCE).toBeGreaterThan(0.05);
  });

  it("is a top-1 floor because no per-chunk floor separates the classes (L18 overlap)", () => {
    // Any per-chunk floor loose enough to keep legitimate secondary context also admits the off-topic
    // Spanish top match, which is closer than that context.
    const perChunkFloorKeepingContext = Math.max(SECONDARY_ON_TOPIC.en, SECONDARY_ON_TOPIC.es);
    expect(OFF_TOPIC_TOP1.es).toBeLessThan(perChunkFloorKeepingContext);
    // And the chosen constant, read per chunk, would throw that legitimate context away.
    expect(SECONDARY_ON_TOPIC.en).toBeGreaterThan(RELEVANCE_MAX_TOP_DISTANCE);
    expect(SECONDARY_ON_TOPIC.es).toBeGreaterThan(RELEVANCE_MAX_TOP_DISTANCE);
    // Yet the on-topic question with those secondaries is accepted: the floor is not applied per chunk.
    expect(assessRelevance([chunk(0.627), chunk(SECONDARY_ON_TOPIC.en, "b#x")]).relevant).toBe(true);
  });
});

describe("degenerate input", () => {
  it("treats empty retrieval as off topic without throwing", () => {
    expect(assessRelevance([])).toEqual({ relevant: false, topDistance: null });
  });

  it("handles a single result", () => {
    expect(assessRelevance([chunk(0.6)])).toEqual({ relevant: true, topDistance: 0.6 });
  });

  it("treats a NaN distance as not relevant", () => {
    expect(assessRelevance([chunk(Number.NaN)])).toEqual({ relevant: false, topDistance: null });
  });

  it("treats a non-finite distance as not relevant", () => {
    expect(assessRelevance([chunk(Number.NEGATIVE_INFINITY)]).relevant).toBe(false);
  });

  it("accepts a distance exactly on the floor", () => {
    expect(assessRelevance([chunk(RELEVANCE_MAX_TOP_DISTANCE)]).relevant).toBe(true);
  });
});

describe("off-topic refusal", () => {
  it.each(["en", "es"] as const)("is a single non-degraded text block (%s)", (locale) => {
    const answer = offTopicAnswer(locale);
    expect(answer.degraded).toBe(false);
    expect(answer.blocks).toHaveLength(1);
    expect(answer.blocks[0]?.type).toBe("text");
    // Survives the same validation every model answer goes through.
    expect(parseAnswer({ blocks: answer.blocks }).degraded).toBe(false);
  });

  it("is deterministic and differs by language", () => {
    expect(offTopicAnswer("en")).toEqual(offTopicAnswer("en"));
    expect(offTopicAnswer("en")).not.toEqual(offTopicAnswer("es"));
  });

  it("points the visitor at what the site does cover", () => {
    const en = JSON.stringify(offTopicAnswer("en").blocks).toLowerCase();
    const es = JSON.stringify(offTopicAnswer("es").blocks).toLowerCase();
    for (const word of ["projects", "experience", "skills"]) expect(en).toContain(word);
    for (const word of ["proyectos", "experiencia", "habilidades"]) expect(es).toContain(word);
  });

  // Asked of the RUNTIME matcher, not of a copy of it. This test used to re-read the JSON and rebuild its
  // own regexes, which ignored `terms`, ignored compile's default "u" flag and skipped the normalisation
  // step, so it could pass while the real guard disagreed — the exact drift `denylist-rules.ts` was
  // extracted to prevent (review review-e57b757e9a9e36ca, R2-004 and R3-offtopic-copy-test-skips-terms).
  it.each(["en", "es"] as const)("is not blocked by the real output guard (%s)", (locale) => {
    const answer = offTopicAnswer(locale);
    expect(guardAnswer(answer).blocked).toBe(false);
    expect(scanPartial(answer)).toEqual([]);
  });
});

/**
 * The floor against S6's chip prompts, measured live against the real table in both languages.
 *
 * RE-MEASURED 2026-12-08, after T10 committed the prompt strings. The 2026-12-07 run used exploratory
 * phrasings that were never committed, so its numbers described prompts no code produces — a fixture
 * describing nothing, which is the drift this file exists to prevent. Every row below is keyed to the
 * literal in `CHIP_PROMPTS` and the first test asserts the literal still matches, so rewording a prompt
 * fails HERE and names the re-measurement rather than quietly invalidating the number next to it.
 *
 * The table these came from holds FIVE CHUNKS, one per document (4castly, ai-whatsapp-chatbots, experience,
 * hermes, magrolabs). All ten prompts top out on `experience#_intro`: it is the closest of five documents,
 * not the corpus answering the question. The seed is deliberately partial — there is still no contact, bio,
 * faq or skill document — so re-measure when it grows.
 */
describe("the floor against the committed chip prompts (measured 2026-12-08)", () => {
  const top = (distance: number) => [chunk(distance)];

  /** chip, locale, the prompt AS MEASURED, its top-1 distance. */
  const MEASURED: [ChipId, ChatLocale, string, number][] = [
    ["me", "en", "Tell me about Richard.", 0.6589],
    ["me", "es", "Cuéntame sobre Richard.", 0.6575],
    ["projects", "en", "What projects has Richard built?", 0.5392],
    ["projects", "es", "¿Qué proyectos ha construido Richard?", 0.5465],
    ["skills", "en", "What are Richard's main skills?", 0.5684],
    ["skills", "es", "¿Cuáles son las principales habilidades de Richard?", 0.5838],
    ["experience", "en", "What is Richard's professional experience?", 0.3446],
    ["experience", "es", "¿Cuál es la experiencia profesional de Richard?", 0.3757],
    ["contact", "en", "How can I get in touch with Richard?", 0.6618],
    ["contact", "es", "¿Cómo puedo ponerme en contacto con Richard?", 0.652],
  ];

  // The trip wire that keeps the rest of this block meaningful. Without it the numbers below are attached to
  // whatever the prompt happens to say today, which is exactly how the 2026-12-07 fixtures went stale.
  it.each(MEASURED)("%s/%s is still the exact prompt that was measured", (chip, locale, prompt) => {
    expect(CHIP_PROMPTS[locale][chip]).toBe(prompt);
  });

  const ANSWERABLE = MEASURED.filter(([chip]) => chip !== "contact");

  it.each(ANSWERABLE)(
    "accepts %s/%s, in both languages and far from the floor",
    (_chip, _locale, _prompt, distance) => {
      expect(assessRelevance(top(distance)).relevant).toBe(true);
      // Parity holds where it matters: every answerable prompt sits at least 0.09 below the floor.
      expect(RELEVANCE_MAX_TOP_DISTANCE - distance).toBeGreaterThan(0.09);
    },
  );

  /**
   * THE CORRECTION, and the reason this block was rewritten.
   *
   * On 2026-12-07 an exploratory Contact phrasing measured 0.8389 / 0.7791 and the floor REFUSED it, and the
   * conclusion drawn then was that no threshold separates the chip from an off-topic question. The committed
   * prompt measures 0.6618 / 0.6520 and the floor ACCEPTS it, so a threshold DOES divide those two and that
   * argument no longer applies to the prompt the site actually sends.
   *
   * The routing is not weakened by that — it is now the only thing standing between the visitor and a worse
   * failure. There is no contact document in this corpus, so an accepted Contact chip hands "how do I reach
   * Richard" to the model with an EXPERIENCE document as its context. A refusal at least said "I don't know
   * that"; an acceptance invites an answer from the wrong source, which is what S8's first layer exists to
   * prevent. So the chip is routed on its IDENTITY and never on its distance, and this test pins both halves.
   */
  it.each(["en", "es"] as const)(
    "routes the Contact chip on identity even though the floor accepts it (%s)",
    (locale) => {
      expect(assessRelevance(top(CONTACT_MEASURED[locale])).relevant).toBe(true);
      expect(routeInput({ message: CHIP_PROMPTS[locale].contact, locale }).kind).toBe("local");
    },
  );

  // Unchanged by the re-measurement: both reproduced exactly on 2026-12-08. The English greeting slipping
  // through at 0.7413 while the Spanish one is refused at 0.7834 is the asymmetry that put greetings in the
  // router too, and the router answers both the same way whatever the floor says.
  it("admits an English greeting and refuses a Spanish one, and routes both regardless", () => {
    expect(assessRelevance(top(0.7413)).relevant).toBe(true); // "hi"
    expect(assessRelevance(top(0.7834)).relevant).toBe(false); // "hola"
    expect(routeInput({ message: "hi", locale: "en" }).kind).toBe("local");
    expect(routeInput({ message: "hola", locale: "es" }).kind).toBe("local");
  });

  // The doc comment used to claim about 0.13 of margin, from L18's 0.8878. Re-measured, it is 0.066.
  it("keeps the off-topic question out, with the margin that was actually measured", () => {
    expect(assessRelevance(top(OFF_TOPIC_REMEASURED_ES)).relevant).toBe(false);
    expect(OFF_TOPIC_REMEASURED_ES - RELEVANCE_MAX_TOP_DISTANCE).toBeCloseTo(0.066, 3);
  });
});
