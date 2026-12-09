import { describe, expect, it } from "vitest";
import { loadLocalEnv } from "../lib/db/local-env.ts";
import { getLangfuseConfig, newTraceIds, sendTrace } from "../lib/telemetry/langfuse.ts";
import { buildTrace, type TraceRecord } from "../lib/telemetry/trace.ts";

loadLocalEnv();
const config = getLangfuseConfig();
if (config === undefined) console.warn("[telemetry-live] SKIPPED: the three LANGFUSE_* variables are not all set");

// Posts one clearly labelled synthetic trace to the real endpoint. It proves the payload shape is ACCEPTED
// (HTTP 2xx), which the committed fixture alone cannot: the fixture pins the bytes, this pins that Langfuse
// takes them. It costs three units of the free allowance. Nothing is printed except a status.
describe.skipIf(config === undefined)("the OTLP payload against the real Langfuse endpoint", () => {
  it("is accepted", async () => {
    const record: TraceRecord = {
      outcome: "answered",
      level: "free",
      locale: "en",
      source: "text",
      modelId: "vendor/model-a",
      message: "synthetic trace from the T14 live test",
      chunks: [{ id: "example#intro", distance: 0.5 }],
      degraded: false,
      blocked: false,
      suppressed: false,
      prompt: { system: "synthetic system prompt", prompt: "synthetic prompt" },
      output: '{"blocks":[{"type":"text","text":"synthetic"}]}',
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      startedAtMs: Date.now() - 500,
      retrievalMs: 100,
      generationMs: 300,
      totalMs: 400,
    };
    const accepted = await sendTrace({ config: config!, payload: buildTrace({ record, ids: newTraceIds() }), timeoutMs: 15_000 });
    expect(accepted).toBe(true);
  });
});
