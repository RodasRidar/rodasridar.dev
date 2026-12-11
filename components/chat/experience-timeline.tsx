/**
 * `experience_timeline` (S5): the prototype's card, entries down a rule, most recent first as the model
 * supplies them. The order is the payload's: this component never sorts, because `period` is free text
 * ("2023 - present") and a sort on it would be a guess dressed as logic. The dot colour steps down with
 * the position (accent, primary, border), as the prototype's does. The prototype's card heading and its
 * "PERU / MEXICO / REMOTE" tag are not drawn: the heading is copy the site does not have and the tag is a
 * claim about where he worked that the answer block, not the layout, should make.
 */
import type { AnswerBlock } from "../../lib/chat/response.ts";

type Entry = Extract<AnswerBlock, { type: "experience_timeline" }>["entries"][number];

const DOT = ["bg-accent", "bg-primary"] as const;

export function ExperienceTimeline({ entries }: { entries: Entry[] }) {
  return (
    <div className="flex flex-col gap-md rounded-lg border border-border bg-surface p-md shadow-sm">
      <ol className="ml-xs flex flex-col gap-md border-l border-border pl-md">
        {entries.map((entry, index) => (
          <li key={index} className="relative flex flex-col gap-xxs">
            <span
              aria-hidden
              className={`absolute top-1.5 -left-[21px] size-2.5 rounded-pill border-2 border-surface ${DOT[index] ?? "bg-border"}`}
            />
            <div className="flex flex-wrap items-baseline justify-between gap-xs">
              <h3 className="text-button font-semibold text-ink">{entry.role}</h3>
              <p className="font-mono text-mono-label text-muted tabular-nums">{entry.period}</p>
            </div>
            <p className="text-caption font-medium text-ink-secondary">{entry.organization}</p>
            <p className="text-caption text-muted">{entry.summary}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}
