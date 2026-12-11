import Link from "next/link";
import { CHAT_LOCALES, type ChatLocale } from "../../lib/chat/request.ts";
import { SCREEN_COPY } from "./copy.ts";

/**
 * The EN / ES switcher (S9; PT is dropped), drawn as the prototype's segmented pill. Two plain anchors, so it
 * needs no client JavaScript and appears in both of S14's states without the chat shell knowing it exists.
 * `site-header.tsx` places it; it renders no header of its own.
 *
 * The switcher is the single source of truth for the answer language (L34): the chat answers in the
 * language of THIS page, not of the typed message. Switching navigates to the other route, which starts a
 * new conversation; that is accepted, and nothing here persists a thread.
 *
 * The current locale is marked `aria-current="page"` and is not a link to itself.
 */
export function LanguageSwitcher({ locale }: { locale: ChatLocale }) {
  const { label, options } = SCREEN_COPY[locale].switcher;
  const base = "rounded-pill px-sm py-xxs font-mono text-micro";

  return (
    <nav
      aria-label={label}
      className="inline-flex items-center rounded-pill border border-border bg-surface p-xxs shadow-sm"
    >
      {CHAT_LOCALES.map((target) =>
        target === locale ? (
          <span key={target} aria-current="page" className={`${base} bg-surface-subtle font-medium text-ink`}>
            {options[target].short}
          </span>
        ) : (
          <Link
            key={target}
            href={`/${target}`}
            lang={target}
            hrefLang={target}
            aria-label={options[target].name}
            className={`${base} text-muted transition-colors duration-150 hover:text-ink focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none`}
          >
            {options[target].short}
          </Link>
        ),
      )}
    </nav>
  );
}
