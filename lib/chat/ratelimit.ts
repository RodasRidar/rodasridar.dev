// Per-IP rate limit for the chat endpoint (S7, S15). The policy is pure; the storage is a seam.
//
// No backend is provisioned yet (Upstash needs the owner's permission), so this module imports no client.
// It ships the policy, a store interface, and an in-memory store for tests and local development.

/** Ten messages per IP, as S7 states. */
export const RATE_LIMIT_MAX = 10;

/**
 * ASSUMPTION: S7 gives a count and says "sliding window" but states no duration. 24 hours, because the
 * footer reads "10 / 10 messages used for this IP", which is a quota a visitor spends, not a per-minute
 * throttle; a day also bounds the paid-per-request cost at 10 messages per IP per day.
 */
export const RATE_LIMIT_WINDOW_MS = 24 * 60 * 60 * 1000;

const KEY_PREFIX = "chat:ratelimit:ip:";

export interface WindowEvaluation {
  admitted: boolean;
  /** In-window request times after the decision: the new one is included only when admitted. */
  timestamps: readonly number[];
}

/**
 * The window arithmetic, with no store. An entry made at t is in the window while now < t + windowMs.
 * Counting rule, chosen deliberately: ONLY admitted requests are recorded. A refused request leaves the
 * window untouched, otherwise a client that keeps retrying would keep pushing its own recovery away and
 * never get back in. The cost is that refused traffic is free to the limiter; that traffic is S15's job
 * (BotID, firewall), not this module's.
 */
export function evaluateWindow(
  timestamps: readonly number[],
  now: number,
  limit: number,
  windowMs: number,
): WindowEvaluation {
  const live = timestamps.filter((t) => t > now - windowMs);
  if (live.length >= limit) return { admitted: false, timestamps: live };
  return { admitted: true, timestamps: [...live, now] };
}

export type RateLimitVerdict =
  | {
      allowed: true;
      reason: "ok";
      limit: number;
      /** Messages used in the window, this one included: the `N` of "N / 10 messages used for this IP". */
      used: number;
      remaining: number;
      /** Epoch ms at which the oldest counted request ages out and frees a slot (now if none are counted). */
      resetAt: number;
    }
  | {
      allowed: false;
      reason: "limit";
      limit: number;
      used: number;
      remaining: 0;
      resetAt: number;
      retryAfterSeconds: number;
    }
  | {
      /** The store failed. Counts are unknown, so none are reported. The route should answer 503, not 429. */
      allowed: false;
      reason: "unavailable";
      limit: number;
    };

/** Pure: the verdict for one window state. `admitted` says whether this request was the one that was counted. */
export function verdictFrom(
  admitted: boolean,
  timestamps: readonly number[],
  now: number,
  limit: number,
  windowMs: number,
): RateLimitVerdict {
  const used = timestamps.length;
  const resetAt = used > 0 ? Math.min(...timestamps) + windowMs : now;
  if (admitted) return { allowed: true, reason: "ok", limit, used, remaining: Math.max(0, limit - used), resetAt };
  return {
    allowed: false,
    reason: "limit",
    limit,
    used,
    remaining: 0,
    resetAt,
    retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000)),
  };
}

/**
 * What a sliding window needs from storage, and nothing more.
 *
 * ATOMICITY REQUIREMENT: `admit` must be one atomic step on the backend: prune expired entries, count,
 * and insert only if below `limit`. A read followed by a separate write lets two concurrent requests from
 * the same IP both see slot 10 free and both take it, which turns "ten" into "ten plus the race".
 *
 * Redis adapter: key = a sorted set scored by timestamp. `admit` is ONE Lua script (EVAL), because MULTI/EXEC
 * cannot branch on the count: ZREMRANGEBYSCORE key -inf (now-windowMs], ZCARD, and ZADD only when below limit,
 * then PEXPIRE key windowMs; return ZRANGE key 0 -1 as scores. `peek` is ZREMRANGEBYSCORE + ZRANGE.
 * Members must be unique (for example `${now}:${random}`), since two requests in the same ms collide.
 *
 * Postgres adapter: table (key text, at bigint). `admit` is one transaction that serializes per key, via
 * pg_advisory_xact_lock(hashtext(key)) or SELECT ... FOR UPDATE on a per-key row: DELETE expired, count,
 * INSERT when below limit, SELECT the live rows. `peek` is the DELETE-free SELECT where at > now-windowMs.
 *
 * The in-memory store below is atomic only because JavaScript runs `admit` without yielding. That proves
 * the policy and the single-process case; it proves NOTHING about a distributed backend, where the two
 * recipes above are what carry the guarantee and need their own test against the real backend.
 */
export interface WindowStore {
  admit(key: string, now: number, windowMs: number, limit: number): Promise<WindowEvaluation>;
  /** Read-only: the in-window request times, for the live counter. Never records anything. */
  peek(key: string, now: number, windowMs: number): Promise<readonly number[]>;
}

/**
 * In-memory store for tests and local development. State is per process and is lost on restart; on a
 * serverless deployment every instance has its own, so it is NOT a production backend. Keys of idle IPs
 * are pruned when next seen and otherwise kept, which is fine for development and unfit for production.
 */
export function createMemoryStore(): WindowStore {
  const buckets = new Map<string, readonly number[]>();
  return {
    // No await inside: the read-decide-write below cannot interleave with another call.
    async admit(key, now, windowMs, limit) {
      const result = evaluateWindow(buckets.get(key) ?? [], now, limit, windowMs);
      if (result.timestamps.length > 0) buckets.set(key, result.timestamps);
      else buckets.delete(key);
      return result;
    },
    async peek(key, now, windowMs) {
      return (buckets.get(key) ?? []).filter((t) => t > now - windowMs);
    },
  };
}

export interface RateLimiterOptions {
  store: WindowStore;
  /** Injectable so the window is tested without waiting. Defaults to the wall clock. */
  clock?: () => number;
  limit?: number;
  windowMs?: number;
  /** How long a store call may take before it counts as unavailable. See the timeout note below. */
  timeoutMs?: number;
}

/**
 * A store that never answers is a worse outage than one that fails.
 *
 * Found by the independent verifier of 006de2f: with no timeout, a store promise that never resolves made
 * the route hang instead of answering. The visitor waits, the function instance is held until the platform's
 * own 300s ceiling, and provisioned memory is billed the whole time — for a request that was never going to
 * be answered. A rejection, by contrast, was already handled in a few milliseconds.
 *
 * Three seconds, because this call sits in front of a chat answer that takes seconds anyway, and a store
 * that needs longer than this to say yes is not working. Timing out falls the same way a rejection does:
 * closed, `unavailable`, 503 — never open.
 */
export const RATE_LIMIT_STORE_TIMEOUT_MS = 3_000;

export interface RateLimiter {
  /** Counts this request if it is allowed. Never throws. */
  check(ip: string): Promise<RateLimitVerdict>;
  /** The current counter without counting anything, for the footer and dock. Never throws. */
  peek(ip: string): Promise<RateLimitVerdict>;
}

/**
 * FAILURE POLICY: fail closed. If the store throws, the verdict is `unavailable` and the request is not
 * allowed. The endpoint is public and paid per request (S15); failing open would make a Redis outage the
 * cheapest way to bypass the cost ceiling. The cost: while the store is down the chat is down too (the
 * route should answer 503 and the UI show a plain "try again later"); the rest of the portfolio is
 * unaffected. For a portfolio, a short chat outage is cheaper than an unbounded model bill.
 */
export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const { store } = options;
  const clock = options.clock ?? Date.now;
  const limit = options.limit ?? RATE_LIMIT_MAX;
  const windowMs = options.windowMs ?? RATE_LIMIT_WINDOW_MS;
  const timeoutMs = options.timeoutMs ?? RATE_LIMIT_STORE_TIMEOUT_MS;
  const unavailable: RateLimitVerdict = { allowed: false, reason: "unavailable", limit };

  /**
   * `Promise.race` against a timer. The timer is cleared on both outcomes: an uncleared one keeps the Node
   * event loop alive and would hold the very function instance this guard exists to release.
   *
   * A store call that loses the race is NOT cancelled — `WindowStore` has no cancellation in its contract,
   * and a backend adapter may already have written. That is why a timed-out call is treated as `unavailable`
   * rather than as "not counted": the slot may or may not have been consumed, and the only safe reading of
   * "I do not know" on a paid endpoint is to refuse.
   */
  async function within<T>(work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("rate limit store timed out")), timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  return {
    async check(ip) {
      const now = clock();
      try {
        const { admitted, timestamps } = await within(store.admit(KEY_PREFIX + ip, now, windowMs, limit));
        return verdictFrom(admitted, timestamps, now, limit, windowMs);
      } catch (error) {
        // The cause is logged because the verdict alone (503) cannot tell a missing table from a timeout.
        console.error("[chat] rate limit store error:", error);
        return unavailable;
      }
    },
    async peek(ip) {
      const now = clock();
      try {
        const timestamps = await within(store.peek(KEY_PREFIX + ip, now, windowMs));
        return verdictFrom(timestamps.length < limit, timestamps, now, limit, windowMs);
      } catch (error) {
        // The cause is logged because the verdict alone (503) cannot tell a missing table from a timeout.
        console.error("[chat] rate limit store error:", error);
        return unavailable;
      }
    },
  };
}
