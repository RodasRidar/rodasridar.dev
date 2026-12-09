/**
 * The thread (S14's second state): the user's messages, the assistant's answers with their level label,
 * attribution and structured blocks, the answer being written, and the three ways a turn can fail to
 * produce one.
 *
 * What it reads is what `shell-state.ts` already produces: it derives nothing. In particular the level label
 * comes from the message's `level`, which the server decided; a thread that looked at `block.type` would
 * call the off-topic refusal "off-script RAG" (level.ts).
 *
 * Failure states stay three different screens, because they have three different causes: `limit` is the
 * visitor using their messages as intended (a card), `unavailable` is the site being broken (a 503 from the
 * store), and `error` is one answer that failed.
 */
import type { LimitState } from "../../lib/chat/client.ts";
import { BlockList } from "./blocks.tsx";
import type { ScreenCopy } from "./copy.ts";
import { LevelLabel } from "./level-label.tsx";
import { LimitCard } from "./limit-card.tsx";
import type { ChatMessage, ChatStatus } from "./shell-state.ts";
import { SourcesBadge } from "./sources-badge.tsx";

/** The blinking cursor of S4. Decorative: the `thinking` text carries the meaning for a screen reader. */
function Cursor() {
  return <span aria-hidden className="animate-blink-cursor text-accent">|</span>;
}

export function Thread({
  copy,
  messages,
  status,
  limit,
  partialText,
  pendingSources,
  bookingEnabled,
}: {
  copy: ScreenCopy;
  messages: ChatMessage[];
  status: ChatStatus;
  limit: LimitState | null;
  partialText: string | undefined;
  pendingSources: string[];
  bookingEnabled: boolean;
}) {
  return (
    <div className="flex w-full max-w-3xl flex-col gap-lg" aria-live="polite">
      {messages.map((message) =>
        message.role === "user" ? (
          <p
            key={message.id}
            className="max-w-xl self-end rounded-lg bg-user-bubble px-md py-sm text-body whitespace-pre-wrap text-white"
          >
            {message.text}
          </p>
        ) : (
          <article key={message.id} className="flex flex-col gap-sm">
            {!message.degraded && message.level && <LevelLabel copy={copy} level={message.level} />}
            <BlockList blocks={message.blocks} copy={copy} bookingEnabled={bookingEnabled} />
            {message.degraded && <p className="text-caption text-muted">{copy.degradedNotice}</p>}
            <SourcesBadge copy={copy} ids={message.sources} />
          </article>
        ),
      )}
      {status === "streaming" && (
        <article className="flex flex-col gap-sm">
          <p className="text-body whitespace-pre-wrap text-ink">
            {partialText}
            <Cursor />
            {partialText === undefined && <span className="sr-only">{copy.thinking}</span>}
          </p>
          <SourcesBadge copy={copy} ids={pendingSources} />
        </article>
      )}
      {status === "limit" && limit !== null && <LimitCard copy={copy} limit={limit} bookingEnabled={bookingEnabled} />}
      {status === "unavailable" && <p className="text-body text-error">{copy.unavailable}</p>}
      {status === "error" && <p className="text-body text-error">{copy.error}</p>}
    </div>
  );
}
