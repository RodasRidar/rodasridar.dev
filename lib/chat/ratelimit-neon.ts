/**
 * The durable window store (T9, S7), over the Neon Postgres this project already runs.
 *
 * S7's text named Upstash Redis until 2026-12-07; the owner chose Neon instead (L25), because it is already
 * provisioned, the same request already talks to it for retrieval, and the atomicity the contract demands is
 * one statement here rather than a hand-written Lua script.
 *
 * ATOMICITY IS THE WHOLE POINT, and it is Postgres's guarantee rather than this module's.
 * `WindowStore.admit` requires prune, count and conditional insert to be ONE atomic step. A row per request
 * cannot give that under READ COMMITTED: two concurrent statements both read nine entries and both insert,
 * so eleven requests get through. So there is one row per bucket, and `insert ... on conflict do update`
 * takes a row lock: the second writer waits for the first to commit, and Postgres then re-evaluates the
 * update against the latest committed row version. The live test asserts this against the real database with
 * concurrent requests, because a concurrency claim that rests on reading the documentation is not a claim.
 *
 * THE SECOND DEFINITION PROBLEM. The in-window rule ("t > now - windowMs") now exists twice: in
 * `evaluateWindow`, which is pure TypeScript, and in the SQL below. Two definitions of the same rule drift,
 * and a one-millisecond disagreement at the boundary would be invisible in production. That is why the live
 * test is DIFFERENTIAL: it runs both against the same inputs, including the exact boundary, and fails on any
 * disagreement. `evaluateWindow` is the oracle; the SQL is the thing under test.
 *
 * No filesystem call, so Turbopack does not trace the project into the server bundle (origin 2f49a07).
 */
import { rowsOf, type QueryRunner } from "../db/retrieve.ts";
import type { WindowEvaluation, WindowStore } from "./ratelimit.ts";

export const RATE_LIMIT_TABLE = "chat_rate_limit";

/**
 * Parameters: $1 bucket, $2 now (epoch ms), $3 windowMs, $4 limit.
 *
 * `t.hits` inside `do update set` is the row AS IT WAS; `returning t.hits` is the row as it now is. The
 * kept-entries expression is spelled out three times rather than factored into a CTE, because a CTE would be
 * evaluated against the pre-statement snapshot and would therefore miss a concurrent writer's commit — the
 * one thing this statement exists to see.
 *
 * `order by 1` is not needed for correctness (`verdictFrom` takes a `Math.min`, not a position), but an
 * unordered array makes the store's return value non-deterministic, and a non-deterministic return value is
 * a flaky test waiting to happen.
 */
const KEPT = "array(select x from unnest(t.hits) as x where x > $2::bigint - $3::bigint order by 1)";

/** The table name is interpolated, never a parameter, so it is validated rather than trusted. */
function checkTable(table: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(table)) throw new Error(`refusing an unsafe table name: ${table}`);
  return table;
}

export const buildAdmitSql = (table: string = RATE_LIMIT_TABLE): string => `
insert into ${checkTable(table)} as t (bucket, hits, admitted)
values ($1, array[$2::bigint], true)
on conflict (bucket) do update set
  hits = case when cardinality(${KEPT}) < $4::int then ${KEPT} || $2::bigint else ${KEPT} end,
  admitted = cardinality(${KEPT}) < $4::int,
  seen_at = now()
returning t.hits as hits, t.admitted as admitted`;

/** Read-only. A bucket nobody has used yet has no row, which reads as an empty window. */
export const buildPeekSql = (table: string = RATE_LIMIT_TABLE): string => `
select array(select x from unnest(hits) as x where x > $2::bigint - $3::bigint order by 1) as hits
from ${checkTable(table)} where bucket = $1`;

/**
 * Postgres returns bigint as a STRING, because 2^63 does not fit a double. Epoch milliseconds do fit
 * (Number.MAX_SAFE_INTEGER lands in the year 287396), so they are converted here.
 *
 * The TYPE is checked before the value, which is not pedantry: `Number(null)` is 0, and 0 is a perfectly
 * safe integer. A NULL element would therefore have become a timestamp of zero, been pruned as ancient, and
 * quietly lowered the count — the limit leaking, with nothing to show for it. Found by this module's own
 * test before it ran against a database. `bigint[] not null` constrains the array, never its elements, so
 * the migration carries a CHECK for the same thing one layer down.
 *
 * Anything else throws. The limiter turns a throw into `unavailable` and the route answers 503: a window
 * this module cannot read is an outage, never an empty window.
 */
function toMillis(value: unknown): number {
  if (typeof value !== "number" && typeof value !== "string" && typeof value !== "bigint") {
    throw new Error(`rate limit store returned a ${value === null ? "null" : typeof value} in the window`);
  }
  if (typeof value === "string" && value.trim() === "") {
    throw new Error("rate limit store returned a blank timestamp");
  }
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`rate limit store returned a non-integer timestamp: ${typeof value} ${String(value)}`);
  }
  return n;
}

function toWindow(value: unknown): number[] {
  if (!Array.isArray(value)) {
    throw new Error(`rate limit store returned a non-array window: ${typeof value}`);
  }
  return value.map(toMillis);
}

/** `table` exists so the live test runs against a scratch clone, exactly as `buildRetrieveSql` does. */
export function createNeonStore(runner: QueryRunner, table: string = RATE_LIMIT_TABLE): WindowStore {
  const admitSql = buildAdmitSql(table);
  const peekSql = buildPeekSql(table);
  return {
    async admit(key, now, windowMs, limit): Promise<WindowEvaluation> {
      const rows = rowsOf(await runner.query(admitSql, [key, now, windowMs, limit]));
      const row = rows[0];
      // The statement always writes exactly one row. No row back means the query did not do what this
      // module believes it does, and guessing a verdict from that would be the failure mode S7 guards
      // against: the limiter turns a throw into `unavailable`, which the route answers with 503.
      if (row === undefined) throw new Error("rate limit upsert returned no row");
      return { admitted: row.admitted === true, timestamps: toWindow(row.hits) };
    },
    async peek(key, now, windowMs): Promise<readonly number[]> {
      const rows = rowsOf(await runner.query(peekSql, [key, now, windowMs]));
      const row = rows[0];
      return row === undefined ? [] : toWindow(row.hits);
    },
  };
}
