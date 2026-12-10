import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseCorpusDocument } from "../lib/corpus/parse.ts";
import { SCAN_LIMITS, SECRET_ENV, scanCommitted, secretsMatch } from "../lib/corpus/interview.ts";
import { FAKE_SECRET, GOOD_DRAFT, makeHandler, post, turn } from "./corpus-interview.ts";

// A fictional compound brand, matching the committed `bank-brand-suffix` shape. It is deliberately NOT one of
// the example names the limits text uses, so "the response never echoes the matched text" stays checkable.
const BANK = "Example" + "bank";
const owner = (content: string) => turn("user", content);

describe("protection: inert without the secret, 401 with a wrong one", () => {
  it("answers 404, not 401, when the secret variable is unset", async () => {
    const { handler, calls } = makeHandler({ getSecret: () => undefined });
    const response = await handler(post({ mode: "ask", transcript: [] }));
    expect(response.status).toBe(404);
    expect(calls.askNext).toBe(0);
  });

  it("treats a blank secret as unset", async () => {
    const { handler } = makeHandler({ getSecret: () => "   " });
    expect((await handler(post({ mode: "ask", transcript: [] }))).status).toBe(404);
  });

  it("answers 404 for an unset secret even when the request carries a header", async () => {
    const { handler } = makeHandler({ getSecret: () => undefined });
    expect((await handler(post({ mode: "ask", transcript: [] }, "anything"))).status).toBe(404);
  });

  it("answers 401 when the secret is configured and the request's is wrong", async () => {
    const { handler, calls } = makeHandler();
    const response = await handler(post({ mode: "ask", transcript: [] }, "not-the-secret"));
    expect(response.status).toBe(401);
    expect(calls.askNext).toBe(0);
  });

  it("answers 401 when the secret is configured and the request carries none", async () => {
    const { handler } = makeHandler();
    expect((await handler(post({ mode: "ask", transcript: [] }, null))).status).toBe(401);
  });

  it("does not accept the secret from a query string", async () => {
    const { handler } = makeHandler();
    const request = new Request(`https://example.com/api/corpus/interview?secret=${FAKE_SECRET}`, {
      method: "POST",
      body: JSON.stringify({ mode: "ask", transcript: [] }),
    });
    expect((await handler(request)).status).toBe(401);
  });

  it("never echoes the secret or the supplied value in a 401", async () => {
    const { handler } = makeHandler();
    const text = await (await handler(post({ mode: "ask", transcript: [] }, "supplied-wrong-value"))).text();
    expect(text).not.toContain("supplied-wrong-value");
    expect(text).not.toContain(FAKE_SECRET);
  });

  it("compares in constant time and tolerates a different length", () => {
    expect(secretsMatch("abc", "abc")).toBe(true);
    expect(secretsMatch("abc", "abd")).toBe(false);
    expect(secretsMatch("abc", "abcd")).toBe(false);
    expect(secretsMatch("abc", "")).toBe(false);
  });
});

describe("the real route wiring", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is a 404 with the variable unset and a 401 with a wrong secret", async () => {
    const { POST } = await import("../app/api/corpus/interview/route.ts");
    vi.stubEnv(SECRET_ENV, "");
    expect((await POST(post({ mode: "ask", transcript: [] }))).status).toBe(404);
    vi.stubEnv(SECRET_ENV, FAKE_SECRET);
    expect((await POST(post({ mode: "ask", transcript: [] }, "wrong"))).status).toBe(401);
    expect((await POST(post({ mode: "ask", transcript: [] }, null))).status).toBe(401);
  });
});

describe("a refusal says WHICH side tripped the scan, and an unusable answer is not a success", () => {
  /**
   * One builder serves two situations, and a review caught it describing both in the words of the first: a
   * transcript hit means the owner's text tripped the scan and the model never ran, while an output hit means
   * the MODEL produced the match, so there is nothing of the owner's to rewrite. The tests had pinned the
   * status and the hit source but never the reason, so the mismatch was unproved in either direction.
   */
  it("tells the owner it was THEIR text, and that the model never ran", async () => {
    const { handler, calls } = makeHandler();
    const body = await (await handler(post({ mode: "draft", transcript: [owner(`Built it at ${BANK}.`)] }))).json();
    expect(body.reason).toContain("your own text");
    expect(body.reason).toContain("Nothing was sent to the model");
    expect(calls.draftDocument).toBe(0);
  });

  it("tells the owner it was the MODEL, and does not ask them to rewrite anything", async () => {
    const { handler } = makeHandler({ askNext: async () => `Did you work at ${BANK}?` });
    const response = await handler(post({ mode: "ask", transcript: [owner("Ask me something.")] }));
    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.reason).toContain("what the MODEL produced");
    expect(body.reason).not.toContain("Nothing was sent to the model");
    expect(body.reason).not.toContain("your own text");
    // The model DID run, which is the fact the old single reason denied. The injected `askNext` replaces the
    // counting stub, so the proof is the hit's own source: the scan saw that text only because the model made it.
    expect(body.hits).toEqual([{ source: "output", rule: "bank-brand-suffix", layer: "committed", line: 1 }]);
    expect(JSON.stringify(body)).not.toContain(BANK);
  });

  it.each(["", "   ", "\n\t "])("answers 502, not a 200 with nothing in it, when the model returns %j", async (empty) => {
    const { handler } = makeHandler({ askNext: async () => empty });
    const response = await handler(post({ mode: "ask", transcript: [] }));
    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body.status).toBe("model_unusable");
    expect(body.question).toBeUndefined();
  });
});

describe("the 400 says WHICH field is wrong", () => {
  it("names a mistyped key instead of answering \"body\"", async () => {
    const { handler, calls } = makeHandler();
    // `type` is the wire field; `typeHint` is the internal parameter name, so this is the mistake a caller
    // driving the route by hand actually makes. Zod reports an unrecognized key with an EMPTY path.
    const response = await handler(post({ mode: "ask", transcript: [], typeHint: "project" } as never));
    expect(response.status).toBe(400);
    expect((await response.json()).fields).toEqual(["typeHint"]);
    expect(calls.askNext).toBe(0);
  });

  it("still falls back to \"body\" when the failure has no field to name", async () => {
    const { handler } = makeHandler();
    const response = await handler(post([] as never));
    expect(response.status).toBe(400);
    expect((await response.json()).fields).toEqual(["body"]);
  });
});

describe("the scan runs before anything is sent or emitted", () => {
  it("refuses a transcript carrying a denylisted term, naming the rule and line but not the text", async () => {
    const { handler, calls } = makeHandler();
    const response = await handler(
      post({ mode: "draft", transcript: [owner(`First line.\nI built it for ${BANK} last year.`)] }),
    );
    expect(response.status).toBe(422);
    const raw = await response.text();
    const body = JSON.parse(raw);
    expect(body.status).toBe("refused");
    expect(body.hits).toHaveLength(1);
    expect(body.hits[0]).toMatchObject({ source: "transcript", turn: 1, line: 2, layer: "committed" });
    expect(typeof body.hits[0].rule).toBe("string");
    expect(raw).not.toContain(BANK);
    expect(raw).not.toContain("markdown");
    // Nothing reached the model: the transcript holds the owner's unsanitized words.
    expect(calls.draftDocument).toBe(0);
  });

  it("refuses in ask mode too, before the model is called", async () => {
    const { handler, calls } = makeHandler();
    const response = await handler(post({ mode: "ask", transcript: [owner(`Worked with ${BANK}.`)] }));
    expect(response.status).toBe(422);
    expect(calls.askNext).toBe(0);
  });

  it("scans the assistant turns the client sends as well", async () => {
    const { handler } = makeHandler();
    const response = await handler(
      post({ mode: "ask", transcript: [turn("assistant", `Tell me about ${BANK}`), owner("ok")] }),
    );
    expect(response.status).toBe(422);
  });

  it("refuses a draft whose OUTPUT carries a denylisted term, and emits no markdown", async () => {
    const { handler } = makeHandler({
      draftDocument: async () => ({ ...GOOD_DRAFT, body: `Built for ${BANK}.` }),
    });
    const response = await handler(post({ mode: "draft", transcript: [owner("I built a forecasting service.")] }));
    expect(response.status).toBe(422);
    const raw = await response.text();
    const body = JSON.parse(raw);
    expect(body.hits[0]).toMatchObject({ source: "output" });
    expect(raw).not.toContain(BANK);
    expect(body.markdown).toBeUndefined();
  });

  it("scans the frontmatter as well as the body", async () => {
    const { handler } = makeHandler({ draftDocument: async () => ({ ...GOOD_DRAFT, title: `${BANK} migration` }) });
    const response = await handler(post({ mode: "draft", transcript: [owner("I built a forecasting service.")] }));
    expect(response.status).toBe(422);
  });

  it("refuses a question the model produced if it hits the list", async () => {
    const { handler } = makeHandler({ askNext: async () => `Did you work with ${BANK}?` });
    expect((await handler(post({ mode: "ask", transcript: [] }))).status).toBe(422);
  });
});

describe("emitted markdown", () => {
  it("parses and validates against the real corpus schema", async () => {
    const { handler } = makeHandler();
    const response = await handler(post({ mode: "draft", transcript: [owner("I built a forecasting service.")] }));
    expect(response.status).toBe(200);
    const body = await response.json();
    const parsed = parseCorpusDocument("proposed/example-project.md", body.markdown);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.frontmatter).toEqual({
      id: "example-project",
      title: "Example Project",
      type: "project",
      lang: "en",
      updated: "2026-12-09",
    });
    expect(parsed.body).toContain("A forecasting service the owner built.");
    expect(body.filename).toBe("example-project.md");
  });

  it("forces lang en and the route's own date, whatever the model returned", async () => {
    const { handler } = makeHandler({
      draftDocument: async () => ({ ...GOOD_DRAFT, lang: "es", updated: "1999-01-01" }) as typeof GOOD_DRAFT,
    });
    const body = await (await handler(post({ mode: "draft", transcript: [owner("x")] }))).json();
    expect(body.markdown).toContain("lang: en\n");
    expect(body.markdown).toContain("updated: 2026-12-09\n");
  });

  it("reports a draft the linter would reject instead of emitting it", async () => {
    const { handler } = makeHandler({ draftDocument: async () => ({ ...GOOD_DRAFT, id: "Not A Slug" }) });
    const response = await handler(post({ mode: "draft", transcript: [owner("x")] }));
    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body).toMatchObject({ status: "draft_invalid", fields: ["id"] });
    expect(body.markdown).toBeUndefined();
  });

  it("flattens a multi-line or quoted title so the frontmatter stays one line", async () => {
    const { handler } = makeHandler({ draftDocument: async () => ({ ...GOOD_DRAFT, title: '"Example\nProject"' }) });
    const body = await (await handler(post({ mode: "draft", transcript: [owner("x")] }))).json();
    const parsed = parseCorpusDocument("p.md", body.markdown);
    expect(parsed.ok && parsed.frontmatter.title).toBe("Example Project");
  });

  it("returns the next question in ask mode", async () => {
    const { handler } = makeHandler();
    const body = await (await handler(post({ mode: "ask", transcript: [] }))).json();
    expect(body).toMatchObject({ status: "ok", mode: "ask", question: "What problem did the project solve?" });
  });
});

describe("the scan's limits are part of every answer", () => {
  const assertLimits = (scan: { clean: boolean; limits: typeof SCAN_LIMITS }, clean: boolean) => {
    expect(scan.clean).toBe(clean);
    expect(scan.limits.checked.length).toBeGreaterThan(0);
    expect(scan.limits.cannotCheck.join(" ")).toMatch(/acronym/i);
    expect(scan.limits.cannotCheck.join(" ")).toMatch(/contracted/i);
    expect(scan.limits.cannotCheck.join(" ")).toMatch(/gitignored/i);
    expect(scan.limits.note).toMatch(/NOT a statement that no client name is present/);
  };

  it("on a clean draft", async () => {
    const { handler } = makeHandler();
    const body = await (await handler(post({ mode: "draft", transcript: [owner("x")] }))).json();
    assertLimits(body.scan, true);
  });

  it("on a clean question", async () => {
    const { handler } = makeHandler();
    assertLimits((await (await handler(post({ mode: "ask", transcript: [] }))).json()).scan, true);
  });

  it("on a refusal", async () => {
    const { handler } = makeHandler();
    const body = await (await handler(post({ mode: "ask", transcript: [owner(BANK)] }))).json();
    assertLimits(body.scan, false);
  });

  it("states what really is unreachable: an acronym and a contracted name pass the scan", () => {
    expect(scanCommitted("I built it for BBVA.")).toEqual([]);
    expect(scanCommitted("I built it for Banorte.")).toEqual([]);
    expect(scanCommitted(`I built it for ${BANK}.`).length).toBeGreaterThan(0);
  });
});

describe("statelessness and bundle safety", () => {
  const source = readFileSync(new URL("../lib/corpus/interview.ts", import.meta.url), "utf8");
  const route = readFileSync(new URL("../app/api/corpus/interview/route.ts", import.meta.url), "utf8");

  it("imports no filesystem module and never reads the file-reading parser", () => {
    for (const text of [source, route]) {
      expect(text).not.toMatch(/from\s+["']node:fs/);
      expect(text).not.toMatch(/from\s+["']fs["']/);
      expect(text).not.toMatch(/parse\.ts/);
      expect(text).not.toMatch(/\b(readFileSync|writeFileSync|writeFile|appendFile|mkdir)\b/);
    }
  });

  it("exports no segment config, which cacheComponents rejects", () => {
    expect(route).not.toMatch(/^export\s+const\s+(dynamic|runtime)\b/m);
  });

  it("rejects a malformed body with 400", async () => {
    const { handler } = makeHandler();
    expect((await handler(post({ mode: "nope", transcript: [] }))).status).toBe(400);
    expect((await handler(post({ mode: "draft", transcript: [] }))).status).toBe(400);
    const bad = new Request("https://example.com/x", {
      method: "POST",
      headers: { "x-corpus-secret": FAKE_SECRET },
      body: "not json",
    });
    expect((await handler(bad)).status).toBe(400);
  });

  it("reports a model failure by type only, with no message", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { handler } = makeHandler({
      askNext: async () => {
        throw new TypeError(`leaked ${BANK} https://example.com/secret`);
      },
    });
    const response = await handler(post({ mode: "ask", transcript: [] }));
    const raw = await response.text();
    expect(response.status).toBe(502);
    expect(raw).not.toContain(BANK);
    expect(spy.mock.calls.flat().join(" ")).toContain("TypeError");
    expect(spy.mock.calls.flat().join(" ")).not.toContain(BANK);
    spy.mockRestore();
  });
});
