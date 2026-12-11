/**
 * The site's pictures, in one typed map. Adding a real image means dropping a file in `public/images/` and
 * setting ONE entry here; removing one means setting it back to `null`. A `null` is a deliberate state, not a
 * gap: the avatar slot falls back to the RR monogram and a project card to a token-coloured cover (see
 * `avatar.tsx` and `project-cards.tsx`), so no slot ever renders a broken image or requests a missing file.
 *
 * Projects are keyed by CORPUS ID (`content/corpus/projects/<id>.md`), which is also the slug of the title:
 * `projectSlug("AI WhatsApp Chatbots")` is `ai-whatsapp-chatbots`. A card's `name` comes from the model's
 * answer block, so it is matched by slug, never by a hard-coded display string. A project the answer names
 * that is not in the corpus gets the fallback cover.
 *
 * Image ratios: project covers are drawn at 16:9 (`aspect-video`), the avatar at 1:1. A file of another ratio
 * is cropped (`object-cover`) rather than stretched.
 */
import type { PhotoId } from "../../lib/chat/response.ts";

export const AVATAR_IMAGE: string | null = "/images/richard-avatar.webp";

/**
 * The portrait of the `profile_card` (the "about me" answer), 1:1. Like every picture here it is app
 * configuration, never model output: the block carries no image field, so a model cannot point it elsewhere.
 */
export const PROFILE_IMAGE: string | null = "/images/richard-profile.webp";

/** The photos a `photo_card` can show, keyed by the closed `PHOTO_IDS` of response.ts (never a model-made URL). */
export const PHOTO_IMAGES: Record<PhotoId, string | null> = {
  pastoruri: "/images/richard-pastoruri.webp",
};

export const PROJECT_IMAGES: Record<string, string | null> = {
  "4castly": "/images/project-4castly.jpg",
  magrolabs: "/images/project-magrolabs.jpeg",
  "ai-whatsapp-chatbots": "/images/project-ai-whatsapp-chatbots.jpeg",
  magrobot: "/images/project-hermes.jpg",
};

/** The RR monogram, one file per theme (`brand-logo.tsx` shows exactly one). */
export const LOGO_IMAGES = { light: "/images/logo-rr-light.png", dark: "/images/logo-rr-dark.png" } as const;

/** `"AI WhatsApp Chatbots"` to `"ai-whatsapp-chatbots"`: lower case, runs of non-alphanumerics become one dash. */
export function projectSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Title slugs that no longer match their corpus id. A card carries the project's TITLE, so when a title is
 * renamed without renaming the id (which keys the chunks and the evals), the slug of the title stops finding
 * the picture. List the new title's slug here, pointing at the id. `tests/ui-prototype.test.ts` fails when a
 * corpus title resolves to no entry.
 */
const TITLE_SLUG_TO_ID: Record<string, string> = {
  "ai-agents-for-whatsapp": "ai-whatsapp-chatbots",
};

/** The corpus id a card name belongs to: its slug, or the id a renamed title still answers to. */
export function projectId(name: string): string {
  const slug = projectSlug(name);
  return Object.hasOwn(TITLE_SLUG_TO_ID, slug) ? TITLE_SLUG_TO_ID[slug] : slug;
}

/** The cover file for a project name, or `null` when the map has none (the card draws its fallback cover). */
export function projectImage(name: string): string | null {
  const key = projectId(name);
  return Object.hasOwn(PROJECT_IMAGES, key) ? (PROJECT_IMAGES[key] ?? null) : null;
}
