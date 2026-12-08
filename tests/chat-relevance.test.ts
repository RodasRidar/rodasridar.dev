import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  assessRelevance,
  offTopicAnswer,
  RELEVANCE_MAX_TOP_DISTANCE,
} from "../lib/chat/relevance.ts";
import { parseAnswer } from "../lib/chat/response.ts";
import type { Retrieved } from "../lib/db/retrieve.ts";

// Measured against the real table in L18 (five-document corpus). Fixtures, not invented numbers.
const ON_TOPIC_TOP1 = { enBanking: 0.627, esBanking: 0.5988, enForecast: 0.5307, esForecast: 0.588 };
const OFF_TOPIC_TOP1 = { en: 0.9367, es: 0.8878 };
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
    const bestOffTopic = Math.min(...Object.values(OFF_TOPIC_TOP1)); // Spanish: the narrower side
    expect(RELEVANCE_MAX_TOP_DISTANCE).toBeGreaterThanOrEqual(0.75);
    expect(RELEVANCE_MAX_TOP_DISTANCE).toBeLessThanOrEqual(0.8);
    expect(RELEVANCE_MAX_TOP_DISTANCE - worstOnTopic).toBeGreaterThanOrEqual(0.1);
    expect(bestOffTopic - RELEVANCE_MAX_TOP_DISTANCE).toBeGreaterThanOrEqual(0.1);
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

  it("contains nothing the committed output denylist would block", () => {
    const { patterns } = JSON.parse(readFileSync("content/corpus/denylist.json", "utf8")) as {
      patterns: { name: string; pattern: string; flags: string }[];
    };
    expect(patterns.length).toBeGreaterThan(0);
    for (const locale of ["en", "es"] as const) {
      const text = JSON.stringify(offTopicAnswer(locale).blocks);
      for (const p of patterns) {
        expect(new RegExp(p.pattern, p.flags).test(text), `${locale} matches ${p.name}`).toBe(false);
      }
    }
  });
});
