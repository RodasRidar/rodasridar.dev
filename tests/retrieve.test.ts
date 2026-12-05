import { describe, expect, it } from "vitest";
import {
  attributionIds,
  buildRetrieveSql,
  retrieve,
  RETRIEVE_DEFAULTS,
  rowsOf,
  toRetrieved,
} from "../lib/db/retrieve.ts";
import { EMBEDDING_DIMENSIONS } from "../lib/corpus/embed.ts";

const unit = (): number[] => {
  const v = new Array(EMBEDDING_DIMENSIONS).fill(0);
  v[0] = 1;
  return v;
};

/** An embedding provider that answers one unit vector without leaving the process. */
const fakeEmbed = () => ({
  apiKey: "not-a-credential-test-only",
  fetchImpl: (async () =>
    new Response(JSON.stringify({ data: [{ index: 0, embedding: unit() }], usage: { total_tokens: 3 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as never,
});

const row = (id: string, distance: number) => ({
  id,
  doc_id: id.split("#")[0],
  source: "projects/4castly.md",
  doc_title: "4Castly",
  doc_type: "project",
  updated: "2026-12-03",
  heading_path: ["Architecture"],
  text: "body",
  distance,
});

describe("result-shape normalisation", () => {
  // Measured, not assumed: `getDb().query()` (pooled HTTP) returns a plain array of rows, while
  // `Client.query()` (direct WebSocket) returns `{ rows }`. Retrieval runs on the pooled client but the live
  // tests use the direct one, so a function written against either shape alone breaks silently on the other.
  it("accepts the pooled HTTP array shape", () => {
    expect(rowsOf([row("a#_intro", 0.1)])).toHaveLength(1);
  });
  it("accepts the direct-client { rows } shape", () => {
    expect(rowsOf({ rows: [row("a#_intro", 0.1)] })).toHaveLength(1);
  });
  it("treats an empty result as no rows, in either shape", () => {
    expect(rowsOf([])).toEqual([]);
    expect(rowsOf({ rows: [] })).toEqual([]);
  });
  it("refuses a shape it does not recognise instead of silently returning nothing", () => {
    expect(() => rowsOf({ data: [] })).toThrow(/shape/i);
    expect(() => rowsOf(null)).toThrow(/shape/i);
  });
});

describe("retrieval SQL", () => {
  // The ORDER BY must apply the cosine operator directly to the column. Wrap it in an expression and the
  // HNSW index stops being used: answers stay correct, retrieval silently becomes a sequential scan.
  it("orders by the cosine operator on the column, so HNSW can serve it", () => {
    const sql = buildRetrieveSql("corpus_chunk");
    expect(sql).toMatch(/order by\s+embedding <=> \$1::vector/i);
    expect(sql).toMatch(/limit \$2/i);
  });
  it("selects the columns the attribution badge needs", () => {
    const sql = buildRetrieveSql("corpus_chunk");
    for (const col of ["id", "doc_id", "source", "doc_title", "heading_path", "text"]) {
      expect(sql).toContain(col);
    }
  });
  it("rejects an unsafe table name", () => {
    expect(() => buildRetrieveSql("x; drop table y")).toThrow();
  });
});

describe("row mapping", () => {
  it("maps snake_case columns and derives similarity from distance", () => {
    const [r] = toRetrieved([row("4castly#_intro", 0.25)]);
    expect(r!.id).toBe("4castly#_intro");
    expect(r!.docId).toBe("4castly");
    expect(r!.source).toBe("projects/4castly.md");
    expect(r!.docTitle).toBe("4Castly");
    expect(r!.headingPath).toEqual(["Architecture"]);
    expect(r!.distance).toBeCloseTo(0.25, 10);
    expect(r!.similarity).toBeCloseTo(0.75, 10);
  });
  it("keeps the database ordering rather than re-sorting", () => {
    const got = toRetrieved([row("b#_intro", 0.1), row("a#_intro", 0.4)]);
    expect(got.map((r) => r.id)).toEqual(["b#_intro", "a#_intro"]);
  });
  it("reports which chunks grounded the answer, in rank order", () => {
    expect(attributionIds(toRetrieved([row("b#_intro", 0.1), row("a#_intro", 0.4)]))).toEqual([
      "b#_intro",
      "a#_intro",
    ]);
  });
});

describe("retrieve", () => {
  const runner = (rows: unknown) => {
    const calls: { text: string; params: unknown[] }[] = [];
    return { calls, query: async (text: string, params: unknown[]) => { calls.push({ text, params }); return rows; } };
  };

  it("returns top-k rows with attribution and passes the limit as a parameter", async () => {
    const r = runner([row("4castly#_intro", 0.2)]);
    const got = await retrieve(r as never, "what is 4castly", { topK: 3, embed: fakeEmbed() });
    expect(got.map((x) => x.id)).toEqual(["4castly#_intro"]);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]!.params[1]).toBe(3);
  });

  it("defaults to the documented top-k", async () => {
    const r = runner([]);
    await retrieve(r as never, "anything", { embed: fakeEmbed() });
    expect(r.calls[0]!.params[1]).toBe(RETRIEVE_DEFAULTS.topK);
  });

  it("sends the query embedding as a vector literal of the right width", async () => {
    const r = runner([]);
    await retrieve(r as never, "anything", { embed: fakeEmbed() });
    const literal = r.calls[0]!.params[0] as string;
    expect(literal.startsWith("[")).toBe(true);
    expect(literal.slice(1, -1).split(",")).toHaveLength(EMBEDDING_DIMENSIONS);
  });

  // The query vector gets the same guarantee as the stored ones. A 3,072-wide or un-normalised query would
  // not error against a vector(1536) column in a read, it would just rank wrongly and report nothing.
  it("refuses a query embedding of the wrong width before touching the database", async () => {
    const r = runner([]);
    const wrong = {
      apiKey: "not-a-credential-test-only",
      fetchImpl: (async () =>
        new Response(JSON.stringify({ data: [{ index: 0, embedding: new Array(3072).fill(0.01) }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as never,
    };
    await expect(retrieve(r as never, "anything", { embed: wrong })).rejects.toThrow(/3072/);
    expect(r.calls).toEqual([]);
  });

  it("refuses a blank query instead of paying for an embedding of nothing", async () => {
    const r = runner([]);
    await expect(retrieve(r as never, "   ", { embed: fakeEmbed() })).rejects.toThrow(/empty|blank/i);
    expect(r.calls).toEqual([]);
  });

  it("refuses a top-k that is not a positive integer", async () => {
    const r = runner([]);
    await expect(retrieve(r as never, "q", { topK: 0, embed: fakeEmbed() })).rejects.toThrow(/topK/);
    await expect(retrieve(r as never, "q", { topK: 2.5, embed: fakeEmbed() })).rejects.toThrow(/topK/);
    expect(r.calls).toEqual([]);
  });
});
