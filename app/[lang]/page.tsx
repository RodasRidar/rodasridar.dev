import { notFound } from "next/navigation";
import { resolveLocale } from "../../components/chat/copy.ts";
import { getBookingUrl } from "../../lib/booking/url.ts";
import { ChatShell } from "../../components/chat/chat-shell.tsx";

/**
 * The home route (S14), once per locale. A server component on purpose: it ships no state of its own and
 * renders the one client shell, which holds the screen's two states. Static: the locale comes from the
 * route, prerendered by the layout's `generateStaticParams`, and the counter is fetched by the shell after
 * hydration, so the page stays cacheable and the counter stays live.
 */
export default async function Home({ params }: PageProps<"/[lang]">) {
  const locale = resolveLocale((await params).lang);
  if (!locale) notFound();
  // A boolean, never the URL: the provider's address stays on the server and the CTA goes through `/go/book`.
  // Read from the environment at build time, so the page stays prerendered.
  return <ChatShell locale={locale} bookingEnabled={getBookingUrl() !== undefined} />;
}
