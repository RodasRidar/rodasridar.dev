/**
 * UI copy for the screen (T10). One constant per locale, keyed by `ChatLocale`.
 *
 * There is no i18n layer and there will not be one (L34, T12). The move this comment used to promise is
 * cancelled for three reasons: the chip prompts are measured strings that must stay beside the warning that
 * guards them; the router and relevance copy runs on the server, and a shared bundle would ship it to the
 * browser (and this file to the handler) for nothing; and `Record<ChatLocale, X>` already makes a missing
 * locale a compile error. What guards a third language instead is `tests/i18n.test.ts`, which fails for
 * every locale-keyed constant in `lib/` and `components/` that does not cover every `CHAT_LOCALES` entry.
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
import type { PhotoId } from "../../lib/chat/response.ts";
import { CHAT_LOCALES, type ChatLocale } from "../../lib/chat/request.ts";

/** The route's `[lang]` segment as a locale, or `null` for anything the site does not serve. */
export function resolveLocale(value: string): ChatLocale | null {
  return CHAT_LOCALES.find((locale) => locale === value) ?? null;
}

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
  /** The booking CTA (S10): the one conversion the site exists for. */
  bookingCta: string;
  projectLink: string;
  chipsLabel: string;
  /** The header's primary pill. It goes through the booking CTA, so it exists only when booking does. */
  hireMe: string;
  /** Accessible name of the header's logo link, which goes back to the home screen of this language. */
  homeLabel: string;
  /** Tooltip and screen-reader text of the avatar's green dot. A statement about the owner: he confirms it. */
  availability: string;
  /** Alt text of the pictures. Project covers have none: they repeat the heading beside them. */
  images: { avatar: string; logo: string; profile: string; photos: Record<PhotoId, string> };
  /** Heading of the skills card. Copy of the site, not of the payload, like the contact card's title. */
  skillsTitle: string;
  /** Heading and place tags of the experience card; the tags restate what the experience document says. */
  experienceTitle: string;
  experienceTags: string;
  /** The language switcher (S9: EN and ES; PT is dropped). Each option is named in its own language. */
  switcher: { label: string; options: Record<ChatLocale, { short: string; name: string }> };
};

/**
 * What a search result and a browser tab show for each language's page. UI copy, so S9 covers it: a
 * recruiter reads the description before they ever open the site. No address and no booking link here
 * (S14: the contact address is unconfirmed).
 */
export const PAGE_METADATA: Record<ChatLocale, { title: string; description: string }> = {
  en: {
    title: "Richard Rodas",
    description: "Richard Rodas, AI engineer. A portfolio you talk to: ask about his projects, experience and skills.",
  },
  es: {
    title: "Richard Rodas",
    description: "Richard Rodas, ingeniero de IA. Un portafolio con el que conversas: pregunta por sus proyectos, experiencia y habilidades.",
  },
};

export const SCREEN_COPY: Record<ChatLocale, ScreenCopy> = {
  en: {
    heroTitle: "Hey, I'm Richard",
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
      fun: { label: "Fun", hint: "What I do outside of coding" },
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
    contactTitle: "Connect with Richard",
    bookingCta: "Book a call",
    projectLink: "View project",
    chipsLabel: "Suggested questions",
    hireMe: "Hire me",
    homeLabel: "Richard Rodas, home",
    availability: "Available for projects",
    images: {
      avatar: "Illustrated portrait of Richard Rodas",
      logo: "RR monogram",
      profile: "Portrait of Richard Rodas",
      photos: { pastoruri: "Richard Rodas smiling in front of the Pastoruri glacier in the Peruvian Andes" },
    },
    skillsTitle: "Skills & Expertise",
    experienceTitle: "Experience Timeline",
    experienceTags: "PERU · MEXICO · REMOTE",
    switcher: {
      label: "Language",
      options: { en: { short: "EN", name: "English" }, es: { short: "ES", name: "Español" } },
    },
  },
  es: {
    heroTitle: "Hola, soy Richard",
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
      fun: { label: "Diversión", hint: "Qué hago fuera de programar" },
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
    contactTitle: "Conecta con Richard",
    bookingCta: "Agenda una llamada",
    projectLink: "Ver proyecto",
    chipsLabel: "Preguntas sugeridas",
    hireMe: "Contrátame",
    homeLabel: "Richard Rodas, inicio",
    availability: "Disponible para proyectos",
    images: {
      avatar: "Retrato ilustrado de Richard Rodas",
      logo: "Monograma RR",
      profile: "Retrato de Richard Rodas",
      photos: { pastoruri: "Richard Rodas sonriendo frente al glaciar Pastoruri, en los Andes peruanos" },
    },
    skillsTitle: "Habilidades y experiencia",
    experienceTitle: "Trayectoria profesional",
    experienceTags: "PERÚ · MÉXICO · REMOTO",
    switcher: {
      label: "Idioma",
      options: { en: { short: "EN", name: "English" }, es: { short: "ES", name: "Español" } },
    },
  },
};
