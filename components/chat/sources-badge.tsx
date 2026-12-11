/**
 * S3's attribution badge: `RAG: 4castly`. It names the DOCUMENT, not the chunk, because the reader wants to
 * know which of my notes the answer came from, and `4castly#_intro` is an implementation detail of the
 * index. `attributedDocuments` collapses chunks of one document and keeps retrieval's rank order.
 *
 * A scripted answer has no sources, and no badge is better than an empty one: the empty one would still say
 * "RAG" about an answer that never touched retrieval.
 */
import { attributedDocuments } from "./shell-state.ts";
import type { ScreenCopy } from "./copy.ts";

export function SourcesBadge({ copy, ids }: { copy: ScreenCopy; ids: readonly string[] }) {
  const documents = attributedDocuments(ids);
  if (documents.length === 0) return null;
  return (
    <p className="w-fit rounded-pill bg-accent-soft px-xs py-xxs font-mono text-micro text-ink">
      {copy.sourcesPrefix}: {documents.join(", ")}
    </p>
  );
}
