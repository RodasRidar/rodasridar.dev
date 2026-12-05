import { readFileSync } from "node:fs";
import { loadCorpusChunks } from "../lib/corpus/corpus.ts";
import { connectDirect, loadLocalEnv } from "../lib/db/client.ts";
import { ingest } from "../lib/db/ingest.ts";

loadLocalEnv();
const { chunks, errors, filesChecked } = loadCorpusChunks("content/corpus");
if (errors.length) {
  for (const e of errors) console.error(`${e.file}: ${e.message}`);
  process.exit(1);
}
// Second layer, for the message and for stopping before any connection is opened. Reading zero files from a
// directory that exists means the corpus is gone, not that it is empty on purpose. A missing directory
// already throws ENOENT above, so this catches the quiet case. The guard that actually prevents the data
// loss lives in `ingest`, where it is tested offline against a fake client.
if (filesChecked === 0) {
  console.error("read 0 files from content/corpus: corpus missing or emptied, refusing to continue");
  process.exit(1);
}
const client = await connectDirect();
try {
  const s = await ingest(client, chunks, { hnswSql: readFileSync("db/post-load/0001_hnsw.sql", "utf8") });
  console.log(`files read:          ${filesChecked}`);
  console.log(`chunks found:        ${s.found}`);
  console.log(`embedded:            ${s.embedded}`);
  console.log(`skipped unchanged:   ${s.skippedUnchanged}`);
  console.log(`upserted:            ${s.upserted}`);
  console.log(`orphans deleted:     ${s.orphansDeleted}`);
  console.log(`embedding calls:     ${s.embeddingCalls} (${s.tokens} tokens, cost ${s.cost})`);
} finally {
  await client.end();
}
