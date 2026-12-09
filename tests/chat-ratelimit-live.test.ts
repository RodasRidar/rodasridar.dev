import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, neon } from "@neondatabase/serverless";
import { loadLocalEnv } from "../lib/db/local-env.ts";
import { runMigrations } from "../lib/db/migrate.ts";
import { createNeonStore } from "../lib/chat/ratelimit-neon.ts";
import { createRateLimiter, evaluateWindow, RATE_LIMIT_MAX } from "../lib/chat/ratelimit.ts";

loadLocalEnv();
const live = Boolean(process.env.DATABASE_URL_UNPOOLED && process.env.DATABASE_URL);
if (!live) console.warn("[ratelimit-live] SKIPPED: DATABASE_URL_UNPOOLED and/or DATABASE_URL not set");

/** A scratch clone of the real table, so a live run can never touch production counters. */
const TABLE = `chat_rate_limit_test_${Math.random().toString(36).slice(2, 10)}`;
const WINDOW = 60_000;
const LIMIT = 10;

describe.skipIf(!live)("the Neon window store against the real database", () => {
  let client: Client;

  beforeAll(async () => {
    client = new Client({ connectionString: process.env.DATABASE_URL_UNPOOLED });
    await client.connect();
    await runMigrations(client, "db/migrations");
    // `including all` carries the primary key, the defaults and the null-element CHECK across.
    await client.query(`create table ${TABLE} (like chat_rate_limit including all)`);
  });

  afterAll(async () => {
    if (!client) return;
    await client.query(`drop table if exists ${TABLE}`);
    await client.end();
  });

  const store = () => createNeonStore(client, TABLE);
  let bucketCounter = 0;
  const freshBucket = () => `probe-${(bucketCounter += 1)}`;

  const seed = async (bucket: string, hits: readonly number[]) => {
    await client.query(`insert into ${TABLE} (bucket, hits) values ($1, $2::bigint[])`, [bucket, hits]);
  };

  /**
   * THE DIFFERENTIAL CHECK, and the reason this file exists. The in-window rule now lives twice: in
   * `evaluateWindow` (pure TypeScript) and in the SQL. Two spellings of one rule drift, and a
   * one-millisecond disagreement at the boundary would never show itself in production. So both are run
   * over the same inputs and any disagreement fails. `evaluateWindow` is the oracle.
   */
  const now = 1_800_000_000_000;
  const cases: [string, number[]][] = [
    ["an empty window", []],
    ["one live entry", [now - 1_000]],
    ["one short of the limit", Array.from({ length: LIMIT - 1 }, (_, i) => now - i * 100 - 1)],
    ["exactly the limit", Array.from({ length: LIMIT }, (_, i) => now - i * 100 - 1)],
    ["over the limit, as a stale row might be", Array.from({ length: LIMIT + 3 }, (_, i) => now - i * 100 - 1)],
    ["everything expired", [now - WINDOW - 1, now - WINDOW * 5]],
    ["a mix of expired and live", [now - WINDOW - 1, now - 10, now - WINDOW * 2, now - 20]],
    ["exactly on the boundary, which is expired", [now - WINDOW]],
    ["one millisecond inside the boundary, which is live", [now - WINDOW + 1]],
    ["the boundary from both sides at once", [now - WINDOW, now - WINDOW + 1]],
    ["an entry stamped now", [now]],
    ["a full window of identical timestamps", Array.from({ length: LIMIT }, () => now - 5)],
  ];

  it.each(cases)("agrees with evaluateWindow for %s", async (_label, hits) => {
    const bucket = freshBucket();
    await seed(bucket, hits);
    const fromSql = await store().admit(bucket, now, WINDOW, LIMIT);
    const fromPolicy = evaluateWindow(hits, now, LIMIT, WINDOW);
    expect(fromSql.admitted, "admitted").toBe(fromPolicy.admitted);
    expect([...fromSql.timestamps].sort(), "window").toEqual([...fromPolicy.timestamps].sort());
  });

  it("agrees with evaluateWindow on peek, which must never write", async () => {
    const bucket = freshBucket();
    const hits = [now - WINDOW, now - WINDOW + 1, now - 10];
    await seed(bucket, hits);
    expect([...(await store().peek(bucket, now, WINDOW))].sort()).toEqual(
      [...hits.filter((t) => t > now - WINDOW)].sort(),
    );
    // Asked twice: a peek that recorded anything would change its own answer.
    expect(await store().peek(bucket, now, WINDOW)).toEqual(await store().peek(bucket, now, WINDOW));
  });

  const storedCount = async (bucket: string) => {
    const rows = (await client.query(`select cardinality(hits) as n from ${TABLE} where bucket = $1`, [bucket]))
      .rows as { n: number }[];
    return Number(rows[0]?.n);
  };

  it("prunes expired entries on write, so a long-idle bucket does not accumulate", async () => {
    const bucket = freshBucket();
    await seed(bucket, Array.from({ length: 40 }, (_, i) => now - WINDOW - i * 10 - 1));
    await store().admit(bucket, now, WINDOW, LIMIT);
    expect(await storedCount(bucket)).toBe(1); // forty expired entries gone, the new one kept
  });

  it("keeps the live entries and adds one", async () => {
    const bucket = freshBucket();
    const expired = Array.from({ length: 30 }, (_, i) => now - WINDOW - i - 1);
    const liveHits = Array.from({ length: 5 }, (_, i) => now - i - 1);
    await seed(bucket, [...expired, ...liveHits]);
    await store().admit(bucket, now, WINDOW, LIMIT);
    expect(await storedCount(bucket)).toBe(liveHits.length + 1);
  });

  /**
   * A window already over the limit is REFUSED and left as it is, not trimmed down to the limit. That is
   * the right behaviour and worth pinning rather than discovering: trimming would discard the oldest
   * entries, which are exactly the ones whose expiry decides when the visitor gets back in, so a trim
   * would quietly extend their lockout. The only way to reach this state is a limit that used to be
   * higher, and the entries age out on their own. The honest cost: `used` reads above `limit` until they
   * do, so the counter would say "40 / 10" for one window after a limit is lowered.
   */
  it("refuses a window that is already over the limit without trimming it", async () => {
    const bucket = freshBucket();
    const overfull = Array.from({ length: 40 }, (_, i) => now - i * 10 - 1);
    await seed(bucket, overfull);
    const verdict = await store().admit(bucket, now, WINDOW, LIMIT);
    expect(verdict.admitted).toBe(false);
    expect(verdict.timestamps).toHaveLength(overfull.length);
    expect(await storedCount(bucket)).toBe(overfull.length);
  });

  it("refuses a null inside the window at the database, not only in the adapter", async () => {
    await expect(
      client.query(`insert into ${TABLE} (bucket, hits) values ($1, $2::bigint[])`, [freshBucket(), [now, null]]),
    ).rejects.toThrow();
  });
});

/**
 * ATOMICITY, asserted rather than cited. The migration comment claims that `insert ... on conflict do
 * update` takes a row lock, so a second writer waits and then re-evaluates against the latest committed
 * row. That is Postgres's documented behaviour, and documentation is not evidence: this runs concurrent
 * requests through the POOLED client, where each statement is its own transaction, and counts.
 *
 * Without the row lock — a row per request, or a CTE reading the pre-statement snapshot — every one of
 * these reads an empty window and every one is admitted.
 */
describe.skipIf(!live)("concurrent admission through the pooled client", () => {
  let client: Client;
  const pooled = () => neon(process.env.DATABASE_URL as string);

  beforeAll(async () => {
    client = new Client({ connectionString: process.env.DATABASE_URL_UNPOOLED });
    await client.connect();
    await runMigrations(client, "db/migrations");
    await client.query(`create table ${TABLE}_c (like chat_rate_limit including all)`);
  });

  afterAll(async () => {
    if (!client) return;
    await client.query(`drop table if exists ${TABLE}_c`);
    await client.end();
  });

  it("admits exactly the limit when 25 requests arrive at once on one bucket", async () => {
    const store = createNeonStore(pooled(), `${TABLE}_c`);
    const at = Date.now();
    const verdicts = await Promise.all(
      Array.from({ length: 25 }, () => store.admit("burst", at, WINDOW, LIMIT)),
    );
    expect(verdicts.filter((v) => v.admitted)).toHaveLength(LIMIT);
    const rows = (await client.query(`select cardinality(hits) as n from ${TABLE}_c where bucket = $1`, ["burst"]))
      .rows as { n: number }[];
    expect(Number(rows[0]?.n)).toBe(LIMIT);
  });

  it("keeps concurrent buckets independent", async () => {
    const store = createNeonStore(pooled(), `${TABLE}_c`);
    const at = Date.now();
    const verdicts = await Promise.all(
      Array.from({ length: 24 }, (_, i) => store.admit(`spread-${i % 3}`, at, WINDOW, LIMIT)),
    );
    // Three buckets, eight requests each, all under the limit of ten.
    expect(verdicts.every((v) => v.admitted)).toBe(true);
  });

  /**
   * This one uses the REAL clock, because that is what makes it end to end: `limiter.check()` takes no
   * injected `now`. So it is a race against its own window — eleven sequential round-trips to a remote
   * database must all land inside it, or the first hit ages out and the eleventh is admitted, failing on
   * `eleventh.allowed` with nothing wrong in the code.
   *
   * It ran in 4.1s alone and FAILED once on 2026-12-09 while other live tests were hitting the same free-tier
   * Neon instance concurrently; the full suite was green before and after, and this file passed three times
   * in isolation. The 60s window the rest of the file uses was the whole margin. The claim here is "ten
   * through, the eleventh refused" — not "within sixty seconds" — so the window gets an hour and the race
   * disappears. The file's own `WINDOW` is left alone: the tests around this one inject `now` and seed hits
   * relative to it, so for them 60s is arithmetic, not a deadline.
   */
  const UNRACEABLE_WINDOW = 60 * 60_000;

  it("enforces S7 end to end through the real limiter: ten through, the eleventh refused", async () => {
    const limiter = createRateLimiter({ store: createNeonStore(pooled(), `${TABLE}_c`), windowMs: UNRACEABLE_WINDOW });
    for (let i = 1; i <= RATE_LIMIT_MAX; i += 1) {
      expect((await limiter.check("203.0.113.200")).allowed, `request ${i}`).toBe(true);
    }
    const eleventh = await limiter.check("203.0.113.200");
    expect(eleventh.allowed).toBe(false);
    // Narrowed rather than asserted twice: "unavailable" carries no counter, and a store outage reaching
    // this assertion as if it were a spent window is exactly the confusion the two reasons exist to avoid.
    if (eleventh.reason !== "limit") throw new Error(`expected a spent window, got ${eleventh.reason}`);
    expect(eleventh.used).toBe(RATE_LIMIT_MAX);
    expect(eleventh.remaining).toBe(0);
  });
});
