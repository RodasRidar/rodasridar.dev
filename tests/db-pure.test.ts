import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { planMigrations, parseMigrationFilename } from "../lib/db/migrate.ts";
import { buildUpsert, ingest, planIngestion, safeTableName, toVectorLiteral } from "../lib/db/ingest.ts";
import { assertEmbedding, EMBEDDING_DIMENSIONS, embedTexts } from "../lib/corpus/embed.ts";
import type { Chunk } from "../lib/corpus/chunk.ts";

const chunk = (id: string, hash = "h-" + id): Chunk => ({
  id, docId: id.split("#")[0]!, source: "a.md", docTitle: "Title", docType: "project", updated: "2026-12-03",
  headingPath: ["A", "B"], ordinal: 0, text: "body", embedText: "Title\nA > B\nbody", hash, words: 1,
});

describe("migration planning", () => {
  it("parses and orders by numeric version, not lexically", () => {
    expect(parseMigrationFilename("0002_add_x.sql")).toEqual({ version: 2, name: "0002_add_x" });
    expect(parseMigrationFilename("readme.md")).toBeNull();
    const plan = planMigrations(["0010_c.sql", "0002_b.sql", "0001_a.sql"], new Set());
    expect(plan.pending.map((m) => m.name)).toEqual(["0001_a", "0002_b", "0010_c"]);
  });
  it("reports applied versus skipped", () => {
    const plan = planMigrations(["0001_a.sql", "0002_b.sql"], new Set(["0001_a"]));
    expect(plan.skipped.map((m) => m.name)).toEqual(["0001_a"]);
    expect(plan.pending.map((m) => m.name)).toEqual(["0002_b"]);
  });
  it("rejects duplicate versions", () => {
    expect(() => planMigrations(["0001_a.sql", "0001_b.sql"], new Set())).toThrow(/duplicate/i);
  });
});

describe("ingestion planning", () => {
  it("embeds only new or changed chunks, skips unchanged, selects orphans", () => {
    const corpus = [chunk("a#_intro"), chunk("b#_intro", "new-hash"), chunk("c#_intro")];
    const existing = new Map([["a#_intro", "h-a#_intro"], ["b#_intro", "old-hash"], ["gone#_intro", "x"]]);
    const plan = planIngestion(corpus, existing);
    expect(plan.toEmbed.map((c) => c.id)).toEqual(["b#_intro", "c#_intro"]);
    expect(plan.unchanged).toEqual(["a#_intro"]);
    expect(plan.orphans).toEqual(["gone#_intro"]);
  });
});

describe("upsert builder", () => {
  it("builds a parameterised upsert keyed on id", () => {
    const vec = Array.from({ length: EMBEDDING_DIMENSIONS }, () => 0);
    const { text, values } = buildUpsert("corpus_chunk", chunk("a#_intro"), vec);
    expect(text).toMatch(/insert into corpus_chunk/i);
    expect(text).toMatch(/on conflict \(id\) do update/i);
    expect(text).toMatch(/\$11::vector/);
    expect(values).toHaveLength(12);
    expect(values[0]).toBe("a#_intro");
    expect(values[5]).toEqual(["A", "B"]);
    expect(values[10]).toBe(toVectorLiteral(vec));
  });
  it("rejects a vector of the wrong length before building SQL", () => {
    expect(() => buildUpsert("corpus_chunk", chunk("a#_intro"), [0.1, 0.2])).toThrow(/1536/);
  });
  it("rejects unsafe table names", () => {
    expect(() => safeTableName("x; drop table y")).toThrow();
  });
});

describe("embedding validation", () => {
  it("states the measured length in the failure message", () => {
    expect(() => assertEmbedding(new Array(3072).fill(0.01))).toThrow(/3072/);
  });
  it("rejects a vector that is not unit length", () => {
    expect(() => assertEmbedding(new Array(1536).fill(0.1))).toThrow(/norm/i);
  });

  // Trip wire for NORM_TOLERANCE. Real vectors from `text-embedding-3-large` at `dimensions: 1536` are
  // NOT exactly unit length. Measured against the live corpus on 2026-12-04, over the five stored rows:
  // 0.999705 .. 1.000329, so up to 3.3e-4 off unity. That deviation is far larger than float32 noise and
  // is why NORM_TOLERANCE is 1e-3 rather than something that merely looks stricter. Tightening it to 1e-6
  // would reject vectors that are correct, and the reason would be gone. This test fails if the tolerance
  // stops covering the measured band, and it still fails if the check stops rejecting a real deviation.
  it("tolerates the normalisation error real vectors carry, and no more", () => {
    const withNorm = (norm: number) => {
      const v = new Array(1536).fill(0);
      v[0] = norm;
      return v;
    };
    expect(() => assertEmbedding(withNorm(0.999705))).not.toThrow();
    expect(() => assertEmbedding(withNorm(1.000329))).not.toThrow();
    expect(() => assertEmbedding(withNorm(1.01))).toThrow(/norm/i);
    expect(() => assertEmbedding(withNorm(0.99))).toThrow(/norm/i);
  });
  it("sends dimensions and require_parameters, and returns vectors in input order", async () => {
    let body: Record<string, unknown> = {};
    const unit = (i: number) => { const v = new Array(1536).fill(0); v[i] = 1; return v; };
    const fakeFetch = (async (_u: string, init: RequestInit) => {
      body = JSON.parse(init.body as string);
      return new Response(JSON.stringify({ data: [{ index: 1, embedding: unit(1) }, { index: 0, embedding: unit(0) }], usage: { cost: 0.5, total_tokens: 4 } }), { status: 200 });
    }) as unknown as typeof fetch;
    const out = await embedTexts(["a", "b"], { apiKey: "k", fetchImpl: fakeFetch });
    expect(body.dimensions).toBe(1536);
    expect(body.provider).toEqual({ require_parameters: true });
    expect(body.model).toBe("openai/text-embedding-3-large");
    expect(out.vectors[0]![0]).toBe(1);
    expect(out.vectors[1]![1]).toBe(1);
    expect(out.calls).toBe(1);
  });
  it("never leaks the key in an HTTP error", async () => {
    const fakeFetch = (async () => new Response("bad key SECRET123", { status: 401 })) as unknown as typeof fetch;
    await expect(embedTexts(["a"], { apiKey: "SECRET123", fetchImpl: fakeFetch })).rejects.toThrow(/HTTP 401 bad key \[redacted\]/);
  });
});

// `ingest` was only ever exercised against the live database, so the orphan-deletion path had no offline
// coverage at all. These tests use a recording fake client: they prove the guard without a network call and
// without a row of real data at stake.
describe("empty-corpus guard", () => {
  const fakeClient = (storedIds: readonly string[]) => {
    const queries: { text: string; values?: unknown[] }[] = [];
    const client = {
      query: async (text: string, values?: unknown[]) => {
        queries.push({ text, values });
        if (/^select id, content_hash/.test(text)) {
          return { rows: storedIds.map((id) => ({ id, content_hash: "h-" + id })) };
        }
        return { rows: [] };
      },
    };
    return { client, queries };
  };
  const deletes = (queries: { text: string }[]) => queries.filter((q) => /^delete from/.test(q.text));

  it("refuses an empty corpus while rows are stored, and issues no delete", async () => {
    const { client, queries } = fakeClient(["a#_intro", "b#_intro"]);
    await expect(ingest(client as never, [])).rejects.toThrow(/empty corpus/i);
    expect(deletes(queries)).toEqual([]);
  });

  it("names how many rows it refused to destroy", async () => {
    const { client } = fakeClient(["a#_intro", "b#_intro", "c#_intro"]);
    await expect(ingest(client as never, [])).rejects.toThrow(/3 row/);
  });

  it("allows an empty corpus on an empty table, which deletes nothing", async () => {
    const { client, queries } = fakeClient([]);
    const s = await ingest(client as never, []);
    expect(s.orphansDeleted).toBe(0);
    expect(deletes(queries)).toEqual([]);
  });

  // `offline` makes the no-network claim an assertion instead of a coincidence. Without it, this test stays
  // offline only because the fake client's `"h-" + id` happens to equal the `chunk()` helper's default hash.
  // Break either convention and the chunk lands in `toEmbed`: under vitest, which does not load `.env.local`,
  // that surfaces as a confusing `OPENROUTER_API_KEY is not set`, and on a machine with the key exported it
  // becomes a real billed call. The dummy key below is not a credential; it exists so the throwing
  // `fetchImpl` is what fires, which is what proves no request leaves the process.
  const offline = {
    embed: {
      apiKey: "not-a-credential-test-only",
      fetchImpl: (async () => { throw new Error("no network in a pure test"); }) as never,
    },
  };

  it("still deletes a genuine orphan when the corpus is not empty, without embedding", async () => {
    const { client, queries } = fakeClient(["a#_intro", "gone#_intro"]);
    const s = await ingest(client as never, [chunk("a#_intro")], offline);
    expect(s.orphansDeleted).toBe(1);
    expect(s.embedded).toBe(0);
    expect(s.embeddingCalls).toBe(0);
    expect(deletes(queries)).toHaveLength(1);
    expect(deletes(queries)[0]!.text).toMatch(/delete from corpus_chunk/);
  });

  it("would reach the network if a chunk needed embedding, which is why offline is asserted above", async () => {
    const { client } = fakeClient([]);
    await expect(ingest(client as never, [chunk("new#_intro")], offline)).rejects.toThrow(/no network/);
  });

  // The escape hatch must exist and must be explicit: emptying the table on purpose is a deliberate act,
  // not something an ingestion run should ever do by accident.
  it("deletes everything only when the caller says so explicitly", async () => {
    const { client, queries } = fakeClient(["a#_intro", "b#_intro"]);
    const s = await ingest(client as never, [], { allowEmptyCorpus: true });
    expect(s.orphansDeleted).toBe(2);
    expect(deletes(queries)).toHaveLength(1);
  });
});

// Trip wire for the Turbopack build. `lib/db/client.ts` is in the module graph of the chat route, and
// Turbopack fails the trace when it finds a filesystem call on a non-literal path there: "Static analysis
// determined that this filesystem access causes the whole project to be traced and included in the output."
// That would ship every source file and the public folder as server code. `loadLocalEnv` was moved to
// `lib/db/local-env.ts` for that reason; this fails if it, or any other filesystem import, comes back.
describe("the runtime db client stays filesystem-free", () => {
  it("imports no node filesystem module", () => {
    const source = readFileSync("lib/db/client.ts", "utf8");
    expect(source).not.toMatch(/from "node:fs/);
    expect(source).not.toMatch(/loadEnvFile|existsSync|readFileSync/);
  });
});
