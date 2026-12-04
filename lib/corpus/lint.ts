import { readdirSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { describeDenylist, loadDenylist, scanText, type Denylist } from "./denylist.ts";
import { parseCorpusDocument } from "./parse.ts";

export type LintFailure = { file: string; field: string; message: string };

export type LintReport = {
  filesChecked: number;
  failures: LintFailure[];
  denylist: Denylist;
  denylistSummary: string;
};

export type LintOptions = { committedDenylistPath: string; localDenylistPath: string };

const NON_CORPUS_FILES = new Set(["README.md"]);

/** Every corpus markdown file under `root`, sorted for stable output. The authoring README is not corpus. */
export function listCorpusFiles(root: string): string[] {
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((entry) => entry.endsWith(".md") && !NON_CORPUS_FILES.has(basename(entry)))
    .map((entry) => join(root, entry))
    .sort();
}

export function lintCorpus(root: string, options: LintOptions): LintReport {
  const denylist = loadDenylist({ committedPath: options.committedDenylistPath, localPath: options.localDenylistPath });
  const files = listCorpusFiles(root);
  const failures: LintFailure[] = [];
  const idOwners = new Map<string, string[]>();

  for (const file of files) {
    const shown = relative(root, file);
    const raw = readFileSync(file, "utf8");
    const result = parseCorpusDocument(shown, raw);

    if (result.ok) {
      const slug = basename(file, ".md");
      if (result.frontmatter.id !== slug) {
        failures.push({
          file: shown,
          field: "id",
          message: `id "${result.frontmatter.id}" must match the filename slug "${slug}"`,
        });
      }
      idOwners.set(result.frontmatter.id, [...(idOwners.get(result.frontmatter.id) ?? []), shown]);
    } else {
      for (const error of result.errors) failures.push({ file: shown, field: error.field, message: error.message });
    }

    for (const hit of scanText(raw, denylist)) {
      failures.push({
        file: shown,
        field: `line ${hit.line}`,
        message: `matches ${hit.layer} denylist rule "${hit.rule}"; remove or anonymize it`,
      });
    }
  }

  for (const [id, owners] of idOwners) {
    if (owners.length < 2) continue;
    for (const owner of owners) {
      failures.push({ file: owner, field: "id", message: `duplicate id "${id}" (id must be unique; also used by ${owners.filter((o) => o !== owner).join(", ")})` });
    }
  }

  return { filesChecked: files.length, failures, denylist, denylistSummary: describeDenylist(denylist) };
}
