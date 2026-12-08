/**
 * The thread (S14's second state). A MINIMAL stand-in: T11 replaces this file with the real thread styling,
 * the dock, and the structured blocks. The seam is the props: `messages`, `status` and the limit facts are
 * everything it needs, and `shell-state.ts` already produces them.
 *
 * The S7 limit state exists and is reachable here as plain token-styled text. Its booking CTA is T13's, and
 * its card is T11's.
 */
import type { LimitState } from "../../lib/chat/client.ts";
import { BlockList } from "./blocks.tsx";
import type { ScreenCopy } from "./copy.ts";
import type { ChatMessage, ChatStatus } from "./shell-state.ts";

export function Thread({
  copy,
  messages,
  status,
  limit,
}: {
  copy: ScreenCopy;
  messages: ChatMessage[];
  status: ChatStatus;
  limit: LimitState | null;
}) {
  return (
    <div className="flex w-full max-w-3xl flex-col gap-md" aria-live="polite">
      {messages.map((message) =>
        message.role === "user" ? (
          <p key={message.id} className="self-end rounded-lg bg-user-bubble px-md py-sm text-body text-white">
            {message.text}
          </p>
        ) : (
          <BlockList key={message.id} blocks={message.blocks} />
        ),
      )}
      {status === "streaming" && (
        <p className="text-body text-muted">
          {copy.thinking}
          <span className="animate-blink-cursor">|</span>
        </p>
      )}
      {status === "limit" && limit !== null && (
        <section data-testid="limit-state" className="rounded-lg border border-border bg-surface p-md">
          <h2 className="text-card-heading text-ink">{copy.limitTitle}</h2>
          <p className="text-body text-muted">{copy.limitBody}</p>
        </section>
      )}
      {status === "unavailable" && <p className="text-body text-error">{copy.unavailable}</p>}
      {status === "error" && <p className="text-body text-error">{copy.error}</p>}
    </div>
  );
}
