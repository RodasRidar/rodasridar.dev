/**
 * Which window store the rate limit runs on (T9, S7).
 *
 * This is the one place in T9 that reads the environment, which is why it is a module of its own rather than
 * a few lines inside the route: the behaviour below is a set of decisions worth tests, and `route.ts` is not
 * testable.
 *
 * DURABLE MEANS NEON. S7's text named Upstash Redis until 2026-12-07; the owner chose the Neon Postgres this
 * project already runs (L25). `ratelimit-neon.ts` carries the atomicity argument and the live proof.
 *
 * WHY LOCAL DEVELOPMENT ALSO USES NEON when a DATABASE_URL is present. The alternative — memory locally,
 * Postgres deployed — makes development behave differently from production precisely in the component whose
 * failures are concurrency and persistence. Those are the bugs that do not reproduce locally. The cost is
 * one extra row in the real table, because the route keys every local request as `local-development`.
 *
 * WHY AN UNCONFIGURED DEPLOYMENT FAILS instead of falling back to memory. `createMemoryStore()` counts
 * inside one process. Vercel Functions run many instances and Fluid Compute recycles them, so a per-process
 * counter on a deployed route means ten messages PER INSTANCE PER LIFETIME, which is no ceiling at all. S7
 * calls the limit "the cost ceiling", so a deployment without a durable store has no ceiling, and the honest
 * answer to a request it cannot bound is to refuse it. The limiter turns a failing store into
 * `reason: "unavailable"`, which the route answers with 503 — visible in logs and in the response, instead
 * of a limit that quietly permits everything.
 *
 * Memory is left for one case only: local development with no database configured, where there is one
 * process, no money at stake, and a 503 would make the chat untestable by hand.
 */
import { createMemoryStore, type WindowStore } from "./ratelimit.ts";
import { createNeonStore } from "./ratelimit-neon.ts";
import type { QueryRunner } from "../db/retrieve.ts";

/** Only the variables this decision reads, so a typo is a compile error rather than `undefined`. */
export type StoreEnv = { VERCEL_ENV?: string | undefined; DATABASE_URL?: string | undefined };

export type ResolvedStore = {
  store: WindowStore;
  /** True when the store survives across instances. False means the route must refuse, not permit. */
  durable: boolean;
  /** Logged once at wiring time, so a deployment that cannot limit says so in its own output. */
  reason: string;
};

const UNCONFIGURED = "no durable rate-limit store is configured";

/** A store that fails every call, so `createRateLimiter` reports `unavailable` and the route answers 503. */
function failingStore(): WindowStore {
  const refuse = () => Promise.reject(new Error(UNCONFIGURED));
  return { admit: refuse, peek: refuse };
}

/**
 * `runner` is injected rather than imported here so these tests need no database and no credentials. It is
 * a factory, not a client: building it eagerly would read `DATABASE_URL` at module load, and this module is
 * imported by a route that must still build without credentials.
 */
export function resolveWindowStore(env: StoreEnv, runner?: () => QueryRunner): ResolvedStore {
  if (env.DATABASE_URL !== undefined && env.DATABASE_URL !== "" && runner !== undefined) {
    return { store: createNeonStore(runner()), durable: true, reason: "Neon Postgres (chat_rate_limit)" };
  }
  // `VERCEL_ENV` is set on every Vercel deployment, production and preview alike. A preview is public too,
  // so it gets the same treatment: an unbounded preview endpoint is an unbounded endpoint.
  if (env.VERCEL_ENV === undefined) {
    return { store: createMemoryStore(), durable: false, reason: "in-process memory store (local development)" };
  }
  return { store: failingStore(), durable: false, reason: UNCONFIGURED };
}
