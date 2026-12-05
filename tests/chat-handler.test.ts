import { describe, expect, it, vi } from "vitest";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { CHAT_EVENTS, encodeSseEvent } from "../lib/chat/sse.ts";
import { createChatHandler, type ChatHandlerDeps } from "../lib/chat/handler.ts";
import { CHAT_MODELS, DEFAULT_CHAT_MODEL_ID } from "../lib/chat/models.ts";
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
    const response = await createChatHandler(deps())(post({ message: "hi", modelId: "openai/gpt-4o" }));
    expect(response.status).toBe(400);
  });

  it("passes the requested model id through to the provider, and nothing else", async () => {
    const seen: string[] = [];
    await createChatHandler(
      deps({ languageModel: (id) => { seen.push(id); return mockModel(answerJson.match(/.{1,16}/g)!); } }),
    )(post({ message: "hi" }));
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
    const events = await readEvents(await createChatHandler(deps())(post({ message: "hi" })));
    expect(events[0]!.event).toBe("sources");
    expect(events[0]!.data).toMatchObject({ ids: ["4castly#_intro"], model: DEFAULT_CHAT_MODEL_ID });
  });

  it("emits partial answers and then one done event carrying the validated blocks", async () => {
    const events = await readEvents(await createChatHandler(deps())(post({ message: "hi" })));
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
    const response = await createChatHandler(deps({ languageModel: () => gated }))(post({ message: "hi" }));
    const reader = response.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain("event: sources");
    expect(first).not.toContain("event: answer");
    release();
    await reader.cancel();
  });

  it("degrades to a text block when the model streams prose, still closing with done", async () => {
    const events = await readEvents(
      await createChatHandler(deps({ languageModel: () => mockModel(["I am ", "not JSON."]) }))(post({ message: "hi" })),
    );
    const done = events.find((e) => e.event === "done")!;
    expect(done.data.degraded).toBe(true);
    expect(done.data.blocks).toEqual([{ type: "text", text: "I am not JSON." }]);
  });

  // A provider failure must not leave the client waiting on a stream that will never close.
  it("closes the stream with an error event when retrieval fails", async () => {
    const events = await readEvents(
      await createChatHandler(deps({ retrieveChunks: async () => { throw new Error("db is down"); } }))(
        post({ message: "hi" }),
      ),
    );
    expect(events.at(-1)!.event).toBe("error");
    // The visitor is told something failed; the cause stays in the server log.
    expect(JSON.stringify(events.at(-1)!.data)).not.toMatch(/db is down/);
  });

  it("closes the stream with an error event when the model throws", async () => {
    const events = await readEvents(
      await createChatHandler(deps({ languageModel: () => { throw new Error("provider exploded"); } }))(
        post({ message: "hi" }),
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
      await createChatHandler(deps({ languageModel: () => failingMidStream() }))(post({ message: "hi" })),
    );
    expect(events.map((e) => e.event)).not.toContain("done");
    expect(events.at(-1)!.event).toBe("error");
    expect(JSON.stringify(events.at(-1)!.data)).not.toMatch(/429|rate limited/);
  });

  // And worse: the recovered "prose" was the half-written JSON itself, so `{"blo` reached the screen as
  // the answer. Truncated structure is not prose and must never be shown.
  it("never shows a truncated JSON fragment as the answer text", async () => {
    const events = await readEvents(
      await createChatHandler(deps({ languageModel: () => failingMidStream() }))(post({ message: "hi" })),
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
          post({ message: "hi" }),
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
      body: JSON.stringify({ message: "hi" }),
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
      )(post({ message: "hi" }));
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
      )(post({ message: "hi", modelId: second })),
    );
    expect(seen).toEqual([second]);
    expect(events[0]!.data).toMatchObject({ model: second });
  });
});
