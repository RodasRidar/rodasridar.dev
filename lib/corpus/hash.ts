import { createHash } from "node:crypto";

/** Line endings to LF, trailing whitespace stripped per line, outer blank space trimmed. */
export function normalizeForHash(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .trim();
}

/** SHA-256 (hex) of the normalized text. Cosmetic edits (CRLF, trailing spaces) do not change it. */
export function contentHash(text: string): string {
  return createHash("sha256").update(normalizeForHash(text), "utf8").digest("hex");
}
