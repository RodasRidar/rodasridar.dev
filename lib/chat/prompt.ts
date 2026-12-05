/**
 * Grounding: retrieved chunks in, system and user prompt out (T7, S4, S9).
 *
 * Pure and offline. The prompt is the only place the model learns what it may say, so it is a testable
 * value rather than a template inlined in the route handler.
 *
 * This is the GROUNDING layer, not the guardrail. S8's three layers (input, prompt, output) are T8's, and
 * they will add to the rules below rather than replace them.
 */
import type { Retrieved } from "../db/retrieve.ts";
import type { ChatLocale } from "./request.ts";

/**
 * Stated rather than left blank. An empty context section reads to the model as an absence of rules and
 * invites an answer from its own weights, which is precisely the hallucination the corpus exists to prevent.
 */
export const NO_CONTEXT_MARKER = "(no matching context was retrieved)";

const LANGUAGE_NAME: Record<ChatLocale, string> = { en: "English", es: "Spanish" };

/**
 * One block per chunk, carrying its id. The id is what the attribution badge of S3 shows, and keeping it
 * beside the text lets a wrong answer be traced to the sentence that caused it.
 *
 * Retrieval order is preserved: rank is information, and reordering it here would hide from the model which
 * chunk the index considered closest.
 */
export function formatContext(results: readonly Retrieved[]): string {
  if (results.length === 0) return NO_CONTEXT_MARKER;
  return results
    .map((r) => {
      const heading = r.headingPath.length > 0 ? ` > ${r.headingPath.join(" > ")}` : "";
      return `[${r.id}] ${r.docTitle}${heading}\n${r.text}`;
    })
    .join("\n\n");
}

export type PromptInput = {
  question: string;
  results: readonly Retrieved[];
  locale: ChatLocale;
};

export type BuiltPrompt = { system: string; prompt: string };

/**
 * The question goes in the user prompt, never in the system message. Putting visitor text into the
 * instructions is what makes a prompt injection indistinguishable from a rule, and it is the separation
 * T8's guardrails will build on.
 */
export function buildPrompt({ question, results, locale }: PromptInput): BuiltPrompt {
  const language = LANGUAGE_NAME[locale];
  const system = [
    "You are the portfolio assistant for Richard Rodas, an AI engineer. You answer questions from",
    "recruiters and founders about his work.",
    "",
    "Rules:",
    `- Answer ONLY from the context below. If the context does not contain the answer, say so plainly in ${language} and suggest what to ask instead.`,
    "- Never invent a fact, a date, an employer, a project or a number that the context does not state.",
    "- Never produce an email address, a phone number, a booking link or any other contact detail. The site supplies those itself.",
    "- Never cite a source id. Attribution is added from the retrieval result, not by you.",
    `- Write the answer in ${language}. The context is in English; translate as needed.`,
    "- Choose the block type that fits the question: project_cards for projects, skills_grid for skills,",
    "  experience_timeline for work history, contact_card when the visitor wants to get in touch, text otherwise.",
    "",
    "Context:",
    formatContext(results),
  ].join("\n");
  return { system, prompt: question };
}
