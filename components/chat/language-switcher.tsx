import Link from "next/link";
import { CHAT_LOCALES, type ChatLocale } from "../../lib/chat/request.ts";
import { SCREEN_COPY } from "./copy.ts";

/**
 * The EN / ES switcher (S9; PT is dropped). Two plain anchors rendered by the per-locale layout, so it
 * needs no client JavaScript and appears in both of S14's states without the chat shell knowing it exists.
 *
 * The switcher is the single source of truth for the answer language (L34): the chat answers in the
 * language of THIS page, not of the typed message. Switching navigates to the other route, which starts a
 * new conversation; that is accepted, and nothing here persists a thread.
 *
 * The current locale is marked `aria-current="page"` and is not a link to itself.
 */
export function LanguageSwitcher({ locale }: { locale: ChatLocale }) {
  const { label, options } = SCREEN_COPY[locale].switcher;
  const base = "rounded-pill border px-sm py-xxs text-mono-label";

  return (
    <header className="flex shrink-0 justify-end px-md py-sm">
      <nav aria-label={label} className="flex gap-xs">
        {CHAT_LOCALES.map((target) =>
          target === locale ? (
            <span
              key={target}
              aria-current="page"
              className={`${base} border-accent bg-accent-soft text-accent`}
            >
              {options[target].short}
            </span>
          ) : (
            <Link
              key={target}
              href={`/${target}`}
              lang={target}
              hrefLang={target}
              aria-label={options[target].name}
              className={`${base} border-border bg-surface text-muted transition-colors hover:border-accent hover:text-ink`}
            >
              {options[target].short}
            </Link>
          ),
        )}
      </nav>
    </header>
  );
}
