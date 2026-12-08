/**
 * `skills_grid` (S5): three columns of groups on a wide screen, one on a phone, two between. "Three-column"
 * is the design's layout and is deliberately NOT in the payload (response.ts), so a model that returns four
 * groups gets a second row rather than a fourth squeezed column.
 */
import type { AnswerBlock } from "../../lib/chat/response.ts";

type Group = Extract<AnswerBlock, { type: "skills_grid" }>["groups"][number];

export function SkillsGrid({ groups }: { groups: Group[] }) {
  return (
    <div className="grid grid-cols-1 gap-sm sm:grid-cols-3">
      {groups.map((group, index) => (
        <section key={index} className="flex flex-col gap-xs rounded-lg border border-border bg-surface p-md">
          <h3 className="text-mono-label text-muted">{group.title}</h3>
          <ul className="flex flex-col gap-xxs">
            {group.skills.map((skill, skillIndex) => (
              <li key={skillIndex} className="text-body text-ink">
                {skill}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
