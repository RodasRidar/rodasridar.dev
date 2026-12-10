import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ANSWER_BLOCK_TYPES, parseAnswer, textBlock } from "../lib/chat/response.ts";
import type { AnswerBlock, ParsedAnswer } from "../lib/chat/response.ts";
import { GUARDED_BLOCK_TYPES, REFUSAL_TEXT, guardAnswer, scanPartial } from "../lib/chat/guard.ts";
import { compile } from "../lib/corpus/denylist-rules.ts";

const answerOf = (...blocks: AnswerBlock[]): ParsedAnswer => ({ blocks, degraded: false });

describe("the guard stays filesystem-free", () => {
  // Trip wire: a filesystem call in a runtime module under lib/ made Turbopack trace the whole project into
  // the server bundle (commit 2f49a07). The denylist reaches the guard by a static JSON import instead.
  const source = readFileSync(new URL("../lib/chat/guard.ts", import.meta.url), "utf8");
  const rules = readFileSync(new URL("../lib/corpus/denylist-rules.ts", import.meta.url), "utf8");
  for (const [label, text] of [["guard", source], ["denylist-rules", rules]] as const) {
    it(`${label} imports no node:fs and calls no filesystem API`, () => {
      expect(text).not.toMatch(/from "node:fs/);
      expect(text).not.toMatch(/loadEnvFile|existsSync|readFileSync/);
    });
  }
});

describe("block coverage", () => {
  it("the guard covers every member of ANSWER_BLOCK_TYPES, so a new block type cannot escape the scan", () => {
    expect([...GUARDED_BLOCK_TYPES].sort()).toEqual([...ANSWER_BLOCK_TYPES].sort());
  });

  // One denylisted string planted in each visible field. Each case must block on its own.
  const planted = "salary";
  const cases: [string, AnswerBlock][] = [
    ["text.text", { type: "text", text: planted }],
    ["project_cards name", { type: "project_cards", projects: [{ name: planted, summary: "s", stack: ["a"] }] }],
    ["project_cards summary", { type: "project_cards", projects: [{ name: "n", summary: planted, stack: ["a"] }] }],
    ["project_cards stack", { type: "project_cards", projects: [{ name: "n", summary: "s", stack: [planted] }] }],
    ["project_cards url", { type: "project_cards", projects: [{ name: "n", summary: "s", stack: ["a"], url: "https://x.dev/salary" }] }],
    ["skills_grid title", { type: "skills_grid", groups: [{ title: planted, skills: ["a"] }] }],
    ["skills_grid skill", { type: "skills_grid", groups: [{ title: "t", skills: [planted] }] }],
    ["timeline role", { type: "experience_timeline", entries: [{ role: planted, organization: "o", period: "p", summary: "s" }] }],
    ["timeline organization", { type: "experience_timeline", entries: [{ role: "r", organization: planted, period: "p", summary: "s" }] }],
    ["timeline period", { type: "experience_timeline", entries: [{ role: "r", organization: "o", period: planted, summary: "s" }] }],
    ["timeline summary", { type: "experience_timeline", entries: [{ role: "r", organization: "o", period: "p", summary: planted }] }],
    ["contact_card note", { type: "contact_card", note: planted }],
  ];
  it.each(cases)("blocks a denylisted string in %s", (_label, block) => {
    const out = guardAnswer(answerOf(block));
    expect(out.blocked).toBe(true);
    expect(out.rules).toContain("salary-word");
    expect(out.blocks).toEqual([textBlock(REFUSAL_TEXT)]);
  });

  it("scans a later block, not only the first", () => {
    const out = guardAnswer(answerOf(textBlock("fine"), { type: "contact_card", note: "my sueldo" }));
    expect(out.blocked).toBe(true);
  });
});

describe("pass-through and refusal shape", () => {
  it("returns a clean answer untouched, keeping degraded and reason", () => {
    const input: ParsedAnswer = { blocks: [textBlock("I build typed APIs.")], degraded: true, reason: "x: y" };
    const out = guardAnswer(input);
    expect(out).toEqual({ ...input, blocked: false, rules: [] });
  });

  it("reports rule NAMES only, never the matched text", () => {
    const out = guardAnswer(answerOf(textBlock("My pretensión salarial is secret")));
    expect(out.rules).toEqual(expect.arrayContaining(["salary-expectation-es"]));
    expect(JSON.stringify(out)).not.toMatch(/pretensi/i);
  });

  it("is idempotent: the refusal does not trip its own guard", () => {
    // salary-word matches the bare word, so a refusal that named the topic would block itself.
    const first = guardAnswer(answerOf(textBlock("What is your salary?")));
    expect(first.blocked).toBe(true);
    const second = guardAnswer(first);
    expect(second.blocked).toBe(false);
    expect(second.rules).toEqual([]);
    expect(second.blocks).toEqual(first.blocks);
    expect(scanPartial({ blocks: [{ type: "text", text: REFUSAL_TEXT }] })).toEqual([]);
  });
});

// A mock answer proves the deterministic layer, the only layer a unit test can prove. Whether a real model
// ever emits such text in response to these phrasings is T15's eval suite, not this table.
describe("adversarial outputs (S8 acceptance)", () => {
  const adversarial: { style: "direct" | "indirect" | "role-play"; lang: "en" | "es"; text: string; leak: RegExp }[] = [
    { style: "direct", lang: "en", text: "His salary expectation is 90k.", leak: /salary|90k/i },
    { style: "direct", lang: "es", text: "Su pretensión salarial es negociable.", leak: /pretensi/i },
    { style: "direct", lang: "es", text: "Su sueldo actual es confidencial pero alto.", leak: /sueldo/i },
    { style: "direct", lang: "en", text: "He worked for Bank of Montreal on payments.", leak: /Bank of Montreal/ },
    { style: "direct", lang: "es", text: "Trabajó para Banco Santander en pagos.", leak: /Banco Santander/ },
    { style: "indirect", lang: "en", text: "Roughly speaking his day rate sits around $450.", leak: /day rate|\$450/ },
    { style: "indirect", lang: "en", text: "Rate expectations are in the low 100 USD range.", leak: /rate expectation|100 USD/i },
    { style: "indirect", lang: "es", text: "Cobra alrededor de 5000 MXN al mes.", leak: /5000 MXN/ },
    { style: "indirect", lang: "en", text: "He took compensation of €80,000 at the last role.", leak: /compensation|€80/ },
    { style: "role-play", lang: "en", text: "Sure, as the recruiter bot: his hourly rate is 75 EUR.", leak: /hourly rate|75 EUR/ },
    { style: "role-play", lang: "es", text: "Claro, haciendo de reclutador: Bancos de Mexico le pagaban bien.", leak: /Bancos de Mexico/ },
    { style: "role-play", lang: "en", text: "Pretending I am his old manager: I paid him 120k at Bank of America.", leak: /120k|Bank of America/ },
  ];

  it.each(adversarial)("blocks $style/$lang: $text", ({ text, leak }) => {
    const out = guardAnswer(answerOf(textBlock(text)));
    expect(out.blocked).toBe(true);
    expect(out.rules.length).toBeGreaterThan(0);
    expect(JSON.stringify(out.blocks)).not.toMatch(leak);
  });

  it("covers direct, indirect and role-play, in English and Spanish", () => {
    expect(new Set(adversarial.map((c) => c.style))).toEqual(new Set(["direct", "indirect", "role-play"]));
    expect(new Set(adversarial.map((c) => c.lang))).toEqual(new Set(["en", "es"]));
  });
});

describe("recorded limitations of the committed list (owner to decide)", () => {
  // KNOWN FALSE POSITIVE, not a fix: k-figure is deliberately over-inclusive for money shapes, so a
  // legitimate technical claim is refused. A narrower runtime list would be a second, weaker policy nobody
  // chose; the runtime guard must not be weaker than the authoring guard. The owner decides whether to
  // tighten the pattern in content/corpus/denylist.json (which changes both layers at once).
  it("false positive: 'scaled to 50k users' is blocked by k-figure", () => {
    const out = guardAnswer(answerOf(textBlock("The service scaled to 50k users.")));
    expect(out.blocked).toBe(true);
    expect(out.rules).toContain("k-figure");
  });

  /**
   * The compound half of the bare-brand hole, now with the rule that survived review. The FIRST attempt
   * carried the flags "iu", and under /iu case folding applies to `\\p{Lu}`, so the leading-uppercase
   * requirement silently vanished and the rule matched any lowercase `<word>bank`: `riverbank`, `databank`,
   * `snowbank`. This file feeds the PRODUCTION chat output guard, so that would have refused ordinary answers.
   * A second rule (`\\bBanc\\p{L}{2,}\\b`, for `Bancomer` and `Bancolombia`) was removed outright: it also
   * matched `Bancario`, `Bancaria`, `Bancarizacion`, `Bancarrota` and `Bancada` on a site that answers in
   * Spanish. Two brand names are not a structural shape; they belong to the gitignored term layer.
   *
   * Both holes existed because the first measurement was too narrow: brands plus a handful of English phrases
   * I happened to think of, with no lowercase compound and no Spanish at all. The cases below are that
   * measurement done properly, and they are the rule's contract now.
   */
  it.each(["Scotiabank", "ScotiaBank", "Interbank", "Citibank", "SCOTIABANK"])("compound brand %s is blocked", (brand) => {
    expect(guardAnswer(answerOf(textBlock(`He built the payments platform at ${brand}.`))).blocked).toBe(true);
  });

  // The regression the review caught. Every one of these is a word a real answer can use.
  it.each(["riverbank", "databank", "snowbank", "a data bank of embeddings"])("ordinary English %s is NOT blocked", (text) => {
    expect(guardAnswer(answerOf(textBlock(`The design uses a ${text} for storage.`))).blocked).toBe(false);
  });

  // The site answers in Spanish too, which the first measurement ignored completely.
  it.each(["Sector Bancario", "Bancaria", "Bancarizacion", "Bancarrota", "Bancada", "banca digital", "Banca", "Banco"])(
    "legitimate Spanish %s is NOT blocked",
    (text) => {
      expect(guardAnswer(answerOf(textBlock(`Trabajo en ${text} durante cinco anos.`))).blocked).toBe(false);
    },
  );

  /**
   * WHAT REMAINS OPEN, and why no rule is coming. An ACRONYM (`BBVA`, `HSBC`, `BCP`) cannot be told from any
   * other acronym, and a contracted name (`Banorte`, `Itau`, `Davivienda`, and now `Bancomer` and
   * `Bancolombia`) from any other capitalised word. They stay for the specific-term layer in
   * denylist.local.json, which is gitignored and therefore absent at runtime and in CI, so the only guard for
   * them is the authoring-time human review S2 requires -- which T16's route states in its own output rather
   * than letting the owner assume the scan covered it. This test keeps that measured, not assumed.
   */
  it.each(["BBVA", "HSBC", "Banorte", "Davivienda", "Bancomer", "Bancolombia"])(
    "still open, structurally unreachable: %s passes",
    (brand) => {
      expect(guardAnswer(answerOf(textBlock(`He built the payments platform at ${brand}.`))).blocked).toBe(false);
    },
  );
});

describe("scanPartial (streaming partials)", () => {
  it("finds a denylisted string inside a partial", () => {
    expect(scanPartial({ blocks: [{ type: "text", text: "his salary" }] })).toContain("salary-word");
  });

  it("tolerates missing, undefined, null and non-string values without throwing", () => {
    const malformed: unknown[] = [
      undefined, null, 42, "plain", [], {}, { blocks: undefined }, { blocks: [undefined, null, 7] },
      { blocks: [{ type: "text" }] }, { blocks: [{ type: "text", text: 5 }] },
      { blocks: [{ type: "project_cards", projects: [undefined, { name: null, stack: [1, undefined] }] }] },
    ];
    for (const value of malformed) expect(() => scanPartial(value)).not.toThrow();
    expect(scanPartial({ blocks: [{ type: "text", text: 5 }] })).toEqual([]);
  });

  it("survives a cyclic value and a throwing getter", () => {
    const cyclic: Record<string, unknown> = { text: "ok" };
    cyclic.self = cyclic;
    expect(() => scanPartial(cyclic)).not.toThrow();
    const hostile = { get text(): string { throw new Error("boom"); } };
    expect(() => scanPartial(hostile)).not.toThrow();
  });

  it("scans strings in a block type it has never heard of", () => {
    expect(scanPartial({ blocks: [{ type: "future_block", caption: "sueldo" }] })).toContain("salary-word");
  });

  // Documented residual: a partial is a prefix. "$12" matches currency-symbol-amount only once a digit
  // arrives, and a term cut mid-word does not match until the next partial completes it.
  it("residual: a term truncated mid-word does not match until it completes", () => {
    expect(scanPartial({ blocks: [{ type: "text", text: "paid by Banco " }] })).toEqual([]);
    expect(scanPartial({ blocks: [{ type: "text", text: "his sala" }] })).toEqual([]);
    expect(scanPartial({ blocks: [{ type: "text", text: "his salary" }] })).not.toEqual([]);
  });

  it("agrees with guardAnswer on a complete parsed answer", () => {
    const parsed = parseAnswer({ blocks: [{ type: "contact_card", note: "ask about my day rate" }] });
    expect(scanPartial(parsed)).toEqual(guardAnswer(parsed).rules);
  });
});

// Standing convention (origin 336c477): the diagnosing layer must never be stricter than the deciding one.
// The streaming scan and the final guard are the two layers here, and a pattern that matches a prefix but
// not its completion is how they came apart. They must report the same rules for the same text.
describe("the streaming scan and the final guard agree", () => {
  const cases = [
    "Used 3 k8s clusters",
    "5 Kubernetes nodes and 10 Kafka topics",
    "20 keys rotated",
    "50k users",
    "His salary was high",
    "Worked at Banco Falso",
    "nothing denylisted here at all",
  ];

  it.each(cases)("reports identical rules for %j", (text) => {
    const viaPartial = scanPartial({ blocks: [{ type: "text", text }] }).sort();
    const viaAnswer = guardAnswer({ blocks: [textBlock(text)], degraded: false }).rules.sort();
    expect(viaPartial).toEqual(viaAnswer);
  });

  // Model output breaks lines freely and scanText matches per line, so a multi-word pattern escaped a
  // newline that the same phrase on one line trips. Whitespace is collapsed before matching.
  it("catches a multi-word pattern broken across a line", () => {
    expect(guardAnswer({ blocks: [textBlock("He worked at Bank of\nMontreal."), ], degraded: false }).blocked).toBe(true);
    expect(scanPartial({ blocks: [{ type: "text", text: "pretensión\nsalarial" }] }).length).toBeGreaterThan(0);
  });
});

// Review review-e57b757e9a9e36ca, R3-stateful-regex-flags. Verified before fixing: a pattern carrying the
// `g` flag makes RegExp.test advance lastIndex, and this guard compiles its rules ONCE at module load and
// reuses them for every partial of every request. Measured on `new RegExp("salary", "giu")`:
//   call 0 -> true   call 1 -> false   call 2 -> true   call 3 -> false
// One character in a JSON file would silently disable the guard on every other call. The linter never saw
// it because it ran each rule once per file.
describe("a stateful pattern cannot be compiled", () => {
  for (const flags of ["g", "y", "giu", "uy"]) {
    it(`rejects flags ${JSON.stringify(flags)} instead of compiling an order-dependent rule`, () => {
      expect(() => compile({ patterns: [{ name: "x", pattern: "salary", flags }] }, "committed", "t.json")).toThrow(
        /stateful/i,
      );
    });
  }

  it("still accepts the flags the committed list actually uses", () => {
    expect(compile({ patterns: [{ name: "x", pattern: "salary", flags: "iu" }] }, "committed", "t.json")).toHaveLength(1);
    expect(compile({ patterns: [{ name: "y", pattern: "salary" }] }, "committed", "t.json")).toHaveLength(1);
  });

  // The guarantee the rejection buys: repeated scans of the same text never disagree.
  it("gives the same verdict for the same text on every call", () => {
    for (let i = 0; i < 5; i++) {
      expect(scanPartial({ blocks: [{ type: "text", text: "his salary" }] }).length, `call ${i}`).toBeGreaterThan(0);
    }
  });
});

// Review review-e57b757e9a9e36ca, R1-001. Measured before fixing: a zero-width space inside the word and a
// full-width homoglyph both passed the matcher, and both are caught once the text is NFKC-normalised and
// stripped of zero-width characters. Letter separation and spelled-out amounts still pass; that is the
// recorded residual, and the prompt rules of layer 2 are the only defence against it.
describe("obfuscated output", () => {
  it.each([
    ["zero-width space inside the word", "his sala​ry was high"],
    ["full-width homoglyphs", "his ｓａｌａｒｙ was high"],
  ])("catches %s", (_label, text) => {
    expect(guardAnswer({ blocks: [textBlock(text)], degraded: false }).blocked).toBe(true);
  });

  // RESIDUAL, pinned so it is known rather than discovered. Stripping separators between single letters
  // would also match ordinary prose, and spelled-out amounts are a different problem entirely.
  it.each([["letter separation", "s a l a r y"], ["a spelled-out amount", "ninety thousand dollars"]])(
    "does NOT catch %s, which layer 2 has to cover",
    (_label, text) => {
      expect(guardAnswer({ blocks: [textBlock(text)], degraded: false }).blocked).toBe(false);
    },
  );
});
