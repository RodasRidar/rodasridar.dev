import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { createChatHandler, type ChatHandlerDeps } from "../lib/chat/handler.ts";
import { CHIP_PROMPTS } from "../lib/chat/input.ts";
import type { Retrieved } from "../lib/db/retrieve.ts";
import { createTraceHook, getLangfuseConfig, sendTrace, TRACE_TIMEOUT_MS } from "../lib/telemetry/langfuse.ts";
import { buildTrace, type TraceRecord } from "../lib/telemetry/trace.ts";
import fixture from "./fixtures/langfuse-trace.json" with { type: "json" };

// Fake credentials: obviously not real, and distinctive so a leak is greppable.
const PUBLIC_KEY = "pk-fake-public-0001";
const SECRET_KEY = "sk-fake-secret-0002";
const ENV = { LANGFUSE_PUBLIC_KEY: PUBLIC_KEY, LANGFUSE_SECRET_KEY: SECRET_KEY, LANGFUSE_BASE_URL: "https://langfuse.example.com" };
const CONFIG = { publicKey: PUBLIC_KEY, secretKey: SECRET_KEY, baseUrl: "https://langfuse.example.com" };
const BASIC = `Basic ${Buffer.from(`${PUBLIC_KEY}:${SECRET_KEY}`).toString("base64")}`;

describe("getLangfuseConfig (S11, L38 seam 1)", () => {
  it("returns the three values when all are present", () => {
    expect(getLangfuseConfig(ENV)).toEqual(CONFIG);
  });

  it.each(["LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY", "LANGFUSE_BASE_URL"] as const)("is inert when %s is missing", (name) => {
    expect(getLangfuseConfig({ ...ENV, [name]: undefined })).toBeUndefined();
  });

  it.each(["LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY", "LANGFUSE_BASE_URL"] as const)("is inert when %s is blank or whitespace", (name) => {
    expect(getLangfuseConfig({ ...ENV, [name]: "" })).toBeUndefined();
    expect(getLangfuseConfig({ ...ENV, [name]: "   " })).toBeUndefined();
  });

  it("does not default the host: a region is a data-residency choice", () => {
    expect(getLangfuseConfig({ LANGFUSE_PUBLIC_KEY: PUBLIC_KEY, LANGFUSE_SECRET_KEY: SECRET_KEY })).toBeUndefined();
  });

  it("refuses a non-https host and a malformed one", () => {
    expect(getLangfuseConfig({ ...ENV, LANGFUSE_BASE_URL: "http://langfuse.example.com" })).toBeUndefined();
    expect(getLangfuseConfig({ ...ENV, LANGFUSE_BASE_URL: "javascript:alert(1)" })).toBeUndefined();
    expect(getLangfuseConfig({ ...ENV, LANGFUSE_BASE_URL: "not a url" })).toBeUndefined();
  });

  it("trims values and drops a trailing slash so the endpoint is built one way", () => {
    expect(getLangfuseConfig({ ...ENV, LANGFUSE_BASE_URL: " https://langfuse.example.com/ ", LANGFUSE_PUBLIC_KEY: ` ${PUBLIC_KEY} ` })).toEqual(CONFIG);
  });
});

const RECORD: TraceRecord = {
  outcome: "answered",
  level: "structured",
  locale: "es",
  source: "chip",
  modelId: "vendor/model-a",
  message: "What does he build?",
  chunks: [
    { id: "4castly#_intro", distance: 0.41 },
    { id: "cv#experience", distance: 0.58 },
  ],
  degraded: false,
  blocked: false,
  suppressed: true,
  prompt: { system: "SYSTEM TEXT", prompt: "PROMPT TEXT" },
  output: '{"blocks":[{"type":"text","text":"He builds retrieval systems."}]}',
  usage: { inputTokens: 1200, outputTokens: 80, totalTokens: 1280 },
  startedAtMs: 1_700_000_000_000,
  retrievalMs: 120,
  generationMs: 900,
  totalMs: 1030,
};
const IDS = { traceId: "0123456789abcdef0123456789abcdef", spanIds: ["00000000000000a1", "00000000000000b2"] };

describe("buildTrace: the wire format, pinned (L38 seam 2)", () => {
  it("matches the committed OTLP fixture exactly", () => {
    expect(buildTrace({ record: RECORD, ids: IDS })).toEqual(fixture);
  });

  it("is pure: the same input gives the same payload, and the input is not mutated", () => {
    const frozen = structuredClone(RECORD);
    expect(buildTrace({ record: RECORD, ids: IDS })).toEqual(buildTrace({ record: RECORD, ids: IDS }));
    expect(RECORD).toEqual(frozen);
  });

  const spansOf = (payload: ReturnType<typeof buildTrace>) => payload.resourceSpans.flatMap((r) => r.scopeSpans.flatMap((s) => s.spans));
  const attr = (span: { attributes: { key: string; value: Record<string, unknown> }[] }, key: string) =>
    span.attributes.find((a) => a.key === key)?.value;

  it("uses a 32-hex trace id, 16-hex span ids, and nanosecond string timestamps", () => {
    for (const span of spansOf(buildTrace({ record: RECORD, ids: IDS }))) {
      expect(span.traceId).toMatch(/^[0-9a-f]{32}$/);
      expect(span.spanId).toMatch(/^[0-9a-f]{16}$/);
      expect(span.startTimeUnixNano).toMatch(/^\d{19}$/);
      expect(BigInt(span.endTimeUnixNano)).toBeGreaterThan(BigInt(span.startTimeUnixNano));
    }
  });

  it("marks retrieval as a retriever, not a generation", () => {
    const [retrieval, generation] = spansOf(buildTrace({ record: RECORD, ids: IDS }));
    expect(attr(retrieval!, "langfuse.observation.type")).toEqual({ stringValue: "retriever" });
    expect(attr(generation!, "langfuse.observation.type")).toEqual({ stringValue: "generation" });
  });

  // Units = traces + observations, and the free tier is 50k units a month: three units a request, never one
  // observation per chunk.
  it("emits at most two observations however many chunks were retrieved", () => {
    const many = { ...RECORD, chunks: Array.from({ length: 12 }, (_, i) => ({ id: `doc#${i}`, distance: 0.5 })) };
    expect(spansOf(buildTrace({ record: many, ids: IDS }))).toHaveLength(2);
  });

  it("emits retrieval only when nothing was generated, and one span when nothing was retrieved", () => {
    const off = { ...RECORD, outcome: "off_topic" as const, level: "scripted" as const, prompt: undefined, output: undefined, usage: undefined, generationMs: undefined };
    expect(spansOf(buildTrace({ record: off, ids: IDS })).map((s) => s.name)).toEqual(["retrieval"]);
    const scripted = { ...off, outcome: "scripted" as const, chunks: [], retrievalMs: undefined };
    const [only, ...rest] = spansOf(buildTrace({ record: scripted, ids: IDS }));
    expect(rest).toEqual([]);
    expect(attr(only!, "langfuse.observation.type")).toEqual({ stringValue: "span" });
    expect(attr(only!, "langfuse.trace.name")).toEqual({ stringValue: "chat" });
  });

  it("flags an error trace at ERROR level", () => {
    const failed = { ...RECORD, outcome: "error" as const, prompt: undefined, output: undefined, usage: undefined, generationMs: undefined };
    const [first] = spansOf(buildTrace({ record: failed, ids: IDS }));
    expect(attr(first!, "langfuse.observation.level")).toEqual({ stringValue: "ERROR" });
  });
});

describe("sendTrace (L38 seams 3-5)", () => {
  const payload = buildTrace({ record: RECORD, ids: IDS });
  afterEach(() => vi.restoreAllMocks());

  it("POSTs the OTLP body to the documented endpoint with Basic auth and the ingestion-version header", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    expect(await sendTrace({ config: CONFIG, payload, fetch: fetchSpy as unknown as typeof fetch })).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://langfuse.example.com/api/public/otel/v1/traces");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(BASIC);
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers["x-langfuse-ingestion-version"]).toBe("4");
    expect(JSON.parse(String(init.body))).toEqual(payload);
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("bounds the call with a short timeout", () => {
    expect(TRACE_TIMEOUT_MS).toBeGreaterThan(0);
    expect(TRACE_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
  });

  it("resolves false, never rejects, and never retries: reject, HTTP 500, HTTP 429, timeout", async () => {
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cases: Record<string, typeof fetch> = {
      reject: (async () => { throw new Error(`connect ECONNREFUSED ${SECRET_KEY}`); }) as typeof fetch,
      http500: (async () => new Response("boom", { status: 500 })) as typeof fetch,
      http429: (async () => new Response("slow down", { status: 429, headers: { "Retry-After": "30" } })) as typeof fetch,
      timeout: ((_url: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason)))) as typeof fetch,
    };
    for (const [name, impl] of Object.entries(cases)) {
      const spy = vi.fn(impl);
      await expect(sendTrace({ config: CONFIG, payload, fetch: spy as unknown as typeof fetch, timeoutMs: 20 }), name).resolves.toBe(false);
      expect(spy, `${name}: one attempt`).toHaveBeenCalledTimes(1);
    }
    quiet.mockRestore();
  });

  it("never lets a key or the Authorization value reach a log line or an error message", async () => {
    const lines: string[] = [];
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void lines.push(args.map(String).join(" ")));
    }
    for (const impl of [
      async () => { throw new Error(`failed for ${SECRET_KEY} ${BASIC}`); },
      async () => new Response(`echo ${SECRET_KEY}`, { status: 500 }),
    ]) {
      await sendTrace({ config: CONFIG, payload, fetch: impl as unknown as typeof fetch });
    }
    const all = lines.join("\n");
    expect(all.length).toBeGreaterThan(0); // a failure is logged, or it is invisible
    expect(all).not.toContain(SECRET_KEY);
    expect(all).not.toContain(PUBLIC_KEY);
    expect(all).not.toContain(Buffer.from(`${PUBLIC_KEY}:${SECRET_KEY}`).toString("base64"));
  });
});

// ---------------------------------------------------------------- the handler seam

const chunk = (id: string, distance = 0.5): Retrieved => ({
  id,
  docId: id.split("#")[0]!,
  source: `${id.split("#")[0]}/doc.md`,
  docTitle: "Doc",
  docType: "project",
  updated: "2026-12-01",
  headingPath: [],
  text: "4castly forecasts time series.",
  distance,
  similarity: 1 - distance,
});

const verdict = { allowed: true, reason: "ok", limit: 10, used: 1, remaining: 9, resetAt: 1 } as const;
const answerJson = JSON.stringify({ blocks: [{ type: "text", text: "He builds retrieval systems." }] });

const mockModel = (deltas: string[], usage = true) =>
  new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunkDelayInMs: 0,
        chunks: [
          { type: "text-start", id: "t1" },
          ...deltas.map((delta) => ({ type: "text-delta" as const, id: "t1", delta })),
          { type: "text-end", id: "t1" },
          ...(usage
            ? [{
                type: "finish" as const,
                finishReason: { unified: "stop", raw: "stop" },
                usage: { inputTokens: { total: 111, noCache: 111 }, outputTokens: { total: 22, text: 22 } },
              }]
            : []),
        ],
      } as never),
    }),
  });

const baseDeps = (overrides: Partial<ChatHandlerDeps> = {}): ChatHandlerDeps => ({
  retrieveChunks: async () => [chunk("4castly#_intro", 0.41), chunk("cv#experience", 0.58)],
  languageModel: () => mockModel(answerJson.match(/.{1,16}/g)!),
  checkBot: async () => ({ isBot: false }),
  rateLimitKey: () => "1.2.3.4",
  rateLimit: { check: async () => verdict, peek: async () => verdict },
  trace: () => {},
  ...overrides,
});

const post = (message: string, extra: Record<string, unknown> = {}) =>
  new Request("https://rodasridar.dev/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message, ...extra }) });

describe("deps.trace is called exactly once per request, on every path (L38 seam 3)", () => {
  const run = async (overrides: Partial<ChatHandlerDeps>, message = "What does he build?", extra: Record<string, unknown> = {}) => {
    const trace = vi.fn();
    const quiet = [vi.spyOn(console, "info"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")].map((s) => s.mockImplementation(() => {}));
    try {
      const response = await createChatHandler(baseDeps({ ...overrides, trace }))(post(message, extra));
      const text = await response.text();
      return { trace, text, record: trace.mock.calls[0]?.[0] as TraceRecord | undefined };
    } finally {
      quiet.forEach((s) => s.mockRestore());
    }
  };

  it("scripted: the router's answer", async () => {
    const { trace, record } = await run({}, CHIP_PROMPTS.en.contact, { source: "chip", locale: "en" });
    expect(trace).toHaveBeenCalledTimes(1);
    expect(record).toMatchObject({ outcome: "scripted", level: "scripted", source: "chip", locale: "en", chunks: [] });
    expect(record!.prompt).toBeUndefined();
  });

  it("off-topic refusal: carries what was retrieved, and no prompt", async () => {
    const { trace, record } = await run({ retrieveChunks: async () => [chunk("hermes#_intro", 0.9367)] }, "best barbecue in Lima?");
    expect(trace).toHaveBeenCalledTimes(1);
    expect(record).toMatchObject({ outcome: "off_topic", level: "scripted", chunks: [{ id: "hermes#_intro", distance: 0.9367 }] });
    expect(record!.prompt).toBeUndefined();
  });

  it("success: chunks with distances, model, prompt, output, tokens, latency", async () => {
    const { trace, record } = await run({}, "What does he build?", { modelId: undefined, source: "text", locale: "en" });
    expect(trace).toHaveBeenCalledTimes(1);
    expect(record).toMatchObject({
      outcome: "answered",
      level: "free",
      source: "text",
      locale: "en",
      message: "What does he build?",
      chunks: [{ id: "4castly#_intro", distance: 0.41 }, { id: "cv#experience", distance: 0.58 }],
      degraded: false,
      blocked: false,
      suppressed: false,
      usage: { inputTokens: 111, outputTokens: 22 },
    });
    expect(typeof record!.modelId).toBe("string");
    expect(record!.prompt!.prompt).toContain("What does he build?");
    expect(record!.prompt!.system.length).toBeGreaterThan(0);
    expect(record!.output).toContain("He builds retrieval systems.");
    for (const ms of [record!.retrievalMs, record!.generationMs, record!.totalMs]) expect(ms).toBeGreaterThanOrEqual(0);
    expect(record!.startedAtMs).toBeGreaterThan(1_700_000_000_000);
  });

  it("degraded: prose instead of the schema", async () => {
    const { trace, record } = await run({ languageModel: () => mockModel(["I am ", "not JSON."]) });
    expect(trace).toHaveBeenCalledTimes(1);
    expect(record).toMatchObject({ outcome: "degraded", degraded: true, blocked: false });
    expect(record!.level).toBeUndefined();
  });

  it("blocked: the output guard replaced the answer", async () => {
    const blocked = JSON.stringify({ blocks: [{ type: "text", text: "His salary was high." }] });
    const { trace, record } = await run({ languageModel: () => mockModel([blocked]) });
    expect(trace).toHaveBeenCalledTimes(1);
    expect(record).toMatchObject({ outcome: "blocked", blocked: true, level: "scripted" });
  });

  it("records the suppressed-partial case: a prefix tripped, the finished answer did not", async () => {
    const text = JSON.stringify({ blocks: [{ type: "text", text: "Used 3 k8s clusters." }] });
    const { trace, record } = await run({ languageModel: () => mockModel(text.match(/.{1,3}/g)!) });
    expect(trace).toHaveBeenCalledTimes(1);
    expect(record).toMatchObject({ outcome: "answered", blocked: false, suppressed: true });
  });

  it("pipeline error: retrieval throws", async () => {
    const { trace, record } = await run({ retrieveChunks: async () => { throw new Error("db is down"); } });
    expect(trace).toHaveBeenCalledTimes(1);
    expect(record).toMatchObject({ outcome: "error" });
    expect(JSON.stringify(record)).not.toContain("db is down");
  });

  it("pipeline error: the provider fails mid-stream", async () => {
    const failing = new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [{ type: "text-start", id: "t1" }, { type: "text-delta", id: "t1", delta: '{"blo' }, { type: "error", error: new Error("429") } as never],
        }),
      }),
    });
    const { trace, record } = await run({ languageModel: () => failing });
    expect(trace).toHaveBeenCalledTimes(1);
    expect(record).toMatchObject({ outcome: "error" });
  });

  it("client disconnect", async () => {
    const trace = vi.fn();
    const slow = new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunkDelayInMs: 15,
          chunks: [{ type: "text-start", id: "t1" }, ...answerJson.match(/.{1,4}/g)!.map((delta) => ({ type: "text-delta" as const, id: "t1", delta })), { type: "text-end", id: "t1" }],
        }),
      }),
    });
    const quiet = vi.spyOn(console, "info").mockImplementation(() => {});
    const response = await createChatHandler(baseDeps({ languageModel: () => slow, trace }))(post("What does he build?"));
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    await new Promise((resolve) => setTimeout(resolve, 150));
    quiet.mockRestore();
    expect(trace).toHaveBeenCalledTimes(1);
    expect(trace.mock.calls[0]![0]).toMatchObject({ outcome: "disconnected" });
  });

  it("does not trace an admission refusal (400, 403, 429, 503): nothing was answered", async () => {
    const trace = vi.fn();
    const handler = createChatHandler(baseDeps({ trace, checkBot: async () => ({ isBot: true }) }));
    expect((await handler(post("hi there"))).status).toBe(403);
    expect((await createChatHandler(baseDeps({ trace }))(post(""))).status).toBe(400);
    expect(trace).not.toHaveBeenCalled();
  });

  it("survives a trace hook that throws, with the same response", async () => {
    const plain = await run({});
    const throwing = await run({ trace: () => { throw new Error("hook exploded"); } });
    expect(throwing.text).toBe(plain.text);
  });
});

describe("S11 acceptance: telemetry can never block or fail the response", () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => void unhandled.push(reason);

  const failures: Record<string, () => typeof fetch> = {
    "the endpoint is unreachable (fetch rejects)": () => (async () => { throw new TypeError("fetch failed"); }) as typeof fetch,
    "the endpoint answers HTTP 500": () => (async () => new Response("boom", { status: 500 })) as typeof fetch,
    "the endpoint never answers (timeout)": () =>
      ((_url: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason)))) as typeof fetch,
  };

  async function responseWith(trace: ChatHandlerDeps["trace"]) {
    const quiet = [vi.spyOn(console, "info"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")].map((s) => s.mockImplementation(() => {}));
    try {
      const response = await createChatHandler(baseDeps({ trace }))(post("What does he build?"));
      return { status: response.status, type: response.headers.get("content-type"), body: await response.text() };
    } finally {
      quiet.forEach((s) => s.mockRestore());
    }
  }

  it.each(Object.keys(failures))("is byte-identical to the untraced response when %s", async (name) => {
    process.on("unhandledRejection", onUnhandled);
    try {
      const baseline = await responseWith(() => {});
      const pending: Promise<unknown>[] = [];
      const hook = createTraceHook({
        config: CONFIG,
        schedule: (task) => void pending.push(task()),
        fetch: failures[name]!(),
        timeoutMs: 20,
      });
      const traced = await responseWith(hook);
      expect(traced).toEqual(baseline);
      expect(pending).toHaveLength(1);
      await expect(Promise.all(pending)).resolves.toBeDefined();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  // THE TRIP WIRE. Every test above passes against a hook that does nothing; this one does not. It proves the
  // record produced by the handler is actually turned into a request that actually reaches the sender.
  it("ACTUALLY sends: the handler's record arrives at fetch as an OTLP body carrying the chunk ids", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    const pending: Promise<unknown>[] = [];
    const hook = createTraceHook({ config: CONFIG, schedule: (task) => void pending.push(task()), fetch: fetchSpy as unknown as typeof fetch });
    await responseWith(hook);
    await Promise.all(pending);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/api/public/otel/v1/traces");
    const body = String(init.body);
    expect(body).toContain("4castly#_intro");
    expect(body).toContain("cv#experience");
    expect(body).toContain("What does he build?");
    expect(body).toContain("retriever");
    expect(body).toContain("generation");
  });

  it("does nothing on the request path: the send is scheduled, not awaited", async () => {
    let scheduled: (() => Promise<unknown>) | undefined;
    const fetchSpy = vi.fn(async () => new Response("{}"));
    const hook = createTraceHook({ config: CONFIG, schedule: (task) => { scheduled = task; }, fetch: fetchSpy as unknown as typeof fetch });
    await responseWith(hook);
    expect(scheduled).toBeDefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("survives a scheduler that throws (after() outside a request scope)", async () => {
    const baseline = await responseWith(() => {});
    const hook = createTraceHook({ config: CONFIG, schedule: () => { throw new Error("outside a request scope"); } });
    expect(await responseWith(hook)).toEqual(baseline);
  });
});

describe("wiring and secrecy (structural)", () => {
  const root = new URL("..", import.meta.url).pathname;
  const read = (path: string) => readFileSync(join(root, path), "utf8");

  it("keeps `after` at the Next boundary: the route imports it and the handler does not", () => {
    expect(read("app/api/chat/route.ts")).toMatch(/import\s*\{[^}]*\bafter\b[^}]*\}\s*from\s*["']next\/server["']/);
    expect(read("lib/chat/handler.ts")).not.toMatch(/from\s+["']next\/server["']/);
    expect(read("lib/telemetry/langfuse.ts")).not.toMatch(/from\s+["']next\/server["']/);
  });

  it("supplies `trace` in the route, with an explicit no-op when Langfuse is not configured", () => {
    const route = read("app/api/chat/route.ts");
    expect(route).toMatch(/\btrace\b/);
    expect(route).toMatch(/getLangfuseConfig\(/);
    expect(route).toMatch(/createTraceHook\(/);
  });

  it("never names a NEXT_PUBLIC_ Langfuse variable anywhere in the source tree", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        if (["node_modules", ".next", ".git", ".agents", ".atl", ".claude", "odd"].includes(entry)) continue;
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|tsx|md|json|mjs)$/.test(entry) && entry !== "telemetry.test.ts" && /NEXT_PUBLIC_LANGFUSE/i.test(readFileSync(full, "utf8"))) hits.push(full);
      }
    };
    walk(root);
    expect(hits).toEqual([]);
  });

  it("does not put the visitor's message nor the keys in a response header or body", async () => {
    const trace = vi.fn();
    const response = await createChatHandler(baseDeps({ trace }))(post("What does he build?"));
    const text = await response.text();
    for (const secret of [SECRET_KEY, PUBLIC_KEY, BASIC]) expect(text).not.toContain(secret);
    expect(JSON.stringify([...response.headers])).not.toContain(SECRET_KEY);
  });
});
