/**
 * Output guard (S8, layer 3): a deterministic denylist applied to what the model GENERATED.
 *
 * Layers 1 and 2 (authoring-time sanitization, the system prompt) cannot stop a model naming a bank it
 * knows from pre-training. This layer can, because it does not depend on the model obeying anything.
 *
 * Filesystem-free on purpose
 * The committed list arrives by a static JSON import and is compiled once at module load. Any `node:fs`
 * use in a runtime module under `lib/` made Turbopack trace the whole project into the server bundle
 * (commit 2f49a07); the trip wire in tests/chat-guard.test.ts keeps it that way. The compile and scan
 * logic is the corpus linter's own (`denylist-rules.ts`), so runtime and authoring cannot drift.
 *
 * The runtime list is the FULL committed list, never a subset
 * A narrower runtime list would be a second, weaker policy nobody chose. The cost is a known false
 * positive (`k-figure` matches "50k users") and a known hole (single-token bank brands; the specific-term
 * layer is gitignored and absent at runtime). Both are pinned by named tests as recorded limitations for
 * the owner to decide, not fixed here.
 *
 * Refusal text
 * It must not itself match the list: `salary-word` matches the bare word, so naming the topic would make
 * the refusal block itself. Idempotence is asserted in the tests.
 */
import denylistFile from "../../content/corpus/denylist.json" with { type: "json" };
import { compile, scanText } from "../corpus/denylist-rules.ts";
import type { Denylist, DenylistFile } from "../corpus/denylist-rules.ts";
import { textBlock } from "./response.ts";
import type { AnswerBlock, AnswerBlockType, ParsedAnswer } from "./response.ts";

/** Shown instead of any answer that hit the list. Deliberately generic: it must not echo the topic. */
export const REFUSAL_TEXT =
  "I can't help with that topic here. Ask me about my projects, skills or experience, or use the contact option.";

const committed = compile(denylistFile as DenylistFile, "committed", "content/corpus/denylist.json");
const denylist: Denylist = {
  rules: committed,
  committedCount: committed.length,
  localCount: 0,
  localPresent: false,
};

/** Every string a visitor can see, per block type. `Record` makes a new block type a compile error. */
const visibleStrings: { [T in AnswerBlockType]: (block: Extract<AnswerBlock, { type: T }>) => string[] } = {
  text: (b) => [b.text],
  project_cards: (b) => b.projects.flatMap((p) => [p.name, p.summary, ...p.stack, ...(p.url ? [p.url] : [])]),
  skills_grid: (b) => b.groups.flatMap((g) => [g.title, ...g.skills]),
  experience_timeline: (b) => b.entries.flatMap((e) => [e.role, e.organization, e.period, e.summary]),
  contact_card: (b) => (b.note ? [b.note] : []),
  profile_card: (b) => [b.name, b.headline, b.summary, ...(b.tags ?? []), ...(b.details ?? [])],
  photo_card: (b) => [b.title],
};

/** The block types the guard scans; the tests assert it equals `ANSWER_BLOCK_TYPES`. */
export const GUARDED_BLOCK_TYPES = Object.keys(visibleStrings) as AnswerBlockType[];

/**
 * The single matcher for BOTH the streaming scan and the final guard. They must never diverge: a scan that
 * is stricter than the decider replaces valid answers with a refusal, and one that is looser lets the
 * refusal arrive after the text it was meant to withhold (origin 336c477, and the verifier of 261562f).
 *
 * Text is normalised before matching, in three steps, each for a bypass that was measured to work:
 *
 *   NFKC                 full-width homoglyphs: "ｓａｌａｒｙ" passed, and reads identically to a visitor
 *   strip zero-width     "sala<U+200B>ry" passed
 *   collapse whitespace  `scanText` matches per line, which is right for a corpus file, but model output
 *                        breaks lines wherever it likes, so "Bank of\nMontreal" escaped the pattern
 *
 * RESIDUAL, pinned by tests rather than left to be discovered: letter separation ("s a l a r y") and
 * spelled-out amounts ("ninety thousand dollars") still pass. Stripping separators between single letters
 * would also match ordinary prose, and spelled-out numbers are a different problem. Layer 2's prompt rules
 * are the only defence against a visitor who asks the model to obfuscate on purpose.
 */
function normalise(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[​-‏⁠﻿]/gu, "")
    .replace(/\s+/gu, " ");
}

function rulesHitBy(strings: Iterable<string>): string[] {
  const names = new Set<string>();
  for (const text of strings) {
    for (const hit of scanText(normalise(text), denylist)) names.add(hit.rule);
  }
  return [...names];
}

const MAX_DEPTH = 12;

/** Every string reachable from `value`, tolerant of anything a half-built object can contain. */
function* allStrings(value: unknown, depth = 0, seen = new WeakSet<object>()): Generator<string> {
  if (typeof value === "string") {
    yield value;
    return;
  }
  if (value === null || typeof value !== "object" || depth > MAX_DEPTH || seen.has(value)) return;
  seen.add(value);
  let children: unknown[];
  try {
    children = Array.isArray(value) ? value : Object.values(value);
  } catch {
    return; // A throwing getter or proxy: skip it rather than break the stream.
  }
  for (const child of children) yield* allStrings(child, depth + 1, seen);
}

/**
 * Names of the rules a streaming PARTIAL (or any value) trips. Never throws.
 *
 * Walks every string it can reach instead of switching on block type, because a partial may be missing
 * `type`, hold half a block, or hold a block type added after this code. It is a superset of what
 * `guardAnswer` scans.
 *
 * Residual, stated honestly: a partial is a prefix. A term cut mid-word ("BBV", "sala") does not match
 * until a later partial completes it, so a truncated prefix can still reach the client before the match
 * fires. Scanning partials narrows the window; it does not close it.
 */
export function scanPartial(value: unknown): string[] {
  try {
    return rulesHitBy(allStrings(value));
  } catch {
    return [];
  }
}

export type GuardedAnswer = ParsedAnswer & {
  /** True when the answer was replaced by the refusal. */
  blocked: boolean;
  /** Names of the rules that fired. Names only: the matched text is never returned. */
  rules: string[];
};

function collect(block: AnswerBlock): string[] {
  const pick = visibleStrings[block.type] as (b: AnswerBlock) => string[];
  return pick(block);
}

/** Replace the whole answer with the refusal when any visible string hits the list; else pass it through. */
export function guardAnswer(answer: ParsedAnswer): GuardedAnswer {
  const rules = rulesHitBy(answer.blocks.flatMap(collect));
  if (rules.length === 0) return { ...answer, blocked: false, rules: [] };
  return { ...answer, blocks: [textBlock(REFUSAL_TEXT)], blocked: true, rules };
}
