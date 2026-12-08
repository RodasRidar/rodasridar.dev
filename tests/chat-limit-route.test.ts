import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { clientIp, ipBucket } from "../lib/chat/client-ip.ts";
import { createMemoryStore, createRateLimiter, RATE_LIMIT_MAX, type WindowStore } from "../lib/chat/ratelimit.ts";

/**
 * GET /api/chat/limit, driven through the REAL route module: its own `clientIp`, `ipBucket`,
 * `createRateLimiter`, and `rateLimit.peek`. Only the store is substituted (as `resolveWindowStore` would
 * resolve it), because the real one needs a database.
 */
const ROUTE = "../app/api/chat/limit/route.ts";
// The key the chat route would use: `clientIp` canonicalises first (IPv6 is expanded), then `ipBucket` buckets.
const KEY = (ip: string) => `chat:ratelimit:ip:${ipBucket(clientIp({ headers: new Headers({ "x-forwarded-for": ip }) })!)}`;

async function loadRoute(store: WindowStore, env: { VERCEL_ENV?: string } = {}) {
  vi.resetModules();
  if (env.VERCEL_ENV !== undefined) vi.stubEnv("VERCEL_ENV", env.VERCEL_ENV);
  else delete process.env.VERCEL_ENV;
  vi.doMock("../lib/chat/ratelimit-store.ts", () => ({
    resolveWindowStore: () => ({ store, durable: true, reason: "test store" }),
  }));
  return (await import(ROUTE)) as { GET: (request: Request) => Promise<Response> };
}

const get = (ip?: string) =>
  new Request("https://rodasridar.dev/api/chat/limit", { headers: ip ? { "x-forwarded-for": ip } : {} });

/** A store that counts every call, so "read-only" is observed rather than assumed. */
function spiedStore() {
  const inner = createMemoryStore();
  const admit = vi.fn(inner.admit);
  const peek = vi.fn(inner.peek);
  return { store: { admit, peek } satisfies WindowStore, admit, peek, inner };
}

beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));
afterEach(() => {
  vi.doUnmock("../lib/chat/ratelimit-store.ts");
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GET /api/chat/limit", () => {
  it("answers 200 with the counter", async () => {
    const { GET } = await loadRoute(createMemoryStore());
    const response = await GET(get("203.0.113.5"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ limit: RATE_LIMIT_MAX, used: 0, remaining: RATE_LIMIT_MAX, resetAt: expect.any(Number) });
  });

  it("reports what the chat route recorded for the same client", async () => {
    const spy = spiedStore();
    const limiter = createRateLimiter({ store: spy.store });
    await limiter.check(ipBucket("203.0.113.6"));
    await limiter.check(ipBucket("203.0.113.6"));
    const { GET } = await loadRoute(spy.store);
    expect(await (await GET(get("203.0.113.6"))).json()).toMatchObject({ used: 2, remaining: 8 });
    expect(await (await GET(get("203.0.113.7"))).json()).toMatchObject({ used: 0, remaining: 10 });
  });

  // THE contract. `peek` never records, so the route can be polled freely. Replacing `peek` with `check`
  // in the route moves `used` from 0 to 1 here and fails this test.
  it("does not move the counter: calling it twice reads the same, and nothing is ever admitted", async () => {
    const spy = spiedStore();
    const { GET } = await loadRoute(spy.store);
    const first = await (await GET(get("203.0.113.8"))).json();
    const second = await (await GET(get("203.0.113.8"))).json();
    expect(first).toMatchObject({ used: 0, remaining: 10 });
    expect(second).toMatchObject({ used: 0, remaining: 10 });
    expect(spy.admit).not.toHaveBeenCalled();
    expect(spy.peek).toHaveBeenCalledTimes(2);
    expect(await spy.inner.peek(KEY("203.0.113.8"), Date.now(), 1e9)).toEqual([]);
  });

  it("keys on the same bucket as the chat route: an IPv6 /64 shares one counter", async () => {
    const spy = spiedStore();
    const { GET } = await loadRoute(spy.store);
    await GET(get("2001:db8:1:2::1"));
    await GET(get("2001:db8:1:2:ffff::9"));
    const keys = spy.peek.mock.calls.map((call) => call[0]);
    expect(new Set(keys)).toEqual(new Set([KEY("2001:db8:1:2::1")]));
  });

  it("shows a spent window as a reading, not as a refusal", async () => {
    const spy = spiedStore();
    const limiter = createRateLimiter({ store: spy.store });
    for (let i = 0; i < 12; i += 1) await limiter.check(ipBucket("203.0.113.9"));
    const { GET } = await loadRoute(spy.store);
    const response = await GET(get("203.0.113.9"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ used: 10, remaining: 0 });
  });

  it("answers 503 service_unavailable when the store is down, not 200 with zeros", async () => {
    const down: WindowStore = { admit: async () => { throw new Error("down"); }, peek: async () => { throw new Error("down"); } };
    const { GET } = await loadRoute(down);
    const response = await GET(get("203.0.113.10"));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "service_unavailable" });
  });

  it("refuses an unreadable address on Vercel, as the chat route does", async () => {
    const spy = spiedStore();
    const { GET } = await loadRoute(spy.store, { VERCEL_ENV: "production" });
    const response = await GET(get());
    expect(response.status).toBe(400);
    expect(spy.peek).not.toHaveBeenCalled();
  });

  it("uses one shared key locally when no address is present", async () => {
    const spy = spiedStore();
    const { GET } = await loadRoute(spy.store);
    expect((await GET(get())).status).toBe(200);
    expect(spy.peek.mock.calls[0]![0]).toBe("chat:ratelimit:ip:local-development");
  });
});

// Trip wires on the route's shape. A source read is only a guard rail here: the behaviour is asserted above.
describe("the route's source", () => {
  const source = readFileSync("app/api/chat/limit/route.ts", "utf8");

  it("never consumes: no `.check(` call", () => {
    expect(source).not.toMatch(/\.check\(/);
    expect(source).toMatch(/\.peek\(/);
  });

  it("builds the limiter from the one store factory the chat route uses", () => {
    expect(source).toMatch(/resolveWindowStore/);
    expect(source).toMatch(/createRateLimiter/);
  });

  it("sets no segment config that cacheComponents rejects, and no edge runtime", () => {
    expect(source).not.toMatch(/^\s*export const (dynamic|runtime)\b/m);
  });

  it("records why the firewall already covers this path", () => {
    expect(source).toMatch(/\/api\/chat/);
    expect(source).toMatch(/firewall/i);
  });
});
