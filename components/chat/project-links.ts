import { projectId } from "./images.ts";

/**
 * Where each project's card leads, keyed by CORPUS id like the image map. The address is app configuration,
 * never the model's copy of a link: a model can invent a URL, drop one, or attach one to a project that must
 * not have any. `null` is a deliberate state, not a gap: the card renders as a plain, non-clickable card.
 * `ai-whatsapp-chatbots` is a private client project, so it stays `null`.
 */
export const PROJECT_LINKS: Record<string, string | null> = {
  "4castly": "https://4castlyai.vercel.app",
  magrolabs: "https://magrolabs.com",
  magrobot: "https://github.com/RodasRidar/magrobot",
  "ai-whatsapp-chatbots": null,
};

/** The address a project card links to, or `null` when it has none (unknown projects never link). */
export function projectLink(name: string): string | null {
  const key = projectId(name);
  return Object.hasOwn(PROJECT_LINKS, key) ? (PROJECT_LINKS[key] ?? null) : null;
}
