import { describe, expect, it } from "vitest";
import { CHIP_IDS, CHIP_PROMPTS, type ChipId } from "../lib/chat/input.ts";
import { guardAnswer, scanPartial } from "../lib/chat/guard.ts";
import { CHAT_LOCALES } from "../lib/chat/request.ts";
import { parseAnswer } from "../lib/chat/response.ts";
import { CONTACT_NOTE, FUN_COPY, GREETING_COPY, normalizeInput, routeInput } from "../lib/chat/route-input.ts";

const route = (message: string, locale: "en" | "es" = "en") => routeInput({ message, locale });

/**
 * MEASURED, not preferred (relevance.ts, and tests/chat-relevance.test.ts "the floor against the committed
 * chip prompts"): the corpus holds no contact document, so nothing retrieval returns answers this chip at
 * any distance. Re-measured 2026-12-08 the committed prompt sits at 0.6618 (EN) / 0.6520 (ES), which the
 * floor ACCEPTS — the worse outcome, because an accepted contact question reaches the model holding an
 * experience document. An earlier uncommitted phrasing was refused at 0.8389. The verdict flipping on
 * wording is why the router matches the chip's identity and never its distance.
 */
describe("the Contact chip is routed locally", () => {
  it.each(CHAT_LOCALES)("answers the %s chip prompt with a contact_card, without retrieval", (locale) => {
    const routed = route(CHIP_PROMPTS[locale].contact, locale);
    expect(routed.kind).toBe("local");
    if (routed.kind !== "local") return;
    expect(routed.answer.degraded).toBe(false);
    expect(routed.answer.blocks.map((b) => b.type)).toEqual(["contact_card"]);
  });

  it.each([
    ["upper case", (s: string) => s.toUpperCase()],
    ["padding", (s: string) => `   ${s}  `],
    ["collapsed whitespace", (s: string) => s.replace(/ /g, "   ")],
    ["no trailing punctuation", (s: string) => s.replace(/[.?]+$/u, "")],
    ["trailing punctuation", (s: string) => `${s}!!`],
  ])("still matches with %s", (_name, mutate) => {
    for (const locale of CHAT_LOCALES) {
      expect(route(mutate(CHIP_PROMPTS[locale].contact), locale).kind).toBe("local");
    }
  });

  it("matches a pasted prompt in the other language, answering in the request's language", () => {
    const routed = route(CHIP_PROMPTS.en.contact, "es");
    expect(routed.kind).toBe("local");
    if (routed.kind === "local") expect(routed.answer.blocks[0]).toEqual({ type: "contact_card", note: CONTACT_NOTE.es });
  });

  it("answers in the visitor's language", () => {
    const en = route(CHIP_PROMPTS.en.contact, "en");
    const es = route(CHIP_PROMPTS.es.contact, "es");
    expect(en).not.toEqual(es);
    if (en.kind === "local") expect(en.answer.blocks[0]).toEqual({ type: "contact_card", note: CONTACT_NOTE.en });
  });

  // `contact_card` carries no address by design (response.ts). The router must not become the second place
  // the site's contact details live.
  it("carries no email address and no URL", () => {
    for (const locale of CHAT_LOCALES) {
      const routed = route(CHIP_PROMPTS[locale].contact, locale);
      const json = JSON.stringify(routed);
      expect(json).not.toMatch(/@/);
      expect(json).not.toMatch(/https?:|www\./i);
    }
  });

  it("does not route a different contact question, which is a real question for retrieval", () => {
    expect(route("Can you give me Richard's phone number?").kind).toBe("retrieve");
  });
});

describe("a bare greeting is routed locally", () => {
  const GREETINGS = [
    "hi", "Hi!", "hello", "Hello.", "hey", "HEY", "hi there", "good morning",
    "hola", "¡Hola!", "buenas", "Buenos días", "buenos dias", "¿Qué tal?", "que tal", "hola, qué tal", "buenas tardes",
  ];

  it.each(GREETINGS)("%s -> a single text block that says what the site covers", (greeting) => {
    const routed = route(greeting, /^(hola|¡hola|buen|¿qu|que)/i.test(greeting) ? "es" : "en");
    expect(routed.kind).toBe("local");
    if (routed.kind !== "local") return;
    expect(routed.answer.degraded).toBe(false);
    expect(routed.answer.blocks).toHaveLength(1);
    expect(routed.answer.blocks[0]?.type).toBe("text");
  });

  it("answers in the visitor's language, naming what the site can answer", () => {
    const en = JSON.stringify(route("hello", "en")).toLowerCase();
    const es = JSON.stringify(route("hola", "es")).toLowerCase();
    for (const word of ["projects", "experience", "skills"]) expect(en).toContain(word);
    for (const word of ["proyectos", "experiencia", "habilidades"]) expect(es).toContain(word);
  });

  // The routing is deliberately narrow: a wrong `local` discards what the visitor asked.
  it.each([
    "hola, qué proyectos tiene?",
    "Hola! Cuéntame sobre su experiencia",
    "hi, what projects has he built?",
    "hello there, what is his stack?",
    "hola mundo",
    "hi hi hi",
    "high availability",
    "hey, ¿trabajaste en bancos?",
  ])("sends %s to retrieval because it carries a real question", (message) => {
    expect(route(message, "es").kind).toBe("retrieve");
    expect(route(message, "en").kind).toBe("retrieve");
  });
});

describe("everything else, including the four RAG chips, goes through retrieval", () => {
  const RAG_CHIPS = CHIP_IDS.filter((chip) => chip !== "contact" && chip !== "fun") as ChipId[];
  const cases = CHAT_LOCALES.flatMap((locale) => RAG_CHIPS.map((chip) => [locale, chip] as const));

  // Measured 0.3446-0.6589 against a floor of 0.76 (2026-12-08, committed prompts). Pinned so nobody
  // "helpfully" routes them later and starts answering from a script what the corpus is there to answer.
  it.each(cases)("%s/%s stays on RAG", (locale, chip) => {
    expect(route(CHIP_PROMPTS[locale][chip], locale)).toEqual({ kind: "retrieve" });
  });

  it("is exactly two chips that are routed: Contact and Fun", () => {
    const local = CHAT_LOCALES.flatMap((locale) =>
      CHIP_IDS.filter((chip) => route(CHIP_PROMPTS[locale][chip], locale).kind === "local").map((chip) => chip),
    );
    expect(local).toEqual(["contact", "fun", "contact", "fun"]);
  });

  it.each(["What does he build?", "who won in 1986?", "¿quién ganó en 1986?", "", "   "])(
    "sends %j to retrieval",
    (message) => {
      expect(route(message).kind).toBe("retrieve");
    },
  );
});

describe("normalizeInput", () => {
  it("folds case, accents, punctuation and whitespace", () => {
    expect(normalizeInput("  ¿Qué   TAL?! ")).toBe("que tal");
  });
});

/**
 * The routed answers must survive what every model answer survives. Run against the REAL schema and the REAL
 * output guard, never a copy of their rules (the lesson of review-e57b757e9a9e36ca).
 */
describe("routed answers pass the real validation and the real output guard", () => {
  const answers = CHAT_LOCALES.flatMap((locale) => [
    [`contact/${locale}`, route(CHIP_PROMPTS[locale].contact, locale)] as const,
    [`greeting/${locale}`, route(locale === "en" ? "hello" : "hola", locale)] as const,
  ]);

  it.each(answers)("%s", (_name, routed) => {
    expect(routed.kind).toBe("local");
    if (routed.kind !== "local") return;
    expect(parseAnswer({ blocks: routed.answer.blocks })).toEqual({ blocks: routed.answer.blocks, degraded: false });
    expect(guardAnswer(routed.answer).blocked).toBe(false);
    expect(scanPartial(routed.answer)).toEqual([]);
  });

  it("is deterministic", () => {
    expect(route(CHIP_PROMPTS.en.contact)).toEqual(route(CHIP_PROMPTS.en.contact));
  });

  it("keeps the copy in one constant per locale", () => {
    expect(Object.keys(GREETING_COPY).sort()).toEqual([...CHAT_LOCALES].sort());
    expect(Object.keys(CONTACT_NOTE).sort()).toEqual([...CHAT_LOCALES].sort());
  });
});

describe("the Fun chip is routed locally", () => {
  it.each(CHAT_LOCALES)("answers the %s chip prompt with a photo card and two paragraphs, without retrieval", (locale) => {
    const routed = route(CHIP_PROMPTS[locale].fun, locale);
    expect(routed.kind).toBe("local");
    if (routed.kind !== "local") return;
    expect(routed.answer.degraded).toBe(false);
    expect(routed.answer.blocks).toEqual([
      { type: "photo_card", title: FUN_COPY[locale].title, image: "pastoruri" },
      { type: "text", text: FUN_COPY[locale].paragraphs[0] },
      { type: "text", text: FUN_COPY[locale].paragraphs[1] },
    ]);
  });

  it("matches the prompt of either language whatever the request locale says", () => {
    expect(route(CHIP_PROMPTS.en.fun, "es").kind).toBe("local");
    expect(route(CHIP_PROMPTS.es.fun, "en").kind).toBe("local");
  });

  it("passes the real schema and the real output guard, so a denylisted word cannot ship in it", async () => {
    const { guardAnswer } = await import("../lib/chat/guard.ts");
    const { answerSchema } = await import("../lib/chat/response.ts");
    for (const locale of CHAT_LOCALES) {
      const routed = route(CHIP_PROMPTS[locale].fun, locale);
      if (routed.kind !== "local") throw new Error("not routed");
      expect(answerSchema.safeParse({ blocks: routed.answer.blocks }).success).toBe(true);
      expect(guardAnswer(routed.answer).blocked).toBe(false);
    }
  });
});
