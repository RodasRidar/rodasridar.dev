/**
 * `skills_grid` (S5): the prototype's one card holding the groups, in three columns on a wide screen and one
 * on a phone. "Three-column" is the design's layout and is deliberately NOT in the payload (response.ts), so
 * a model that returns four groups gets a second row rather than a fourth squeezed column. The prototype
 * draws an icon per group; the group titles are the model's words, and mapping them to icons would be a guess,
 * so the title stands alone.
 */
import type { AnswerBlock } from "../../lib/chat/response.ts";

type Group = Extract<AnswerBlock, { type: "skills_grid" }>["groups"][number];

export function SkillsGrid({ groups }: { groups: Group[] }) {
  return (
    <div className="grid grid-cols-1 gap-md rounded-lg border border-border bg-surface p-md shadow-sm sm:grid-cols-3">
      {groups.map((group, index) => (
        <section key={index} className="flex flex-col gap-xs">
          <h3 className="text-button font-semibold text-ink">{group.title}</h3>
          <ul className="flex flex-wrap gap-xxs">
            {group.skills.map((skill, skillIndex) => (
              <li key={skillIndex} className="rounded-sm bg-surface-subtle px-xs py-xxs text-caption text-ink">
                {skill}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
