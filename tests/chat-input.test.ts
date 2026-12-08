import { describe, expect, it } from "vitest";
import { buildChatRequest, CHIP_IDS, CHIP_PROMPTS, type ChipId } from "../lib/chat/input.ts";
import { DEFAULT_CHAT_MODEL_ID } from "../lib/chat/models.ts";
import { CHAT_LOCALES, parseChatRequest } from "../lib/chat/request.ts";

describe("the chip set (S6)", () => {
  it("is the five chips of the design, in order", () => {
    expect(CHIP_IDS).toEqual(["me", "projects", "skills", "experience", "contact"]);
  });

  it.each(CHAT_LOCALES)("has a distinct, non-empty prompt for every chip in %s", (locale) => {
    const prompts = chipPrompts(locale);
    expect(prompts).toHaveLength(5);
    for (const prompt of prompts) expect(prompt.trim().length).toBeGreaterThan(0);
    expect(new Set(prompts).size).toBe(5);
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

  it.each(cases)("%s/%s: the object a chip builds equals the object typing the same words builds", (locale, chip) => {
    const fromChip = buildChatRequest({ kind: "chip", chip }, { locale });
    const fromText = buildChatRequest({ kind: "text", text: CHIP_PROMPTS[locale][chip] }, { locale });
    expect(fromChip).toEqual(fromText);
    // Equal on the wire too, key order included: that is what the server actually receives.
    expect(JSON.stringify(fromChip)).toBe(JSON.stringify(fromText));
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
    expect(Object.keys(request)).toEqual(["message", "modelId", "locale"]);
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
    expect(Object.keys(request).sort()).toEqual(["locale", "message", "modelId"]);
  });
});
