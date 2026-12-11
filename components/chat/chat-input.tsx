"use client";

/**
 * The input pill (S6). Typed text and chips converge in the shell's `submit`, so this component only
 * collects a string: it knows nothing about requests.
 *
 * Two sizes of the prototype's pill. `home`: the glass pill (translucent surface, blur, the large shadow),
 * larger from `md` up. `dock`: the chat's opaque pill with the medium shadow. Both have a round icon-only
 * send button (the arrow up) named by `copy.send`, and a focus ring on the whole pill. The prototype's
 * microphone and model selector are deliberately absent (S16, S13).
 */
import { useState, type FormEvent } from "react";
import { MESSAGE_MAX_LENGTH } from "../../lib/chat/request.ts";
import { Icon } from "./chip-icons.tsx";
import type { ScreenCopy } from "./copy.ts";

export function ChatInput({
  copy,
  disabled,
  onSubmit,
  variant = "dock",
}: {
  copy: ScreenCopy;
  disabled: boolean;
  onSubmit: (text: string) => void;
  variant?: "home" | "dock";
}) {
  const [text, setText] = useState("");
  const home = variant === "home";

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = text.trim();
    if (trimmed === "" || disabled) return;
    onSubmit(trimmed);
    setText("");
  }

  return (
    <form
      onSubmit={handleSubmit}
      className={`flex w-full items-center gap-xs rounded-pill border border-border transition-colors duration-150 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent-ring ${
        home
          ? "bg-surface py-xxs pr-xxs pl-md shadow-md backdrop-blur-md md:bg-surface-glass md:py-xs md:pr-xs md:pl-lg md:shadow-lg"
          : "bg-surface py-xxs pr-xxs pl-md shadow-md"
      }`}
    >
      <label htmlFor="chat-message" className="sr-only">
        {copy.inputLabel}
      </label>
      <input
        id="chat-message"
        value={text}
        onChange={(event) => setText(event.target.value)}
        maxLength={MESSAGE_MAX_LENGTH}
        placeholder={copy.inputPlaceholder}
        autoComplete="off"
        className="min-w-0 flex-1 bg-transparent text-body text-ink placeholder:text-muted focus:outline-none"
      />
      <button
        type="submit"
        aria-label={copy.send}
        disabled={disabled || text.trim() === ""}
        className={`inline-flex shrink-0 items-center justify-center rounded-pill bg-send text-on-send shadow-sm transition-colors duration-150 hover:bg-accent hover:text-on-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none disabled:opacity-40 ${
          home ? "size-9 md:size-10" : "size-9"
        }`}
      >
        <Icon name="send" className="size-5" />
      </button>
    </form>
  );
}
