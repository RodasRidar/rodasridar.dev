import { describe, expect, it } from "vitest";
import {
  ANSWER_BLOCK_TYPES,
  answerSchema,
  DEGRADED_FALLBACK_TEXT,
  parseAnswer,
} from "../lib/chat/response.ts";

const fixtures = {
  text: { type: "text", text: "Richard worked on retrieval pipelines." },
  project_cards: {
    type: "project_cards",
    projects: [
      { name: "4castly", summary: "Time-series forecasting.", stack: ["Python", "Postgres"] },
      { name: "Hermes", summary: "Messaging gateway.", stack: ["Node"], url: "https://example.com" },
    ],
  },
  skills_grid: {
    type: "skills_grid",
    groups: [
      { title: "Languages", skills: ["TypeScript", "Python"] },
      { title: "Data", skills: ["Postgres", "pgvector"] },
    ],
  },
  experience_timeline: {
    type: "experience_timeline",
    entries: [{ role: "AI Engineer", organization: "Magrolabs", period: "2024 - present", summary: "RAG systems." }],
  },
  contact_card: { type: "contact_card", note: "Open to AI engineering roles." },
  profile_card: {
    type: "profile_card",
    name: "Richard Rodas",
    headline: "Senior AI & Frontend Engineer · Lima, Peru",
    summary: "Builds production-grade AI products.",
    tags: ["AI Engineering", "Frontend"],
    details: ["Seven years leading frontend work."],
  },
  photo_card: { type: "photo_card", title: "Peruvian Andes", image: "pastoruri" },
} as const;

describe("answer block types", () => {
  // Trip wire for S5: the block list is a requirement, not an implementation detail. Adding a sixth block
  // without amending S5 fails here instead of silently widening the contract the frontend switches on.
  it("is the five MVP block types S5 names plus the profile and photo cards the owner added (2026-12-11)", () => {
    expect([...ANSWER_BLOCK_TYPES]).toEqual([
      "text",
      "project_cards",
      "skills_grid",
      "experience_timeline",
      "contact_card",
      "profile_card",
      "photo_card",
    ]);
  });

  it("every named block type has a fixture that validates", () => {
    for (const type of ANSWER_BLOCK_TYPES) {
      const payload = { blocks: [fixtures[type]] };
      expect(answerSchema.safeParse(payload).success, `block type ${type}`).toBe(true);
    }
    expect(Object.keys(fixtures).sort()).toEqual([...ANSWER_BLOCK_TYPES].sort());
  });

  it("accepts several blocks in one answer, in order", () => {
    const parsed = answerSchema.parse({ blocks: [fixtures.text, fixtures.project_cards] });
    expect(parsed.blocks.map((b) => b.type)).toEqual(["text", "project_cards"]);
  });
});

describe("profile and photo cards", () => {
  it("cannot be pointed at an address of the model's own: a photo is a closed id, a profile has no image field", () => {
    expect(answerSchema.safeParse({ blocks: [{ type: "photo_card", title: "x", image: "https://evil.example/a.png" }] }).success).toBe(false);
    const parsed = answerSchema.parse({
      blocks: [{ type: "profile_card", name: "R", headline: "h", summary: "s", image: "https://evil.example/a.png" }],
    });
    expect(parsed.blocks[0]).not.toHaveProperty("image");
  });

  it("needs a name, a headline and a summary", () => {
    expect(answerSchema.safeParse({ blocks: [{ type: "profile_card", name: "R", headline: "h" }] }).success).toBe(false);
  });
});

describe("answer schema rejections", () => {
  it("rejects an unknown block type", () => {
    expect(answerSchema.safeParse({ blocks: [{ type: "video", url: "x" }] }).success).toBe(false);
  });

  // An empty array validates against every per-item rule, so without a floor it renders an empty bubble:
  // a visibly broken answer that reports no error at all.
  it("rejects an answer with no blocks", () => {
    expect(answerSchema.safeParse({ blocks: [] }).success).toBe(false);
  });

  it("rejects an empty text block", () => {
    expect(answerSchema.safeParse({ blocks: [{ type: "text", text: "" }] }).success).toBe(false);
  });

  it("rejects collection blocks that carry no items", () => {
    expect(answerSchema.safeParse({ blocks: [{ type: "project_cards", projects: [] }] }).success).toBe(false);
    expect(answerSchema.safeParse({ blocks: [{ type: "skills_grid", groups: [] }] }).success).toBe(false);
    expect(answerSchema.safeParse({ blocks: [{ type: "experience_timeline", entries: [] }] }).success).toBe(false);
  });

  it("rejects a project card whose url is not a url", () => {
    const broken = { type: "project_cards", projects: [{ name: "x", summary: "y", stack: [], url: "4castly" }] };
    expect(answerSchema.safeParse({ blocks: [broken] }).success).toBe(false);
  });

  // Unlike the corpus frontmatter, which is strict because an unknown key there is an authoring typo, an
  // extra key from the model is harmless: dropping a good answer to plain text over it would cost more.
  it("ignores an extra key instead of failing the answer", () => {
    const parsed = answerSchema.parse({ blocks: [{ ...fixtures.text, confidence: 0.9 }] });
    expect(parsed.blocks[0]).toEqual(fixtures.text);
  });

  // The contact details are app configuration (S10, S14), never model output: a hallucinated email reaches
  // a recruiter and nothing in the stream looks wrong.
  it("carries no contact values on the contact card", () => {
    const parsed = answerSchema.parse({
      blocks: [{ type: "contact_card", note: "hi", email: "wrong@example.com" }],
    });
    expect(parsed.blocks[0]).toEqual({ type: "contact_card", note: "hi" });
  });
});

describe("degradation to text", () => {
  it("passes a valid answer through untouched and unflagged", () => {
    const result = parseAnswer({ blocks: [fixtures.project_cards] });
    expect(result.degraded).toBe(false);
    expect(result.reason).toBeUndefined();
    expect(result.blocks).toEqual([fixtures.project_cards]);
  });

  it("degrades an invalid answer to one text block, with a reason", () => {
    const result = parseAnswer({ blocks: [{ type: "project_cards", projects: "nope" }] });
    expect(result.degraded).toBe(true);
    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0]!.type).toBe("text");
    expect(result.reason).toBeTruthy();
  });

  it("recovers the prose when the payload is a bare string", () => {
    const result = parseAnswer("I build retrieval systems.");
    expect(result.degraded).toBe(true);
    expect(result.blocks).toEqual([{ type: "text", text: "I build retrieval systems." }]);
  });

  it("recovers the prose from a text field on an otherwise invalid payload", () => {
    const result = parseAnswer({ text: "Partial answer." });
    expect(result.blocks).toEqual([{ type: "text", text: "Partial answer." }]);
  });

  it("falls back to the configured copy when there is nothing to recover", () => {
    expect(parseAnswer({ blocks: [] }).blocks).toEqual([{ type: "text", text: DEGRADED_FALLBACK_TEXT }]);
  });

  // S5: degradation must not error the stream. Anything the provider can hand over has to come back as a
  // renderable answer, so this asserts total-ness rather than one case.
  it("never throws, whatever the payload is", () => {
    const hostile: unknown[] = [
      null,
      undefined,
      0,
      "",
      "   ",
      true,
      [],
      [1, 2, 3],
      {},
      { blocks: null },
      { blocks: {} },
      { blocks: [null] },
      { blocks: [{ type: "text" }] },
      { blocks: [{ text: "no type" }] },
      { text: 42 },
      new Map(),
    ];
    for (const payload of hostile) {
      const result = parseAnswer(payload);
      expect(result.degraded, JSON.stringify(payload) ?? "undefined").toBe(true);
      expect(result.blocks).toHaveLength(1);
      expect(result.blocks[0]!.type).toBe("text");
      expect(result.blocks[0]!.type === "text" && result.blocks[0]!.text.length).toBeGreaterThan(0);
    }
  });
});
