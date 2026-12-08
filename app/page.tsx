import { ChatShell } from "../components/chat/chat-shell.tsx";

/**
 * The home route (S14). A server component on purpose: it ships no state of its own and renders the one
 * client shell, which holds the screen's two states. Static: nothing here reads per-request data, and the
 * counter is fetched by the shell after hydration, so the page stays cacheable and the counter stays live.
 *
 * The locale is fixed to English until T12 adds the switcher and reads the visitor's choice.
 */
export default function Home() {
  return <ChatShell locale="en" />;
}
