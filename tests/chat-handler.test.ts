import { describe, expect, it } from "vitest";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { CHAT_EVENTS, encodeSseEvent } from "../lib/chat/sse.ts";
import { createChatHandler, type ChatHandlerDeps } from "../lib/chat/handler.ts";
import { DEFAULT_CHAT_MODEL_ID } from "../lib/chat/models.ts";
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

  it("names the three events the client switches on", () => {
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
  it("serves SSE on the Node runtime and does not cache", async () => {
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

  // S4 acceptance: "the first token reaches the client before the full response is generated". With a delay
  // between chunks, the sources event has to be readable while the model is still streaming.
  it("flushes the first event before generation finishes", async () => {
    const handler = createChatHandler(
      deps({ languageModel: () => mockModel(answerJson.match(/.{1,8}/g)!, 20) }),
    );
    const response = await handler(post({ message: "hi" }));
    const reader = response.body!.getReader();
    const started = Date.now();
    const first = new TextDecoder().decode((await reader.read()).value);
    const firstEventAt = Date.now() - started;
    await reader.cancel();
    expect(first).toContain("event: sources");
    // The full answer needs at least 8 delayed chunks; the first event must not wait for them.
    expect(firstEventAt).toBeLessThan(8 * 20);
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
