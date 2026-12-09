/**
 * The chat request boundary (T7).
 *
 * Everything that crosses into the route is validated here, so the handler never hands an unchecked value
 * to the provider and answers 400 rather than 500 for a malformed body.
 */
import { z } from "zod";
import { CHAT_MODELS, DEFAULT_CHAT_MODEL_ID, isKnownModelId } from "./models.ts";

/** S9: the corpus is English, the visitor may be reading in either language, and the answer follows them. */
/**
 * The message cap, exported because the client needs the SAME number. `chat-input.tsx` carried its own
 * `maxLength={2000}`, untied to this schema, so changing one would have let the two drift and the textarea
 * would stop matching what the server accepts (R2-003, review-7d19dd5a04bc5790).
 */
export const MESSAGE_MAX_LENGTH = 2000;

export const CHAT_LOCALES = ["en", "es"] as const;
export type ChatLocale = (typeof CHAT_LOCALES)[number];

export const CHAT_SOURCES = ["chip", "text"] as const;
export type ChatSource = (typeof CHAT_SOURCES)[number];

export const chatRequestSchema = z.object({
  message: z
    .string()
    .trim()
    .min(1, "must not be empty")
    .max(MESSAGE_MAX_LENGTH, `must be at most ${MESSAGE_MAX_LENGTH} characters`),
  // The allowlist lives in the schema, so an arbitrary model id is rejected at the boundary rather than
  // deeper in, where it would already be spending the owner's key.
  modelId: z
    .string()
    .refine(isKnownModelId, {
      error: (issue) =>
        `unknown model id "${String(issue.input)}"; expected one of ${CHAT_MODELS.map((m) => m.id).join(", ")}`,
    })
    .default(DEFAULT_CHAT_MODEL_ID),
  locale: z.enum(CHAT_LOCALES).default("en"),
  // Where the message came from (T13, L36): a chip click or typed text. Metadata on the one path, so the
  // funnel can count chip clicks; nothing branches on it. Optional so every request already in flight parses.
  source: z.enum(CHAT_SOURCES).default("text"),
});

export type ChatRequest = z.infer<typeof chatRequestSchema>;

export type ParsedChatRequest = { ok: true; value: ChatRequest } | { ok: false; error: string };

/** Validation as a value rather than an exception, so the route maps it to a status instead of a stack. */
export function parseChatRequest(payload: unknown): ParsedChatRequest {
  const result = chatRequestSchema.safeParse(payload);
  if (result.success) return { ok: true, value: result.data };
  return {
    ok: false,
    error: result.error.issues.map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`).join("; "),
  };
}
