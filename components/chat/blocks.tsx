/**
 * The block renderer (S5): the frontend decides which component renders, by `block.type`.
 *
 * It is a switch over `block.type` with no `default`, so adding a block type to `response.ts` is a compile
 * error here until someone decides how it renders. That is the only mechanism that keeps "the frontend
 * decides which component renders" true as the schema grows, and `tests/chat-thread.test.ts` pins both the
 * missing `default` and one component per type.
 *
 * The four structured blocks live in their own files and `text` stays here: it is one paragraph, and moving
 * it would only make the switch harder to read. `contact_card` carries no address and no booking URL by
 * design (response.ts), so its card renders the note and the booking CTA when booking is configured.
 */
import type { AnswerBlock } from "../../lib/chat/response.ts";
import { ContactCard } from "./contact-card.tsx";
import type { ScreenCopy } from "./copy.ts";
import { ExperienceTimeline } from "./experience-timeline.tsx";
import { ProjectCards } from "./project-cards.tsx";
import { SkillsGrid } from "./skills-grid.tsx";

export function BlockView({ block, copy, bookingEnabled }: { block: AnswerBlock; copy: ScreenCopy; bookingEnabled: boolean }) {
  switch (block.type) {
    case "text":
      return <p className="whitespace-pre-wrap text-body text-ink">{block.text}</p>;
    case "project_cards":
      return <ProjectCards copy={copy} projects={block.projects} />;
    case "skills_grid":
      return <SkillsGrid groups={block.groups} />;
    case "experience_timeline":
      return <ExperienceTimeline entries={block.entries} />;
    case "contact_card":
      return <ContactCard copy={copy} note={block.note} bookingEnabled={bookingEnabled} />;
  }
}

export function BlockList({ blocks, copy, bookingEnabled }: { blocks: AnswerBlock[]; copy: ScreenCopy; bookingEnabled: boolean }) {
  return (
    <div className="flex flex-col gap-md">
      {blocks.map((block, index) => (
        <BlockView key={index} block={block} copy={copy} bookingEnabled={bookingEnabled} />
      ))}
    </div>
  );
}
