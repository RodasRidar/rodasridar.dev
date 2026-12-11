/**
 * Structured answer payload (S5, T6).
 *
 * The chat does not return prose. The model returns a typed, validated payload and the frontend switches
 * on `type` to pick a component. This module owns the contract and nothing else: no provider, no network,
 * no React, so it is testable offline and importable from both the route handler and the client.
 *
 * Degradation, not failure
 * `parseAnswer` is total: every payload a provider can hand over comes back as a renderable answer. S5
 * requires a schema miss to degrade to a `text` block "rather than erroring the stream", so a bad payload
 * must never reach a `throw`. The degradation is flagged (`degraded`) and explained (`reason`) so T11 can
 * render it plainly and T14 can count it; a silent recovery would hide a model that stopped obeying the
 * schema, which is exactly the failure that looks like nothing.
 *
 * Whole-answer validation, on purpose
 * An invalid block degrades the WHOLE answer rather than being dropped from a list of good ones. Salvaging
 * per block would render a truncated answer with nothing on screen to say a part went missing.
 *
 * What the model is NOT allowed to supply
 * `contact_card` carries no email and no booking URL. Those are app configuration (S10's booking adapter,
 * S14's contact address), because a hallucinated contact address reaches a recruiter and looks correct.
 * Attribution is the same case: the chunk ids of the badge (S3) come from retrieval, never from the model.
 */
import { z } from "zod";

/**
 * The block types, in the order S5 lists them, then the two the owner added when he redesigned the "about
 * me" and "fun" answers (2026-12-11): `profile_card` and `photo_card`. The frontend switch is exhaustive
 * over this.
 */
export const ANSWER_BLOCK_TYPES = [
  "text",
  "project_cards",
  "skills_grid",
  "experience_timeline",
  "contact_card",
  "profile_card",
  "photo_card",
] as const;

/**
 * The photos a `photo_card` may show. A closed list, not a URL: like `contact_card`'s address, a picture is
 * app configuration (`components/chat/images.ts` maps each id to a file), so a model can only pick one the
 * owner put there and can never point the card at an address of its own.
 */
export const PHOTO_IDS = ["pastoruri"] as const;
export type PhotoId = (typeof PHOTO_IDS)[number];

export type AnswerBlockType = (typeof ANSWER_BLOCK_TYPES)[number];

/** Copy for a degraded answer. One place, so T12 can translate it and T11 can restyle it. */
export const DEGRADED_FALLBACK_TEXT = "I could not format that answer. Please ask again.";

const nonEmpty = z.string().trim().min(1);

/**
 * Unknown keys are stripped, not rejected. The corpus frontmatter is strict because an unknown key there
 * is an authoring typo worth catching; here it is a model that added a field, and dropping an otherwise
 * good answer to plain text over it costs the reader more than ignoring it.
 */
const textBlockSchema = z.object({ type: z.literal("text"), text: nonEmpty });

const projectCardsBlockSchema = z.object({
  type: z.literal("project_cards"),
  projects: z
    .array(
      z.object({
        name: nonEmpty,
        summary: nonEmpty,
        stack: z.array(nonEmpty),
        // A malformed URL degrades the whole answer rather than being quietly dropped from the card. The
        // model has no source of project links other than the corpus, so an unparseable one means it
        // invented a link, and a hallucinated href is worth a visible degradation.
        url: z.url().optional(),
      }),
    )
    .min(1),
});

const skillsGridBlockSchema = z.object({
  type: z.literal("skills_grid"),
  // The count of columns is not pinned here. S5's "three-column" is a layout decision; encoding it in the
  // data would make the model responsible for the CSS grid.
  groups: z.array(z.object({ title: nonEmpty, skills: z.array(nonEmpty).min(1) })).min(1),
});

const experienceTimelineBlockSchema = z.object({
  type: z.literal("experience_timeline"),
  entries: z
    .array(z.object({ role: nonEmpty, organization: nonEmpty, period: nonEmpty, summary: nonEmpty }))
    .min(1),
});

const contactCardBlockSchema = z.object({ type: z.literal("contact_card"), note: nonEmpty.optional() });

// The portrait is not in the payload: the card always shows the owner's picture from app configuration.
const profileCardBlockSchema = z.object({
  type: z.literal("profile_card"),
  name: nonEmpty,
  headline: nonEmpty,
  summary: nonEmpty,
  tags: z.array(nonEmpty).optional(),
  /** Paragraphs under the card, after the portrait and the summary. */
  details: z.array(nonEmpty).optional(),
});

const photoCardBlockSchema = z.object({ type: z.literal("photo_card"), title: nonEmpty, image: z.enum(PHOTO_IDS) });

export const answerBlockSchema = z.discriminatedUnion("type", [
  textBlockSchema,
  projectCardsBlockSchema,
  skillsGridBlockSchema,
  experienceTimelineBlockSchema,
  contactCardBlockSchema,
  profileCardBlockSchema,
  photoCardBlockSchema,
]);

/**
 * `blocks` has a floor of one. An empty array satisfies every per-item rule and renders an empty bubble:
 * an answer that is visibly broken and reports nothing.
 */
export const answerSchema = z.object({ blocks: z.array(answerBlockSchema).min(1) });

export type AnswerBlock = z.infer<typeof answerBlockSchema>;
export type Answer = z.infer<typeof answerSchema>;

export type ParsedAnswer = {
  blocks: AnswerBlock[];
  /** True when the payload failed the schema and was rebuilt as a single `text` block. */
  degraded: boolean;
  /** Present only when degraded: the validation issues, for logs and traces, not for the reader. */
  reason?: string;
};

export function textBlock(text: string): AnswerBlock {
  return { type: "text", text };
}

/** Readable, deterministic summary of why a payload was rejected. */
function describeIssues(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`).join("; ");
}

/**
 * Best prose available in a payload that failed the schema: the payload itself when it is a string, or a
 * string `text` field. Anything else has no prose to show, and inventing one would put words in the
 * model's mouth.
 */
function recoverText(payload: unknown): string | undefined {
  if (typeof payload === "string") return payload.trim() || undefined;
  if (payload && typeof payload === "object") {
    const text = (payload as { text?: unknown }).text;
    if (typeof text === "string") return text.trim() || undefined;
  }
  return undefined;
}

/**
 * Validate a model payload, degrading to a single `text` block instead of throwing.
 *
 * Total by contract: see the module note. The outer `catch` is the last resort for a payload that breaks
 * validation itself (a getter that throws, a proxy); without it this function's one guarantee would rest
 * on `safeParse` never throwing for any input, which is a coincidence, not a promise.
 */
export function parseAnswer(payload: unknown): ParsedAnswer {
  try {
    const result = answerSchema.safeParse(payload);
    if (result.success) return { blocks: result.data.blocks, degraded: false };
    return {
      blocks: [textBlock(recoverText(payload) ?? DEGRADED_FALLBACK_TEXT)],
      degraded: true,
      reason: describeIssues(result.error),
    };
  } catch (error) {
    return {
      blocks: [textBlock(DEGRADED_FALLBACK_TEXT)],
      degraded: true,
      reason: `answer validation threw: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
