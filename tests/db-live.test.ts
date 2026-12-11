import { mkdtempSync, cpSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@neondatabase/serverless";
import { loadLocalEnv } from "../lib/db/local-env.ts";
import { runMigrations } from "../lib/db/migrate.ts";
import { ingest, toVectorLiteral } from "../lib/db/ingest.ts";
import { attributionIds, retrieve } from "../lib/db/retrieve.ts";
import { embedTexts, l2Norm, EMBEDDING_DIMENSIONS } from "../lib/corpus/embed.ts";
import { loadCorpusChunks } from "../lib/corpus/corpus.ts";
import { listCorpusFiles } from "../lib/corpus/lint.ts";

loadLocalEnv();
const live = Boolean(process.env.DATABASE_URL_UNPOOLED && process.env.OPENROUTER_API_KEY);
if (!live) console.warn("[db-live] SKIPPED: DATABASE_URL_UNPOOLED and/or OPENROUTER_API_KEY not set");

const TABLE = `corpus_chunk_test_${Math.random().toString(36).slice(2, 10)}`;
const hnsw = readFileSync("db/post-load/0001_hnsw.sql", "utf8")
  .replaceAll("corpus_chunk_embedding_hnsw_idx", `${TABLE}_hnsw_idx`)
  .replaceAll("corpus_chunk ", `${TABLE} `);

describe.skipIf(!live)("live database and embedding provider", () => {
  let client: Client;
  let root: string;
  beforeAll(async () => {
    client = new Client({ connectionString: process.env.DATABASE_URL_UNPOOLED });
    await client.connect();
    await runMigrations(client, "db/migrations"); // the scratch table clones the real schema
    await client.query(`create table ${TABLE} (like corpus_chunk including all)`);
    root = mkdtempSync(join(tmpdir(), "corpus-live-"));
    cpSync("content/corpus", root, { recursive: true });
  });
  afterAll(async () => {
    if (!client) return;
    await client.query(`drop table if exists ${TABLE}`);
    await client.end();
  });

  const load = () => loadCorpusChunks(root).chunks;
  const count = async () => Number((await client.query(`select count(*) from ${TABLE}`)).rows[0].count);

  it("migrating twice applies nothing the second time", async () => {
    await runMigrations(client, "db/migrations");
    const second = await runMigrations(client, "db/migrations");
    expect(second.pending).toEqual([]);
    expect(second.skipped.length).toBeGreaterThan(0);
  });

  it("embedding is 1536 long with an L2 norm of ~1.0", async () => {
    const { vectors } = await embedTexts(["Richard builds retrieval pipelines."]);
    expect(vectors[0]!.length, `measured length ${vectors[0]!.length}`).toBe(EMBEDDING_DIMENSIONS);
    expect(l2Norm(vectors[0]!)).toBeCloseTo(1, 3);
  }, 30_000);

  it("ingest twice: same rows, zero embedding calls the second time", async () => {
    const first = await ingest(client, load(), { table: TABLE, hnswSql: hnsw });
    expect(first.embedded).toBe(first.found);
    const rows1 = (await client.query(`select id, content_hash from ${TABLE} order by id`)).rows;
    const second = await ingest(client, load(), { table: TABLE, hnswSql: hnsw });
    expect(second.embeddingCalls).toBe(0);
    expect(second.embedded).toBe(0);
    expect(second.skippedUnchanged).toBe(first.found);
    const rows2 = (await client.query(`select id, content_hash from ${TABLE} order by id`)).rows;
    expect(rows2).toEqual(rows1);
    expect(new Set(rows2.map((r) => r.id)).size).toBe(rows2.length);
  }, 60_000);

  it("editing one file changes exactly one row's hash and embedding", async () => {
    const before = (await client.query(`select id, content_hash, embedding::text as e from ${TABLE}`)).rows;
    const file = listCorpusFiles(root)[0]!;
    writeFileSync(file, readFileSync(file, "utf8") + "\nAn added sentence about vector search latency.\n");
    const s = await ingest(client, load(), { table: TABLE, hnswSql: hnsw });
    expect(s.embedded).toBe(1);
    const after = (await client.query(`select id, content_hash, embedding::text as e from ${TABLE}`)).rows;
    const changed = after.filter((a) => {
      const b = before.find((r) => r.id === a.id)!;
      return b.content_hash !== a.content_hash && b.e !== a.e;
    });
    expect(changed).toHaveLength(1);
    expect(after.length).toBe(before.length);
  }, 60_000);

  it("deletes an orphan row on the next ingestion", async () => {
    const vec = toVectorLiteral(new Array(1536).fill(0).map((_, i) => (i === 0 ? 1 : 0)));
    await client.query(
      `insert into ${TABLE} (id, doc_id, source, doc_title, doc_type, updated, ordinal, text, embed_text, content_hash, embedding)
       values ('ghost#_intro','ghost','g.md','G','faq','2026-01-01',0,'t','t','h',$1::vector)`, [vec]);
    const before = await count();
    const s = await ingest(client, load(), { table: TABLE });
    expect(s.orphansDeleted).toBe(1);
    expect(await count()).toBe(before - 1);
  }, 30_000);

  // T5 / S3 acceptance: "a known question returns the expected chunk ids".
  // T5 / S9 acceptance: "the same question in EN and ES retrieves the same chunk ids".
  // Honest limitation: the seed corpus holds five chunks, one per document, so any topK >= 5 returns all of
  // them and "same ids" would be trivially true. These assert the TOP-1 instead, which is the only part of
  // the ranking that a five-chunk corpus can actually evidence. They prove the plumbing and that an English
  // corpus is reachable from Spanish; they do not prove ranking quality at corpus scale.
  describe("retrieval", () => {
    const ask = (q: string, topK = 1) => retrieve(client, q, { table: TABLE, topK });

    it("ranks the expected document first for a known English question", async () => {
      const got = await ask("Which years did he work in the banking sector?");
      // The document is what this proves. The top chunk used to be `experience#_intro`; once the intro gained a
      // one-line-per-role timeline (2026-12-11) the question about banking years lands on the Globant bank
      // role chunk, which answers it just as well and belongs to the same document.
      expect(attributionIds(got)).toEqual([expect.stringMatching(/^experience#/)]);
      expect(got[0]!.source).toBe("experience/experience.md");
      expect(got[0]!.similarity).toBeGreaterThan(0);
    }, 30_000);

    it("reaches the English corpus from a Spanish question, same top-1", async () => {
      const en = await ask("Which years did he work in the banking sector?");
      const es = await ask("¿En qué años trabajó en el sector bancario?");
      expect(attributionIds(es)).toEqual(attributionIds(en));
    }, 30_000);

    it("ranks the forecasting project first in both languages, with no shared proper noun in the question", async () => {
      const en = await ask("Which project forecasts time series?");
      const es = await ask("¿Qué proyecto hace pronósticos de series temporales?");
      expect(attributionIds(en)).toEqual(["4castly#_intro"]);
      expect(attributionIds(es)).toEqual(["4castly#_intro"]);
    }, 30_000);

    it("returns at most topK rows, ordered by ascending distance", async () => {
      const got = await retrieve(client, "artificial intelligence engineering", { table: TABLE, topK: 3 });
      expect(got.length).toBeLessThanOrEqual(3);
      const distances = got.map((r) => r.distance);
      expect([...distances].sort((a, b) => a - b)).toEqual(distances);
      // Recorded for T8, which has to choose a relevance floor on evidence rather than on a guessed number.
      console.log("[retrieval] distances:", got.map((r) => `${r.id}=${r.distance.toFixed(4)}`).join(" "));
    }, 30_000);
  });

  it("a cosine-ordered query is served by the HNSW index", async () => {
    const vec = toVectorLiteral(new Array(1536).fill(0).map((_, i) => (i === 0 ? 1 : 0)));
    await client.query("begin");
    // A handful of rows makes a seq scan cheaper; disabling it proves the index is usable and ordered by.
    await client.query("set local enable_seqscan = off");
    const plan = (await client.query(`explain select id from ${TABLE} order by embedding <=> $1::vector limit 3`, [vec]))
      .rows.map((r) => r["QUERY PLAN"]).join("\n");
    await client.query("commit");
    expect(plan).toMatch(/Index Scan using .*hnsw/);
  });
});
