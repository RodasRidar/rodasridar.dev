/**
 * The block renderer (S5). T10 ships `text`; T11 extends THIS file with the other four.
 *
 * It is a switch over `block.type` with no `default`, so adding a block type to `response.ts` is a compile
 * error here until someone decides how it renders. That is the only mechanism that keeps "the frontend
 * decides which component renders" true as the schema grows.
 *
 * Until T11, the four structured types render a quiet one-line stand-in rather than nothing: a visitor who
 * clicks Contact must not see an empty bubble, and a developer must be able to see which block arrived.
 * `contact_card` shows only its note. It carries no address and no booking URL by design (response.ts), so
 * the card's real content is app config, wired by T13.
 */
import type { AnswerBlock } from "../../lib/chat/response.ts";

export function BlockView({ block }: { block: AnswerBlock }) {
  switch (block.type) {
    case "text":
      return <p className="whitespace-pre-wrap text-body text-ink">{block.text}</p>;
    case "contact_card":
      return <p className="text-body text-ink">{block.note ?? ""}</p>;
    case "project_cards":
    case "skills_grid":
    case "experience_timeline":
      return <p className="text-mono-label text-muted">{block.type}</p>;
  }
}

export function BlockList({ blocks }: { blocks: AnswerBlock[] }) {
  return (
    <div className="flex flex-col gap-sm">
      {blocks.map((block, index) => (
        <BlockView key={index} block={block} />
      ))}
    </div>
  );
}
