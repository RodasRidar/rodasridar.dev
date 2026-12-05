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
