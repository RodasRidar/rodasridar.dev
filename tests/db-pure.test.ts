import { describe, expect, it } from "vitest";
import { planMigrations, parseMigrationFilename } from "../lib/db/migrate.ts";
import { buildUpsert, planIngestion, safeTableName, toVectorLiteral } from "../lib/db/ingest.ts";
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
