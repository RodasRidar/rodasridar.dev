import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { chunkDocument, type Chunk, type ChunkOptions } from "./chunk.ts";
import { listCorpusFiles } from "./lint.ts";
import { parseCorpusDocument } from "./parse.ts";

export type CorpusError = { file: string; message: string };

export type CorpusChunks = {
  filesChecked: number;
  chunks: Chunk[];
  errors: CorpusError[];
};

/**
 * Single entry point for everything downstream (ingestion, retrieval tests): read every corpus file,
 * parse, chunk. A file that fails to parse is reported in `errors` and skipped; the rest still chunk.
 * A chunk id used twice is reported and only the first occurrence is kept, so a caller can never
 * upsert two rows under one id by accident.
 */
export function loadCorpusChunks(root: string, options?: Partial<ChunkOptions>): CorpusChunks {
  const files = listCorpusFiles(root);
  const chunks: Chunk[] = [];
  const errors: CorpusError[] = [];
  const owners = new Map<string, string>();

  for (const file of files) {
    const shown = relative(root, file);
    const parsed = parseCorpusDocument(shown, readFileSync(file, "utf8"));
    if (!parsed.ok) {
      for (const error of parsed.errors) errors.push({ file: shown, message: `${error.field}: ${error.message}` });
      continue;
    }
    for (const chunk of chunkDocument(parsed, options)) {
      const owner = owners.get(chunk.id);
      if (owner !== undefined) {
        errors.push({ file: shown, message: `duplicate chunk id "${chunk.id}" (first produced by ${owner})` });
        continue;
      }
      owners.set(chunk.id, shown);
      chunks.push(chunk);
    }
  }
  return { filesChecked: files.length, chunks, errors };
}
