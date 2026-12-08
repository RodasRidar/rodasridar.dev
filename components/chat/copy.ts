/**
 * UI copy for the screen (T10). One constant per locale, so T12 moves it into the i18n layer in one edit.
 *
 * T11 added the thread's copy: the three level labels, the attribution prefix, the degraded notice, the
 * limit card's reset line and the contact card's heading. English and Spanish stay complete together, and a
 * test compares their shapes so a key added to one cannot be forgotten in the other.
 *
 * The chip PROMPTS are not here: they are data the router matches against, so they live in
 * `lib/chat/input.ts`. These are the labels and the surrounding text.
 */
import type { ChipId } from "../../lib/chat/input.ts";
import type { AnswerLevel } from "../../lib/chat/level.ts";
import type { ChatLocale } from "../../lib/chat/request.ts";

export type ScreenCopy = {
  heroTitle: string;
  heroSubtitle: string;
  inputPlaceholder: string;
  inputLabel: string;
  send: string;
  chips: Record<ChipId, { label: string; hint: string }>;
  /** `N / limit messages used for this IP`, with the numbers filled in by the caller. */
  counter: (used: number, limit: number) => string;
  counterUnknown: string;
  thinking: string;
  limitTitle: string;
  limitBody: string;
  unavailable: string;
  error: string;
  retry: string;
  /**
   * One label per assistant answer (S5), naming the level and its number the way the design does. The
   * server decides which applies (level.ts); this is only the words.
   *
   * Level 1 reads "scripted ANSWER", not "scripted card", although the design's comment says
   * `(Level 1: Animated Cards)`. That comment describes the chips, and three of the four scripted paths are
   * not cards: the greeting, the off-topic refusal and the guard's refusal are plain sentences. A label that
   * called them cards would be a small false statement of exactly the kind the provenance work in level.ts
   * exists to prevent.
   */
  levels: Record<AnswerLevel, string>;
  /** Prefix of the attribution badge: `RAG: 4castly` (S3). */
  sourcesPrefix: string;
  /** Said under an answer that fell back to plain text. No level label accompanies it. */
  degradedNotice: string;
  /** The limit card's sentence about when the window reopens, from the 429's `retryAfterSeconds`. */
  limitReset: (retryAfterSeconds: number) => string;
  contactTitle: string;
  projectLink: string;
  chipsLabel: string;
};

export const SCREEN_COPY: Record<ChatLocale, ScreenCopy> = {
  en: {
    heroTitle: "Hi, I'm Richard. Ask me anything about my work.",
    heroSubtitle: "A portfolio you talk to. Every answer comes from what I have actually written down.",
    inputPlaceholder: "Ask about projects, skills, experience...",
    inputLabel: "Your message",
    send: "Send",
    chips: {
      me: { label: "Me", hint: "Who I am and what I do" },
      projects: { label: "Projects", hint: "What I have built" },
      skills: { label: "Skills", hint: "What I work with" },
      experience: { label: "Experience", hint: "Where I have worked" },
      contact: { label: "Contact", hint: "How to reach me" },
    },
    counter: (used, limit) => `${used} / ${limit} messages used for this IP`,
    counterUnknown: "Messages are limited per IP",
    thinking: "Thinking",
    limitTitle: "You have used all your messages",
    limitBody: "That is the limit for this connection, not an error. The rest of the site is still here.",
    unavailable: "The chat is unavailable right now. Please try again in a few minutes.",
    error: "Something went wrong answering that. Please try again.",
    retry: "Try again",
    levels: {
      scripted: "Level 1 · Scripted answer",
      structured: "Level 2 · Structured answer",
      free: "Level 3 · Off-script RAG",
    },
    sourcesPrefix: "RAG",
    degradedNotice: "This answer could not be formatted, so it is shown as plain text.",
    limitReset: (seconds) => {
      const minutes = Math.max(1, Math.ceil(seconds / 60));
      if (minutes < 60) return `You can send more messages in about ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
      const hours = Math.ceil(minutes / 60);
      return `You can send more messages in about ${hours} ${hours === 1 ? "hour" : "hours"}.`;
    },
    contactTitle: "Get in touch",
    projectLink: "View project",
    chipsLabel: "Suggested questions",
  },
  es: {
    heroTitle: "Hola, soy Richard. Pregúntame lo que quieras sobre mi trabajo.",
    heroSubtitle: "Un portafolio con el que conversas. Cada respuesta sale de lo que realmente he escrito.",
    inputPlaceholder: "Pregunta por proyectos, habilidades, experiencia...",
    inputLabel: "Tu mensaje",
    send: "Enviar",
    chips: {
      me: { label: "Yo", hint: "Quién soy y qué hago" },
      projects: { label: "Proyectos", hint: "Lo que he construido" },
      skills: { label: "Habilidades", hint: "Con qué trabajo" },
      experience: { label: "Experiencia", hint: "Dónde he trabajado" },
      contact: { label: "Contacto", hint: "Cómo localizarme" },
    },
    counter: (used, limit) => `${used} / ${limit} mensajes usados desde esta IP`,
    counterUnknown: "Los mensajes están limitados por IP",
    thinking: "Pensando",
    limitTitle: "Has usado todos tus mensajes",
    limitBody: "Es el límite de esta conexión, no un error. El resto del sitio sigue aquí.",
    unavailable: "El chat no está disponible ahora mismo. Inténtalo de nuevo en unos minutos.",
    error: "Algo salió mal al responder. Inténtalo de nuevo.",
    retry: "Reintentar",
    levels: {
      scripted: "Nivel 1 · Respuesta guionizada",
      structured: "Nivel 2 · Respuesta estructurada",
      free: "Nivel 3 · RAG sin guion",
    },
    sourcesPrefix: "RAG",
    degradedNotice: "No se pudo dar formato a esta respuesta, así que se muestra como texto plano.",
    limitReset: (seconds) => {
      const minutes = Math.max(1, Math.ceil(seconds / 60));
      if (minutes < 60) return `Podrás enviar más mensajes en unos ${minutes} ${minutes === 1 ? "minuto" : "minutos"}.`;
      const hours = Math.ceil(minutes / 60);
      return `Podrás enviar más mensajes en unas ${hours} ${hours === 1 ? "hora" : "horas"}.`;
    },
    contactTitle: "Ponte en contacto",
    projectLink: "Ver proyecto",
    chipsLabel: "Preguntas sugeridas",
  },
};
