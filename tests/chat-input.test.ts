import { describe, expect, it } from "vitest";
import { buildChatRequest, CHIP_IDS, CHIP_PROMPTS, type ChipId } from "../lib/chat/input.ts";
import { DEFAULT_CHAT_MODEL_ID } from "../lib/chat/models.ts";
import { CHAT_LOCALES, parseChatRequest } from "../lib/chat/request.ts";

describe("the chip set (S6)", () => {
  it("is the five chips of the design plus Fun, in order", () => {
    expect(CHIP_IDS).toEqual(["me", "projects", "skills", "experience", "contact", "fun"]);
  });

  it.each(CHAT_LOCALES)("has a distinct, non-empty prompt for every chip in %s", (locale) => {
    const prompts = chipPrompts(locale);
    expect(prompts).toHaveLength(6);
    for (const prompt of prompts) expect(prompt.trim().length).toBeGreaterThan(0);
    expect(new Set(prompts).size).toBe(6);
  });

  it("covers exactly the same chips in both locales", () => {
    expect(Object.keys(CHIP_PROMPTS.en)).toEqual(Object.keys(CHIP_PROMPTS.es));
  });
});

function chipPrompts(locale: (typeof CHAT_LOCALES)[number]): string[] {
  return CHIP_IDS.map((chip) => CHIP_PROMPTS[locale][chip]);
}

/** S6's acceptance, literally: "a chip click produces the same request shape as typed input". */
describe("a chip and typed text make the same request (S6 acceptance)", () => {
  const cases = CHAT_LOCALES.flatMap((locale) => CHIP_IDS.map((chip) => [locale, chip] as const));

  // They differ in exactly one field, `source` (T13, L36 decision 4): metadata on the one path, so the funnel
  // can tell a chip click from the same sentence typed. Everything the pipeline acts on stays identical.
  it.each(cases)("%s/%s: the object a chip builds equals the object typing the same words builds, bar `source`", (locale, chip) => {
    const fromChip = buildChatRequest({ kind: "chip", chip }, { locale });
    const fromText = buildChatRequest({ kind: "text", text: CHIP_PROMPTS[locale][chip] }, { locale });
    const { source: chipSource, ...chipRest } = fromChip;
    const { source: textSource, ...textRest } = fromText;
    expect(chipRest).toEqual(textRest);
    expect([chipSource, textSource]).toEqual(["chip", "text"]);
    // Equal on the wire too, key order included, once `source` is set aside.
    expect(JSON.stringify(chipRest)).toBe(JSON.stringify(textRest));
  });

  // Through the REAL boundary schema, not a copy of its rules: whatever the server's validation becomes,
  // this test follows it.
  it.each(cases)("%s/%s: is accepted by parseChatRequest and survives it unchanged", (locale, chip) => {
    const request = buildChatRequest({ kind: "chip", chip }, { locale });
    const parsed = parseChatRequest(JSON.parse(JSON.stringify(request)));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value).toEqual(request);
  });

  it("builds typed text through the same function, with the same fields", () => {
    const request = buildChatRequest({ kind: "text", text: "What does he build?" }, { locale: "es" });
    expect(Object.keys(request)).toEqual(["message", "modelId", "locale", "source"]);
    expect(parseChatRequest(request)).toEqual({ ok: true, value: request });
  });

  it("spells the default model out instead of leaving it to the server, for chips and text alike", () => {
    for (const chip of CHIP_IDS as readonly ChipId[]) {
      expect(buildChatRequest({ kind: "chip", chip }, { locale: "en" }).modelId).toBe(DEFAULT_CHAT_MODEL_ID);
    }
    expect(buildChatRequest({ kind: "text", text: "x" }, { locale: "en" }).modelId).toBe(DEFAULT_CHAT_MODEL_ID);
  });

  it("carries a chosen model id", () => {
    const second = "any/model";
    expect(buildChatRequest({ kind: "chip", chip: "me" }, { locale: "en", modelId: second }).modelId).toBe(second);
  });

  it("does not pass through anything the visitor typed besides the message (no extra keys)", () => {
    const request = buildChatRequest({ kind: "text", text: "hello" }, { locale: "en" });
    expect(Object.keys(request).sort()).toEqual(["locale", "message", "modelId", "source"]);
  });
});

describe("`source` on the request (T13, L36 decision 4)", () => {
  it("is 'chip' for a chip and 'text' for typed text, from the one builder", () => {
    expect(buildChatRequest({ kind: "chip", chip: "me" }, { locale: "en" }).source).toBe("chip");
    expect(buildChatRequest({ kind: "text", text: "hi" }, { locale: "en" }).source).toBe("text");
  });

  it("survives the real boundary schema", () => {
    for (const source of ["chip", "text"] as const) {
      const parsed = parseChatRequest({ message: "hi", source });
      expect(parsed).toMatchObject({ ok: true, value: { source } });
    }
  });

  it("is optional with a default, so a request already in flight still parses", () => {
    expect(parseChatRequest({ message: "hi" })).toMatchObject({ ok: true, value: { source: "text" } });
    expect(parseChatRequest({ message: "hi", modelId: DEFAULT_CHAT_MODEL_ID, locale: "es" })).toMatchObject({ ok: true });
  });

  it("rejects a value outside the enum", () => {
    expect(parseChatRequest({ message: "hi", source: "voice" }).ok).toBe(false);
    expect(parseChatRequest({ message: "hi", source: "" }).ok).toBe(false);
  });
});
