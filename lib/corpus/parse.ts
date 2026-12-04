import { readFileSync } from "node:fs";
import { frontmatterSchema, type Frontmatter } from "./schema.ts";

export type FieldError = { field: string; message: string };

export type ParseResult =
  | { ok: true; path: string; frontmatter: Frontmatter; body: string }
  | { ok: false; path: string; errors: FieldError[]; body: string };

const FENCE = "---";

type RawFrontmatter = { values: Record<string, string>; body: string } | { errors: FieldError[]; body: string };

/** Minimal reader for the flat `key: value` frontmatter shape. No YAML dependency on purpose. */
function splitFrontmatter(raw: string): RawFrontmatter {
  const lines = raw.replace(/^﻿/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== FENCE) {
    return { errors: [{ field: "frontmatter", message: "file must start with a '---' frontmatter block" }], body: raw };
  }
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === FENCE);
  if (end === -1) {
    return { errors: [{ field: "frontmatter", message: "frontmatter block is never closed with '---'" }], body: raw };
  }

  const values: Record<string, string> = {};
  const errors: FieldError[] = [];
  for (let index = 1; index < end; index++) {
    const line = lines[index];
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const match = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (!match) {
      errors.push({ field: "frontmatter", message: `line ${index + 1} is not a 'key: value' pair: ${JSON.stringify(line)}` });
      continue;
    }
    const [, key, rawValue] = match;
    if (key in values) {
      errors.push({ field: key, message: `line ${index + 1} repeats the key "${key}"` });
      continue;
    }
    values[key] = unquote(rawValue.trim());
  }
  const body = lines.slice(end + 1).join("\n");
  return errors.length > 0 ? { errors, body } : { values, body };
}

function unquote(value: string): string {
  const quoted = /^(["'])(.*)\1$/.exec(value);
  return quoted ? quoted[2] : value;
}

export function parseCorpusDocument(path: string, raw: string): ParseResult {
  const split = splitFrontmatter(raw);
  if ("errors" in split) return { ok: false, path, errors: split.errors, body: split.body };

  const parsed = frontmatterSchema.safeParse(split.values);
  if (parsed.success) return { ok: true, path, frontmatter: parsed.data, body: split.body };

  const all: FieldError[] = parsed.error.issues.flatMap((issue) => {
    if (issue.code === "unrecognized_keys") {
      return issue.keys.map((key) => ({ field: key, message: "is not an allowed frontmatter field" }));
    }
    const field = issue.path.join(".") || "frontmatter";
    const missing = "input" in issue && issue.input === undefined;
    return [{ field, message: missing ? "is required" : issue.message }];
  });
  // One message per field is enough: the first failing rule is the one to fix first.
  const errors = all.filter((error, index) => all.findIndex((other) => other.field === error.field) === index);
  return { ok: false, path, errors, body: split.body };
}

export function readCorpusDocument(path: string): ParseResult {
  return parseCorpusDocument(path, readFileSync(path, "utf8"));
}
