import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SCREEN_COPY } from "../components/chat/copy.ts";
import { initialShellState, isHome, shellReducer, type ShellAction, type ShellState } from "../components/chat/shell-state.ts";
import type { ChatClientEvent } from "../lib/chat/client.ts";
import { CHIP_IDS } from "../lib/chat/input.ts";
import { CHAT_LOCALES } from "../lib/chat/request.ts";
import { ANSWER_BLOCK_TYPES } from "../lib/chat/response.ts";

const run = (actions: ShellAction[], from: ShellState = initialShellState) => actions.reduce(shellReducer, from);
const submit = (text = "hello?"): ShellAction => ({ type: "submit", id: "u1", text });
const event = (e: ChatClientEvent): ShellAction => ({ type: "event", id: "a1", event: e });

const limit = { limit: 10, used: 10, remaining: 0, resetAt: 1_700_000_000_000, retryAfterSeconds: 3600 };

describe("the two states of one screen (S14)", () => {
  it("starts in the home state, with no messages and an unknown counter", () => {
    expect(isHome(initialShellState)).toBe(true);
    expect(initialShellState).toMatchObject({ messages: [], status: "idle", counter: null });
  });

  it("leaves the home state on the first message and streams", () => {
    const state = run([submit("Tell me about Richard.")]);
    expect(isHome(state)).toBe(false);
    expect(state.status).toBe("streaming");
    expect(state.messages).toEqual([{ id: "u1", role: "user", text: "Tell me about Richard." }]);
  });

  it("appends the validated answer on done and returns to idle, carrying the attribution", () => {
    const state = run([
      submit(),
      event({ type: "sources", ids: ["4castly#_intro"], model: "m", counter: { limit: 10, used: 1, remaining: 9 } }),
      event({ type: "answer", partial: { blocks: [] } }),
      event({ type: "done", answer: { blocks: [{ type: "text", text: "Hi" }], degraded: false } }),
    ]);
    expect(state.status).toBe("idle");
    expect(state.messages[1]).toEqual({
      id: "a1", role: "assistant", blocks: [{ type: "text", text: "Hi" }], degraded: false, sources: ["4castly#_intro"],
    });
    expect(state.pendingSources).toEqual([]);
  });
});

describe("the counter", () => {
  it("updates from sources", () => {
    const state = run([submit(), event({ type: "sources", ids: [], model: "m", counter: { limit: 10, used: 3, remaining: 7 } })]);
    expect(state.counter).toEqual({ limit: 10, used: 3, remaining: 7 });
  });

  // The locally routed path carries no counter. Reading that as zero would reset the footer on a click that
  // cost nothing.
  it("keeps its value when a routed answer carries none", () => {
    const start = run([{ type: "counter", counter: { limit: 10, used: 4, remaining: 6 } }]);
    const state = run([submit(), event({ type: "sources", ids: [], model: "m", counter: {} })], start);
    expect(state.counter).toEqual({ limit: 10, used: 4, remaining: 6 });
  });

  it("is not erased by a failed read of the counter endpoint", () => {
    const start = run([{ type: "counter", counter: { limit: 10, used: 4, remaining: 6 } }]);
    expect(run([{ type: "counter", counter: null }], start).counter).toEqual({ limit: 10, used: 4, remaining: 6 });
  });
});

describe("the S7 limit state is reachable and distinct", () => {
  it("a 429 becomes the limit status, with the card's facts and the spent counter", () => {
    const state = run([submit(), event({ type: "limit", limit })]);
    expect(state.status).toBe("limit");
    expect(state.limit).toEqual(limit);
    expect(state.counter).toEqual({ limit: 10, used: 10, remaining: 0 });
  });

  it("is not the same status as an outage or a pipeline error", () => {
    const outage = run([submit(), event({ type: "unavailable" })]);
    const failed = run([submit(), event({ type: "error", reason: "pipeline" })]);
    expect(outage.status).toBe("unavailable");
    expect(failed.status).toBe("error");
    expect(outage.limit).toBeNull();
  });

  it("clears the limit facts when the visitor sends again", () => {
    const state = run([submit(), event({ type: "limit", limit }), submit("again")]);
    expect(state.limit).toBeNull();
    expect(state.status).toBe("streaming");
  });
});

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
  );

describe("the screen's source", () => {
  const page = readFileSync("app/page.tsx", "utf8");
  const blocks = readFileSync("components/chat/blocks.tsx", "utf8");

  it("replaced the create-next-app scaffold", () => {
    expect(page).not.toMatch(/create-next-app|next\.svg|vercel\.svg|Deploy Now/);
    expect(page).toMatch(/ChatShell/);
  });

  // Trip wire for the Next 16 + cacheComponents rule: `export const dynamic` fails the build outright.
  it("is a server component and sets no segment config", () => {
    expect(page).not.toMatch(/^\s*["']use client["']/m);
    expect(page).not.toMatch(/^\s*export const (dynamic|runtime)\b/m);
  });

  it("has exactly one client boundary for state: the shell", () => {
    const clientFiles = files("components").filter((f) => /^\s*["']use client["']/m.test(readFileSync(f, "utf8")));
    expect(clientFiles.map((f) => f.split("/").pop()).sort()).toEqual(["chat-input.tsx", "chat-shell.tsx", "chips.tsx"]);
    expect(readFileSync("components/chat/chat-shell.tsx", "utf8")).toMatch(/useReducer/);
  });

  it("uses the display tokens for the hero, with the mobile size at narrow widths", () => {
    const home = readFileSync("components/chat/home-screen.tsx", "utf8");
    expect(home).toMatch(/text-hero-display-mobile/);
    expect(home).toMatch(/md:text-hero-display/);
    expect(home).toMatch(/bg-glow/);
  });

  it("renders every block type, with no default branch to hide a new one (S5)", () => {
    for (const type of ANSWER_BLOCK_TYPES) expect(blocks, type).toContain(`"${type}"`);
    expect(blocks).not.toMatch(/\bdefault:/);
  });

  it("routes the chip and typed text into one submit (S6: not a separate code path)", () => {
    const shell = readFileSync("components/chat/chat-shell.tsx", "utf8");
    expect(shell.match(/buildChatRequest\(/g)).toHaveLength(1);
    expect(shell).toMatch(/kind: "chip"/);
    expect(shell).toMatch(/kind: "text"/);
  });

  it("imports no node:fs in anything the browser or the server bundle loads", () => {
    for (const file of [...files("components"), "app/page.tsx", "lib/chat/client.ts", "lib/chat/input.ts", "lib/chat/route-input.ts"]) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/node:fs|from "fs"/);
    }
  });
});

describe("copy", () => {
  it.each(CHAT_LOCALES)("has a label and a hint for every chip in %s", (locale) => {
    for (const chip of CHIP_IDS) {
      expect(SCREEN_COPY[locale].chips[chip].label.length).toBeGreaterThan(0);
      expect(SCREEN_COPY[locale].chips[chip].hint.length).toBeGreaterThan(0);
    }
  });

  it("renders the counter in the design's wording", () => {
    expect(SCREEN_COPY.en.counter(10, 10)).toBe("10 / 10 messages used for this IP");
  });
});
