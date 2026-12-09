import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { PAGE_METADATA, resolveLocale, SCREEN_COPY } from "../components/chat/copy.ts";
import { CHIP_PROMPTS } from "../lib/chat/input.ts";
import { CHAT_LOCALES } from "../lib/chat/request.ts";
import { CONTACT_NOTE, GREETING_COPY } from "../lib/chat/route-input.ts";
import nextConfig from "../next.config.ts";

// T12 (S9, L34): the locale is a route. These tests pin the route's structure, because this project's test
// environment is `node` with no renderer; the served `<html lang>` itself is checked against the build.

const layoutPath = join("app", "[lang]", "layout.tsx");
const pagePath = join("app", "[lang]", "page.tsx");
const switcherPath = join("components", "chat", "language-switcher.tsx");

describe("the locale route", () => {
  it("has a per-locale root layout and page, and no unlocalised ones", () => {
    expect(existsSync(layoutPath)).toBe(true);
    expect(existsSync(pagePath)).toBe(true);
    expect(existsSync(join("app", "layout.tsx"))).toBe(false);
    expect(existsSync(join("app", "page.tsx"))).toBe(false);
  });

  it("prerenders one page per entry of CHAT_LOCALES", () => {
    const layout = readFileSync(layoutPath, "utf8");
    expect(layout).toMatch(/export function generateStaticParams/);
    expect(layout).toMatch(/CHAT_LOCALES\.map/);
    // Never an inline list: the locale list lives in one place.
    expect(layout).not.toMatch(/\[\s*"en"\s*,\s*"es"\s*\]/);
  });

  it("serves <html lang> from the route's locale, never a literal", () => {
    const layout = readFileSync(layoutPath, "utf8");
    expect(layout).toMatch(/<html\s[^>]*lang=\{locale\}/);
    expect(layout).not.toMatch(/lang="(en|es)"/);
  });

  it("answers a locale that is not supported with a 404 instead of rendering English under it", () => {
    const layout = readFileSync(layoutPath, "utf8");
    expect(layout).toMatch(/notFound\(\)/);
    expect(resolveLocale("en")).toBe("en");
    expect(resolveLocale("es")).toBe("es");
    expect(resolveLocale("pt")).toBeNull();
    expect(resolveLocale("EN")).toBeNull();
  });

  /**
   * One shell, carrying the route's locale. Matched WITHOUT pinning what else the element passes: T13 added
   * `bookingEnabled` beside `locale` and the old exact-element regex failed on it, which is a test breaking
   * on a prop it never had an opinion about. The two claims it does have an opinion about — one shell, and
   * the locale comes from the route — are both still asserted.
   */
  it("renders the one chat shell with the route's locale", () => {
    const page = readFileSync(pagePath, "utf8");
    expect(page.match(/<ChatShell\b/g)).toHaveLength(1);
    expect(page).toMatch(/<ChatShell\b[^>]*\blocale=\{locale\}/);
  });

  it("keeps the static rendering: no dynamic or runtime export, no cookie or header read", () => {
    for (const file of [layoutPath, pagePath]) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(/export const (dynamic|runtime)\b/);
      expect(source, file).not.toMatch(/\b(cookies|headers)\(/);
      expect(source, file).not.toMatch(/accept-language/i);
    }
  });

  it("does not detect the language of the typed message (L34: the switcher decides)", () => {
    for (const file of [layoutPath, pagePath, switcherPath, join("components", "chat", "chat-shell.tsx")]) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/navigator\.language|documentElement\.lang|franc|detectLanguage/i);
    }
  });
});

describe("`/` redirects to the default locale", () => {
  it("is a redirect from the config, so Vercel serves it without a function", async () => {
    const redirects = await nextConfig.redirects?.();
    expect(redirects).toContainEqual(expect.objectContaining({ source: "/", destination: "/en" }));
    const root = redirects!.find((r) => r.source === "/")!;
    // Temporary on purpose: a permanent redirect is cached by browsers for as long as they like, and the
    // default locale is a choice the owner may revisit.
    expect(root.permanent).toBe(false);
  });

  it("keeps the config's earlier settings", () => {
    expect(nextConfig.cacheComponents).toBe(true);
    expect(nextConfig.partialPrefetching).toBe(true);
    expect(nextConfig.turbopack?.rules).toBeDefined();
  });
});

describe("the language switcher", () => {
  const source = readFileSync(switcherPath, "utf8");

  it("needs no client JavaScript", () => {
    expect(source).not.toMatch(/["']use client["']/);
    expect(source).not.toMatch(/\buse(State|Effect|Router|Pathname|Reducer)\b/);
  });

  it("is plain next/link anchors, one per locale, built from CHAT_LOCALES", () => {
    expect(source).toMatch(/from "next\/link"/);
    expect(source).toMatch(/CHAT_LOCALES\.map/);
    expect(source).toMatch(/href=\{`\/\$\{/);
  });

  it("marks the current locale and does not link it to itself", () => {
    expect(source).toMatch(/aria-current="page"/);
    // The current locale renders a non-link element; only the others render <Link>.
    expect(source).toMatch(/\b(?:current|target) === locale|locale === (?:current|target)/);
  });

  it("is rendered by the per-locale layout, not by the shell", () => {
    expect(readFileSync(layoutPath, "utf8")).toMatch(/<LanguageSwitcher\s+locale=\{locale\}/);
    expect(readFileSync(join("components", "chat", "chat-shell.tsx"), "utf8")).not.toMatch(/LanguageSwitcher/);
  });

  it("has a label in each language, and drops PT (S9)", () => {
    for (const locale of CHAT_LOCALES) {
      const { label, options } = SCREEN_COPY[locale].switcher;
      expect(label.length).toBeGreaterThan(0);
      expect(Object.keys(options).sort()).toEqual([...CHAT_LOCALES].sort());
      for (const option of Object.values(options)) {
        expect(option.name.length).toBeGreaterThan(0);
        expect(option.short.length).toBeGreaterThan(0);
      }
    }
    expect(JSON.stringify(SCREEN_COPY)).not.toMatch(/\bPT\b|Português/);
  });

  it("uses the semantic tokens only", () => {
    expect(source).not.toMatch(/\b(?:bg|text|border)-(?:zinc|gray|slate|neutral|stone|white|black)\b/);
  });
});

describe("per-locale metadata", () => {
  it("has a title and a description in each language, and they differ", () => {
    for (const locale of CHAT_LOCALES) {
      expect(PAGE_METADATA[locale].title.length).toBeGreaterThan(0);
      expect(PAGE_METADATA[locale].description.length).toBeGreaterThan(20);
    }
    expect(PAGE_METADATA.en.description).not.toBe(PAGE_METADATA.es.description);
  });

  it("is read by the layout from the route's locale", () => {
    const layout = readFileSync(layoutPath, "utf8");
    expect(layout).toMatch(/generateMetadata/);
    expect(layout).toMatch(/PAGE_METADATA\[/);
  });

  it("promises no address or booking URL (S14: the contact address is unconfirmed)", () => {
    expect(JSON.stringify(PAGE_METADATA)).not.toMatch(/@|https?:|cal\.com/i);
  });
});

// --- the repository-wide completeness check --------------------------------------------------------------

type LocaleKeyed = { name: string; keys: string[] };

/**
 * Every `const X: Record<ChatLocale, ...> = { ... }` in a source text, with the keys of its object literal.
 * Read from the syntax tree rather than a regex, so a brace or an apostrophe inside a string cannot
 * desynchronise it.
 */
function localeKeyedConstants(text: string): LocaleKeyed[] {
  const file = ts.createSourceFile("x.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: LocaleKeyed[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.type &&
      ts.isTypeReferenceNode(node.type) &&
      node.type.typeName.getText(file) === "Record" &&
      node.type.typeArguments?.[0]?.getText(file) === "ChatLocale" &&
      node.initializer &&
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      const keys = node.initializer.properties.map((p) => (p.name ? p.name.getText(file).replace(/^["']|["']$/g, "") : "?"));
      found.push({ name: node.name.text, keys });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry) ? [path] : [];
  });

describe("every locale-keyed constant covers every locale", () => {
  const all = [...sourceFiles("lib"), ...sourceFiles("components")].flatMap((file) =>
    localeKeyedConstants(readFileSync(file, "utf8")).map((c) => ({ ...c, file })),
  );
  const expected = [...CHAT_LOCALES].sort();

  it("really finds the constants it claims to (the scan is not vacuous)", () => {
    const names = all.map((c) => c.name);
    for (const known of ["SCREEN_COPY", "CHIP_PROMPTS", "CONTACT_NOTE", "GREETING_COPY", "OFF_TOPIC_COPY", "LANGUAGE_NAME", "PAGE_METADATA"]) {
      expect(names, known).toContain(known);
    }
  });

  it("has exactly the CHAT_LOCALES keys in each of them", () => {
    for (const c of all) {
      expect([...c.keys].sort(), `${c.name} in ${c.file}`).toEqual(expected);
    }
  });

  it("the detector reports a missing locale (it can fail)", () => {
    const missing = localeKeyedConstants(`const X: Record<ChatLocale, string> = { en: "it's { here }" };`);
    expect(missing).toEqual([{ name: "X", keys: ["en"] }]);
    expect(missing[0]!.keys.sort()).not.toEqual(expected);
  });

  it("agrees with the runtime values of the exported ones", () => {
    const runtime = { SCREEN_COPY, CHIP_PROMPTS, CONTACT_NOTE, GREETING_COPY, PAGE_METADATA };
    for (const [name, value] of Object.entries(runtime)) {
      expect(Object.keys(value).sort(), name).toEqual(expected);
      expect(all.find((c) => c.name === name)?.keys.sort(), name).toEqual(expected);
    }
  });
});

const allSource = (): string[] => [...sourceFiles("lib"), ...sourceFiles("components"), ...sourceFiles("app")];

describe("the withdrawn i18n-layer promise", () => {
  /**
   * Asserted over the WHOLE source, not over the three files that happened to carry the promise. A
   * fourth one did — `lib/chat/relevance.ts` — and a named-file list would have passed while it still
   * promised a move that is never coming. Same lesson as S6's "one builder" check (home-screen.test.ts).
   */
  it("is made by no comment anywhere in the source", () => {
    const offenders = allSource().filter((f) => /moves? (it )?into the i18n layer/i.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("would notice one (the scan is not vacuous)", () => {
    expect(allSource().length).toBeGreaterThan(10);
    expect(/moves? (it )?into the i18n layer/i.test("Copy lives here until T12 moves it into the i18n layer.")).toBe(true);
  });
});
