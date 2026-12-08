/**
 * Input-side guardrail: is what retrieval returned relevant enough to answer from? (S8, S9, T8)
 *
 * Pure and offline on purpose: no filesystem, no provider, no database. The check runs on the `Retrieved[]`
 * that retrieval already produced, so it adds no cost of its own.
 *
 * Why the floor is applied to the TOP-1 result only, never per chunk
 * Measured against the real table in L18, the per-chunk bands overlap: the best match for an off-topic
 * Spanish question is 0.8878, which is CLOSER than the second-best match of a legitimate on-topic question
 * (0.8936 EN, 0.8672 ES). A per-chunk floor tight enough to reject the off-topic question also discards
 * legitimate secondary context; one loose enough to keep that context lets the off-topic question through.
 * That reasoning is unaffected by anything below and is why the decision is made on the first result.
 *
 * What the top-1 distance does and does NOT separate
 * It separates questions the corpus can answer (0.46-0.67, both languages) from an off-topic one (0.83-0.94).
 * It does NOT separate every input a visitor can send: re-measured on 2026-12-07, the S6 Contact chip sits
 * at 0.8389, FARTHER than an off-topic question at 0.8262, so the two classes cross and no single value
 * divides them. L18's "0.53-0.63 against 0.89-0.94" described two topics, not the full input set; the
 * constant's own doc comment below carries the re-measurement and the conclusion drawn from it.
 *
 * What this does NOT do: filter chunks. The caller keeps every retrieved chunk as context once the top-1
 * passes; only the go/no-go decision is made on the first result.
 */
import type { Retrieved } from "../db/retrieve.ts";
import type { ChatLocale } from "./request.ts";
import { textBlock, type ParsedAnswer } from "./response.ts";

/**
 * Maximum pgvector cosine distance of the top-1 result for a question to count as on topic.
 *
 * Measured band (L18, five-document corpus, text-embedding-3-large at 1536 dimensions):
 *   on-topic top-1   0.5307 - 0.6270   (EN and ES)
 *   off-topic top-1  0.8878 (ES) - 0.9367 (EN)
 * Cross-language retrieval compresses distances, so the Spanish side (0.8878) has the narrower margin and
 * is the one to re-check first.
 *
 * 0.76 sits at the midpoint of the widest gap (0.6270 to 0.8878 is 0.7574), inside the 0.75-0.80 band L18
 * evidenced.
 *
 * RE-MEASURED 2026-12-07 against the same live table, with the five chip prompts of S6 in both languages.
 * The margin is thinner than the L18 numbers suggested, and the bands cross again:
 *   Me / Projects / Skills / Experience   0.4619 - 0.6716   (EN and ES)   accepted, comfortably
 *   greeting "hi" 0.7413 / "hola" 0.7834                                  ACCEPTED / REFUSED
 *   Contact chip  0.8389 (EN) / 0.7791 (ES)                               REFUSED
 *   off-topic ES  0.8262                                                  refused, margin 0.066 not 0.13
 *
 * What that means, and what it does NOT mean:
 * - For questions the corpus can actually answer, both languages land at 0.67 or closer. Parity holds and
 *   the floor is nowhere near them. That is the case this constant is for, and it is sound.
 * - The Contact chip and a bare greeting are not corpus questions at all: nothing in the corpus answers
 *   them (there is no contact document, and S10/S14 put contact details in app config, never in a model
 *   answer). They land in the boundary zone for that reason, and the English greeting slipping through at
 *   0.7413 is the wrong half of that pair, not the Spanish one being refused.
 * - So the fix is NOT to move this number: every value that admits the Contact chip also admits the
 *   off-topic question. Those two inputs must be routed before retrieval, by T10's input adapters. The
 *   trip wire for that is in tests/chat-relevance.test.ts.
 *
 * Re-measure when the corpus grows, with the chip prompts included; moving this one constant is the whole
 * change on the threshold side.
 */
export const RELEVANCE_MAX_TOP_DISTANCE = 0.76;

export type RelevanceAssessment = {
  relevant: boolean;
  /** Distance of the top-1 result; `null` when there was no usable one (empty or non-finite). */
  topDistance: number | null;
};

/**
 * Decide from the first result alone; see the module note for why it is never per chunk.
 *
 * `retrieve` orders by distance ascending, so the first element is the closest. Empty retrieval is off
 * topic. A NaN or infinite distance is not relevance: it is a broken measurement, and answering from
 * context nobody could score would be the failure this guard exists to stop, so it counts as off topic.
 */
export function assessRelevance(results: readonly Retrieved[]): RelevanceAssessment {
  const top = results[0]?.distance;
  if (typeof top !== "number" || !Number.isFinite(top)) return { relevant: false, topDistance: null };
  return { relevant: top <= RELEVANCE_MAX_TOP_DISTANCE, topDistance: top };
}

// Copy lives here until T12 moves it into the i18n layer. Free of currency symbols, k-figures and the
// words the output denylist blocks; a test reads the committed patterns and pins that.
const OFF_TOPIC_COPY: Record<ChatLocale, string> = {
  en: "That question is outside what this site knows about. You can ask me about Richard's projects, his professional experience or his skills.",
  es: "Esa pregunta queda fuera de lo que este sitio conoce. Puedes preguntarme por los proyectos de Richard, su experiencia profesional o sus habilidades.",
};

/** Deterministic refusal in the visitor's language: no model call, no cost, nothing to hallucinate. */
export function offTopicAnswer(locale: ChatLocale): ParsedAnswer {
  return { blocks: [textBlock(OFF_TOPIC_COPY[locale])], degraded: false };
}
