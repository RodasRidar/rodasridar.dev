import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseCorpusDocument } from "../lib/corpus/parse.ts";
import { chunkDocument, CHUNK_DEFAULTS, type Chunk, type ChunkOptions } from "../lib/corpus/chunk.ts";
import { contentHash, normalizeForHash } from "../lib/corpus/hash.ts";
import { loadCorpusChunks } from "../lib/corpus/corpus.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const corpusRoot = join(repoRoot, "content", "corpus");

function chunkText(body: string, options?: Partial<ChunkOptions>, meta: { id?: string; title?: string } = {}): Chunk[] {
  const raw = `---\nid: ${meta.id ?? "sample-doc"}\ntitle: ${meta.title ?? "Sample Doc"}\ntype: project\nlang: en\nupdated: 2026-12-03\n---\n${body}`;
  const parsed = parseCorpusDocument("projects/sample-doc.md", raw);
  if (!parsed.ok) throw new Error(`fixture failed to parse: ${JSON.stringify(parsed.errors)}`);
  return chunkDocument(parsed, options);
}

/** A 10-word sentence ending in a period, unique per n. */
const sentence = (n: number) => `Item ${n} covers topic alpha beta gamma delta epsilon zeta.`;
const paragraph = (start: number, count = 3) => Array.from({ length: count }, (_, i) => sentence(start + i)).join(" ");
const words = (text: string) => text.trim().split(/\s+/).length;

describe("chunkDocument: structure", () => {
  it("yields one chunk with the right heading path for a single-heading document", () => {
    const chunks = chunkText("\n## Professional experience\n\nSeven years of frontend work.\n");
    expect(chunks).toHaveLength(1);
    expect(chunks[0].headingPath).toEqual(["Professional experience"]);
    expect(chunks[0].text).toBe("Seven years of frontend work.");
  });

  it("yields chunks in document order with nested heading paths", () => {
    const chunks = chunkText(
      "\n# Hermes\n\nIntro line.\n\n## Stack\n\nTimesFM and FastAPI.\n\n## Results\n\nShipped in production.\n\n# Other\n\nSeparate topic.\n",
    );
    expect(chunks.map((c) => c.headingPath)).toEqual([["Hermes"], ["Hermes", "Stack"], ["Hermes", "Results"], ["Other"]]);
    expect(chunks.map((c) => c.text)).toEqual(["Intro line.", "TimesFM and FastAPI.", "Shipped in production.", "Separate topic."]);
  });

  it("captures content before the first heading with an empty heading path", () => {
    const chunks = chunkText("\nPreamble before any heading.\n\n## First\n\nBody.\n");
    expect(chunks[0].headingPath).toEqual([]);
    expect(chunks[0].text).toBe("Preamble before any heading.");
    expect(chunks).toHaveLength(2);
  });

  it("emits no chunk for a heading with no body, but keeps it in its children's path", () => {
    const chunks = chunkText("\n## Parent\n\n### Child\n\nChild body.\n\n## Empty\n\n## Last\n\nLast body.\n");
    expect(chunks.map((c) => c.headingPath)).toEqual([["Parent", "Child"], ["Last"]]);
    expect(chunks.every((c) => c.text.length > 0)).toBe(true);
  });

  it("does not treat a '#' line inside a fenced code block as a heading", () => {
    const chunks = chunkText("\n## Setup\n\n```sh\n# install deps\npnpm install\n```\n");
    expect(chunks).toHaveLength(1);
    expect(chunks[0].headingPath).toEqual(["Setup"]);
    expect(chunks[0].text).toContain("# install deps");
  });
});

describe("chunkDocument: splitting long sections", () => {
  const small: Partial<ChunkOptions> = { maxWords: 60, overlapWords: 12 };
  const long = `\n## Long section\n\n${[0, 3, 6, 9].map((n) => paragraph(n)).join("\n\n")}\n`;

  it("splits on paragraph boundaries and never ends a chunk mid-sentence", () => {
    const chunks = chunkText(long, small);
    expect(chunks.length).toBeGreaterThan(1);
    // First two 30-word paragraphs fill 60 words exactly; the third paragraph must start a new chunk.
    expect(chunks[0].text).toBe(`${paragraph(0)}\n\n${paragraph(3)}`);
    for (const chunk of chunks) expect(chunk.text.endsWith(".")).toBe(true);
  });

  it("splits an oversized paragraph on sentence boundaries", () => {
    const chunks = chunkText(`\n## Wall of text\n\n${paragraph(0, 12)}\n`, small);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.text.endsWith(".")).toBe(true);
      expect(chunk.text.startsWith("Item ")).toBe(true);
      expect(words(chunk.text)).toBeLessThanOrEqual(small.maxWords!);
    }
  });

  it("overlaps consecutive chunks of one section by whole trailing sentences, within overlapWords", () => {
    const chunks = chunkText(long, small);
    for (let i = 1; i < chunks.length; i++) {
      const tail = chunks[i - 1].text.split(/(?<=\.)\s+/).at(-1)!;
      expect(chunks[i].text.startsWith(tail)).toBe(true);
      expect(words(tail)).toBeLessThanOrEqual(small.overlapWords!);
    }
  });

  it("does not overlap across sections", () => {
    const chunks = chunkText(`\n## A\n\n${paragraph(0)}\n\n## B\n\n${paragraph(10)}\n`, small);
    expect(chunks).toHaveLength(2);
    expect(chunks[1].text).toBe(paragraph(10));
  });

  it("keeps a section under the limit whole, however small", () => {
    expect(chunkText("\n## Tiny\n\nOne short sentence.\n")).toHaveLength(1);
  });

  it("exposes a documented default size window", () => {
    expect(CHUNK_DEFAULTS.maxWords).toBeGreaterThanOrEqual(200);
    expect(CHUNK_DEFAULTS.maxWords).toBeLessThanOrEqual(400);
    expect(CHUNK_DEFAULTS.overlapWords).toBeGreaterThan(0);
    expect(CHUNK_DEFAULTS.overlapWords).toBeLessThan(CHUNK_DEFAULTS.maxWords / 2);
  });
});

describe("chunkDocument: embeddable text vs display text", () => {
  const [chunk] = chunkText("\n## Professional experience\n\n### Hermes\n\nStack: TimesFM, React, FastAPI.\n", undefined, {
    title: "4Castly",
  });

  it("embedText carries the document title and the heading path", () => {
    expect(chunk.embedText).toContain("4Castly");
    expect(chunk.embedText).toContain("Professional experience > Hermes");
    expect(chunk.embedText).toContain("Stack: TimesFM, React, FastAPI.");
  });

  it("display text is the raw body only", () => {
    expect(chunk.text).toBe("Stack: TimesFM, React, FastAPI.");
    expect(chunk.text).not.toContain("4Castly");
    expect(chunk.text).not.toContain("Professional experience");
  });

  it("carries no embedding, vector or provider-specific field", () => {
    const keys = Object.keys(chunk);
    expect(keys.filter((k) => /embedding|vector|dimension|provider|model/i.test(k))).toEqual([]);
  });

  it("records its source document", () => {
    expect(chunk.docId).toBe("sample-doc");
    expect(chunk.source).toBe("projects/sample-doc.md");
  });
});

describe("chunk ids", () => {
  it("are human-readable: doc id, then heading-path slug", () => {
    const chunks = chunkText("\nLead.\n\n## Professional experience\n\n### Hermes & Co.\n\nBody.\n", undefined, { id: "4castly-arch" });
    expect(chunks.map((c) => c.id)).toEqual(["4castly-arch#_intro", "4castly-arch#professional-experience/hermes-co"]);
  });

  it("add an ordinal only to the second and later chunks of one section", () => {
    const chunks = chunkText(`\n## Long\n\n${[0, 3, 6, 9].map((n) => paragraph(n)).join("\n\n")}\n`, { maxWords: 60, overlapWords: 12 });
    expect(chunks[0].id).toBe("sample-doc#long");
    expect(chunks[1].id).toBe("sample-doc#long:2");
    expect(new Set(chunks.map((c) => c.id)).size).toBe(chunks.length);
  });

  it("disambiguate a repeated heading path instead of colliding", () => {
    const chunks = chunkText("\n## Notes\n\nFirst.\n\n## Notes\n\nSecond.\n");
    expect(chunks.map((c) => c.id)).toEqual(["sample-doc#notes", "sample-doc#notes~2"]);
  });

  it("do not change when a paragraph is inserted before them", () => {
    const base = "\n## One\n\nFirst section body.\n\n## Two\n\nSecond section body.\n";
    const withPreamble = "\nA brand new paragraph at the top.\n\n## One\n\nFirst section body.\n\n## Two\n\nSecond section body.\n";
    const before = chunkText(base);
    const after = chunkText(withPreamble);
    for (const chunk of before) {
      const same = after.find((c) => c.id === chunk.id);
      expect(same, `id ${chunk.id} survived`).toBeDefined();
      expect(same!.hash).toBe(chunk.hash);
    }
  });
});

describe("idempotency properties", () => {
  const body = `\n## One\n\n${paragraph(0)}\n\n## Two\n\n${paragraph(10)}\n\n## Three\n\n${paragraph(20)}\n`;

  it("chunking the same input twice yields identical ids and hashes", () => {
    const a = chunkText(body);
    const b = chunkText(body);
    expect(b.map((c) => [c.id, c.hash])).toEqual(a.map((c) => [c.id, c.hash]));
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it("inserting a paragraph into section two leaves section one's ids and hashes untouched", () => {
    const before = chunkText(body);
    const after = chunkText(body.replace(paragraph(10), `${paragraph(10)}\n\nAn inserted paragraph in section two.`));
    const one = (cs: Chunk[]) => cs.filter((c) => c.headingPath[0] === "One").map((c) => [c.id, c.hash]);
    const three = (cs: Chunk[]) => cs.filter((c) => c.headingPath[0] === "Three").map((c) => [c.id, c.hash]);
    expect(one(after)).toEqual(one(before));
    expect(three(after)).toEqual(three(before));
    const two = (cs: Chunk[]) => cs.find((c) => c.headingPath[0] === "Two")!;
    expect(two(after).hash).not.toBe(two(before).hash);
  });

  it("editing one chunk's text changes only that chunk's hash", () => {
    const before = chunkText(body);
    const after = chunkText(body.replace("Item 11 covers", "Item 11 now covers"));
    expect(after.map((c) => c.id)).toEqual(before.map((c) => c.id));
    const changed = after.filter((c, i) => c.hash !== before[i].hash).map((c) => c.id);
    expect(changed).toEqual(["sample-doc#two"]);
  });

  it("a document title change re-hashes its chunks, because the title is embedded", () => {
    const a = chunkText(body, undefined, { title: "Alpha" });
    const b = chunkText(body, undefined, { title: "Beta" });
    expect(b.every((c, i) => c.hash !== a[i].hash)).toBe(true);
  });
});

describe("contentHash", () => {
  it("is a 64-char hex SHA-256", () => {
    expect(contentHash("x")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("ignores line-ending style and trailing whitespace, but not real content", () => {
    expect(contentHash("a  \r\nb\t\r\n")).toBe(contentHash("a\nb"));
    expect(normalizeForHash("a  \r\nb\t\r\n")).toBe("a\nb");
    expect(contentHash("a\nb")).not.toBe(contentHash("a\nc"));
  });
});

describe("loadCorpusChunks: real corpus", () => {
  const result = loadCorpusChunks(corpusRoot);

  it("reports no errors on the committed corpus", () => {
    expect(result.errors).toEqual([]);
  });

  it("produces at least one chunk per corpus file and no empty chunks", () => {
    const sources = new Set(result.chunks.map((c) => c.source));
    expect(result.filesChecked).toBeGreaterThanOrEqual(5);
    expect(sources.size).toBe(result.filesChecked);
    for (const chunk of result.chunks) {
      expect(chunk.text.trim().length).toBeGreaterThan(0);
      expect(chunk.embedText.trim().length).toBeGreaterThan(0);
    }
  });

  it("has unique chunk ids across the whole corpus", () => {
    const ids = result.chunks.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("is deterministic across runs", () => {
    const again = loadCorpusChunks(corpusRoot);
    expect(again.chunks.map((c) => [c.id, c.hash])).toEqual(result.chunks.map((c) => [c.id, c.hash]));
  });
});

describe("loadCorpusChunks: synthetic corpus", () => {
  let scratch: string | undefined;
  afterEach(() => {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
    scratch = undefined;
  });

  const file = (id: string) => `---\nid: ${id}\ntitle: ${id}\ntype: project\nlang: en\nupdated: 2026-12-03\n---\n\nBody of ${id}.\n`;

  it("reports a broken file as an error and still chunks the rest", () => {
    scratch = mkdtempSync(join(tmpdir(), "corpus-chunks-"));
    mkdirSync(join(scratch, "projects"));
    writeFileSync(join(scratch, "projects", "good.md"), file("good"));
    writeFileSync(join(scratch, "projects", "bad.md"), "no frontmatter here\n");
    const result = loadCorpusChunks(scratch);
    expect(result.chunks.map((c) => c.id)).toEqual(["good#_intro"]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].file).toBe(join("projects", "bad.md"));
  });

  it("reports a chunk id collision across files instead of silently overwriting", () => {
    scratch = mkdtempSync(join(tmpdir(), "corpus-chunks-"));
    mkdirSync(join(scratch, "a"));
    mkdirSync(join(scratch, "b"));
    writeFileSync(join(scratch, "a", "same.md"), file("same"));
    writeFileSync(join(scratch, "b", "same.md"), file("same"));
    const result = loadCorpusChunks(scratch);
    expect(result.errors.some((e) => /duplicate chunk id/.test(e.message))).toBe(true);
  });
});
