/**
 * The interaction level of an answer (S5, T11): which of the three kinds of answer the visitor is reading.
 *
 *   scripted    answered without the model: the router's Contact card and greeting, the off-topic refusal,
 *               the output guard's fixed refusal
 *   structured  a model answer carrying any non-`text` block (cards, a grid, a timeline)
 *   free        a model answer carrying only `text` blocks: the open RAG answer
 *
 * The owner confirmed on 2026-12-08 that L1's "3 niveles de interacción" are this response axis, and that
 * the UI labels them, one label per answer, because the progression is what the page exists to demonstrate.
 *
 * PROVENANCE, NOT SHAPE
 * The level is decided where the answer is produced and travels on `done`. It is never read back off the
 * blocks, and this is not taste: the shapes collide. A `contact_card` is either the router's local answer or
 * a model's structured one, and a `text` block is the scripted greeting, the deterministic refusal, a
 * degraded fallback, or a genuine free answer. Inferring from `block.type` would label the refusal "off-script
 * RAG" and the router's card a structured model answer, both false statements about the engineering the page
 * is showing. A consumer cannot re-derive from a value what only its producer knows (R3-001, the finding of
 * T10's four-lens review that made the same point about `degraded`).
 *
 * A DEGRADED ANSWER HAS NO LEVEL
 * Calling a failure "free RAG" would be false and calling it scripted would be another falsehood, so the
 * answer is simply unlabelled and the UI shows its degraded notice instead. The rule lives here, once, and
 * covers both origins: it is not left to each emission point to remember.
 *
 * Pure: no React, no I/O. Imported by the handler (which decides) and the client (which validates).
 */
import type { AnswerBlock } from "./response.ts";

/** The three levels, in the order the label numbers them (1, 2, 3). */
export const ANSWER_LEVELS = ["scripted", "structured", "free"] as const;

export type AnswerLevel = (typeof ANSWER_LEVELS)[number];

/** Narrowing for a value that crossed the wire. An unknown string is no level, never a crash or a guess. */
export function isAnswerLevel(value: unknown): value is AnswerLevel {
  return typeof value === "string" && (ANSWER_LEVELS as readonly string[]).includes(value);
}

export type LevelInput = {
  /** Who wrote the answer: the server's own code (`scripted`) or the language model (`model`). */
  origin: "scripted" | "model";
  blocks: readonly AnswerBlock[];
  degraded: boolean;
  /** True when the output guard replaced the model's answer with its fixed refusal. */
  blocked?: boolean;
};

/**
 * The level of an answer, or `undefined` when it has none (degraded).
 *
 * A blocked answer is scripted although a model produced the text that tripped the guard: what the visitor
 * reads is the server's fixed sentence, and crediting it to the model would be the off-topic mislabel again.
 */
export function answerLevelOf({ origin, blocks, degraded, blocked = false }: LevelInput): AnswerLevel | undefined {
  if (degraded) return undefined;
  if (origin === "scripted" || blocked) return "scripted";
  return blocks.some((block) => block.type !== "text") ? "structured" : "free";
}

/**
 * The payload of a `done` event. The one constructor, so the three emission points in `handler.ts` cannot
 * disagree about the wire shape. `level` is left OFF when there is none rather than sent as `null`: the
 * client treats a missing key and an unknown value identically, and a smaller payload says less to misread.
 */
export function doneData(input: LevelInput): { blocks: AnswerBlock[]; degraded: boolean; level?: AnswerLevel } {
  const level = answerLevelOf(input);
  return {
    blocks: [...input.blocks],
    degraded: input.degraded,
    ...(level !== undefined ? { level } : {}),
  };
}
