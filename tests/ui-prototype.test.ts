import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ReactElement, ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { Avatar } from "../components/chat/avatar.tsx";
import { BookingCta } from "../components/chat/booking-cta.tsx";
import { BrandLogo } from "../components/chat/brand-logo.tsx";
import { SCREEN_COPY } from "../components/chat/copy.ts";
import { AVATAR_IMAGE, PROJECT_IMAGES, projectImage, projectSlug } from "../components/chat/images.ts";
import { PROJECT_LINKS, projectLink } from "../components/chat/project-links.ts";
import { SiteHeader } from "../components/chat/site-header.tsx";
import { CHAT_LOCALES } from "../lib/chat/request.ts";

const read = (path: string) => readFileSync(path, "utf8");
const css = read("app/globals.css");

function elementsOf(node: ReactNode, out: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(node)) node.forEach((n) => elementsOf(n, out));
  else if (node && typeof node === "object" && "props" in node) {
    out.push(node as ReactElement);
    elementsOf((node.props as { children?: ReactNode }).children, out);
  }
  return out;
}

const tsx = (dir: string): string[] =>
  readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? tsx(path) : path.endsWith(".tsx") ? [path] : [];
  });
const sources = [...tsx("app"), ...tsx("components")];

describe("the image map", () => {
  const corpusIds = readdirSync("content/corpus/projects").map((f) => f.replace(/\.md$/, "")).sort();

  it("is keyed by corpus project id, one entry per project", () => {
    expect(Object.keys(PROJECT_IMAGES).sort()).toEqual(corpusIds);
  });

  it("points every non-null entry at a file that exists in public/", () => {
    for (const src of [AVATAR_IMAGE, ...Object.values(PROJECT_IMAGES)]) {
      if (src !== null) expect(existsSync(join("public", src)), String(src)).toBe(true);
    }
  });

  it("slugs a project name the way the corpus ids are written", () => {
    expect(projectSlug("4Castly")).toBe("4castly");
    expect(projectSlug("AI WhatsApp Chatbots")).toBe("ai-whatsapp-chatbots");
  });

  it("resolves every corpus project by its TITLE, which is the name a card carries", () => {
    for (const file of readdirSync("content/corpus/projects")) {
      const text = readFileSync(join("content/corpus/projects", file), "utf8");
      const id = /^id:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? "";
      const title = /^title:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? "";
      expect(projectImage(title), `${file}: title "${title}"`).toBe(PROJECT_IMAGES[id]);
    }
  });

  it("resolves a known project and answers null, never a path, for an unknown one", () => {
    expect(projectImage("Magrobot")).toBe(PROJECT_IMAGES.magrobot);
    expect(projectImage("A project the owner has no picture for")).toBeNull();
    expect(projectImage("")).toBeNull();
  });
});

describe("the project links", () => {
  const corpusIds = readdirSync("content/corpus/projects").map((f) => f.replace(/\.md$/, "")).sort();
  const titleOf = (id: string) => /^title:\s*(.+)$/m.exec(readFileSync(join("content/corpus/projects", `${id}.md`), "utf8"))?.[1]?.trim() ?? "";

  it("is keyed by corpus project id, one entry per project", () => {
    expect(Object.keys(PROJECT_LINKS).sort()).toEqual(corpusIds);
  });

  it("sends each public project to its own address", () => {
    expect(projectLink(titleOf("magrolabs"))).toBe("https://magrolabs.com");
    expect(projectLink(titleOf("4castly"))).toBe("https://4castlyai.vercel.app");
    expect(projectLink(titleOf("magrobot"))).toBe("https://github.com/RodasRidar/magrobot");
  });

  it("never links the private chatbots project, whatever name the card carries", () => {
    expect(projectLink(titleOf("ai-whatsapp-chatbots"))).toBeNull();
    expect(projectLink("AI WhatsApp Chatbots")).toBeNull();
  });

  it("answers null for an unknown project and only ever https otherwise", () => {
    expect(projectLink("A project the owner has no link for")).toBeNull();
    expect(projectLink("")).toBeNull();
    for (const href of Object.values(PROJECT_LINKS)) if (href !== null) expect(href.startsWith("https://")).toBe(true);
  });
});

describe("the avatar slot never renders a broken image", () => {
  it("falls back to the RR monogram when the map has no file", () => {
    const tree = Avatar({ src: null, alt: "", className: "size-8" });
    const types = elementsOf(tree).map((e) => e.type);
    expect(types).toContain(BrandLogo);
    expect(elementsOf(tree).some((e) => (e.props as { src?: unknown }).src !== undefined && e.type !== BrandLogo)).toBe(false);
  });

  it("renders the file when there is one", () => {
    const tree = Avatar({ src: "/images/richard-avatar.webp", alt: "", className: "size-8" });
    expect(elementsOf(tree).some((e) => (e.props as { src?: string }).src === "/images/richard-avatar.webp")).toBe(true);
    expect(elementsOf(tree).some((e) => e.type === BrandLogo)).toBe(false);
  });
});

describe("the Hire me button reuses the booking path (S10)", () => {
  const ctas = (enabled: boolean) =>
    elementsOf(SiteHeader({ locale: "en", bookingEnabled: enabled })).filter(
      (e) => e.type === BookingCta,
    ) as ReactElement<{ enabled: boolean; label: string; from: string }>[];

  it("is the booking CTA, handed the server's boolean", () => {
    for (const enabled of [true, false]) {
      const found = ctas(enabled);
      expect(found).toHaveLength(1);
      expect(found[0]!.props).toMatchObject({ enabled, label: SCREEN_COPY.en.hireMe, from: "header" });
    }
  });

  it("is rendered once by the layout, from the server's flag, and the shell marks which state is showing", () => {
    expect(read("app/[lang]/layout.tsx")).toMatch(/<SiteHeader[^>]*bookingEnabled=\{getBookingUrl\(\) !== undefined\}/);
    expect(read("components/chat/home-screen.tsx")).toMatch(/data-screen="home"/);
    expect(read("components/chat/chat-shell.tsx")).toMatch(/data-screen="chat"/);
  });

  it("is hidden when booking is disabled, because the CTA renders nothing", () => {
    expect(BookingCta({ label: "x", from: "header", enabled: false })).toBeNull();
  });

  it("links through /go/book and nowhere else", () => {
    const el = BookingCta({ label: "x", from: "header", enabled: true, icon: false }) as ReactElement<Record<string, string>>;
    expect(el.props.href).toBe("/go/book?from=header");
  });
});

describe("copy for the redesigned screen (S9: both locales)", () => {
  it("uses the prototype's short greeting", () => {
    expect(SCREEN_COPY.en.heroTitle).toBe("Hey, I'm Richard");
    expect(SCREEN_COPY.es.heroTitle).toBe("Hola, soy Richard");
  });

  it.each(CHAT_LOCALES)("%s has the new labels", (locale) => {
    const c = SCREEN_COPY[locale];
    for (const value of [c.hireMe, c.homeLabel, c.availability, c.images.avatar, c.images.logo]) {
      expect(value.trim().length).toBeGreaterThan(0);
    }
  });

  it("keeps the subtitle the owner wrote", () => {
    expect(SCREEN_COPY.en.heroSubtitle).toBe("A portfolio you talk to. Every answer comes from what I have actually written down.");
  });
});

describe("motion respects prefers-reduced-motion", () => {
  it("has one global reduced-motion block that stops every animation", () => {
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^@]*animation:\s*none\s*!important/);
  });

  it("never lifts an element on hover without the motion-safe variant", () => {
    const offenders = sources.filter((f) => /(?<!motion-safe:(?:enabled:)?)hover:-translate-y/.test(read(f)));
    expect(offenders).toEqual([]);
  });

  it("starts the avatar float only under motion-safe", () => {
    expect(read("components/chat/home-screen.tsx")).toMatch(/motion-safe:animate-float-avatar/);
  });
});

describe("the home screen carries the prototype's pieces", () => {
  const home = read("components/chat/home-screen.tsx");

  it("has the cropped RICHARD watermark, hidden from assistive tech", () => {
    expect(home).toMatch(/aria-hidden[^>]*>\s*<span[^>]*text-watermark-display[^>]*>\s*RICHARD/);
  });

  it("has the floating avatar with its availability dot", () => {
    expect(home).toMatch(/<Avatar/);
    expect(home).toMatch(/bg-success/);
  });

  it("keeps bg-glow, and the glow follows the prototype's two-stop radial", () => {
    expect(home).toMatch(/bg-glow/);
    expect(css).toMatch(/radial-gradient\(\s*circle at 50% 42%/);
  });
});

describe("the thread uses the prototype's bubble tokens", () => {
  const thread = read("components/chat/thread.tsx");
  it("does not hard-code white on the user bubble", () => {
    expect(thread).toMatch(/text-on-user-bubble/);
    expect(thread).not.toMatch(/text-white/);
  });
});

describe("what the prototype did that this site does not", () => {
  it("loads no external font or icon set, and ships no voice or model control", () => {
    for (const file of sources) {
      const src = read(file);
      expect(src, file).not.toMatch(/fonts\.googleapis|material-symbols|Gemini|GPT-4o|Claude 3|Web Speech/i);
    }
  });
});

/**
 * Tailwind reads source files as plain text, so a variant assembled at run time (`${PREFIX}:flex`) matches no
 * candidate and generates no CSS. The class then sits on the element and does nothing, with no error from the
 * build: that is how the chat header shipped without its sticky position, portrait and name.
 */
describe("every variant is written out in full", () => {
  it("never interpolates a class prefix or suffix", () => {
    for (const file of sources) {
      expect(read(file), file).not.toMatch(/\$\{[^}]+\}:[a-z[]|[a-z\]]:\$\{/);
    }
  });
});

describe("the top bar's brand (owner's decision)", () => {
  it("shows the RR logo and the name, and no portrait", () => {
    const header = read("components/chat/site-header.tsx");
    expect(header).toMatch(/<BrandLogo/);
    expect(header).toMatch(/Richard<span[^>]*> Rodas<\/span>/);
    expect(header).not.toMatch(/<Avatar|AVATAR_IMAGE/);
  });
});
