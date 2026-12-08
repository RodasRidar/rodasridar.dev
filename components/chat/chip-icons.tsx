/**
 * Icons for the five chips (S6). Inline and `currentColor`, so they take the colour of the token around
 * them in light and dark without a dark-mode class, and add no request.
 */
import type { ChipId } from "../../lib/chat/input.ts";

const PATHS: Record<ChipId, string> = {
  me: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0",
  projects: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z",
  skills: "M13 3 4 14h7l-1 7 9-11h-7l1-7Z",
  experience: "M4 8h16v11H4V8Zm5 0V5h6v3M4 13h16",
  contact: "M4 6h16v12H4V6Zm0 1 8 6 8-6",
};

export function ChipIcon({ chip, className }: { chip: ChipId; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="24"
      height="24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d={PATHS[chip]} />
    </svg>
  );
}
