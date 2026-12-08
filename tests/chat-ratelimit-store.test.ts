import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveWindowStore } from "../lib/chat/ratelimit-store.ts";
import { createRateLimiter } from "../lib/chat/ratelimit.ts";

describe("window store resolution (T9, S7)", () => {
  it("uses an in-process store off Vercel, where one process is the whole deployment", async () => {
    const resolved = resolveWindowStore({ VERCEL_ENV: undefined, DATABASE_URL: undefined });
    const limiter = createRateLimiter({ store: resolved.store });
    expect((await limiter.check("1.2.3.4")).allowed).toBe(true);
  });

  // THE POINT OF THIS MODULE. A per-process counter on a multi-instance platform is not a ceiling, so an
  // unconfigured deployment refuses rather than permits. If this test ever goes green the other way, the
  // deployed endpoint has a limit that counts to ten per instance per lifetime, which bounds nothing.
  it.each(["production", "preview", "development"])("refuses on Vercel (%s) while no durable store exists", async (env) => {
    const limiter = createRateLimiter({ store: resolveWindowStore({ VERCEL_ENV: env, DATABASE_URL: undefined }).store });
    const verdict = await limiter.check("1.2.3.4");
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toBe("unavailable");
  });

  it("never reports a store as durable while none is configured", () => {
    for (const env of [undefined, "production", "preview"]) {
      expect(resolveWindowStore({ VERCEL_ENV: env, DATABASE_URL: undefined }).durable).toBe(false);
    }
  });

  it("counts an in-process window across calls, so local development behaves like the real thing", async () => {
    const limiter = createRateLimiter({ store: resolveWindowStore({ VERCEL_ENV: undefined, DATABASE_URL: undefined }).store });
    for (let i = 0; i < 10; i += 1) expect((await limiter.check("9.9.9.9")).allowed).toBe(true);
    const eleventh = await limiter.check("9.9.9.9");
    expect(eleventh.allowed).toBe(false);
    expect(eleventh.reason).toBe("limit");
  });
});

/**
 * Structural trip wires over the two files no unit test can import: the route pulls in Next, the database and
 * BotID's server half, and `instrumentation-client.ts` is loaded by the framework, not by us. Reading them as
 * text proves only that the wiring is present, never that it works — which is exactly the failure mode worth
 * catching here, because both of these break SILENTLY. A route missing from BotID's `protect` list makes
 * every real visitor report as a bot, and a dep dropped from the route disables a guard with no error.
 */
describe("T9 wiring trip wires (structural)", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

  it("declares the chat route in BotID's protect list, with the method it is called with", () => {
    const client = read("../instrumentation-client.ts");
    expect(client).toMatch(/initBotId\(/);
    // Both must be present: a path with the wrong method protects nothing, and is the documented cause of
    // "always a bot".
    expect(client).toMatch(/path:\s*["']\/api\/chat["']/);
    expect(client).toMatch(/method:\s*["']POST["']/);
  });

  it.each(["checkBot", "rateLimitKey", "rateLimit"])("passes %s to createChatHandler in the route", (dep) => {
    expect(read("../app/api/chat/route.ts")).toMatch(new RegExp(`\\b${dep}\\b`));
  });

  // Dropping `ipBucket` would key the limit on the exact address again, and every IPv6 visitor would get a
  // fresh window per address they picked — silently, since the route still compiles and every test that
  // uses a literal IPv4 key still passes.
  it("buckets the resolved address before keying the limit", () => {
    expect(read("../app/api/chat/route.ts")).toMatch(/ipBucket\(/);
  });

  it("keeps the admission path free of a filesystem call, which traces the whole project into the bundle", () => {
    // Origin 2f49a07: one `node:fs` import in a runtime module under lib/ pulled the entire project into the
    // server bundle. Same trip wire the guard and the two T9 units carry.
    for (const file of ["../lib/chat/ratelimit-store.ts", "../lib/chat/ratelimit.ts", "../lib/chat/client-ip.ts"]) {
      expect(read(file)).not.toMatch(/from\s+["']node:fs["']|require\(["']fs["']\)/);
    }
  });
});

// An empty-string VERCEL_ENV was unpinned: `if (!env.VERCEL_ENV)` and `=== undefined` behaved identically
// under the old suite (verifier of 006de2f). They are not the same rule, and the difference decides whether
// a deployment that sets the variable to "" gets a real ceiling or a per-process counter.
describe("the Vercel check is presence, not truthiness", () => {
  it("treats an empty VERCEL_ENV as being on Vercel, which is the safe reading", async () => {
    const limiter = createRateLimiter({ store: resolveWindowStore({ VERCEL_ENV: "", DATABASE_URL: undefined }).store });
    expect((await limiter.check("1.2.3.4")).reason).toBe("unavailable");
  });

  it("uses memory only when the variable is genuinely absent", async () => {
    const limiter = createRateLimiter({ store: resolveWindowStore({}).store });
    expect((await limiter.check("1.2.3.4")).allowed).toBe(true);
  });
});

/**
 * The Neon branch. The adapter's own behaviour is covered in chat-ratelimit-neon (offline) and
 * chat-ratelimit-live (against the real database); here the only question is whether resolution PICKS it,
 * and reports itself as durable when it does — because `durable: false` is what makes the route warn.
 */
describe("resolving the Neon store (S7 after L25)", () => {
  const runner = () => ({ query: async () => [{ hits: [], admitted: true }] });

  it("uses Neon whenever a DATABASE_URL is set, deployed or not", () => {
    for (const env of [undefined, "production", "preview", "development"]) {
      const resolved = resolveWindowStore({ VERCEL_ENV: env, DATABASE_URL: "postgres://x" }, runner);
      expect(resolved.durable, `VERCEL_ENV=${String(env)}`).toBe(true);
      expect(resolved.reason).toMatch(/Neon/);
    }
  });

  it("admits through the resolved store, so the wiring is not merely shaped right", async () => {
    const { store } = resolveWindowStore({ DATABASE_URL: "postgres://x" }, runner);
    expect(await store.admit("k", 1, 1_000, 10)).toEqual({ admitted: true, timestamps: [] });
  });

  // A blank value is not a configured database. Treating it as one would hand the adapter a client that
  // throws on every call, which reads as an outage rather than as the misconfiguration it is.
  it("does not count a blank DATABASE_URL as configured", () => {
    expect(resolveWindowStore({ VERCEL_ENV: "production", DATABASE_URL: "" }, runner).durable).toBe(false);
  });

  // Resolution must not build the client: `getDb()` reads DATABASE_URL and would break `next build`.
  it("does not call the runner factory unless it selects Neon", () => {
    let calls = 0;
    const counted = () => {
      calls += 1;
      return runner();
    };
    resolveWindowStore({ VERCEL_ENV: "production", DATABASE_URL: undefined }, counted);
    resolveWindowStore({ VERCEL_ENV: undefined, DATABASE_URL: undefined }, counted);
    expect(calls).toBe(0);
    resolveWindowStore({ DATABASE_URL: "postgres://x" }, counted);
    expect(calls).toBe(1);
  });

  it("still refuses on a deployment with no database at all", async () => {
    const { store, durable } = resolveWindowStore({ VERCEL_ENV: "production", DATABASE_URL: undefined });
    expect(durable).toBe(false);
    await expect(store.admit("k", 1, 1, 1)).rejects.toThrow();
  });
});
