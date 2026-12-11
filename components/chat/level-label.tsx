/**
 * S5's level label: one per assistant answer, drawn as the prototype's mono pill. It renders what the server
 * said (level.ts) and nothing it worked out itself: a component that read the blocks to guess would label
 * the off-topic refusal "off-script RAG".
 */
import type { AnswerLevel } from "../../lib/chat/level.ts";
import type { ScreenCopy } from "./copy.ts";

export function LevelLabel({ copy, level }: { copy: ScreenCopy; level: AnswerLevel }) {
  return (
    <p className="w-fit rounded-pill bg-accent-soft px-xs py-xxs font-mono text-mono-label text-ink">{copy.levels[level]}</p>
  );
}
