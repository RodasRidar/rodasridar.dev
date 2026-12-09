/**
 * What one chat request looked like, and how that becomes a Langfuse trace (S11, L38).
 *
 * Pure on purpose: no clock, no randomness, no I/O. Ids and timestamps arrive as arguments, so the payload is
 * pinned by a committed fixture (tests/fixtures/langfuse-trace.json) exactly as `doneData` is. That fixture is
 * the drift detector for the wire format; a package whose mapping can change under us would not have one.
 *
 * Wire format: OTLP JSON, `resourceSpans > scopeSpans > spans`, posted to Langfuse's OTLP endpoint. Langfuse
 * reads its own `langfuse.*` attributes off the spans.
 */
import type { AnswerLevel } from "../chat/level.ts";

export type TraceOutcome =
  | "scripted" // the router answered locally: no retrieval, no model
  | "off_topic" // retrieval ran, the relevance floor refused, no model call
  | "answered" // a model answer, delivered
  | "degraded" // the model answered outside the schema; delivered as text
  | "blocked" // the output guard replaced the answer
  | "error" // retrieval or the provider failed
  | "disconnected"; // the visitor left before the answer finished

export type TraceRecord = {
  outcome: TraceOutcome;
  /** Absent for a degraded answer and for an error: neither has a level (level.ts). */
  level?: AnswerLevel;
  locale: string;
  /** Which door the message came in by (S10's funnel). */
  source: string;
  modelId: string;
  /**
   * The VISITOR'S OWN WORDS. S11 asks for the final prompt, which contains them, so they leave this system
   * for Langfuse. The README says so plainly.
   */
  message: string;
  /** Retrieved chunk ids with their cosine distances. Empty when nothing was retrieved. */
  chunks: { id: string; distance: number }[];
  degraded: boolean;
  blocked: boolean;
  /** A streamed prefix tripped the guard that the finished answer did not confirm (handler.ts, "Worth counting in T14"). */
  suppressed: boolean;
  /** The exact system and user prompt sent to the model. Absent when no model call was made. */
  prompt?: { system: string; prompt: string };
  /** The final answer as the visitor received it, serialised. Absent on error and disconnect. */
  output?: string;
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
  /** Epoch milliseconds when the request started. */
  startedAtMs: number;
  /** Absent when retrieval never ran. */
  retrievalMs?: number;
  /** Absent when no model call was made. */
  generationMs?: number;
  totalMs: number;
};

export type TraceIds = {
  /** 16 bytes as 32 lowercase hex characters. */
  traceId: string;
  /** 8 bytes each as 16 hex characters; the builder uses as many as it emits spans (at most two). */
  spanIds: readonly string[];
};

type AttributeValue =
  | { stringValue: string }
  | { intValue: string }
  | { doubleValue: number }
  | { boolValue: boolean };

export type OtlpSpan = {
  traceId: string;
  spanId: string;
  name: string;
  kind: 1;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: { key: string; value: AttributeValue }[];
};

export type OtlpTraces = {
  resourceSpans: {
    resource: { attributes: { key: string; value: AttributeValue }[] };
    scopeSpans: { scope: { name: string }; spans: OtlpSpan[] }[];
  }[];
};

const str = (key: string, value: string) => ({ key, value: { stringValue: value } });
const bool = (key: string, value: boolean) => ({ key, value: { boolValue: value } });
// OTLP JSON carries int64 as a decimal string.
const num = (key: string, value: number) => ({
  key,
  value: Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value },
});

/** Milliseconds (possibly fractional) to a nanosecond string, via BigInt so 19 digits survive. */
const nanos = (ms: number) => String(BigInt(Math.round(ms * 1_000)) * BigInt(1_000));

const LEVEL_BY_OUTCOME: Partial<Record<TraceOutcome, string>> = { error: "ERROR", degraded: "WARNING", blocked: "WARNING" };

/**
 * TWO OBSERVATIONS AT MOST, because Langfuse bills in units = traces + observations + scores, and the free
 * Hobby plan allows 50,000 units a month. One trace and two observations is 3 units a request, about 16,600
 * traced requests a month inside the allowance. One observation per retrieved chunk would be 7 units on a
 * five-chunk corpus and cut that to about 7,100. Chunk ids and distances therefore live in an ATTRIBUTE of the
 * single `retriever` observation. Anyone adding a third span is spending the owner's ceiling: say so in the PR.
 *
 * The trace-level attributes (name, input, output, metadata) ride on the first span rather than on a root span
 * of their own, because a root span would be a third observation.
 */
export function buildTrace({ record, ids }: { record: TraceRecord; ids: TraceIds }): OtlpTraces {
  const spans: { name: string; type: string; startMs: number; endMs: number; attributes: OtlpSpan["attributes"] }[] = [];

  const hasRetrieval = record.retrievalMs !== undefined;
  const hasGeneration = record.generationMs !== undefined && record.prompt !== undefined;
  const generationStart = record.startedAtMs + (record.retrievalMs ?? 0);

  if (hasRetrieval) {
    spans.push({
      name: "retrieval",
      type: "retriever",
      startMs: record.startedAtMs,
      endMs: record.startedAtMs + record.retrievalMs!,
      attributes: [
        str("langfuse.observation.type", "retriever"),
        str("langfuse.observation.input", record.message),
        str("langfuse.observation.output", JSON.stringify(record.chunks)),
      ],
    });
  }
  if (hasGeneration) {
    const { system, prompt } = record.prompt!;
    const usage = record.usage;
    spans.push({
      name: "generation",
      type: "generation",
      startMs: generationStart,
      endMs: generationStart + record.generationMs!,
      attributes: [
        str("langfuse.observation.type", "generation"),
        str("langfuse.observation.model.name", record.modelId),
        str("langfuse.observation.input", JSON.stringify([{ role: "system", content: system }, { role: "user", content: prompt }])),
        ...(record.output !== undefined ? [str("langfuse.observation.output", record.output)] : []),
        ...(usage
          ? [
              str(
                "langfuse.observation.usage_details",
                JSON.stringify({
                  ...(usage.inputTokens !== undefined && { input: usage.inputTokens }),
                  ...(usage.outputTokens !== undefined && { output: usage.outputTokens }),
                  ...(usage.totalTokens !== undefined && { total: usage.totalTokens }),
                }),
              ),
            ]
          : []),
      ],
    });
  }
  if (spans.length === 0) {
    // A scripted answer retrieved nothing and called no model, but the request still needs one observation to
    // exist as a trace at all.
    spans.push({
      name: "scripted",
      type: "span",
      startMs: record.startedAtMs,
      endMs: record.startedAtMs + record.totalMs,
      attributes: [str("langfuse.observation.type", "span"), str("langfuse.observation.input", record.message)],
    });
  }

  const level = LEVEL_BY_OUTCOME[record.outcome];
  const traceAttributes = [
    str("langfuse.trace.name", "chat"),
    str("langfuse.trace.input", record.message),
    ...(record.output !== undefined ? [str("langfuse.trace.output", record.output)] : []),
    str("langfuse.trace.metadata.outcome", record.outcome),
    str("langfuse.trace.metadata.locale", record.locale),
    str("langfuse.trace.metadata.source", record.source),
    ...(record.level !== undefined ? [str("langfuse.trace.metadata.level", record.level)] : []),
    bool("langfuse.trace.metadata.degraded", record.degraded),
    bool("langfuse.trace.metadata.blocked", record.blocked),
    bool("langfuse.trace.metadata.suppressed", record.suppressed),
    num("langfuse.trace.metadata.total_ms", Math.round(record.totalMs)),
  ];

  return {
    resourceSpans: [
      {
        resource: { attributes: [str("service.name", "rodasridar.dev")] },
        scopeSpans: [
          {
            scope: { name: "rodasridar.dev/chat" },
            spans: spans.map((span, index) => ({
              traceId: ids.traceId,
              spanId: ids.spanIds[index]!,
              name: span.name,
              kind: 1,
              startTimeUnixNano: nanos(span.startMs),
              endTimeUnixNano: nanos(span.endMs),
              attributes: [
                ...span.attributes,
                ...(level !== undefined ? [str("langfuse.observation.level", level)] : []),
                ...(index === 0 ? traceAttributes : []),
              ],
            })),
          },
        ],
      },
    ],
  };
}
