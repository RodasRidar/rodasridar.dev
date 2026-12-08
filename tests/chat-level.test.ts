import { describe, expect, it } from "vitest";
import { ANSWER_LEVELS, answerLevelOf, doneData, isAnswerLevel } from "../lib/chat/level.ts";
import type { AnswerBlock } from "../lib/chat/response.ts";

const text: AnswerBlock = { type: "text", text: "Hi" };
const contact: AnswerBlock = { type: "contact_card", note: "Write to me." };
const skills: AnswerBlock = { type: "skills_grid", groups: [{ title: "Backend", skills: ["Node"] }] };

/**
 * The level is PROVENANCE: where an answer came from, decided by the code that produced it. These tests pin
 * the decision itself; the three emission points in `handler.ts` are driven through the real handler in
 * `chat-handler.test.ts`, because a pure function nobody calls proves nothing about the wire.
 */
describe("the interaction level (S5)", () => {
  it("names exactly the three levels the owner confirmed, in order", () => {
    expect(ANSWER_LEVELS).toEqual(["scripted", "structured", "free"]);
  });

  it("validates a value instead of trusting it: an unknown string is no level", () => {
    for (const level of ANSWER_LEVELS) expect(isAnswerLevel(level)).toBe(true);
    for (const bad of ["Scripted", "rag", "", "constructor", "__proto__", 1, null, undefined, {}, ["free"]]) {
      expect(isAnswerLevel(bad), String(bad)).toBe(false);
    }
  });

  describe("a model answer", () => {
    it("is structured when it carries ANY non-text block", () => {
      expect(answerLevelOf({ origin: "model", blocks: [skills], degraded: false })).toBe("structured");
      expect(answerLevelOf({ origin: "model", blocks: [text, contact], degraded: false })).toBe("structured");
    });

    it("is free when it carries only text blocks", () => {
      expect(answerLevelOf({ origin: "model", blocks: [text], degraded: false })).toBe("free");
      expect(answerLevelOf({ origin: "model", blocks: [text, text], degraded: false })).toBe("free");
    });

    // The guard replaces a blocked answer with a fixed refusal. That is deterministic output, exactly as the
    // off-topic refusal is, so calling it "free RAG" would credit the model with words the server wrote.
    it("is scripted when the output guard replaced it with the fixed refusal", () => {
      expect(answerLevelOf({ origin: "model", blocks: [text], degraded: false, blocked: true })).toBe("scripted");
    });
  });

  describe("a scripted answer", () => {
    it("is scripted whatever its shape: a contact card and a text block are both local", () => {
      expect(answerLevelOf({ origin: "scripted", blocks: [contact], degraded: false })).toBe("scripted");
      expect(answerLevelOf({ origin: "scripted", blocks: [text], degraded: false })).toBe("scripted");
    });
  });

  // The defect class of R3-001: a consumer cannot re-derive from a value what only its producer knows.
  // The same blocks, two origins, two levels. A level read off `block.type` could not tell these apart.
  it("gives the same blocks different levels when their provenance differs", () => {
    expect(answerLevelOf({ origin: "scripted", blocks: [contact], degraded: false })).toBe("scripted");
    expect(answerLevelOf({ origin: "model", blocks: [contact], degraded: false })).toBe("structured");
    expect(answerLevelOf({ origin: "scripted", blocks: [text], degraded: false })).toBe("scripted");
    expect(answerLevelOf({ origin: "model", blocks: [text], degraded: false })).toBe("free");
  });

  describe("a degraded answer carries NO level", () => {
    it.each(["scripted", "model"] as const)("from a %s origin, whatever its blocks", (origin) => {
      for (const blocks of [[text], [skills], [contact]]) {
        expect(answerLevelOf({ origin, blocks, degraded: true })).toBeUndefined();
      }
    });

    it("leaves the key off the wire payload rather than sending null or an empty string", () => {
      const data = doneData({ origin: "model", blocks: [text], degraded: true });
      expect(data).toEqual({ blocks: [text], degraded: true });
      expect(data).not.toHaveProperty("level");
    });
  });

  it("builds the done payload with the level when there is one", () => {
    expect(doneData({ origin: "scripted", blocks: [contact], degraded: false })).toEqual({
      blocks: [contact],
      degraded: false,
      level: "scripted",
    });
  });
});
