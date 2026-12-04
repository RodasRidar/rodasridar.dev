import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseCorpusDocument } from "../lib/corpus/parse.ts";
import { lintCorpus } from "../lib/corpus/lint.ts";
import { loadDenylist, scanText } from "../lib/corpus/denylist.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const corpusRoot = join(repoRoot, "content", "corpus");
const committedDenylist = join(corpusRoot, "denylist.json");

function doc(fields: Record<string, string>, body = "A short factual body.\n") {
  const lines = Object.entries(fields).map(([k, v]) => `${k}: ${v}`);
  return `---\n${lines.join("\n")}\n---\n\n${body}`;
}

const valid = {
  id: "sample-entry",
  title: "Sample entry",
  type: "project",
  lang: "en",
  updated: "2026-12-03",
};

describe("frontmatter validation", () => {
  it("accepts a valid frontmatter block", () => {
    const result = parseCorpusDocument("sample-entry.md", doc(valid));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.frontmatter).toEqual(valid);
      expect(result.body.trim()).toBe("A short factual body.");
    }
  });

  it.each(Object.keys(valid))("fails and names the field when %s is missing", (field) => {
    const { [field]: _omitted, ...rest } = valid as Record<string, string>;
    void _omitted;
    const result = parseCorpusDocument("sample-entry.md", doc(rest));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.path).toBe("sample-entry.md");
      expect(result.errors.map((e) => e.field)).toContain(field);
    }
  });

  it("rejects a type outside the enum", () => {
    const result = parseCorpusDocument("sample-entry.md", doc({ ...valid, type: "blogpost" }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.map((e) => e.field)).toEqual(["type"]);
  });

  it("rejects lang: es", () => {
    const result = parseCorpusDocument("sample-entry.md", doc({ ...valid, lang: "es" }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.map((e) => e.field)).toEqual(["lang"]);
  });

  it.each(["03/12/2026", "2026-13-01", "2026-02-30", "yesterday"])(
    "rejects malformed updated %s",
    (updated) => {
      const result = parseCorpusDocument("sample-entry.md", doc({ ...valid, updated }));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.map((e) => e.field)).toEqual(["updated"]);
    },
  );

  it("rejects an id that is not kebab-case", () => {
    const result = parseCorpusDocument("Sample_Entry.md", doc({ ...valid, id: "Sample_Entry" }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.map((e) => e.field)).toEqual(["id"]);
  });

  it("rejects unknown keys instead of ignoring them", () => {
    const result = parseCorpusDocument("sample-entry.md", doc({ ...valid, salary: "x" }));
    expect(result.ok).toBe(false);
  });

  it("reports a missing frontmatter block as a value, not a throw", () => {
    const result = parseCorpusDocument("sample-entry.md", "# No frontmatter\n");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors[0].field).toBe("frontmatter");
  });

  it("reports a malformed frontmatter line with its line number", () => {
    const result = parseCorpusDocument("sample-entry.md", "---\nid sample-entry\n---\nbody\n");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors[0].message).toMatch(/line 2/);
  });
});

describe("denylist", () => {
  const denylist = loadDenylist({ committedPath: committedDenylist, localPath: join(tmpdir(), "does-not-exist.json") });

  it("loads the committed layer and reports the local layer as absent", () => {
    expect(denylist.committedCount).toBeGreaterThan(0);
    expect(denylist.localPresent).toBe(false);
  });

  it.each([
    ["salary term", "My salary expectation is flexible."],
    ["Spanish salary term", "Mi expectativa salarial es abierta."],
    ["day rate", "My day rate is negotiable."],
    ["dollar amount", "Paid $85,000 per year."],
    ["currency code amount", "Paid USD 5000 a month."],
    ["k figure", "Looking for 80k."],
    ["Banco shape", "Worked for Banco Ficticio on payments."],
    ["Bank of shape", "Worked for Bank of Nowhere on payments."],
  ])("catches %s", (_label, text) => {
    expect(scanText(text, denylist).length).toBeGreaterThan(0);
  });

  it("passes clean text", () => {
    const text = "Senior Frontend, banking, Mexico. 7+ years of experience. Built RAG chatbots.";
    expect(scanText(text, denylist)).toEqual([]);
  });

  it("rejects a denylist with an invalid pattern as a value", () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-deny-"));
    try {
      const bad = join(dir, "bad.json");
      writeFileSync(bad, JSON.stringify({ patterns: [{ name: "broken", pattern: "(" }] }));
      expect(() => loadDenylist({ committedPath: bad, localPath: join(dir, "none.json") })).toThrow(/broken/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("corpus lint", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "corpus-lint-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function put(relative: string, content: string) {
    const full = join(dir, relative);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  const run = (localPath?: string) =>
    lintCorpus(dir, { committedDenylistPath: committedDenylist, localDenylistPath: localPath ?? join(dir, "denylist.local.json") });

  it("passes a clean corpus", () => {
    put("sample-entry.md", doc(valid));
    const report = run();
    expect(report.failures).toEqual([]);
    expect(report.filesChecked).toBe(1);
  });

  it("fails when two files claim the same id", () => {
    put("sample-entry.md", doc(valid));
    put("nested/other-entry.md", doc({ ...valid, id: "sample-entry" }));
    const report = run();
    const dup = report.failures.filter((f) => f.field === "id" && /duplicate|unique/i.test(f.message));
    expect(dup.length).toBeGreaterThan(0);
    expect(dup.some((f) => f.file.endsWith("other-entry.md"))).toBe(true);
  });

  it("fails when the id does not match the filename", () => {
    put("different-name.md", doc(valid));
    const report = run();
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0]).toMatchObject({ file: expect.stringContaining("different-name.md"), field: "id" });
    expect(report.failures[0].message).toMatch(/filename/);
  });

  it("reports every failure, not just the first", () => {
    put("a-entry.md", doc({ ...valid, id: "a-entry", lang: "es" }));
    put("b-entry.md", doc({ ...valid, id: "b-entry", type: "nope" }));
    put("c-entry.md", doc({ ...valid, id: "c-entry }" }));
    expect(run().failures.length).toBeGreaterThanOrEqual(3);
  });

  it("flags denylisted content in the body with file and line", () => {
    put("sample-entry.md", doc(valid, "Line one.\nPaid $85,000 at Banco Ficticio.\n"));
    const report = run();
    const fields = report.failures.map((f) => f.field);
    expect(fields).toContain("line 10");
    expect(report.failures.every((f) => f.file.endsWith("sample-entry.md"))).toBe(true);
  });

  it("flags denylisted content in the frontmatter title", () => {
    put("sample-entry.md", doc({ ...valid, title: "Banco Ficticio rollout" }));
    expect(run().failures.length).toBeGreaterThan(0);
  });

  it("applies the local layer when present and says so", () => {
    const local = join(dir, "denylist.local.json");
    writeFileSync(local, JSON.stringify({ terms: ["Zorblax"] }));
    put("sample-entry.md", doc(valid, "We shipped for Zorblax.\n"));
    const report = run(local);
    expect(report.denylist.localPresent).toBe(true);
    expect(report.denylist.localCount).toBe(1);
    expect(report.failures.length).toBeGreaterThan(0);
  });

  it("does not echo a local-list term in its failure message", () => {
    const local = join(dir, "denylist.local.json");
    writeFileSync(local, JSON.stringify({ terms: ["Zorblax"] }));
    put("sample-entry.md", doc(valid, "We shipped for Zorblax.\n"));
    const text = JSON.stringify(run(local).failures);
    expect(text).not.toContain("Zorblax");
  });

  it("ignores the authoring README and the denylist files", () => {
    put("README.md", "# Guide\nMentions salary on purpose.\n");
    put("sample-entry.md", doc(valid));
    expect(run().filesChecked).toBe(1);
  });
});

describe("committed corpus", () => {
  it("every file under content/corpus passes the full lint", () => {
    const report = lintCorpus(corpusRoot, {
      committedDenylistPath: committedDenylist,
      localDenylistPath: join(corpusRoot, "denylist.local.json"),
    });
    expect(report.failures).toEqual([]);
    expect(report.filesChecked).toBeGreaterThan(0);
  });
});
