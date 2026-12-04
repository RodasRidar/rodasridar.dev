import { existsSync, readFileSync } from "node:fs";

export type DenyRule = { name: string; regex: RegExp; layer: "committed" | "local" };

export type Denylist = {
  rules: DenyRule[];
  committedCount: number;
  localCount: number;
  localPresent: boolean;
};

export type DenyHit = { rule: string; layer: DenyRule["layer"]; line: number };

type DenylistFile = {
  patterns?: { name: string; pattern: string; flags?: string }[];
  terms?: string[];
};

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function compile(file: DenylistFile, layer: DenyRule["layer"], source: string): DenyRule[] {
  const rules: DenyRule[] = [];
  for (const entry of file.patterns ?? []) {
    try {
      rules.push({ name: entry.name, layer, regex: new RegExp(entry.pattern, entry.flags ?? "u") });
    } catch (error) {
      throw new Error(`Invalid denylist pattern "${entry.name}" in ${source}: ${(error as Error).message}`);
    }
  }
  (file.terms ?? []).forEach((term, index) => {
    // The rule is named by position, never by the term itself, so reports and CI logs cannot leak it.
    rules.push({ name: `${layer}-term-${index + 1}`, layer, regex: new RegExp(escapeRegExp(term), "iu") });
  });
  return rules;
}

function readJson(path: string): DenylistFile {
  return JSON.parse(readFileSync(path, "utf8")) as DenylistFile;
}

/** Loads the committed structural layer (required) and the gitignored local layer (optional). */
export function loadDenylist(paths: { committedPath: string; localPath: string }): Denylist {
  const committed = compile(readJson(paths.committedPath), "committed", paths.committedPath);
  const localPresent = existsSync(paths.localPath);
  const local = localPresent ? compile(readJson(paths.localPath), "local", paths.localPath) : [];
  return {
    rules: [...committed, ...local],
    committedCount: committed.length,
    localCount: local.length,
    localPresent,
  };
}

/** Returns one hit per (rule, line); the matched text is deliberately not returned. */
export function scanText(text: string, denylist: Denylist): DenyHit[] {
  const hits: DenyHit[] = [];
  text.split(/\r?\n/).forEach((lineText, index) => {
    for (const rule of denylist.rules) {
      if (rule.regex.test(lineText)) hits.push({ rule: rule.name, layer: rule.layer, line: index + 1 });
    }
  });
  return hits;
}

export function describeDenylist(denylist: Denylist): string {
  const local = denylist.localPresent ? `${denylist.localCount} local terms` : "local list not present";
  return `denylist: ${denylist.committedCount} committed patterns, ${local}`;
}
