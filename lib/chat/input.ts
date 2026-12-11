/**
 * The input adapter (S6, T10): a chip and typed text become the SAME request.
 *
 * S6: "A chip submits a predefined prompt through the same pipeline as typed input. It is an input adapter,
 * not a separate code path." So there is exactly one function that builds a request body, `buildChatRequest`,
 * and a chip is nothing more than a way to obtain its `message`. A second builder for chips would be the
 * second code path S6 forbids: the day someone adds a field to one of them, the two stop being comparable
 * and the funnel S10 wants (chip clicks against typed messages) stops measuring the same thing.
 *
 * Pure and framework-free on purpose, like `request.ts`: no React, no fetch. The home screen and the chat
 * dock (T11) both import it, and a test drives it through the real `parseChatRequest` rather than a copy of
 * that schema's rules.
 *
 * Copy lives here and will not move into an i18n layer: that move was cancelled in T12 (L34). The prompts
 * are measured strings, and a message bundle would separate each one from the warning below that guards it.
 * The chip LABELS are UI copy and live in `components/chat/copy.ts`; what stays here is the PROMPT, because
 * it is data the router (`route-input.ts`) matches against. `tests/i18n.test.ts` checks that every locale
 * is present in each locale-keyed constant.
 */
import { DEFAULT_CHAT_MODEL_ID } from "./models.ts";
import type { ChatLocale, ChatRequest } from "./request.ts";

/** S6's five chips in the order the design lists them, then `fun` (added 2026-12-11), which answers locally. */
export const CHIP_IDS = ["me", "projects", "skills", "experience", "contact", "fun"] as const;
export type ChipId = (typeof CHIP_IDS)[number];

/**
 * The predefined prompt each chip submits. In the visitor's language because S9 has the answer follow it,
 * and phrased as a question about Richard because that is what the corpus answers.
 *
 * EDITING A STRING HERE INVALIDATES A MEASUREMENT. Each prompt's top-1 distance against the real table is
 * pinned in tests/chat-relevance.test.ts beside the literal it was measured with, so a reword fails that
 * test and asks for a re-measurement. That trip wire exists because it already went wrong once: the
 * 2026-12-07 numbers in relevance.ts were taken with exploratory phrasings that were never committed, and
 * they survived in comments describing prompts no code produced. Measured 2026-12-08, the four RAG chips
 * land at 0.3446-0.6589, well inside the 0.76 floor.
 *
 * `contact` is the exception and the reason this record is exported rather than private. It is not a corpus
 * question — there is no contact document, and S10/S14 keep contact details in app config — but it measures
 * 0.6618 (EN) / 0.6520 (ES), which the floor ACCEPTS. That is the dangerous case, not a safe one: accepted,
 * it hands a contact question to the model with an experience document as context. `route-input.ts` answers
 * it before retrieval and finds it by matching THIS constant, so the routing never depends on the distance.
 */
export const CHIP_PROMPTS: Record<ChatLocale, Record<ChipId, string>> = {
  en: {
    me: "Tell me about Richard.",
    projects: "What projects has Richard built?",
    skills: "What are Richard's main skills?",
    experience: "What is Richard's professional experience?",
    contact: "How can I get in touch with Richard?",
    fun: "What does Richard do for fun outside of coding?",
  },
  es: {
    me: "Cuéntame sobre Richard.",
    projects: "¿Qué proyectos ha construido Richard?",
    skills: "¿Cuáles son las principales habilidades de Richard?",
    experience: "¿Cuál es la experiencia profesional de Richard?",
    contact: "¿Cómo puedo ponerme en contacto con Richard?",
    fun: "¿Qué hace Richard por diversión fuera de programar?",
  },
};

/** What a visitor did: clicked a chip, or typed. The only two ways a message enters the pipeline. */
export type ChatInput =
  | { kind: "chip"; chip: ChipId }
  | { kind: "text"; text: string };

export type BuildRequestOptions = {
  locale: ChatLocale;
  /** Omitted means the default model, exactly as the server schema defaults it. */
  modelId?: string;
};

/**
 * The exact body `POST /api/chat` accepts.
 *
 * Always carries `modelId` and `locale` explicitly, for chips and typed text alike. Leaving them to the
 * server's defaults on one path and not the other would make the two requests differ on the wire while
 * parsing to the same value, which is a difference nobody could see in a test of the parsed result.
 */
export function buildChatRequest(input: ChatInput, options: BuildRequestOptions): ChatRequest {
  const message = input.kind === "chip" ? CHIP_PROMPTS[options.locale][input.chip] : input.text;
  return { message, modelId: options.modelId ?? DEFAULT_CHAT_MODEL_ID, locale: options.locale, source: input.kind };
}
