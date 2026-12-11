/**
 * The owner's contact details (S14), the ONLY place an address is written.
 *
 * They are app configuration, never model output: the assistant is forbidden to produce a contact detail
 * (prompt.ts) and `contact_card` carries none (response.ts), so a hallucinated address cannot reach a recruiter.
 * The card renders exactly this list. They come from the owner's CV and are public there.
 */
export const CONTACT_LINKS = [
  { id: "email", label: "Email", text: "richard@rodasridar.dev", href: "mailto:richard@rodasridar.dev" },
  { id: "linkedin", label: "LinkedIn", text: "linkedin.com/in/rodasridar", href: "https://www.linkedin.com/in/rodasridar" },
  { id: "github", label: "GitHub", text: "github.com/RodasRidar", href: "https://github.com/RodasRidar" },
] as const;
