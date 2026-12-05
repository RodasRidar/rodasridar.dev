/**
 * Resolving a streamed structured answer (T7, bridges S4 and S5).
 *
 * Measured against `MockLanguageModelV4` on 2026-12-04, with a model that streams prose instead of the
 * schema:
 *
 *   partialOutputStream  -> completes WITHOUT throwing, and yields nothing at all
 *   await result.output  -> rejects with NoObjectGeneratedError
 *   await result.text    -> still holds the prose, "I am not JSON."
 *
 * Three consequences, none of them obvious:
 *
 * 1. The partial stream is not where a schema miss shows up. Watching only `partialOutputStream` would see
 *    a clean, empty stream and report success.
 * 2. `output` is where it surfaces, so that await has to be guarded or the route answers 500 for an answer
 *    that in fact exists.
 * 3. The prose survives in `text`, so degradation can hand the visitor what the model actually said rather
 *    than a canned apology. `parseAnswer` already recovers a bare string.
 *
 * The cost of degrading is the STREAMING, not the answer: no partial ever arrived, so the text block lands
 * in one piece at the end. T11 renders that; it is not an error state.
 */
import { parseAnswer, type ParsedAnswer } from "./response.ts";

/** The slice of a `streamText` result this needs. Structural, so a fake in a test is three lines. */
export type StructuredStreamResult = {
  output: PromiseLike<unknown>;
  text: PromiseLike<string>;
};

export async function resolveAnswer(result: StructuredStreamResult): Promise<ParsedAnswer> {
  try {
    return parseAnswer(await result.output);
  } catch (error) {
    // The object did not parse or did not validate. Fall back to whatever text the model produced; if
    // reading that fails too, parseAnswer's own fallback copy covers it.
    let prose: string | undefined;
    try {
      prose = await result.text;
    } catch {
      prose = undefined;
    }
    const degraded = parseAnswer(prose);
    return {
      ...degraded,
      degraded: true,
      reason: `structured output unavailable: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
