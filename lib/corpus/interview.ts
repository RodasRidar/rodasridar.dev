/**
 * The corpus-authoring interview (T16, S2): a protected route that interviews the owner and PROPOSES markdown.
 *
 * What it deliberately is not
 * - It never writes. S2 says output is proposed, the owner reviews, the owner commits; this module has no
 *   `node:fs` import (a filesystem call under `lib/` once made Turbopack trace the whole project into the
 *   server bundle, commit 2f49a07) and the parser that does read files is not imported either. The emitted
 *   frontmatter is validated with `frontmatterSchema` directly, which is filesystem-free.
 * - It is not stateful. The client sends the transcript so far; nothing is stored. The owner's raw answers
 *   are the one place real client names exist, so there must be no stored transcript to leak.
 * - It is not an auth provider. One user, one shared secret, compared in constant time.
 *
 * Inert without its secret: 404, never 401. A 401 advertises that the route exists on a deployment that
 * cannot use it. 401 means "configured, and yours is wrong or missing".
 *
 * Every dependency of the handler is REQUIRED, the secret reader and the scan included (006de2f): a caller
 * that forgets the guard cannot compile, instead of shipping an open route.
 *
 * Errors and logs name an error TYPE, never a message: a message can carry a URL, a header value or a
 * transcript fragment, and the transcript is exactly what must not be echoed.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import denylistFile from "../../content/corpus/denylist.json" with { type: "json" };
import { compile, scanText } from "./denylist-rules.ts";
import type { DenyHit, Denylist, DenylistFile } from "./denylist-rules.ts";
import { CORPUS_TYPES, frontmatterSchema } from "./schema.ts";
import type { Frontmatter } from "./schema.ts";

/** The request header that carries the shared secret. Never a query parameter: URLs end up in logs. */
export const SECRET_HEADER = "x-corpus-secret";

/** The environment variable that holds the secret. Name only; the value is never read by this module. */
export const SECRET_ENV = "CORPUS_INTERVIEW_SECRET";

const MAX_TURNS = 80;
const MAX_CONTENT_CHARS = 8000;

// ---------------------------------------------------------------------------------------------------------
// The scan, and the statement of what it cannot do
// ---------------------------------------------------------------------------------------------------------

const committed = compile(denylistFile as DenylistFile, "committed", "content/corpus/denylist.json");
const committedDenylist: Denylist = {
  rules: committed,
  committedCount: committed.length,
  // The specific-term layer is gitignored, so it does not exist at runtime. Stating it as absent is the point.
  localCount: 0,
  localPresent: false,
};

/** The runtime scan: the committed structural layer only. */
export const scanCommitted = (text: string): DenyHit[] => scanText(text, committedDenylist);

/**
 * Returned with EVERY scan result. A clean scan must never read as "no client names found": for acronyms and
 * contracted names the scan genuinely cannot tell, so silence there would be a false assurance. Naming the
 * uncovered half is the standing rule applied to this route.
 *
 * ONE CONSEQUENCE, measured, because it looks like a leak and is not: this text names real brands as
 * EXAMPLES, so every response contains words like "Scotiabank" whatever the input was. A caller cannot
 * therefore grep a response for a brand to decide whether its input leaked, and a test asserting "the
 * response never echoes the matched text" must use a fictional brand that appears nowhere here. The examples
 * stay: "names ending in 'bank'" teaches the owner less than naming one, and the owner is the only reader.
 */
export const SCAN_LIMITS = {
  checked: [
    "salary and compensation wording",
    "bank names with a recognisable shape: 'Banco <Name>', 'Bank of <Name>'",
    "compound bank brands: names ending in 'bank' (for example Scotiabank) and names starting with 'Banc' (for example Bancomer)",
  ],
  cannotCheck: [
    "acronym bank names (for example BBVA, HSBC, BCP): an acronym cannot be told from any other acronym",
    "contracted bank names (for example Banorte, Itau, Davivienda): they cannot be told from any other capitalised word",
    "any specific client name: that list is gitignored, so it is absent at runtime and in CI",
  ],
  note: "A clean scan is NOT a statement that no client name is present. Read the text yourself before committing it.",
} as const;

// ---------------------------------------------------------------------------------------------------------
// Request and draft shapes
// ---------------------------------------------------------------------------------------------------------

const turnSchema = z.strictObject({
  role: z.enum(["user", "assistant"]),
  content: z.string().min(1).max(MAX_CONTENT_CHARS),
});

const requestSchema = z.strictObject({
  mode: z.enum(["ask", "draft"]),
  transcript: z.array(turnSchema).max(MAX_TURNS),
  /** Optional hint for the draft's `type`; the model may still choose another. */
  type: z.enum(CORPUS_TYPES).optional(),
});

export type InterviewTurn = z.infer<typeof turnSchema>;

/** What the model is asked to produce for a draft. Frontmatter the route owns (`lang`, `updated`) is not here. */
export const draftSchema = z.strictObject({
  id: z.string(),
  title: z.string(),
  type: z.enum(CORPUS_TYPES),
  body: z.string().min(1),
});
export type Draft = z.infer<typeof draftSchema>;

export type InterviewDeps = {
  /** Reads the secret per request. `undefined` (or blank) means the route is inert. REQUIRED. */
  getSecret: () => string | undefined;
  /** The denylist scan. REQUIRED: a handler built without it must not compile. */
  scan: (text: string) => DenyHit[];
  /** Next interview question for the transcript so far. */
  askNext: (transcript: readonly InterviewTurn[]) => Promise<string>;
  /** A document draft for the transcript so far. */
  draftDocument: (transcript: readonly InterviewTurn[], typeHint: Frontmatter["type"] | undefined) => Promise<Draft>;
  /** Today as YYYY-MM-DD, for the `updated` field. */
  today: () => string;
};

// ---------------------------------------------------------------------------------------------------------
// Protection
// ---------------------------------------------------------------------------------------------------------

/**
 * Constant-time comparison. Both sides are hashed to a fixed length first, so `timingSafeEqual` (which throws
 * on unequal lengths) is always given equal-length inputs and the length of the real secret is not learnable
 * from how long a rejection takes.
 */
export function secretsMatch(expected: string, provided: string): boolean {
  const a = createHash("sha256").update(expected).digest();
  const b = createHash("sha256").update(provided).digest();
  return timingSafeEqual(a, b);
}

const NO_STORE = { "Cache-Control": "no-store" };
const json = (body: unknown, status: number) => Response.json(body, { status, headers: NO_STORE });

// ---------------------------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------------------------

/** One line, no surrounding quotes: the corpus reader's frontmatter is flat `key: value`. */
function oneLine(value: string): string {
  return value.replace(/\s+/gu, " ").trim().replace(/^["']+|["']+$/gu, "").trim();
}

export function renderMarkdown(frontmatter: Frontmatter, body: string): string {
  return [
    "---",
    `id: ${frontmatter.id}`,
    `title: ${frontmatter.title}`,
    `type: ${frontmatter.type}`,
    `lang: ${frontmatter.lang}`,
    `updated: ${frontmatter.updated}`,
    "---",
    "",
    body.trim(),
    "",
  ].join("\n");
}

type Refusal = { source: "transcript"; turn: number; rule: string; layer: DenyHit["layer"]; line: number }
  | { source: "output"; rule: string; layer: DenyHit["layer"]; line: number };

function scanTranscript(transcript: readonly InterviewTurn[], scan: InterviewDeps["scan"]): Refusal[] {
  return transcript.flatMap((turn, index) =>
    scan(turn.content).map((hit) => ({
      source: "transcript" as const,
      turn: index + 1,
      rule: hit.rule,
      layer: hit.layer,
      line: hit.line,
    })),
  );
}

/**
 * One builder, TWO situations that must not be described in the same words. A transcript hit means the owner's
 * own text tripped the scan and the model was never called. An output hit means the model's question or draft
 * did, so there is nothing of the owner's to rewrite and the model already ran. Saying "nothing was sent to
 * the model" in that case misreports what happened, which a review caught because the tests pinned the status
 * and the hit source but never the reason.
 */
const refusal = (hits: Refusal[]) => {
  const fromOwner = hits.some((hit) => hit.source === "transcript");
  return json(
    {
      status: "refused",
      reason: fromOwner
        ? "The denylist matched your own text. Nothing was sent to the model and nothing is emitted. Rewrite " +
          "the flagged turn (for example 'a top-5 Mexican bank') and send it again. The matched text is not " +
          "repeated here."
        : "The denylist matched what the MODEL produced, not your text; the model ran and its output is " +
          "discarded. Nothing is emitted. Send the same request again, or name the subject differently. The " +
          "matched text is not repeated here.",
      hits,
      scan: { clean: false, limits: SCAN_LIMITS },
    },
    422,
  );
};

// ---------------------------------------------------------------------------------------------------------
// The handler
// ---------------------------------------------------------------------------------------------------------

export function createInterviewHandler(deps: InterviewDeps): (request: Request) => Promise<Response> {
  return async function POST(request: Request): Promise<Response> {
    // 1. Protection. Reading a header is also what makes this handler dynamic under `cacheComponents`.
    const secret = deps.getSecret()?.trim();
    if (!secret) return new Response(null, { status: 404, headers: NO_STORE });
    const provided = request.headers.get(SECRET_HEADER);
    if (provided === null || !secretsMatch(secret, provided)) {
      return json({ status: "unauthorized" }, 401);
    }

    // 2. Input.
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      return json({ status: "invalid_request", reason: "The body must be JSON." }, 400);
    }
    const parsed = requestSchema.safeParse(raw);
    if (!parsed.success) {
      const fields = [
        ...new Set(
          parsed.error.issues.flatMap((issue) =>
            // An unrecognized key carries an EMPTY path, so the generic fallback used to answer "body" for the
            // likeliest mistake of all: a mistyped field name. The names live in `issue.keys`.
            issue.code === "unrecognized_keys" ? issue.keys : [issue.path.join(".") || "body"],
          ),
        ),
      ];
      return json({ status: "invalid_request", reason: "The body does not match the expected shape.", fields }, 400);
    }
    const { mode, transcript, type } = parsed.data;
    if (mode === "draft" && !transcript.some((turn) => turn.role === "user")) {
      return json({ status: "invalid_request", reason: "A draft needs at least one answer from the owner." }, 400);
    }

    // 3. The scan runs BEFORE the model sees anything: the transcript holds the owner's unsanitized words.
    const inputHits = scanTranscript(transcript, deps.scan);
    if (inputHits.length > 0) return refusal(inputHits);

    // 4. The model.
    try {
      if (mode === "ask") {
        // A model that answers whitespace used to produce `status: "ok"` with an empty question: a success the
        // owner cannot act on. The draft body has `min(1)`; the question had nothing.
        //
        // The TRIM belongs here, not only in the route that wires the real model. The first version of this
        // guard tested `length === 0` and relied on `route.ts` having trimmed already -- so a whitespace-only
        // answer walked straight through the handler, which is where the rule actually lives. A guard that
        // depends on one caller tidying up first is not a guard; its own test caught it.
        const question = (await deps.askNext(transcript)).trim();
        if (question.length === 0) {
          return json({ status: "model_unusable", reason: "The model returned an empty question. Ask again." }, 502);
        }
        const hits = deps.scan(question).map((hit) => ({ source: "output" as const, ...hit }));
        if (hits.length > 0) return refusal(hits);
        return json({ status: "ok", mode, question, scan: { clean: true, limits: SCAN_LIMITS } }, 200);
      }

      const draft = await deps.draftDocument(transcript, type);
      const frontmatter = frontmatterSchema.safeParse({
        id: draft.id.trim(),
        title: oneLine(draft.title),
        type: draft.type,
        lang: "en",
        updated: deps.today(),
      });
      if (!frontmatter.success) {
        const fields = [...new Set(frontmatter.error.issues.map((issue) => issue.path.join(".") || "frontmatter"))];
        return json(
          { status: "draft_invalid", reason: "The model's draft would fail the corpus linter. Ask again.", fields },
          502,
        );
      }
      const markdown = renderMarkdown(frontmatter.data, draft.body);
      // The WHOLE emitted file is scanned, frontmatter included: a model can name a bank it knows.
      const hits = deps.scan(markdown).map((hit) => ({ source: "output" as const, ...hit }));
      if (hits.length > 0) return refusal(hits);
      return json(
        {
          status: "ok",
          mode,
          markdown,
          filename: `${frontmatter.data.id}.md`,
          review:
            "Proposed, not written. Read it, fix it, then save it under content/corpus/ and run `pnpm corpus:lint` yourself.",
          scan: { clean: true, limits: SCAN_LIMITS },
        },
        200,
      );
    } catch (error) {
      // The type only: a message can carry a URL, a header value or a transcript fragment.
      console.error(`[corpus-interview] model call failed: ${error instanceof Error ? error.name : "unknown"}`);
      return json({ status: "error", code: "model_unavailable" }, 502);
    }
  };
}
