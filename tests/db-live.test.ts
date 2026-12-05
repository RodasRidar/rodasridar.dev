import { mkdtempSync, cpSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@neondatabase/serverless";
import { loadLocalEnv } from "../lib/db/client.ts";
import { runMigrations } from "../lib/db/migrate.ts";
import { ingest, toVectorLiteral } from "../lib/db/ingest.ts";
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
