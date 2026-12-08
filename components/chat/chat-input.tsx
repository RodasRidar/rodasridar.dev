"use client";

/**
 * The input pill (S6). Typed text and chips converge in the shell's `submit`, so this component only
 * collects a string: it knows nothing about requests.
 */
import { useState, type FormEvent } from "react";
import { MESSAGE_MAX_LENGTH } from "../../lib/chat/request.ts";
import type { ScreenCopy } from "./copy.ts";

export function ChatInput({
  copy,
  disabled,
  onSubmit,
}: {
  copy: ScreenCopy;
  disabled: boolean;
  onSubmit: (text: string) => void;
}) {
  const [text, setText] = useState("");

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
      className="flex w-full items-center gap-xs rounded-pill border border-border bg-surface py-xs pr-xs pl-lg"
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
        disabled={disabled || text.trim() === ""}
        className="rounded-pill bg-accent px-md py-xs text-button text-white disabled:opacity-40"
      >
        {copy.send}
      </button>
    </form>
  );
}
