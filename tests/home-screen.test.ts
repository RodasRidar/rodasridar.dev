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
  const page = readFileSync("app/[lang]/page.tsx", "utf8");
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

  /**
   * S6's "not a separate code path", asserted over the WHOLE screen rather than one file. It used to read
   * `chat-shell.tsx` alone and count one `buildChatRequest(` there; moving the lifecycle into `submit.ts`
   * for R3-002 broke it, and the fix is not to point it at the new file — a per-file count would pass again
   * while a second builder appeared next door. One call in all of `components/` is the real claim.
   */
  it("routes the chip and typed text into one builder (S6: not a separate code path)", () => {
    const calls = files("components").flatMap((f) => readFileSync(f, "utf8").match(/buildChatRequest\(/g) ?? []);
    expect(calls).toHaveLength(1);
    const shell = readFileSync("components/chat/chat-shell.tsx", "utf8");
    expect(shell).toMatch(/kind: "chip"/);
    expect(shell).toMatch(/kind: "text"/);
  });

  it("imports no node:fs in anything the browser or the server bundle loads", () => {
    // Every file of `app/` is walked rather than named: the route moved once already (T12), and a named
    // list would have kept passing while the new layout imported `node:fs` unseen.
    for (const file of [...files("components"), ...files("app").filter((f) => /\.tsx?$/.test(f)), "lib/chat/client.ts", "lib/chat/input.ts", "lib/chat/route-input.ts"]) {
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

/**
 * R4-001, from the four-lens review of `review-7d19dd5a04bc5790` (resilience, introduced).
 * The shell fires `GET /api/chat/limit` on mount and a submit independently produces a `sources` event
 * carrying a fresher counter. Nothing ordered the two: a slow peek landing after the event replaced
 * `used: 1` with the pre-admit `used: 0`, so the footer showed one message fewer than the server was
 * enforcing. A peek reading is never newer than a stream reading, so it may FILL an empty counter and
 * never overwrite one the stream has set.
 */
describe("a late peek cannot overwrite a counter the stream reported (R4-001)", () => {
  const sources = (counter: { limit: number; used: number; remaining: number }): ShellAction => ({
    type: "event",
    id: "a",
    event: { type: "sources", ids: [], model: "m", counter },
  });

  it("fills an empty counter from the peek, which is what the home footer is for", () => {
    const state = shellReducer(initialShellState, { type: "counter", counter: { limit: 10, used: 3, remaining: 7 } });
    expect(state.counter).toEqual({ limit: 10, used: 3, remaining: 7 });
  });

  it("ignores a peek that arrives after the stream has reported", () => {
    const streamed = shellReducer(initialShellState, sources({ limit: 10, used: 1, remaining: 9 }));
    expect(streamed.counter).toEqual({ limit: 10, used: 1, remaining: 9 });
    const late = shellReducer(streamed, { type: "counter", counter: { limit: 10, used: 0, remaining: 10 } });
    expect(late.counter).toEqual({ limit: 10, used: 1, remaining: 9 });
  });

  it("ignores a peek after the 429 counter too, which is the one that matters most", () => {
    const spent = shellReducer(initialShellState, {
      type: "event",
      id: "a",
      event: { type: "limit", limit: { limit: 10, used: 10, remaining: 0, resetAt: 1, retryAfterSeconds: 2 } },
    });
    expect(spent.counter).toEqual({ limit: 10, used: 10, remaining: 0 });
    const late = shellReducer(spent, { type: "counter", counter: { limit: 10, used: 4, remaining: 6 } });
    expect(late.counter).toEqual({ limit: 10, used: 10, remaining: 0 });
  });

  it("lets the stream keep updating itself after the first reading", () => {
    const first = shellReducer(initialShellState, sources({ limit: 10, used: 1, remaining: 9 }));
    const second = shellReducer(first, sources({ limit: 10, used: 2, remaining: 8 }));
    expect(second.counter).toEqual({ limit: 10, used: 2, remaining: 8 });
  });
});
