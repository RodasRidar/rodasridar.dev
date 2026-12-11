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
 *
 * Laid out as the prototype's turns: a user bubble on the right, then the assistant's row, a small portrait
 * beside the content, with the level label and the attribution as pills above the answer. A user message and
 * what follows it are one turn (`gap-md` inside, `gap-xl` between), and the in-progress answer or the failure
 * belongs to the last turn. New items fade in (`animate-card-reveal`).
 */
import type { LimitState } from "../../lib/chat/client.ts";
import { Avatar } from "./avatar.tsx";
import { BlockList } from "./blocks.tsx";
import type { ScreenCopy } from "./copy.ts";
import { AVATAR_IMAGE } from "./images.ts";
import { LevelLabel } from "./level-label.tsx";
import { LimitCard } from "./limit-card.tsx";
import type { ChatMessage, ChatStatus } from "./shell-state.ts";
import { SourcesBadge } from "./sources-badge.tsx";

/** The blinking cursor of S4. Decorative: the `thinking` text carries the meaning for a screen reader. */
function Cursor() {
  return <span aria-hidden className="animate-blink-cursor text-accent">|</span>;
}

/** Three bouncing dots, the prototype's "typing" state, shown until the first words arrive. */
function TypingDots() {
  return (
    <span aria-hidden className="inline-flex items-center gap-xxs align-middle">
      {[0, 0.2, 0.4].map((delay) => (
        <span
          key={delay}
          style={{ animationDelay: `${delay}s` }}
          className="size-1.5 animate-typing-dot rounded-pill bg-muted"
        />
      ))}
    </span>
  );
}

/** The assistant's row: the small portrait beside a column. Used by finished answers and by the one being written. */
const ROW = "flex animate-card-reveal items-start gap-xs md:gap-sm";
const COLUMN = "flex min-w-0 flex-1 flex-col gap-md";
const PORTRAIT = <Avatar src={AVATAR_IMAGE} alt="" sizes="32px" className="mt-xxs size-7 md:size-8" />;

function AnswerView({ message, copy, bookingEnabled }: { message: AssistantMessage; copy: ScreenCopy; bookingEnabled: boolean }) {
  return (
    <div className={ROW}>
      {PORTRAIT}
      <div className={COLUMN}>
        {((!message.degraded && message.level) || message.sources.length > 0) && (
          <div className="flex flex-wrap items-center gap-xs">
            {!message.degraded && message.level && <LevelLabel copy={copy} level={message.level} />}
            <SourcesBadge copy={copy} ids={message.sources} />
          </div>
        )}
        <BlockList blocks={message.blocks} copy={copy} bookingEnabled={bookingEnabled} />
        {message.degraded && <p className="text-caption text-muted">{copy.degradedNotice}</p>}
      </div>
    </div>
  );
}

type AssistantMessage = Extract<ChatMessage, { role: "assistant" }>;
type Turn = { key: string; user?: Extract<ChatMessage, { role: "user" }>; answer?: AssistantMessage };

/** A user message opens a turn; the assistant message after it closes it. */
function turnsOf(messages: ChatMessage[]): Turn[] {
  const turns: Turn[] = [];
  for (const message of messages) {
    if (message.role === "user") turns.push({ key: message.id, user: message });
    else if (turns.length > 0 && turns[turns.length - 1]!.answer === undefined) turns[turns.length - 1]!.answer = message;
    else turns.push({ key: message.id, answer: message });
  }
  return turns;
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
  const turns = turnsOf(messages);
  const last = turns.length - 1;
  const inProgress = status !== "idle";
  return (
    <div className="flex w-full max-w-thread flex-col gap-xl" aria-live="polite">
      {turns.map((turn, index) => (
        <section key={turn.key} className="flex flex-col gap-md">
          {turn.user && (
            <div className="flex justify-end">
              <p className="max-w-measure animate-card-reveal rounded-xl border border-user-bubble-border bg-user-bubble bubble-tail px-md py-sm text-body whitespace-pre-wrap text-on-user-bubble shadow-sm">
                {turn.user.text}
              </p>
            </div>
          )}
          {turn.answer && <AnswerView message={turn.answer} copy={copy} bookingEnabled={bookingEnabled} />}
          {index === last && inProgress && !turn.answer && (
            <>
              {status === "streaming" && (
                <article className={ROW}>
                  {PORTRAIT}
                  <div className={COLUMN}>
                    <div className="flex flex-wrap items-center gap-xs">
                      <SourcesBadge copy={copy} ids={pendingSources} />
                      <span className="font-mono text-micro text-muted">{copy.thinking}…</span>
                    </div>
                    <p className="text-body text-pretty whitespace-pre-wrap text-ink">
                      {partialText}
                      {partialText === undefined ? <TypingDots /> : <Cursor />}
                    </p>
                  </div>
                </article>
              )}
              {status === "limit" && limit !== null && <LimitCard copy={copy} limit={limit} bookingEnabled={bookingEnabled} />}
              {status === "unavailable" && <p className="text-body text-error">{copy.unavailable}</p>}
              {status === "error" && <p className="text-body text-error">{copy.error}</p>}
            </>
          )}
        </section>
      ))}
    </div>
  );
}
