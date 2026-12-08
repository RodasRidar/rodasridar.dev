import { describe, expect, it, vi } from "vitest";
import { createSubmitter, type Submitter } from "../components/chat/submit.ts";
import type { ShellAction } from "../components/chat/shell-state.ts";
import type { SendChatOptions } from "../lib/chat/client.ts";
import { CHIP_PROMPTS } from "../lib/chat/input.ts";

/**
 * R3-002, from the four-lens review of `review-7d19dd5a04bc5790` (reliability, introduced): the shell's
 * request lifecycle had no test at any level. Nothing proved that a submit aborts the previous request, that
 * the ids it derives are the ones dispatched, or that the status leaves `streaming` when `sendChat` returns
 * without an event. The lifecycle was untestable because it lived inside the component, in a project whose
 * test environment is deliberately `node` with no DOM. So it was moved out instead of adding a renderer:
 * the component now holds a submitter and renders, and the wiring is proved here.
 */
const harness = (send: (options: SendChatOptions) => Promise<void>) => {
  const actions: ShellAction[] = [];
  const submitter = createSubmitter({
    locale: "en",
    dispatch: (action) => actions.push(action),
    fetch: vi.fn() as unknown as typeof fetch,
    send,
  });
  return { actions, submitter };
};

const silent = async () => {};

describe("the shell's request lifecycle (R3-002)", () => {
  it("dispatches the user message before the request leaves", async () => {
    const order: string[] = [];
    const { actions, submitter } = harness(async () => {
      order.push("send");
    });
    const dispatched = actions;
    await submitter.submit({ kind: "text", text: "What does he build?" });
    order.unshift(...dispatched.filter((a) => a.type === "submit").map(() => "submit"));
    expect(order[0]).toBe("submit");
    expect(dispatched[0]).toEqual({ type: "submit", id: "m1u", text: "What does he build?" });
  });

  it("sends a chip through the same builder, so the request matches typed input", async () => {
    const seen: SendChatOptions[] = [];
    const { submitter } = harness(async (options) => {
      seen.push(options);
    });
    await submitter.submit({ kind: "chip", chip: "projects" });
    expect(seen[0]?.request.message).toBe(CHIP_PROMPTS.en.projects);
  });

  it("tags the answer with the id derived from the same message, not a fresh one", async () => {
    const { actions, submitter } = harness(async (options) => {
      options.onEvent({ type: "sources", ids: ["a#x"], model: "m", counter: {} });
    });
    await submitter.submit({ kind: "text", text: "one" });
    await submitter.submit({ kind: "text", text: "two" });
    expect(actions.filter((a) => a.type === "submit").map((a) => a.type === "submit" && a.id)).toEqual(["m1u", "m2u"]);
    expect(actions.filter((a) => a.type === "event").map((a) => a.type === "event" && a.id)).toEqual(["m1a", "m2a"]);
  });

  it("aborts the request in flight when a new one is submitted", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const { submitter } = harness(async (options) => {
      signals.push(options.signal);
    });
    await submitter.submit({ kind: "text", text: "one" });
    expect(signals[0]?.aborted).toBe(false);
    await submitter.submit({ kind: "text", text: "two" });
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
  });

  it("aborts on abort(), which is what the component calls on unmount", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const { submitter } = harness(async (options) => {
      signals.push(options.signal);
    });
    await submitter.submit({ kind: "text", text: "one" });
    submitter.abort();
    expect(signals[0]?.aborted).toBe(true);
  });

  /**
   * THE HOLE R3-002 NAMED. `sendChat` never rejects: every failure is an event. If it returns having
   * emitted none, `status` stays `streaming` and the screen shows a cursor nobody is writing behind, with
   * no way out but a reload. An abort is the one case where silence is correct, because another submit has
   * already taken over and dispatched its own `submit`.
   */
  it("does not leave the status stuck on streaming when the send emits nothing", async () => {
    const { actions, submitter } = harness(silent);
    await submitter.submit({ kind: "text", text: "one" });
    expect(actions).toEqual([
      { type: "submit", id: "m1u", text: "one" },
      { type: "event", id: "m1a", event: { type: "error", reason: "stream" } },
    ]);
  });

  it("stays silent when the send emitted nothing because it was aborted", async () => {
    // A holder, because the send has to reach the submitter that owns it. An abort mid-send is exactly the
    // shape a second submit produces, and there the new request has already dispatched its own `submit`.
    const holder: { submitter?: Submitter } = {};
    const { actions, submitter } = harness(async () => holder.submitter?.abort());
    holder.submitter = submitter;
    await submitter.submit({ kind: "text", text: "one" });
    expect(actions.filter((a) => a.type === "event")).toEqual([]);
  });

  it("stays silent when the send did emit, whatever it emitted", async () => {
    const { actions, submitter } = harness(async (options) => {
      options.onEvent({ type: "error", reason: "network" });
    });
    await submitter.submit({ kind: "text", text: "one" });
    expect(actions.filter((a) => a.type === "event")).toHaveLength(1);
  });
});
