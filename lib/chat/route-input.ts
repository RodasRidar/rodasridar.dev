/**
 * Pre-retrieval input routing (S6, S8, T10): which inputs never reach the corpus.
 *
 * THIS IS A MEASURED REQUIREMENT, NOT A PREFERENCE, AND ROUTING NEVER READS THE MEASUREMENT. The numbers
 * are in `relevance.ts` above `RELEVANCE_MAX_TOP_DISTANCE` and pinned per prompt in
 * `tests/chat-relevance.test.ts`. Three inputs are routed here:
 *
 * `contact`: there is NO contact document in the corpus (S10/S14 keep contact details in app config), so
 * nothing retrieval returns is an answer to it. Measured 2026-12-08 the committed prompt sits at 0.6618
 * (EN) / 0.6520 (ES) and the floor ACCEPTS it, which is the worse outcome: accepted, the question goes to
 * the model with an EXPERIENCE document as its context, and answering from the wrong source is what S8's
 * first layer exists to prevent. An earlier, uncommitted phrasing measured 0.8389 / 0.7791 and was refused;
 * that the verdict flips on wording is exactly why this router matches the chip's IDENTITY and not its
 * distance. A threshold is the wrong instrument for an input the corpus cannot answer at any distance.
 *
 * `fun`: the owner's photo and a two-sentence answer about the mountains. Not a corpus question either (no
 * document says it, and the photo is app configuration), so it is answered here, deterministically, and
 * matched on the chip's identity like `contact`. Added 2026-12-11 with the "fun" chip.
 *
 * `greeting`: also not a corpus question, and the floor splits it by language — "hi" admitted at 0.7413,
 * "hola" refused at 0.7834, both reproduced on 2026-12-08. Routed here so the two languages behave alike.
 *
 * The rule for adding another is the one that put these two here: the corpus cannot answer it AND a visitor
 * is expected to send it. Everything else, including the four other chips (0.3446-0.6589, comfortably
 * inside the floor), goes through retrieval. They are pinned as `retrieve` in the tests so nobody
 * "helpfully" routes them later and starts answering from a script what the corpus is there to answer.
 *
 * Matching is deliberately NARROW. A greeting counts only when the WHOLE message is a greeting: "hola, qué
 * proyectos tiene?" is a real question with a greeting in front, and answering it with "hello, here is what
 * I know" would drop the question. A wrong `retrieve` costs one ordinary message; a wrong `local` discards
 * what the visitor asked, so ambiguity resolves to `retrieve`.
 *
 * Pure: no React, no provider, no limiter. What the handler does with a routed answer (and that it costs no
 * message) is decided in `handler.ts`.
 */
import { CHIP_PROMPTS } from "./input.ts";
import type { ChatLocale } from "./request.ts";
import { textBlock, type AnswerBlock, type ParsedAnswer } from "./response.ts";

export type RoutedInput = { kind: "local"; answer: ParsedAnswer } | { kind: "retrieve" };

/**
 * Trimmed, lowercased, diacritics folded, punctuation dropped, whitespace collapsed. Folding accents means
 * `buenos dias` and `buenos días` are one greeting, which matters on a phone keyboard; dropping punctuation
 * (including the Spanish `¿ ¡`) means `Hola!` and `¿Qué tal?` match without listing every spelling.
 */
export function normalizeInput(message: string): string {
  return message
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The bare greetings, already normalized. A closed list: the "handful of obvious siblings" and not a
 * classifier, because a looser rule would start swallowing questions.
 */
const GREETINGS: ReadonlySet<string> = new Set([
  "hi",
  "hello",
  "hey",
  "hi there",
  "hello there",
  "hey there",
  "good morning",
  "good afternoon",
  "good evening",
  "howdy",
  "hola",
  "buenas",
  "buenos dias",
  "buenas tardes",
  "buenas noches",
  "buen dia",
  "que tal",
  "hola que tal",
  "saludos",
]);

// Copy lives here and will not move into an i18n layer: T12 cancelled that move (L34). This module runs on
// the server, and a shared bundle would ship these sentences to the browser for nothing; a missing locale is
// already a compile error through `Record<ChatLocale, string>`, and `tests/i18n.test.ts` fails if a key is
// dropped from any locale-keyed constant.
// Free of currency symbols, k-figures and the words the output denylist blocks; a test runs both the real
// output guard and the real schema over it.

/**
 * The note on the contact card. The card itself carries no address and no booking URL by design
 * (response.ts, S10, S14): the client renders those from app config, never from a payload.
 */
export const CONTACT_NOTE: Record<ChatLocale, string> = {
  en: "Lima, Peru (GMT-5) · Open to AI engineering roles",
  es: "Lima, Perú (GMT-5) · Abierto a roles de ingeniería de IA",
};

/** What the site can answer, in the visitor's language. Modelled on the off-topic copy in relevance.ts. */
export const GREETING_COPY: Record<ChatLocale, string> = {
  en: "Hi! I can tell you about Richard's projects, his professional experience and his skills, or how to get in touch with him. What would you like to know?",
  es: "¡Hola! Puedo contarte sobre los proyectos de Richard, su experiencia profesional y sus habilidades, o cómo ponerte en contacto con él. ¿Qué te gustaría saber?",
};

const FUN_PROMPTS: ReadonlySet<string> = new Set(Object.values(CHIP_PROMPTS).map((prompts) => normalizeInput(prompts.fun)));

const contactBlock = (locale: ChatLocale): AnswerBlock => ({ type: "contact_card", note: CONTACT_NOTE[locale] });

/**
 * The "fun" answer: a photo card then two sentences, written by the owner. Free of currency symbols, k-figures
 * and denylisted words (a test runs the real guard over it).
 */
export const FUN_COPY: Record<ChatLocale, { title: string; paragraphs: [string, string] }> = {
  en: {
    title: "Peruvian Andes · Pastoruri Glacier",
    paragraphs: [
      "Outside of shipping AI products, I love high-altitude trekking across the Peruvian Andes. This was taken at Pastoruri Glacier, near Huaraz, at over 5,000 meters.",
      "Getting out into the mountains, taking photos and disconnecting from screens for a weekend is my favorite way to reset before diving back into complex frontend and LLM architectures.",
    ],
  },
  es: {
    title: "Andes peruanos · Glaciar Pastoruri",
    paragraphs: [
      "Fuera de lanzar productos de IA, me encanta hacer trekking de altura por los Andes peruanos. Esta foto fue tomada en el glaciar Pastoruri, cerca de Huaraz, a más de 5,000 metros.",
      "Salir a la montaña, tomar fotos y desconectarme de las pantallas un fin de semana es mi forma favorita de recargar antes de volver a arquitecturas complejas de frontend y LLM.",
    ],
  },
};

const CONTACT_PROMPTS: ReadonlySet<string> = new Set(
  Object.values(CHIP_PROMPTS).map((prompts) => normalizeInput(prompts.contact)),
);

/** Deterministic, `degraded: false`, and built from the same helpers a model answer is validated with. */
export function contactAnswer(locale: ChatLocale): ParsedAnswer {
  return { blocks: [contactBlock(locale)], degraded: false };
}

export function funAnswer(locale: ChatLocale): ParsedAnswer {
  const { title, paragraphs } = FUN_COPY[locale];
  return {
    blocks: [{ type: "photo_card", title, image: "pastoruri" }, ...paragraphs.map((text) => textBlock(text))],
    degraded: false,
  };
}

export function greetingAnswer(locale: ChatLocale): ParsedAnswer {
  return { blocks: [textBlock(GREETING_COPY[locale])], degraded: false };
}

export function routeInput(input: { message: string; locale: ChatLocale }): RoutedInput {
  const normalized = normalizeInput(input.message);
  // The prompt is matched in BOTH languages whatever the request's locale says: a visitor on the Spanish
  // site can paste the English chip text, and either way it is the same non-corpus question.
  if (CONTACT_PROMPTS.has(normalized)) return { kind: "local", answer: contactAnswer(input.locale) };
  if (FUN_PROMPTS.has(normalized)) return { kind: "local", answer: funAnswer(input.locale) };
  if (GREETINGS.has(normalized)) return { kind: "local", answer: greetingAnswer(input.locale) };
  return { kind: "retrieve" };
}
