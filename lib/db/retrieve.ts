/**
 * Similarity retrieval over the corpus (S3, T5).
 *
 * Split so that everything except the network and the database is a pure function: the SQL text, the row
 * mapping and the attribution list are testable offline, and only `retrieve` needs a provider and a client.
 */
import { assertEmbedding, embedTexts, type EmbedOptions } from "../corpus/embed.ts";
import { safeTableName, toVectorLiteral } from "./ingest.ts";

/** One retrieved chunk, carrying what the attribution badge of S3 needs alongside the text. */
export type Retrieved = {
  id: string;
  docId: string;
  source: string;
  docTitle: string;
  docType: string;
  updated: string;
  headingPath: string[];
  /** FOR DISPLAY and for grounding: the chunk body, never `embedText`. */
  text: string;
  /** pgvector cosine distance: 0 identical, 1 orthogonal, 2 opposite. */
  distance: number;
  /** `1 - distance`, so call sites can read relevance without remembering the direction. */
  similarity: number;
};

export const RETRIEVE_DEFAULTS = { topK: 5 } as const;

/**
 * `getDb().query()` (pooled HTTP) resolves to a plain array of rows; `Client.query()` (direct WebSocket)
 * resolves to `{ rows }`. Both are used in this repository — the pooled client at runtime, the direct one in
 * the live tests and migrations — so the difference is normalised in one place and an unrecognised shape
 * throws instead of being read as "no results", which would look exactly like a corpus that matched nothing.
 */
export function rowsOf(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result as Record<string, unknown>[];
  if (result && typeof result === "object" && Array.isArray((result as { rows?: unknown }).rows)) {
    return (result as { rows: Record<string, unknown>[] }).rows;
  }
  throw new Error(`unrecognised query result shape: ${result === null ? "null" : typeof result}`);
}

/**
 * The cosine operator is applied directly to the column in ORDER BY, which is what lets the HNSW index serve
 * the ordering. Wrapping it in any expression silently demotes retrieval to a sequential scan: the answers
 * stay correct and nothing reports the change, which is why the shape of this clause is pinned by a test.
 */
export function buildRetrieveSql(table: string): string {
  const t = safeTableName(table);
  return `select id, doc_id, source, doc_title, doc_type, updated, heading_path, text,
       embedding <=> $1::vector as distance
  from ${t}
 order by embedding <=> $1::vector
 limit $2`;
}

export function toRetrieved(rows: readonly Record<string, unknown>[]): Retrieved[] {
  return rows.map((r) => {
    const distance = Number(r.distance);
    return {
      id: String(r.id),
      docId: String(r.doc_id),
      source: String(r.source),
      docTitle: String(r.doc_title),
      docType: String(r.doc_type),
      updated: String(r.updated instanceof Date ? r.updated.toISOString().slice(0, 10) : r.updated),
      headingPath: Array.isArray(r.heading_path) ? (r.heading_path as string[]) : [],
      text: String(r.text),
      distance,
      similarity: 1 - distance,
    };
  });
}

/** S3: "every answer records which chunks were retrieved". Rank order is the database's, never re-sorted. */
export function attributionIds(results: readonly Retrieved[]): string[] {
  return results.map((r) => r.id);
}

/** Anything with a parameterised `query`: the pooled HTTP client, the direct client, or a test double. */
export type QueryRunner = { query: (text: string, params: unknown[]) => Promise<unknown> };

export type RetrieveOptions = { topK?: number; table?: string; embed?: EmbedOptions };

export async function retrieve(
  runner: QueryRunner,
  query: string,
  options: RetrieveOptions = {},
): Promise<Retrieved[]> {
  const topK = options.topK ?? RETRIEVE_DEFAULTS.topK;
  if (!Number.isInteger(topK) || topK < 1) {
    throw new Error(`topK must be a positive integer, received ${topK}`);
  }
  // Checked before embedding rather than after: a blank query is a caller bug, and paying a provider call to
  // discover that is both slower and billable. No upper bound is imposed on topK; how many chunks fit in a
  // prompt is the chat route's budget to set, with its own model and context in view.
  if (query.trim() === "") throw new Error("refusing to retrieve for an empty query");

  const { vectors } = await embedTexts([query.trim()], options.embed);
  const vector = vectors[0];
  if (!vector) throw new Error("embedding provider returned no vector for the query");
  // The query vector gets the same guarantee as the stored ones. A wrong-width or un-normalised query vector
  // does not fail a read the way it fails an insert: it would simply rank wrongly, in silence.
  assertEmbedding(vector);

  const sql = buildRetrieveSql(options.table ?? "corpus_chunk");
  return toRetrieved(rowsOf(await runner.query(sql, [toVectorLiteral(vector), topK])));
}
