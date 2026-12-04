/**
 * Markdown-aware chunker: one parsed corpus document in, ordered chunk records out.
 *
 * Pure and deterministic. No database, no embedding call, no provider-specific field. The embedding is
 * attached later by the ingestion step, keyed by `id` and gated by `hash`.
 *
 * Splitting
 * - Sections are split at headings first. A section shorter than `maxWords` stays one chunk, however small:
 *   the heading path, not size, is what makes a chunk retrievable.
 * - A longer section is packed paragraph by paragraph up to `maxWords`. A paragraph that is itself longer
 *   than `maxWords` is split on sentence boundaries. A chunk never ends mid-sentence.
 * - Consecutive chunks of ONE section overlap by whole trailing sentences, at most `overlapWords` words.
 *   Overlap never crosses a heading.
 * - A heading with no body emits nothing, but stays in the heading path of its children.
 * - Sentence detection is a heuristic (`.`, `!` or `?` followed by whitespace and an uppercase letter,
 *   digit, quote or bracket). An abbreviation like "e.g. Foo" may be split early; that costs a slightly
 *   shorter chunk, never a corrupted one.
 *
 * Fields: `embedText` is what gets embedded (title + heading path + body, so a chunk is findable on its
 * own, including from a Spanish query against English text). `text` is the raw body for display. `hash`
 * is SHA-256 over `embedText`.
 *
 * Chunk id scheme: `<docId>#<sectionKey>[:<n>]`
 * - `sectionKey` is the heading path, each heading slugged (lowercase ASCII, hyphens) and joined by `/`,
 *   e.g. `professional-experience/hermes`. Content before the first heading is `_intro` (an underscore
 *   cannot come out of the slugger, so no heading can collide with it).
 * - `:<n>` is appended only to the 2nd and later chunks of one section (`:2`, `:3`).
 * - A heading path repeated inside one document gets `~<k>` on its 2nd and later occurrences.
 *
 * Stability: ids are derived from the document id and the headings, never from a global counter, so
 * editing or inserting content in one section cannot renumber another section. Within a section, ordinals
 * can shift if content is inserted before a chunk boundary of that same section. Renaming a heading or
 * the document id changes ids by design: the id is the address.
 *
 * Hash scope: the title is embedded, so retitling a document re-hashes all its chunks. Overlap copies
 * sentences into the next chunk, so editing a sentence inside an overlap region re-hashes both chunks.
 */
import type { ParseResult } from "./parse.ts";
import { contentHash, normalizeForHash } from "./hash.ts";

export type ChunkOptions = {
  /** Upper bound of words per chunk when a section has to be split. Default 400. */
  maxWords: number;
  /** Maximum words of trailing whole sentences repeated at the start of the next chunk. Default 40. */
  overlapWords: number;
};

/** Target window is roughly 200-400 words: sections pack up to `maxWords`; small sections stay whole. */
export const CHUNK_DEFAULTS: Readonly<ChunkOptions> = { maxWords: 400, overlapWords: 40 };

export type Chunk = {
  /** Stable, human-readable address; shown in the attribution badge. See the id scheme above. */
  id: string;
  /** The corpus document's frontmatter `id`. */
  docId: string;
  /** Path of the file relative to the corpus root, as given to the parser. */
  source: string;
  docTitle: string;
  docType: string;
  /** Frontmatter `updated` date of the source document. */
  updated: string;
  /** Headings enclosing this chunk, outermost first. Empty before the first heading. */
  headingPath: string[];
  /** 0-based position among the chunks of the same section. */
  ordinal: number;
  /** FOR DISPLAY: the raw body text of the chunk. */
  text: string;
  /** FOR EMBEDDING: document title, heading path and body. This is the only input to `hash`. */
  embedText: string;
  /** SHA-256 hex of `embedText` (normalized). Re-ingestion upserts only chunks whose hash moved. */
  hash: string;
  /** Word count of `text`. */
  words: number;
};

type Section = { headingPath: string[]; body: string[] };
type Atom = { text: string; words: number; para: number };

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;
const SENTENCE_BREAK = /(?<=[.!?])\s+(?=[A-Z0-9"'(\[`])/;

const countWords = (text: string) => (text.trim() === "" ? 0 : text.trim().split(/\s+/).length);

export function slugify(heading: string): string {
  const slug = heading
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "section" : slug;
}

function splitSections(body: string): Section[] {
  const sections: Section[] = [{ headingPath: [], body: [] }];
  const stack: { level: number; title: string }[] = [];
  let fence: string | null = null;

  for (const line of body.replace(/\r\n?/g, "\n").split("\n")) {
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch) {
      if (fence === null) fence = fenceMatch[1];
      else if (fence === fenceMatch[1]) fence = null;
    }
    const heading = fence === null && !fenceMatch ? HEADING.exec(line) : null;
    if (heading) {
      const level = heading[1].length;
      while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop();
      stack.push({ level, title: heading[2].trim() });
      sections.push({ headingPath: stack.map((entry) => entry.title), body: [] });
    } else {
      sections[sections.length - 1].body.push(line);
    }
  }
  return sections;
}

/** Blank-line separated paragraphs; a fenced code block is never split, blank lines inside it included. */
function splitParagraphs(lines: string[]): string[] {
  const paragraphs: string[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    const text = current.join("\n").trim();
    if (text !== "") paragraphs.push(text);
    current = [];
  };
  for (const line of lines) {
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch) {
      if (fence === null) fence = fenceMatch[1];
      else if (fence === fenceMatch[1]) fence = null;
    }
    if (fence === null && !fenceMatch && line.trim() === "") flush();
    else current.push(line);
  }
  flush();
  return paragraphs;
}

function toAtoms(paragraphs: string[]): Atom[] {
  return paragraphs.flatMap((paragraph, para) => {
    const pieces = FENCE.test(paragraph) ? [paragraph] : paragraph.split(SENTENCE_BREAK);
    return pieces.map((text) => ({ text, words: countWords(text), para }));
  });
}

const render = (atoms: Atom[]) =>
  atoms.map((atom, index) => (index === 0 ? "" : atom.para === atoms[index - 1].para ? " " : "\n\n") + atom.text).join("");

/** Packs a section's atoms into chunk bodies. Returns bodies only; ids and hashes are added by the caller. */
function packSection(atoms: Atom[], options: ChunkOptions): string[] {
  const total = atoms.reduce((sum, atom) => sum + atom.words, 0);
  if (total <= options.maxWords) return [render(atoms)];

  const bodies: string[] = [];
  let current: Atom[] = [];
  let currentWords = 0;
  let fresh = 0; // atoms in `current` that are not carried-over overlap

  const flush = () => {
    bodies.push(render(current));
    const overlap: Atom[] = [];
    let overlapWords = 0;
    for (let index = current.length - 1; index >= 0; index--) {
      if (overlapWords + current[index].words > options.overlapWords) break;
      overlap.unshift(current[index]);
      overlapWords += current[index].words;
    }
    current = overlap;
    currentWords = overlapWords;
    fresh = 0;
  };
  const add = (atom: Atom) => {
    if (fresh > 0 && currentWords + atom.words > options.maxWords) flush();
    current.push(atom);
    currentWords += atom.words;
    fresh += 1;
  };

  const paragraphIds = [...new Set(atoms.map((atom) => atom.para))];
  for (const para of paragraphIds) {
    const members = atoms.filter((atom) => atom.para === para);
    const paraWords = members.reduce((sum, atom) => sum + atom.words, 0);
    // Keep a paragraph whole when it fits in a fresh chunk: move to the next chunk instead of splitting it.
    if (fresh > 0 && currentWords + paraWords > options.maxWords && paraWords <= options.maxWords) flush();
    members.forEach(add);
  }
  if (fresh > 0) bodies.push(render(current));
  return bodies;
}

export function chunkDocument(document: Extract<ParseResult, { ok: true }>, partial: Partial<ChunkOptions> = {}): Chunk[] {
  const options: ChunkOptions = { ...CHUNK_DEFAULTS, ...partial };
  const { frontmatter, path } = document;
  const chunks: Chunk[] = [];
  const seenKeys = new Map<string, number>();

  for (const section of splitSections(document.body)) {
    const paragraphs = splitParagraphs(section.body);
    if (paragraphs.length === 0) continue; // a heading with no body is not a chunk

    const baseKey = section.headingPath.length === 0 ? "_intro" : section.headingPath.map(slugify).join("/");
    const occurrence = (seenKeys.get(baseKey) ?? 0) + 1;
    seenKeys.set(baseKey, occurrence);
    const key = occurrence === 1 ? baseKey : `${baseKey}~${occurrence}`;

    packSection(toAtoms(paragraphs), options).forEach((text, ordinal) => {
      const pathLine = section.headingPath.join(" > ");
      const embedText = normalizeForHash([frontmatter.title, pathLine, "", text].filter((part, i) => i === 2 || part !== "").join("\n"));
      chunks.push({
        id: `${frontmatter.id}#${key}${ordinal === 0 ? "" : `:${ordinal + 1}`}`,
        docId: frontmatter.id,
        source: path,
        docTitle: frontmatter.title,
        docType: frontmatter.type,
        updated: frontmatter.updated,
        headingPath: section.headingPath,
        ordinal,
        text,
        embedText,
        hash: contentHash(embedText),
        words: countWords(text),
      });
    });
  }
  return chunks;
}
