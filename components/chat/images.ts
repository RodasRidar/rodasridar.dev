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
export const AVATAR_IMAGE: string | null = "/images/richard-avatar.jpg";

export const PROJECT_IMAGES: Record<string, string | null> = {
  "4castly": "/images/project-4castly.jpg",
  magrolabs: "/images/project-magrolabs.webp",
  "ai-whatsapp-chatbots": "/images/project-ai-whatsapp-chatbots.webp",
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

/** The cover file for a project name, or `null` when the map has none (the card draws its fallback cover). */
export function projectImage(name: string): string | null {
  return Object.hasOwn(PROJECT_IMAGES, projectSlug(name)) ? (PROJECT_IMAGES[projectSlug(name)] ?? null) : null;
}
