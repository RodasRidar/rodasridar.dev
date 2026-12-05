-- Run by `pnpm ingest` AFTER the rows are loaded, never as part of the table migration.
-- Neon documents that building a vector index after loading the initial data is faster than maintaining
-- it row by row. Do not "tidy" this into db/migrations: that would build the index on an empty table.
-- Idempotent, so every ingestion run may execute it.
create index if not exists corpus_chunk_embedding_hnsw_idx
  on corpus_chunk using hnsw (embedding vector_cosine_ops);
