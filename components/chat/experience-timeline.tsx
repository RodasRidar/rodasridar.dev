/**
 * `experience_timeline` (S5): entries down a rule, most recent first as the model supplies them. The order
 * is the payload's: this component never sorts, because `period` is free text ("2023 - present") and a
 * sort on it would be a guess dressed as logic.
 */
import type { AnswerBlock } from "../../lib/chat/response.ts";

type Entry = Extract<AnswerBlock, { type: "experience_timeline" }>["entries"][number];

export function ExperienceTimeline({ entries }: { entries: Entry[] }) {
  return (
    <ol className="flex flex-col gap-md border-l border-border pl-md">
      {entries.map((entry, index) => (
        <li key={index} className="relative flex flex-col gap-xxs">
          <span aria-hidden className="absolute top-xs -left-xxs size-2 rounded-pill bg-accent" />
          <p className="text-mono-label text-muted">{entry.period}</p>
          <h3 className="text-card-heading text-ink">{entry.role}</h3>
          <p className="text-body text-ink-secondary">{entry.organization}</p>
          <p className="text-body text-ink">{entry.summary}</p>
        </li>
      ))}
    </ol>
  );
}
