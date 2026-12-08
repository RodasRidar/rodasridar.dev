import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  RATE_LIMIT_MAX,
  RATE_LIMIT_WINDOW_MS,
  createMemoryStore,
  createRateLimiter,
  evaluateWindow,
  verdictFrom,
} from "../lib/chat/ratelimit.ts";
import type { WindowStore } from "../lib/chat/ratelimit.ts";

const HOUR = 60 * 60 * 1000;

/** A clock the test moves by hand: no timers, no wall clock. */
function manualClock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => void (now += ms), set: (t: number) => void (now = t) };
}

function limiterWith(store: WindowStore = createMemoryStore()) {
  const clock = manualClock();
  return { clock, limiter: createRateLimiter({ store, clock: clock.now }) };
}

describe("the policy constants", () => {
  it("is ten per IP, as S7 states, over a positive window", () => {
    expect(RATE_LIMIT_MAX).toBe(10);
    expect(RATE_LIMIT_WINDOW_MS).toBeGreaterThan(0);
  });
});

describe("evaluateWindow: the pure window arithmetic, no store", () => {
  it("admits and records now while fewer than the limit are in the window", () => {
    expect(evaluateWindow([], 100, 2, 1000)).toEqual({ admitted: true, timestamps: [100] });
    expect(evaluateWindow([50], 100, 2, 1000)).toEqual({ admitted: true, timestamps: [50, 100] });
  });

  it("refuses at the limit and leaves the window untouched (a refusal is not counted)", () => {
    expect(evaluateWindow([50, 60], 100, 2, 1000)).toEqual({ admitted: false, timestamps: [50, 60] });
  });

  it("drops entries at or past the window edge: an entry expires exactly windowMs later", () => {
    expect(evaluateWindow([0, 500], 1000, 2, 1000).timestamps).toEqual([500, 1000]);
    expect(evaluateWindow([0, 500], 999, 2, 1000).admitted).toBe(false);
  });
});

describe("verdictFrom: the pure verdict", () => {
  it("derives used, remaining and resetAt (when the oldest entry frees a slot) from the window", () => {
    expect(verdictFrom(true, [100, 200, 300], 300, 10, 1000)).toEqual({
      allowed: true, reason: "ok", limit: 10, used: 3, remaining: 7, resetAt: 1100,
    });
  });

  it("an empty window resets now", () => {
    expect(verdictFrom(true, [], 500, 10, 1000)).toMatchObject({ used: 0, remaining: 10, resetAt: 500 });
  });

  it("a refusal says how long to wait, rounded up to whole seconds", () => {
    const v = verdictFrom(false, [100, 200], 300, 2, 1000);
    expect(v).toEqual({
      allowed: false, reason: "limit", limit: 2, used: 2, remaining: 0, resetAt: 1100, retryAfterSeconds: 1,
    });
  });
});

describe("the limiter, over the in-memory store", () => {
  it("allows ten requests from one IP and refuses the eleventh (S7 acceptance)", async () => {
    const { limiter } = limiterWith();
    for (let i = 1; i <= 10; i++) {
      const v = await limiter.check("203.0.113.7");
      expect(v.allowed, `request ${i}`).toBe(true);
      if (v.allowed) {
        expect(v.used).toBe(i);
        expect(v.remaining).toBe(10 - i);
        expect(v.limit).toBe(10);
      }
    }
    const eleventh = await limiter.check("203.0.113.7");
    expect(eleventh).toMatchObject({ allowed: false, reason: "limit", limit: 10, used: 10, remaining: 0 });
  });

  it("never shares a bucket between two IPs", async () => {
    const { limiter } = limiterWith();
    for (let i = 0; i < 10; i++) await limiter.check("198.51.100.1");
    expect((await limiter.check("198.51.100.1")).allowed).toBe(false);
    const other = await limiter.check("198.51.100.2");
    expect(other).toMatchObject({ allowed: true, used: 1 });
  });

  it("a refused client that keeps retrying recovers once the window passes", async () => {
    const { limiter, clock } = limiterWith();
    for (let i = 0; i < 10; i++) await limiter.check("ip");
    // Hammer for most of the window. If refusals were counted, each retry would push the window forward.
    for (let i = 0; i < 20; i++) {
      clock.advance(HOUR);
      expect((await limiter.check("ip")).allowed).toBe(false);
    }
    clock.set(1_000_000 + RATE_LIMIT_WINDOW_MS);
    const back = await limiter.check("ip");
    expect(back).toMatchObject({ allowed: true, used: 1 });
  });

  it("slides: slots free one by one as the oldest requests age out", async () => {
    const { limiter, clock } = limiterWith();
    for (let i = 0; i < 10; i++) {
      await limiter.check("ip");
      clock.advance(1000);
    }
    // 10 requests at t0..t0+9s; now t0+10s. Move to the moment the first one expires.
    clock.set(1_000_000 + RATE_LIMIT_WINDOW_MS);
    expect((await limiter.check("ip")).allowed).toBe(true); // slot freed by request 1
    expect((await limiter.check("ip")).allowed).toBe(false); // request 2 has not expired yet
  });

  it("peek reports the counter without consuming a slot", async () => {
    const { limiter } = limiterWith();
    await limiter.check("ip");
    await limiter.check("ip");
    expect(await limiter.peek("ip")).toMatchObject({ allowed: true, used: 2, remaining: 8 });
    expect(await limiter.peek("ip")).toMatchObject({ used: 2 });
    expect(await limiter.peek("fresh")).toMatchObject({ used: 0, remaining: 10 });
  });

  it("peek at the limit reports it as refused without counting anything", async () => {
    const { limiter } = limiterWith();
    for (let i = 0; i < 10; i++) await limiter.check("ip");
    expect(await limiter.peek("ip")).toMatchObject({ allowed: false, reason: "limit", used: 10 });
  });

  it("concurrent calls in one process still admit exactly ten", async () => {
    // Proves only the single-threaded in-memory store. It says nothing about a distributed backend, where
    // atomicity must come from the backend itself (see WindowStore.admit).
    const { limiter } = limiterWith();
    const verdicts = await Promise.all(Array.from({ length: 25 }, () => limiter.check("ip")));
    expect(verdicts.filter((v) => v.allowed)).toHaveLength(10);
  });

  it("honours a custom limit and window", async () => {
    const clock = manualClock();
    const limiter = createRateLimiter({ store: createMemoryStore(), clock: clock.now, limit: 2, windowMs: 1000 });
    await limiter.check("ip");
    await limiter.check("ip");
    expect((await limiter.check("ip")).allowed).toBe(false);
    clock.advance(1000);
    expect((await limiter.check("ip")).allowed).toBe(true);
  });
});

describe("a store failure is not an open door", () => {
  const broken: WindowStore = {
    admit: () => Promise.reject(new Error("redis down")),
    peek: () => Promise.reject(new Error("redis down")),
  };

  it("check refuses with reason unavailable instead of allowing", async () => {
    const { limiter } = limiterWith(broken);
    expect(await limiter.check("ip")).toEqual({ allowed: false, reason: "unavailable", limit: 10 });
  });

  it("peek also reports unavailable, and neither call throws", async () => {
    const { limiter } = limiterWith(broken);
    await expect(limiter.peek("ip")).resolves.toMatchObject({ allowed: false, reason: "unavailable" });
  });

  it("a synchronous throw from the store is caught too", async () => {
    const sync: WindowStore = { admit: () => { throw new Error("boom"); }, peek: () => { throw new Error("boom"); } };
    const { limiter } = limiterWith(sync);
    await expect(limiter.check("ip")).resolves.toMatchObject({ allowed: false, reason: "unavailable" });
  });
});

describe("the rate limiter stays filesystem-free", () => {
  // Trip wire: a filesystem call in a runtime module under lib/ made Turbopack trace the whole project into
  // the server bundle (commit 2f49a07).
  const source = readFileSync(new URL("../lib/chat/ratelimit.ts", import.meta.url), "utf8");
  it("imports no node:fs and calls no filesystem API", () => {
    expect(source).not.toMatch(/from "node:fs/);
    expect(source).not.toMatch(/loadEnvFile|existsSync|readFileSync/);
  });
  it("imports no backend client: the adapter arrives with the owner's choice of store", () => {
    expect(source).not.toMatch(/@upstash|ioredis|from "redis"|from "pg"|@neondatabase/);
  });
});

/**
 * A store that never answers, found by the independent verifier of 006de2f. Before the timeout the handler
 * hung: the visitor waited, and the function instance was held to the platform's own ceiling while being
 * billed for provisioned memory. A rejection was already handled; silence was not.
 */
describe("a store that never answers (verifier of 006de2f)", () => {
  const silent: WindowStore = {
    admit: () => new Promise(() => {}),
    peek: () => new Promise(() => {}),
  };

  it("fails closed on timeout, exactly as a rejection does", async () => {
    const limiter = createRateLimiter({ store: silent, timeoutMs: 20 });
    const verdict = await limiter.check("1.2.3.4");
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toBe("unavailable");
  });

  it("times out peek too, so the counter cannot hang a page render", async () => {
    const limiter = createRateLimiter({ store: silent, timeoutMs: 20 });
    expect((await limiter.peek("1.2.3.4")).reason).toBe("unavailable");
  });

  it("answers in roughly the timeout, not in the store's own time", async () => {
    const limiter = createRateLimiter({ store: silent, timeoutMs: 30 });
    const started = Date.now();
    await limiter.check("1.2.3.4");
    const elapsed = Date.now() - started;
    // Generous bounds: this asserts the race exists, not the scheduler's precision.
    expect(elapsed).toBeGreaterThanOrEqual(20);
    expect(elapsed).toBeLessThan(2_000);
  });

  // A store answering inside the budget must be unaffected: a timeout that fires anyway would turn every
  // request into a 503 and the guard into an outage.
  it("leaves a store that answers in time alone", async () => {
    const limiter = createRateLimiter({ store: createMemoryStore(), timeoutMs: 1_000 });
    expect((await limiter.check("1.2.3.4")).allowed).toBe(true);
  });

  // An uncleared timer keeps Node's event loop alive, holding the very instance this guard releases.
  // Vitest reports a leaked handle as an unterminated worker, so a regression shows up as a hanging run.
  it("clears its timer on the success path", async () => {
    const limiter = createRateLimiter({ store: createMemoryStore(), timeoutMs: 60_000 });
    await limiter.check("5.6.7.8");
    await limiter.peek("5.6.7.8");
  });
});
