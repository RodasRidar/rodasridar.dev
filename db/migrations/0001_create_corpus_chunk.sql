-- corpus_chunk: one row per chunk produced by lib/corpus/chunk.ts. Columns mirror the Chunk type.
-- The vector column is deliberately exactly 1536 wide: a wrong-sized embedding must fail loudly at
-- insert time instead of silently producing a table that cannot be HNSW-indexed (2,000-dim limit).
-- The HNSW index is NOT created here; see db/post-load/0001_hnsw.sql.
create extension if not exists vector;

create table corpus_chunk (
  id            text primary key,
  doc_id        text not null,
  source        text not null,
  doc_title     text not null,
  doc_type      text not null,
  updated       date not null,
  heading_path  text[] not null default '{}',
  ordinal       int not null,
  text          text not null,
  embed_text    text not null,
  content_hash  text not null,
  embedding     vector(1536) not null,
  embedded_at   timestamptz not null default now()
);

create index corpus_chunk_doc_id_idx on corpus_chunk (doc_id);
