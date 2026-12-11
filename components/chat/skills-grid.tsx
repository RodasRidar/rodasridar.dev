/**
 * `skills_grid` (S5): one card with a heading, then each group as a title over a wrap of dark pills, stacked
 * in one column (the owner's design, 2026-12-11; it replaces the earlier three-column grid). The pills use
 * the `primary` pair, so they are dark on the light theme and light on the dark one, and the card follows
 * the surface tokens like every other block.
 *
 * The heading is site copy (`copy.skillsTitle`), not payload. The design draws an icon per group; the group
 * titles are the model's words, and mapping them to icons would be a guess, so the title stands alone.
 */
import type { AnswerBlock } from "../../lib/chat/response.ts";
import type { ScreenCopy } from "./copy.ts";

type Group = Extract<AnswerBlock, { type: "skills_grid" }>["groups"][number];

export function SkillsGrid({ copy, groups }: { copy: ScreenCopy; groups: Group[] }) {
  return (
    <section className="flex flex-col gap-lg rounded-xl border border-border bg-surface p-md shadow-sm md:p-lg">
      <h2 className="text-section-heading text-ink">{copy.skillsTitle}</h2>
      {groups.map((group, index) => (
        <div key={index} className="flex flex-col gap-xs">
          <h3 className="text-body-large font-semibold text-ink">{group.title}</h3>
          <ul className="flex flex-wrap gap-xs">
            {group.skills.map((skill, skillIndex) => (
              <li key={skillIndex} className="rounded-pill bg-primary px-sm py-xxs text-caption font-medium text-on-primary">
                {skill}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
