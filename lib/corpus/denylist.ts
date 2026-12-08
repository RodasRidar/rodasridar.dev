import { existsSync, readFileSync } from "node:fs";

import { compile, scanText } from "./denylist-rules.ts";
import type { DenyRule, DenyHit, Denylist, DenylistFile } from "./denylist-rules.ts";

// Pure rule logic lives in denylist-rules.ts (fs-free, importable at runtime); re-exported so existing
// importers keep working unchanged.
export { scanText };
export type { DenyRule, DenyHit, Denylist };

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

export function describeDenylist(denylist: Denylist): string {
  const local = denylist.localPresent ? `${denylist.localCount} local terms` : "local list not present";
  return `denylist: ${denylist.committedCount} committed patterns, ${local}`;
}
