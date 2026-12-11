import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ContactCard } from "../components/chat/contact-card.tsx";
import { SCREEN_COPY } from "../components/chat/copy.ts";
import {
  attributedDocuments,
  initialShellState,
  partialTextOf,
  shellReducer,
  type ShellAction,
  type ShellState,
} from "../components/chat/shell-state.ts";
import type { ChatClientEvent } from "../lib/chat/client.ts";
import { CONTACT_LINKS } from "../lib/contact.ts";
import { ANSWER_LEVELS } from "../lib/chat/level.ts";
import { ANSWER_BLOCK_TYPES } from "../lib/chat/response.ts";
import { CHAT_LOCALES } from "../lib/chat/request.ts";

const run = (actions: ShellAction[], from: ShellState = initialShellState) => actions.reduce(shellReducer, from);
const submit: ShellAction = { type: "submit", id: "u1", text: "hello?" };
const event = (e: ChatClientEvent): ShellAction => ({ type: "event", id: "a1", event: e });
const partial = (p: unknown) => event({ type: "answer", partial: p });
const text = [{ type: "text" as const, text: "Hi" }];

describe("the level on the assistant message (S5)", () => {
  it("carries the level the server sent", () => {
    const state = run([submit, event({ type: "done", answer: { blocks: text, degraded: false }, level: "free" })]);
    expect(state.messages[1]).toMatchObject({ role: "assistant", level: "free" });
  });

  it("carries none when the server sent none, and never invents one from the blocks", () => {
    const state = run([submit, event({ type: "done", answer: { blocks: [{ type: "contact_card" }], degraded: false } })]);
    expect(state.messages[1]).not.toHaveProperty("level");
  });
});

describe("attribution badge documents (S3)", () => {
  it("shows the document, not the chunk", () => {
    expect(attributedDocuments(["4castly#_intro"])).toEqual(["4castly"]);
  });

  it("does not repeat a document that contributed several chunks, and keeps rank order", () => {
    expect(attributedDocuments(["4castly#_intro", "rodasridar#about", "4castly#stack", "4castly#stack:2"])).toEqual([
      "4castly",
      "rodasridar",
    ]);
  });

  it("shows nothing for a scripted answer", () => {
    expect(attributedDocuments([])).toEqual([]);
  });

  it("tolerates an id with no section and an empty one", () => {
    expect(attributedDocuments(["solo", "", "#orphan"])).toEqual(["solo"]);
  });
});

describe("streaming partial text (S4)", () => {
  it("reads the text of a partial whose first block is a text block", () => {
    expect(partialTextOf({ blocks: [{ type: "text", text: "He builds" }] })).toBe("He builds");
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["a string", "text"],
    ["no blocks key", {}],
    ["blocks not an array", { blocks: "x" }],
    ["empty blocks", { blocks: [] }],
    ["a null first block", { blocks: [null] }],
    ["a structured first block", { blocks: [{ type: "project_cards", projects: [{ name: "4cas" }] }] }],
    ["a structured block that happens to carry a text field", { blocks: [{ type: "contact_card", text: "x" }] }],
    ["a text block with no text yet", { blocks: [{ type: "text" }] }],
    ["a text block with a non-string text", { blocks: [{ type: "text", text: 3 }] }],
    ["an empty text", { blocks: [{ type: "text", text: "" }] }],
  ])("shows the cursor alone for %s", (_name, value) => {
    expect(partialTextOf(value)).toBeUndefined();
  });

  it("puts the partial text in state while streaming, and the final answer replaces it on done", () => {
    const mid = run([submit, partial({ blocks: [{ type: "text", text: "He bui" }] })]);
    expect(mid.partialText).toBe("He bui");
    const grown = run([partial({ blocks: [{ type: "text", text: "He builds" }] })], mid);
    expect(grown.partialText).toBe("He builds");
    const done = run([event({ type: "done", answer: { blocks: text, degraded: false }, level: "free" })], grown);
    expect(done.partialText).toBeUndefined();
    expect(done.messages.at(-1)).toMatchObject({ blocks: text });
  });

  // A half-built project card renders as a card with missing fields and looks broken; partial prose reads
  // naturally. Structured blocks therefore appear on `done` only.
  it("never puts a structured partial in state", () => {
    const state = run([submit, partial({ blocks: [{ type: "project_cards", projects: [{ name: "4castly" }] }] })]);
    expect(state.partialText).toBeUndefined();
    expect(state.messages).toHaveLength(1);
  });

  it("clears the partial on every way a stream can end, and on the next submit", () => {
    const mid = run([submit, partial({ blocks: [{ type: "text", text: "He" }] })]);
    for (const e of [
      { type: "error", reason: "stream" } as const,
      { type: "unavailable" } as const,
      { type: "limit", limit: { limit: 10, used: 10, remaining: 0, resetAt: 1, retryAfterSeconds: 60 } } as const,
    ]) {
      expect(run([event(e)], mid).partialText, e.type).toBeUndefined();
    }
    expect(run([{ type: "submit", id: "u2", text: "again" }], mid).partialText).toBeUndefined();
  });
});

describe("copy for the thread (S5, S7, S14)", () => {
  it.each(CHAT_LOCALES)("%s labels every level, and the label starts with its number", (locale) => {
    const labels = SCREEN_COPY[locale].levels;
    expect(Object.keys(labels).sort()).toEqual([...ANSWER_LEVELS].sort());
    expect(labels.scripted).toMatch(/^\S+ 1 · /);
    expect(labels.structured).toMatch(/^\S+ 2 · /);
    expect(labels.free).toMatch(/^\S+ 3 · /);
  });

  it("keeps English and Spanish structurally complete", () => {
    const shape = (o: unknown): unknown =>
      typeof o === "function" ? "fn" : o && typeof o === "object" ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, shape(v)])) : typeof o;
    expect(shape(SCREEN_COPY.es)).toEqual(shape(SCREEN_COPY.en));
  });

  it.each(CHAT_LOCALES)("%s tells a visitor how long a spent window lasts, without a raw second count", (locale) => {
    const reset = SCREEN_COPY[locale].limitReset;
    expect(reset(3600)).toMatch(/1/);
    expect(reset(90)).toMatch(/2/);
    expect(reset(5)).toMatch(/1/);
    expect(reset(3600)).not.toMatch(/3600/);
  });

  // The design shows richard@rodas.dev while the real domain is rodasridar.dev, and the owner has not
  // confirmed the address (S14). Nothing that could be mistaken for one ships until they do.
  it("contains no email address in any locale", () => {
    expect(JSON.stringify(SCREEN_COPY)).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
  });
});

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : /\.(tsx?|css)$/.test(e.name) ? [join(dir, e.name)] : [],
  );
const read = (path: string) => readFileSync(path, "utf8");

/** Components have no renderer here, so their rules are pinned on their source, as home-screen.test.ts does. */
describe("the thread's source", () => {
  const blocks = read("components/chat/blocks.tsx");
  const thread = read("components/chat/thread.tsx");
  const shell = read("components/chat/chat-shell.tsx");
  const all = files("components").map((f) => [f, read(f)] as const);

  it("renders every block type through its own component, with no default branch", () => {
    for (const type of ANSWER_BLOCK_TYPES) expect(blocks, type).toContain(`case "${type}"`);
    expect(blocks).not.toMatch(/\bdefault:/);
    for (const [component, file] of [
      ["ProjectCards", "project-cards"],
      ["SkillsGrid", "skills-grid"],
      ["ExperienceTimeline", "experience-timeline"],
      ["ContactCard", "contact-card"],
      ["ProfileCard", "profile-card"],
      ["PhotoCard", "photo-card"],
    ]) {
      expect(blocks, component).toContain(`<${component}`);
      expect(read(`components/chat/${file}.tsx`), file).toMatch(new RegExp(`export function ${component}\\b`));
    }
  });

  it("no longer renders the one-line stand-in for a structured block", () => {
    expect(blocks).not.toMatch(/\{block\.type\}/);
  });

  it("lays out the grids the design asks for: 2x2 projects on a wide screen, skills as one column of pills", () => {
    const projects = read("components/chat/project-cards.tsx");
    const skills = read("components/chat/skills-grid.tsx");
    expect(projects).toMatch(/grid-cols-1[^"]*sm:grid-cols-2|grid-cols-1[^"]*md:grid-cols-2/);
    expect(skills).toMatch(/flex-col/);
    expect(skills).not.toMatch(/grid-cols-3/);
    expect(skills).toMatch(/rounded-pill bg-primary/);
  });

  // `contact_card` carries no address by design (response.ts). The owner's links live in lib/contact.ts and
  // nowhere else, so no component can invent or drift from them (S14); no booking script is ever loaded (S10).
  it("writes no contact address in any component and loads no booking script (S14, S10)", () => {
    for (const [file, src] of all) {
      expect(src, file).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
      expect(src, file).not.toMatch(/cal\.com|<script|next\/script|\.js["']/i);
    }
  });

  it("renders the owner's contact links, from lib/contact.ts, in the contact card", () => {
    const tree = JSON.stringify(ContactCard({ copy: SCREEN_COPY.en, note: "n", bookingEnabled: false }));
    expect(CONTACT_LINKS.map((l) => l.id)).toEqual(["email", "linkedin", "github"]);
    for (const link of CONTACT_LINKS) {
      expect(tree, link.id).toContain(link.href);
      expect(tree, link.id).toContain(link.text);
    }
    expect(read("components/chat/contact-card.tsx")).toMatch(/lib\/contact\.ts/);
    expect(CONTACT_LINKS.every((l) => l.href.startsWith("https://") || l.href.startsWith("mailto:"))).toBe(true);
  });

  // T13 filled the slots T11 left. The behaviour of the CTA itself is pinned in tests/booking.test.ts.
  it("puts the booking CTA in both the limit card and the contact card, in place of the empty slot", () => {
    expect(read("components/chat/limit-card.tsx")).toMatch(/<BookingCta/);
    expect(read("components/chat/contact-card.tsx")).toMatch(/<BookingCta/);
    expect(read("components/chat/limit-card.tsx")).not.toMatch(/data-slot="booking-cta"/);
    expect(read("components/chat/contact-card.tsx")).not.toMatch(/data-slot="booking-cta"/);
  });

  it("shows no level label and no source badges above or while writing an answer", () => {
    expect(thread).not.toMatch(/LevelLabel|SourcesBadge|level-label|sources-badge/);
    expect(existsSync("components/chat/level-label.tsx")).toBe(false);
    expect(existsSync("components/chat/sources-badge.tsx")).toBe(false);
  });

  it("never reads a level off a block type", () => {
    for (const [file, src] of all) {
      expect(src, file).not.toMatch(/level[^;\n]*block\.type|block\.type[^;\n]*level/i);
    }
  });

  it("shows the degraded notice for a degraded answer", () => {
    expect(thread).toMatch(/message\.degraded/);
    expect(thread).toMatch(/copy\.degradedNotice/);
  });

  it("keeps the limit card, the outage and the error as three different screens", () => {
    expect(thread).toMatch(/status === "limit"/);
    expect(thread).toMatch(/status === "unavailable"/);
    expect(thread).toMatch(/status === "error"/);
    expect(thread).toMatch(/<LimitCard/);
    expect(read("components/chat/limit-card.tsx")).not.toMatch(/copy\.(unavailable|error)\b/);
  });

  it("streams with the cursor token", () => {
    expect(thread).toMatch(/animate-blink-cursor/);
  });

  // Structured blocks appear on `done` only. The streaming article is the one place a partial could be
  // rendered, so it must not reach for the block renderer.
  it("renders no blocks while streaming: the streaming branch is text and cursor only", () => {
    const streaming = /status === "streaming"[\s\S]*?<\/article>/.exec(thread)?.[0] ?? "";
    expect(streaming).toContain("partialText");
    expect(streaming).not.toMatch(/BlockList|BlockView/);
  });

  it("makes the dock sticky, with a horizontally scrolling pill row", () => {
    expect(shell).toMatch(/sticky bottom-0/);
    const chips = read("components/chat/chips.tsx");
    expect(chips).toMatch(/no-scrollbar[^"]*overflow-x-auto|overflow-x-auto[^"]*no-scrollbar/);
  });

  // The test above would pass if the dock stayed sticky while the pills left it. Every part of S6's dock.
  it("keeps the pills, the input and the counter all inside the sticky dock", () => {
    const dock = /sticky bottom-0[\s\S]*$/.exec(shell)?.[0] ?? "";
    for (const part of ["<Chips", "<ChatInput", "<CounterLabel"]) expect(dock, part).toContain(part);
  });
});
