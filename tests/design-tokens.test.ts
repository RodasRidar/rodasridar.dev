import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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
  "user-bubble": "#3B82F6",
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
    "hero-display-mobile": { size: "34px" },
    "section-heading": { size: "28px", w: "600" },
    "card-heading": { size: "18px", w: "600" },
    "body-large": { size: "17px" },
    body: { size: "15px", lh: "1.6" },
    button: { size: "14px", w: "500" },
    caption: { size: "13px" },
    "mono-label": { size: "12px", ls: "0.3px", w: "500" },
    micro: { size: "12px" },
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
  // app/page.tsx is the untouched create-next-app scaffold; T10 replaces it
  // and must delete this entry so the rule applies to every file.
  const SCAFFOLD_ALLOWLIST = ["app/page.tsx"];

  it("app/**/*.tsx has no hex colour literals", () => {
    const offenders = walk("app")
      .filter((f) => !SCAFFOLD_ALLOWLIST.includes(f))
      .filter((f) => HEX_LITERAL.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });

  // Trip wire. The allowlist above is an exemption with an expiry date: it
  // exists only because the scaffold page still carries hex literals. The
  // moment that stops being true, this test fails and names the entry to
  // delete, so the exemption cannot outlive the reason for it.
  it.each(SCAFFOLD_ALLOWLIST)("%s still earns its allowlist entry", (file) => {
    const reason = `${file} no longer needs an exemption: delete it from SCAFFOLD_ALLOWLIST in this file so the hex rule covers it.`;
    expect(existsSync(file), reason).toBe(true);
    expect(HEX_LITERAL.test(readFileSync(file, "utf8")), reason).toBe(true);
  });
});
