/**
 * Icons for the six chips (S6). Inline and `currentColor`, so they take the colour of the token around
 * them in light and dark without a dark-mode class, and add no request.
 */
import type { ChipId } from "../../lib/chat/input.ts";

const PATHS: Record<ChipId, string> = {
  me: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0",
  projects: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z",
  skills: "M13 3 4 14h7l-1 7 9-11h-7l1-7Z",
  experience: "M4 8h16v11H4V8Zm5 0V5h6v3M4 13h16",
  contact: "M4 6h16v12H4V6Zm0 1 8 6 8-6",
  fun: "m3 19 6-10 4 6 2-3 6 7H3Z",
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

/** Inline icons the screen needs besides the five chips. Same style: 24px grid, 1.75 stroke, `currentColor`. */
const EXTRA_PATHS = {
  send: "M12 19V5m0 0-6 6m6-6 6 6",
  calendar: "M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm-1 5h16M8 3v4m8-4v4",
  external: "M7 17 17 7m0 0H8m9 0v9",
  mail: "M4 6h16v12H4V6Zm0 1 8 6 8-6",
  badge: "M3 5h18v14H3V5Zm5 6a1.5 1.5 0 1 0 0-.01M5.5 16a2.5 2.5 0 0 1 5 0M13 10h5m-5 4h4",
  code: "m8 8-4 4 4 4m8-8 4 4-4 4",
  hand: "M18 11V6a2 2 0 0 0-4 0m0 4V4a2 2 0 0 0-4 0v6m0 .5V6a2 2 0 0 0-4 0v8m12-6a2 2 0 0 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-6-2.3l-3.6-3.6a2 2 0 0 1 2.8-2.8L7 15",
} as const;

export type ExtraIconName = keyof typeof EXTRA_PATHS;

export function Icon({ name, className }: { name: ExtraIconName; className?: string }) {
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
      <path d={EXTRA_PATHS[name]} />
    </svg>
  );
}
