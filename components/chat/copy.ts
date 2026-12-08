/**
 * UI copy for the screen (T10). One constant per locale, so T12 moves it into the i18n layer in one edit.
 *
 * The chip PROMPTS are not here: they are data the router matches against, so they live in
 * `lib/chat/input.ts`. These are the labels and the surrounding text.
 */
import type { ChipId } from "../../lib/chat/input.ts";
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
  },
};
