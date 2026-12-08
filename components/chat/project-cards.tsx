/**
 * `project_cards` (S5): a 2x2 grid of cards, one column on a phone. The count of columns is the design's and
 * lives here, not in the payload: encoding it in the data would make the model responsible for the CSS grid
 * (response.ts). A fifth card simply wraps to a third row.
 *
 * `url` is optional and only ever the model's copy of a link from the corpus; the schema already rejects a
 * string that does not parse as a URL, so an `href` here is at least a URL. It opens in a new tab with
 * `noreferrer` because the visitor is mid-conversation and the thread is state a navigation would lose.
 */
import type { AnswerBlock } from "../../lib/chat/response.ts";
import type { ScreenCopy } from "./copy.ts";

type Project = Extract<AnswerBlock, { type: "project_cards" }>["projects"][number];

export function ProjectCards({ copy, projects }: { copy: ScreenCopy; projects: Project[] }) {
  return (
    <ul className="grid grid-cols-1 gap-sm sm:grid-cols-2">
      {projects.map((project, index) => (
        <li key={index} className="flex flex-col gap-xs rounded-lg border border-border bg-surface p-md">
          <h3 className="text-card-heading text-ink">{project.name}</h3>
          <p className="text-body text-ink-secondary">{project.summary}</p>
          {project.stack.length > 0 && (
            <ul className="flex flex-wrap gap-xxs">
              {project.stack.map((item, stackIndex) => (
                <li key={stackIndex} className="rounded-pill bg-accent-soft px-xs py-xxs text-mono-label text-accent">
                  {item}
                </li>
              ))}
            </ul>
          )}
          {project.url !== undefined && (
            <a
              href={project.url}
              target="_blank"
              rel="noreferrer"
              className="mt-auto pt-xs text-button text-accent hover:underline"
            >
              {copy.projectLink}
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}
