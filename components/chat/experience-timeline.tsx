/**
 * `experience_timeline` (S5): the prototype's card. A heading row (site copy, with the places the experience
 * document names), then the entries down a rule, most recent first as the model supplies them. The order is
 * the payload's: this component never sorts, because `period` is free text ("2023 - present") and a sort on
 * it would be a guess dressed as logic. The dot colour steps down with the position (accent, primary,
 * border), as the prototype's does.
 *
 * Roomy on purpose (2026-12-11): a full-width card with generous padding and role titles at body size, so a
 * career of six or seven roles reads as a page of its own and not as a squeezed list.
 */
import type { AnswerBlock } from "../../lib/chat/response.ts";
import type { ScreenCopy } from "./copy.ts";

type Entry = Extract<AnswerBlock, { type: "experience_timeline" }>["entries"][number];

const DOT = ["bg-accent", "bg-primary"] as const;

export function ExperienceTimeline({ copy, entries }: { copy: ScreenCopy; entries: Entry[] }) {
  return (
    <section className="flex w-full flex-col gap-lg rounded-xl border border-border bg-surface p-md shadow-sm md:p-lg">
      <div className="flex flex-wrap items-baseline justify-between gap-xs">
        <h2 className="text-card-heading text-ink">{copy.experienceTitle}</h2>
        <p className="font-mono text-mono-label text-muted">{copy.experienceTags}</p>
      </div>
      <ol className="ml-xs flex flex-col gap-lg border-l border-border pl-lg">
        {entries.map((entry, index) => (
          <li key={index} className="relative flex flex-col gap-xxs">
            <span
              aria-hidden
              className={`absolute top-2 -left-[31px] size-2.5 rounded-pill border-2 border-surface ${DOT[index] ?? "bg-border"}`}
            />
            <div className="flex flex-wrap items-baseline justify-between gap-xs">
              <h3 className="text-body font-semibold text-ink">
                {entry.role} · {entry.organization}
              </h3>
              <p className="font-mono text-mono-label text-muted tabular-nums">{entry.period}</p>
            </div>
            <p className="text-body text-muted">{entry.summary}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
