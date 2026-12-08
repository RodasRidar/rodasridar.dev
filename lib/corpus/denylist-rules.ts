/**
 * Pure, filesystem-free half of the denylist: rule types, compilation and scanning.
 *
 * Split out of `denylist.ts` so a RUNTIME module (the chat output guard) can reuse the exact compilation
 * invariants without importing `node:fs`. A filesystem call in a module under `lib/` made Turbopack trace
 * the whole project into the server bundle (commit 2f49a07); `denylist.ts` keeps the file loading, this
 * module keeps everything that can run anywhere.
 */

export type DenyRule = { name: string; regex: RegExp; layer: "committed" | "local" };

export type Denylist = {
  rules: DenyRule[];
  committedCount: number;
  localCount: number;
  localPresent: boolean;
};

export type DenyHit = { rule: string; layer: DenyRule["layer"]; line: number };

export type DenylistFile = {
  patterns?: { name: string; pattern: string; flags?: string }[];
  terms?: string[];
};

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * `g` and `y` make `RegExp.test` advance `lastIndex`, so the same rule applied twice to the same text
 * disagrees with itself. Measured on `new RegExp("salary", "giu")`: true, false, true, false.
 *
 * The corpus linter compiled a fresh list per run and applied each rule once per file, which kept this
 * latent. The chat output guard compiles once at module load and reuses the rules for every partial of
 * every request, so there a single `g` in this JSON would disable the guard on every other call, silently.
 * Rejected rather than stripped: a guard that quietly rewrites its own policy is worse than one that stops.
 */
const STATEFUL_FLAGS = /[gy]/;

export function compile(file: DenylistFile, layer: DenyRule["layer"], source: string): DenyRule[] {
  const rules: DenyRule[] = [];
  for (const entry of file.patterns ?? []) {
    if (entry.flags !== undefined && STATEFUL_FLAGS.test(entry.flags)) {
      throw new Error(
        `Denylist pattern "${entry.name}" in ${source} carries stateful flags "${entry.flags}": g and y make ` +
          `RegExp.test advance lastIndex, so a rule reused across requests would match only every other time.`,
      );
    }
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
