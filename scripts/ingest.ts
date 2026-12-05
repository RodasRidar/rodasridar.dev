import { readFileSync } from "node:fs";
import { loadCorpusChunks } from "../lib/corpus/corpus.ts";
import { connectDirect } from "../lib/db/client.ts";
import { loadLocalEnv } from "../lib/db/local-env.ts";
import { ingest } from "../lib/db/ingest.ts";

loadLocalEnv();
const { chunks, errors, filesChecked } = loadCorpusChunks("content/corpus");
if (errors.length) {
  for (const e of errors) console.error(`${e.file}: ${e.message}`);
  process.exit(1);
}
// Second layer: diagnose, do not decide. Reading zero files from a directory that exists means the corpus is
// gone rather than deliberately empty, and saying so here names the cause better than a row-count error
// would. It deliberately does NOT exit: `ingest` owns that call and permits an empty corpus against an empty
// table, so exiting here would make this script stricter than the guard it fronts and would turn a harmless
// first run on a fresh database into a failure. A missing directory already throws ENOENT above.
if (filesChecked === 0) {
  console.error("warning: read 0 files from content/corpus — corpus missing or emptied, not deliberately empty");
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
