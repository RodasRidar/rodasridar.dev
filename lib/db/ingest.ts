import type { Client } from "@neondatabase/serverless";
import type { Chunk } from "../corpus/chunk.ts";
import { assertEmbedding, EMBEDDING_DIMENSIONS, embedTexts, type EmbedOptions } from "../corpus/embed.ts";

export type IngestionPlan = { toEmbed: Chunk[]; unchanged: string[]; orphans: string[] };

/**
 * Compares the corpus with what the database holds. `existing` maps chunk id -> content_hash.
 * Orphans are rows whose id no longer exists in the corpus: renaming a heading changes a chunk id, and the
 * old row would otherwise survive and keep answering with text that no file contains any more.
 */
export function planIngestion(chunks: readonly Chunk[], existing: ReadonlyMap<string, string>): IngestionPlan {
  const ids = new Set(chunks.map((c) => c.id));
  return {
    toEmbed: chunks.filter((c) => existing.get(c.id) !== c.hash),
    unchanged: chunks.filter((c) => existing.get(c.id) === c.hash).map((c) => c.id),
    orphans: [...existing.keys()].filter((id) => !ids.has(id)),
  };
}

export function safeTableName(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`unsafe table name "${name}"`);
  return name;
}

export function toVectorLiteral(vector: readonly number[]): string {
  return `[${vector.join(",")}]`;
}

export function buildUpsert(table: string, chunk: Chunk, vector: readonly number[]): { text: string; values: unknown[] } {
  if (vector.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(`refusing to write a vector of length ${vector.length}, expected ${EMBEDDING_DIMENSIONS}`);
  }
  const t = safeTableName(table);
  return {
    text: `insert into ${t} (id, doc_id, source, doc_title, doc_type, heading_path, ordinal, text, embed_text, content_hash, embedding, updated)
values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::vector, $12::date)
on conflict (id) do update set
  doc_id = excluded.doc_id, source = excluded.source, doc_title = excluded.doc_title, doc_type = excluded.doc_type,
  heading_path = excluded.heading_path, ordinal = excluded.ordinal, text = excluded.text,
  embed_text = excluded.embed_text, content_hash = excluded.content_hash, embedding = excluded.embedding,
  updated = excluded.updated, embedded_at = now()`,
    values: [chunk.id, chunk.docId, chunk.source, chunk.docTitle, chunk.docType, chunk.headingPath, chunk.ordinal,
      chunk.text, chunk.embedText, chunk.hash, toVectorLiteral(vector), chunk.updated],
  };
}

export type IngestSummary = {
  found: number; embedded: number; skippedUnchanged: number; upserted: number; orphansDeleted: number;
  embeddingCalls: number; tokens: number; cost: number;
};

export async function ingest(client: Client, chunks: readonly Chunk[], options: {
  table?: string; embed?: EmbedOptions; hnswSql?: string; allowEmptyCorpus?: boolean;
} = {}): Promise<IngestSummary> {
  const table = safeTableName(options.table ?? "corpus_chunk");
  const rows = (await client.query(`select id, content_hash from ${table}`)).rows as { id: string; content_hash: string }[];

  // An empty corpus makes every stored row an orphan, and orphans are deleted. Measured, not assumed:
  // `planIngestion([], <5 stored rows>)` returns 5 orphans. A *missing* corpus directory is already loud,
  // since `loadCorpusChunks` throws ENOENT on scandir; the silent path is a directory that still exists but
  // holds no corpus files, where it returns no chunks and no errors, so every embedded row is destroyed with
  // nothing reported and recovery costs a full re-embed. Emptying the table is a deliberate act, so it needs
  // a deliberate flag. No percentage threshold is imposed on partial shrinkage: picking one would invent a
  // policy nobody chose, and the empty case is the one that is proven.
  if (chunks.length === 0 && rows.length > 0 && !options.allowEmptyCorpus) {
    throw new Error(
      `refusing to ingest an empty corpus while ${rows.length} rows are stored in ${table}: every row would be ` +
        `treated as an orphan and deleted. An empty corpus is not an instruction to empty the table — check the ` +
        `working directory and the corpus path. Pass allowEmptyCorpus to do this on purpose.`,
    );
  }

  const plan = planIngestion(chunks, new Map(rows.map((r) => [r.id, r.content_hash])));

  const embedded = plan.toEmbed.length
    ? await embedTexts(plan.toEmbed.map((c) => c.embedText), options.embed)
    : { vectors: [], calls: 0, tokens: 0, cost: 0 };

  await client.query("begin");
  try {
    for (const [i, chunk] of plan.toEmbed.entries()) {
      const vector = embedded.vectors[i]!;
      assertEmbedding(vector);
      const { text, values } = buildUpsert(table, chunk, vector);
      await client.query(text, values);
    }
    if (plan.orphans.length) await client.query(`delete from ${table} where id = any($1::text[])`, [plan.orphans]);
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  }
  // The HNSW index is created AFTER data is loaded (see db/post-load/0001_hnsw.sql). Idempotent.
  if (options.hnswSql) await client.query(options.hnswSql);

  return {
    found: chunks.length, embedded: plan.toEmbed.length, skippedUnchanged: plan.unchanged.length,
    upserted: plan.toEmbed.length, orphansDeleted: plan.orphans.length,
    embeddingCalls: embedded.calls, tokens: embedded.tokens, cost: embedded.cost,
  };
}
