/**
 * `project_cards` (S5): a 2x2 grid of cards, one column on a phone. The count of columns is the design's and
 * lives here, not in the payload: encoding it in the data would make the model responsible for the CSS grid
 * (response.ts). A fifth card simply wraps to a third row.
 *
 * Each card is the prototype's: a 16:9 cover, the name, the summary, the stack as mono chips and a
 * "View project" line. The cover comes from the image map by project slug (`images.ts`); a project with no
 * file gets a cover drawn from tokens, never an empty box and never a request for a missing file. The cover
 * has no alt text: the heading beside it already names the project, and the pictures show illustrative
 * dashboards and packaging that a screen reader should not read out as facts.
 *
 * The link comes from `project-links.ts`, by project name, and NEVER from the answer's `url`: the model could
 * invent an address or link a private project. When the project has one, the WHOLE card is the link, as in
 * the prototype; it opens in a new tab with `noreferrer` because the visitor is
 * mid-conversation and the thread is state a navigation would lose. On a phone the card is the compact
 * version: no stack, the link on the heading's row.
 */
import Image from "next/image";
import type { AnswerBlock } from "../../lib/chat/response.ts";
import { Icon } from "./chip-icons.tsx";
import type { ScreenCopy } from "./copy.ts";
import { projectImage } from "./images.ts";
import { projectLink } from "./project-links.ts";

type Project = Extract<AnswerBlock, { type: "project_cards" }>["projects"][number];

function Cover({ name }: { name: string }) {
  const src = projectImage(name);
  return (
    <div className="relative aspect-video w-full overflow-hidden bg-surface-subtle">
      {src === null ? (
        <div className="flex size-full items-center justify-center bg-accent-soft">
          <span aria-hidden className="text-section-heading text-accent">
            {name.trim().charAt(0).toUpperCase()}
          </span>
        </div>
      ) : (
        <Image src={src} alt="" fill sizes="(min-width: 768px) 336px, (min-width: 640px) 45vw, 90vw" className="object-cover" />
      )}
    </div>
  );
}

function ViewLink({ label, className }: { label: string; className: string }) {
  return (
    <span className={`items-center gap-xxs font-medium text-ink ${className}`}>
      {label}
      <Icon name="external" className="size-3.5 text-accent" />
    </span>
  );
}

export function ProjectCards({ copy, projects }: { copy: ScreenCopy; projects: Project[] }) {
  return (
    <ul className="grid grid-cols-1 items-stretch gap-sm sm:grid-cols-2 md:gap-md">
      {projects.map((project, index) => {
        const href = projectLink(project.name);
        const inner = (
          <>
            <Cover name={project.name} />
            <div className="flex flex-1 flex-col justify-between gap-xs p-sm sm:p-md">
              <div className="flex flex-col gap-xxs">
                <div className="flex items-center justify-between gap-xs">
                  <h3 className="text-button font-semibold text-ink sm:text-card-heading">{project.name}</h3>
                  {href !== null && <ViewLink label={copy.projectLink} className="inline-flex text-micro sm:hidden" />}
                </div>
                <p className="text-caption text-pretty text-muted">{project.summary}</p>
              </div>
              {(project.stack.length > 0 || href !== null) && (
                <div className="flex flex-col gap-sm pt-xs max-sm:hidden">
                  {project.stack.length > 0 && (
                    <ul className="flex flex-wrap gap-xxs">
                      {project.stack.map((item, stackIndex) => (
                        <li key={stackIndex} className="rounded-pill bg-surface-subtle px-xs py-xxs font-mono text-mono-label text-ink">
                          {item}
                        </li>
                      ))}
                    </ul>
                  )}
                  {href !== null && <ViewLink label={copy.projectLink} className="inline-flex text-caption" />}
                </div>
              )}
            </div>
          </>
        );
        const card = "flex h-full w-full flex-col overflow-hidden rounded-lg border border-border bg-surface text-ink shadow-sm";
        return (
          <li key={index} className="flex">
            {href !== null ? (
              <a
                href={href}
                target="_blank"
                rel="noreferrer"
                className={`${card} transition duration-150 hover:shadow-md focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none motion-safe:hover:-translate-y-0.5`}
              >
                {inner}
              </a>
            ) : (
              <div className={card}>{inner}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
