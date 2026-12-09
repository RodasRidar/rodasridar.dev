/**
 * The Langfuse emitter (S11, L38): a thin first-party sender against Langfuse's OTLP HTTP endpoint, with no new
 * dependency. L38 records why the official package path (five packages and a process-wide OpenTelemetry
 * NodeSDK) was rejected for this repository.
 *
 * Three pieces, kept apart so each is testable alone:
 *
 *   getLangfuseConfig  configured or inert, never half
 *   sendTrace          one bounded POST; resolves, never rejects, never retries
 *   createTraceHook    turns the handler's record into a scheduled send
 *
 * The keys are server-only (no `NEXT_PUBLIC_` prefix) and are never logged: a failure logs a status code or an
 * error NAME, never a message, because a message can echo a URL or a header.
 *
 * The env is injectable so a test needs no `process.env` mutation; the shape follows `getBookingUrl()`.
 */
import { buildTrace, type OtlpTraces, type TraceIds, type TraceRecord } from "./trace.ts";

export type LangfuseConfig = { publicKey: string; secretKey: string; baseUrl: string };

/**
 * Returns the config only when all THREE variables are present and usable, else `undefined` (telemetry is
 * then inert: no keys, no telemetry, no error). The host is required and deliberately NOT defaulted:
 * Langfuse runs separate EU, US and Japan clouds, and a default would pick a data-residency region for
 * European visitors by accident. `http:` and malformed hosts are refused outright.
 */
export function getLangfuseConfig(env: Record<string, string | undefined> = process.env): LangfuseConfig | undefined {
  const publicKey = env.LANGFUSE_PUBLIC_KEY?.trim();
  const secretKey = env.LANGFUSE_SECRET_KEY?.trim();
  const raw = env.LANGFUSE_BASE_URL?.trim();
  if (!publicKey || !secretKey || !raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:") return undefined;
  // One spelling of the host, so the endpoint below is built exactly one way.
  return { publicKey, secretKey, baseUrl: url.href.replace(/\/+$/, "") };
}

/**
 * S11 asked for "fire-and-forget", not for a bound, and this is an addition (L38 seam 4). Without one, a dead
 * endpoint holds the serverless instance open until the platform's own limit, and the instance is what costs
 * money under a USD 0-5/month ceiling.
 */
export const TRACE_TIMEOUT_MS = 5_000;

export const OTLP_TRACES_PATH = "/api/public/otel/v1/traces";

/**
 * One attempt, bounded, everything caught. Resolves `true` on a 2xx and `false` otherwise, and never rejects:
 * S11's acceptance is that telemetry cannot fail the response. There is deliberately NO retry, and an HTTP 429
 * (the endpoint is rate limited) is treated exactly like any other failure: a retry in a serverless instance
 * costs money, and a retry loop against a rate limit costs more.
 */
export async function sendTrace({
  config,
  payload,
  fetch: fetchImpl = globalThis.fetch,
  timeoutMs = TRACE_TIMEOUT_MS,
}: {
  config: LangfuseConfig;
  payload: OtlpTraces;
  fetch?: typeof fetch;
  timeoutMs?: number;
}): Promise<boolean> {
  try {
    const response = await fetchImpl(`${config.baseUrl}${OTLP_TRACES_PATH}`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${config.publicKey}:${config.secretKey}`).toString("base64")}`,
        "Content-Type": "application/json",
        // Without this header the docs say ingestion can be delayed by up to ten minutes.
        "x-langfuse-ingestion-version": "4",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.ok) return true;
    console.warn(`[telemetry] langfuse answered HTTP ${response.status}; trace dropped`);
    return false;
  } catch (error) {
    // The name only: a message can carry a URL or a header value.
    console.warn(`[telemetry] langfuse send failed (${error instanceof Error ? error.name : "unknown"}); trace dropped`);
    return false;
  }
}

/** Random lowercase hex, `bytes` long. Randomness lives here, never in the builder. */
function randomHex(bytes: number): string {
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function newTraceIds(): TraceIds {
  return { traceId: randomHex(16), spanIds: [randomHex(8), randomHex(8)] };
}

/**
 * The implementation of the handler's `trace` dependency. `schedule` is how the send is kept OFF the request
 * path: the route passes Next's `after()`, so this module never imports `next/server` and the framework's
 * request scope stays at the Next boundary. Building and sending both happen inside the scheduled task.
 *
 * Wrapped end to end: a scheduler that throws (`after()` outside a request scope) must not reach the caller.
 */
export function createTraceHook({
  config,
  schedule,
  fetch: fetchImpl,
  timeoutMs,
  newIds = newTraceIds,
}: {
  config: LangfuseConfig;
  schedule: (task: () => Promise<unknown>) => void;
  fetch?: typeof fetch;
  timeoutMs?: number;
  newIds?: () => TraceIds;
}): (record: TraceRecord) => void {
  return (record) => {
    try {
      schedule(() => sendTrace({ config, payload: buildTrace({ record, ids: newIds() }), fetch: fetchImpl, timeoutMs }).catch(() => false));
    } catch {
      console.warn("[telemetry] could not schedule the trace; dropped");
    }
  };
}
