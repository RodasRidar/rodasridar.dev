/**
 * Which window store the rate limit runs on (T9, S7).
 *
 * This is the one place in T9 that reads the environment, which is why it is a module of its own rather than
 * a few lines inside the route: the production behaviour below is a decision worth a test, and `route.ts` is
 * not testable.
 *
 * Why an unconfigured deployment FAILS instead of falling back to memory
 * `createMemoryStore()` counts inside one process. Vercel Functions run many instances, and Fluid Compute
 * recycles them, so a per-process counter on a deployed route is not a limit: ten messages become ten per
 * instance per lifetime, which is no ceiling at all. S7 calls the limit "the cost ceiling", so a deployment
 * without a durable store has no ceiling, and the honest answer to a request it cannot bound is to refuse it.
 * The limiter turns a failing store into `reason: "unavailable"`, which the route answers with 503 — visible
 * in logs and in the response, instead of a limit that quietly permits everything.
 *
 * Local development is the opposite case: there is one process, no money at stake, and a 503 would make the
 * chat untestable. So off Vercel, memory is both correct and enough.
 *
 * NO BACKEND ADAPTER EXISTS YET. Upstash Redis (which S7 names) and the already-provisioned Neon Postgres are
 * both viable, and the choice belongs to the owner because one of them means provisioning a third-party
 * resource. `WindowStore` in ratelimit.ts documents the atomicity each one has to honour.
 */
import { createMemoryStore, type WindowStore } from "./ratelimit.ts";

/** Only the variables this decision reads. A record, so a typo is a compile error rather than `undefined`. */
export type StoreEnv = { VERCEL_ENV?: string | undefined };

export type ResolvedStore = {
  store: WindowStore;
  /** True when the store survives across instances. False means the route must refuse, not permit. */
  durable: boolean;
  /** Logged once at wiring time, so a deployment that cannot limit says so in the build output. */
  reason: string;
};

const UNCONFIGURED = "no durable rate-limit store is configured";

/** A store that fails every call, so `createRateLimiter` reports `unavailable` and the route answers 503. */
function failingStore(): WindowStore {
  const refuse = () => Promise.reject(new Error(UNCONFIGURED));
  return { admit: refuse, peek: refuse };
}

export function resolveWindowStore(env: StoreEnv): ResolvedStore {
  // `VERCEL_ENV` is set on every Vercel deployment, production and preview alike. A preview is public too,
  // so it gets the same treatment: an unbounded preview endpoint is an unbounded endpoint.
  if (env.VERCEL_ENV === undefined) {
    return { store: createMemoryStore(), durable: false, reason: "in-process memory store (local development)" };
  }
  return { store: failingStore(), durable: false, reason: UNCONFIGURED };
}
