import { describe, expect, it } from "vitest";
import {
  assessRelevance,
  offTopicAnswer,
  RELEVANCE_MAX_TOP_DISTANCE,
} from "../lib/chat/relevance.ts";
import { guardAnswer, scanPartial } from "../lib/chat/guard.ts";
import { parseAnswer } from "../lib/chat/response.ts";
import type { Retrieved } from "../lib/db/retrieve.ts";

// Measured against the real table in L18 (five-document corpus). Fixtures, not invented numbers.
const ON_TOPIC_TOP1 = { enBanking: 0.627, esBanking: 0.5988, enForecast: 0.5307, esForecast: 0.588 };
const OFF_TOPIC_TOP1 = { en: 0.9367, es: 0.8878 };
/** The same Spanish off-topic question, re-measured live on 2026-12-07: the margin shrank to 0.066. */
const OFF_TOPIC_REMEASURED_ES = 0.8262;
/** The S6 Contact chip, measured live on 2026-12-07. Farther than the off-topic question above. */
const CONTACT_CHIP = { en: 0.8389, es: 0.7791 };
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
 * Measured live on 2026-12-07 against the real table, with the five chip prompts of S6 in both languages.
 * These are not aspirations: they are what the deployed corpus returns today, and they are pinned here
 * because the conclusion is counter-intuitive and would otherwise be "fixed" by moving the constant.
 */
describe("the floor against the real chip prompts (measured 2026-12-07)", () => {
  const top = (distance: number) => [chunk(distance)];

  const ANSWERABLE: [string, number][] = [
    ["Me/en", 0.574], ["Me/es", 0.56],
    ["Projects/en", 0.6716], ["Projects/es", 0.6697],
    ["Skills/en", 0.6192], ["Skills/es", 0.6245],
    ["Experience/en", 0.4619], ["Experience/es", 0.4808],
  ];

  it.each(ANSWERABLE)("accepts %s at top-1 %d, in both languages and far from the floor", (_label, distance) => {
    expect(assessRelevance(top(distance)).relevant).toBe(true);
    // Parity is intact where it matters: every answerable prompt sits at least 0.08 below the floor.
    expect(RELEVANCE_MAX_TOP_DISTANCE - distance).toBeGreaterThan(0.08);
  });

  // THE KNOWN GAP. Do not "fix" this by moving RELEVANCE_MAX_TOP_DISTANCE: the Contact chip (0.8389 EN)
  // measures FARTHER than an off-topic Spanish question (0.8262), so every value that admits the chip also
  // admits the off-topic question. The Contact chip is not a corpus question — S10/S14 put contact details
  // in app config — so T10's input adapter must route it before retrieval. Same for a bare greeting.
  it("refuses the Contact chip and a Spanish greeting, which is T10's routing problem, not a threshold one", () => {
    expect(assessRelevance(top(CONTACT_CHIP.en)).relevant).toBe(false);
    expect(assessRelevance(top(CONTACT_CHIP.es)).relevant).toBe(false);
    expect(assessRelevance(top(0.7834)).relevant).toBe(false); // "hola"
    expect(assessRelevance(top(0.7413)).relevant).toBe(true); // "hi" — the half that is wrong
  });

  // The inversion itself, asked of the code rather than of two literals. `expect(0.8389)
  // .toBeGreaterThan(0.8262)` stood here and could never fail: it compared two constants and said nothing
  // about assessRelevance (review review-e57b757e9a9e36ca, R2-003). What matters is the consequence: there
  // is no value of the constant that admits the Contact chip and still refuses the off-topic question.
  it("has no threshold that admits the Contact chip without admitting the off-topic question", () => {
    const admitsContact = (floor: number) => CONTACT_CHIP.en <= floor;
    const refusesOffTopic = (floor: number) => OFF_TOPIC_REMEASURED_ES > floor;
    for (let floor = 0.6; floor <= 1.0; floor = Number((floor + 0.005).toFixed(3))) {
      expect(admitsContact(floor) && refusesOffTopic(floor), `floor ${floor}`).toBe(false);
    }
    // And the constant in force refuses both, which is the behaviour T10 has to route around.
    expect(assessRelevance(top(CONTACT_CHIP.en)).relevant).toBe(false);
    expect(assessRelevance(top(OFF_TOPIC_REMEASURED_ES)).relevant).toBe(false);
  });

  // The doc comment used to claim about 0.13 of margin, from L18's 0.8878. Re-measured, it is 0.066.
  it("keeps the off-topic question out, with the margin that was actually measured", () => {
    expect(assessRelevance(top(OFF_TOPIC_REMEASURED_ES)).relevant).toBe(false);
    expect(OFF_TOPIC_REMEASURED_ES - RELEVANCE_MAX_TOP_DISTANCE).toBeCloseTo(0.066, 3);
  });
});
