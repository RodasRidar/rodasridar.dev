import { describe, expect, it, vi } from "vitest";
import {
  counterFromLimit,
  fetchCounter,
  mergeCounter,
  parseLimitBody,
  readChatResponse,
  readSse,
  sendChat,
  type ChatClientEvent,
  type Counter,
} from "../lib/chat/client.ts";
import { createChatHandler, type ChatHandlerDeps } from "../lib/chat/handler.ts";
import { buildChatRequest, CHIP_PROMPTS } from "../lib/chat/input.ts";
import { createMemoryStore, createRateLimiter } from "../lib/chat/ratelimit.ts";
import { CHAT_EVENTS, encodeSseEvent, SSE_HEADERS } from "../lib/chat/sse.ts";

const sse = (...events: [string, unknown][]) =>
  new Response(events.map(([name, data]) => encodeSseEvent(name as never, data)).join(""), { status: 200, headers: SSE_HEADERS });

async function collect(response: Response, signal?: AbortSignal): Promise<ChatClientEvent[]> {
  const events: ChatClientEvent[] = [];
  await readChatResponse(response, (e) => events.push(e), signal);
  return events;
}

const goodBlocks = [{ type: "text", text: "He builds retrieval systems." }];

describe("the SSE reader", () => {
  it("survives a chunk boundary anywhere, including inside a multibyte character", async () => {
    const bytes = new TextEncoder().encode(encodeSseEvent("answer", { text: "¡Hola, qué tal! 日本" }) + encodeSseEvent("done", { blocks: goodBlocks }));
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
        controller.close();
      },
    });
    const records: { event: string; data: string }[] = [];
    for await (const record of readSse(body)) records.push(record);
    expect(records.map((r) => r.event)).toEqual(["answer", "done"]);
    expect(JSON.parse(records[0]!.data)).toEqual({ text: "¡Hola, qué tal! 日本" });
  });

  it("accepts CRLF framing and ignores comments", async () => {
    const response = new Response(": ping\r\n\r\nevent: done\r\ndata: {\"blocks\":[{\"type\":\"text\",\"text\":\"x\"}]}\r\n\r\n");
    const events = await collect(response);
    expect(events).toEqual([{ type: "done", answer: { blocks: [{ type: "text", text: "x" }], degraded: false } }]);
  });
});

describe("the four events", () => {
  it("relays sources, partials and done, with the counter on sources", async () => {
    const events = await collect(
      sse(
        [CHAT_EVENTS.sources, { ids: ["a#1", "b#2"], model: "m/x", limit: 10, used: 3, remaining: 7 }],
        [CHAT_EVENTS.answer, { blocks: [{ type: "text", text: "He" }] }],
        [CHAT_EVENTS.done, { blocks: goodBlocks, degraded: false }],
      ),
    );
    expect(events.map((e) => e.type)).toEqual(["sources", "answer", "done"]);
    expect(events[0]).toEqual({ type: "sources", ids: ["a#1", "b#2"], model: "m/x", counter: { limit: 10, used: 3, remaining: 7 } });
    expect(events[2]).toEqual({ type: "done", answer: { blocks: goodBlocks, degraded: false } });
  });

  it("degrades an invalid done payload to text instead of handing malformed blocks to a component", async () => {
    const events = await collect(sse([CHAT_EVENTS.done, { blocks: [{ type: "project_cards", projects: [] }] }]));
    const done = events[0];
    expect(done?.type).toBe("done");
    if (done?.type === "done") {
      expect(done.answer.degraded).toBe(true);
      expect(done.answer.blocks[0]?.type).toBe("text");
    }
  });

  it("surfaces the error event as a pipeline error, not as an answer", async () => {
    const events = await collect(sse([CHAT_EVENTS.error, { error: "Something went wrong answering that. Please try again." }]));
    expect(events).toEqual([{ type: "error", reason: "pipeline", message: "Something went wrong answering that. Please try again." }]);
  });

  it("reports a stream that closes with neither done nor error", async () => {
    expect(await collect(sse([CHAT_EVENTS.sources, { ids: [], model: "m" }]))).toEqual([
      { type: "sources", ids: [], model: "m", counter: {} },
      { type: "error", reason: "stream" },
    ]);
  });

  it("skips one unreadable event and keeps the rest of the answer", async () => {
    const response = new Response('event: answer\ndata: {not json\n\n' + encodeSseEvent("done", { blocks: goodBlocks }));
    expect((await collect(response)).map((e) => e.type)).toEqual(["done"]);
  });
});

describe("the S7 limit state", () => {
  const body = { error: "rate_limited", limit: 10, used: 10, remaining: 0, resetAt: 1_700_000_000_000, retryAfterSeconds: 3600 };

  it("turns a 429 into a limit event with every fact the card needs, not into a generic error", async () => {
    const events = await collect(Response.json(body, { status: 429 }));
    expect(events).toEqual([
      { type: "limit", limit: { limit: 10, used: 10, remaining: 0, resetAt: 1_700_000_000_000, retryAfterSeconds: 3600 } },
    ]);
  });

  it("does not invent numbers for a 429 body that lacks them", async () => {
    expect(await collect(Response.json({ error: "rate_limited" }, { status: 429 }))).toEqual([
      { type: "error", reason: "http", message: "rate_limited" },
    ]);
    expect(parseLimitBody({ ...body, resetAt: "soon" })).toBeUndefined();
  });

  it("turns a 503 into `unavailable`, which is not the limit", async () => {
    expect(await collect(Response.json({ error: "service_unavailable" }, { status: 503 }))).toEqual([{ type: "unavailable" }]);
  });

  it("reports other statuses as http errors", async () => {
    expect(await collect(Response.json({ error: "Access denied" }, { status: 403 }))).toEqual([{ type: "error", reason: "http", message: "403" }]);
  });

  it("derives the footer counter from the limit facts", () => {
    expect(counterFromLimit({ limit: 10, used: 10, remaining: 0, resetAt: 1, retryAfterSeconds: 1 })).toEqual({ limit: 10, used: 10, remaining: 0 });
  });
});

describe("a missing counter is no information, never zero", () => {
  const spent: Counter = { limit: 10, used: 4, remaining: 6 };

  it("keeps the previous counter when sources carries none", () => {
    expect(mergeCounter(spent, {})).toEqual(spent);
  });

  it("stays unknown when there is nothing to merge into", () => {
    expect(mergeCounter(null, {})).toBeNull();
    expect(mergeCounter(null, { limit: 10 })).toBeNull();
  });

  it("takes a complete update", () => {
    expect(mergeCounter(spent, { limit: 10, used: 5, remaining: 5 })).toEqual({ limit: 10, used: 5, remaining: 5 });
  });

  it("ignores non-numeric counter fields on the wire", async () => {
    const events = await collect(sse([CHAT_EVENTS.sources, { ids: [], model: "m", used: "7", remaining: null }]));
    expect(events[0]).toMatchObject({ type: "sources", counter: {} });
  });
});

describe("sendChat", () => {
  it("posts the request body as JSON through the injected fetch", async () => {
    const fetchMock = vi.fn(async () => sse([CHAT_EVENTS.done, { blocks: goodBlocks }]));
    const request = buildChatRequest({ kind: "chip", chip: "me" }, { locale: "es" });
    await sendChat({ request, onEvent: () => {}, fetch: fetchMock as unknown as typeof fetch });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/chat");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual(request);
  });

  it("turns a network failure into an event instead of rejecting", async () => {
    const events: ChatClientEvent[] = [];
    await sendChat({
      request: buildChatRequest({ kind: "text", text: "x" }, { locale: "en" }),
      onEvent: (e) => events.push(e),
      fetch: (async () => { throw new TypeError("Failed to fetch"); }) as typeof fetch,
    });
    expect(events).toEqual([{ type: "error", reason: "network" }]);
  });

  it("is silent when the visitor navigated away", async () => {
    const controller = new AbortController();
    controller.abort();
    const events: ChatClientEvent[] = [];
    await sendChat({
      request: buildChatRequest({ kind: "text", text: "x" }, { locale: "en" }),
      onEvent: (e) => events.push(e),
      signal: controller.signal,
      fetch: (async () => { throw new DOMException("aborted", "AbortError"); }) as typeof fetch,
    });
    expect(events).toEqual([]);
  });
});

/**
 * The client against the REAL handler, so the protocol is tested from both ends rather than each end against
 * its own idea of the other.
 */
describe("the client against the real handler", () => {
  const handlerDeps = (limiter = createRateLimiter({ store: createMemoryStore() })): ChatHandlerDeps => ({
    retrieveChunks: async () => [],
    languageModel: () => { throw new Error("must not be called"); },
    checkBot: async () => ({ isBot: false }),
    // These tests are about the wire format, not telemetry, so the sink does nothing. It is still a
    // REQUIRED field (006de2f): the type refuses to let a caller forget it, which is why adding it broke
    // the build here rather than silently tracing nothing in production.
    trace: () => {},
    rateLimitKey: () => "198.51.100.9",
    rateLimit: limiter,
  });
  const through = (deps: ChatHandlerDeps): typeof fetch =>
    (async (url: RequestInfo | URL, init?: RequestInit) =>
      createChatHandler(deps)(new Request(`https://rodasridar.dev${String(url)}`, init))) as typeof fetch;

  it("receives a locally routed answer through the same events as any other", async () => {
    const events: ChatClientEvent[] = [];
    await sendChat({
      request: buildChatRequest({ kind: "chip", chip: "contact" }, { locale: "en" }),
      onEvent: (e) => events.push(e),
      fetch: through(handlerDeps()),
    });
    expect(events.map((e) => e.type)).toEqual(["sources", "done"]);
    expect(events[0]).toMatchObject({ ids: [], counter: {} });
    expect(events[1]).toMatchObject({ answer: { degraded: false, blocks: [{ type: "contact_card" }] } });
  });

  it("leaves the counter untouched on that path, and moves it on the next real message", async () => {
    const limiter = createRateLimiter({ store: createMemoryStore() });
    const doFetch = through({ ...handlerDeps(limiter), retrieveChunks: async () => [] });
    let counter: Counter | null = { limit: 10, used: 2, remaining: 8 };
    await sendChat({
      request: buildChatRequest({ kind: "text", text: CHIP_PROMPTS.en.contact }, { locale: "en" }),
      onEvent: (e) => { if (e.type === "sources") counter = mergeCounter(counter, e.counter); },
      fetch: doFetch,
    });
    expect(counter).toEqual({ limit: 10, used: 2, remaining: 8 });
    // An off-topic question (empty retrieval) spends a real message and carries the counter on `sources`.
    await sendChat({
      request: buildChatRequest({ kind: "text", text: "who won in 1986?" }, { locale: "en" }),
      onEvent: (e) => { if (e.type === "sources") counter = mergeCounter(counter, e.counter); },
      fetch: doFetch,
    });
    expect(counter).toEqual({ limit: 10, used: 1, remaining: 9 });
  });

  it("surfaces the eleventh message as the limit state", async () => {
    const doFetch = through(handlerDeps());
    const send = async () => {
      const events: ChatClientEvent[] = [];
      await sendChat({ request: buildChatRequest({ kind: "text", text: "who won in 1986?" }, { locale: "en" }), onEvent: (e) => events.push(e), fetch: doFetch });
      return events;
    };
    for (let i = 0; i < 10; i += 1) await send();
    const eleventh = await send();
    expect(eleventh).toEqual([
      { type: "limit", limit: expect.objectContaining({ limit: 10, used: 10, remaining: 0, retryAfterSeconds: expect.any(Number) }) },
    ]);
  });

  it("surfaces a store outage as unavailable, not as the limit", async () => {
    const down = { check: async () => ({ allowed: false, reason: "unavailable", limit: 10 }) as const, peek: async () => ({ allowed: false, reason: "unavailable", limit: 10 }) as const };
    const events: ChatClientEvent[] = [];
    await sendChat({ request: buildChatRequest({ kind: "text", text: "who won in 1986?" }, { locale: "en" }), onEvent: (e) => events.push(e), fetch: through(handlerDeps(down)) });
    expect(events).toEqual([{ type: "unavailable" }]);
  });
});

describe("fetchCounter", () => {
  it("reads the counter from the read-only endpoint", async () => {
    const doFetch = vi.fn(async () => Response.json({ limit: 10, used: 3, remaining: 7, resetAt: 1 }));
    expect(await fetchCounter(doFetch as unknown as typeof fetch)).toEqual({ limit: 10, used: 3, remaining: 7 });
    expect((doFetch.mock.calls[0] as unknown[])[0]).toBe("/api/chat/limit");
  });

  it("is null, not zero, when the endpoint fails or answers 503", async () => {
    expect(await fetchCounter((async () => Response.json({ error: "service_unavailable" }, { status: 503 })) as typeof fetch)).toBeNull();
    expect(await fetchCounter((async () => { throw new TypeError("offline"); }) as typeof fetch)).toBeNull();
  });
});

/**
 * R3-001, from the four-lens review of `review-7d19dd5a04bc5790` (readability/reliability, introduced).
 * The client re-validated `data.blocks` and dropped the server's own `degraded` flag. A degraded answer IS
 * a valid single text block by construction, so re-parsing it reports clean and the UI recorded a fallback
 * as a real answer. Re-validation cannot recover the flag; only the server knows it degraded.
 */
describe("the server's degraded flag survives the client's re-validation (R3-001)", () => {
  const doneEvent = async (payload: unknown) => {
    const events: ChatClientEvent[] = [];
    await readChatResponse(sse([CHAT_EVENTS.done, payload]), (event) => events.push(event));
    const done = events.find((event) => event.type === "done");
    if (done?.type !== "done") throw new Error(`no done event: ${JSON.stringify(events)}`);
    return done.answer;
  };

  it("keeps degraded true when the server says so, even though the blocks are valid", async () => {
    const answer = await doneEvent({ blocks: goodBlocks, degraded: true, reason: "blocks.0: invalid_type" });
    expect(answer.degraded).toBe(true);
    expect(answer.blocks).toEqual(goodBlocks);
  });

  it("carries the server's reason, which is the only place it exists", async () => {
    const answer = await doneEvent({ blocks: goodBlocks, degraded: true, reason: "blocks.0: invalid_type" });
    expect(answer.reason).toBe("blocks.0: invalid_type");
  });

  it("still reports clean when the server did not degrade", async () => {
    expect((await doneEvent({ blocks: goodBlocks, degraded: false })).degraded).toBe(false);
    expect((await doneEvent({ blocks: goodBlocks })).degraded).toBe(false);
  });

  it("still degrades on its own when the blocks are invalid, whatever the server claims", async () => {
    const answer = await doneEvent({ blocks: [{ type: "text" }], degraded: false });
    expect(answer.degraded).toBe(true);
  });
});

/**
 * T11 / S5: the level arrives on `done` and the client only READS it. It never derives one, because the
 * shapes collide (a contact card is scripted from the router and structured from the model) and a consumer
 * cannot recover what only the producer knew (R3-001).
 */
describe("the interaction level on done (T11, S5)", () => {
  const doneWith = (payload: Record<string, unknown>) => collect(sse([CHAT_EVENTS.done, payload]));
  const doneEvent = (events: ChatClientEvent[]) => events.find((e) => e.type === "done") as Extract<ChatClientEvent, { type: "done" }>;

  it.each(["scripted", "structured", "free"])("carries a valid %s level through", async (level) => {
    expect(doneEvent(await doneWith({ blocks: goodBlocks, degraded: false, level })).level).toBe(level);
  });

  // Same blocks, three payloads: the output follows the payload and never the block types.
  it("never infers a level from the blocks", async () => {
    const contact = [{ type: "contact_card", note: "Write to me." }];
    expect(doneEvent(await doneWith({ blocks: contact, degraded: false })).level).toBeUndefined();
    expect(doneEvent(await doneWith({ blocks: contact, degraded: false, level: "scripted" })).level).toBe("scripted");
    expect(doneEvent(await doneWith({ blocks: contact, degraded: false, level: "structured" })).level).toBe("structured");
    expect(doneEvent(await doneWith({ blocks: goodBlocks, degraded: false })).level).toBeUndefined();
  });

  it.each(["rag", "Scripted", "", 3, null, {}, ["free"]])("treats %j as no level, not as a crash", async (level) => {
    const event = doneEvent(await doneWith({ blocks: goodBlocks, degraded: false, level }));
    expect(event.type).toBe("done");
    expect(event).not.toHaveProperty("level");
  });

  it("drops a level from a degraded answer, whichever side noticed the degradation", async () => {
    const serverSaid = doneEvent(await doneWith({ blocks: goodBlocks, degraded: true, level: "free" }));
    expect(serverSaid.answer.degraded).toBe(true);
    expect(serverSaid).not.toHaveProperty("level");
    const clientSaw = doneEvent(await doneWith({ blocks: [{ type: "project_cards", projects: [] }], degraded: false, level: "structured" }));
    expect(clientSaw.answer.degraded).toBe(true);
    expect(clientSaw).not.toHaveProperty("level");
  });

  // Through the real handler and the real reader together, so the wire format is one thing, not two.
  it("round-trips the router's level from the real handler", async () => {
    const handler = createChatHandler({
      retrieveChunks: async () => [],
      languageModel: () => { throw new Error("must not be called"); },
      checkBot: async () => ({ isBot: false }),
      trace: () => {},
      rateLimitKey: () => "203.0.113.9",
      rateLimit: createRateLimiter({ store: createMemoryStore() }),
    });
    const response = await handler(new Request("https://x/api/chat", { method: "POST", body: JSON.stringify(buildChatRequest({ kind: "chip", chip: "contact" }, { locale: "en" })) }));
    expect(doneEvent(await collect(response)).level).toBe("scripted");
  });
});
