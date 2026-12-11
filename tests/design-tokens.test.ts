import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync("app/globals.css", "utf8");

const light: Record<string, string> = {
  background: "#FAFAFA",
  surface: "#FFFFFF",
  "surface-subtle": "#F3F4F6",
  ink: "#0A0A0A",
  "ink-secondary": "#374151",
  muted: "#6B7280",
  border: "#E5E7EB",
  accent: "#3B82F6",
  "accent-soft": "#EFF6FF",
  "user-bubble": "#0A0A0A",
  "on-user-bubble": "#FFFFFF",
  "user-bubble-border": "#0A0A0A",
  primary: "#0A0A0A",
  "on-primary": "#FFFFFF",
  send: "#0A0A0A",
  "on-send": "#FFFFFF",
  "on-accent": "#1E1E1E",
  "border-subtle": "#F2F2F2",
  watermark: "#0A0A0A",
  success: "#16A34A",
  error: "#DC2626",
};

const dark: Record<string, string> = {
  background: "#0A0A0A",
  surface: "#141417",
  "surface-subtle": "#1E1E24",
  ink: "#FAFAFA",
  "ink-secondary": "#D1D5DB",
  muted: "#9CA3AF",
  border: "#27272A",
  accent: "#3B82F6",
  "accent-soft": "#1E293B",
  // The real dark screens (Stitch chat-dark) draw the user's bubble as surface-subtle with ink text and a
  // border, not the accent blue the first token pass carried over from the palette's `dark-user-bubble`.
  "user-bubble": "#1E1E24",
  "on-user-bubble": "#FAFAFA",
  "user-bubble-border": "#27272A",
  primary: "#FAFAFA",
  "on-primary": "#0A0A0A",
  send: "#3B82F6",
  "on-send": "#1E1E1E",
  "on-accent": "#1E1E1E",
  "border-subtle": "#1F1F23",
  watermark: "#FAFAFA",
  success: "#4ADE80",
  error: "#F87171",
};

/** Returns the body of the first block whose header matches `header`. */
function blockBody(header: RegExp): string {
  const match = header.exec(css);
  if (!match) throw new Error(`Block not found: ${header}`);
  let depth = 1;
  let i = match.index + match[0].length;
  const start = i;
  while (i < css.length && depth > 0) {
    if (css[i] === "{") depth++;
    if (css[i] === "}") depth--;
    i++;
  }
  return css.slice(start, i - 1);
}

function declared(body: string, prop: string): string | undefined {
  const m = new RegExp(`${prop}\\s*:\\s*([^;]+);`, "i").exec(body);
  return m?.[1].trim();
}

describe("colour tokens", () => {
  const lightBody = blockBody(/:root\s*\{/);
  const mediaDark = blockBody(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{/);
  const attrDark = blockBody(/\[data-theme="dark"\]\s*\{/);
  const attrLight = blockBody(/\[data-theme="light"\]\s*\{/);
  const theme = blockBody(/^@theme[^{]*\{/m);

  for (const [name, value] of Object.entries(light)) {
    it(`${name}: light ${value}`, () => {
      expect(declared(lightBody, `--theme-${name}`)?.toUpperCase()).toBe(value);
      expect(declared(attrLight, `--theme-${name}`)?.toUpperCase()).toBe(value);
      expect(declared(theme, `--color-${name}`)).toBe(`var(--theme-${name})`);
    });
  }

  for (const [name, value] of Object.entries(dark)) {
    it(`${name}: dark ${value}`, () => {
      expect(declared(mediaDark, `--theme-${name}`)?.toUpperCase()).toBe(value);
      expect(declared(attrDark, `--theme-${name}`)?.toUpperCase()).toBe(value);
    });
  }

  it("system dark preference does not override an explicit light choice", () => {
    expect(css).toMatch(
      /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root:not\(\[data-theme="light"\]\)/,
    );
  });
});

describe("radius, spacing and type tokens", () => {
  const theme = blockBody(/^@theme[^{]*\{/m);

  const radii = { xs: "6px", sm: "10px", md: "16px", lg: "20px", xl: "24px", pill: "9999px" };
  for (const [name, value] of Object.entries(radii)) {
    it(`radius ${name}`, () => expect(declared(theme, `--radius-${name}`)).toBe(value));
  }

  const spacing = { xxs: "4px", xs: "8px", sm: "12px", md: "16px", lg: "24px", xl: "32px", xxl: "48px", section: "64px" };
  for (const [name, value] of Object.entries(spacing)) {
    it(`spacing ${name}`, () => expect(declared(theme, `--spacing-${name}`)).toBe(value));
  }

  const scale: Record<string, Record<string, string>> = {
    "watermark-display": { size: "220px", lh: "0.85", ls: "-8px", w: "700" },
    "hero-display": { size: "48px", lh: "1.1", ls: "-1.2px", w: "700" },
    "hero-display-mobile": { size: "34px", lh: "1.15", ls: "-0.8px", w: "700" },
    "section-heading": { size: "28px", lh: "1.25", ls: "-0.5px", w: "600" },
    "card-heading": { size: "18px", lh: "1.35", ls: "-0.2px", w: "600" },
    "body-large": { size: "17px", lh: "1.5" },
    body: { size: "15px", lh: "1.6" },
    button: { size: "14px", lh: "1.4", w: "500" },
    caption: { size: "13px", lh: "1.4" },
    "mono-label": { size: "12px", lh: "1.4", ls: "0.3px", w: "500" },
    micro: { size: "12px", lh: "1.4" },
  };
  for (const [name, f] of Object.entries(scale)) {
    it(`type ${name}`, () => {
      expect(declared(theme, `--text-${name}`)).toBe(f.size);
      const lh = declared(theme, `--text-${name}--line-height`);
      const ls = declared(theme, `--text-${name}--letter-spacing`);
      const w = declared(theme, `--text-${name}--font-weight`);
      expect(lh).toBe(f.lh);
      expect(ls).toBe(f.ls);
      expect(w).toBe(f.w);
    });
  }

  it("fonts", () => {
    expect(declared(theme, "--font-sans")).toContain("--font-inter");
    expect(declared(theme, "--font-mono")).toContain("--font-jetbrains-mono");
  });

  it("animations and helpers", () => {
    expect(css).toContain("@keyframes floatAvatar");
    expect(css).toMatch(/@utility no-scrollbar/);
    expect(css).toMatch(/@keyframes blink-cursor/);
    expect(css).toMatch(/--animate-float-avatar/);
    expect(css).toMatch(/--animate-blink-cursor/);
    expect(css).toMatch(/--animate-card-reveal/);
    expect(css).toMatch(/--animate-typing-dot/);
  });
});

describe("no hard-coded hex outside globals.css", () => {
  const HEX_LITERAL = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/;

  function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((entry) => {
      const p = join(dir, entry);
      return statSync(p).isDirectory() ? walk(p) : p.endsWith(".tsx") ? [p] : [];
    });
  }

  // The scaffold allowlist (`app/page.tsx`) expired in T10, when the page was replaced: the rule now covers
  // every file, with no exemption to maintain. `components/` is scanned too, because that is where the
  // screen's markup lives and a rule that skipped it would guard an empty directory.
  const scanned = [...walk("app"), ...walk("components")];

  it("app/**/*.tsx and components/**/*.tsx have no hex colour literals", () => {
    const offenders = scanned.filter((f) => HEX_LITERAL.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });

  // Trip wire for the rule itself: it must be looking at the files it claims to. If the page moved or the
  // components directory emptied, an empty scan would pass this describe block forever.
  it("really scans the home page and the screen's components", () => {
    expect(scanned).toContain(join("app", "[lang]", "page.tsx"));
    expect(scanned.some((f) => f.startsWith(join("components", "chat")))).toBe(true);
  });

  it("the scan catches a literal (the detector is not vacuous)", () => {
    expect(HEX_LITERAL.test('className="bg-[#3B82F6]"')).toBe(true);
  });

  // `--color-*: initial` in @theme deletes the stock palette, so a raw palette class compiles to nothing and
  // fails silently. Pinned for the files T10 added: they must use the semantic tokens.
  it("components use semantic tokens, not the removed stock palette", () => {
    const RAW_PALETTE = /\b(?:bg|text|border|ring|fill|stroke|from|to|via)-(?:zinc|gray|slate|neutral|stone|red|blue|green|amber|sky|indigo)-\d{2,3}\b/;
    const offenders = scanned.filter((f) => RAW_PALETTE.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});

/**
 * TOKEN EXISTENCE, repository-wide. The gap this closes is silent: `--color-*: initial` in `globals.css`
 * deletes the stock palette, and Tailwind emits NOTHING for a utility whose value is not a declared token.
 * `bg-zinc-50` and `bg-surfce` both compile to no CSS, no warning, no failing test — the element simply has
 * no background. The hex rule above does not catch it, because nothing was hard-coded; the stock-palette
 * rule does not catch a typo; and up to T13 the only defence was a human grepping `globals.css` by hand
 * before each review, which happened three times and will not keep happening.
 *
 * So every token-shaped utility in `app/` and `components/` must resolve to one of: a token declared in
 * `@theme`, a custom `@utility`, or one of Tailwind's own non-token values listed below. The allowlist is
 * explicit and small on purpose: a value nobody has justified is a failure, not a pass.
 */
const SPACING_PREFIXES = ["p","px","py","pt","pb","pl","pr","m","mx","my","mt","mb","ml","mr","gap","w","h","size","top","bottom","left","right","inset"];
const COLOR_PREFIXES = ["bg","border","ring","outline","fill","stroke","divide","from","to","via"];

/** Tailwind's own values, which are not theme tokens and never will be. */
const BUILT_IN = new Set([
  "auto","full","fit","min","max","screen","px","none","0","dvh","svh","lvh",
  "center","left","right","justify","start","end","balance","pretty","nowrap","wrap",
  // border/divide/ring sides and widths: `border-t`, `border-2`
  "t","b","l","r","x","y","s","e","2","4","8",
]);
const isNumeric = (value: string): boolean => /^-?[0-9]+(\.[0-9]+)?$/.test(value) || /^\[.+\]$/.test(value);

/** Names declared as `--<ns>-<name>` in `@theme`, ignoring the `--x--line-height` style sub-properties. */
const tokenNames = (ns: string): Set<string> =>
  new Set([...css.matchAll(new RegExp(`--${ns}-([a-z0-9-]+):`, "g"))].map((m) => m[1]!).filter((n) => !n.includes("--")));

/** `@utility bg-glow { … }` declares its own full class name. */
const customUtilities = new Set([...css.matchAll(/@utility\s+([a-z0-9-]+)/g)].map((m) => m[1]!));

const TOKENS = {
  color: tokenNames("color"),
  text: tokenNames("text"),
  spacing: tokenNames("spacing"),
  radius: tokenNames("radius"),
  animate: tokenNames("animate"),
};

type Usage = { cls: string; file: string };

/** Its own walk: the hex rule's `scanned` is scoped to that describe block, and sharing it across two rules
 *  by widening a closure is how one rule silently narrows the other later. */
function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? tsxFiles(path) : path.endsWith(".tsx") ? [path] : [];
  });
}

function utilitiesUsed(): Usage[] {
  const used: Usage[] = [];
  for (const file of [...tsxFiles("app"), ...tsxFiles("components")]) {
    for (const attr of readFileSync(file, "utf8").matchAll(/className=\{?[`"']([^`"']+)/g)) {
      for (const raw of attr[1]!.split(/\s+/)) {
        if (raw !== "") used.push({ cls: raw, file });
      }
    }
  }
  return used;
}

/** `undefined` when the class is not token-shaped at all (`flex`, `items-center`, `whitespace-pre-wrap`). */
function unresolved({ cls }: Usage): string | undefined {
  const bare = cls.replace(/^[a-z-]+:/, "").replace(/^-/, "");
  if (customUtilities.has(bare)) return undefined;
  const cut = bare.indexOf("-");
  if (cut < 1) return undefined;
  const prefix = bare.slice(0, cut);
  const value = bare.slice(cut + 1);
  let pools: Set<string>[];
  if (prefix === "text") pools = [TOKENS.text, TOKENS.color]; // `text-ink` is a colour, `text-body` a size
  else if (prefix === "rounded") pools = [TOKENS.radius];
  else if (prefix === "animate") pools = [TOKENS.animate];
  else if (SPACING_PREFIXES.includes(prefix)) pools = [TOKENS.spacing];
  else if (COLOR_PREFIXES.includes(prefix)) pools = [TOKENS.color];
  else return undefined;
  if (BUILT_IN.has(value) || isNumeric(value)) return undefined;
  return pools.some((pool) => pool.has(value)) ? undefined : `${cls}  (${prefix})`;
}

describe("every token-shaped utility resolves to a declared token", () => {
  it("has found the tokens and the custom utilities (the detector is not vacuous)", () => {
    expect(TOKENS.color.size).toBeGreaterThan(8);
    expect(TOKENS.spacing.size).toBeGreaterThan(4);
    expect(TOKENS.text.size).toBeGreaterThan(5);
    expect(customUtilities).toContain("bg-glow");
    expect(utilitiesUsed().length).toBeGreaterThan(100);
  });

  it("reports a token that does not exist (it can fail)", () => {
    expect(unresolved({ cls: "bg-notatoken", file: "x" })).toMatch(/bg-notatoken/);
    expect(unresolved({ cls: "bg-zinc-50", file: "x" })).toMatch(/bg-zinc-50/);
    expect(unresolved({ cls: "text-body", file: "x" })).toBeUndefined();
    expect(unresolved({ cls: "flex", file: "x" })).toBeUndefined();
  });

  it("app/**/*.tsx and components/**/*.tsx use no utility that compiles to nothing", () => {
    const offenders = utilitiesUsed()
      .map((usage) => ({ usage, problem: unresolved(usage) }))
      .filter((r) => r.problem !== undefined)
      .map((r) => `${r.problem} in ${r.usage.file}`);
    expect(offenders).toEqual([]);
  });
});
