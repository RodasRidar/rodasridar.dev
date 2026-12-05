import { describe, expect, it } from "vitest";
import { streamText, Output, simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { CHAT_MODELS, DEFAULT_CHAT_MODEL_ID, isKnownModelId } from "../lib/chat/models.ts";
import { buildPrompt, formatContext, NO_CONTEXT_MARKER } from "../lib/chat/prompt.ts";
import { chatRequestSchema, parseChatRequest } from "../lib/chat/request.ts";
import { OPENROUTER_BASE_URL, withRequireParameters } from "../lib/chat/provider.ts";
import { answerSchema, DEGRADED_FALLBACK_TEXT, parseAnswer } from "../lib/chat/response.ts";
import { resolveAnswer } from "../lib/chat/stream.ts";
import type { Retrieved } from "../lib/db/retrieve.ts";

const chunk = (id: string, text: string, overrides: Partial<Retrieved> = {}): Retrieved => ({
  id,
  docId: id.split("#")[0]!,
  source: `${id.split("#")[0]}/${id.split("#")[0]}.md`,
  docTitle: "A document",
  docType: "project",
  updated: "2026-12-01",
  headingPath: [],
  text,
  distance: 0.5,
  similarity: 0.5,
  ...overrides,
});

describe("model registry (S13)", () => {
  it("offers exactly three selectable models", () => {
    expect(CHAT_MODELS).toHaveLength(3);
  });

  it("identifies every model by a provider/model string, the only thing that changes", () => {
    for (const model of CHAT_MODELS) {
      expect(model.id, model.label).toMatch(/^[a-z0-9~.-]+\/[\w.:-]+$/i);
      expect(model.label.length).toBeGreaterThan(0);
    }
    expect(new Set(CHAT_MODELS.map((m) => m.id)).size).toBe(CHAT_MODELS.length);
  });

  it("defaults to the first model in the list", () => {
    expect(DEFAULT_CHAT_MODEL_ID).toBe(CHAT_MODELS[0]!.id);
  });

  // These three assertions used to run against `resolveModelId`, which nothing but the tests ever called:
  // they pinned a branch that never ran while looking like coverage of the one that does. The review caught
  // it (R2-duplicated-model-allowlist). The rule is the same; it is now asserted on the request schema,
  // which is the single gate every request passes through.
  it("fills the default when no id is sent", () => {
    expect(chatRequestSchema.parse({ message: "hi" }).modelId).toBe(DEFAULT_CHAT_MODEL_ID);
  });

  // A silent fallback would serve model B while the UI still shows the visitor's pick of model A: the
  // answer changes and nothing on screen says why. It is also the allowlist that stops a request body from
  // naming an arbitrary paid model on the owner's key.
  it("refuses an unknown model id instead of falling back to the default", () => {
    expect(isKnownModelId("evil/model")).toBe(false);
    const result = chatRequestSchema.safeParse({ message: "hi", modelId: "evil/model" });
    expect(result.success).toBe(false);
    expect(result.success === false && result.error.issues[0]!.message).toMatch(/unknown model id/i);
  });

  it("passes a known non-default id straight through", () => {
    const second = CHAT_MODELS[1]!.id;
    expect(chatRequestSchema.parse({ message: "hi", modelId: second }).modelId).toBe(second);
  });
});

describe("request parsing", () => {
  it("accepts a minimal body and fills the defaults", () => {
    const parsed = chatRequestSchema.parse({ message: "What does he build?" });
    expect(parsed.modelId).toBe(DEFAULT_CHAT_MODEL_ID);
    expect(parsed.locale).toBe("en");
  });

  it("accepts both supported locales", () => {
    expect(chatRequestSchema.parse({ message: "hola", locale: "es" }).locale).toBe("es");
    expect(chatRequestSchema.parse({ message: "hi", locale: "en" }).locale).toBe("en");
  });

  it("rejects a blank message, an unknown locale and an unknown model", () => {
    expect(chatRequestSchema.safeParse({ message: "   " }).success).toBe(false);
    expect(chatRequestSchema.safeParse({ message: "hi", locale: "fr" }).success).toBe(false);
    expect(chatRequestSchema.safeParse({ message: "hi", modelId: "evil/model" }).success).toBe(false);
  });

  // The route must answer 400, not 500, and must never hand an unvalidated body to the provider.
  it("reports a usable error instead of throwing for a bad body", () => {
    const bad = parseChatRequest({ message: 42 });
    expect(bad.ok).toBe(false);
    expect(bad.ok === false && bad.error.length).toBeGreaterThan(0);
    const good = parseChatRequest({ message: "hi" });
    expect(good.ok).toBe(true);
  });
});

describe("grounding prompt", () => {
  const results = [chunk("4castly#_intro", "4castly forecasts time series."), chunk("hermes#_intro", "Hermes routes messages.")];

  it("labels every chunk with the id attribution needs", () => {
    const context = formatContext(results);
    expect(context).toContain("4castly#_intro");
    expect(context).toContain("hermes#_intro");
    expect(context).toContain("4castly forecasts time series.");
  });

  it("keeps the retrieval order, because rank is information the model should see", () => {
    const context = formatContext(results);
    expect(context.indexOf("4castly#_intro")).toBeLessThan(context.indexOf("hermes#_intro"));
  });

  // An empty context must be stated, not left blank: a blank context reads to the model as "no rules"
  // and invites it to answer from its own weights, which is the hallucination S8 has to stop.
  it("marks an empty context explicitly", () => {
    expect(formatContext([])).toContain(NO_CONTEXT_MARKER);
  });

  it("instructs the model to answer only from the context", () => {
    const { system } = buildPrompt({ question: "x", results, locale: "en" });
    expect(system).toMatch(/only/i);
    expect(system).toMatch(/context/i);
  });

  it("names the answer language, so a Spanish question gets a Spanish answer (S9)", () => {
    expect(buildPrompt({ question: "x", results, locale: "es" }).system).toMatch(/spanish/i);
    expect(buildPrompt({ question: "x", results, locale: "en" }).system).toMatch(/english/i);
  });

  it("forbids inventing contact details and citations, which the schema also refuses to carry", () => {
    const { system } = buildPrompt({ question: "x", results, locale: "en" });
    expect(system).toMatch(/email|contact/i);
  });

  it("puts the question in the prompt, never in the system message", () => {
    const { system, prompt } = buildPrompt({ question: "Which project forecasts?", results, locale: "en" });
    expect(prompt).toContain("Which project forecasts?");
    expect(system).not.toContain("Which project forecasts?");
  });
});

describe("provider transport", () => {
  it("targets OpenRouter's v1 base url", () => {
    expect(OPENROUTER_BASE_URL).toBe("https://openrouter.ai/api/v1");
  });

  // T4b's lesson, applied one layer up: OpenRouter drops parameters a provider does not support unless
  // require_parameters is set. Dropped structured output returns prose, parseAnswer degrades to text, and
  // the generative UI of S5 quietly becomes a plain chat. The SDK models no extra body field, so the
  // transport is the only seam left.
  it("injects provider.require_parameters into the request body", async () => {
    let seen: Record<string, unknown> | undefined;
    const fake: typeof fetch = async (_url, init) => {
      seen = JSON.parse(String(init?.body));
      return new Response("{}", { status: 200 });
    };
    const wrapped = withRequireParameters(fake);
    await wrapped("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "a/b", messages: [], stream: true }),
    });
    expect(seen?.provider).toEqual({ require_parameters: true });
    expect(seen?.model).toBe("a/b");
    expect(seen?.stream).toBe(true);
  });

  it("leaves a body it cannot parse untouched rather than failing the request", async () => {
    let seenBody: unknown;
    const fake: typeof fetch = async (_url, init) => {
      seenBody = init?.body;
      return new Response("{}", { status: 200 });
    };
    await withRequireParameters(fake)("https://x.example", { method: "POST", body: "not json" });
    expect(seenBody).toBe("not json");
  });

  it("does not touch a request that carries no body", async () => {
    const fake: typeof fetch = async (_url, init) => new Response(String(init?.body ?? "none"));
    const res = await withRequireParameters(fake)("https://x.example");
    expect(await res.text()).toBe("none");
  });
});

// S4 acceptance: "the first token reaches the client before the full response is generated". S5 acceptance:
// the typed payload. In AI SDK 7 both come from ONE call: streamText with Output.object, whose
// partialOutputStream yields the object as it fills. Offline, against a mock model, so it costs no credit.
describe("streaming a structured answer (S4, S5)", () => {
  const streamFrom = (deltas: string[]) =>
    streamText({
      model: new MockLanguageModelV4({
        doStream: async () => ({
          stream: simulateReadableStream({
            chunks: [
              { type: "text-start", id: "t1" },
              ...deltas.map((delta) => ({ type: "text-delta" as const, id: "t1", delta })),
              { type: "text-end", id: "t1" },
            ],
          }),
        }),
      }),
      output: Output.object({ schema: answerSchema }),
      prompt: "test",
    });

  const answerJson = JSON.stringify({ blocks: [{ type: "text", text: "Richard builds retrieval systems." }] });

  it("yields partial objects before the payload is complete", async () => {
    const deltas = answerJson.match(/.{1,12}/g)!;
    expect(deltas.length).toBeGreaterThan(2);
    const partials: unknown[] = [];
    for await (const partial of streamFrom(deltas).partialOutputStream) partials.push(partial);
    expect(partials.length).toBeGreaterThan(1);
    expect(partials.at(-1)).toEqual(JSON.parse(answerJson));
  });

  it("the completed output validates against the answer schema", async () => {
    const result = streamFrom(answerJson.match(/.{1,12}/g)!);
    for await (const _ of result.partialOutputStream) void _;
    expect(parseAnswer(await result.output).degraded).toBe(false);
  });

  // Measured, not assumed. A model that streams prose against Output.object behaves in a way that is easy
  // to get wrong: the partial stream finishes CLEANLY and empty, and the failure only surfaces when the
  // output is awaited. Watching the partial stream alone would report success for a missing answer.
  it("streams no partial and does not throw when the model ignores the schema", async () => {
    const result = streamFrom(["I am ", "not JSON ", "at all."]);
    const partials: unknown[] = [];
    await expect(
      (async () => {
        for await (const partial of result.partialOutputStream) partials.push(partial);
      })(),
    ).resolves.toBeUndefined();
    expect(partials).toEqual([]);
    await expect(result.output).rejects.toThrow(/no object generated/i);
    expect(await result.text).toBe("I am not JSON at all.");
  });

  // So degradation hands over what the model actually said, rather than a canned apology.
  it("degrades to a text block carrying the prose the model produced", async () => {
    const answer = await resolveAnswer(streamFrom(["I am ", "not JSON ", "at all."]));
    expect(answer.degraded).toBe(true);
    expect(answer.blocks).toEqual([{ type: "text", text: "I am not JSON at all." }]);
    expect(answer.reason).toMatch(/structured output unavailable/i);
  });

  it("returns the validated answer, unflagged, when the model obeys the schema", async () => {
    const answer = await resolveAnswer(streamFrom(answerJson.match(/.{1,12}/g)!));
    expect(answer.degraded).toBe(false);
    expect(answer.blocks).toEqual(JSON.parse(answerJson).blocks);
  });

  // Reading the prose can fail too. The fallback copy is the floor, and resolveAnswer still reports.
  it("falls back to the configured copy when even the text is unreadable", async () => {
    const answer = await resolveAnswer({
      output: Promise.reject(new Error("no object generated")),
      text: Promise.reject(new Error("stream aborted")),
    });
    expect(answer.degraded).toBe(true);
    expect(answer.blocks).toEqual([{ type: "text", text: DEGRADED_FALLBACK_TEXT }]);
  });
});
