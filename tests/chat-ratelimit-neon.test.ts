import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { buildAdmitSql, buildPeekSql, RATE_LIMIT_TABLE, createNeonStore } from "../lib/chat/ratelimit-neon.ts";
import { createRateLimiter } from "../lib/chat/ratelimit.ts";

/** A runner that returns whatever the test hands it, in the pooled client's plain-array shape. */
// Typed through vi.fn's own generic so `query.mock.calls` is typed and a test can read the statement back
// without a cast, and without declaring parameters the implementation never uses.
const runner = (result: unknown) => {
  const query = vi.fn<(text: string, params: unknown[]) => Promise<unknown>>();
  query.mockResolvedValue(result);
  return { query };
};

describe("the Neon window store, offline", () => {
  it("reads the window back as numbers when Postgres returns bigint strings", async () => {
    // Postgres returns bigint as a string: 2^63 does not fit a double. Epoch ms do, so they are converted.
    const store = createNeonStore(runner([{ hits: ["1700000000000", "1700000000001"], admitted: true }]));
    expect(await store.admit("k", 1_700_000_000_001, 1_000, 10)).toEqual({
      admitted: true,
      timestamps: [1_700_000_000_000, 1_700_000_000_001],
    });
  });

  it("accepts numbers too, in case a driver version parses them", async () => {
    const store = createNeonStore(runner([{ hits: [1, 2], admitted: false }]));
    expect(await store.admit("k", 3, 1_000, 10)).toEqual({ admitted: false, timestamps: [1, 2] });
  });

  it("reads admitted strictly, so anything but true is a refusal", async () => {
    for (const value of [false, null, undefined, 0, "true", 1]) {
      const store = createNeonStore(runner([{ hits: [], admitted: value }]));
      expect((await store.admit("k", 1, 1, 1)).admitted, `admitted: ${String(value)}`).toBe(value === true);
    }
  });

  // THE DANGEROUS FAILURE. A timestamp that becomes NaN would be filtered out of every window, so the
  // window would read as empty and every request would be allowed — the limit silently off. It throws
  // instead, and the limiter turns a throw into `unavailable`, which the route answers with 503.
  it.each([["not-a-number"], [null], [{}], [Number.NaN], [1.5], ["9".repeat(30)]])(
    "throws rather than let %s empty the window",
    async (bad) => {
      const store = createNeonStore(runner([{ hits: [bad], admitted: true }]));
      await expect(store.admit("k", 1, 1, 1)).rejects.toThrow();
    },
  );

  it("throws when the window is not an array at all", async () => {
    await expect(createNeonStore(runner([{ hits: null, admitted: true }])).admit("k", 1, 1, 1)).rejects.toThrow();
  });

  it("throws when the upsert returns no row, instead of inventing a verdict", async () => {
    await expect(createNeonStore(runner([])).admit("k", 1, 1, 1)).rejects.toThrow(/no row/);
  });

  // Every throw above has to arrive at the route as 503, not as an allowed request. This is the seam that
  // connects the two, asserted rather than assumed.
  it("turns any of those failures into a closed verdict through the real limiter", async () => {
    const limiter = createRateLimiter({ store: createNeonStore(runner([{ hits: ["x"], admitted: true }])) });
    const verdict = await limiter.check("1.2.3.4");
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toBe("unavailable");
  });

  it("reads an unknown bucket as an empty window, not as an error", async () => {
    expect(await createNeonStore(runner([])).peek("never-seen", 1, 1_000)).toEqual([]);
  });

  it("accepts the direct client's { rows } shape as well as the pooled array", async () => {
    const store = createNeonStore(runner({ rows: [{ hits: ["5"], admitted: true }] }));
    expect((await store.admit("k", 5, 10, 10)).timestamps).toEqual([5]);
  });

  it("passes the four parameters in the order the statement declares", async () => {
    const r = runner([{ hits: ["7"], admitted: true }]);
    await createNeonStore(r).admit("bucket-x", 7, 1_234, 9);
    expect(r.query).toHaveBeenCalledWith(buildAdmitSql(), ["bucket-x", 7, 1_234, 9]);
  });

  it("never writes anything on peek", async () => {
    const r = runner([{ hits: [] }]);
    await createNeonStore(r).peek("bucket-x", 7, 1_234);
    expect(r.query.mock.calls[0]?.[0]).not.toMatch(/\b(insert|update|delete)\b/i);
  });
});

/**
 * Structural pins on the statement itself. These do not prove it is atomic — only the live test can, and it
 * does — but each one covers a change that would compile, pass every offline test, and quietly break the
 * guarantee the migration comment claims.
 */
describe("the statement's shape", () => {
  it("upserts on the bucket, which is what takes the row lock", () => {
    // Without `on conflict ... do update` there is no row lock, and two concurrent requests both insert.
    expect(buildAdmitSql()).toMatch(/on conflict \(bucket\) do update/);
  });

  it("prunes by comparing against now minus the window, strictly greater", () => {
    // `>=` instead of `>` shifts the boundary by a millisecond and would disagree with evaluateWindow.
    expect(buildAdmitSql()).toMatch(/x > \$2::bigint - \$3::bigint/);
    expect(buildPeekSql()).toMatch(/x > \$2::bigint - \$3::bigint/);
  });

  it("appends only when the kept count is below the limit", () => {
    expect(buildAdmitSql()).toMatch(/when cardinality\(.+\) < \$4::int then/);
  });

  it("uses no CTE, which would read the pre-statement snapshot and miss a concurrent commit", () => {
    expect(buildAdmitSql()).not.toMatch(/\bwith\b/i);
  });

  it("reads the row back after the write, not before", () => {
    expect(buildAdmitSql()).toMatch(/returning t\.hits as hits, t\.admitted as admitted/);
  });

  it("names the table the migration creates", () => {
    const migration = readFileSync("db/migrations/0002_create_chat_rate_limit.sql", "utf8");
    expect(migration).toMatch(new RegExp(`create table ${RATE_LIMIT_TABLE}\\b`));
    expect(buildAdmitSql()).toContain(RATE_LIMIT_TABLE);
    expect(buildPeekSql()).toContain(RATE_LIMIT_TABLE);
  });

  it("stores the window as bigint, matching the milliseconds the policy counts in", () => {
    // timestamptz here would put a second definition of "in the window" in the schema, where a rounding
    // difference between the two would be invisible.
    expect(readFileSync("db/migrations/0002_create_chat_rate_limit.sql", "utf8")).toMatch(/hits\s+bigint\[\]/);
  });

  it("keeps the admission path free of a filesystem call", () => {
    expect(readFileSync("lib/chat/ratelimit-neon.ts", "utf8")).not.toMatch(/from\s+["']node:fs["']/);
  });
});

// A NULL element reaching the adapter used to read as timestamp zero and vanish from the count. The
// database is now told the same thing the adapter enforces, so the value cannot be stored either.
describe("null elements are refused at both layers", () => {
  it("has a CHECK forbidding a null inside the window array", () => {
    const migration = readFileSync("db/migrations/0002_create_chat_rate_limit.sql", "utf8");
    expect(migration).toMatch(/check \(array_position\(hits, null\) is null\)/);
  });

  it.each([[null], [undefined], [true], [false], [[]], [""], ["  "]])("rejects %s in the window", async (bad) => {
    const store = createNeonStore(runner([{ hits: [bad], admitted: true }]));
    await expect(store.admit("k", 1, 1, 1)).rejects.toThrow();
  });
});

// The table name is interpolated into the statement, so it is validated rather than trusted. Nothing in the
// app passes one today — only the live test does — but an interpolated identifier that reaches SQL unchecked
// is the shape of an injection, and the check costs one line.
describe("the table name is validated, not trusted", () => {
  it.each(['chat_rate_limit"; drop table corpus_chunk; --', "a b", "1bad", "CHAT", "", "x;y", "tbl-name"])(
    "refuses %s",
    (table) => {
      expect(() => buildAdmitSql(table)).toThrow(/unsafe table name/);
      expect(() => buildPeekSql(table)).toThrow(/unsafe table name/);
    },
  );

  it("accepts an ordinary scratch name", () => {
    expect(buildAdmitSql("chat_rate_limit_test_ab12")).toContain("chat_rate_limit_test_ab12");
  });
});
