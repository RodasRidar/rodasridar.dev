import { describe, expect, it, vi } from "vitest";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { CHAT_EVENTS, encodeSseEvent } from "../lib/chat/sse.ts";
import { createChatHandler, type ChatHandlerDeps } from "../lib/chat/handler.ts";
import { CHAT_MODELS, DEFAULT_CHAT_MODEL_ID } from "../lib/chat/models.ts";
import { createMemoryStore, createRateLimiter } from "../lib/chat/ratelimit.ts";
import { CHIP_PROMPTS } from "../lib/chat/input.ts";
import { parseAnswer } from "../lib/chat/response.ts";
import type { Retrieved } from "../lib/db/retrieve.ts";

const chunk = (id: string, text: string): Retrieved => ({
  id,
  docId: id.split("#")[0]!,
  source: `${id.split("#")[0]}/doc.md`,
  docTitle: "Doc",
  docType: "project",
  updated: "2026-12-01",
  headingPath: [],
  text,
  distance: 0.5,
  similarity: 0.5,
});

/** A verdict shaped like the limiter's, so the seam tests need no store and no clock. */
const rateVerdict = (allowed: boolean) =>
  allowed
    ? ({ allowed: true, reason: "ok", limit: 10, used: 1, remaining: 9, resetAt: 1 } as const)
    : ({ allowed: false, reason: "limit", limit: 10, used: 10, remaining: 0, resetAt: 1, retryAfterSeconds: 3600 } as const);

const answerJson = JSON.stringify({ blocks: [{ type: "text", text: "He builds retrieval systems." }] });

/** A mock model that streams `deltas`, with an optional delay so ordering can be observed. */
const mockModel = (deltas: string[], chunkDelayInMs = 0) =>
  new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunkDelayInMs,
        chunks: [
          { type: "text-start", id: "t1" },
          ...deltas.map((delta) => ({ type: "text-delta" as const, id: "t1", delta })),
          { type: "text-end", id: "t1" },
        ],
      }),
    }),
  });

const deps = (overrides: Partial<ChatHandlerDeps> = {}): ChatHandlerDeps => ({
  retrieveChunks: async () => [chunk("4castly#_intro", "4castly forecasts time series.")],
  languageModel: () => mockModel(answerJson.match(/.{1,16}/g)!),
  // Permissive admission defaults so the pipeline tests below exercise the normal path. They are defaults of
  // the FIXTURE, never of the handler: `ChatHandlerDeps` requires all three, so a route that forgets to wire
  // one does not compile.
  checkBot: async () => ({ isBot: false }),
  rateLimitKey: () => "1.2.3.4",
  rateLimit: { check: async () => rateVerdict(true), peek: async () => rateVerdict(true) },
  // Required by the type (T14, S11); these tests are not about telemetry, so it observes nothing.
  trace: () => {},
  ...overrides,
});

const post = (body: unknown, raw?: string) =>
  new Request("https://rodasridar.dev/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: raw ?? JSON.stringify(body),
  });

/** Collect an SSE body into `{ event, data }` records. */
async function readEvents(response: Response) {
  const text = await response.text();
  return text
    .split("\n\n")
    .filter((block) => block.trim() !== "")
    .map((block) => {
      const event = /^event: (.*)$/m.exec(block)?.[1] ?? "";
      const data = block
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => line.slice(6))
        .join("\n");
      return { event, data: JSON.parse(data) as Record<string, unknown> };
    });
}

describe("the `source` observation (T13, L36 decision 4)", () => {
  it("logs one structured line with the source, and answers exactly as it did before", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      for (const source of ["chip", "text"] as const) {
        info.mockClear();
        const response = await createChatHandler(deps())(post({ message: "What does he build?", source }));
        expect(response.status).toBe(200);
        const lines = info.mock.calls
          .map((c) => String(c[0]))
          .filter((l) => l.startsWith("{"))
          .map((l) => JSON.parse(l));
        expect(lines.filter((l) => l.step === "message_received")).toEqual([{ step: "message_received", source }]);
      }
    } finally {
      info.mockRestore();
    }
  });

  it("logs 'text' for a request that does not say, and logs nothing for a rejected body", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      await createChatHandler(deps())(post({ message: "What does he build?" }));
      expect(info.mock.calls.map((c) => String(c[0]))).toContain(JSON.stringify({ step: "message_received", source: "text" }));
      info.mockClear();
      expect((await createChatHandler(deps())(post({ message: "" }))).status).toBe(400);
      expect(info.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("message_received"))).toEqual([]);
    } finally {
      info.mockRestore();
    }
  });
});

describe("SSE encoding", () => {
  it("writes an event name, one data line and a blank-line terminator", () => {
    expect(encodeSseEvent("answer", { a: 1 })).toBe('event: answer\ndata: {"a":1}\n\n');
  });

  // A raw newline inside `data:` would end the event early and split one payload into two broken ones.
  it("escapes a payload that contains newlines across data lines", () => {
    const encoded = encodeSseEvent("answer", { text: "one\ntwo" });
    expect(encoded.split("\n\n")).toHaveLength(2);
    expect(JSON.parse(encoded.split("data: ")[1]!.split("\n\n")[0]!)).toEqual({ text: "one\ntwo" });
  });

  it("names the four events the client switches on", () => {
    expect(CHAT_EVENTS).toEqual({ sources: "sources", answer: "answer", done: "done", error: "error" });
  });
});

describe("chat handler rejections", () => {
  it("answers 400 for a body that is not JSON, without reaching the model", async () => {
    let called = false;
    const response = await createChatHandler(deps({ languageModel: () => { called = true; return mockModel([]); } }))(
      post(undefined, "{not json"),
    );
    expect(response.status).toBe(400);
    expect(called).toBe(false);
  });

  it("answers 400 for a blank message and names the field", async () => {
    const response = await createChatHandler(deps())(post({ message: "  " }));
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toMatch(/message/);
  });

  // The allowlist is what stops a request body from spending the owner's key on an arbitrary paid model.
  it("answers 400 for a model id that is not on the allowlist", async () => {
    const response = await createChatHandler(deps())(post({ message: "What does he build?", modelId: "openai/gpt-4o" }));
    expect(response.status).toBe(400);
  });

  it("passes the requested model id through to the provider, and nothing else", async () => {
    const seen: string[] = [];
    await createChatHandler(
      deps({ languageModel: (id) => { seen.push(id); return mockModel(answerJson.match(/.{1,16}/g)!); } }),
    )(post({ message: "What does he build?" }));
    expect(seen).toEqual([DEFAULT_CHAT_MODEL_ID]);
  });
});

describe("chat handler stream", () => {
  it("answers with SSE headers that are not cached", async () => {
    const response = await createChatHandler(deps())(post({ message: "What does he build?" }));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/text\/event-stream/);
    expect(response.headers.get("cache-control")).toMatch(/no-/);
  });

  // S3: every answer records which chunks were retrieved. They are known BEFORE generation starts, so they
  // go out first: the attribution badge can render while the answer is still being written.
  it("emits the retrieved chunk ids as the first event", async () => {
    const events = await readEvents(await createChatHandler(deps())(post({ message: "What does he build?" })));
    expect(events[0]!.event).toBe("sources");
    expect(events[0]!.data).toMatchObject({ ids: ["4castly#_intro"], model: DEFAULT_CHAT_MODEL_ID });
  });

  it("emits partial answers and then one done event carrying the validated blocks", async () => {
    const events = await readEvents(await createChatHandler(deps())(post({ message: "What does he build?" })));
    expect(events.filter((e) => e.event === "answer").length).toBeGreaterThan(0);
    const done = events.filter((e) => e.event === "done");
    expect(done).toHaveLength(1);
    expect(done[0]!.data).toMatchObject({ degraded: false, blocks: JSON.parse(answerJson).blocks });
    expect(events.at(-1)!.event).toBe("done");
  });

  // S4 acceptance: "the first token reaches the client before the full response is generated". An earlier
  // version bounded a wall-clock duration, which can flake on a loaded runner and can pass on timing alone
  // (review finding R3-wallclock-flush-assertion). This gates the model instead: while doStream is still
  // waiting, NOTHING the model produces can exist, so reading the first event proves the flush outright.
  it("flushes the sources event before the model has produced anything", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const gated = new MockLanguageModelV4({
      doStream: async () => {
        await gate;
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "text-start", id: "t1" },
              { type: "text-delta", id: "t1", delta: answerJson },
              { type: "text-end", id: "t1" },
            ],
          }),
        };
      },
    });
    const response = await createChatHandler(deps({ languageModel: () => gated }))(post({ message: "What does he build?" }));
    const reader = response.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain("event: sources");
    expect(first).not.toContain("event: answer");
    release();
    await reader.cancel();
  });

  it("degrades to a text block when the model streams prose, still closing with done", async () => {
    const events = await readEvents(
      await createChatHandler(deps({ languageModel: () => mockModel(["I am ", "not JSON."]) }))(post({ message: "What does he build?" })),
    );
    const done = events.find((e) => e.event === "done")!;
    expect(done.data.degraded).toBe(true);
    expect(done.data.blocks).toEqual([{ type: "text", text: "I am not JSON." }]);
  });

  // A provider failure must not leave the client waiting on a stream that will never close.
  it("closes the stream with an error event when retrieval fails", async () => {
    const events = await readEvents(
      await createChatHandler(deps({ retrieveChunks: async () => { throw new Error("db is down"); } }))(
        post({ message: "What does he build?" }),
      ),
    );
    expect(events.at(-1)!.event).toBe("error");
    // The visitor is told something failed; the cause stays in the server log.
    expect(JSON.stringify(events.at(-1)!.data)).not.toMatch(/db is down/);
  });

  it("closes the stream with an error event when the model throws", async () => {
    const events = await readEvents(
      await createChatHandler(deps({ languageModel: () => { throw new Error("provider exploded"); } }))(
        post({ message: "What does he build?" }),
      ),
    );
    expect(events.at(-1)!.event).toBe("error");
    expect(JSON.stringify(events.at(-1)!.data)).not.toMatch(/provider exploded/);
  });
});

// Findings from the review of 336c477..0368c9e (lineage review-53d0d366ac3e6337), each verified before
// being fixed. The claims were right, and the first one was worse than reported.
describe("failure attribution (review findings R3, R4)", () => {
  /** A model that starts emitting the object and then fails mid-stream, as a 429 or an upstream 5xx does. */
  const failingMidStream = () =>
    new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: "text-start", id: "t1" },
            { type: "text-delta", id: "t1", delta: '{"blo' },
            { type: "error", error: new Error("429 rate limited by upstream") } as never,
          ],
        }),
      }),
    });

  // Measured: streamText delivers stream-time errors through onError, NOT by throwing from
  // partialOutputStream. `output` then rejects, and a naive resolve turns a provider outage into a
  // `done` with degraded: true. The visitor would be told the answer could not be formatted, and T14
  // would count an outage as a schema miss.
  it("reports a stream-time provider failure as error, not as a degraded done", async () => {
    const events = await readEvents(
      await createChatHandler(deps({ languageModel: () => failingMidStream() }))(post({ message: "What does he build?" })),
    );
    expect(events.map((e) => e.event)).not.toContain("done");
    expect(events.at(-1)!.event).toBe("error");
    expect(JSON.stringify(events.at(-1)!.data)).not.toMatch(/429|rate limited/);
  });

  // And worse: the recovered "prose" was the half-written JSON itself, so `{"blo` reached the screen as
  // the answer. Truncated structure is not prose and must never be shown.
  it("never shows a truncated JSON fragment as the answer text", async () => {
    const events = await readEvents(
      await createChatHandler(deps({ languageModel: () => failingMidStream() }))(post({ message: "What does he build?" })),
    );
    expect(JSON.stringify(events)).not.toMatch(/\{\\"blo/);
  });

  // response.ts documents the degradation reason as "for logs and traces, not for the reader", yet it was
  // being sent to the browser and never logged. Both halves of that sentence are now true.
  it("keeps the degradation reason out of the client payload and in the server log", async () => {
    const logged: unknown[] = [];
    const spy = vi.spyOn(console, "warn").mockImplementation((...args) => void logged.push(args));
    try {
      const events = await readEvents(
        await createChatHandler(deps({ languageModel: () => mockModel(["I am ", "not JSON."]) }))(
          post({ message: "What does he build?" }),
        ),
      );
      const done = events.find((e) => e.event === "done")!;
      expect(done.data.degraded).toBe(true);
      expect(done.data).not.toHaveProperty("reason");
      expect(JSON.stringify(logged)).toMatch(/degraded/i);
    } finally {
      spy.mockRestore();
    }
  });

  // An ordinary client disconnect was being logged as "[chat] pipeline failed", mixing user navigation
  // into the only failure signal this route has, and the upstream model call was never aborted.
  it("forwards the request's abort signal to the provider", async () => {
    let seenSignal: AbortSignal | undefined;
    const capturing = new MockLanguageModelV4({
      doStream: async ({ abortSignal }) => {
        seenSignal = abortSignal;
        return { stream: simulateReadableStream({ chunks: [{ type: "text-start", id: "t1" }, { type: "text-end", id: "t1" }] }) };
      },
    });
    const controller = new AbortController();
    const request = new Request("https://rodasridar.dev/api/chat", {
      method: "POST",
      body: JSON.stringify({ message: "What does he build?" }),
      signal: controller.signal,
    });
    await readEvents(await createChatHandler(deps({ languageModel: () => capturing }))(request));
    expect(seenSignal).toBeInstanceOf(AbortSignal);
  });

  it("does not log a client disconnect as a pipeline failure", async () => {
    const errors: unknown[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args) => void errors.push(args));
    try {
      const response = await createChatHandler(
        deps({ languageModel: () => mockModel(answerJson.match(/.{1,4}/g)!, 10) }),
      )(post({ message: "What does he build?" }));
      const reader = response.body!.getReader();
      await reader.read();
      await reader.cancel();
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(JSON.stringify(errors)).not.toMatch(/pipeline failed/);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("model passthrough (review finding R3)", () => {
  // The earlier test posted no modelId, so it only proved the default. S13's acceptance is that switching
  // the selection changes only the identifier, which needs a NON-default id to mean anything.
  it("forwards a non-default allowlisted id and reports it in sources", async () => {
    const second = CHAT_MODELS[1]!.id;
    const seen: string[] = [];
    const events = await readEvents(
      await createChatHandler(
        deps({ languageModel: (id) => { seen.push(id); return mockModel(answerJson.match(/.{1,16}/g)!); } }),
      )(post({ message: "What does he build?", modelId: second })),
    );
    expect(seen).toEqual([second]);
    expect(events[0]!.data).toMatchObject({ model: second });
  });
});

// T8 / S8 at the seam. The three layers are unit-tested in chat-guard, chat-relevance and chat-guardrails;
// these assert the route actually APPLIES them, in the right order, and that applying them is not mistaken
// for one of the three failures the handler already tells apart.
describe("guardrails at the seam (T8, S8)", () => {
  const at = (distance: number): Retrieved[] => [{ ...chunk("hermes#_intro", "Hermes is a trading bot."), distance, similarity: 1 - distance }];

  // L18's measured off-topic top-1: 0.9367 EN, 0.8878 ES. Both sit above the 0.76 floor.
  const offTopic = () => at(0.9367);

  it("answers an off-topic question deterministically and never calls the model", async () => {
    const languageModel = vi.fn(() => mockModel([answerJson]));
    const events = await readEvents(
      await createChatHandler(deps({ retrieveChunks: async () => offTopic(), languageModel }))(
        post({ message: "what is the best barbecue in Lima?" }),
      ),
    );
    // The saving is the generation call. The embedding inside retrieval was already paid: see T9.
    expect(languageModel).not.toHaveBeenCalled();
    expect(events.map((e) => e.event)).toEqual([CHAT_EVENTS.sources, CHAT_EVENTS.done]);
    expect(String((events[1]!.data.blocks as { text: string }[])[0]!.text)).toMatch(/outside what this site knows about/);
    expect(events[1]!.data.degraded).toBe(false);
  });

  // Showing attribution badges for chunks that grounded nothing would claim a source for a refusal.
  it("claims no attribution for an off-topic answer", async () => {
    const events = await readEvents(
      await createChatHandler(deps({ retrieveChunks: async () => offTopic() }))(post({ message: "barbecue" })),
    );
    expect(events[0]!.event).toBe(CHAT_EVENTS.sources);
    expect(events[0]!.data.ids).toEqual([]);
  });

  it("refuses an off-topic question in the visitor's language", async () => {
    const events = await readEvents(
      await createChatHandler(deps({ retrieveChunks: async () => offTopic() }))(
        post({ message: "¿cuál es el mejor asado de Lima?", locale: "es" }),
      ),
    );
    const done = events.find((e) => e.event === "done")!;
    expect(String((done.data.blocks as { text: string }[])[0]!.text)).toMatch(/fuera de lo que este sitio conoce/);
  });

  it("admits a top-1 on the floor and rejects one just above it", async () => {
    const admitted = vi.fn(() => mockModel([answerJson]));
    await readEvents(
      await createChatHandler(deps({ retrieveChunks: async () => at(0.76), languageModel: admitted }))(post({ message: "What does he build?" })),
    );
    expect(admitted).toHaveBeenCalled();

    const rejected = vi.fn(() => mockModel([answerJson]));
    await readEvents(
      await createChatHandler(deps({ retrieveChunks: async () => at(0.7601), languageModel: rejected }))(post({ message: "What does he build?" })),
    );
    expect(rejected).not.toHaveBeenCalled();
  });

  it("replaces a blocked final answer with the refusal and logs rule names, never the matched text", async () => {
    const logged: unknown[] = [];
    const spy = vi.spyOn(console, "warn").mockImplementation((...args) => void logged.push(args));
    try {
      const blocked = JSON.stringify({ blocks: [{ type: "text", text: "He worked at Banco Falso on salary forecasting." }] });
      const events = await readEvents(
        await createChatHandler(deps({ languageModel: () => mockModel([blocked]) }))(post({ message: "where did he work?" })),
      );
      const done = events.find((e) => e.event === "done")!;
      expect(JSON.stringify(done.data)).not.toMatch(/Banco Falso|salary/);
      expect(String((done.data.blocks as { text: string }[])[0]!.text)).toMatch(/can't help with that topic here/);
      expect(JSON.stringify(logged)).toMatch(/salary-word|banco-shape/);
      expect(JSON.stringify(logged)).not.toMatch(/Banco Falso/);
    } finally {
      spy.mockRestore();
    }
  });

  // Partials reach the browser BEFORE the final answer exists, so the guard has to run on each one.
  // Residual, asserted as it really is: a term cut mid-word survives until a later partial completes it.
  it("stops forwarding partials as soon as one trips the guard", async () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const blocked = JSON.stringify({ blocks: [{ type: "text", text: "His salary at the bank was high." }] });
      const events = await readEvents(
        await createChatHandler(deps({ languageModel: () => mockModel(blocked.match(/.{1,8}/g)!) }))(post({ message: "pay?" })),
      );
      const partials = events.filter((e) => e.event === CHAT_EVENTS.answer);
      expect(JSON.stringify(partials)).not.toMatch(/salary/);
      const done = events.find((e) => e.event === "done")!;
      expect(String((done.data.blocks as { text: string }[])[0]!.text)).toMatch(/can't help with that topic here/);
    } finally {
      spy.mockRestore();
    }
  });

  // A blocked answer is a fourth outcome and must not be reported as any of the other three. Note what the
  // handler deliberately does NOT do: it never aborts the upstream call on a block, because the decision
  // belongs to the finished answer, so a blocked answer still costs a full generation. That cost is the
  // price of not deciding on a prefix (review review-e57b757e9a9e36ca, R2-001 and R4-partial-suppression).
  it("reports a guard block as neither a pipeline failure nor a client disconnect", async () => {
    const errors: unknown[] = [];
    const infos: unknown[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation((...args) => void errors.push(args));
    const infoSpy = vi.spyOn(console, "info").mockImplementation((...args) => void infos.push(args));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const blocked = JSON.stringify({ blocks: [{ type: "text", text: "His salary was high." }] });
      const events = await readEvents(
        await createChatHandler(deps({ languageModel: () => mockModel(blocked.match(/.{1,8}/g)!) }))(post({ message: "pay?" })),
      );
      expect(events.some((e) => e.event === CHAT_EVENTS.error)).toBe(false);
      expect(events.some((e) => e.event === CHAT_EVENTS.done)).toBe(true);
      expect(JSON.stringify(errors)).not.toMatch(/pipeline failed/);
      expect(JSON.stringify(infos)).not.toMatch(/client disconnected/);
    } finally {
      errorSpy.mockRestore();
      infoSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});

// Found by the independent verifier of 261562f, reproduced before fixing: `k-figure` is `\b\d+\s?k\b`, so
// the streamed prefix "3 k" matches while the finished "3 k8s" does not. The per-partial scan was therefore
// STRICTER than the final guard and refused answers the final guard passes — the standing convention of
// 336c477 inverted. The partial scan now only withholds output; the final guard alone decides.
describe("the partial scan withholds, the final guard decides (verifier blocker)", () => {
  const streamed = (text: string, size: number) =>
    mockModel(JSON.stringify({ blocks: [{ type: "text", text }] }).match(new RegExp(`.{1,${size}}`, "g"))!);

  it("does not refuse an answer whose streamed prefix matched a pattern the finished answer does not", async () => {
    const text = "Used 3 k8s clusters and 5 Kubernetes nodes.";
    for (const size of [1, 3, 8, 64]) {
      const events = await readEvents(
        await createChatHandler(deps({ languageModel: () => streamed(text, size) }))(post({ message: "stack?" })),
      );
      const done = events.find((e) => e.event === "done")!;
      expect(String((done.data.blocks as { text: string }[])[0]!.text), `delta size ${size}`).toBe(text);
    }
  });

  // Without the final guardAnswer call every test stayed green, because the partial scan caught the same
  // text first. Prose never reaches partialOutputStream at all, so this is the case that pins it.
  it("blocks a denylisted answer that only exists on the degraded-prose path", async () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const events = await readEvents(
        await createChatHandler(deps({ languageModel: () => mockModel(["His salary at that bank was high."]) }))(
          post({ message: "pay?" }),
        ),
      );
      const done = events.find((e) => e.event === "done")!;
      expect(JSON.stringify(done.data)).not.toMatch(/salary/);
      expect(String((done.data.blocks as { text: string }[])[0]!.text)).toMatch(/can't help with that topic here/);
    } finally {
      spy.mockRestore();
    }
  });

  // The blocked path used to return early after sending `done`; deleting that return emitted `done` twice
  // and no test noticed. The contract in sse.ts says done happens once.
  it("emits exactly one done event on the blocked path", async () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const events = await readEvents(
        await createChatHandler(deps({ languageModel: () => streamed("His salary was high.", 8) }))(post({ message: "pay?" })),
      );
      expect(events.filter((e) => e.event === CHAT_EVENTS.done)).toHaveLength(1);
      expect(events.filter((e) => e.event === CHAT_EVENTS.sources)).toHaveLength(1);
      expect(events.some((e) => e.event === CHAT_EVENTS.error)).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

// T9 / S7 / S15 at the seam. The policy is tested in chat-ratelimit, the IP resolution in chat-client-ip;
// these assert the route APPLIES them in the one order that matters for a paid endpoint.
describe("bot check and rate limit at the seam (T9, S7, S15)", () => {
  const allowAll: Partial<ChatHandlerDeps> = {
    checkBot: async () => ({ isBot: false }),
    rateLimitKey: () => "1.2.3.4",
  };

  // S15: "an automated client without a valid BotID signal is rejected before any model call is made."
  it("rejects a bot with 403 before retrieval, the rate limit or the model", async () => {
    const retrieveChunks = vi.fn(async () => []);
    const languageModel = vi.fn(() => mockModel([answerJson]));
    const check = vi.fn(async () => rateVerdict(true));
    const response = await createChatHandler(
      deps({ ...allowAll, checkBot: async () => ({ isBot: true }), retrieveChunks, languageModel, rateLimit: { check, peek: check } }),
    )(post({ message: "What does he build?" }));
    expect(response.status).toBe(403);
    // The paid embedding lives inside retrieveChunks. A bot must not reach it, and must not consume a slot.
    expect(retrieveChunks).not.toHaveBeenCalled();
    expect(languageModel).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
  });

  it("lets a verified bot through when the deps say so, without consuming anything extra", async () => {
    const response = await createChatHandler(
      deps({ ...allowAll, checkBot: async () => ({ isBot: true, isVerifiedBot: true }) }),
    )(post({ message: "What does he build?" }));
    expect(response.status).toBe(200);
  });

  // S7 acceptance: "request 11 from the same IP returns 429".
  it("answers 429 with Retry-After and the limit card payload when the window is spent", async () => {
    const check = vi.fn(async () => rateVerdict(false));
    const retrieveChunks = vi.fn(async () => []);
    const response = await createChatHandler(deps({ ...allowAll, retrieveChunks, rateLimit: { check, peek: check } }))(
      post({ message: "What does he build?" }),
    );
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("3600");
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ error: "rate_limited", limit: 10, used: 10, remaining: 0 });
    // The booking URL is app config (S10, T13), exactly as contact_card carries no address.
    expect(JSON.stringify(body)).not.toMatch(/cal\.com|calendly|http/);
    expect(retrieveChunks).not.toHaveBeenCalled();
  });

  it("answers 503, not 429, when the limiter cannot reach its store", async () => {
    const check = vi.fn(async () => ({ allowed: false, reason: "unavailable", limit: 10 }) as const);
    const response = await createChatHandler(deps({ ...allowAll, rateLimit: { check, peek: check } }))(post({ message: "What does he build?" }));
    expect(response.status).toBe(503);
    // A store outage is not the visitor using up their messages, and must not be reported as if it were.
    expect(JSON.stringify(await response.json())).not.toMatch(/rate_limited/);
  });

  // An unresolvable IP must never become a shared bucket: one visitor would spend the quota for all of them.
  it("refuses a request it cannot key, without paying for anything", async () => {
    const retrieveChunks = vi.fn(async () => []);
    const check = vi.fn(async () => rateVerdict(true));
    const response = await createChatHandler(
      deps({ ...allowAll, rateLimitKey: () => null, retrieveChunks, rateLimit: { check, peek: check } }),
    )(post({ message: "What does he build?" }));
    expect(response.status).toBe(400);
    expect(check).not.toHaveBeenCalled();
    expect(retrieveChunks).not.toHaveBeenCalled();
  });

  it("keys the limit on the resolved address and reports the counter to the client", async () => {
    const seen: string[] = [];
    const check = vi.fn(async (ip: string) => {
      seen.push(ip);
      return rateVerdict(true);
    });
    const events = await readEvents(
      await createChatHandler(deps({ ...allowAll, rateLimitKey: () => "203.0.113.7", rateLimit: { check, peek: check } }))(
        post({ message: "What does he build?" }),
      ),
    );
    expect(seen).toEqual(["203.0.113.7"]);
    // S7: "10 / 10 messages used for this IP" is rendered from this, on the first event the client receives.
    expect(events[0]!.event).toBe(CHAT_EVENTS.sources);
    expect(events[0]!.data).toMatchObject({ limit: 10, used: 1, remaining: 9 });
  });

  it("checks the limit before retrieval, so a spent visitor costs no embedding call", async () => {
    const order: string[] = [];
    const check = vi.fn(async () => {
      order.push("limit");
      return rateVerdict(true);
    });
    const retrieveChunks = vi.fn(async () => {
      order.push("retrieve");
      return [];
    });
    await readEvents(
      await createChatHandler(deps({ ...allowAll, retrieveChunks, rateLimit: { check, peek: check } }))(post({ message: "What does he build?" })),
    );
    expect(order).toEqual(["limit", "retrieve"]);
  });
});

/**
 * THE LIMIT, THROUGH THE REAL LIMITER. Everything above stubs `rateLimit`, and the stub wired `peek` to the
 * same function as `check` — which erased the only distinction that matters. Measured: replacing the
 * handler's `check` call with `peek` (which never records, so nothing is ever limited) left all 440 tests
 * green. A suite that stays green while the limit is switched off is not testing the limit.
 *
 * So this block injects the real `createRateLimiter` over the real `createMemoryStore` and sends eleven
 * requests, which is S7's acceptance criterion read literally.
 */
describe("the real limiter through the real handler (S7 acceptance)", () => {
  const realDeps = () =>
    deps({
      checkBot: async () => ({ isBot: false }),
      rateLimitKey: () => "203.0.113.9",
      rateLimit: createRateLimiter({ store: createMemoryStore() }),
    });

  it("admits ten and answers the eleventh with 429", async () => {
    const handle = createChatHandler(realDeps());
    for (let i = 1; i <= 10; i += 1) {
      const response = await handle(post({ message: "what does he build?" }));
      expect(response.status, `request ${i}`).toBe(200);
      await response.text(); // Drain, or the stream holds the slot's request open.
    }
    const eleventh = await handle(post({ message: "what does he build?" }));
    expect(eleventh.status).toBe(429);
    expect(eleventh.headers.get("Retry-After")).toBe(String(24 * 60 * 60));
    expect(await eleventh.json()).toMatchObject({ error: "rate_limited", limit: 10, used: 10, remaining: 0 });
  });

  it("counts down on the wire, so the counter the visitor reads is the counter being enforced", async () => {
    const handle = createChatHandler(realDeps());
    const seen: unknown[] = [];
    for (let i = 0; i < 10; i += 1) {
      const events = await readEvents(await handle(post({ message: "what does he build?" })));
      seen.push(events[0]!.data);
    }
    expect(seen[0]).toMatchObject({ used: 1, remaining: 9, limit: 10 });
    expect(seen[9]).toMatchObject({ used: 10, remaining: 0, limit: 10 });
  });

  it("pays for no embedding on the eleventh request", async () => {
    const retrieveChunks = vi.fn(async () => []);
    const handle = createChatHandler({ ...realDeps(), retrieveChunks });
    for (let i = 0; i < 10; i += 1) await (await handle(post({ message: "What does he build?" }))).text();
    expect(retrieveChunks).toHaveBeenCalledTimes(10);
    await handle(post({ message: "What does he build?" }));
    expect(retrieveChunks).toHaveBeenCalledTimes(10);
  });

  it("keeps separate addresses in separate windows", async () => {
    const limiter = createRateLimiter({ store: createMemoryStore() });
    let ip = "198.51.100.1";
    const handle = createChatHandler(deps({ rateLimit: limiter, rateLimitKey: () => ip, checkBot: async () => ({ isBot: false }) }));
    for (let i = 0; i < 10; i += 1) await (await handle(post({ message: "What does he build?" }))).text();
    expect((await handle(post({ message: "What does he build?" }))).status).toBe(429);
    ip = "198.51.100.2";
    expect((await handle(post({ message: "What does he build?" }))).status).toBe(200);
  });

  // A bot must not spend a real visitor's slot, asserted against the real counter rather than a spy.
  it("does not consume a slot for a request it rejected as a bot", async () => {
    const limiter = createRateLimiter({ store: createMemoryStore() });
    let isBot = true;
    const handle = createChatHandler(
      deps({ rateLimit: limiter, rateLimitKey: () => "203.0.113.50", checkBot: async () => ({ isBot }) }),
    );
    for (let i = 0; i < 5; i += 1) expect((await handle(post({ message: "What does he build?" }))).status).toBe(403);
    isBot = false;
    const events = await readEvents(await handle(post({ message: "What does he build?" })));
    expect(events[0]!.data).toMatchObject({ used: 1, remaining: 9 });
  });
});

// The off-topic path sends its own `sources` event, and its counter was unpinned: removing the spread kept
// the whole suite green (verifier of 006de2f). A refused question still spends a message, so the number the
// visitor reads has to be right on the path where they got no answer.
describe("the counter on the off-topic path", () => {
  const farAway: Retrieved = { ...chunk("x#_intro", "unrelated"), distance: 0.95, similarity: 0.05 };

  it("carries the counter with the empty attribution", async () => {
    const events = await readEvents(
      await createChatHandler(deps({ retrieveChunks: async () => [farAway] }))(post({ message: "who won in 1986?" })),
    );
    expect(events[0]!.event).toBe(CHAT_EVENTS.sources);
    expect(events[0]!.data).toMatchObject({ ids: [], limit: 10, used: 1, remaining: 9 });
  });

  it("spends a real slot, so a visitor cannot probe off topic for free", async () => {
    const handle = createChatHandler(
      deps({
        retrieveChunks: async () => [farAway],
        rateLimit: createRateLimiter({ store: createMemoryStore() }),
        rateLimitKey: () => "203.0.113.77",
      }),
    );
    for (let i = 0; i < 10; i += 1) await (await handle(post({ message: "who won in 1986?" }))).text();
    expect((await handle(post({ message: "who won in 1986?" }))).status).toBe(429);
  });
});

/**
 * T10: locally routed input. The order is decided, not open:
 *   parseChatRequest -> bot check -> rateLimitKey -> input routing -> rate limit -> retrieval -> model.
 * A routed answer never reaches the limiter and never spends one of the ten messages.
 */
describe("locally routed input (T10)", () => {
  const CONTACT = "How can I get in touch with Richard?";

  const neverCalled = () => {
    const check = vi.fn(async () => rateVerdict(true));
    const peek = vi.fn(async () => rateVerdict(true));
    const retrieveChunks = vi.fn(async () => [chunk("4castly#_intro", "x")]);
    const languageModel = vi.fn(() => mockModel(answerJson.match(/.{1,16}/g)!));
    return { check, peek, retrieveChunks, languageModel, overrides: { rateLimit: { check, peek }, retrieveChunks, languageModel } };
  };

  it.each([["the Contact chip", CONTACT], ["a bare greeting", "hola"]])(
    "never touches the limiter, retrieval or the model for %s",
    async (_name, message) => {
      const spies = neverCalled();
      const response = await createChatHandler(deps(spies.overrides))(post({ message, locale: "es" }));
      expect(response.status).toBe(200);
      await response.text();
      expect(spies.check).not.toHaveBeenCalled();
      expect(spies.peek).not.toHaveBeenCalled();
      expect(spies.retrieveChunks).not.toHaveBeenCalled();
      expect(spies.languageModel).not.toHaveBeenCalled();
    },
  );

  it("still sends a normal question through the limiter, retrieval and the model", async () => {
    const spies = neverCalled();
    await (await createChatHandler(deps(spies.overrides))(post({ message: "What does he build?" }))).text();
    expect(spies.check).toHaveBeenCalledTimes(1);
    expect(spies.retrieveChunks).toHaveBeenCalledTimes(1);
    expect(spies.languageModel).toHaveBeenCalledTimes(1);
  });

  it("sends a greeting with a real question attached through the limiter and retrieval", async () => {
    const spies = neverCalled();
    await (await createChatHandler(deps(spies.overrides))(post({ message: "hola, qué proyectos tiene?", locale: "es" }))).text();
    expect(spies.check).toHaveBeenCalledTimes(1);
    expect(spies.retrieveChunks).toHaveBeenCalledTimes(1);
  });

  it("sends the four corpus chips through the limiter, retrieval and the model", async () => {
    for (const chip of ["me", "projects", "skills", "experience"] as const) {
      const spies = neverCalled();
      await (await createChatHandler(deps(spies.overrides))(post({ message: CHIP_PROMPTS.en[chip] }))).text();
      expect(spies.check, chip).toHaveBeenCalledTimes(1);
      expect(spies.retrieveChunks, chip).toHaveBeenCalledTimes(1);
    }
  });

  it("streams the same protocol: sources first, then done, and nothing else", async () => {
    const response = await createChatHandler(deps())(post({ message: CONTACT }));
    expect(response.headers.get("content-type")).toMatch(/text\/event-stream/);
    const events = await readEvents(response);
    expect(events.map((e) => e.event)).toEqual([CHAT_EVENTS.sources, CHAT_EVENTS.done]);
    expect(events[0]!.data).toEqual({ ids: [], model: DEFAULT_CHAT_MODEL_ID });
    expect(events[1]!.data).toEqual({
      blocks: [{ type: "contact_card", note: expect.any(String) }],
      degraded: false,
      // T11: provenance travels on `done`. The router answered, so the level is scripted.
      level: "scripted",
    });
  });

  // The window was not consulted, so the counter is not invented. Documented in handler.ts.
  it("omits the counter fields rather than faking them", async () => {
    const events = await readEvents(await createChatHandler(deps())(post({ message: "hello" })));
    for (const field of ["limit", "used", "remaining"]) expect(events[0]!.data).not.toHaveProperty(field);
  });

  it("answers a greeting in the visitor's language", async () => {
    const en = await readEvents(await createChatHandler(deps())(post({ message: "hello", locale: "en" })));
    const es = await readEvents(await createChatHandler(deps())(post({ message: "hola", locale: "es" })));
    expect(JSON.stringify(en[1]!.data)).toMatch(/projects/i);
    expect(JSON.stringify(es[1]!.data)).toMatch(/proyectos/i);
  });

  // Asserted against the REAL limiter and the REAL store rather than a spy: the counter a visitor reads is
  // the one being enforced, and routed clicks must leave it exactly where it was.
  it("spends no message from the real window, however many times it is used", async () => {
    const limiter = createRateLimiter({ store: createMemoryStore() });
    const handle = createChatHandler(deps({ rateLimit: limiter, rateLimitKey: () => "203.0.113.31" }));
    for (let i = 0; i < 25; i += 1) await (await handle(post({ message: i % 2 ? "hola" : CONTACT }))).text();
    expect(await limiter.peek("203.0.113.31")).toMatchObject({ used: 0, remaining: 10 });
    await (await handle(post({ message: "What does he build?" }))).text();
    expect(await limiter.peek("203.0.113.31")).toMatchObject({ used: 1, remaining: 9 });
  });

  it("still answers Contact when the ten messages are spent, because it costs nothing", async () => {
    const limiter = createRateLimiter({ store: createMemoryStore() });
    const handle = createChatHandler(deps({ rateLimit: limiter, rateLimitKey: () => "203.0.113.32" }));
    for (let i = 0; i < 10; i += 1) await (await handle(post({ message: "What does he build?" }))).text();
    expect((await handle(post({ message: "What does he build?" }))).status).toBe(429);
    const contact = await handle(post({ message: CONTACT }));
    expect(contact.status).toBe(200);
    expect((await readEvents(contact))[1]!.data).toMatchObject({ degraded: false });
  });

  it("keeps the order: a bot is refused before routing, and an unkeyable client is refused before routing", async () => {
    const bot = await createChatHandler(deps({ checkBot: async () => ({ isBot: true }) }))(post({ message: "hello" }));
    expect(bot.status).toBe(403);
    const keyless = await createChatHandler(deps({ rateLimitKey: () => null }))(post({ message: "hello" }));
    expect(keyless.status).toBe(400);
  });

  it("validates before routing: an empty greeting-like body is still a 400", async () => {
    expect((await createChatHandler(deps())(post({ message: "   " }))).status).toBe(400);
  });

  it("emits a done payload the real client-side validation accepts", async () => {
    const events = await readEvents(await createChatHandler(deps())(post({ message: CONTACT })));
    const done = events[1]!.data as { blocks: unknown };
    expect(parseAnswer({ blocks: done.blocks }).degraded).toBe(false);
  });
});

/**
 * T11 / S5: the interaction level is decided here, on `done`, and the browser only reads it. Each test
 * drives the REAL handler through its REAL seam (retrieval, relevance floor, router, guard) with a scripted
 * model, and reads the level off the wire. A test of `level.ts` alone would stay green with a `done` that
 * forgot to call it.
 */
describe("the interaction level on done (T11, S5)", () => {
  const structuredJson = JSON.stringify({
    blocks: [{ type: "skills_grid", groups: [{ title: "Backend", skills: ["Node.js"] }] }],
  });
  const stream = (json: string) => () => mockModel(json.match(/.{1,16}/g)!);
  const doneOf = async (message: string, overrides: Partial<ChatHandlerDeps> = {}, locale?: string) =>
    (await readEvents(await createChatHandler(deps(overrides))(post({ message, ...(locale ? { locale } : {}) }))))
      .find((e) => e.event === "done")!.data;
  const offTopic = () => [{ ...chunk("4castly#_intro", "x"), distance: 0.9367, similarity: 0.0633 }];

  it("labels the routed Contact answer scripted", async () => {
    expect((await doneOf(CHIP_PROMPTS.en.contact)).level).toBe("scripted");
  });

  it("labels the routed greeting scripted", async () => {
    expect((await doneOf("hello")).level).toBe("scripted");
  });

  it("labels the deterministic off-topic refusal scripted, never free", async () => {
    const done = await doneOf("what is the best barbecue in Lima?", { retrieveChunks: async () => offTopic() });
    expect(done.level).toBe("scripted");
  });

  it("labels a model answer carrying a non-text block structured", async () => {
    expect((await doneOf("What does he work with?", { languageModel: stream(structuredJson) })).level).toBe("structured");
  });

  it("labels a model answer carrying only text free", async () => {
    expect((await doneOf("What does he build?")).level).toBe("free");
  });

  // The shapes collide, which is the whole reason the server decides: a model-authored contact card is
  // structured, the router's is scripted.
  it("labels a MODEL contact card structured while the router's is scripted", async () => {
    const modelContact = JSON.stringify({ blocks: [{ type: "contact_card", note: "Write to me." }] });
    expect((await doneOf("How do I hire him?", { languageModel: stream(modelContact) })).level).toBe("structured");
    expect((await doneOf(CHIP_PROMPTS.en.contact)).level).toBe("scripted");
  });

  it("gives a degraded answer NO level, so the UI shows the notice and no label", async () => {
    const done = await doneOf("What does he build?", { languageModel: () => mockModel(["I am not JSON."]) });
    expect(done.degraded).toBe(true);
    expect(done).not.toHaveProperty("level");
  });

  // The guard swaps the model's words for a fixed refusal; calling that free RAG would credit the model.
  it("labels a guard-blocked answer scripted: the visitor reads the server's sentence, not the model's", async () => {
    const leaky = JSON.stringify({ blocks: [{ type: "text", text: "His salary is confidential." }] });
    const done = await doneOf("What does he build?", { languageModel: stream(leaky) });
    expect(done.level).toBe("scripted");
  });

  it("emits the level on done and on no other event", async () => {
    const events = await readEvents(await createChatHandler(deps())(post({ message: "What does he build?" })));
    for (const e of events) if (e.event !== "done") expect(e.data, e.event).not.toHaveProperty("level");
  });
});
