import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * In Tailwind v4 a sizing utility such as `max-w-<key>` resolves <key> against
 * the container scale and then falls back to the spacing scale. This theme
 * declares spacing tokens named xs, sm, md, lg, xl... so `max-w-xl` silently
 * computes to the spacing value (32px) instead of a width. This test walks the
 * source and parses the spacing keys out of globals.css, so a key added to the
 * theme tomorrow is covered without touching this file.
 */

const css = readFileSync("app/globals.css", "utf8");

const SIZING_PREFIXES = ["max-w", "min-w", "w", "max-h", "min-h", "h", "size", "basis"];

function spacingKeys(): string[] {
  return [...css.matchAll(/--spacing-([a-z0-9-]+)\s*:/g)].map((m) => m[1]);
}

function containerKeys(): string[] {
  return [...css.matchAll(/--container-([a-z0-9-]+)\s*:/g)].map((m) => m[1]);
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) return walk(p);
    return /\.(tsx|ts|css)$/.test(p) ? [p] : [];
  });
}

function findCollisions(files: Record<string, string>, keys: string[]): string[] {
  const prefixes = SIZING_PREFIXES.join("|");
  const keyAlt = keys.join("|");
  const pattern = new RegExp(`(?<![\\w-])(?:${prefixes})-(?:${keyAlt})(?![\\w-])`, "g");
  const hits: string[] = [];
  for (const [file, text] of Object.entries(files)) {
    text.split("\n").forEach((line, i) => {
      for (const m of line.matchAll(pattern)) hits.push(`${file}:${i + 1} ${m[0]}`);
    });
  }
  return hits;
}

describe("sizing utilities never use a spacing-scale key", () => {
  const keys = spacingKeys();

  it("discovers the spacing tokens by parsing globals.css", () => {
    expect(keys.length).toBeGreaterThan(5);
    expect(keys).toContain("xl");
    expect(keys).toContain("section");
  });

  it("flags a sizing utility that collides and ignores spacing utilities", () => {
    const sample = {
      bad: 'class="max-w-xl w-md md:h-sm size-lg basis-xs min-w-xxs"',
      good: 'class="gap-md p-lg m-sm space-y-xl inset-xs top-xxl max-w-3xl w-full h-screen"',
    };
    const hits = findCollisions(sample, keys);
    expect(hits).toHaveLength(6);
    expect(hits.every((h) => h.startsWith("bad:"))).toBe(true);
  });

  it("finds none in app/ and components/", () => {
    const files = Object.fromEntries(
      [...walk("app"), ...walk("components")].map((f) => [f, readFileSync(f, "utf8")]),
    );
    expect(Object.keys(files).length).toBeGreaterThan(5);
    const hits = findCollisions(files, keys);
    expect(hits, `Sizing utilities resolving to the spacing scale:\n${hits.join("\n")}`).toEqual([]);
  });

  it("keeps container tokens on names the spacing scale does not use", () => {
    const containers = containerKeys();
    expect(containers).toContain("measure");
    expect(containers.filter((c) => keys.includes(c))).toEqual([]);
  });
});
