import { notFound } from "next/navigation";
import { resolveLocale } from "../../components/chat/copy.ts";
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
  return <ChatShell locale={locale} />;
}
